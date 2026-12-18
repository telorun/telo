/**
 * A loaded module's identity: what every table keyed by a module holds it
 * under, carried by `metadata.module`, an import's `metadata.resolvedModule` and
 * an import edge's `targetModule`. It comes from the canonical source of the
 * module's main file — the key the load graph holds it under once version
 * reconciliation repointed the import edges — and is spelled as the module's
 * `metadata.name` when no other module holds that name, else
 * `<name>-<first 12 lowercase hex of SHA-256 of the portable spelling of the
 * canonical source>`: a `file:` source as its URL path relative to the
 * directory of the entry's canonical source, segment by segment on the URL
 * paths as the canonical URLs spell them (`..` once per remaining base
 * segment, joined with `/`); any other source — and a `file:` source under a
 * non-`file:` entry — as its canonical URL unchanged
 * ({@link portableModuleSource}). The record holds the entry's source, so a
 * late claim digests against the same entry and the suffix is the same on
 * every machine.
 *
 * The bare name goes to the first claimant: the entry module, then every other
 * module the repointed edges reach in code-unit order of canonical source, then
 * any module a host reads after the load ({@link ModuleIdentities.claim}). A
 * module's name, which every printed surface shows, is read from the record
 * ({@link ModuleIdentities.nameOf}), never by stripping the suffix.
 *
 * Browser-safe.
 */
import type { ImportEdge, LoadedGraph, LoadedModule, ScopedImportEdge } from "./loaded-types.js";
import { isModuleKind } from "./module-kinds.js";

/**
 * The identity reader of a document: the module it belongs to. A non-module
 * document's `metadata.module`; a module document's own identity — its
 * `metadata.module` where that is not its name, else its `metadata.name`.
 */
export function moduleIdentityOfDocument(manifest: { kind?: unknown; metadata?: unknown } | null | undefined): string | undefined {
  const metadata = manifest?.metadata as { module?: unknown; name?: unknown } | undefined;
  if (typeof metadata?.module === "string" && metadata.module !== "") return metadata.module;
  if (manifest && isModuleKind(manifest.kind as string) && typeof metadata?.name === "string") return metadata.name;
  return undefined;
}

/** Hex digits of the source digest an identity carries. */
const DIGEST_LENGTH = 12;

/** The first 12 lowercase hex digits of the SHA-256 of `text`. */
export async function moduleSourceDigest(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
  let hex = "";
  for (const byte of digest) hex += byte.toString(16).padStart(2, "0");
  return hex.slice(0, DIGEST_LENGTH);
}

/** Bytes a `file:` URL path keeps as they are; Node's `pathToFileURL` set. */
const FILE_URL_KEPT = new Set("/-._~!$&'()*+,;=:@[]|^");

/** `source` as a canonical URL: an absolute path as its `file://` URL,
 *  encoded as `pathToFileURL` encodes it; anything else as it is. */
function locationOf(source: string): string {
  if (!source.startsWith("/")) return source;
  let out = "file://";
  for (const byte of new TextEncoder().encode(source)) {
    const char = String.fromCharCode(byte);
    const kept = byte < 0x80 && (/[A-Za-z0-9]/.test(char) || FILE_URL_KEPT.has(char));
    out += kept ? char : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** The path of a `file:` URL, or none for any other location. */
function fileUrlPath(url: string): string | undefined {
  if (!url.startsWith("file:")) return undefined;
  const rest = url.slice("file:".length);
  if (!rest.startsWith("//")) return rest;
  // `file:///p` has an empty host; a host, if any, ends at the next `/`.
  const afterSlashes = rest.slice(2);
  const slash = afterSlashes.indexOf("/");
  return slash < 0 ? "" : afterSlashes.slice(slash);
}

/** The spelling of canonical `source` an identity's digest reads, against the
 *  entry's canonical source `entry`: a `file:` source as its URL path relative
 *  to the entry's directory (`b/telo.yaml`, `../lib/b/telo.yaml`); any other
 *  source, and a `file:` source under a non-`file:` entry, as its canonical URL. */
export function portableModuleSource(source: string, entry: string): string {
  const sourceUrl = locationOf(source);
  const path = fileUrlPath(sourceUrl);
  const base = fileUrlPath(locationOf(entry));
  if (path === undefined || base === undefined) return sourceUrl;
  const target = path.split("/");
  const directory = base.split("/");
  directory.pop();
  let common = 0;
  while (common < directory.length && common < target.length && directory[common] === target[common]) common++;
  return [...new Array<string>(directory.length - common).fill(".."), ...target.slice(common)].join("/");
}

/** Every module identity of one load, and the name each one carries. */
export class ModuleIdentities {
  private readonly bySource: Map<string, string>;
  private readonly names: Map<string, string>;

  /** @param entry the entry's canonical source, which a `file:` source's
   *  digest is read relative to.
   *  @param overrides version reconciliation's loser → winner sources: a
   *  loser has its winner's identity and claims none of its own. */
  constructor(
    readonly entry: string,
    private readonly overrides: ReadonlyMap<string, string> = new Map(),
    shared?: { bySource: Map<string, string>; names: Map<string, string> },
  ) {
    this.bySource = shared?.bySource ?? new Map();
    this.names = shared?.names ?? new Map();
  }

  /** This record read through another graph's reconciliation: a claim made
   *  through either is a claim of the one record. */
  through(overrides: ReadonlyMap<string, string>): ModuleIdentities {
    return new ModuleIdentities(this.entry, overrides, { bySource: this.bySource, names: this.names });
  }

  /** The identity of the module at canonical `source`, once it has claimed one. */
  identityOf(source: string): string | undefined {
    return this.bySource.get(this.overrides.get(source) ?? source);
  }

  /** The name `identity` carries; an identity the record never assigned is a
   *  name no other module shares, so it is its own name. */
  nameOf(identity: string): string {
    return this.names.get(identity) ?? identity;
  }

  /** Every identity assigned, with the name it carries, in claim order. */
  entries(): IterableIterator<[string, string]> {
    return this.names.entries();
  }

  /**
   * The module at canonical `source`, named `name`, claims an identity after
   * everything the record holds — how a host registers a library it reads
   * after the load. A source that claimed already keeps its identity.
   */
  async claim(source: string, name: string): Promise<string> {
    const known = this.identityOf(source);
    if (known !== undefined) return known;
    const digest = this.names.has(name) ? await moduleSourceDigest(portableModuleSource(source, this.entry)) : undefined;
    return this.claimWith(source, name, digest);
  }

  /** `claim`, the digest supplied: required when `name` is held already. */
  claimWith(source: string, name: string, digest: string | undefined): string {
    const known = this.identityOf(source);
    if (known !== undefined) return known;
    let identity = name;
    if (this.names.has(name)) {
      if (digest === undefined) {
        throw new Error(
          `Module '${name}' at '${source}' shares its name with another module of the graph, ` +
            `and no digest of its source was computed to tell the two apart.`,
        );
      }
      identity = `${name}-${digest}`;
    }
    this.bySource.set(source, identity);
    this.names.set(identity, name);
    return identity;
  }
}

/** What identity assignment reads of a graph. */
export type ModuleIdentityGraph = Pick<LoadedGraph, "rootSource" | "modules" | "importEdges" | "scopedImportEdges" | "overrides">;

/** A module's written `metadata.name`, when its main file declares one. */
export function declaredModuleName(mod: LoadedModule): string | undefined {
  const doc = mod.owner.manifests.find((m) => m && isModuleKind(m.kind));
  const name = doc?.metadata?.name;
  return typeof name === "string" && name !== "" ? name : undefined;
}

/** Every module `graph` holds, in claim order: the entry, every module the
 *  repointed edges reach by code-unit order of source, then the rest — a
 *  reconciled loser never among them. */
function claimants(graph: ModuleIdentityGraph, overrides: ReadonlyMap<string, string>): string[] {
  const reached = new Set<string>();
  const walk = (source: string): void => {
    const mod = graph.modules.get(source);
    if (!mod || reached.has(source)) return;
    reached.add(source);
    for (const file of [mod.owner, ...mod.partials]) {
      const edges: ImportEdge[] = [
        ...(graph.importEdges.get(file.source)?.values() ?? []),
        ...((graph.scopedImportEdges?.get(file.source) ?? []) as ScopedImportEdge[]),
      ];
      for (const edge of edges) walk(overrides.get(edge.targetSource) ?? edge.targetSource);
    }
  };
  walk(graph.rootSource);
  const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const rest = [...graph.modules.keys()].filter((s) => !reached.has(s) && !overrides.has(s));
  reached.delete(graph.rootSource);
  return [graph.rootSource, ...[...reached].sort(byCodeUnit), ...rest.sort(byCodeUnit)];
}

/** Every name two modules of `graph` declare. */
function sharedNames(graph: ModuleIdentityGraph, sources: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const source of sources) {
    const name = declaredModuleName(graph.modules.get(source)!);
    if (name === undefined) continue;
    if (seen.has(name)) shared.add(name);
    seen.add(name);
  }
  return shared;
}

/** Assign every module of `graph` its identity, the suffix digests supplied. */
function assign(graph: ModuleIdentityGraph, digestOf: (source: string) => string | undefined): ModuleIdentities {
  // A graph built by hand may carry no reconciliation.
  const overrides = graph.overrides ?? new Map<string, string>();
  const identities = new ModuleIdentities(graph.rootSource, overrides);
  for (const source of claimants(graph, overrides)) {
    const name = declaredModuleName(graph.modules.get(source)!);
    if (name !== undefined) identities.claimWith(source, name, digestOf(source));
  }
  return identities;
}

/** The loader's assignment: every module of a freshly loaded graph claims, in
 *  claim order, each source sharing a name with another digested first. */
export async function assignModuleIdentities(graph: ModuleIdentityGraph): Promise<ModuleIdentities> {
  const order = claimants(graph, graph.overrides ?? new Map<string, string>());
  const shared = sharedNames(graph, order);
  const digests = new Map<string, string>();
  for (const source of order) {
    const name = declaredModuleName(graph.modules.get(source)!);
    if (name !== undefined && shared.has(name)) {
      digests.set(source, await moduleSourceDigest(portableModuleSource(source, graph.rootSource)));
    }
  }
  return assign(graph, (source) => digests.get(source));
}

/**
 * A graph a host loads after its load — a library no load reached — claims its
 * identities into the load's record `into`, after everything it holds and in
 * the graph's own claim order; a module `into` holds keeps its identity. The
 * graph then reads `into` and every edge names its target by it.
 */
export async function claimModuleIdentities(graph: LoadedGraph, into: ModuleIdentities): Promise<void> {
  const overrides = graph.overrides ?? new Map<string, string>();
  const record = into.through(overrides);
  for (const source of claimants(graph, overrides)) {
    const name = declaredModuleName(graph.modules.get(source)!);
    if (name !== undefined) await record.claim(source, name);
  }
  for (const edges of [...graph.importEdges.values(), ...(graph.scopedImportEdges?.values() ?? [])]) {
    for (const edge of edges.values()) {
      const identity = record.identityOf(edge.targetSource);
      if (identity === undefined) throw new Error(`No module identity was assigned to import target '${edge.targetSource}'.`);
      edge.targetModule = identity;
    }
  }
  graph.moduleIdentities = record;
}

const assigned = new WeakMap<object, ModuleIdentities>();

/**
 * The identity reader of a loaded graph: the record its load assigned, or —
 * for a graph built by hand — one assigned here over its modules, which needs
 * no digest while their names are unique.
 */
export function moduleIdentitiesOf(graph: ModuleIdentityGraph & { moduleIdentities?: ModuleIdentities }): ModuleIdentities {
  if (graph.moduleIdentities) return graph.moduleIdentities;
  let identities = assigned.get(graph.modules);
  if (!identities) {
    identities = assign(graph, () => undefined);
    assigned.set(graph.modules, identities);
  }
  return identities;
}

/** The identity of `mod` in `graph`; none for a module declaring no name or
 *  one the graph's record never assigned. */
export function moduleIdentityOf(
  graph: ModuleIdentityGraph & { moduleIdentities?: ModuleIdentities },
  mod: LoadedModule,
): string | undefined {
  return moduleIdentitiesOf(graph).identityOf(mod.owner.source);
}
