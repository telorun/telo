/**
 * The child applications one kernel started, and what a watch cycle does with
 * each (`kernel/specs/runtime-seam.md` §4): one that runs is asked to prepare
 * the edit beside what it runs, then to apply it or drop it; one that does not
 * is started again by the resource that runs it, when a file it was made of
 * changed. A child's outcome is named beneath the resource that runs it.
 */
import { availableParallelism } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { readApplicationSourceSlot, type AnalysisRegistry, type Loader } from "@telorun/analyzer";
import { RuntimeError, type RuntimeDiagnostic, type RuntimeFailure } from "@telorun/sdk";
import { applicationFilesChanged, readApplicationFiles, type ApplicationFiles } from "./child-application-files.js";
import type { ChildRun } from "./child-runtime.js";
import type { Holder } from "./holder.js";
import type { ReconcileOutcome } from "./reconcile.js";

/** The resource that runs a child application a reconcile reaches. */
export interface ChildHolder {
  readonly holder: Holder;
  readonly kind: string;
  /** Its place: the module instance's path, the holders of its scope run, its name. */
  readonly path: readonly string[];
}

/** Whether a resource of `kind` runs a child application: the kind, or one it
 *  extends — a `base:` child writes a schema of its own — names its source. */
export function runsChildApplication(registry: AnalysisRegistry, kind: string | undefined): boolean {
  const seen = new Set<string>();
  for (let at = kind; at !== undefined && !seen.has(at); ) {
    seen.add(at);
    const definition = registry.resolveDefinition(at);
    if (!definition) return false;
    if (readApplicationSourceSlot(registry.effectiveKindOf(definition)?.schema)) return true;
    at = definition.extends;
  }
  return false;
}

interface ChildRecord {
  readonly child: ChildRun;
  readonly source: string;
  readonly by: ChildHolder;
  /** A run whose targets are not all dispatched, or that has ended, is not reconciled. */
  state: "starting" | "running" | "ended";
  /** What it last read; undefined in a run no edit was awaited in as it started. */
  files: Promise<ApplicationFiles> | undefined;
}

/** What {@link ChildApplications} asks of the kernel that started them. */
export interface ChildApplicationsHost {
  readonly loader: Loader;
  readonly cacheRoot: () => string | undefined;
  /** Whether an edit may reach what runs: a watch run, or one reconciled before. */
  readonly watched: () => boolean;
  /** The place of a standing module `holder` is or belongs to — itself, its
   *  consumer, the holder of its scope run — and how much of a holder's own path
   *  leads to it. */
  readonly placeOf: (holder: Holder) => { readonly place: string; readonly depth: number } | undefined;
}

/** What applying the prepared children did. */
export interface AppliedChildren {
  readonly reinitialized: readonly ChildNames[];
  readonly removed: readonly ChildNames[];
  /** The places whose child has to be started anew. */
  readonly restart: ReadonlySet<string>;
}

/** What one child replaced, as it names it, and the resource that runs it. */
export interface ChildNames {
  readonly by: ChildHolder;
  /** Where the resource stands. */
  readonly under: Under;
  readonly names: readonly string[];
}

type Under = ReturnType<ChildApplicationsHost["placeOf"]>;

export class ChildApplications {
  private readonly live = new Set<ChildRun>();
  /** By holder and source, the last run alone: a holder starting one anew leaves
   *  no trace of the run before it. */
  private readonly records = new Map<Holder, Map<string, ChildRecord>>();
  /** Every file read for a record, so the next cycle reads it again. */
  private readonly read = new Set<string>();
  /** The children a cycle waits for an answer of. */
  private readonly asked = new Set<ChildRun>();

  constructor(private readonly host: ChildApplicationsHost) {}

  /** Keeps `child` until it ends; `by` where a reconcile reaches it. */
  adopt(child: ChildRun, source: string, by: ChildHolder | undefined): void {
    this.live.add(child);
    void child.run.exitCode.finally(() => this.live.delete(child));
    if (!by) return;
    const record: ChildRecord = {
      child,
      source,
      by,
      state: "starting",
      files: this.host.watched() ? this.filesOf(source) : undefined,
    };
    void child.run.started.then(() => {
      if (record.state === "starting") record.state = "running";
    });
    void child.run.exitCode.finally(() => (record.state = "ended"));
    for (const holder of this.records.keys()) if (!holder.stands) this.records.delete(holder);
    const own = this.records.get(by.holder) ?? new Map<string, ChildRecord>();
    this.records.set(by.holder, own.set(source, record));
  }

  /** Ends every child still running. */
  async cancel(reason: string): Promise<void> {
    await Promise.all([...this.live].map(({ run }) => run.cancel(reason)));
  }

  /** Ends every child a cycle waits for, which no reconcile then waits for longer
   *  than such a child is given to stop. */
  async cancelAsked(reason: string): Promise<void> {
    await Promise.all([...this.asked].map(({ run }) => run.cancel(reason)));
  }

  /** Tells every live child the generation the tree moved to. */
  moveWatchGeneration(generation: string): void {
    for (const { port } of this.live) port.moveWatchGeneration(generation);
  }

  /** Every file a child was read from, which the loader's memo is cleared of
   *  before the next load. */
  get filesRead(): Iterable<string> {
    return this.read;
  }

  /** The local files and directories of the applications `holder`, or what is part
   *  of it, last ran. */
  sourcesOf(holder: Holder): ReadonlySet<string> {
    const found = new Set<string>();
    for (const [by, own] of this.records) {
      for (let at: Holder | undefined = by; at; at = at.within) {
        if (at !== holder) continue;
        for (const source of own.keys()) if (isLocal(source)) found.add(source.startsWith("file:") ? fileURLToPath(source) : path.resolve(source));
      }
    }
    return found;
  }

  /** One cycle over the children that stand now. */
  cycle(): ChildrenCycle {
    const records = [...this.records].flatMap(([holder, own]) => (holder.stands ? [...own.values()] : []));
    const answerOf = async <T>(child: ChildRun, answer: () => Promise<T>): Promise<T | { readonly failure: RuntimeFailure }> => {
      this.asked.add(child);
      try {
        return await answer();
      } catch (error) {
        // An answer that never came for another reason than the run's end
        // refuses as the child itself would.
        const code = (error as { code?: unknown } | null)?.code;
        const message = error instanceof Error ? error.message : String(error);
        return { failure: { ...(typeof code === "string" ? { code } : {}), message } };
      } finally {
        this.asked.delete(child);
      }
    };
    return new ChildrenCycle(records, this.host, (source) => this.filesOf(source), answerOf);
  }

  private filesOf(source: string): Promise<ApplicationFiles> {
    return readApplicationFiles(source, this.host.loader).then((files) => {
      for (const file of files.texts.keys()) this.read.add(file);
      return files;
    });
  }
}

const isLocal = (source: string): boolean => source.startsWith("file:") || !source.includes("://");

interface Prepared {
  readonly record: ChildRecord;
  readonly under: Under;
  /** What it had read when it was asked, never newer than what it prepared. */
  readonly files: Promise<ApplicationFiles>;
}

/** The two phases of one cycle over the children of one kernel. */
export class ChildrenCycle {
  private held: Prepared[] = [];

  constructor(
    private readonly records: readonly ChildRecord[],
    private readonly host: ChildApplicationsHost,
    private readonly filesOf: (source: string) => Promise<ApplicationFiles>,
    private readonly answerOf: <T>(child: ChildRun, answer: () => Promise<T>) => Promise<T | { readonly failure: RuntimeFailure }>,
  ) {}

  get empty(): boolean {
    return this.records.length === 0;
  }

  /**
   * Ask every child whose holder is not among `replaced` to prepare, at most one
   * per core at once. Answers the places whose child can only be
   * started anew. A refusal is thrown once every child answered, all of them in
   * one error, and nothing is left held.
   */
  async prepare(replaced: ReadonlySet<string>): Promise<ReadonlySet<string>> {
    const restart = new Set<string>();
    const refused: ({ readonly by: ChildHolder; readonly failure: RuntimeFailure } | undefined)[] = [];
    const asked = this.records.flatMap((record) => {
      const under = this.host.placeOf(record.by.holder);
      return under && replaced.has(under.place) ? [] : [{ record, under }];
    });
    await eachAtMost(availableParallelism(), asked, async ({ record, under }, index) => {
      const files = this.filesOf(record.source);
      const answer = record.state === "running" ? await this.answerOf(record.child, () => record.child.port.prepareReconcile()) : undefined;
      if (!answer) {
        if (under && (await this.changed(record, files))) restart.add(under.place);
      } else if ("failure" in answer) refused[index] = { by: record.by, failure: answer.failure as RuntimeFailure };
      else if ("restartRequired" in answer) {
        if (under) restart.add(under.place);
      }
      else this.held.push({ record, under, files });
    });
    const refusals = refused.flatMap((each) => each ?? []);
    if (refusals.length === 0) return restart;
    await this.discard();
    throw childrenRefusal(refusals);
  }

  /** Drop what a child whose holder is among `replaced` prepared: it is started anew. */
  async release(replaced: ReadonlySet<string>): Promise<void> {
    await this.drop(this.held.filter(({ under }) => under !== undefined && replaced.has(under.place)));
  }

  /** Drop everything still held. */
  async discard(): Promise<void> {
    await this.drop(this.held);
  }

  private async drop(dropped: readonly Prepared[]): Promise<void> {
    this.held = this.held.filter((each) => !dropped.includes(each));
    await Promise.all(dropped.map(({ record }) => record.child.port.discardReconcile()));
  }

  /** Have every child put in place what it prepared. Never throws: a child that
   *  could not is one to start anew. */
  async apply(): Promise<AppliedChildren> {
    const held = this.held;
    this.held = [];
    const restart = new Set<string>();
    const reinitialized: ChildNames[] = [];
    const removed: ChildNames[] = [];
    const answers = await Promise.all(held.map(({ record: { child } }) => this.answerOf(child, () => child.port.applyReconcile())));
    for (const [index, { record, under, files }] of held.entries()) {
      const answer = answers[index];
      if (answer && !("failure" in answer)) {
        record.files = files;
        reinitialized.push({ by: record.by, under, names: answer.reinitialized });
        removed.push({ by: record.by, under, names: answer.removed });
      } else if (under && (answer || (await this.changed(record, files)))) restart.add(under.place);
    }
    return { reinitialized, removed, restart };
  }

  private async changed(record: ChildRecord, now: Promise<ApplicationFiles>): Promise<boolean> {
    const before = await record.files;
    return before !== undefined && applicationFilesChanged(before, await now, this.host.cacheRoot());
  }
}

/** `outcome` with what the children replaced, each `<Kind>/<holder>/<name>`,
 *  the kind as the child writes it and the holder beneath the place `named` names. A
 *  child whose holder is among `restarted` ran anew, and is named by it alone. */
export function withChildNames(
  outcome: ReconcileOutcome,
  applied: AppliedChildren | undefined,
  restarted: ReadonlySet<string>,
  named: (place: string) => string,
): ReconcileOutcome {
  const under = (children: readonly ChildNames[]) =>
    children.flatMap(({ by, under, names }) => {
      if (under && restarted.has(under.place)) return [];
      const holder = placeOf(by, under, named);
      return names.map((name) => {
        const at = name.indexOf("/");
        return `${name.slice(0, at)}/${holder}/${name.slice(at + 1)}`;
      });
    });
  return {
    ...outcome,
    reinitialized: [...outcome.reinitialized, ...under(applied?.reinitialized ?? [])],
    removed: [...outcome.removed, ...under(applied?.removed ?? [])],
  };
}

/** Where the holder stands: the place it is or belongs to, as it is written, then
 *  its own path beneath that. */
function placeOf({ path }: ChildHolder, under: Under, named: (place: string) => string): string {
  if (!under) return path.join(".");
  const written = named(under.place);
  return [written.slice(written.indexOf("/") + 1), ...path.slice(under.depth)].join(".");
}

/** Runs `body` over `items` in order, at most `limit` at once. */
async function eachAtMost<T>(limit: number, items: readonly T[], body: (item: T, index: number) => Promise<void>): Promise<void> {
  const queue = items.entries();
  const work = async () => {
    for (const [index, item] of queue) await body(item, index);
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, work));
}

/** What a cycle is refused with when child applications refused it: every
 *  child's refusal under the resource that runs it, the first one's code. */
function childrenRefusal(refusals: readonly { readonly by: ChildHolder; readonly failure: RuntimeFailure }[]): RuntimeError {
  const diagnostics = refusals.map(({ by, failure }): RuntimeDiagnostic => {
    const own = carriedDiagnostic(failure);
    // The child's own place is the finer one; its holder is named with or without it.
    return { ...own, kind: by.kind, resource: by.path.join(".") };
  });
  return new RuntimeError(
    refusals[0]!.failure.code ?? "ERR_EXECUTION_FAILED",
    refusals.map(({ by, failure }) => `${by.kind}/${by.path.join(".")}: ${failure.message}`).join("\n"),
    diagnostics,
  );
}

/** A failure a child answered as a diagnostic of this kernel's, its location the
 *  position a renderer prints and a kernel above answers with again. */
function carriedDiagnostic({ code, message, details, location, diagnostics }: RuntimeFailure): RuntimeDiagnostic {
  const at = location && { line: location.line - 1, character: location.column - 1 };
  return {
    severity: "error",
    message,
    ...(code !== undefined ? { code } : {}),
    ...(details !== undefined ? { details } : {}),
    ...(at ? { origin: { filePath: location!.source, range: { start: at, end: at } } } : {}),
    ...(diagnostics?.length ? { children: diagnostics.map(carriedDiagnostic) } : {}),
  };
}
