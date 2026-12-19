import type { ManifestSource } from "@telorun/analyzer";
import {
  TeloMethod,
  type CelCompletionParams,
  type KindSchemaParams,
  type KindSchemaResult,
  type KnownValueItem,
  type KnownValuesParams,
  type ViewModel,
  type ViewModelChangedParams,
} from "@telorun/editor-protocol";
import {
  HubClient,
  LanguageRouter,
  canonicalUri,
  createInProcessTransports,
  type BundledEngine,
  type EngineCache,
  type EngineSpawner,
  type TeloStatus,
  type VersionMarks,
} from "@telorun/language-host";
import { FileChangeType, type CompletionItem, type Diagnostic } from "vscode-languageserver-protocol";
import type { CheckoutFiles } from "../loader/checkout-files";
import type { CheckoutFileChange } from "../loader/checkout-files-route";
import type { WorkspaceAdapter } from "../model";
import { readViewModel } from "./generation-two-model";
import { documentUri, fileUriToPath, pathToFileUri } from "./file-uri";

const FILE_CHANGE_TYPES: Record<CheckoutFileChange["change"], FileChangeType> = {
  created: FileChangeType.Created,
  changed: FileChangeType.Changed,
  deleted: FileChangeType.Deleted,
};
import {
  localCatalogCache,
  localResolutionStore,
  pinOf,
  readTeloVersionSetting,
  writeTeloVersionSetting,
  type TeloVersionSetting,
} from "./language-storage";
import { textEditsOf, type MonacoApi } from "./lsp-to-monaco";
import type { ModelProjections } from "./model-projections";
import { MonacoLspBridge } from "./monaco-lsp-bridge";
import { remoteManifestReader, type RemoteManifestReader } from "./remote-manifest-reader";
import { WorkspaceFileSystem } from "./workspace-file-system";
import { MANIFEST_LANGUAGE } from "./workspace-models";

export interface LanguageSessionOptions {
  monaco: MonacoApi;
  rootDir: string;
  workspace: () => WorkspaceAdapter;
  /** Bounds a workspace whose paths are virtual (see `WorkspaceFileSystem`). */
  confineTo?: string;
  /** The checkout a development build reads outside the workspace; each change
   *  to a file of it the engines read is sent to them. */
  checkout?: CheckoutFiles;
  /** The hub studio's settings name, read per lookup. */
  hubUrl: () => string;
  /** The manifest sources studio's settings add, read per remote read. */
  manifestSources: () => ManifestSource[];
  spawner: EngineSpawner;
  engineCache: EngineCache;
  bundled: BundledEngine;
  /** Where the `telo.version` setting, this workspace's Auto resolutions and
   *  the engine catalog are kept. */
  storage: Storage;
  /** Models showing part of a workspace document, served through it. */
  projections?: ModelProjections;
  fetch?: typeof globalThis.fetch;
  onDiagnostics(uri: string, diagnostics: Diagnostic[]): void;
  onMessage(type: 1 | 2 | 3 | 4, message: string, shown: boolean): void;
}

/** `telo/knownValues` for the module at `modulePath`. */
export type KnownValuesFieldParams = Omit<KnownValuesParams, "owner"> & { modulePath: string };

/** `telo/celCompletion` for the module at `modulePath`. */
export type CelFieldCompletionParams = Omit<CelCompletionParams, "owner"> & { modulePath: string };

/**
 * One workspace's language tooling: the router choosing and running engines,
 * and the Monaco bridge speaking to it. Every manifest model is a document the
 * engines analyse; every diagnostic studio shows comes from here, and so does
 * the view model each module's structured views read.
 *
 * A module is named by its workspace path; as an owner on the wire it is the
 * canonical URI of that path (`ownerOf`), which is also how a
 * `telo/viewModelChanged` names it.
 */
export class LanguageSession {
  private readonly viewModelListeners = new Set<(params: ViewModelChangedParams) => void>();
  private readonly stopCheckoutChanges: () => void;

  private constructor(
    private readonly router: LanguageRouter,
    private readonly bridge: MonacoLspBridge,
    private readonly options: LanguageSessionOptions,
    private readonly remote: RemoteManifestReader,
  ) {
    bridge.onNotification(TeloMethod.viewModelChanged, (params: ViewModelChangedParams) => {
      for (const listener of [...this.viewModelListeners]) listener(params);
    });
    this.stopCheckoutChanges =
      options.checkout?.onChange(({ path, change }) =>
        bridge.filesChanged([{ uri: pathToFileUri(path), type: FILE_CHANGE_TYPES[change] }]),
      ) ?? (() => undefined);
  }

  static async start(options: LanguageSessionOptions): Promise<LanguageSession> {
    const transports = createInProcessTransports();
    const remote = remoteManifestReader(options.manifestSources);
    const router = new LanguageRouter({
      client: transports.server,
      files: new WorkspaceFileSystem(options.workspace, options.confineTo, options.checkout),
      remote,
      hub: new HubClient({ url: options.hubUrl, ...(options.fetch ? { fetch: options.fetch } : {}) }),
      spawner: options.spawner,
      engineCache: options.engineCache,
      catalogCache: localCatalogCache(options.storage),
      resolutions: localResolutionStore(options.rootDir, options.storage),
      bundled: options.bundled,
      pin: pinOf(readTeloVersionSetting(options.rootDir, options.storage)),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    const bridge = await MonacoLspBridge.start({
      monaco: options.monaco,
      transports: transports.client,
      documents: { language: MANIFEST_LANGUAGE, scheme: "file" },
      ...(options.projections ? { projections: options.projections } : {}),
      markerOwner: "telo",
      clientName: "telo studio",
      onDiagnostics: options.onDiagnostics,
      onMessage: options.onMessage,
    });
    return new LanguageSession(router, bridge, options, remote);
  }

  get teloVersion(): TeloVersionSetting {
    return readTeloVersionSetting(this.options.rootDir, this.options.storage);
  }

  /** Store `telo.version` for this workspace and move every module onto it. */
  async setTeloVersion(setting: TeloVersionSetting): Promise<void> {
    writeTeloVersionSetting(this.options.rootDir, setting, this.options.storage);
    await this.router.setPin(pinOf(setting));
  }

  /** The document the editor shows; the status speaks for it. */
  setActiveDocument(path: string | undefined): void {
    this.router.setActiveDocument(path === undefined ? undefined : documentUri(path));
  }

  status(): TeloStatus {
    return this.router.status();
  }

  /** What the document at `path` is edited against. */
  statusOf(path: string): TeloStatus {
    return this.router.statusOf(documentUri(path));
  }

  onStatus(listener: (status: TeloStatus) => void): { dispose(): void } {
    return this.router.onStatus(listener);
  }

  markVersions(): Promise<VersionMarks> {
    return this.router.markVersions();
  }

  retry(): Promise<void> {
    this.remote.forgetMisses();
    return this.router.retry();
  }

  /** The canonical owner URI of the module at `modulePath`. */
  ownerOf(modulePath: string): string {
    return canonicalUri(documentUri(modulePath));
  }

  /** Whether the engine serving the module serves structured editing;
   *  `undefined` while no running engine serves it. */
  supportsViewModel(modulePath: string): boolean | undefined {
    return this.router.supportsViewModel(this.ownerOf(modulePath));
  }

  /** Whether the engine serving the module serves kind schemas
   *  (`telo/kindSchema`); `undefined` while no running engine serves it. */
  supportsKindSchema(modulePath: string): boolean | undefined {
    return this.router.supportsKindSchema(this.ownerOf(modulePath));
  }

  /** The kind's schema as the module's engine reads it (`telo/kindSchema`),
   *  `kind` canonical. */
  kindSchema(modulePath: string, kind: string): Promise<KindSchemaResult> {
    const params: KindSchemaParams = { owner: this.ownerOf(modulePath), kind };
    return this.bridge.sendRequest<KindSchemaResult>(TeloMethod.kindSchema, params);
  }

  /** The version of the open document at canonical `uri` last sent to the
   *  engines — the number a view model's `documents` names; undefined when no
   *  model of it is open. */
  documentVersion(uri: string): number | undefined {
    for (const model of this.options.monaco.editor.getModels()) {
      if (canonicalUri(model.uri.toString()) === uri) return model.getVersionId();
    }
    return undefined;
  }

  /** The module's view model, or `null` when its engine is not analysing it.
   *  `configuration` is the assignment its choices are drawn in. */
  viewModel(modulePath: string, configuration?: Record<string, unknown>): Promise<ViewModel | null> {
    return this.bridge
      .sendRequest<ViewModel | null>(TeloMethod.viewModel, {
        owner: this.ownerOf(modulePath),
        ...(configuration ? { configuration } : {}),
      })
      .then((model) => (model ? readViewModel(model) : model));
  }

  /** The values the engine lists for a form field (`telo/knownValues`). */
  knownValues({ modulePath, ...field }: KnownValuesFieldParams): Promise<KnownValueItem[]> {
    const params: KnownValuesParams = { owner: this.ownerOf(modulePath), ...field };
    return this.bridge.sendRequest<KnownValueItem[]>(TeloMethod.knownValues, params);
  }

  /** Completion inside a CEL value typed into a form field; a `textEdit`
   *  range is a line/character range in `text`. */
  celCompletion({ modulePath, ...field }: CelFieldCompletionParams): Promise<CompletionItem[]> {
    const params: CelCompletionParams = { owner: this.ownerOf(modulePath), ...field };
    return this.bridge.sendRequest<CompletionItem[]>(TeloMethod.celCompletion, params);
  }

  /**
   * The engine's rename of the symbol written at `at` of the document at
   * `filePath`: every document the rename touches, as its text afterwards, the
   * step that writes them into the open models, and the one that puts those
   * back. Nothing changes until `apply` runs, so a caller can refuse a result it
   * cannot commit.
   *
   * The place is read from the committed text, and the models may hold text that
   * is not committed yet: a model that does not hold the name there, or that
   * changed while the engine answered, is a refusal.
   */
  async planRename(
    filePath: string,
    name: { offset: number; written: string },
    newName: string,
  ): Promise<
    | {
        ok: true;
        /** `before` is the model's text the edit was computed over. */
        files: Array<{ filePath: string; text: string; before: string }>;
        apply: () => string | null;
        revert: () => void;
      }
    | { ok: false; reason: string }
  > {
    const { monaco } = this.options;
    const model = monaco.editor.getModel(monaco.Uri.parse(documentUri(filePath)));
    if (!model) return { ok: false, reason: `${filePath} is not open in the editor.` };
    const held = model.getValue().slice(name.offset, name.offset + name.written.length);
    if (held !== name.written) {
      return { ok: false, reason: `${filePath} has unsaved changes that move this name. Save or undo them, then rename.` };
    }
    const versions = new Map(monaco.editor.getModels().map((each) => [each, each.getVersionId()]));
    const at = model.getPositionAt(name.offset);
    const answer = await this.bridge.requestRename(
      model.uri.toString(),
      { line: at.lineNumber - 1, character: at.column - 1 },
      newName,
    );
    if ("refusal" in answer) return { ok: false, reason: answer.refusal };
    let documents: ReturnType<typeof textEditsOf>;
    try {
      documents = textEditsOf(answer.edit);
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    const files: Array<{ filePath: string; text: string; before: string }> = [];
    const before: Array<{ model: ReturnType<typeof monaco.editor.createModel>; text: string }> = [];
    for (const { uri, edits } of documents) {
      const target = monaco.editor.getModel(monaco.Uri.parse(uri));
      if (!target) return { ok: false, reason: `${fileUriToPath(uri)} is not open in the editor.` };
      if (versions.get(target) !== target.getVersionId()) {
        return { ok: false, reason: `${fileUriToPath(uri)} changed while it was being renamed. Try again.` };
      }
      before.push({ model: target, text: target.getValue() });
      const ranges = edits
        .map((e) => ({
          start: target.getOffsetAt({ lineNumber: e.range.start.line + 1, column: e.range.start.character + 1 }),
          end: target.getOffsetAt({ lineNumber: e.range.end.line + 1, column: e.range.end.character + 1 }),
          text: e.newText,
        }))
        .sort((a, b) => b.start - a.start);
      let text = target.getValue();
      for (const r of ranges) text = text.slice(0, r.start) + r.text + text.slice(r.end);
      files.push({ filePath: fileUriToPath(uri), text, before: target.getValue() });
    }
    return {
      ok: true,
      files,
      apply: () => {
        const result = this.bridge.applyEdit(answer.edit);
        return result.applied ? null : (result.failureReason ?? "The edit could not be applied.");
      },
      revert: () => {
        for (const { model: target, text } of before) {
          const end = target.getPositionAt(target.getValue().length);
          target.pushStackElement();
          target.pushEditOperations(
            [],
            [
              {
                range: { startLineNumber: 1, startColumn: 1, endLineNumber: end.lineNumber, endColumn: end.column },
                text,
              },
            ],
            () => null,
          );
          target.pushStackElement();
        }
      },
    };
  }

  /** Every `telo/viewModelChanged`, its `owner` canonical. */
  onViewModelChanged(listener: (params: ViewModelChangedParams) => void): { dispose(): void } {
    this.viewModelListeners.add(listener);
    return { dispose: () => void this.viewModelListeners.delete(listener) };
  }

  dispose(): Promise<void> {
    this.stopCheckoutChanges();
    return this.bridge.dispose();
  }
}
