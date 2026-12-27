import {
  ControllerInstance,
  type Logger,
  decodeTypedFrame,
  encodeTypedFrame,
  InvokeError,
  setFailureFrames,
  type FailureFrame,
  isTextRecord,
  markUnretryable,
  RuntimeError,
  writePlainJson,
  type FunctionContext,
} from "@telorun/sdk";
import { execFile } from "child_process";
import { createHash } from "crypto";
import * as fs from "fs/promises";
import { createRequire } from "module";
import { PackageURL } from "packageurl-js";
import * as path from "path";
import { fileURLToPath } from "url";
import { promisify } from "util";

import { publishCacheDirectory } from "../cache-entries.js";
import { hostEnv } from "../host-env.js";
import { withoutHostValues } from "../host-values.js";
import {
  CARGO_REQUIREMENT,
  isCommandNotFound,
  missingToolMessage,
} from "./controller-tool-requirements.js";
// Type-only, so the cycle with the dispatcher that imports this loader is erased.
import type { ControllerWorkReporter } from "../controller-loader.js";
import { holdBuild, namedKey, reclaimAfterPlacing, replaceBuildIndex } from "./superseded-builds.js";

const execFileAsync = promisify(execFile);
const requireFromHere = createRequire(import.meta.url);

/**
 * Recoverable resolution failure — the loader could not find the artifact in the
 * environment (missing rustc, missing local_path, missing prebuilt dylib in dist
 * mode). The dispatcher may try the next candidate when wildcard fallback is
 * enabled. Distinguished from `RuntimeError("ERR_CONTROLLER_BUILD_FAILED" | …)`
 * which is non-recoverable: those mean user code is broken and must surface.
 */
export class ControllerEnvMissingError extends Error {
  readonly _envMissing = true as const;
  constructor(message: string) {
    super(message);
    this.name = "ControllerEnvMissingError";
  }
}

/**
 * Process-lifetime cache of resolved native modules keyed by the realpath of
 * the crate directory. The first call for a given crate does the cargo build,
 * library publication, and `require()` work; subsequent calls (e.g. a second kernel
 * registering the same controller, or two manifests reaching the crate via
 * different — possibly symlinked — paths) skip straight to the cached module.
 *
 * Beyond the obvious cost saving, it keeps one crate one loaded addon per
 * process: a second `require()` of a rebuilt library would load a second copy
 * beside the first, whose class instances the first's finalize callbacks never
 * see. Keying on the canonical
 * crate path (not on the caller's baseUri) ensures two distinct paths that
 * point at the same crate share one cache entry.
 */
/**
 * Holds the *raw* `require()`'d module object — i.e. the flat export bag
 * returned by the napi addon — keyed by canonical crate path. The PURL
 * fragment (`#entry`) projects out a sub-export at call time; caching the
 * raw module here means two PURLs that differ only by fragment share one
 * cargo build / one mmap of the dylib, instead of paying for either twice.
 */
const _napiModuleCache = new Map<string, any>();

interface BuildAndLoadResult {
  rawModule: any;
  nodePath: string;
}

/**
 * Single-flight dedupe for concurrent loads of the same crate. Without this,
 * two callers (e.g. parallel test kernels) both miss the module cache and both
 * run cargo over one target directory. Keeping the in-flight promise here lets
 * late arrivals await the in-progress load and read from the populated module
 * cache when it resolves.
 */
const _napiInFlight = new Map<string, Promise<BuildAndLoadResult>>();

/**
 * @internal Slow-path entry counter — the regression test for concurrent
 * loads asserts this stays at 1 across N parallel callers, proving the
 * single-flight gate held. Production code never reads it.
 */
let _napiBuildAttempts = 0;
export function __getNapiBuildAttempts(): number {
  return _napiBuildAttempts;
}
export function __resetNapiLoaderForTest(): void {
  _napiBuildAttempts = 0;
  _napiModuleCache.clear();
  _napiInFlight.clear();
}

/**
 * Which branch of the resolver served this load.
 *
 * - `cache`      — process-lifetime in-memory hit on `_napiModuleCache`.
 * - `local`      — `local_path` qualifier; cargo was invoked but the work
 *                  is conceptually equivalent to "found source on disk and
 *                  used it" (parallel to the npm `local_path` branch). The
 *                  CLI silences these by default; the first cold build on
 *                  a fresh checkout is silent for the same reason.
 * - `cargo-build`— reserved for distribution-mode resolution (fetch from a
 *                  registry + compile). Not produced today; the dispatcher
 *                  errors with `ControllerEnvMissingError` for non-local
 *                  PURLs (see [napi-loader.ts:62-66] in this file).
 */
export type NapiResolveSource = "cache" | "local" | "cargo-build";

export interface NapiLoadResult {
  instance: ControllerInstance;
  source: NapiResolveSource;
}

export class NapiControllerLoader {
  /**
   * The `.telo` cache root this kernel resolved, or `undefined` when it resolved
   * none (a memory-rooted entry), in which case cargo's own default is used.
   *
   * The build is anchored here for the same reason the Rust kernel's is: one
   * shared dependency build per workspace instead of one per crate, and — the
   * load-bearing half — a directory KEYED BY SDK BACKEND. This loader builds a
   * controller crate with `telorun-sdk/napi` while the Rust kernel builds the very same
   * crate with `native`, and a plain `cargo build --workspace` builds it with
   * neither. All three sharing one target directory means each alternation
   * rebuilds the crate and its dependency tree; before this they were kept apart
   * only by the accident that this loader took cargo's default.
   */
  private readonly cacheRoot?: string;
  private readonly log?: Logger;

  constructor(cacheRoot?: string, log?: Logger) {
    this.cacheRoot = cacheRoot;
    this.log = log;
  }

  /**
   * Where a built library is published, one content entry per library bytes:
   * `<cache root>/cargo/napi/libraries/`, beside cargo's target directory, or
   * inside cargo's own target directory when there is no cache root. A library
   * is loaded from there, never from cargo's output, which the next build
   * replaces in place — and which a running process holds open. The directory is
   * a build family (`superseded-builds.ts`): one index entry per crate names its
   * current library, and a library no index names is reclaimed once unused for a
   * day.
   */
  private librariesDir(targetDir: string): string {
    return this.cacheRoot
      ? path.join(this.cacheRoot, "cargo", "napi", "libraries")
      : path.join(targetDir, "telo-libraries");
  }

  /** `CARGO_TARGET_DIR` for this loader's builds, or `undefined` to leave cargo's
   *  own resolution alone. Applied to `cargo metadata` as well as `cargo build`,
   *  since `target_directory` is where the dylib is then looked for — setting it
   *  on only one of the two would build in one place and search in another. */
  private targetDirEnv(): Record<string, string | undefined> {
    const env = withoutHostValues(hostEnv());
    if (!this.cacheRoot) return env;
    return { ...env, CARGO_TARGET_DIR: path.join(this.cacheRoot, "cargo", "napi", "target") };
  }
  /**
   * Resolve a `pkg:cargo/...` PURL to a controller module instance by building
   * the crate and loading the resulting native addon.
   *
   * Dev mode (local_path qualifier present): run `cargo build --release`,
   * locate the dylib via `cargo metadata`, publish it as
   * `libraries/sha256-<digest of its bytes>/<libname>.node` and load it from
   * there via createRequire. Cached on success. A host with no cargo is reported by the
   * build's own spawn rather than by a probe ahead of it.
   *
   * Distribution mode (no local_path): out of scope for the PoC; the hook is
   * left in place so the dispatcher reports env-missing and falls through.
   *
   * Fragment (`#entry`) is optional. When absent, the whole `require()`'d
   * module is returned as the controller — the legacy single-export
   * convention. When present, the fragment is treated as a property name on
   * the loaded module: e.g. `pkg:cargo/foo?local_path=...#bar` returns
   * `module.bar` as the controller. This mirrors the npm `#entry` semantics
   * but indexes into the flat napi export bag instead of opening a different
   * file. The convention is "one source file per controller, top-level
   * export name matches the file" — files-as-controllers in spirit, even
   * though all exports come from one linked dylib.
   */
  async load(purl: string, baseUri: string): Promise<NapiLoadResult> {
    const { source, importInstance } = await this.resolve(purl, baseUri);
    return { instance: await importInstance(), source };
  }

  /**
   * Resolve without building: validate the PURL and confirm the crate's
   * `local_path` exists (the fail-fast checks), then defer the cargo build +
   * dylib load — the expensive part — into the returned `importInstance` thunk.
   * A cache hit resolves instantly. Used by lazy controller loading so the build
   * is paid only for a kind a resource is declared with.
   */
  async resolve(
    purl: string,
    baseUri: string,
    report?: ControllerWorkReporter,
  ): Promise<{ source: NapiResolveSource; importInstance: () => Promise<ControllerInstance> }> {
    const [, , name, , qualifiers, entry] = PackageURL.parseString(purl);
    const localPath = (qualifiers as any)?.get("local_path");

    const isLocalManifest =
      baseUri && !baseUri.startsWith("http://") && !baseUri.startsWith("https://");
    if (!localPath || !isLocalManifest) {
      throw new ControllerEnvMissingError(
        `pkg:cargo distribution-mode resolution is not implemented for the PoC; supply ?local_path=...`,
      );
    }

    // `fileURLToPath`, never a slice of the prefix. A file URL's path is not a
    // filesystem path: on Windows `file:///D:/a/telo/telo.yaml` sliced at seven
    // characters leaves `/D:/a/telo/telo.yaml`, whose leading slash makes
    // `path.resolve` graft the cwd's drive on and produce `D:\D:\a\telo\…`. It
    // also leaves percent-escapes undecoded on every platform, so a manifest
    // under a directory with a space resolved to a path that does not exist.
    const baseUriPath = baseUri.startsWith("file://") ? fileURLToPath(baseUri) : baseUri;
    const manifestDir = path.dirname(baseUriPath);
    const cratePath = path.resolve(manifestDir, localPath);

    if (!(await pathExists(cratePath))) {
      throw new ControllerEnvMissingError(`pkg:cargo local_path does not exist: ${cratePath}`);
    }

    // Key the cache on the canonical crate location (realpath) — two manifests
    // that reach the same crate via different baseUris (e.g. through symlinked
    // workspace paths) must share one cache entry. A miss here would re-run
    // cargo build and load the crate's addon a second time.
    const canonicalCratePath = await fs.realpath(cratePath);
    const cacheKey = canonicalCratePath;
    if (_napiModuleCache.has(cacheKey)) {
      return {
        source: "cache",
        importInstance: async () => project(_napiModuleCache.get(cacheKey), entry, cratePath),
      };
    }

    // `local` rather than `cargo-build` because the only mode currently wired up
    // is `local_path` dev-mode — see the original note below. The thunk re-checks
    // the module cache and the in-flight gate because resolve() and the deferred
    // import can be separated in time (another instantiation may have built the
    // crate in between).
    const crateName = name ?? "";
    const build = this.buildAndLoad.bind(this);
    return {
      source: "local",
      importInstance: async () => {
        const cached = _napiModuleCache.get(cacheKey);
        if (cached) return project(cached, entry, cratePath);
        // Concurrent callers for the same crate await one shared build, sharing
        // one cargo invocation rather than each running their own.
        const existingInFlight = _napiInFlight.get(cacheKey);
        if (existingInFlight) {
          const { rawModule } = await existingInFlight;
          return project(rawModule, entry, cratePath);
        }
        // Nothing above this line compiles — the cache and the in-flight gate
        // both return without cargo running.
        await report?.("cargo-build");
        const buildPromise = build(cratePath, crateName, cacheKey);
        _napiInFlight.set(cacheKey, buildPromise);
        let rawModule: any;
        let nodePath: string;
        try {
          ({ rawModule, nodePath } = await buildPromise);
        } finally {
          _napiInFlight.delete(cacheKey);
        }
        return project(rawModule, entry, nodePath);
      },
    };
  }

  /** `cacheKey` is the crate directory's path, symlinks resolved. */
  private async buildAndLoad(
    cratePath: string,
    fallbackName: string,
    cacheKey: string,
  ): Promise<BuildAndLoadResult> {
    _napiBuildAttempts++;

    // Read before building: the metadata answers both "where did the dylib
    // land" and "does this crate use the SDK", and the second decides the build
    // flags. This is also the first cargo spawn, so it is where a host with no
    // toolchain is discovered — as env-missing, which falls through to the next
    // candidate rather than failing the load.
    let targetDir: string;
    let libName: string;
    let usesSdk: boolean;
    try {
      ({ targetDir, libName, usesSdk } = await resolveCrateMetadata(
        cratePath,
        fallbackName,
        this.targetDirEnv(),
      ));
    } catch (err) {
      if (isCommandNotFound(err)) {
        throw new ControllerEnvMissingError(
          missingToolMessage(CARGO_REQUIREMENT, `The controller crate at ${cratePath}`),
        );
      }
      throw err;
    }

    try {
      // The backend is selected as a *dependency* feature of the SDK. A crate
      // built on `telorun-sdk` carries no `[features]` block of its own, so this
      // is the only way to pick one from outside it: `--no-default-features`
      // here would apply to the controller crate, not to the SDK, and the SDK
      // therefore declares no default backend at all. The Rust kernel passes
      // `--features telorun-sdk/native` at the same spot.
      //
      // Only when the crate actually depends on the SDK. `pkg:cargo` names a
      // Rust controller, not an SDK user — a crate may implement the napi
      // exports by hand (the `tests/napi-echo` fixture does exactly that, which
      // is what makes it a test of this loader rather than of the SDK). Naming a
      // feature of a dependency it does not have is a hard cargo error.
      const featureArgs = usesSdk ? ["--features", "telorun-sdk/napi"] : [];
      await execFileAsync("cargo", ["build", "--release", ...featureArgs], {
        cwd: cratePath,
        maxBuffer: 32 * 1024 * 1024,
        env: this.targetDirEnv(),
      });
    } catch (err: any) {
      // No toolchain here is not a broken build — it is this host being unable
      // to host this candidate, so it falls through to the next one exactly as
      // the `rustc --version` probe that used to precede the build did. The
      // difference is that the answer now comes from the build's own spawn,
      // which costs nothing on a host that does have cargo.
      if (isCommandNotFound(err)) {
        throw new ControllerEnvMissingError(
          missingToolMessage(CARGO_REQUIREMENT, `The controller crate at ${cratePath}`),
        );
      }
      const stderr = err?.stderr ? `\n${err.stderr}` : "";
      throw new RuntimeError(
        "ERR_CONTROLLER_BUILD_FAILED",
        `cargo build failed for ${cratePath}:${stderr}`,
      );
    }

    const dylibPath = await findDylib(targetDir, libName);
    if (!dylibPath) {
      throw new RuntimeError(
        "ERR_CONTROLLER_BUILD_FAILED",
        `cargo build succeeded but no cdylib found for ${libName} under ${path.join(targetDir, "release")}/`,
      );
    }

    const nodePath = await publishLibrary(dylibPath, libName, cacheKey, this.librariesDir(targetDir), this.log);

    let rawModule: any;
    try {
      rawModule = requireFromHere(nodePath);
    } catch (err: any) {
      throw new RuntimeError(
        "ERR_CONTROLLER_INVALID",
        `Failed to load native addon ${nodePath}: ${err.message}`,
      );
    }

    _napiModuleCache.set(cacheKey, rawModule);
    return { rawModule, nodePath };
  }
}

/**
 * Pick the controller out of the raw napi module. With no fragment, the
 * whole module *is* the controller (legacy single-export shape). With a
 * fragment, look up `module[entry]` — convention: one source file per
 * controller, top-level export name matches the file. `label` names the
 * candidate in errors, since a `pkg:telo/local/napi` addon comes here too.
 */
function project(
  module: any,
  entry: string | undefined,
  where: string,
  label = "pkg:cargo controller",
): ControllerInstance {
  if (!module) {
    throw new RuntimeError("ERR_CONTROLLER_INVALID", `${label}: napi module from ${where} is empty`);
  }
  if (!entry) {
    if (!module.create && !module.register && !module.createFunction) {
      throw new RuntimeError(
        "ERR_CONTROLLER_INVALID",
        `${label} at ${where} exports neither create nor register`,
      );
    }
    return structuredNapiController(module);
  }
  const sub = module[entry];
  if (!sub) {
    throw new RuntimeError(
      "ERR_CONTROLLER_INVALID",
      `${label} at ${where}#${entry}: module has no export named "${entry}"`,
    );
  }
  if (!sub.create && !sub.register && !sub.createFunction) {
    throw new RuntimeError(
      "ERR_CONTROLLER_INVALID",
      `${label} at ${where}#${entry} exports neither create nor register`,
    );
  }
  return structuredNapiController(sub);
}

export { project as projectNapiController };

/**
 * The property the Rust SDK's napi backend sets on the error it throws for a
 * controller's OWN `Err` (`CONTROLLER_ERROR_MARKER`, `sdk/rust/src/backend/napi.rs`).
 * An explicit signal, because a `.code` alone cannot tell that error from the
 * bridge's: napi gives every error it raises a `.code` (`InvalidArg`,
 * `GenericFailure`, …) — for a value it cannot convert, a failed argument check,
 * or a hand-written crate's `Error::from_reason`.
 */
const NAPI_CONTROLLER_ERROR_MARKER = "teloControllerError";

/**
 * A controller's own error is re-raised as an `InvokeError` carrying its code,
 * since `try:` / `catches:` recognize a structured failure by `isInvokeError`.
 * Everything else is rethrown unchanged, so the dispatch chokepoint reports it
 * as a plain failure (`ERR_EXECUTION_FAILED`) — exactly as it reports a
 * JavaScript controller's plain `Error`.
 */
export function restructure(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  const marked = err as Error & {
    code?: unknown;
    data?: unknown;
    displayMessage?: unknown;
    [NAPI_CONTROLLER_ERROR_MARKER]?: unknown;
  };
  if (marked[NAPI_CONTROLLER_ERROR_MARKER] !== true) return err;
  if (typeof marked.code !== "string" || marked.code === "") return err;
  if (marked.displayMessage !== undefined && !isTextRecord(marked.displayMessage)) {
    return new RuntimeError(
      "ERR_CONTROLLER_INVALID",
      `A Rust controller's error '${marked.code}' carries a \`displayMessage\` that is no text record.`,
    );
  }
  const restructured = new InvokeError(marked.code, err.message, marked.data, {
    cause: err,
    ...(marked.displayMessage !== undefined ? { displayMessage: marked.displayMessage } : {}),
  });
  // The trace the controller carries survives its return (protocol §3.2).
  const { frames, droppedFramesCount, hostStack } = err as {
    frames?: unknown;
    droppedFramesCount?: unknown;
    hostStack?: unknown;
  };
  if (frames !== undefined) {
    if (!Array.isArray(frames) || !frames.every(isFailureFrame)) {
      return new RuntimeError(
        "ERR_CONTROLLER_INVALID",
        `A Rust controller's error '${marked.code}' carries \`frames\` that are no list of { kind, name, … } frames.`,
      );
    }
    setFailureFrames(restructured, frames, typeof droppedFramesCount === "number" ? droppedFramesCount : 0);
  }
  if ((err as { retryable?: unknown }).retryable === false) markUnretryable(restructured);
  if (typeof hostStack === "string" && hostStack !== "") {
    Object.defineProperty(restructured, "hostStack", { value: hostStack, enumerable: false, configurable: true });
  }
  return restructured;
}

function isFailureFrame(value: unknown): value is FailureFrame {
  const frame = value as Partial<FailureFrame> | null;
  return typeof frame === "object" && frame !== null && typeof frame.kind === "string" && typeof frame.name === "string";
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/** Call an addon entry point, restructuring what it throws or rejects with. */
function callStructured(call: () => unknown): unknown {
  let result: unknown;
  try {
    result = call();
  } catch (err) {
    throw restructure(err);
  }
  if (isPromiseLike(result)) {
    return Promise.resolve(result).then(undefined, (err) => {
      throw restructure(err);
    });
  }
  return result;
}

/**
 * Wrap every method a created instance exposes, since which of them the kernel
 * dispatches (`invoke`, `run`, `snapshot`, …) depends on the kind. Own
 * properties shadow the class's, so the instance keeps its identity and every
 * other member; the original is always called on the instance itself, because a
 * napi method unwraps its native receiver from `this`.
 */
function structuredInstance(instance: unknown): unknown {
  if (typeof instance !== "object" || instance === null) return instance;
  const target = instance as Record<string, unknown>;
  const names = new Set<string>();
  for (
    let layer: object | null = target;
    layer && layer !== Object.prototype;
    layer = Object.getPrototypeOf(layer)
  ) {
    for (const name of Object.getOwnPropertyNames(layer)) {
      if (name === "constructor") continue;
      const descriptor = Object.getOwnPropertyDescriptor(layer, name);
      if (descriptor && typeof descriptor.value === "function") names.add(name);
    }
  }
  for (const name of names) {
    const method = target[name] as (...args: unknown[]) => unknown;
    Object.defineProperty(target, name, {
      value: (...args: unknown[]) => callStructured(() => method.apply(target, args)),
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }
  return instance;
}

/**
 * The Rust SDK's bridge exports a controller's `run` as `runWith(ctx, invokeCtx)`:
 * its `RunContext` claims listeners and takes holds through the resource's
 * context, which the kernel hands `create` and not `run`. Projected here as the
 * instance's `run`, handed the context `create` received.
 */
function withRunContext(instance: unknown, ctx: unknown): unknown {
  if (typeof instance !== "object" || instance === null) return instance;
  const runWith = (instance as { runWith?: unknown }).runWith;
  if (typeof runWith !== "function") return instance;
  Object.defineProperty(instance, "run", {
    value: (invokeCtx: unknown) => runWith.call(instance, ctx, invokeCtx),
    writable: true,
    configurable: true,
    enumerable: false,
  });
  return instance;
}

const WATCH_MEMBERS = new Set<PropertyKey>(["watchGeneration", "onWatchGenerationChanged"]);

/** The context as a carrier of ABI generation 3 hands it, which defines no `Watch.GenerationChanged` (`kernel/specs/watch-generation.md` §3). */
function withoutWatchGeneration(ctx: object): object {
  return new Proxy(ctx, {
    has: (target, key) => !WATCH_MEMBERS.has(key) && Reflect.has(target, key),
    get: (target, key) => {
      if (WATCH_MEMBERS.has(key)) return undefined;
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const _structuredControllers = new WeakMap<object, ControllerInstance>();

/**
 * The controller the kernel holds for a napi export: `register` and `create`
 * — the two hooks it calls on a controller — re-raise a controller's own error
 * as an `InvokeError`, and `create` wraps the instance it returns. Built from the
 * export's own enumerable members, the shape the controller registry copies,
 * so every other member (`args`, `inputType`, …) is kept. Memoized per export,
 * so every load of one crate entry yields one controller object.
 */
export function structuredNapiController(raw: object): ControllerInstance {
  const existing = _structuredControllers.get(raw);
  if (existing) return existing;
  const { register, create, createFunction } = raw as {
    register?: (...args: unknown[]) => unknown;
    create?: (...args: unknown[]) => unknown;
    createFunction?: (config: string, ctx: FunctionContext) => unknown;
  };
  const controller: Record<string, unknown> = { ...raw };
  if (typeof createFunction === "function") {
    controller.create = (resource: unknown, ctx: FunctionContext) =>
      createNativeFunction(raw, createFunction, resource, withoutWatchGeneration(ctx) as FunctionContext);
  }
  if (typeof register === "function") {
    controller.register = (...args: unknown[]) => callStructured(() => register.apply(raw, args));
  }
  if (typeof create === "function") {
    controller.create = (resource: unknown, given: object) => {
      const ctx = withoutWatchGeneration(given);
      const created = callStructured(() => create.call(raw, resource, ctx));
      const project = (instance: unknown) => withRunContext(structuredInstance(instance), ctx);
      return isPromiseLike(created) ? Promise.resolve(created).then(project) : project(created);
    };
  }
  _structuredControllers.set(raw, controller as ControllerInstance);
  return controller as ControllerInstance;
}

/** What a `#[function]` bridge's `createFunction` returns. */
interface NapiFunctionInstance {
  callFrame(args: string): string;
  destroy(): void;
}

/**
 * A Rust function exported by `#[function]`: its configuration crosses as plain
 * JSON, its arguments and result as typed frames — the text the C ABI carries —
 * so a timestamp, an int64, a uint64 or bytes keeps its CEL type both ways. The
 * instance is created as an effect of `create`, so teardown and reload destroy
 * it (its `Drop` runs then, not whenever the garbage collector gets to it).
 */
async function createNativeFunction(
  raw: object,
  createFunction: (config: string, ctx: FunctionContext) => unknown,
  resource: unknown,
  ctx: FunctionContext,
): Promise<{ call(args: Record<string, unknown>): unknown }> {
  const { result: native } = await ctx
    .effect("native function instance", async () => {
      const created = callStructured(() =>
        createFunction.call(raw, writePlainJson(resource), ctx),
      ) as NapiFunctionInstance;
      return { result: created, inverse: () => callStructured(() => created.destroy()) };
    })
    .perform();
  return {
    call: (args) =>
      decodeTypedFrame(callStructured(() => native.callFrame(encodeTypedFrame(args))) as string),
  };
}

/** The SDK crate whose backend feature selects the FFI bridge, when the
 *  controller is built on it. */
const SDK_CRATE_NAME = "telorun-sdk";

async function resolveCrateMetadata(
  cratePath: string,
  fallbackName: string,
  env: Record<string, string | undefined>,
): Promise<{ targetDir: string; libName: string; usesSdk: boolean }> {
  const result = await execFileAsync("cargo", [
    "metadata",
    "--format-version",
    "1",
    "--manifest-path",
    path.join(cratePath, "Cargo.toml"),
    "--no-deps",
  ], { maxBuffer: 32 * 1024 * 1024, env });
  const metadata = JSON.parse(result.stdout);
  const cratePackage = metadata.packages?.find(
    (p: any) => p.manifest_path === path.join(cratePath, "Cargo.toml"),
  );
  const packageName = cratePackage?.name ?? fallbackName;
  const usesSdk = (cratePackage?.dependencies ?? []).some(
    (dependency: any) => dependency?.name === SDK_CRATE_NAME,
  );
  return {
    targetDir: metadata.target_directory,
    libName: packageName.replace(/-/g, "_"),
    usesSdk,
  };
}

/** The index entry of the crate at `cratePath` (its absolute path, symlinks
 *  resolved) in a libraries family: the first 32 hex characters of SHA-256 over
 *  the path's UTF-8 bytes, then `.index.json`. */
export function napiLibraryIndexName(cratePath: string): string {
  return `${createHash("sha256").update(cratePath).digest("hex").slice(0, 32)}.index.json`;
}

/** The bytes of an index entry naming the library entry `key`. */
export function napiLibraryIndexText(key: string): string {
  return `${JSON.stringify({ key })}\n`;
}

/**
 * Publish the built library under the digest of its bytes, as `<libName>.node`
 * (the extension Node loads an addon by), hold it for the life of the process,
 * record it as the crate's current library and answer its path.
 */
async function publishLibrary(
  dylibPath: string,
  libName: string,
  cratePath: string,
  librariesDir: string,
  log: Logger | undefined,
): Promise<string> {
  const key = `sha256-${createHash("sha256").update(await fs.readFile(dylibPath)).digest("hex")}`;
  const dir = path.join(librariesDir, key);
  const file = path.join(dir, `${libName}.node`);
  let placed = false;
  const publish = async () => {
    await fs.mkdir(librariesDir, { recursive: true });
    placed =
      (await publishCacheDirectory(dir, (partial) => fs.copyFile(dylibPath, path.join(partial, `${libName}.node`)))) ||
      placed;
  };
  if (!(await pathExists(file))) await publish();
  // An old copy reclaimed between the look and the mark is published again.
  if (!(await holdBuild(dir, log))) {
    await publish();
    await holdBuild(dir, log);
  }
  const indexFile = path.join(librariesDir, napiLibraryIndexName(cratePath));
  const current = await namedKey(indexFile);
  if (current !== key) {
    await replaceBuildIndex({
      familyDir: librariesDir,
      indexFile,
      content: napiLibraryIndexText(key),
      ...(current !== undefined ? { superseded: current } : {}),
      ...(log ? { log } : {}),
    });
  } else if (placed) {
    await reclaimAfterPlacing(librariesDir, log);
  }
  return file;
}

async function findDylib(targetDir: string, libName: string): Promise<string | null> {
  const releaseDir = path.join(targetDir, "release");
  const candidates = [
    path.join(releaseDir, `lib${libName}.so`),
    path.join(releaseDir, `lib${libName}.dylib`),
    path.join(releaseDir, `${libName}.dll`),
  ];
  for (const candidate of candidates) {
    if (await pathExists(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}
