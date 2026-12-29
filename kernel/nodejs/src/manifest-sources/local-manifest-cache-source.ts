import {
  DEFAULT_MANIFEST_FILENAME,
  fileSourceFailure,
  manifestTextOf,
  manifestCacheKey,
  modulesRead,
  nestedModuleOrigin,
  parseOciRef,
  splitIntegrity,
  verifyIntegrity,
  type LoadedFile,
  type LoadedGraph,
  type ManifestSource,
} from "@telorun/analyzer";
import { statSync } from "fs";
import * as fs from "fs/promises";
import * as path from "path";
import { fileURLToPath, pathToFileURL } from "url";

import { publishCacheFile } from "../cache-entries.js";
import { hostEnv } from "../host-env.js";
import { TransportRegistry, defaultTransportRegistry } from "../transports/transport-registry.js";
import { remoteCacheRoot } from "../user-cache-root.js";
import { findWorkspaceRoot } from "../workspace-marker.js";
import {
  contentDigest,
  originKey,
  pinnedDigest,
  readOriginDigest,
  taggedRef,
  urlIndexName,
  writeOriginDigests,
} from "./origin-digests.js";

const CACHE_SUBDIR = ".telo/cache/manifests";

/** Verify that `candidate` resolves to a path under `root`. Returns the
 *  candidate path on success, `null` when any segment escapes the root.
 *  Guards against `..` segments inside module refs or HTTP pathnames. */
function joinUnder(root: string, ...segments: string[]): string | null {
  if (segments.some((s) => s === "")) return null;
  const candidate = path.join(root, ...segments);
  const resolved = path.resolve(candidate);
  const resolvedRoot = path.resolve(root);
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    return null;
  }
  return candidate;
}

/** What a moving name reaches: a digest, `null` for nothing, `undefined` when
 *  nothing is known. */
type IndexLookup = (name: string) => string | null | undefined;

/** Single source of truth for URL → cache path. Used identically by the
 *  reader (cache lookup) and writer (`writeManifestCache`). For any
 *  given import ref — an HTTP(S) URL or an `oci://` ref — both sides land on
 *  the same file: the owning transport supplies
 *  the coordinates, each segment taken from the ref already encoded
 *  (`encodeCachePathSegment`), and the analyzer's `manifestCacheKey` renders
 *  them, the grammar the hub's static manifest bucket and the editor's read
 *  path use.
 *
 *  Every copy is a content entry. A ref naming an artifact by tag is filed under
 *  the digest the tag reached; a ref whose coordinates carry no version (a URL)
 *  under the digest of the copy's bytes — `bytesDigest` when the writer holds
 *  them, else the digest its pin states, else the one its index entry names.
 *  A moving name is reached only through `lookup`, so a moved name repoints the
 *  index and never mixes old and new files. `entry` is the manifest's path in
 *  its artifact's manifest layer, which a writer holds and a nested module's ref
 *  does not name exactly.
 *
 *  Returns `null` for unsupported refs (file://, memory://, relative paths), a
 *  name whose digest is unknown, or a path-traversal attempt that would escape
 *  `cacheRoot`. */
function cachePathForUrl(
  rawUrl: string,
  cacheRoot: string,
  transports: TransportRegistry,
  lookup: IndexLookup,
  bytesDigest?: string,
  entry?: string,
): { file: string; digest?: string } | null {
  let ref = rawUrl;
  let digest: string | undefined;
  const tagged = taggedRef(rawUrl);
  if (tagged) {
    digest = lookup(tagged.key) ?? undefined;
    if (!digest) return null;
    ref = tagged.atDigest(digest);
  }
  let coords = transports.cacheCoords(ref);
  if (!coords) return null;
  if (coords.version === undefined) {
    const name = urlIndexName(rawUrl) ?? rawUrl;
    digest = bytesDigest ?? pinnedDigest(rawUrl) ?? lookup(name) ?? undefined;
    if (!digest) return null;
    coords = { ...coords, version: digest };
  }
  const key = manifestCacheKey(entry === undefined ? coords : { ...coords, file: entry });
  if (!key) return null;
  const file = joinUnder(cacheRoot, ...key.split("/"));
  return file === null ? null : { file, ...(digest !== undefined ? { digest } : {}) };
}

/** The PRE-WORKSPACE-ANCHOR manifest cache for an entry: always
 *  `<entry-dir>/.telo/cache/manifests`, regardless of marker or env override. `null`
 *  for an entry with no local anchor.
 *
 *  A single definition because two things read the old location and they must
 *  agree: the manifest source serves `telo.yaml` from it, and `moduleDirectoryFor`
 *  places that module's LAYERS beside it. Deriving the path twice is how the two
 *  halves end up disagreeing — the manifest resolving from the old root while its
 *  controller layers are looked for under the new one, which is exactly the
 *  offline boot the fallback exists to keep working. */
export function legacyManifestsDir(entryDir: string): string | null {
  return entryDir ? path.join(entryDir, CACHE_SUBDIR) : null;
}

/** `legacyManifestsDir`, or `null` when it would coincide with `current` — so the
 *  fallback is never a second lookup at the same place. */
export function legacyManifestsDirFallback(
  entryDir: string,
  current: string | null,
): string | null {
  const legacy = legacyManifestsDir(entryDir);
  if (legacy === null) return null;
  if (current !== null && path.resolve(legacy) === path.resolve(current)) return null;
  return legacy;
}

/**
 * Reads previously-cached manifest YAMLs from the resolved manifest cache. Sits
 * ahead of `HttpSource` in the source chain — a hit makes boot hermetic, a miss
 * falls through to the network source unchanged.
 *
 * Populated by `writeManifestCache`: every kernel load that may write saves what
 * it read, as `telo check` and `telo install` do.
 *
 * On a miss it consults the PRE-WORKSPACE-ANCHOR location
 * (`<entry-dir>/.telo/cache/manifests/`) before giving up. Every other cache in `.telo`
 * costs only CPU when it goes cold; this one costs network, so without the
 * fallback the move to a workspace-anchored root would stop a hermetic setup from
 * booting — its `telo install` output stranded at the old path, with the failure
 * surfacing as a network fetch on a machine that has no route out. Read-only
 * and one directory deep: writes always go to the current root, so the old copy
 * ages out rather than being maintained.
 */
export class LocalManifestCacheSource implements ManifestSource {
  private readonly cacheRoot: string | null;
  private readonly legacyRoot: string | null;
  private readonly transports: TransportRegistry;
  /** Every copy this source served, by the `file://` source it answered with:
   *  the ref it was requested as, the file, its text, the manifest cache
   *  directory it lives in and, for a tag, the digest its index entry named. A
   *  relative import inside a served module resolves against the ref, not the
   *  file. */
  private readonly served = new Map<
    string,
    { request: string; file: string; text: string; root: string; digest?: string }
  >();
  /** Names this source reaches through a digest of its caller's, ahead of the
   *  index on disk (`followIndex`). */
  private readonly followed = new Map<string, string | null>();

  constructor(entryDir: string, manifestsDir?: string) {
    // `manifestsDir` is the resolved manifest-cache directory threaded from a
    // single `resolveCacheRoot` (honours `TELO_CACHE_DIR`); when absent we fall
    // back to the entry-anchored default so library/test callers are unchanged.
    this.cacheRoot = manifestsDir ?? legacyManifestsDir(entryDir);
    this.legacyRoot = legacyManifestsDirFallback(entryDir, this.cacheRoot);
    this.transports = defaultTransportRegistry();
  }

  supports(url: string): boolean {
    return this.tryMap(url) !== null;
  }

  /** For the rest of this source's life, reach the index name `name` through
   *  `digest` — or reach no copy, for `null` — whatever the index on disk names:
   *  what a caller that has just asked the origin where a moved name points
   *  knows, and has not necessarily written. */
  followIndex(name: string, digest: string | null): void {
    this.followed.set(name, digest);
  }

  private indexDigest(root: string, name: string): string | null | undefined {
    return this.followed.has(name) ? this.followed.get(name) : readOriginDigest(root, name);
  }

  async read(url: string): Promise<{ text: string; source: string }> {
    const mapped = this.tryMap(url);
    if (!mapped) {
      throw new Error(
        `LocalManifestCacheSource does not support '${url}' (cache miss or unsupported scheme)`,
      );
    }
    // Verify the cached bytes against the import's inline hash before serving.
    // A mismatch is a terminal error — a poisoned cache must never be trusted,
    // and unlike the compiled-validator cache this is not a self-healing miss.
    const { integrity } = splitIntegrity(url);
    let bytes: Buffer;
    try {
      bytes = await fs.readFile(mapped.file);
    } catch (error) {
      throw fileSourceFailure(error, pathToFileURL(mapped.file).href);
    }
    if (integrity) {
      await verifyIntegrity(new Uint8Array(bytes), integrity, splitIntegrity(url).base);
    }
    const source = pathToFileURL(mapped.file).href;
    const text = manifestTextOf(bytes, source);
    this.served.set(source, {
      request: url,
      file: mapped.file,
      text,
      root: mapped.root,
      ...(mapped.digest !== undefined ? { digest: mapped.digest } : {}),
    });
    return { text, source };
  }

  resolveRelative(base: string, relative: string): string {
    // Once `read()` serves a file the canonical `source` is a file:// URL, so
    // any further include: / sibling resolution flows through LocalFileSource.
    // This method exists only for completeness; if the loader ever invokes it
    // with a cache-mapped base, fall back to file-URL semantics.
    const baseDir = base.endsWith("/") ? base : base.slice(0, base.lastIndexOf("/") + 1);
    return new URL(relative, baseDir).href;
  }

  /** A relative import inside a copy this source served resolves against the
   *  ref the copy was requested as, through the transport owning it — a module
   *  read from an artifact may import one shipped inside it, which the copy's
   *  location in the cache cannot name. `undefined` for a file this source did
   *  not serve, or a transport that resolves relative imports as paths. */
  async resolveRelativeImport(fromSource: string, relative: string): Promise<string | undefined> {
    const served = this.served.get(fromSource);
    if (!served) return undefined;
    return this.transports.resolveRelativeImport(served.request, relative, {
      text: served.text,
      file: served.file,
      holds: (ref) => this.tryMap(ref) !== null,
      // The digest the copy was reached through, never the index read again: a
      // tag cached anew since names another copy.
      recordedDigest: async (ref) =>
        served.digest !== undefined && originKey(ref) === originKey(served.request)
          ? served.digest
          : (this.indexDigest(served.root, originKey(ref)) ?? undefined),
    });
  }

  private tryMap(url: string): { file: string; root: string; digest?: string } | null {
    return this.tryMapIn(url, this.cacheRoot) ?? this.tryMapIn(url, this.legacyRoot);
  }

  private tryMapIn(
    url: string,
    root: string | null,
  ): { file: string; root: string; digest?: string } | null {
    if (root === null) return null;
    const mapped = cachePathForUrl(url, root, this.transports, (name) => this.indexDigest(root, name));
    if (!mapped) return null;
    const { file: candidate, digest } = mapped;
    // A regular file is the copy; a directory is resolved as a relative import
    // resolves on disk, to its `telo.yaml` — how a nested module's manifest is
    // found in the mirror of its artifact's manifest layer. A dangling symlink
    // or stat failure (ENOENT, EACCES, EISDIR-on-component) falls through as a
    // cache miss so the next source in the chain still gets a chance to serve
    // the URL.
    try {
      const stat = statSync(candidate);
      const at = digest !== undefined ? { root, digest } : { root };
      if (stat.isFile()) return { file: candidate, ...at };
      if (!stat.isDirectory()) return null;
      const inDirectory = path.join(candidate, DEFAULT_MANIFEST_FILENAME);
      return statSync(inDirectory).isFile() ? { file: inDirectory, ...at } : null;
    } catch {
      return null;
    }
  }
}

/**
 * Where the cache holds the copy of a canonical `source` URL: a tag's through
 * its index entry on disk, a URL's by the digest of `text`, without it by its
 * pin, else its index entry. A ref to a module nested in an artifact answers
 * the path it names there, which may be the module's directory. `null` for
 * sources that are not cached — file:// (already on disk), memory://
 * (transient) — a name the index does not hold, or any path that would escape
 * the cache root.
 *
 * Uses the same mapping function as `LocalManifestCacheSource` and
 * `writeManifestCache`, so writer and reader always agree on where every URL
 * lives.
 */
export function cachePathForCanonical(
  canonicalSource: string,
  entryDir: string,
  manifestsDir?: string,
  text?: string,
): string | null {
  const cacheRoot = manifestsDir ?? path.join(entryDir, CACHE_SUBDIR);
  return (
    cachePathForUrl(
      canonicalSource,
      cacheRoot,
      defaultTransportRegistry(),
      (name) => readOriginDigest(cacheRoot, name),
      text === undefined ? undefined : contentDigest(text),
    )?.file ?? null
  );
}

/** Where the copy of a file a load read is written: `null` for one that needs no
 *  caching. What a ref leaves open — the digest a tag reached, the entry a nested
 *  module's manifest is — is the reading's own (`file.artifact`), so a load files
 *  what it read whatever anything else in the process has read since. */
function copyPathOf(file: LoadedFile, cacheRoot: string, transports: TransportRegistry): string | null {
  // Most files are on disk already, so nothing is hashed for them.
  if (!transports.cacheCoords(file.source)) return null;
  const nested = nestedArtifactDigest(file.source) !== undefined;
  if (!file.artifact && (nested || taggedRef(file.source))) {
    throw new Error(
      `Cannot cache ${file.source}: its reading names no artifact, so neither the digest its ref reached nor its place in the artifact is known.`,
    );
  }
  return (
    cachePathForUrl(
      file.source,
      cacheRoot,
      transports,
      () => file.artifact?.digest,
      contentDigest(file.text),
      nested ? file.artifact!.path : undefined,
    )?.file ?? null
  );
}

/**
 * The directory under a manifest cache a module's layer trees live in, for its
 * pinned or canonical ref: named by the ref as written — a tag, never the
 * digest the tag reached — so a run reading the cached copy, one reading the
 * registry and a child that never read the tag itself all place the module
 * identically. Every tree in it is named by the pinned ref and its layers'
 * digests, so a moved tag adds trees and never mixes them. `null` where the
 * cache has no coordinates for the ref.
 */
export function moduleHomeForCanonical(
  canonicalSource: string,
  entryDir: string,
  manifestsDir?: string,
): string | null {
  const cacheRoot = manifestsDir ?? path.join(entryDir, CACHE_SUBDIR);
  const coords = defaultTransportRegistry().cacheCoords(canonicalSource);
  const key = coords && manifestCacheKey(coords);
  const file = key ? joinUnder(cacheRoot, ...key.split("/")) : null;
  return file ? path.dirname(file) : null;
}

/**
 * Persist every manifest file the load of `graph` read (owners + partials) to
 * the manifest cache — the versions it did not load included, or an offline
 * load could not choose the same ones — except a local entry manifest itself and any file:// or
 * memory:// sources (already on disk or transient). An `oci://` entry is kept.
 *
 * Every copy is a content entry, published whole by rename and never changed
 * once there. A module read by tag is filed under the digest that read reached,
 * a module nested in an artifact where its manifest sits in the manifest layer;
 * a manifest read over HTTP under the digest of its bytes, with its partials
 * beside it at their paths relative to it, where an include resolves from the
 * copy. The index entry of each moving name — a tag, a manifest's URL — is
 * written after its copy, so a reader following the index finds the copy
 * complete; the tag of every artifact a nested module was read out of gets one
 * too. Never deletes entries — stale versions stay until
 * `.telo/cache/manifests/` is removed by hand.
 *
 * `verified` are index entries the caller established with the origin; the digest
 * a read of `graph` reached wins over one.
 *
 * Returns the list of paths written, for diagnostics.
 */
export async function writeManifestCache(
  graph: LoadedGraph,
  entryDir: string,
  manifestsDir?: string,
  verified?: ReadonlyMap<string, string>,
): Promise<string[]> {
  const written: string[] = [];
  const seen = new Set<string>();
  const cacheRoot = manifestsDir ?? path.join(entryDir, CACHE_SUBDIR);
  const transports = defaultTransportRegistry();
  const index = new Map<string, string>(verified);

  for (const [, module] of modulesRead(graph)) {
    const owner = module.owner;
    const ownerCoords = transports.cacheCoords(owner.source);
    const byBytes = ownerCoords !== null && ownerCoords.version === undefined;
    // A local entry is on disk already. A registry entry is the application a
    // `telo install` warms, so its own manifest is part of the closure.
    const ownerSkipped = owner.source === graph.rootSource && !isOciEntry(owner.source);
    const ownerCopy = ownerSkipped ? null : copyPathOf(owner, cacheRoot, transports);
    for (const file of [owner, ...module.partials]) {
      if (file.source === graph.rootSource && !isOciEntry(file.source)) continue;
      if (byBytes && ownerSkipped) continue;
      if (seen.has(file.source)) continue;
      seen.add(file.source);

      const target =
        file === owner
          ? ownerCopy
          : byBytes
            ? ownerCopy && besideOwnerCopy(ownerCopy, owner.source, file.source)
            : copyPathOf(file, cacheRoot, transports);
      if (!target) continue;
      const tagged = taggedRef(file.source);
      if (tagged) index.set(tagged.key, file.artifact!.digest);
      // A pinned read reaches its copy through its pin, so only an unpinned one moves the URL's entry.
      if (file === owner && byBytes && pinnedDigest(owner.requestedUrl ?? owner.source) === undefined) {
        index.set(urlIndexName(owner.source) ?? owner.source, contentDigest(owner.text));
      }

      // A copy already holding these bytes is left alone, so a warmed cache on a
      // read-only filesystem is read, never written.
      if (await holdsText(target, file.text)) continue;
      await fs.mkdir(path.dirname(target), { recursive: true });
      await publishCacheFile(target, file.text);
      written.push(target);
    }
  }
  recordNestedOrigins(graph, index);
  await writeOriginDigests(cacheRoot, index);

  return written;
}

/**
 * Add to `index`, for every artifact a nested module was read out of, the digest
 * its tag was served at — what a later load identifies the cached parent's nested
 * modules by without the registry. The digest is the one the nested identity
 * carries (`oci://h/r@sha256:X/<path>`), never asked of the registry again, which
 * a moving tag would answer differently.
 */
function recordNestedOrigins(graph: LoadedGraph, index: Map<string, string>): void {
  const read = {
    modules: new Map(modulesRead(graph)),
    importEdges: new Map([...graph.importEdges, ...(graph.unloaded?.importEdges ?? [])]),
  };
  for (const module of read.modules.values()) {
    const digest = nestedArtifactDigest(module.owner.requestedUrl);
    if (digest === undefined) continue;
    const origin = nestedModuleOrigin(read, module.owner.source);
    const tagged = origin && taggedRef(origin.parent);
    // The index holds moving names only; a digest reference is its own identity.
    if (!tagged) continue;
    const known = index.get(tagged.key);
    if (known !== undefined && known !== digest) {
      throw new Error(
        `${origin.parent} was read at two different digests (${known}, ${digest}) in one load; its tag moved while loading. Run the command again.`,
      );
    }
    index.set(tagged.key, digest);
  }
}

/** Where a partial of a manifest filed by its bytes is kept: in the copy's
 *  directory, at the partial's path relative to the manifest, where an include
 *  resolves from the copy. A partial outside the manifest's directory has no
 *  such place, so the module cannot be cached. */
function besideOwnerCopy(ownerCopy: string, ownerSource: string, partialSource: string): string {
  const refuse = () =>
    new Error(
      `Cannot cache ${partialSource}: it lies outside the directory of ${ownerSource}, so the copy of the module cannot hold it beside its manifest.`,
    );
  const owner = new URL(ownerSource);
  const partial = new URL(partialSource);
  const ownerDir = owner.pathname.slice(0, owner.pathname.lastIndexOf("/") + 1);
  if (partial.origin !== owner.origin || partial.search !== "" || !partial.pathname.startsWith(ownerDir)) {
    throw refuse();
  }
  const segments = partial.pathname.slice(ownerDir.length).split("/").map(decodeURIComponent);
  if (segments.some((s) => s === "" || s === "." || s === ".." || s.includes("/") || s.includes("\\"))) {
    throw refuse();
  }
  return path.join(path.dirname(ownerCopy), ...segments);
}

const isOciEntry = (source: string): boolean => /^oci:\/\//i.test(source);

/** The digest of the artifact `ref` names a module inside of; `undefined` for
 *  every ref that names no module shipped inside another module's artifact. */
function nestedArtifactDigest(ref: string): string | undefined {
  if (!isOciEntry(ref)) return undefined;
  try {
    const { path: nested, reference } = parseOciRef(ref);
    return nested === undefined ? undefined : reference;
  } catch {
    return undefined;
  }
}

async function holdsText(file: string, text: string): Promise<boolean> {
  try {
    return (await fs.readFile(file, "utf-8")) === text;
  } catch {
    return false;
  }
}

/** Matches a URL scheme, as distinct from a Windows drive letter. `D:\src`
 *  satisfies RFC 3986's scheme grammar, so the second character is required:
 *  no registered scheme is one letter, and every drive is. */
const URL_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]+:/;

/** Resolve the entry-anchor directory for the manifest cache.
 *
 * For a file path or `file://` URL: returns the containing directory.
 * For a directory path: returns the directory itself.
 * For ANY other scheme: returns `null` (no local anchor; cache writes skipped).
 *
 * The rule is the scheme, not a list of known ones. Testing only for http(s)
 * left every other scheme falling through to `path.resolve`, which reads it as
 * a relative path: a `memory://app/telo.yaml` entry anchored its cache at
 * `<cwd>/memory:/app/.telo`. On POSIX that is a legal directory name, so the
 * kernel silently created one inside whatever directory it was run from and the
 * cache appeared to work; on Windows `:` is illegal in a filename, so the same
 * load failed at `mkdir`. A transient source has no local anchor by
 * construction — that is what the whole-scheme test says, and it now covers
 * `oci://` and any scheme added later without another edit here. */
export function resolveEntryDir(entryPath: string): string | null {
  const scheme = URL_SCHEME.exec(entryPath)?.[0];
  if (scheme !== undefined && scheme !== "file:") {
    return null;
  }
  let absolute: string;
  if (entryPath.startsWith("file://")) {
    absolute = fileURLToPath(entryPath);
  } else {
    absolute = path.resolve(entryPath);
  }
  try {
    const stat = statSync(absolute);
    return stat.isDirectory() ? absolute : path.dirname(absolute);
  } catch {
    return path.dirname(absolute);
  }
}

/** The single `.telo/cache` cache root for an entry, resolved once and threaded to
 *  every consumer (manifest cache, compiled validators, analysis stamps, npm
 *  install root, cargo target dirs) so none of them re-derive it or read the env
 *  independently.
 *
 *  Precedence: `TELO_CACHE_DIR` (the relocated root a prebuilt image bakes its
 *  deps into) wins; then the directory holding `telo-workspace.yaml`, so every
 *  app in one repo shares a cache instead of each carrying its own copy of the
 *  same manifests, validators, bundles and npm tree; then `<entry-dir>/.telo/cache`.
 *
 *  Anchoring on the marker's LOCATION only — never its `modules:` list, which is
 *  release scope — so a manifest in no release subtree (an example, a test
 *  fixture) shares the cache exactly as an app does. With no marker anywhere
 *  above, this collapses to what it did before the anchor existed, so the file
 *  enables the shared cache rather than gating one and deleting it cannot break
 *  a build.
 *
 *  A remote entry (`oci://`, `http(s)://`) has no directory to anchor on: it uses
 *  the per-user `<cache>/remote` (`remoteCacheRoot`), shared by every remote
 *  entry, unless `TELO_CACHE_DIR` names one. `null` for an entry with neither —
 *  a `memory://` source, or a machine with no per-user directory — in which case
 *  the disk cache is skipped. Consumers append the conventional subdirs:
 *  `manifests/`, `analysis/`, `validators/`, `controller-src/`, `npm/`. */
export function resolveCacheRoot(entryPath: string): string | null {
  const override = hostEnv().TELO_CACHE_DIR;
  if (override && override.trim()) return path.resolve(override.trim());
  if (isRemoteEntry(entryPath)) return remoteCacheRoot();
  const workspaceDir = resolveWorkspaceDir(entryPath);
  return workspaceDir ? path.join(workspaceDir, ".telo", "cache") : null;
}

/** Whether an entry is read from a registry or a web server rather than a disk. */
export function isRemoteEntry(entryPath: string): boolean {
  return /^(?:oci|https?):\/\//i.test(entryPath);
}

/** The directory `.telo/` lives in for an entry: the one holding
 *  `telo-workspace.yaml`, else the entry's own directory; `null` for an entry
 *  with no local anchor. */
export function resolveWorkspaceDir(entryPath: string): string | null {
  const entryDir = resolveEntryDir(entryPath);
  if (!entryDir) return null;
  return findWorkspaceRoot(entryDir) ?? entryDir;
}
