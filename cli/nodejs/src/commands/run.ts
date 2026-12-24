import {
  describeSensitiveValueFinding,
  STATE_DIR_HOST_VALUE,
  sensitiveEnvironmentInputs,
  sensitiveValueFindings,
  type LoadedGraph,
  type ManifestSource,
  type WorkspaceEnvResolution,
} from "@telorun/analyzer";
import {
  DebugWireSink,
  Kernel,
  lastBuildInputs,
  LocalFileSource,
  LocalManifestCacheSource,
  resolveCacheRoot,
  defaultTransportRegistry,
  resolveEntryDir,
  unresolvedInputsOf,
  writeManifestCache,
  AssignedPortCarry,
  type ApplicationInputResolver,
  type KernelOptions,
  type ReconcileOutcome,
  type RuntimeDiagnostic,
} from "@telorun/kernel";
import { SEVERITY, type RuntimeEvent } from "@telorun/sdk";
import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import type { Argv, Options } from "yargs";
import { InputInterrupted, terminalPrompter } from "../application-input-prompt.js";
import {
  ApplicationInputSession,
  offerToSaveAnswers,
  unresolvedInputsHint,
} from "../application-input-session.js";
import { writeNestedOriginDigests } from "../bundle/nested-origin-digests.js";
import { attachControllerProgress } from "../controller-progress.js";
import { withFetchProgress } from "../fetch-progress-source.js";
import { DebugEventSubscriber } from "../debug-event-subscriber.js";
import { serializeEvent, serializeLog } from "../debug-serialize.js";
import { DebugServer } from "../debug-server.js";
import { readDesktopHostNeed } from "../desktop/desktop-host-need.js";
import { defaultRunStateDirectory } from "../run-state-directory.js";
import { desktopAppDirectory } from "../desktop/desktop-app-directory.js";
import { applyDesktopHostValues } from "../desktop/desktop-host-values.js";
import { startDesktopHost, type DesktopHostSession } from "../desktop/desktop-host-session.js";
import { DesktopHostUnavailable } from "../desktop/desktop-host-unavailable.js";
import { createAppDirectory, enterPackagedDesktopStart } from "../desktop/desktop-packaged-start.js";
import { WatchedDesktopHost, type WatchedNeedReading } from "../desktop/desktop-watch-host.js";
import { captureOutput } from "../desktop/refusal-capture.js";
import { cliVersion } from "../distribution-versions.js";
import { cliChildCommand } from "../child-process.js";
import { anchorDirectory, nativePath, resolveEnvFiles } from "../env-files.js";
import { countRootErrors, createLogger, formatDiagnostics, type Logger } from "../logger.js";
import { resolveManifestInput, type PackagedInput } from "../manifest-input.js";
import { canOpenBrowser, openBrowser } from "../open-browser.js";
import { createOpenUrlHook } from "../open-url-hook.js";
import { packagedHelperPath } from "../package/desktop-bundle.js";
import { personIsAtTerminal } from "../person-at-terminal.js";
import { outErrLine, output } from "../output.js";
import { StartupProfiler, writeStartupProfile } from "../startup-profile.js";
import { teeStdio } from "../stdio-tee.js";
import { defaultCliServices, type CliServices } from "../share/cli-services.js";
import type { ShareSession } from "../share/share-session.js";
import { terminalSignInOffer } from "../sign-in/sign-in-offer.js";
import { printShareRefusal, takeShare } from "../share/take-share.js";
import { resolveUiBundle } from "../ui-fetch.js";

/** What a run took from its env files, kept from process start so every load
 *  of a watch session judges the same values. */
interface AppliedEnvFiles {
  resolution: WorkspaceEnvResolution;
  /** The variables set from a file — every resolved one the real environment
   *  did not already carry. */
  applied: ReadonlySet<string>;
}

/**
 * Apply the env files visible to the manifest, then report.
 *
 * The walk itself is the analyzer's; what belongs here is the three decisions
 * a command makes about it — that these values go into `process.env` without
 * displacing anything the real environment already carries, that the file list
 * is `--debug` detail while a file that could not be READ is never quiet
 * whatever the flags say, and that a marker problem OUTSIDE `env:` is printed
 * rather than fatal. A run has no interest in a release typo; it does have an
 * interest in the bound on its own env walk, so a problem inside `env:` throws.
 */
async function applyEnvFiles(anchor: string, report: boolean): Promise<AppliedEnvFiles> {
  const resolution = await resolveEnvFiles(anchor);
  const { values, files, unreadable, diagnostics, failed } = resolution;
  for (const diagnostic of diagnostics) outErrLine(`[env] ${diagnostic.message}`);
  if (failed) {
    throw new Error(
      `${failed}\nThe 'env:' block bounds which .env files this run may read, so a run cannot ` +
        `proceed on one it could not read — it would widen the walk rather than narrow it.`,
    );
  }
  const applied = new Set<string>();
  for (const [key, value] of Object.entries(values)) {
    if (key in process.env) continue;
    process.env[key] = value;
    applied.add(key);
  }
  for (const file of unreadable) {
    outErrLine(`[env] could not read ${nativePath(file.path)} (${file.reason}) — its values were not applied`);
  }
  if (report && files.length > 0) {
    outErrLine(`[env] loaded ${files.map((file) => nativePath(file.path)).join(", ")}`);
  }
  return { resolution, applied };
}

/**
 * After a load: warn about every secret or sensitive need field the env files
 * supplied from a file `env.files` does not mark sensitive. The run proceeds —
 * the value is correct, only where it is kept is not.
 */
function warnSensitiveValues(kernel: Kernel, env: AppliedEnvFiles): void {
  const root = kernel.getLoadedGraph()?.entry.owner.manifests.find((m) => m?.kind === "Telo.Application");
  const inputs = sensitiveEnvironmentInputs(root, kernel.needTable?.environment ?? []);
  for (const finding of sensitiveValueFindings(env.resolution, env.applied, inputs)) {
    outErrLine(`[env] ${describeSensitiveValueFinding(finding, shownPath(nativePath(finding.file)))}`);
  }
}

/** A file as the reader recognizes it from where they typed the command. */
function shownPath(file: string): string {
  const relative = path.relative(process.cwd(), file);
  if (relative === "" || path.isAbsolute(relative)) return file;
  return relative.startsWith("..") ? relative : `.${path.sep}${relative}`;
}

type WatchHandle = { cleanup: () => void };

/** An on-disk path for a loader source URL, or `null` when the source is remote
 *  and therefore not watchable. */
function localPathOf(source: string | undefined): string | null {
  if (!source) return null;
  if (source.startsWith("file://")) return fileURLToPath(source);
  // No URL scheme → an absolute local path (the loader's canonical form for
  // local files). A scheme like `https://` is remote.
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(source) ? null : source;
}

/** The local files the application reads — its modules, their partials and every
 *  local controller's build inputs, those of the applications it runs included at
 *  any depth (the kernel's own reading of them, which is what decides whether a
 *  child is reloaded). Remote sources are skipped; a file that failed to load is
 *  in the set, so fixing it is seen. An edit under a controller's `src/` changes
 *  what the next load imports exactly as an edit to `telo.yaml` does. */
async function collectWatchFiles(kernel: Kernel): Promise<Set<string>> {
  const files = new Set<string>();
  const add = (source: string | undefined): void => {
    const local = localPathOf(source);
    if (local) files.add(local);
  };
  const read = await kernel.applicationFiles();
  for (const source of read.texts.keys()) add(source);
  const cacheRoot = kernel.getCacheRoot();
  for (const entry of read.controllers) {
    files.add(entry);
    // What a build read is known once it was built; before that the entry stands in.
    if (cacheRoot) for (const input of await lastBuildInputs(entry, cacheRoot)) files.add(input);
  }
  return files;
}

/** Best-effort entry file for the load-failed case, where no graph exists to
 *  enumerate. A directory entry resolves to its `telo.yaml`. */
function entryFilePath(manifestPath: string): string {
  const resolved = path.resolve(manifestPath);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
    return path.join(resolved, "telo.yaml");
  }
  return resolved;
}

type WatcherSet = {
  /** Add a watcher for any path not already watched; returns the live count.
   *  Persistent across reload cycles — the set only ever grows as new files
   *  enter the graph. A path is re-watched only when the file behind it is
   *  replaced (see `rebindIfReplaced`). A file entering the set that was written
   *  at or after `readSince`, when the cycle began reading, is a change: nothing
   *  watched it yet. */
  sync: (files: Set<string>, readSince?: number) => number;
};

/** One watcher set for the whole watch session. `onChange` is called, debounced
 *  per file, on every change to any watched path. */
function createWatcherSet(log: Logger, onChange: () => void): WatcherSet & WatchHandle {
  /** A watcher plus the inode it is bound to — `fs.watch` follows the inode, not
   *  the path, so the pair is what lets us notice the file being swapped out. */
  type Watched = { watcher: fs.FSWatcher; inode: bigint | null };

  const watchers = new Map<string, Watched>();
  /** A path that does not exist yet, watched through its nearest existing directory. */
  const awaiting = new Map<string, fs.FSWatcher>();
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Paths that exist and could not be watched, each tried again until it can. */
  const refused = new Map<string, ReturnType<typeof setTimeout>>();
  let active = true;

  function inodeOf(fsPath: string): bigint | null {
    try {
      return fs.statSync(fsPath, { bigint: true }).ino;
    } catch {
      return null;
    }
  }

  /** The change time also moves for a file renamed into place with an old modification time. */
  function writtenSince(fsPath: string, since: number): boolean {
    const stat = fs.statSync(fsPath, { throwIfNoEntry: false });
    return stat !== undefined && Math.max(stat.mtimeMs, stat.ctimeMs) >= since;
  }

  /** An editor's atomic save (write a temp file, then rename it over the path)
   *  puts a NEW inode behind the path. The watcher stays bound to the replaced
   *  one, so it never fires again — and emits no `error`, so the handler below
   *  never runs and `sync` skips the path as already watched. The event we are
   *  handling is that watcher's last gasp, so rebind on it. Keyed on the inode
   *  rather than on a `rename` event type, which bun does not deliver. */
  function rebindIfReplaced(fsPath: string): void {
    const entry = watchers.get(fsPath);
    if (!entry) return;
    const inode = inodeOf(fsPath);
    if (inode === entry.inode) return;
    entry.watcher.close();
    watchers.delete(fsPath);
    watchFile(fsPath);
  }

  function scheduleChange(fsPath: string): void {
    const existing = debounceTimers.get(fsPath);
    if (existing) clearTimeout(existing);
    debounceTimers.set(
      fsPath,
      setTimeout(() => {
        debounceTimers.delete(fsPath);
        if (!active) return;
        log.info(`[watch] change detected in ${fsPath}`);
        // Files saved together are one change: the last of them to settle reports it.
        if (debounceTimers.size === 0) onChange();
      }, 150),
    );
  }

  /** Unreadable, or the system is out of watches: said once per path, and seen as a change once it can be watched. */
  function retryRefused(fsPath: string, error: unknown): void {
    if (!refused.has(fsPath)) log.info(log.warn(`[watch] cannot watch ${fsPath}: ${error instanceof Error ? error.message : String(error)}`));
    refused.set(
      fsPath,
      setTimeout(() => {
        watchFile(fsPath);
        if (!watchers.has(fsPath)) return;
        refused.delete(fsPath);
        scheduleChange(fsPath);
      }, 1000),
    );
  }

  /** Until `fsPath` appears, its nearest existing directory is watched; the file then takes over, as one change. */
  function watchMissing(fsPath: string): void {
    awaiting.get(fsPath)?.close();
    awaiting.delete(fsPath);
    if (!active) return;
    if (fs.existsSync(fsPath)) {
      watchFile(fsPath);
      scheduleChange(fsPath);
      return;
    }
    let directory = path.dirname(fsPath);
    while (!fs.existsSync(directory) && path.dirname(directory) !== directory) directory = path.dirname(directory);
    let watcher: fs.FSWatcher;
    try {
      watcher = fs.watch(directory, () => watchMissing(fsPath));
    } catch {
      setTimeout(() => watchMissing(fsPath), 50);
      return;
    }
    watcher.on("error", () => {
      if (awaiting.get(fsPath) !== watcher) return;
      watcher.close();
      awaiting.delete(fsPath);
      setTimeout(() => watchMissing(fsPath), 50);
    });
    awaiting.set(fsPath, watcher);
    // It may have appeared between the check and the watch.
    if (fs.existsSync(fsPath)) watchMissing(fsPath);
  }

  function watchFile(fsPath: string): void {
    if (!active || watchers.has(fsPath)) return;
    if (!fs.existsSync(fsPath)) {
      if (!awaiting.has(fsPath)) watchMissing(fsPath);
      return;
    }
    const inode = inodeOf(fsPath);
    let watcher: fs.FSWatcher;
    try {
      watcher = fs.watch(fsPath, () => {
        if (!active) return;
        rebindIfReplaced(fsPath);
        scheduleChange(fsPath);
      });
    } catch (error) {
      if (fs.existsSync(fsPath)) retryRefused(fsPath, error);
      else watchMissing(fsPath); // gone between the check and the watch
      return;
    }
    watcher.on("error", () => {
      // OS invalidated the watch (e.g. file deleted). Remove and re-establish.
      if (watchers.get(fsPath)?.watcher === watcher) {
        watchers.delete(fsPath);
        setTimeout(() => {
          if (active) watchFile(fsPath);
        }, 50);
      }
    });
    watchers.set(fsPath, { watcher, inode });
  }

  return {
    sync(files: Set<string>, readSince?: number): number {
      for (const f of files) {
        if (refused.has(f) || watchers.has(f)) continue;
        watchFile(f);
        if (readSince !== undefined && watchers.has(f) && writtenSince(f, readSince)) scheduleChange(f);
      }
      return watchers.size;
    },
    cleanup(): void {
      active = false;
      for (const t of debounceTimers.values()) clearTimeout(t);
      debounceTimers.clear();
      for (const { watcher } of watchers.values()) watcher.close();
      watchers.clear();
      for (const watcher of awaiting.values()) watcher.close();
      awaiting.clear();
      for (const t of refused.values()) clearTimeout(t);
      refused.clear();
    },
  };
}

export type RunArgv = {
  path: string;
  verbose: boolean;
  /** `--debug`: write the `.telo.debug.jsonl` event log. No network, no UI. */
  debug: boolean;
  /** `--inspect[=[host:]port]`: start the live inspection endpoint. `undefined`
   *  when the flag is absent; the (possibly empty) string value otherwise. */
  inspect?: string;
  /** `--no-open`: with `--inspect`, don't auto-open the UI in a browser. */
  open: boolean;
  watch: boolean;
  /** `--no-cache-write`: read the baked cache but never persist derived entries. */
  cacheWrite: boolean;
  /** Write one JSON startup timing report; an empty value uses the entry directory. */
  startupProfile?: string;
  /** Where the env-file walk starts, and where `--debug` writes its log. The
   *  manifest's own directory for an ordinary run — which is at or near where the
   *  command was typed — and the WORKING DIRECTORY for a packaged executable,
   *  whose manifest sits at a digest-keyed path inside the unpack cache that no
   *  operator should have to find. Set by {@link resolveRunInput}. */
  envAnchor?: string;
  /** A packaged executable's payload identity, under which its analysis verdict
   *  is filed and signed. Set by {@link resolveRunInput}; absent everywhere else. */
  analysisKey?: string;
  /** The cache root to run against: a packaged executable's sealed payload,
   *  which is the only cache it has. Set by {@link resolveRunInput}; everywhere
   *  else it is resolved from the entry as usual. */
  cacheDir?: string;
  /** The application's own command line: every token after the manifest path,
   *  read against the `arg:` bindings its root Application declares. */
  applicationArgs?: readonly string[];
  /** `--no-input`: never ask at the terminal for an input nothing supplies. */
  input?: boolean;
  /** `--share[=<name>]`: share every `tcp` port through a control plane. `undefined` when
   *  the flag is absent; empty when it was given bare. */
  share?: string;
  /** `--share-control-plane <address>`: the control plane a share goes to. */
  shareControlPlane?: string;
};

const DEFAULT_INSPECT_HOST = "127.0.0.1";
const DEFAULT_INSPECT_PORT = 9230;

/** Parse `--inspect`'s value: `""` → defaults, `"9300"` → port only,
 *  `"host:9300"` / `"[::1]:9300"` → both, `"host"` → host only. */
function parseInspectTarget(value: string): { host: string; port: number } {
  const v = value.trim();
  if (!v) return { host: DEFAULT_INSPECT_HOST, port: DEFAULT_INSPECT_PORT };
  const bracket = v.match(/^\[(.+)\]:(\d+)$/);
  if (bracket) return { host: bracket[1], port: Number(bracket[2]) };
  if (/^\d+$/.test(v)) return { host: DEFAULT_INSPECT_HOST, port: Number(v) };
  const idx = v.lastIndexOf(":");
  if (idx >= 0) {
    const portStr = v.slice(idx + 1);
    return {
      host: v.slice(0, idx) || DEFAULT_INSPECT_HOST,
      port: /^\d+$/.test(portStr) ? Number(portStr) : DEFAULT_INSPECT_PORT,
    };
  }
  return { host: v, port: DEFAULT_INSPECT_PORT };
}

function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

/** An observability session composing two independent sinks: the `--debug` JSONL
 *  file and the `--inspect` live endpoint. Created once per CLI process; `attach`
 *  wires a (re)built kernel's `*` tap to whichever sinks are enabled, `stop` tears
 *  the endpoint down. Keeping one endpoint alive across watch reloads means the
 *  browser's SSE connection is never dropped — the new kernel's events flow into
 *  the stream the UI is already watching, instead of the UI seeing termination. */
type DebugSession = {
  attach: (kernel: Kernel) => void;
  /** Push an event the kernel itself cannot emit, onto the same sinks a kernel
   *  event travels. Exists for exactly one case — see {@link emitRunFailed}. */
  emitEvent: (name: string, payload: unknown) => void;
  /** Called once the kernel has loaded: publishes the app's resolved ports to the
   *  inspection endpoint and opens the UI the first time (deferred to here so the
   *  browser's discovery handshake already sees the endpoints). */
  markReady: (kernel: Kernel) => void;
  /** `kernel` detaches the debug-wire log sink, which recomputes the
   *  minimum-level gate (§12.1). Omitted when no kernel is live yet. */
  stop: (kernel?: Kernel) => void;
};

/**
 * Stand up the enabled sinks once per CLI process: `--debug` opens the JSONL file
 * sink; `--inspect` starts the live endpoint (loopback by default) and serves the
 * on-demand UI. The two compose — either, both, or (when neither flag is set) the
 * caller skips this entirely. A watch session re-attaches each rebuilt kernel via
 * {@link DebugSession.attach} rather than recreating sinks, so the endpoint's port
 * stays stable and the replay buffer + JSONL persist across reloads.
 */
async function startDebugSession(
  argv: RunArgv,
  log: Logger,
  cacheRoot: string | null,
): Promise<DebugSession> {
  let fileSink: DebugEventSubscriber | undefined;
  let eventLogPath: string | undefined;
  if (argv.debug) {
    // Written where the env files are read: next to the manifest, the working
    // directory for a packaged executable (and for a URL entry).
    const debugDir = resolveEntryDir(argv.envAnchor ?? argv.path) ?? process.cwd();
    eventLogPath = path.join(debugDir, ".telo.debug.jsonl");
    fileSink = new DebugEventSubscriber(eventLogPath);
    await fileSink.open();
    log.info(`Debug log: ${eventLogPath}`);
  }

  let server: DebugServer | undefined;
  if (argv.inspect !== undefined) {
    const { host, port } = parseInspectTarget(argv.inspect);
    if (!isLoopbackHost(host)) {
      log.info(
        log.warn(
          `[inspect] binding ${host}:${port} — the inspection endpoint streams event ` +
            `payloads (which can include secrets) to anyone who can reach this address.`,
        ),
      );
    }
    const ui = await resolveUiBundle(cacheRoot, argv.cacheWrite);
    if (ui.kind === "unavailable") {
      log.info(log.warn(`[inspect] debug UI unavailable — ${ui.reason}`));
    }
    server = new DebugServer({
      host,
      port,
      jsonlPath: eventLogPath,
      uiHtmlPath: ui.kind === "ok" ? ui.path : undefined,
      uiHtml: ui.kind === "inline" ? ui.html : undefined,
      uiUnavailableReason: ui.kind === "unavailable" ? ui.reason : undefined,
    });
    await server.start();
    log.info(`Inspect:   ${server.url}`);
  }

  // Open the UI once (markReady), after the first load resolves the app's ports —
  // so the browser's discovery handshake already carries the app endpoints.
  // Reloads re-attach to the same endpoint, so no new tab. Skipped on CI/headless.
  let opened = false;
  const openUi = (): void => {
    if (opened || !server || !argv.open || !canOpenBrowser()) return;
    opened = true;
    openBrowser(server.url);
  };

  // Tee stdout/stderr into the same sinks so the stream carries the run's output
  // (`log` frames) alongside kernel events. The terminal is untouched. Installed
  // once per process; restored on stop so the wrapping never outlives the session.
  const stopTee = teeStdio((stream, line) => {
    const wireLine = serializeLog(stream, line);
    void fileSink?.write(wireLine);
    server?.push(wireLine);
  });

  let attachedRecordSink: DebugWireSink | undefined;

  /** Push an event onto the same sinks a kernel event travels. Shared by the
   *  two callers below rather than reached through `this`, which inside an
   *  object literal is not the returned session. */
  const pushEvent = (name: string, payload: unknown): void => {
    const line = serializeEvent(name, payload, undefined, server?.blobStore);
    void fileSink?.write(line);
    server?.push(line);
  };

  return {
    attach(kernel: Kernel): void {
      // A consumer is attached → turn on invocation tracing so events carry
      // `invocationId` / `parentInvocationId` and the UI can rebuild call trees.
      kernel.setTracing(true);
      // One `*` tap, serialized once, fanned to whichever sinks are enabled. The
      // kernel knows nothing of debug/inspect — it's a plain event listener.
      kernel.on("*", (event: RuntimeEvent) => {
        const line = serializeEvent(event.name, event.payload, event.metadata, server?.blobStore);
        void fileSink?.write(line);
        server?.push(line);
      });
      // The debug wire is one log sink among others, not the logging pipeline
      // (D1): logging works with no consumer attached and with tracing off. It
      // is attached here rather than declared in the manifest because it is
      // tooling attachment, not application configuration (§12.1).
      attachedRecordSink = new DebugWireSink({
        level: SEVERITY.trace,
        emit: (frame) => {
          const line = `${JSON.stringify(frame)}\n`;
          void fileSink?.write(line);
          server?.push(line);
        },
      });
      kernel.logging.pipeline.attach(attachedRecordSink);
    },
    emitEvent: pushEvent,
    markReady(kernel: Kernel): void {
      const ports = kernel.getResolvedPorts();
      server?.setEndpoints(ports.map(({ port, transport }) => ({ host: "", port, protocol: transport })));
      // The same fact the handshake above carries, put on the STREAM — a host
      // that routes to this app (a runner standing up a Service and an Ingress)
      // holds a stream and would otherwise have to poll for it, or re-parse the
      // manifest to learn a `ports:` edit landed. Re-emitted per reload, because
      // `markReady` runs once per watch cycle and resolution re-happens.
      pushEvent("Kernel.PortsResolved", { ports: [...ports] });
      openUi();
    },
    stop(kernel?: Kernel): void {
      // Detaching changes the minimum-level gate, so the pipeline recomputes it
      // and propagates the new threshold (§12.1).
      if (attachedRecordSink && kernel) {
        kernel.logging.pipeline.detach(attachedRecordSink);
        attachedRecordSink = undefined;
      }
      stopTee();
      server?.stop();
    },
  };
}

async function buildKernel(
  argv: RunArgv,
  log: Logger,
  cacheRoot: string | null,
  openUrl?: (url: string) => void,
  /** The first kernel of the process starts its `startup` span at process start. */
  fromProcessStart = false,
  /** What `telo run` as the desktop host supplies: the origin socket, the port and need, the secrets. */
  host?: Pick<KernelOptions, "listeners" | "inputs" | "redactedValues" | "carriedPorts">,
  /** Names the kernel as one generation of a `--watch` session. */
  watchGeneration?: string,
): Promise<Kernel> {
  // The manifest cache (populated by `telo install`) wins over the network
  // sources so production images boot without any network I/O. A missing cache
  // file falls through transparently — dev runs and ad-hoc invocations work
  // unchanged.
  // Each source registered later is tried first, so the progress-reporting network
  // sources sit behind the local file and the cache and report only a real fetch.
  const sources: ManifestSource[] = [
    ...defaultTransportRegistry().sources().map(withFetchProgress),
    new LocalFileSource(),
  ];
  // `cacheRoot` is resolved once per invocation (honours TELO_CACHE_DIR) and
  // threaded here, to the kernel, and to persistManifestCache.
  if (cacheRoot) {
    sources.push(
      new LocalManifestCacheSource(
        resolveEntryDir(argv.path) ?? "",
        path.join(cacheRoot, "manifests"),
      ),
    );
  }
  const kernel = new Kernel({
    argv: [...(argv.applicationArgs ?? [])],
    sources,
    childCommand: cliChildCommand(),
    ...(openUrl ? { openUrl } : {}),
    ...(watchGeneration !== undefined ? { watchGeneration } : {}),
    ...(fromProcessStart ? { processStartedAt: performance.timeOrigin } : {}),
    ...host,
  });
  // Pretty controller-download progress. With --verbose, always render
  // (so captured logs/CI output get the lines too); otherwise gate on TTY
  // so CI and the docker service stay silent.
  attachControllerProgress(kernel, log, { force: argv.verbose });
  return kernel;
}

/** Drive the startup profile off the kernel's own lifecycle events, so the phases
 *  follow `kernel.start()` rather than a copy of it. */
function profileKernelStart(
  kernel: Kernel,
  profiler: StartupProfiler,
  destination: string,
  setPhase: (phase: string) => void,
): void {
  kernel.on("Kernel.ResourceInitializationStarting", () => {
    profiler.end("kernelPreparation");
    setPhase("resourceInitialization");
    profiler.start("resourceInitialization");
  });
  kernel.on("Kernel.Initialized", () => profiler.end("resourceInitialization"));
  kernel.on("Kernel.Starting", () => {
    setPhase("targets");
    profiler.start("targets");
  });
  kernel.on("Kernel.Started", async () => {
    profiler.end("targets");
    await writeStartupProfile(destination, profiler.report("started"));
  });
  kernel.on("Kernel.ResourceCreateCompleted", (event) => {
    profiler.recordResourceCreate(event.payload);
  });
  kernel.on("Kernel.ResourceInitializationCompleted", (event) => {
    profiler.recordResourceInitialization(event.payload);
  });
  setPhase("kernelPreparation");
  profiler.start("kernelPreparation");
}

/**
 * Write-through to `<entry-dir>/.telo/cache/manifests/` after a successful load. Same
 * persistence path as `telo install` — reuses `writeManifestCache` so cache
 * contents converge no matter which command populates them. Idempotent: a graph
 * whose files all came from `file://` sources (cache hit) results in no writes,
 * since `cachePathForCanonical` returns null for non-cacheable schemes. On
 * read-only filesystems (e.g. baked Docker images) we surface the error but do
 * not abort — caching is an optimization.
 */
export async function persistManifestCache(
  argv: RunArgv,
  kernel: Kernel,
  log: Logger,
  cacheRoot: string | null,
): Promise<void> {
  // `--no-cache-write`: never write to the (read-only / baked) cache.
  if (!argv.cacheWrite) return;
  if (!cacheRoot) return;
  const graph = kernel.getLoadedGraph();
  if (!graph) return;
  try {
    const entryDir = resolveEntryDir(argv.path) ?? "";
    const manifestsDir = path.join(cacheRoot, "manifests");
    await writeManifestCache(graph, entryDir, manifestsDir);
    await writeNestedOriginDigests(graph, manifestsDir);
  } catch (err) {
    // Warnings belong on stderr — stdout is reserved for the manifest's own
    // output (consumers may pipe `telo run` into jq / a downstream process).
    outErrLine(
      log.err.warn(
        `[manifest-cache] write failed: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }
}

/** The manifest cache written at most once per load — before the first question
 *  when inputs are asked, otherwise after the load succeeds. */
function manifestCacheWriter(
  argv: RunArgv,
  kernel: Kernel,
  log: Logger,
  cacheRoot: string | null,
): () => Promise<void> {
  let written = false;
  return async () => {
    if (written) return;
    written = true;
    await persistManifestCache(argv, kernel, log, cacheRoot);
  };
}

/** The graph is loaded before any input is asked and does not depend on the
 *  answers, so its cache is written first: a run cancelled at the prompt leaves
 *  the next one warm. */
function cacheFirstResolver(
  inputs: ApplicationInputSession,
  writeManifestCache: () => Promise<void>,
): ApplicationInputResolver {
  return async (unresolved) => {
    await writeManifestCache();
    return inputs.resolve(unresolved);
  };
}

/** Format an error as diagnostics on the terminal. Returns the non-warning
 *  count so the single-shot path can pick an exit code while watch keeps going.
 *  The loaded graph is what turns a diagnostic's `origin` into a `file:line:col`
 *  — a static failure's, and a failure that left a dispatch, which the kernel
 *  locates in the declaration of the resource that issued it. `graph` is the one
 *  captured after load, since a run's teardown drops the kernel's. */
function reportError(
  argv: RunArgv,
  error: unknown,
  log: Logger,
  kernel?: Kernel,
  graph?: LoadedGraph,
): number {
  const isUrl = argv.path.startsWith("http://") || argv.path.startsWith("https://");
  const displayPath = isUrl
    ? argv.path
    : path.relative(process.cwd(), path.resolve(process.cwd(), argv.path));
  const attached = (error as any)?.diagnostics as RuntimeDiagnostic[] | undefined;
  const diags: RuntimeDiagnostic[] = kernel
    ? kernel.failureDiagnostics(error)
    : attached?.length
      ? attached
      : [
          {
            message: error instanceof Error ? error.message : String(error),
            code: (error as any)?.code,
          },
        ];
  formatDiagnostics(diags, log, displayPath, graph ?? kernel?.getLoadedGraph());
  const errorCount = countRootErrors(diags);
  const warnCount = diags.filter((d) => d.severity === "warning").length;
  const out = output();
  const parts: string[] = [];
  if (errorCount > 0)
    parts.push(log.err.error(`${errorCount} error${errorCount !== 1 ? "s" : ""}`));
  if (warnCount > 0) parts.push(log.err.warn(`${warnCount} warning${warnCount !== 1 ? "s" : ""}`));
  out.errLine(`\n${parts.join(", ")}`);
  // No envelope, deliberately: `run` is exempt from `-o json`.
  //
  // The kernel runs in-process, and `teeStdio` COPIES the app's stdout/stderr
  // rather than redirecting them — so the app writes to these same two
  // descriptors. An envelope appended after arbitrary app output is unparseable
  // on either stream, which is the exact failure `-o json` exists to remove, and
  // there is no third descriptor to claim. The machine surface for a run is
  // `--debug`, whose wire protocol is framed per event precisely because it
  // shares a stream with the app.
  return errorCount;
}

/**
 * The run `argv` describes once its path is resolved: a manifest runs as given,
 * and a packaged executable runs from its unpacked entry against its payload's
 * sealed cache — its only cache, which the kernel never revalidates and which a
 * run alone may add a module it lacked to — under its payload's analysis key,
 * with env files read from the working directory, so `./orders <args>` and
 * `telo run ./orders <args>` are one run. A run is what reclaims the
 * application's other unpacked trees.
 */
async function resolveRunInput(
  argv: RunArgv,
): Promise<{ argv: RunArgv; executable?: string; packaged?: PackagedInput }> {
  const input = await resolveManifestInput(argv.path, { reclaim: true });
  if (!input.packaged) return { argv };
  // A desktop app's env files are read from its per-user directory, which a first start has not created.
  if (input.packaged.index.desktopHost) createAppDirectory(input.packaged.envAnchor);
  return {
    packaged: input.packaged,
    argv: {
      ...argv,
      path: input.entryPath,
      envAnchor: argv.envAnchor ?? input.packaged.envAnchor,
      cacheDir: argv.cacheDir ?? input.cacheRoot ?? undefined,
      analysisKey: argv.analysisKey ?? input.packaged.index.analysisKey,
    },
    executable: input.packaged.executable,
  };
}

export async function run(given: RunArgv, services: CliServices = defaultCliServices()): Promise<void> {
  if (given.watch && given.startupProfile !== undefined) {
    throw new Error("--startup-profile cannot be used with --watch; a watch session has multiple startup generations.");
  }

  const startupProfile = given.startupProfile;
  const profiler = startupProfile === undefined ? undefined : new StartupProfiler();
  const log = createLogger(given.verbose);
  if (given.watch) {
    await runWatch(given, log, services);
    return;
  }

  let argv: RunArgv;
  let executable: string | undefined;
  let packaged: PackagedInput | undefined;
  try {
    ({ argv, executable, packaged } = await resolveRunInput(given));
  } catch (error) {
    reportError(given, error, log);
    process.exit(1);
  }

  // Resolve the `.telo` cache root once per invocation, then thread it.
  const cacheRoot = argv.cacheDir ?? resolveCacheRoot(argv.path);
  const debug =
    argv.debug || argv.inspect !== undefined
      ? await startDebugSession(argv, log, cacheRoot)
      : undefined;

  // A wait nothing can resolve (and nothing else keeps the event loop alive)
  // drains the process with code 0 before the run finishes; that is a failure.
  let settled = false;
  let desktop: DesktopHostSession | undefined;
  process.once("exit", () => {
    desktop?.removeNow();
    if (settled) return;
    outErrLine(
      "telo run: the process ran out of work before the application finished — something it was waiting for can never happen.",
    );
    process.exitCode = 1;
  });

  // As the desktop host, the inputs are asked in a form in its window instead (below).
  let inputs = inputSessionFor(argv);
  // Held outside the try so the catch can reach the loaded graph a static
  // failure's location resolves against.
  let bootedKernel: Kernel | undefined;
  let loadedGraph: LoadedGraph | undefined;
  let loaded = false;
  let share: ShareSession | undefined;
  let phase = "kernelCreate";
  try {
    // Env files first: whether `telo run` is the desktop host depends on what
    // they set, and the host is set up before the kernel exists.
    phase = "envFiles";
    profiler?.start("envFiles");
    const env = await applyEnvFiles(argv.envAnchor ?? argv.path, argv.debug);
    profiler?.end("envFiles");

    const taken = await shareFor(given, services, log);
    if (taken === "refused") {
      settled = true;
      debug?.stop();
      process.exit(process.exitCode || 1);
    }
    share = taken;
    const openUrl = openUrlHookFor(argv, debug, share);

    const hosting = await hostDesktop(given.path, argv, env, executable, packaged, log);
    if (hosting === "refused" || hosting === "running") {
      settled = true;
      debug?.stop();
      if (hosting === "refused") process.exit(process.exitCode || 1);
      return;
    }
    desktop = hosting;
    if (desktop) inputs = argv.input === false ? undefined : new ApplicationInputSession(desktop.inputPrompter());
    else applyDefaultStateDirectory(argv, packaged);
    bindSeedOffer(inputs, argv, env, log);

    profiler?.start("kernelCreate");
    const kernel = await buildKernel(argv, log, cacheRoot, openUrl, true, desktop?.kernelOptions());
    profiler?.end("kernelCreate");
    bootedKernel = kernel;
    debug?.attach(kernel);
    desktop?.attachLogger(kernel.logging.kernelLogger());
    const shutdown = () => {
      // Cooperatively cancel the boot run first (so honoring targets / in-flight
      // invoke trees stop early), then unblock the idle wait for graceful exit.
      kernel.cancel("interrupted");
      kernel.forceIdle();
      desktop?.interrupt();
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    share?.onFailure((refusal) => {
      printShareRefusal(refusal, log);
      shutdown();
    });
    const host = desktop;
    if (host) {
      // A stop the host asks for during startup is acted on once startup ends
      // (`Kernel.Started`), never in the middle of the boot.
      let started = false;
      let stopAsked = false;
      kernel.on("Kernel.Started", () => {
        started = true;
        host.startupCompleted();
        if (stopAsked) setImmediate(shutdown);
      });
      host.onStop(() => (started ? shutdown() : (stopAsked = true)));
    }

    phase = "load";
    profiler?.start("load");
    const writeManifestCacheOnce = manifestCacheWriter(argv, kernel, log, cacheRoot);
    await kernel.load(argv.path, {
      cacheDir: cacheRoot,
      writeCache: argv.cacheWrite,
      ...(argv.analysisKey !== undefined ? { analysisKey: argv.analysisKey } : {}),
      ...(inputs ? { inputResolver: cacheFirstResolver(inputs, writeManifestCacheOnce) } : {}),
    });
    profiler?.end("load");
    loaded = true;
    await desktop?.inputsAccepted();
    loadedGraph = kernel.getLoadedGraph();
    warnSensitiveValues(kernel, env);
    if (answerApplicationHelp(kernel)) {
      await kernel.teardown();
      await desktop?.close();
      await share?.close();
      debug?.stop(kernel);
      settled = true;
      return;
    }
    // A form in a window has no env file a person chose, so nothing is offered for saving.
    if (inputs && !desktop) await offerToSave(argv, inputs, env, log);
    phase = "manifestCachePersist";
    profiler?.start("manifestCachePersist");
    await writeManifestCacheOnce();
    profiler?.end("manifestCachePersist");
    debug?.markReady(kernel);
    share?.loaded(kernel);

    // `--inspect` launches an inspector to look at the running app, so hold it
    // open even after a one-shot app goes idle — otherwise it exits before it can
    // be inspected. The kernel hold keeps `start()` from resolving, but a pending
    // `waitForIdle()` promise doesn't keep the event loop alive and the inspect
    // server unrefs its socket — so ref a timer to keep the process up. SIGINT's
    // `forceIdle()` resolves `start()`, then we clear the timer for a clean exit.
    // (`--debug` is a fire-and-forget log; it keeps exiting on idle as before.)
    let inspectKeepAlive: ReturnType<typeof setInterval> | undefined;
    if (argv.inspect !== undefined) {
      kernel.acquireHold("inspect");
      inspectKeepAlive = setInterval(() => {}, 2 ** 30);
      log.info("[inspect] holding the application open — press Ctrl+C to exit");
    }

    if (profiler && startupProfile !== undefined) {
      profileKernelStart(kernel, profiler, startupProfile, (nextPhase) => {
        phase = nextPhase;
      });
    }
    try {
      await kernel.start();
    } finally {
      if (inspectKeepAlive) clearInterval(inspectKeepAlive);
    }
    // An application that ended on its own, or was stopped, closes its windows
    // and tray icons with the host.
    await desktop?.close();
    settled = true;
    // start() resolves once the app is idle/torn down (incl. via the SIGINT
    // handler's forceIdle). Stop the debug server so its SSE sockets + heartbeats
    // don't keep the process alive past here.
    debug?.stop(kernel);
    await share?.close();
    const exitCode = share?.lost ? 1 : kernel.exitCode || (desktop?.exitCode ?? 0);
    // Not `process.exit()`: it drops what the app still has queued on a piped stdout/stderr.
    if (exitCode !== 0) process.exitCode = exitCode;
  } catch (error) {
    settled = true;
    if (profiler && startupProfile !== undefined) {
      try {
        await writeStartupProfile(startupProfile, profiler.report("failed", phase));
      } catch (profileError) {
        outErrLine(
          `startup profile write failed: ${profileError instanceof Error ? profileError.message : String(profileError)}`,
        );
      }
    }
    if (error instanceof InputInterrupted) {
      await desktop?.close();
      debug?.stop();
      outErrLine();
      process.exit(130);
    }
    // Emitted BEFORE the sinks are torn down, or the one frame naming the cause
    // never reaches a consumer.
    emitRunFailed(debug, loaded ? "start" : "load", error);
    debug?.stop();
    reportError(argv, error, log, bootedKernel, loadedGraph);
    hintUnresolvedInputs(error, inputs, argv);
    await share?.close();
    if (desktop) {
      // `--no-input` never waits for a person: missing inputs are refused as ever.
      const waits = !(argv.input === false && (unresolvedInputsOf(error)?.length ?? 0) > 0);
      if (waits) await showBootRefusal(desktop, () => {
        reportError(argv, error, createLogger(log.verbose), bootedKernel, loadedGraph);
        hintUnresolvedInputs(error, inputs, argv);
      });
      await desktop.close();
    }
    process.exit(1);
  }
}

/**
 * The share `--share` takes before the kernel is built, or `undefined` for a run
 * that does not share. `--share-control-plane` without `--share` never gets here: the
 * argument parser refuses it.
 */
async function shareFor(
  given: RunArgv,
  services: CliServices,
  log: Logger,
): Promise<ShareSession | undefined | "refused"> {
  if (given.share === undefined) return undefined;
  return takeShare({
    manifest: given.path,
    name: given.share,
    controlPlane: given.shareControlPlane,
    env: process.env,
    services,
    log,
    offer: terminalSignInOffer({ input: given.input, stdin: process.stdin, stderr: process.stderr }),
  });
}

/**
 * The diagnostics are already on the terminal; the host's window shows them too
 * and the run ends when the user closes it (or the helper ends, or the process is
 * told to stop) — closing it unread would be the window going away with the news.
 */
async function showBootRefusal(desktop: DesktopHostSession, print: () => void): Promise<void> {
  const dismissed = desktop.showRefusal(captureOutput(print));
  let onSignal: (() => void) | undefined;
  const signalled = new Promise<void>((resolve) => {
    onSignal = resolve;
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
  try {
    await Promise.race([dismissed, signalled]);
  } finally {
    process.removeListener("SIGINT", onSignal!);
    process.removeListener("SIGTERM", onSignal!);
  }
}

/**
 * `telo run` as the desktop host, when the root declares a `Telo.DesktopHost`
 * need and the environment sets neither of its fields: set up before the
 * kernel, which is handed what it supplies. `undefined` when it is not the host;
 * `running` when another start of the same application holds its lock — that
 * start shows its windows, and this one prints the line and ends with 0.
 */
async function hostDesktop(
  manifest: string,
  argv: RunArgv,
  env: AppliedEnvFiles,
  executable: string | undefined,
  packaged: PackagedInput | undefined,
  log: Logger,
): Promise<DesktopHostSession | undefined | "running" | "refused"> {
  const reading = await readDesktopHostNeed(manifest, argv.path, process.env, log);
  if (reading.kind === "none") return undefined;
  if (reading.kind === "refused") return "refused";
  const version = cliVersion();
  if (!version) throw new DesktopHostUnavailable("this telo does not know its own version, so it cannot choose its helper");
  const hidden = new Set([...env.applied, ...reading.need.declaredEnv]);
  const start = await startDesktopHost({
    need: reading.need,
    source: executable ?? entryFilePath(argv.path),
    version,
    env: process.env,
    helperEnv: Object.fromEntries(Object.entries(process.env).filter(([name]) => !hidden.has(name))),
    openExternal: (url) => openBrowser(url),
    ...(packaged && packagedHelperPath(packaged) ? { packagedHelperPath: packagedHelperPath(packaged)! } : {}),
  });
  if (start.kind === "running") {
    output().line(start.line);
    return "running";
  }
  // The host's state directory and seed come from its per-user directory; a
  // packaged app also lives in it — the helper and the lock were reached by
  // absolute paths, so moving now disturbs neither.
  try {
    const appDirectory = desktopAppDirectory(reading.need.identifier, { env: process.env });
    if (appDirectory) applyDesktopHostValues(appDirectory, process.env);
    if (packaged?.index.desktopHost) {
      enterPackagedDesktopStart({ identifier: reading.need.identifier, env: process.env });
    }
  } catch (err) {
    await start.host.close();
    throw err;
  }
  return start.host;
}

/**
 * The session that asks for an input nothing supplies — only when a person is
 * at the terminal, which is both stdin and stderr being one, and `--no-input`
 * was not given. Runners and scripts get the refusal instead.
 */
function inputSessionFor(argv: RunArgv): ApplicationInputSession | undefined {
  if (!personIsAtTerminal({ input: argv.input, stdin: process.stdin, stderr: process.stderr })) return undefined;
  return new ApplicationInputSession(terminalPrompter(process.stdin, output()));
}

function openUrlHookFor(
  argv: RunArgv,
  debug: DebugSession | undefined,
  share: ShareSession | undefined,
): ((url: string) => void) | undefined {
  return createOpenUrlHook({
    input: argv.input,
    stdin: process.stdin,
    stderr: process.stderr,
    ...(debug ? { emit: (url) => debug.emitEvent("Kernel.OpenUrlRequested", { url }) } : {}),
    ...(share ? { open: (url: string) => share.open(url, (address) => openBrowser(address)) } : {}),
  });
}

/** Where a seed the person agrees to generate is kept: the run's sensitive env file. */
function bindSeedOffer(
  inputs: ApplicationInputSession | undefined,
  argv: RunArgv,
  env: AppliedEnvFiles,
  log: Logger,
): void {
  if (!inputs) return;
  const remote = argv.envAnchor === undefined && /^https?:\/\//i.test(argv.path);
  inputs.seedOffer = {
    directory: remote ? undefined : anchorDirectory(argv.envAnchor ?? argv.path),
    envFiles: env.resolution.entries,
    log,
  };
}

/** With nothing naming `TELO_HOST_STATE_DIR`, a plain run keeps its durable state under its workspace. */
function applyDefaultStateDirectory(argv: RunArgv, packaged: PackagedInput | undefined): void {
  const named = process.env[STATE_DIR_HOST_VALUE];
  if (named !== undefined && named !== "") return;
  process.env[STATE_DIR_HOST_VALUE] = defaultRunStateDirectory({
    entry: argv.path,
    packaged: packaged !== undefined,
    cwd: process.cwd(),
  });
}

/** Once the kernel has accepted the answers, offer to keep them — written beside
 *  the env files the run read, nothing for a manifest that is a URL. */
async function offerToSave(
  argv: RunArgv,
  inputs: ApplicationInputSession,
  env: AppliedEnvFiles,
  log: Logger,
): Promise<void> {
  const remote = argv.envAnchor === undefined && /^https?:\/\//i.test(argv.path);
  await offerToSaveAnswers(inputs.takeFresh(), {
    directory: remote ? undefined : anchorDirectory(argv.envAnchor ?? argv.path),
    envFiles: env.resolution.entries,
    prompter: inputs.prompter,
    log,
  });
}

/** A refusal for missing values with nothing to ask names the two ways out. */
function hintUnresolvedInputs(
  error: unknown,
  inputs: ApplicationInputSession | undefined,
  argv: RunArgv,
): void {
  const unresolved = unresolvedInputsOf(error);
  if (inputs || !unresolved || unresolved.length === 0) return;
  outErrLine(unresolvedInputsHint(unresolved, argv.input === false));
}

/** `--help` among the application's arguments: print the usage its `arg:`
 *  bindings describe instead of running it. The usage IS the answer in every
 *  output format, so it is written verbatim. */
function answerApplicationHelp(kernel: Kernel): boolean {
  const help = kernel.applicationHelp;
  if (help === undefined) return false;
  output().raw(help);
  return true;
}

/**
 * The one thing a watching consumer cannot otherwise learn: that this generation
 * never reached a running state, and why. `Kernel.Starting` / `Kernel.Started` /
 * `Kernel.Stopped` describe a run that got as far as starting; a manifest that
 * fails to LOAD emits none of them, and a boot failure emits `Starting` and then
 * nothing — so a consumer projecting run outcomes would show either silence or a
 * generation stuck at `started` forever, with the reason only on the terminal.
 *
 * One event name for both, carrying `phase`, because a consumer projects them to
 * the same outcome and a second name would split one outcome in two. A dotted
 * event name obliges no other runtime — the vocabulary inside an event frame is
 * already open, where the frame-kind set is the conformance contract every kernel
 * must implement.
 */
function emitRunFailed(
  debug: DebugSession | undefined,
  phase: "load" | "start",
  error: unknown,
): void {
  if (!debug) return;
  const diagnostics = (error as { diagnostics?: RuntimeDiagnostic[] })?.diagnostics;
  const code = (error as { code?: string })?.code ?? diagnostics?.find((d) => d.code)?.code;
  const unresolved = unresolvedInputsOf(error);
  debug.emitEvent("Kernel.RunFailed", {
    phase,
    ...(code ? { code } : {}),
    message: error instanceof Error ? error.message : String(error),
    // The inputs a missing-values refusal names, so a host can ask for them.
    ...(unresolved ? { unresolved } : {}),
  });
}

/**
 * Watch mode. A kernel is built once and kept: on a change it reconciles what it
 * runs with the files (`Kernel.reconcile`), replacing only what changed, and a
 * new kernel is built only when it cannot — the application document changed, the
 * reconcile failed after it had begun, or nothing running is left to keep (the
 * application finished, was still booting, or never booted). A refused edit
 * touches nothing and the application goes on. The session takes no hold of its
 * own, so a one-shot application runs to completion and teardown
 * (`Kernel.Stopped` carrying its exit code) and the session then waits for the
 * next change, kept alive by its watchers and the `--inspect` endpoint; a Service
 * holds the kernel itself. A load/boot failure is reported but does not exit; we
 * keep watching so the next edit retries.
 *
 * A desktop app is hosted by one host session for the whole watch session
 * (`kernel/specs/desktop-host.md` §5.10): a rebuilt kernel's desktop need is read
 * before it is built, and what a replaced kernel held stays up for the next one
 * to adopt; a reconcile keeps its windows and adopts them in place.
 *
 * The path is resolved again every cycle. For a packaged executable the file
 * that changes is the executable — its unpacked tree never does — so it is the
 * one file watched, and a rebuilt binary reloads from its own new tree.
 */
async function runWatch(given: RunArgv, log: Logger, services: CliServices): Promise<void> {
  // The first resolution fixes what the session shares: where env files are
  // read, the debug log, and the inspect endpoint.
  let first: Awaited<ReturnType<typeof resolveRunInput>>;
  try {
    first = await resolveRunInput(given);
  } catch (error) {
    reportError(given, error, log);
    process.exit(1);
  }
  const env = await applyEnvFiles(first.argv.envAnchor ?? first.argv.path, given.debug);
  // Before any kernel boots and hides the names the application binds.
  const startEnv: NodeJS.ProcessEnv = { ...process.env };
  const version = cliVersion();
  // The share is taken once and its tunnel outlives every reload.
  const taken = await shareFor(given, services, log);
  if (taken === "refused") process.exit(process.exitCode || 1);
  const share = taken;
  const sessionCacheRoot = first.argv.cacheDir ?? resolveCacheRoot(first.argv.path);
  // One inspect endpoint for the whole watch session — reloads re-attach the
  // rebuilt kernel to it (see startDebugSession), so the UI connection survives.
  const debug =
    given.debug || given.inspect !== undefined
      ? await startDebugSession(first.argv, log, sessionCacheRoot)
      : undefined;
  const openUrl = openUrlHookFor(given, debug, share);
  // Assigned sockets outlive each generation, so an edit keeps every port's number.
  const carriedPorts = new AssignedPortCarry();

  let stopping = false;
  let signalChange: (() => void) | null = null;
  let currentKernel: Kernel | null = null;
  /** A change that arrived while no cycle was waiting on a gate — teardown and
   *  the next load take seconds, and resolving an already-settled promise is a
   *  no-op, so the edit would be lost. The next cycle consumes it instead. */
  let pendingChange = false;

  // One watcher set for the whole session — see createWatcherSet. A change
  // resolves the current cycle's `changed` gate; cycles re-read `signalChange`
  // so the same watcher drives every reload.
  const notifyChange = () => {
    if (signalChange) signalChange();
    else pendingChange = true;
  };
  const watchers = createWatcherSet(log, notifyChange);

  const desktop = new WatchedDesktopHost({
    startEnv,
    envApplied: env.applied,
    plainStateDirectory: defaultRunStateDirectory({ entry: first.argv.path, packaged: first.packaged !== undefined, cwd: process.cwd() }),
    source: first.executable ?? entryFilePath(given.path),
    ...(version ? { version } : {}),
    ...(first.packaged ? { packaged: first.packaged } : {}),
    ...(first.packaged && packagedHelperPath(first.packaged) ? { packagedHelperPath: packagedHelperPath(first.packaged)! } : {}),
    openExternal: (url) => openBrowser(url),
    log,
    onStop: () => {
      if (!stopping) requestStop();
    },
  });
  process.once("exit", () => desktop.host?.removeNow());

  const requestStop = () => {
    stopping = true;
    log.info("\n[watch] stopping...");
    watchers.cleanup();
    debug?.stop(currentKernel ?? undefined);
    desktop.host?.interrupt();
    currentKernel?.cancel("interrupted");
    currentKernel?.forceIdle();
    notifyChange();
  };
  process.once("SIGINT", requestStop);
  process.once("SIGTERM", requestStop);
  share?.onFailure((refusal) => {
    printShareRefusal(refusal, log);
    requestStop();
  });

  // One session for every reload: a reload asks only for what it has not
  // been told, or for what it refuses — in the desktop host's startup window
  // while it runs, else at the terminal when a person is there.
  const terminal = personIsAtTerminal({ input: given.input, stdin: process.stdin, stderr: process.stderr })
    ? terminalPrompter(process.stdin, output())
    : undefined;
  const inputs = given.input === false ? undefined : new ApplicationInputSession(desktop.prompter(terminal));
  bindSeedOffer(inputs, first.argv, env, log);

  // Watch the entry up-front so an edit during the first (possibly slow) load
  // still queues a reload; the graph's full file set is added after each load.
  watchers.sync(new Set([first.executable ?? entryFilePath(given.path)]));

  /** The promise of the next change. Saves made while a cycle runs are that cycle's own
   *  once it has read the files; those made before — while a kernel is built, or
   *  waiting on nothing — are kept for the gate to answer at once. */
  const changeGate = (keepPending: boolean): Promise<void> => {
    const gate = new Promise<void>((resolve) => {
      // Clearing the slot on resolve is what routes a later change into
      // `pendingChange` instead of onto this already-settled gate.
      signalChange = () => {
        signalChange = null;
        resolve();
      };
    });
    const pending = keepPending && pendingChange;
    pendingChange = false;
    if (pending) notifyChange();
    return gate;
  };

  type Prepared =
    | { input: Awaited<ReturnType<typeof resolveRunInput>>; reading: WatchedNeedReading }
    | { failed: unknown };
  const prepare = async (resolved?: Awaited<ReturnType<typeof resolveRunInput>>): Promise<Prepared> => {
    try {
      const input = resolved ?? (await resolveRunInput(given));
      return { input, reading: await desktop.read(given.path, input.argv.path) };
    } catch (error) {
      return { failed: error };
    }
  };

  /** Why the next kernel is built, printed before it is: nothing is built for the first. */
  let restartReason: string | undefined;
  let ready: Prepared | undefined = await prepare(first);
  while (!stopping) {
    // A change made while the kernel loads and boots, or while nothing runs, is the next cycle's.
    let changed = changeGate(true);

    if (restartReason !== undefined) {
      log.info(log.ok(`[watch] restarting: ${restartReason}`));
      restartReason = undefined;
    }
    const cyclePrepared = ready ?? (await prepare());
    ready = undefined;
    if ("failed" in cyclePrepared) {
      // A binary being rewritten does not unpack until the write completes.
      reportError(given, cyclePrepared.failed, log);
      await changed;
      restartReason = NOT_RUNNING;
      continue;
    }
    const { input, reading } = cyclePrepared;
    const { argv: cycle, executable } = input;
    if (reading.kind === "refused") {
      // Its refusals are printed; the host's window shows them too.
      emitRunFailed(debug, "load", new Error(reading.text));
      desktop.host?.replaceGeneration();
      if (desktop.host) void desktop.host.showRefusal(reading.text);
      await changed;
      restartReason = NOT_RUNNING;
      continue;
    }
    try {
      const applied = await desktop.apply(reading);
      if (applied.kind === "running") {
        output().line(applied.line);
        requestStop();
        break;
      }
    } catch (error) {
      emitRunFailed(debug, "load", error);
      reportError(cycle, error, log);
      await changed;
      restartReason = NOT_RUNNING;
      continue;
    }
    const host = desktop.host;
    const asking = inputs && (host || terminal) ? inputs : undefined;

    const cacheRoot = cycle.cacheDir ?? resolveCacheRoot(cycle.path);
    // The first generation of a kernel: pages open on the previous one reload.
    const kernel = await buildKernel(cycle, log, cacheRoot, openUrl, false, { ...host?.kernelOptions(), carriedPorts }, randomUUID());
    debug?.attach(kernel);
    currentKernel = kernel;
    if (host) {
      host.attachLogger(kernel.logging.kernelLogger());
      kernel.on("Kernel.Started", () => host.startupCompleted());
      // A boot that fails tears down after its refusal is shown: what the generation adopted stays.
      kernel.on("Kernel.Stopping", () => {
        if (!stopping) host.keepOpen();
      });
    }
    // The diagnostics are on the terminal; the host's window shows them too, and waits for nothing.
    const showRefusal = (print: () => void) => {
      if (host) void host.showRefusal(captureOutput(print));
    };

    const writeManifestCacheOnce = manifestCacheWriter(cycle, kernel, log, cacheRoot);
    let readSince = Date.now();
    try {
      await kernel.load(cycle.path, {
        cacheDir: cacheRoot,
        writeCache: cycle.cacheWrite,
        ...(cycle.analysisKey !== undefined ? { analysisKey: cycle.analysisKey } : {}),
        ...(asking ? { inputResolver: cacheFirstResolver(asking, writeManifestCacheOnce) } : {}),
      });
      await host?.inputsAccepted();
      warnSensitiveValues(kernel, env);
      const graph = kernel.getLoadedGraph();
      if (answerApplicationHelp(kernel)) {
        requestStop();
        await kernel.teardown();
        await desktop.stop();
        await carriedPorts.close();
        await share?.close();
        return;
      }
      // A form in a window has no env file a person chose, so nothing is offered for saving.
      if (asking && !host) await offerToSave(cycle, asking, env, log);
      await writeManifestCacheOnce();
      debug?.markReady(kernel);
      share?.loaded(kernel);
      const watched = async () =>
        watchers.sync(executable !== undefined ? new Set([executable]) : await collectWatchFiles(kernel), readSince);
      log.info(`[watch] watching ${await watched()} file(s)`);

      // start() resolves once the app is idle — a one-shot app when its targets
      // finish, a Service only when a change forces it — and has torn the
      // generation down by then. Errors are reported, not thrown.
      let finished = false;
      let started = false;
      let refusalShown = false;
      const endedWhileEdited = async () => {
        await startPromise;
        log.info(`[watch] finished with exit code ${kernel.exitCode}; waiting for changes`);
        restartReason = FINISHED;
      };
      kernel.on("Kernel.Started", () => {
        started = true;
      });
      const startPromise = kernel
        .start()
        .catch((err) => {
          emitRunFailed(debug, "start", err);
          reportError(cycle, err, log, kernel, graph);
          showRefusal(() => reportError(cycle, err, createLogger(log.verbose), kernel, graph));
        })
        .finally(() => {
          finished = true;
        });

      // Each change while the application runs is one cycle: the kernel reconciles
      // what it runs with the files, and only a kernel that cannot is built again.
      for (;;) {
        await Promise.race([changed, startPromise]);
        if (stopping) break;
        if (finished) {
          log.info(`[watch] finished with exit code ${kernel.exitCode}; waiting for changes`);
          await changed;
          restartReason = started ? FINISHED : NOT_RUNNING;
          break;
        }
        if (!started) {
          restartReason = NOT_RUNNING;
          break;
        }
        // The application is ending: the save is answered by running it again.
        if (kernel.stopping) {
          await endedWhileEdited();
          break;
        }
        // A packaged executable is replaced whole; its unpacked tree is the new one.
        if (executable !== undefined) {
          restartReason = DOCUMENT_CHANGED;
          break;
        }
        // Saves from here on are the next cycle's, however many arrive.
        changed = changeGate(false);
        readSince = Date.now();
        host?.beginReconcile();
        let outcome: ReconcileOutcome | undefined;
        let failure: unknown;
        let reconcileFailed = false;
        try {
          outcome = await kernel.reconcile({ watchGeneration: randomUUID() });
        } catch (error) {
          failure = error;
          // What it unwound is not coming back under this kernel: the next one adopts what it kept.
          if ((error as { code?: unknown })?.code === "ERR_RECONCILE_FAILED") {
            reconcileFailed = true;
            host?.replaceGeneration();
          }
        } finally {
          await host?.endReconcile();
        }
        if (stopping) break;
        // The application finished while the edit was being built: it runs again with the edit.
        // A reconcile that failed after it began takes the kernel down itself, and is answered below.
        if (kernel.stopping && !reconcileFailed && (failure !== undefined || outcome!.restartRequired !== undefined)) {
          await endedWhileEdited();
          break;
        }
        if (failure !== undefined) {
          reportError(cycle, failure, log, kernel, kernel.failureGraph(failure));
          if (reconcileFailed) {
            restartReason = RECONCILIATION_FAILED;
            break;
          }
          // Nothing was touched: the application goes on as it was.
          log.info(log.ok(KEEPING));
          refusalShown = true;
          if (host) void host.showReconcileRefusal(captureOutput(() => reportError(cycle, failure, createLogger(log.verbose), kernel, kernel.failureGraph(failure))));
        } else if (outcome!.restartRequired !== undefined) {
          restartReason = outcome!.restartRequired;
          break;
        } else {
          log.info(log.ok(reloadedLine(outcome!)));
          // An import added by the edit is cached as the first load's are.
          await persistManifestCache(cycle, kernel, log, cacheRoot);
          // The refusal the window showed is answered by an edit the application took.
          if (refusalShown) host?.startupCompleted();
          refusalShown = false;
        }
        await watched();
      }
      if (!finished) {
        // The next generation's need is read once this one is down.
        if (!stopping) desktop.host?.replaceGeneration();
        kernel.cancel(stopping ? "interrupted" : "reload");
        kernel.forceIdle();
      }
      await startPromise;
    } catch (error) {
      if (error instanceof InputInterrupted) {
        process.exitCode = 130;
        if (!stopping) requestStop();
        await kernel.teardown();
        break;
      }
      // Load failed before start(); report and wait for an edit before retrying.
      emitRunFailed(debug, "load", error);
      reportError(cycle, error, log, kernel);
      hintUnresolvedInputs(error, asking, cycle);
      showRefusal(() => {
        reportError(cycle, error, createLogger(log.verbose), kernel);
        hintUnresolvedInputs(error, asking, cycle);
      });
      // What the refused load did read — a file it imports, one that failed — is watched too.
      if (executable === undefined && kernel.getEntryUrl() !== undefined) watchers.sync(await collectWatchFiles(kernel), readSince);
      await kernel.teardown();
      await changed;
      restartReason = NOT_RUNNING;
    } finally {
      host?.detachLogger();
    }
  }
  await desktop.stop();
  await carriedPorts.close();
  await share?.close();
  if (share?.lost || desktop.exitCode !== 0) process.exitCode = 1;
}

const NOT_RUNNING = "the application was not running";
const DOCUMENT_CHANGED = "the application document changed";
const FINISHED = "the application had finished";
const RECONCILIATION_FAILED = "reconciliation failed";
const KEEPING = "[watch] keeping the running application; waiting for changes";
const SHOWN_NAMES = 10;

/** What a reconcile did, as one line: what it rebuilt or removed, at most ten names. */
function reloadedLine(outcome: ReconcileOutcome): string {
  const names = [...outcome.reinitialized, ...outcome.removed];
  if (names.length === 0) return "[watch] nothing to reload";
  const more = names.length - SHOWN_NAMES;
  return `[watch] reloaded ${names.slice(0, SHOWN_NAMES).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** `telo run`'s own options. Declared once: yargs registers this table and
 *  `run-invocation.ts` reads it to find where the application's arguments begin. */
export const RUN_OPTIONS = {
  debug: {
    type: "boolean",
    describe:
      "Write a .telo.debug.jsonl event log where the env files are read: next to the manifest, or the working directory for a packaged executable.",
  },
  inspect: {
    type: "string",
    describe:
      "Start the live inspection endpoint. Optional [host:]port (default 127.0.0.1:9230); a bare host is written --inspect=<host>.",
  },
  "startup-profile": {
    type: "string",
    requiresArg: true,
    describe: "Write a JSON startup timing report to <file>, without enabling debug tracing.",
  },
  open: {
    type: "boolean",
    default: true,
    describe: "With --inspect, auto-open the UI in a browser. Use --no-open to suppress.",
  },
  input: {
    type: "boolean",
    default: true,
    describe:
      "At a terminal, ask for each application input nothing supplies. Use --no-input to refuse them instead.",
  },
  share: {
    type: "string",
    describe:
      "Share every tcp port publicly through a control plane, and answer the application's Telo.PublicUrl needs from the share. Optional share name, written --share=<name>; without one each copy of the manifest gets its own share.",
  },
  "share-control-plane": {
    type: "string",
    requiresArg: true,
    describe:
      "The control plane a share goes to, with --share: else TELO_SHARE_CONTROL_PLANE, else the only non-loopback one this machine is signed in to, else https://cp.telo.run.",
  },
  // Registered only so the argument split takes its value; the parser refuses it.
  "share-runner": { type: "string", requiresArg: true, hidden: true, describe: "Removed: use --share-control-plane <address>." },
} satisfies Record<string, Options>;

/** Before the path, `--inspect`'s optional value is read only when it has the
 *  shape of a port, so the manifest is never taken as a host. */
export const RUN_OPTIONAL_VALUE_SHAPES: Record<string, RegExp> = {
  inspect: /^(\[[^\]]+\]:\d+|[^\s/\\]*:\d+|\d+)$/,
  // Never a separate token, which could be the manifest: a name is written `--share=<name>`.
  share: /(?!)/,
};

/** `applicationArgs` is every token after the manifest path — the application's
 *  own command line, split off before yargs parses (`run-invocation.ts`). */
export function runCommand(yargs: Argv, applicationArgs: readonly string[], services: CliServices): Argv {
  return yargs.command(
    ["run <path>", "$0 <path>"],
    "Run a Telo application: telo run [options] <path> [application arguments]. Every argument after the path is the application's, read against the `arg:` bindings it declares — `telo run <path> --help` lists them.",
    (y) =>
      y
        .positional("path", {
          describe:
            "Path to YAML manifest, directory containing telo.yaml, packaged executable, or HTTP(S) URL",
          type: "string",
          demandOption: true,
        })
        .options(RUN_OPTIONS)
        .check((argv) => {
          if (argv["share-runner"] !== undefined) throw new Error("--share-runner was removed: use --share-control-plane <address>");
          if (argv["share-control-plane"] !== undefined && argv.share === undefined) {
            throw new Error("--share-control-plane needs --share");
          }
          return true;
        }),
    async (argv) => {
      await run({ ...(argv as any), applicationArgs }, services);
    },
  );
}
