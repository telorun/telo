import type { ManifestSource } from "@telorun/analyzer";
import { isModuleRootKind, moduleRootResource } from "../application-adapter";
import { getModuleFiles } from "../diagnostics-aggregate";
import type { HistoryManager } from "../history/manager";
import {
  hasUnresolvedImports,
  loadWorkspace,
  moduleOwningFile,
  moveResourceFieldItem,
  normalizePath,
  persistWorkspaceModule,
  rebuildManifestFromDocuments,
  reconcileImports,
  setModuleRootFields,
  setResourceFields,
} from "../loader";
import type { ModuleDocument, Workspace, WorkspaceAdapter } from "../model";
import { moduleParseError, parseModuleDocument } from "../yaml-document";
import type { PendingModuleText } from "./pending-module-text";
import { landRename, type PlannedRename, type SourceEdit } from "./resource-rename";

/** What the editor lends its writes. */
export interface ModuleWriteHost {
  workspaceAdapter(): WorkspaceAdapter | null;
  manifestAdapter(): ManifestSource;
  manifestSources(): ManifestSource[];
  history(): HistoryManager | null;
  /** Why nothing may be written now, or null. */
  paused(): string | null;
  /** Puts a workspace a write produced in the editor's state. */
  commit(workspace: Workspace): void;
  /** An entry was recorded, undone or redone. */
  historyChanged(): void;
  failed(reason: string): void;
  /** Tells the user something that is not a failure: a write dropped or a typed text kept over another. */
  notice(message: string): void;
  /** Resolves once the frame now pending has painted. */
  nextPaint(): Promise<void>;
  pending: PendingModuleText;
}

/** An edit, as a function of the workspace it lands on. */
export type WorkspaceEdit = (current: Workspace) => Workspace | Promise<Workspace>;

/** A rename planned against the open models: what each file held and will hold. */
export interface RenamePlan extends Omit<PlannedRename, "files"> {
  files: Array<{ filePath: string; text: string; before: string }>;
}

interface PersistOptions {
  /** The workspace the edit was made on: its texts are the history's before. */
  before: Workspace;
  skipHistory?: boolean;
  onFailure?: (reason: string) => void;
}

/**
 * Every write to a module's text, one after another, each run on the workspace
 * the writes before it left — never on one captured when it was asked for — so
 * no write lands over another. History records each against that workspace.
 */
export class ModuleWrites {
  private latest: Workspace | null = null;
  /** Workspaces these writes committed: seeing one again in state is no news. */
  private readonly own = new WeakSet<Workspace>();
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  /** Paths the explorer renamed while writes were queued: only to word a dropped edit. */
  private readonly moves = new Map<string, string>();
  /** What the last source commit left in each file. */
  private readonly sourceText = new Map<string, string>();

  constructor(private readonly host: ModuleWriteHost) {}

  /** No write is waiting or running. */
  get idle(): boolean {
    return this.waiting === 0;
  }

  /** The workspace the editor rendered. One no write here produced (a load, a
   *  file operation) is what the next write runs on. An announced text is over
   *  once it is committed, or once every write is done without it. */
  rendered(workspace: Workspace | null): void {
    if (!workspace || !this.own.has(workspace)) this.latest = workspace;
    this.host.pending.settle(workspace);
    if (this.idle) this.host.pending.withdraw();
  }

  /**
   * Runs `task` once every earlier write is done — after `ready`, when given —
   * on the workspace as they left it, and commits the workspace it answers.
   * Answers that workspace, or null when it changed nothing.
   */
  run(
    task: (current: Workspace) => Promise<Workspace>,
    ready?: () => Promise<void>,
    commit: (workspace: Workspace) => void = (workspace) => this.host.commit(workspace),
  ): Promise<Workspace | null> {
    this.waiting += 1;
    const result = this.tail
      .then(async () => {
        if (ready) await ready();
        const current = this.latest;
        if (!current) return null;
        const next = await task(current);
        if (next === current) return null;
        this.latest = next;
        this.own.add(next);
        commit(next);
        return next;
      })
      .finally(() => {
        this.waiting -= 1;
        if (this.waiting === 0) this.moves.clear();
      });
    // A failed write reports itself to its own caller; the next one still runs.
    this.tail = result.catch(() => undefined);
    return result;
  }

  /** Applies `edit` to the latest workspace and saves `modulePath`. */
  edit(modulePath: string, edit: WorkspaceEdit, ready?: () => Promise<void>): Promise<Workspace | null> {
    return this.run(async (current) => {
      if (!current.modules.has(modulePath)) return this.dropped(current, modulePath);
      const updated = await edit(current);
      return updated === current ? current : this.persist(updated, modulePath, { before: current });
    }, ready);
  }

  /** A move or a removal the canvas has drawn already: written once the frame
   *  it was drawn in has painted, so the parse and the save never hold it back. */
  canvasEdit(modulePath: string, edit: WorkspaceEdit): Promise<Workspace | null> {
    const painted = this.host.nextPaint();
    return this.edit(modulePath, edit, () => painted);
  }

  /**
   * A file's text as the source view committed it. `base` is the text the
   * file held in the model when the user began typing. When the file has moved
   * from it since — a write ahead of this one changed it — the typed text is
   * what the user sees and sent, so it wins, whole, and they are told.
   */
  sourceEdit(filePath: string, moduleDoc: SourceEdit["moduleDoc"], base?: string): Promise<Workspace | null> {
    return this.run(async (current) => {
      const owner = moduleOwningFile(current, filePath);
      if (!owner) {
        this.host.notice(`Your edit to ${filePath} was dropped: the file no longer belongs to a module.`);
        return current;
      }
      const key = normalizePath(filePath);
      const held = current.documents.get(key)?.loaded.text;
      const typed = moduleDoc.loaded.text;
      if (base !== undefined && held !== undefined && held !== base && held !== typed && held !== this.sourceText.get(key)) {
        this.host.notice(`${filePath} changed while you were typing in it. The text you typed replaced that change.`);
      }
      const next = await this.commitOwner(current, owner, [{ filePath, moduleDoc }]);
      this.sourceText.set(key, typed);
      return next;
    });
  }

  /** Several files' texts in ONE write, or none of them: answers why not, null
   *  once every file is saved. History gets one entry per file. */
  async sourceEdits(edits: SourceEdit[]): Promise<string | null> {
    let refusal = "No workspace is open." as string | null;
    await this.run(async (base) => {
      const result = await this.commitEdits(base, edits);
      refusal = result.refusal;
      return result.workspace;
    });
    return refusal;
  }

  /**
   * A rename the engine plans over the open models, as one write. `plan` is
   * asked on the workspace the writes ahead left; a plan made over other text
   * (a write ahead has not reached the models yet) is made again once, after
   * the frame paints, and refused naming the file when it still does not match.
   * Answers why it was refused, null once it landed.
   */
  async rename(plan: (current: Workspace) => Promise<RenamePlan | { refusal: string }>): Promise<string | null> {
    let refusal = "No workspace is open." as string | null;
    await this.run(async (current) => {
      const stale = (planned: RenamePlan) =>
        planned.files.find((file) => current.documents.get(normalizePath(file.filePath))?.loaded.text !== file.before)?.filePath;
      let planned = await plan(current);
      if ("refusal" in planned || stale(planned)) {
        await this.host.nextPaint();
        planned = await plan(current);
      }
      if ("refusal" in planned) {
        refusal = planned.refusal;
        return current;
      }
      const moved = stale(planned);
      if (moved) {
        refusal = `${moved} changed while the rename was being planned. Try again.`;
        return current;
      }
      let landed = current;
      refusal = await landRename(planned, {
        paused: () => this.host.paused(),
        ownerOf: (filePath) => moduleOwningFile(current, filePath),
        commit: async (edits) => {
          const result = await this.commitEdits(current, edits);
          landed = result.workspace;
          return result.refusal;
        },
      });
      return refusal ? current : landed;
    });
    return refusal;
  }

  /** The explorer renamed `from` to `to`: an edit to a module under it is dropped, naming it. */
  moved(from: string, to: string): void {
    this.moves.set(normalizePath(from), normalizePath(to));
  }

  /** An edit asked for a module that is no longer in the workspace. */
  private dropped(current: Workspace, modulePath: string): Workspace {
    const key = normalizePath(modulePath);
    let renamedTo: string | undefined;
    for (const [from, to] of this.moves) {
      if (key === from || key.startsWith(`${from}/`)) renamedTo = to + key.slice(from.length);
    }
    this.host.notice(
      renamedTo
        ? `An edit to ${modulePath} was dropped: it was renamed to ${renamedTo} before the edit ran.`
        : `An edit to ${modulePath} was dropped: it was deleted before the edit ran.`,
    );
    return current;
  }

  private async commitEdits(base: Workspace, edits: SourceEdit[]): Promise<{ workspace: Workspace; refusal: string | null }> {
    const byOwner = new Map<string, SourceEdit[]>();
    for (const edit of edits) {
      const owner = moduleOwningFile(base, edit.filePath);
      if (!owner) return { workspace: base, refusal: `${edit.filePath} belongs to no module of this workspace.` };
      byOwner.set(owner, [...(byOwner.get(owner) ?? []), edit]);
    }
    let workspace = base;
    const saved: SourceEdit[] = [];
    for (const [owner, group] of byOwner) {
      let failure: string | null = null;
      workspace = await this.commitOwner(workspace, owner, group, {
        skipHistory: true,
        onFailure: (reason) => {
          failure = reason;
        },
      });
      if (failure !== null) {
        return { workspace: base, refusal: await this.putBack(base, [...saved, ...group], failure) };
      }
      saved.push(...group);
    }
    const history = this.host.history();
    if (history) {
      const timestamp = Date.now();
      for (const [owner, group] of byOwner) {
        for (const { filePath } of group) {
          const before = base.documents.get(normalizePath(filePath))?.loaded.text;
          const after = workspace.documents.get(normalizePath(filePath))?.loaded.text;
          if (before === undefined || after === undefined || after === before) continue;
          history.recordEdit(owner, { filePath, before, after, timestamp });
        }
      }
      this.host.historyChanged();
    }
    return { workspace, refusal: null };
  }

  undo(modulePath: string): Promise<Workspace | null> {
    return this.step(modulePath, "undo");
  }

  redo(modulePath: string): Promise<Workspace | null> {
    return this.step(modulePath, "redo");
  }

  /**
   * Writes a history entry's text back. With no write ahead of it the text is
   * known at the click and announced there, so the canvas draws it in that
   * click's render; otherwise it is announced once the writes ahead have
   * recorded theirs. Either way it is parsed and saved after that frame paints.
   */
  private step(modulePath: string, direction: "undo" | "redo"): Promise<Workspace | null> {
    const history = this.host.history();
    if (!history) return Promise.resolve(null);
    const textOf = (snap: { before: string; after: string }) => (direction === "undo" ? snap.before : snap.after);
    const known = this.idle ? (direction === "undo" ? history.peekUndo(modulePath) : history.peekRedo(modulePath)) : null;
    if (this.idle && !known) return Promise.resolve(null);
    const atClick = known ? { filePath: known.filePath, text: textOf(known) } : null;
    if (atClick) this.host.pending.announce(atClick.filePath, atClick.text);
    const painted = this.host.nextPaint();

    let target: { filePath: string; text: string } | null = null;
    const ready = async () => {
      const snap = direction === "undo" ? history.undo(modulePath) : history.redo(modulePath);
      if (!snap) {
        if (atClick) this.host.pending.withdraw();
        return;
      }
      target = { filePath: snap.filePath, text: textOf(snap) };
      if (atClick && atClick.filePath === target.filePath && atClick.text === target.text) {
        await painted;
      } else {
        this.host.pending.announce(target.filePath, target.text);
        await this.host.nextPaint();
      }
      this.host.historyChanged();
    };

    return this.run(async (current) => {
      if (!target) return current;
      const { filePath, text } = target;
      let written: Workspace = current;
      try {
        const moduleDoc = parseModuleDocument(filePath, text);
        const parseError = moduleParseError(moduleDoc);
        if (parseError) {
          console.error(`${direction}: the text recorded for ${filePath} does not parse — leaving it unchanged`, parseError);
          return current;
        }
        const owner = moduleOwningFile(current, filePath);
        if (!owner) {
          this.host.notice(`The ${direction} of ${filePath} was dropped: the file no longer belongs to a module.`);
          return current;
        }
        written = await this.commitOwner(current, owner, [{ filePath, moduleDoc }], { skipHistory: true });
        return written;
      } finally {
        // One that landed is settled once its workspace is rendered.
        if (written.documents.get(normalizePath(filePath))?.loaded.text !== text) this.host.pending.withdraw();
      }
    }, ready);
  }

  /** Saves one module of `workspace`, recording what each of its files held in
   *  `before` against what was written. Answers the workspace to commit — the
   *  edited one, unsaved, when saving failed or was refused. */
  async persist(workspace: Workspace, modulePath: string, opts: PersistOptions): Promise<Workspace> {
    const adapter = this.host.workspaceAdapter();
    if (!adapter) return workspace;
    const failed = opts.onFailure ?? ((reason: string) => this.host.failed(reason));
    // While an agent turn or a Cloud update holds the workspace nothing lands.
    const paused = this.host.paused();
    if (paused) {
      failed(paused);
      return workspace;
    }

    const history = opts.skipHistory ? null : this.host.history();
    const beforeTexts = new Map<string, string>();
    const manifest = history ? workspace.modules.get(modulePath) : undefined;
    for (const filePath of manifest ? getModuleFiles(manifest) : []) {
      const doc = opts.before.documents.get(filePath) ?? workspace.documents.get(filePath);
      if (doc) beforeTexts.set(filePath, doc.loaded.text);
    }

    let next: Workspace;
    try {
      next = await persistWorkspaceModule(workspace, modulePath, adapter);
    } catch (err) {
      failed(`Failed to save ${modulePath}: ${err instanceof Error ? err.message : String(err)}`);
      return workspace;
    }

    if (history) {
      let recorded = false;
      const timestamp = Date.now();
      for (const [filePath, before] of beforeTexts) {
        const after = next.documents.get(filePath)?.loaded.text;
        if (after === undefined || after === before) continue;
        history.recordEdit(modulePath, { filePath, before, after, timestamp });
        recorded = true;
      }
      if (recorded) this.host.historyChanged();
    }
    return next;
  }

  /** Replaces files of one module with the texts given, rebuilds the module
   *  and saves it. A partial's text lands on the partial. */
  private async commitOwner(
    base: Workspace,
    owner: string,
    edits: SourceEdit[],
    opts?: { skipHistory?: boolean; onFailure?: (reason: string) => void },
  ): Promise<Workspace> {
    const documents = new Map(base.documents);
    for (const { filePath, moduleDoc } of edits) {
      // The previous load-time snapshot stays: the save's no-op guard compares
      // against it, and a fresh parse matching itself would skip the write.
      const key = normalizePath(filePath);
      const prevDoc = base.documents.get(key);
      documents.set(
        key,
        prevDoc
          ? {
              filePath: moduleDoc.filePath,
              loaded: {
                ...moduleDoc.loaded,
                text: prevDoc.loaded.text,
                manifests: prevDoc.loaded.manifests,
                positions: prevDoc.loaded.positions,
              },
              dirty: true,
            }
          : { ...moduleDoc, dirty: true },
      );
    }

    let workspace: Workspace = { ...base, documents };
    const prevInclude = base.modules.get(owner)?.include ?? [];
    workspace = rebuildManifestFromDocuments(workspace, owner);
    const nextInclude = workspace.modules.get(owner)?.include ?? [];

    const adapter = this.host.manifestAdapter();
    if (hasUnresolvedImports(workspace, owner)) {
      workspace = await reconcileImports(workspace, owner, adapter, this.host.manifestSources());
    }

    const unsaved = new Map(edits.map(({ filePath }) => [normalizePath(filePath), workspace.documents.get(normalizePath(filePath))]));
    workspace = await this.persist(workspace, owner, {
      before: base,
      skipHistory: opts?.skipHistory,
      onFailure: opts?.onFailure,
    });
    workspace = await this.keepTypedText(workspace, owner, base, edits, unsaved, opts);

    // The typed text is the file's text: the save may reformat what it wrote,
    // and an editor handed that back would jump its cursor.
    for (const { filePath, moduleDoc } of edits) {
      const key = normalizePath(filePath);
      const persistedDoc = workspace.documents.get(key);
      if (persistedDoc && persistedDoc.loaded.text !== moduleDoc.loaded.text) {
        const patched = new Map(workspace.documents);
        patched.set(key, { ...persistedDoc, loaded: { ...persistedDoc.loaded, text: moduleDoc.loaded.text } });
        workspace = { ...workspace, documents: patched };
      }
    }

    // A changed `include:` can name partials the rebuild does not know; the
    // workspace is read again so they are tracked.
    if (!sameList(prevInclude, nextInclude)) {
      const workspaceAdapter = this.host.workspaceAdapter();
      if (workspaceAdapter) {
        try {
          workspace = await loadWorkspace(workspace.rootDir, adapter, workspaceAdapter, this.host.manifestSources());
        } catch (err) {
          console.error(`Failed to reload workspace after include change:`, err);
        }
      }
    }
    return workspace;
  }

  /**
   * The save writes a file only when its values changed, so text that changes
   * none (a comment, spacing) is never stored. A typed text it left unsaved is
   * written as typed.
   */
  private async keepTypedText(
    workspace: Workspace,
    owner: string,
    base: Workspace,
    edits: SourceEdit[],
    unsaved: Map<string, ModuleDocument | undefined>,
    opts?: { skipHistory?: boolean; onFailure?: (reason: string) => void },
  ): Promise<Workspace> {
    const adapter = this.host.workspaceAdapter();
    if (!adapter || this.host.paused()) return workspace;
    const failed = opts?.onFailure ?? ((reason: string) => this.host.failed(reason));
    const documents = new Map(workspace.documents);
    const history = opts?.skipHistory ? null : this.host.history();
    let recorded = false;
    for (const { filePath, moduleDoc } of edits) {
      const key = normalizePath(filePath);
      const held = documents.get(key);
      const typed = moduleDoc.loaded.text;
      if (!held || held !== unsaved.get(key) || held.loaded.text === typed) continue;
      try {
        await adapter.writeFile(moduleDoc.filePath, typed);
      } catch (err) {
        failed(`Failed to save ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      documents.set(key, parseModuleDocument(moduleDoc.filePath, typed));
      const before = base.documents.get(key)?.loaded.text;
      if (history && before !== undefined && before !== typed) {
        history.recordEdit(owner, { filePath, before, after: typed, timestamp: Date.now() });
        recorded = true;
      }
    }
    if (recorded) this.host.historyChanged();
    return { ...workspace, documents };
  }

  /** Writes the files a failed commit may have saved back to their earlier
   *  text, and answers the failure with what that could not undo. */
  private async putBack(base: Workspace, saved: SourceEdit[], failure: string): Promise<string> {
    const left: string[] = [];
    for (const { filePath } of saved) {
      const text = base.documents.get(normalizePath(filePath))?.loaded.text;
      try {
        if (text !== undefined) await this.host.workspaceAdapter()?.writeFile(filePath, text);
      } catch (err) {
        left.push(`${filePath} could not be put back: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return [failure, ...left].join(" ");
  }
}

/**
 * A form's edit of one resource: what it changed against the resource as the
 * workspace holds it when the edit runs. An inserted item (`place`) is appended
 * by the diff, then moved as a node.
 */
export function resourceFieldsEdit(
  modulePath: string,
  kind: string,
  name: string,
  fields: Record<string, unknown>,
  place?: { pointer: string; toIndex: number },
): WorkspaceEdit {
  return (current) => {
    const manifest = current.modules.get(modulePath);
    // The module root is not among the resources; its fields are projected.
    const prev =
      manifest?.resources.find((r) => r.kind === kind && r.name === name) ??
      (manifest && isModuleRootKind(kind) ? moduleRootResource(manifest) : undefined);
    if (!prev) return current;
    // The root carries the inline `imports:` map, whose shorthand entries are
    // widened before a nested write lands.
    const write = isModuleRootKind(kind) ? setModuleRootFields : setResourceFields;
    const written = write(current, modulePath, kind, name, prev.fields, fields);
    return place ? moveResourceFieldItem(written, modulePath, kind, name, place.pointer, place.toIndex) : written;
  };
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}
