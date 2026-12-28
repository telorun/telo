import {
  browserLayerFor,
  codeLayerFor,
  matchCodeLayers,
  nestedModuleOrigin,
  selectorKey,
  selectorMatches,
  singletonLayer,
  splitIntegrity,
  describeSelector,
  isArtifactRecordRole,
  undeterminedAxesBlockingMatch,
  type ArtifactLayer,
  type ArtifactSelector,
  type LoadedGraph,
  type NativeDirectory,
  type PlatformAxis,
  type PlatformTarget,
} from "@telorun/analyzer";
import { NOOP_LOGGER, RuntimeError, type Logger } from "@telorun/sdk";
import { createHash } from "crypto";
import { existsSync } from "fs";
import * as fs from "fs/promises";
import * as path from "path";
import { fileURLToPath } from "url";

// Type-only: the loader that supplies this reporter imports the artifact, so
// the cycle is erased at compile time.
import type { ControllerWorkReporter } from "../controller-loader.js";
import { publishCacheDirectory } from "../cache-entries.js";
import { cachePathForCanonical, moduleHomeForCanonical } from "../manifest-sources/local-manifest-cache-source.js";
import type { TransportRegistry } from "../transports/transport-registry.js";
import { ES_MODULE_SCOPE_FILE, writeEsModuleScope } from "./es-module-scope.js";
import {
  computeFilesIntegrity,
  isPayloadLink,
  listPayloadFiles,
  readPayloadFiles,
  type PayloadFile,
} from "./files-integrity.js";
import { describeLayerViolations, findLayerViolations } from "./layer-entry-rules.js";

/** A materialized layer: the directory its files were extracted into (the
 *  module's cache directory) and the manifest-relative paths it wrote. */
export interface MaterializedLayer {
  dir: string;
  files: string[];
}

/** A materialized controller layer plus whether reaching it cost a transfer.
 *
 *  `transferred` is out of band rather than a field on `MaterializedLayer`
 *  because it describes THIS call, not the layer: the value is memoized and
 *  shared, so a flag on it would be meaningless to every other caller. Only the
 *  controller path reports progress, so only it asks. */
export interface ResolvedControllerLayer {
  layer: MaterializedLayer;
  transferred: boolean;
}

/**
 * Map Node's platform vocabulary onto the canonical OCI/GOOS names selectors are
 * published with. Node says `win32`/`x64`; OCI descriptors say
 * `windows`/`amd64`, and the published artifact is what has to be matched.
 */
const NODE_OS_TO_OCI: Readonly<Record<string, string>> = {
  win32: "windows",
  darwin: "darwin",
  linux: "linux",
  freebsd: "freebsd",
  openbsd: "openbsd",
  sunos: "solaris",
  aix: "aix",
};

const NODE_ARCH_TO_OCI: Readonly<Record<string, string>> = {
  x64: "amd64",
  ia32: "386",
  arm64: "arm64",
  arm: "arm",
  ppc64: "ppc64le",
  s390x: "s390x",
  riscv64: "riscv64",
  loong64: "loong64",
};

/**
 * Which libc this process is linked against, or `undefined` when it cannot be
 * determined. Undetermined is deliberately *not* guessed: a selector that
 * constrains `libc` then matches nothing, so a glibc binary is never handed to
 * an Alpine host on the assumption it will run. Node reports
 * `glibcVersionRuntime` in its process report only on a glibc build, which makes
 * its absence on Linux the musl signal.
 */
function detectLibc(): string | undefined {
  if (process.platform !== "linux") return undefined;
  try {
    const report = process.report?.getReport() as
      | { header?: { glibcVersionRuntime?: string } }
      | undefined;
    return report?.header?.glibcVersionRuntime ? "gnu" : "musl";
  } catch {
    return undefined;
  }
}

/**
 * The native-addon ABI this process loads, or `undefined` under Bun. Qualified
 * with its family because the number alone is not an identity: Bun reports the
 * same `process.versions.modules` as the Node release it tracks and loads none
 * of the addons built against it.
 */
function detectAbi(): string | undefined {
  if (typeof (globalThis as any).Bun !== "undefined") return undefined;
  const modules = process.versions.modules;
  return modules ? `node-${modules}` : undefined;
}

/**
 * The platform this kernel is running on, in the published vocabulary. An axis
 * Node cannot name is left absent rather than guessed.
 *
 * Computed once: the host cannot change mid-process, and `detectLibc` generates a
 * full Node diagnostic report (a heap and stack walk costing tens of milliseconds).
 * The controller loader asks per candidate per definition — one module alone has
 * seventeen — so recomputing would put that squarely inside the init loop.
 */
let cachedHostTarget: PlatformTarget | undefined;

export function hostPlatformTarget(): PlatformTarget {
  if (!cachedHostTarget) {
    // Every axis answered, so an axis added to the vocabulary fails to compile
    // here until this host can detect it.
    const detected: Record<PlatformAxis, string | undefined> = {
      os: NODE_OS_TO_OCI[process.platform],
      arch: NODE_ARCH_TO_OCI[process.arch],
      libc: detectLibc(),
      abi: detectAbi(),
    };
    cachedHostTarget = detected;
  }
  return cachedHostTarget;
}

/** The bundle formats the Node kernel opens as controllers or libraries: an ES
 *  module bundle and an N-API addon. What the bundle loader dispatches on, and
 *  what a cache warm for this kernel is limited to. */
export const NODE_HOSTED_FORMATS: ReadonlySet<string> = new Set(["js", "napi"]);

/** The directory under a module's directory that holds its layer trees. */
export const LAYER_TREES_DIRECTORY = ".trees";

/** Moves when what a browser layer's tree holds beside the layer changes, so a
 *  tree of an earlier layout is built again. */
export const BROWSER_TREE_LAYOUT = 2;

/** The name of the tree holding the layers `blobs` of the module imported as
 *  `pinnedRef` (the ref as the importer wrote it, pin included): the first 32
 *  hex of SHA-256 over the UTF-8 of the ref followed, for each distinct blob
 *  digest in ascending order, by `\n` and the digest, and for a browser layer
 *  by `\nlayout:` and its {@link BROWSER_TREE_LAYOUT}. */
export function layerTreeName(pinnedRef: string, blobs: readonly string[], layout?: number): string {
  const sorted = [...new Set(blobs)].sort();
  if (layout !== undefined) sorted.push(`layout:${layout}`);
  return createHash("sha256")
    .update([pinnedRef, ...sorted].join("\n"), "utf8")
    .digest("hex")
    .slice(0, 32);
}

/**
 * A module's artifact, scoped to one loaded module.
 *
 * Built during module load, where the **pinned** import ref and the
 * already-verified manifest are both in hand — which is the whole reason this
 * exists as its own object rather than as logic inside a controller loader. A
 * loader is handed only the canonical base URI, which carries no `#sha256-`, so
 * a loader that fetched for itself would have to re-read the layer index off the
 * cache directory: verification silently downgraded from "anchored at the
 * importer's pin" to "trust whatever is already on disk".
 *
 * **Every set of layers a resolution needs is one tree**, a content entry of the
 * shared cache (`kernel/specs/runtime-seam.md` §9): named by a digest of the
 * pinned ref and the set's blob digests, built whole in a directory of this
 * process's own and renamed into `<module dir>/.trees/<digest>`, never changed
 * once there. A controller's code and the `common` layer riding along with it
 * are one tree; a module's files (`assets` + `common`) another; a native or
 * browser layer its own. Needing another set is another tree, never extraction
 * into a published one, so a reader holding a tree is never written under, and
 * several processes materialize one module with no lock between them — two
 * racing build the same tree from the same bytes and one copy stands.
 *
 * Verification runs before extraction: the transport checks the transfer against
 * the layer's `blob` digest, and the extracted file set is checked against its
 * `integrity` content digest here. Trees are memoized in-process (single-flight:
 * one module alone has seventeen definitions resolving one controller tree).
 */
export class ModuleArtifact {
  /** The importer's pinned ref — what the transport verifies the manifest layer
   *  against, and what keeps the Merkle chain anchored. */
  private readonly pinnedRef: string;
  private readonly layers: readonly ArtifactLayer[];
  /** The directories the module's `native:` block ships whole, which a native
   *  layer's integrity holds as one line each. */
  private readonly nativeDirectories: readonly NativeDirectory[];
  private readonly dir: string;
  private readonly transports: TransportRegistry;
  private readonly log: Logger;
  /** In-flight / completed trees, keyed by tree name. Rejections are dropped so
   *  a transient fetch failure retries on the next ask. Each records whether the
   *  work it wraps transferred layers or found the tree published — the memoized
   *  entry is shared, so a joining caller reads the flag but never claims it. */
  private readonly trees = new Map<string, Promise<ResolvedControllerLayer>>();
  /** Layer fetches in flight, by blob: two trees sharing a layer built at once
   *  transfer it once. */
  private readonly fetching = new Map<string, Promise<PayloadFile[]>>();
  /** Where this handle extracted each layer, by blob: a later tree needing it
   *  reads it back from there, held to its integrity again, rather than
   *  transferring it a second time. */
  private readonly extracted = new Map<string, { tree: string; names: string[] }>();

  constructor(opts: {
    pinnedRef: string;
    layers: readonly ArtifactLayer[];
    nativeDirectories?: readonly NativeDirectory[];
    dir: string;
    transports: TransportRegistry;
    log?: Logger;
  }) {
    this.pinnedRef = opts.pinnedRef;
    this.layers = opts.layers;
    this.nativeDirectories = opts.nativeDirectories ?? [];
    this.dir = opts.dir;
    this.transports = opts.transports;
    this.log = opts.log ?? NOOP_LOGGER;
  }

  /** The module's local directory — where its layer trees live. */
  get directory(): string {
    return this.dir;
  }

  /**
   * Materialize the code layers carrying `selector` exactly — `controller` and
   * `library` both — plus the `common` layer, as one tree.
   *
   * Looked up by exact selector key rather than by re-matching the host: the
   * candidate being resolved already *is* one selector, and it is by construction
   * the key of the layer that carries it. Re-matching would take the first layer
   * in declaration order that the host satisfies, so a module shipping both a
   * platform-neutral and a platform-constrained layer of one format would fetch
   * whichever came first regardless of which candidate asked — materializing the
   * wrong layer and then reporting "bundle not found".
   *
   * **Both code roles**, because a module's controller entry points and its
   * library entry point are one file whenever it declares both: the file lands in
   * the `library` layer (the weaker precondition — a consumer must reach it
   * without loading this module's controllers), so a controller resolution that
   * fetched only its own role would find nothing. Which of the two holds a given
   * `path=` is not the loader's business; both being on disk is.
   *
   * The `common` layer rides along because it is the sink for files no candidate
   * claimed — an undeclared sidecar an entry point loads at runtime. Pulling it
   * with any code layer is what makes a forgotten declaration cost bytes
   * instead of a module-not-found at import.
   *
   * Returns `undefined` when the artifact ships no code layer for this selector,
   * which is how a loader learns to fall through to the next candidate.
   */
  async materializeController(
    selector: ArtifactSelector,
    report?: ControllerWorkReporter,
  ): Promise<ResolvedControllerLayer | undefined> {
    return this.materializeCode(selector, ["controller", "library"], report);
  }

  /**
   * Materialize the `library` layer for `selector`, plus `common`.
   *
   * What a *consumer's* bundle loader calls when it resolves a sibling module's
   * declared specifier: the sibling's controllers are irrelevant there — only its
   * library entry point is being imported — so this asks for exactly one role.
   */
  async materializeLibrary(
    selector: ArtifactSelector,
  ): Promise<ResolvedControllerLayer | undefined> {
    return this.materializeCode(selector, ["library"]);
  }

  private async materializeCode(
    selector: ArtifactSelector,
    roles: ReadonlyArray<"controller" | "library">,
    report?: ControllerWorkReporter,
  ): Promise<ResolvedControllerLayer | undefined> {
    const wanted = roles
      .map((role) => codeLayerFor(this.layers, role, selector))
      .filter((l): l is ArtifactLayer => l !== undefined);
    if (wanted.length === 0) return undefined;
    const common = singletonLayer(this.layers, "common");
    return this.materializeTree([...(common ? [common] : []), ...wanted], report);
  }

  /**
   * Materialize the `native` layer carrying `selector` exactly, and nothing else.
   *
   * By exact key for the reason `materializeController` gives: the `native:`
   * entry that won resolution already is the selector. No `common` layer rides
   * along — a native file is opened by path, never imported, so it has no
   * undeclared sidecar that the sink rule would have to deliver.
   *
   * Returns `undefined` when the artifact ships no native layer for this selector.
   */
  async materializeNative(selector: ArtifactSelector): Promise<MaterializedLayer | undefined> {
    const layer = this.nativeLayerFor(selector);
    return layer ? (await this.materializeTree([layer])).layer : undefined;
  }

  private nativeLayerFor(selector: ArtifactSelector): ArtifactLayer | undefined {
    const key = selectorKey(selector);
    return this.layers.find(
      (l) => l.role === "native" && l.selector !== undefined && selectorKey(l.selector) === key,
    );
  }

  /**
   * Materialize the `browser` layer carrying `selector` exactly, and nothing
   * else: everything a browser entry loads is in its own layer. The tree also
   * marks its files ES modules (`es-module-scope.ts`), since a controller may
   * import the entry it serves.
   *
   * Returns `undefined` when the artifact ships no browser layer for this selector.
   */
  async materializeBrowser(selector: ArtifactSelector): Promise<MaterializedLayer | undefined> {
    const layer = browserLayerFor(this.layers, selector);
    return layer ? (await this.materializeTree([layer])).layer : undefined;
  }

  /**
   * Materialize everything a module-relative file read could need — the
   * `assets` layer **and** the `common` layer — as one tree, and answer it: the
   * directory a module-relative path resolves against. A module shipping
   * neither is answered the name of an empty tree, which nothing creates: a
   * path resolved against it names no file, and a read-only cache is not
   * written.
   *
   * Both, because `common` is where the sink rule puts a file the author did not
   * claim via `assets:` — and a module that ships static files but has no bundled
   * controller has no other path to its own payload. Assets alone would leave such
   * a module's static-file root resolving into an empty directory, which is the
   * exact silent failure this design promises not to have.
   */
  async materializeModuleFiles(): Promise<MaterializedLayer> {
    const set = this.moduleFileLayers();
    if (set.length === 0) return { dir: this.treeDirectory(set), files: [] };
    return (await this.materializeTree(set)).layer;
  }

  private moduleFileLayers(): ArtifactLayer[] {
    return [singletonLayer(this.layers, "common"), singletonLayer(this.layers, "assets")].filter(
      (l): l is ArtifactLayer => l !== undefined,
    );
  }

  /**
   * Materialize every tree a `target` platform could need — each code
   * selector's controller and library trees, each matching native layer, every
   * browser layer and the module's files. `telo install`'s make-this-offline
   * pass, where being exhaustive for one platform is the point: it builds the
   * very trees a run asks for. One entry per distinct tree.
   */
  async materializeAll(target: PlatformTarget): Promise<MaterializedLayer[]> {
    const plan = this.warmPlan(target).layers;
    const out = new Map<string, MaterializedLayer>();
    const add = (layer: MaterializedLayer | undefined) => {
      if (layer) out.set(layer.dir, layer);
    };
    for (const layer of plan) {
      if ((layer.role === "controller" || layer.role === "library") && layer.selector) {
        add((await this.materializeController(layer.selector))?.layer);
        add((await this.materializeLibrary(layer.selector))?.layer);
      } else if (layer.role === "native" && layer.selector) {
        add(await this.materializeNative(layer.selector));
      } else if (layer.role === "browser" && layer.selector) {
        add(await this.materializeBrowser(layer.selector));
      }
    }
    if (this.moduleFileLayers().length > 0) add(await this.materializeModuleFiles());
    return [...out.values()];
  }

  /**
   * What `materializeAll(target)` fetches, and the selector-keyed layers it
   * leaves out only because they constrain an axis `target` leaves undetermined —
   * the ones a warm skipped for want of a value rather than because they are for
   * another platform.
   *
   * Only code this kernel opens is in either list: a `dylib` layer is the Rust
   * kernel's, and no value of any axis would make a Node warm fetch it. Every
   * `browser` layer is in the plan whatever the target: it is the same file on
   * every platform, and its `abi` is the page's, never this process's.
   */
  warmPlan(target: PlatformTarget): {
    layers: ArtifactLayer[];
    undetermined: Array<{ layer: ArtifactLayer; axes: PlatformAxis[] }>;
  } {
    const warmable = (l: ArtifactLayer) =>
      l.selector !== undefined &&
      (l.role === "native" ||
        ((l.role === "controller" || l.role === "library") &&
          NODE_HOSTED_FORMATS.has(l.selector.format)));
    const layers = [
      ...matchCodeLayers(this.layers, target).filter(warmable),
      ...this.layers.filter(
        (l) => l.role === "native" && l.selector !== undefined && selectorMatches(l.selector, target),
      ),
      ...this.layers.filter((l) => l.role === "browser"),
      singletonLayer(this.layers, "assets"),
      singletonLayer(this.layers, "common"),
    ].filter((l): l is ArtifactLayer => l !== undefined);
    const undetermined: Array<{ layer: ArtifactLayer; axes: PlatformAxis[] }> = [];
    for (const layer of this.layers) {
      if (!warmable(layer)) continue;
      const axes = undeterminedAxesBlockingMatch(layer.selector!, target);
      if (axes) undetermined.push({ layer, axes });
    }
    return { layers, undetermined };
  }

  /** Human-facing description of what this artifact ships, for diagnostics that
   *  have to explain why no layer matched. */
  describeLayers(): string {
    if (this.layers.length === 0) return "(no payload layers)";
    return this.layers
      .map((l) => (l.selector ? `${l.role} ${describeSelector(l.selector)}` : l.role))
      .join(", ");
  }

  /** The tree holding exactly `set`, so another set — or a republish to other
   *  bytes — is another tree. */
  private treeDirectory(set: readonly ArtifactLayer[]): string {
    const layout = set.some((l) => l.role === "browser") ? BROWSER_TREE_LAYOUT : undefined;
    return path.join(this.dir, LAYER_TREES_DIRECTORY, layerTreeName(this.pinnedRef, set.map((l) => l.blob), layout));
  }

  /**
   * The tree holding `set`, reporting whether THIS call transferred layers.
   *
   * A caller that joins work already in flight reports `false`: several
   * controller candidates of one module share a tree, and attributing the
   * transfer to all of them would print one progress line per candidate for a
   * single download. The call that started the work owns the report.
   */
  private materializeTree(
    set: readonly ArtifactLayer[],
    report?: ControllerWorkReporter,
  ): Promise<ResolvedControllerLayer> {
    const tree = this.treeDirectory(set);
    const pending = this.trees.get(tree);
    if (pending) return pending.then((r) => ({ layer: r.layer, transferred: false }));
    const work = this.buildTree(tree, set, report).catch((err) => {
      this.trees.delete(tree);
      throw err;
    });
    this.trees.set(tree, work);
    return work;
  }

  private async buildTree(
    tree: string,
    set: readonly ArtifactLayer[],
    report?: ControllerWorkReporter,
  ): Promise<ResolvedControllerLayer> {
    for (const layer of set) {
      if (isArtifactRecordRole(layer.role)) {
        throw new RuntimeError(
          "ERR_MODULE_LAYER_INVALID",
          `The ${layer.role} layer of ${this.pinnedRef} describes the artifact and holds no module file, ` +
            `so it is never extracted into a module directory.`,
        );
      }
    }
    const scoped = set.some((layer) => layer.role === "browser");
    const shipped = async () =>
      (await listPayloadFiles(tree)).filter((name) => !(scoped && name === ES_MODULE_SCOPE_FILE));
    if (existsSync(tree)) return { layer: { dir: tree, files: await shipped() }, transferred: false };

    // The tree is not published, so this call builds it — the one point at
    // which a transfer is a fact rather than a possibility.
    await report?.("layer-fetch");
    await fs.mkdir(path.dirname(tree), { recursive: true });
    // One layer held in memory at a time: each is fetched, verified and
    // extracted into this process's own directory before the next.
    const names = new Map<string, string[]>();
    await publishCacheDirectory(tree, async (partial) => {
      const realRoot = await fs.realpath(partial);
      if (scoped) await writeEsModuleScope(partial);
      for (const layer of set) {
        const files = await this.fetchVerified(layer);
        await this.extract(partial, realRoot, files, layer);
        names.set(layer.blob, files.map((f) => f.name));
      }
    });
    // Whichever copy stood holds the same files: it was built from the same set.
    for (const [blob, layerNames] of names) this.extracted.set(blob, { tree, names: layerNames });
    this.log.debug("materialized module layers", {
      "telo.module.ref": this.pinnedRef,
      "telo.layer.roles": set.map((l) => l.role).join(","),
      "telo.layer.tree": tree,
    });
    return { layer: { dir: tree, files: await shipped() }, transferred: true };
  }

  /** One layer's files, transferred and held to the index's integrity before
   *  anything is written. */
  private fetchVerified(layer: ArtifactLayer): Promise<PayloadFile[]> {
    const pending = this.fetching.get(layer.blob);
    if (pending) return pending;
    const work = (async () => {
      const home = this.extracted.get(layer.blob);
      if (home) {
        // A later layer of that tree may have replaced one of its paths, and a
        // tree removed by hand is gone: either is a miss, and the layer is fetched.
        const files = await readPayloadFiles(home.tree, home.names).catch(
          () => undefined,
        );
        if (files && (await this.integrityOf(layer, files)) === layer.integrity) return files;
      }
      const files = await this.transports.fetchLayer(this.pinnedRef, layer.blob);
      const actual = await this.integrityOf(layer, files);
      if (actual !== layer.integrity) {
        throw new RuntimeError(
          "ERR_MODULE_LAYER_INTEGRITY",
          `Integrity check failed for the ${layer.role} layer of ${this.pinnedRef}: ` +
            `expected ${layer.integrity}, got ${actual}. The layer's contents do not match ` +
            `the digest recorded in the module's pinned telo.yaml — it may have been ` +
            `tampered with or republished.`,
        );
      }
      this.assertExtractable(files, layer);
      return files;
    })().finally(() => this.fetching.delete(layer.blob));
    this.fetching.set(layer.blob, work);
    return work;
  }

  private integrityOf(layer: ArtifactLayer, files: PayloadFile[]): Promise<string> {
    return computeFilesIntegrity(files, layer.role === "native" ? this.nativeDirectories : []);
  }

  /** Every entry is checked before anything is written, so a refused layer
   *  publishes no tree. */
  private assertExtractable(files: PayloadFile[], layer: ArtifactLayer): void {
    const escaping = files.find((entry) => {
      const relative = path.relative(this.dir, path.resolve(this.dir, entry.name));
      return relative === "" || relative.startsWith("..") || path.isAbsolute(relative);
    });
    if (escaping) {
      throw new RuntimeError(
        "ERR_MODULE_LAYER_INVALID",
        `The ${layer.role} layer of ${this.pinnedRef} contains entry '${escaping.name}', which ` +
          `resolves outside the module's cache directory.`,
      );
    }
    const violations = findLayerViolations(files);
    if (violations.length > 0) {
      throw new RuntimeError(
        "ERR_MODULE_LAYER_INVALID",
        `The ${layer.role} layer of ${this.pinnedRef} has entries that cannot be extracted ` +
          `within the module directory:\n${describeLayerViolations(violations)}\n` +
          `Entry paths must be unique and none may run through another entry; a link must ` +
          `resolve, within the module directory, to a file shipped in the same layer. The ` +
          `module has to be republished with a layer that satisfies both.`,
      );
    }
  }

  private async extract(
    root: string,
    realRoot: string,
    files: PayloadFile[],
    layer: ArtifactLayer,
  ): Promise<void> {
    const confined = new Set<string>();
    for (const entry of files) {
      const dest = path.resolve(root, entry.name);
      await this.confineParent(root, realRoot, dest, entry.name, layer, confined);
      // Another layer of the tree may have written the path; replaced rather
      // than written through, so a link it left is never followed.
      await fs.rm(dest, { force: true });
      if (isPayloadLink(entry)) {
        await fs.symlink(entry.link, dest, "file");
      } else {
        await fs.writeFile(dest, entry.content);
        if (entry.executable) await fs.chmod(dest, 0o755);
      }
    }
  }

  /**
   * Create `dest`'s parent directories one at a time and require each to be a
   * real directory under the tree, so a link another layer of the tree left
   * cannot redirect a write or a removal out of it.
   */
  private async confineParent(
    root: string,
    realRoot: string,
    dest: string,
    name: string,
    layer: ArtifactLayer,
    confined: Set<string>,
  ): Promise<void> {
    const parent = path.dirname(dest);
    if (confined.has(parent)) return;
    const relative = path.relative(root, parent);
    let current = root;
    for (const segment of relative === "" ? [] : relative.split(path.sep)) {
      current = path.join(current, segment);
      const stat = await fs.lstat(current).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return undefined;
        throw err;
      });
      if (!stat) {
        await fs.mkdir(current);
      } else if (!stat.isDirectory()) {
        throw this.unconfined(name, layer, path.relative(root, current));
      }
    }
    const realParent = await fs.realpath(parent);
    if (realParent !== realRoot && !realParent.startsWith(realRoot + path.sep)) {
      throw this.unconfined(name, layer, path.relative(root, parent));
    }
    confined.add(parent);
  }

  private unconfined(name: string, layer: ArtifactLayer, blocker: string): RuntimeError {
    return new RuntimeError(
      "ERR_MODULE_LAYER_INVALID",
      `Cannot extract entry '${name}' of the ${layer.role} layer of ${this.pinnedRef}: ` +
        `'${blocker}' is not a directory inside the module's tree — another layer of the same ` +
        `tree put a file or a link there. The module has to be republished with layers whose ` +
        `entries do not overlap that way.`,
    );
  }
}

/**
 * The directory a module's layer trees live in.
 *
 * Derived from the **pinned** `requestedUrl`, not the canonical `source`, because
 * those diverge exactly when the manifest cache is warm: a cache hit is served as
 * a `file://` URL into `.telo/cache/manifests/`, under the digest the tag reached,
 * while a cold read names the tag. The pinned ref is what the importer wrote and
 * survives the hit, so it places the module identically cold and warm — and in a
 * child kernel, whose manifests its parent read. A tag's directory is named by the
 * tag (`moduleHomeForCanonical`); each tree in it is named by the pinned ref and
 * its layers' digests, so a moved tag never mixes trees. A genuinely local
 * `source` (development, or a module loaded straight off disk) resolves to its
 * own directory.
 *
 * Trees live beside the module's manifest cache, so this follows the manifest
 * cache's own fallback to the pre-workspace-anchor root: when the manifest
 * resolved from `<entry-dir>/.telo/cache/manifests/` because the workspace root is
 * cold, its already-materialized trees are there too. The legacy root is chosen
 * only when it HOLDS the manifest and the current root does not; a cold cache
 * places the module under the current root, so a fresh materialization is never
 * diverted to the old location.
 *
 * Returns `null` when neither route yields a directory — a `memory://` module, or
 * a ref this cache has no coordinates for.
 */
export function moduleDirectoryFor(
  requestedUrl: string,
  source: string,
  entryDir: string,
  manifestsDir: string | undefined,
  legacyDir?: string | null,
): string | null {
  const pinned = splitIntegrity(requestedUrl).base;
  const home = moduleHomeForCanonical(pinned, entryDir, manifestsDir);
  if (home) {
    if (legacyDir && !holdsManifest(pinned, entryDir, manifestsDir)) {
      const legacyHome = moduleHomeForCanonical(pinned, entryDir, legacyDir);
      if (legacyHome && holdsManifest(pinned, entryDir, legacyDir)) return legacyHome;
    }
    return home;
  }
  if (source.startsWith("file://")) return path.dirname(fileURLToPath(source));
  if (path.isAbsolute(source)) return path.dirname(source);
  return null;
}

/** Whether the manifest cache at `manifestsDir` holds a copy of `ref`. */
function holdsManifest(ref: string, entryDir: string, manifestsDir: string | undefined): boolean {
  const file = cachePathForCanonical(ref, entryDir, manifestsDir);
  return file !== null && existsSync(file);
}

/**
 * The directory of every module `graph` loaded, by owner source — what
 * {@link moduleDirectoryFor} answers for each, except that a module shipped
 * inside another module's artifact lives in that module's tree: its directory
 * inside the artifact, under the artifact root's own (`<parent dir>/chat`, the
 * parent's own directory for a nested file manifest). The one placement the
 * runtime and a cache warm share, so a warmed nested layer is where a run looks
 * for it.
 */
export function moduleDirectoriesOf(
  graph: LoadedGraph,
  entryDir: string,
  manifestsDir: string | undefined,
  legacyDir: string | null | undefined,
  transports: TransportRegistry,
): Map<string, string | undefined> {
  const directories = new Map<string, string | undefined>();
  for (const [, module] of graph.modules) {
    const file = module.owner;
    if (directories.has(file.source)) continue;
    const dir = moduleDirectoryFor(file.requestedUrl, file.source, entryDir, manifestsDir, legacyDir);
    directories.set(file.source, dir ?? undefined);
  }
  for (const [, module] of graph.modules) {
    const file = module.owner;
    const inArtifact = transports.nestedModuleDirectory(file.requestedUrl, file.source);
    if (inArtifact === undefined) continue;
    const origin = nestedModuleOrigin(graph, file.source);
    const rootDir = origin && directories.get(origin.root.owner.source);
    directories.set(
      file.source,
      rootDir === undefined ? undefined : path.join(rootDir, ...inArtifact.split("/").filter(Boolean)),
    );
  }
  return directories;
}

/**
 * Build the artifact handle for a loaded module, or `undefined` when the module
 * has no payload to materialize.
 *
 * The trigger is the presence of a `layers:` index — a module that ships nothing
 * needs no handle. `pinnedRef` is the ref **as the importer wrote it**, integrity
 * fragment included, which is what keeps verification anchored to the importer's
 * pin; `moduleDir` is where its layers extract to (see {@link moduleDirectoryFor}).
 */
export function moduleArtifactFor(opts: {
  pinnedRef: string;
  layers: readonly ArtifactLayer[] | undefined;
  /** The owner manifest's `nativeDirectories`. */
  nativeDirectories: readonly NativeDirectory[];
  moduleDir: string | null;
  transports: TransportRegistry;
  log?: Logger;
}): ModuleArtifact | undefined {
  if (!opts.layers || opts.layers.length === 0) return undefined;
  if (!opts.moduleDir) return undefined;
  return new ModuleArtifact({
    pinnedRef: opts.pinnedRef,
    layers: opts.layers,
    nativeDirectories: opts.nativeDirectories,
    dir: opts.moduleDir,
    transports: opts.transports,
    log: opts.log,
  });
}
