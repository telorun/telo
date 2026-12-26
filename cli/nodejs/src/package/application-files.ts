import {
  collectModuleFileClaims,
  nativeDirectoryHolding,
  type NativeEntry,
  selectorMatches,
  type LoadedModule,
  type ModuleFileClaim,
  type PlatformTarget,
} from "@telorun/analyzer";
import {
  WORKSPACE_FILENAME,
  buildControllerBundle,
  listPayloadFiles,
  readOwnerManifest,
  type OwnerManifest,
  type PackageSupply,
  type SiblingLibrary,
  type SiblingLibraryMap,
} from "@telorun/kernel";
import * as fs from "node:fs";
import * as path from "node:path";
import { assertSidecarNamesFree, buildBrowserClaims, type BuiltBrowserEntries } from "../bundle/browser-entries.js";
import { assertNoticeNamesFree, noticesPathOf } from "../bundle/bundle-notices.js";
import { assertRecordPathFree, type BundleProduct } from "../bundle/module-bill-of-materials.js";
import { expandDirectoryClaims } from "../bundle/module-path-claims.js";
import { MODULE_LICENSE_FILE, selectFiles } from "../bundle/select-files.js";
import { localModuleSources, localPathOf, type ApplicationClosure } from "./application-closure.js";
import { buildConfigurationOf } from "./build-configuration.js";

/**
 * THE COLLECTING STEP — every file the local modules of an application put into
 * something carried elsewhere, with their code built. `telo package` writes the
 * result into a payload for one platform; an application archive packs it for
 * every platform.
 *
 * A module reached by a relative `source:` — the application itself included —
 * has no artifact: nothing warms it, and its controllers are normally compiled
 * from TypeScript at load. Each `pkg:telo/local/js` candidate, `exports.code:`
 * entry and browser entry is built here through the kernel's own builder and
 * sits at the path the manifest names; the sources are left behind, so nothing
 * compiles where the result runs.
 */

/** One file, at its path below the application's root. */
export interface ApplicationFile {
  /** `/`-separated. */
  readonly path: string;
  /** The author's file, absolute; absent for built content. */
  readonly from?: string;
  /** For a file reached through a link, the file it leads to and the link, both absolute. */
  readonly linked?: { readonly target: string; readonly link: string };
  readonly content?: Uint8Array;
  /** For a link of a native directory carried as a link: its target, as it stores it. */
  readonly link?: string;
  /** Whether the manifest names this very file rather than a directory or a pattern holding it. */
  readonly named: boolean;
}

/** One local module, with what its build and claims produced. */
export interface LocalModule {
  readonly module: LoadedModule;
  readonly dir: string;
  readonly manifestPath: string;
  /** Its manifest, relative to the application's root. */
  readonly manifestRelative: string;
  readonly label: string;
  readonly owner: OwnerManifest;
  readonly claims: readonly ModuleFileClaim[];
  readonly browser: BuiltBrowserEntries;
  readonly codeBundles: readonly BundleProduct[];
}

export interface ApplicationFiles {
  /** The entry manifest, relative to the application's root. */
  readonly entryRelative: string;
  readonly files: readonly ApplicationFile[];
  readonly modules: readonly LocalModule[];
  /** Absolute paths of every file read to produce `files`. */
  readonly sources: readonly string[];
}

export interface CollectOptions {
  readonly closure: ApplicationClosure;
  readonly entryPath: string;
  readonly entryDir: string;
  readonly libraries: ReadonlyMap<string, SiblingLibraryMap>;
  /** Where builds are kept. */
  readonly buildCache: string;
  /** The platform whose files are carried; without one, every platform's. */
  readonly platform?: PlatformTarget;
  /** The module files that travel another way — staged from their pins where the result is prepared. */
  readonly leftOut?: (local: { module: LoadedModule; dir: string; owner: OwnerManifest }) => readonly string[];
  /** Holds every file to the rules an application archive has beyond a payload's. */
  readonly archive?: boolean;
  /** Supplies the packages a build reads that the installed tree does not hold. */
  readonly packages?: PackageSupply;
  readonly report: (message: string) => void;
}

/** A module whose files cannot be collected. */
export class ApplicationFilesError extends Error {
  constructor(
    /** The manifest the fault is in. */
    readonly manifestPath: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** A pattern or a directory never reaches these; a file naming one is refused. */
const EXCLUDED_DIRECTORIES: ReadonlySet<string> = new Set(["node_modules", ".git", ".telo"]);

/** Why an archive never holds the file at `rel`, or undefined. */
function excludedFromArchive(rel: string): string | undefined {
  const segments = rel.split("/");
  const directory = segments.find((segment) => EXCLUDED_DIRECTORIES.has(segment));
  if (directory !== undefined) return `it lies in ${directory}`;
  const name = segments.at(-1)!;
  if (name.startsWith(".env")) return "it is an env file";
  if (name === WORKSPACE_FILENAME) return "it is the workspace marker";
  return undefined;
}

const TYPESCRIPT_FILE = /\.[cm]?tsx?$/i;

/** Every local module of the closure, with where it sits below the application's root. */
export function localModulesOf(
  closure: ApplicationClosure,
  entryDir: string,
): { locals: { module: LoadedModule; dir: string; manifestPath: string }[]; relative: (file: string) => string } {
  const locals = localModuleSources(closure).map((local) => ({ ...local, dir: path.dirname(local.manifestPath) }));
  return { locals, relative: applicationLayout(locals.map((local) => local.dir), entryDir) };
}

export async function collectApplicationFiles(options: CollectOptions): Promise<ApplicationFiles> {
  const { closure, entryPath, entryDir } = options;
  const { locals, relative } = localModulesOf(closure, entryDir);
  const files = new Map<string, ApplicationFile>();
  const sources = new Set<string>();
  const modules: LocalModule[] = [];
  const codeDirectories: string[] = [];
  const buildInputs = new Set<string>();

  for (const local of locals) {
    const label = relative(local.dir) || "the application";
    try {
      const collected = await collectModule(local, label, relative, options);
      modules.push(collected.module);
      for (const file of collected.files) {
        const held = files.get(file.path);
        if (!held || (!held.named && file.named)) files.set(file.path, file);
      }
      for (const source of collected.sources) sources.add(source);
      for (const input of collected.buildInputs) {
        buildInputs.add(input);
        sources.add(input);
      }
      codeDirectories.push(...collected.codeDirectories);
    } catch (err) {
      if (err instanceof ApplicationFilesError) throw err;
      throw new ApplicationFilesError(local.manifestPath, err instanceof Error ? err.message : String(err), { cause: err });
    }
  }

  // A pattern sweeping a module's code directory sweeps the TypeScript its code was built from.
  const isTypeScriptSource = (file: ApplicationFile): boolean =>
    file.from !== undefined &&
    !file.named &&
    TYPESCRIPT_FILE.test(file.path) &&
    (buildInputs.has(file.from) || codeDirectories.some((dir) => file.from!.startsWith(dir + path.sep)));
  const kept = [...files.values()].filter((file) => !(options.archive && isTypeScriptSource(file)));

  for (const file of kept) {
    if (file.from === undefined) continue;
    // A path beyond a link names no file of the author's: the link and what it leads to are.
    for (const source of file.linked ? [file.linked.link, file.linked.target] : [file.from]) sources.add(source);
  }
  return { entryRelative: relative(entryPath), files: kept, modules, sources: [...sources].sort() };
}

async function collectModule(
  local: { module: LoadedModule; dir: string; manifestPath: string },
  label: string,
  relative: (file: string) => string,
  options: CollectOptions,
): Promise<{
  module: LocalModule;
  files: ApplicationFile[];
  sources: string[];
  buildInputs: string[];
  codeDirectories: string[];
}> {
  const { module, dir, manifestPath } = local;
  const { platform, archive = false, report } = options;
  const owner = readOwnerManifest(module.owner.text);
  const leftOut = new Set(options.leftOut?.({ module, dir, owner }) ?? []);
  const files: ApplicationFile[] = [];
  const realDir = fs.realpathSync(dir);
  const at = (rel: string): string => path.posix.join(relative(dir), rel);

  // **A file the manifest names and that is not there is a REFUSAL.** Skipping it
  // would leave an incomplete result that fails on its first start, on someone
  // else's machine.
  const take = (rel: string, why: string, named = true): void => {
    if (leftOut.has(rel)) return;
    const excluded = archive ? excludedFromArchive(rel) : envFile(rel) ? "it is an env file" : undefined;
    if (excluded !== undefined) {
      // A payload's env files are left out in silence, as they are read where it runs.
      if (!named || !archive) return;
      throw new Error(
        `${label} names '${rel}' (${why}), which is never deployed: ${excluded}. ` +
          `Move the file, or stop naming it.`,
      );
    }
    const from = path.join(dir, rel);
    if (!fs.existsSync(from)) {
      throw new Error(
        `${label} names '${rel}' (${why}) but there is no such file, so it cannot travel ` +
          `with the application, which carries every file its manifest names.`,
      );
    }
    if (!archive) {
      files.push({ path: at(rel), from, named });
      return;
    }
    for (const found of followLinks(dir, rel)) {
      if (found !== rel && excludedFromArchive(found) !== undefined) continue;
      const file = path.join(dir, found);
      const target = fs.realpathSync(file);
      files.push({
        path: at(found),
        from: file,
        ...(target === path.join(realDir, found) ? {} : { linked: { target, link: firstLink(dir, found) } }),
        named: named && found === rel,
      });
    }
  };
  // A native directory travels whole or not at all: its files are what its pin
  // covers. A payload keeps its links as links, as its digest counts them.
  const takeDirectory = async (entry: NativeEntry): Promise<void> => {
    if (leftOut.has(entry.path)) return;
    const root = path.join(dir, entry.path);
    const names = fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory() ? await listPayloadFiles(root) : [];
    if (names.length === 0) {
      throw new Error(
        `${label} names the directory '${entry.path}' (${entry.origin}) but there is no such directory ` +
          `holding a file, so it cannot travel with the application, which carries everything its manifest names.`,
      );
    }
    for (const name of names) {
      const rel = `${entry.path}/${name}`;
      if (archive) {
        take(rel, entry.origin);
        continue;
      }
      const from = path.join(dir, rel);
      const link = fs.lstatSync(from).isSymbolicLink() ? fs.readlinkSync(from) : undefined;
      files.push({ path: at(rel), from, named: true, ...(link === undefined ? {} : { link }) });
    }
  };
  const put = (rel: string, content: Uint8Array): void => {
    files.push({ path: at(rel), content, named: true });
  };

  // The manifest and its partials.
  const manifests: string[] = [];
  for (const file of [module.owner, ...module.partials]) {
    const onDisk = localPathOf(file.source);
    if (!onDisk) continue;
    manifests.push(onDisk);
    take(path.relative(dir, onDisk).split(path.sep).join("/"), "a manifest file");
  }
  if (fs.existsSync(path.join(dir, MODULE_LICENSE_FILE))) take(MODULE_LICENSE_FILE, "the module's license");

  // Everything the manifest NAMES: embedded files, assets, controller and
  // library entry points, native files.
  const written = collectModuleFileClaims(module.owner.text);
  const claims = expandDirectoryClaims(dir, archive ? expandLinkedDirectories(dir, written) : written, [...leftOut]);
  const namedFiles = new Set(written.filter((claim) => claim.role === "assets").map((claim) => claim.path));
  const assets = selectFiles(dir, owner.assetPatterns, { links: archive }).filter(
    (rel) => !nativeDirectoryHolding(owner.nativeDirectories, rel),
  );
  const declared = [
    ...claims.map((claim) => claim.path),
    ...assets,
    ...owner.native.entries.map((entry) => entry.path),
  ];
  assertSidecarNamesFree(claims, declared);
  assertNoticeNamesFree(claims, declared);
  assertRecordPathFree(declared);
  for (const claim of claims) {
    if (claim.role === "controller" || claim.role === "library" || claim.role === "browser") continue;
    take(claim.path, claim.origin, namedFiles.has(claim.path));
  }
  // With no source on disk the kernel serves the built files it finds at their paths.
  const browser = await buildBrowserClaims(dir, claims, options.buildCache, {
    portable: true,
    ...(options.packages ? { packages: options.packages } : {}),
  });
  for (const [rel, content] of browser.files) put(rel, content);
  for (const rel of assets) take(rel, "an assets: pattern", false);
  for (const entry of owner.native.entries) {
    if (platform && !selectorMatches(entry.selector, platform)) continue;
    if (entry.directory) await takeDirectory(entry);
    else take(entry.path, entry.origin);
  }

  const code = await buildCode({
    claims,
    dir,
    platform,
    buildCache: options.buildCache,
    libraries: options.libraries.get(module.owner.source),
    packages: options.packages,
    report,
  });
  for (const entry of code.prebuilt) take(entry.path, entry.origin);
  for (const built of code.built) put(built.path, built.content);

  // A bundler reports what it made up (a disabled or virtual input) as if it were a file.
  const isFile = (input: string): boolean => fs.statSync(input, { throwIfNoEntry: false })?.isFile() === true;
  const browserInputs = browser.inputs.filter(isFile);
  const codeInputs = code.inputs.filter(isFile);

  const codeDirectories = claims.flatMap((claim) => {
    const source = "localPath" in claim ? claim.localPath : undefined;
    const directory = source === undefined ? undefined : path.dirname(path.join(dir, source));
    return directory === undefined || directory === dir ? [] : [directory];
  });
  return {
    module: {
      module,
      dir,
      manifestPath,
      manifestRelative: relative(manifestPath),
      label,
      owner,
      claims,
      browser,
      codeBundles: code.bundles,
    },
    files,
    sources: [
      ...manifests,
      ...(archive
        ? [...buildConfigurationOf(codeInputs, { browser: false }), ...buildConfigurationOf(browserInputs, { browser: true })]
        : []),
    ],
    buildInputs: [...browserInputs, ...codeInputs],
    codeDirectories,
  };
}

function envFile(rel: string): boolean {
  return path.posix.basename(rel).startsWith(".env");
}

/** Build the code entry points one module's claims name, or leave them to their prebuilt files. */
async function buildCode(options: {
  claims: readonly ModuleFileClaim[];
  dir: string;
  platform: PlatformTarget | undefined;
  buildCache: string;
  libraries: SiblingLibraryMap | undefined;
  packages: PackageSupply | undefined;
  report: (message: string) => void;
}): Promise<{
  bundles: BundleProduct[];
  built: { path: string; content: Uint8Array }[];
  prebuilt: { path: string; origin: string }[];
  inputs: string[];
}> {
  const { claims, dir, platform, buildCache, libraries, packages, report } = options;
  const externals = externalLibraries(libraries);
  const bundles = new Map<string, BundleProduct>();
  const built = new Map<string, Uint8Array>();
  const prebuilt: { path: string; origin: string }[] = [];
  const inputs: string[] = [];
  for (const claim of claims) {
    if (claim.role !== "controller" && claim.role !== "library") continue;
    if (platform && !selectorMatches(claim.selector, platform)) continue;
    // One bundle holds every kind of a module.
    if (built.has(claim.path)) continue;
    const source = claim.localPath ? path.join(dir, claim.localPath) : undefined;
    if (source === undefined || !fs.existsSync(source)) {
      // No source to build from: the prebuilt file must be there — a controller
      // that is neither built nor buildable cannot travel.
      prebuilt.push({ path: claim.path, origin: claim.origin });
      const notices = noticesPathOf(claim.path);
      if (fs.existsSync(path.join(dir, notices))) prebuilt.push({ path: notices, origin: claim.origin });
      continue;
    }
    report(`building ${path.basename(dir)}/${claim.path}`);
    const bundle = await buildControllerBundle(source, buildCache, externals, { portable: true, ...(packages ? { packages } : {}) });
    built.set(claim.path, fs.readFileSync(bundle.path));
    if (bundle.notices) built.set(noticesPathOf(claim.path), fs.readFileSync(bundle.notices));
    bundles.set(claim.path, { path: claim.path, contributors: bundle.contributors });
    inputs.push(...bundle.inputs);
  }
  return {
    bundles: [...bundles.values()],
    built: [...built].map(([file, content]) => ({ path: file, content })),
    prebuilt,
    inputs,
  };
}

/** The bare specifiers a module's bundles import, with a local sibling's source
 *  directory — the same externals the kernel's own dev build passes. */
function externalLibraries(libraries: SiblingLibraryMap | undefined): SiblingLibrary[] {
  if (!libraries) return [];
  return [...libraries.values()].map((library) => ({
    specifier: library.specifier,
    ...(library.moduleDir && library.localPath
      ? { sourceDir: path.dirname(path.resolve(library.moduleDir, library.localPath)) }
      : {}),
  }));
}

/**
 * The regular files the module path `rel` stands for: itself, or — for a link —
 * what it leads to, at the link's own path. A link leaving its module, leading
 * nowhere or back to itself is refused.
 */
function followLinks(moduleDir: string, rel: string, within: readonly string[] = []): string[] {
  const abs = path.join(moduleDir, rel);
  let real: string;
  try {
    real = fs.realpathSync(abs);
  } catch {
    throw new Error(`'${rel}' is a symbolic link that leads nowhere.`);
  }
  const root = fs.realpathSync(moduleDir) + path.sep;
  if (!real.startsWith(root)) {
    throw new Error(`'${rel}' is a symbolic link that leaves its module, so what it leads to cannot travel with the application.`);
  }
  const stat = fs.statSync(real);
  if (stat.isFile()) return [rel];
  if (!stat.isDirectory()) throw new Error(`'${rel}' is neither a file nor a directory.`);
  if (within.includes(real)) throw new Error(`'${rel}' is a symbolic link that leads back to a directory holding it.`);
  return fs
    .readdirSync(real)
    .filter((name) => !EXCLUDED_DIRECTORIES.has(name))
    .sort()
    .flatMap((name) => followLinks(moduleDir, `${rel}/${name}`, [...within, real]));
}

/** The first link on the way to a module path reached through one. */
function firstLink(moduleDir: string, rel: string): string {
  let at = moduleDir;
  for (const segment of rel.split("/")) {
    at = path.join(at, segment);
    if (fs.lstatSync(at).isSymbolicLink()) return at;
  }
  return at;
}

/** Each directory claim that names a link, as a claim of every file it leads to. */
function expandLinkedDirectories(dir: string, claims: readonly ModuleFileClaim[]): ModuleFileClaim[] {
  return claims.flatMap((claim): ModuleFileClaim[] => {
    if (claim.role !== "assets" || !claim.directory) return [claim];
    const target = path.join(dir, claim.path);
    const stat = fs.statSync(target, { throwIfNoEntry: false });
    // A link in the middle of the path hides the directory from the module walk as one at its end does.
    if (!stat?.isDirectory() || fs.realpathSync(target) === path.join(fs.realpathSync(dir), claim.path)) return [claim];
    return followLinks(dir, claim.path).map((file) => ({ role: "assets", path: file, origin: claim.origin }));
  });
}

/**
 * Where each local module sits below the application's root.
 *
 * Two properties have to hold at once. Relative imports must keep resolving —
 * `source: ../shared` has to find the same module there as on disk — so the
 * offsets BETWEEN modules are preserved exactly. And the layout must be a
 * function of the manifests rather than of the machine: the segments above the
 * topmost module are the builder's own directory names.
 *
 * So the entry's directory is the anchor, every module is placed at its path
 * RELATIVE to it, and the whole layout is pushed down by as many anonymous
 * levels as the deepest `..` needs.
 */
function applicationLayout(moduleDirs: readonly string[], entryDir: string): (file: string) => string {
  const anchor = path.resolve(entryDir);
  const upward = (dir: string): number => {
    const rel = path.relative(anchor, path.resolve(dir)).split(path.sep);
    let up = 0;
    while (up < rel.length && rel[up] === "..") up++;
    return up;
  };
  const depth = Math.max(0, ...moduleDirs.map(upward));
  const pad = Array.from({ length: depth }, () => "_").join("/");
  return (file: string): string => {
    const rel = path.relative(anchor, path.resolve(file)).split(path.sep).join("/");
    const joined = pad ? `${pad}/${rel || "."}` : rel;
    const normalized = path.posix.normalize(joined);
    return normalized === "." ? "" : normalized;
  };
}

/** Write collected files below `root`, as `telo package` carries them. */
export function writeApplicationFiles(root: string, files: readonly ApplicationFile[]): void {
  for (const file of files) {
    const to = path.join(root, file.path);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (file.link !== undefined) fs.symlinkSync(file.link, to);
    else if (file.from !== undefined) fs.copyFileSync(file.from, to);
    else fs.writeFileSync(to, file.content!);
  }
}
