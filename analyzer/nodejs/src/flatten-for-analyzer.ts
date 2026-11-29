import { isCompiledValue, parseCanonicalTypeSchemaId, parseTeloTypeRef, type ResourceManifest } from "@telorun/sdk";
import { moduleInputBlock } from "./text-parameter.js";
import { inheritSchemaPlace, recordDocumentPlaces } from "./schema-provenance.js";
import { carryAuthoredSchemaRef } from "./authored-schema-refs.js";
import { isCelEnvironmentDoc } from "./cel-environment-document.js";
import { isKindDocument } from "./kind-declaration.js";
import type { ImportEdge, LoadedGraph, LoadedModule, ScopedImportEdge } from "./loaded-types.js";
import type { LoadedFile } from "./loaded-types.js";
import { isModuleKind } from "./module-kinds.js";
import { hostPathInputs as hostPathInputsOf, type HostPathInput } from "./host-path-slot.js";
import {
  injectedDeclarations,
  readLibraryLifecycle,
  readResourceInputs,
  type ResourceInput,
} from "./resource-input.js";
import { injectedNeedDeclarations, readNeeds, type NeedDeclaration } from "./need-type.js";
import type { ModuleDocuments } from "./module-documents.js";
import { forwardedShapeFieldsOf, refSentinelsIn } from "./contract-shapes.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { moduleCallSites } from "./cel-access-chains.js";
import { moduleCallNamesOfFile, SELF_ALIAS } from "./module-call-names.js";
import { expansionTagOf, isExpansionSentinel, isTaggedSentinel } from "@telorun/templating";
import { isRefusedImport } from "./loader-expansion-refusals.js";
import { scopedMemberPath } from "./scoped-imports.js";
import {
  scopedImportAnchorOf,
  scopedImportMembers,
  scopeHoldersOf,
  type ScopedImportAnchor,
  type ScopedImportMember,
} from "./scoped-import-identity.js";

/** One parsed `exports.resources` / `exports.kinds` entry. `name` is the exported
 *  instance name or kind suffix (the part after the dot, or the whole entry); `alias`
 *  (when set) is this library's own import the entry RE-EXPORTS from. */
export interface ParsedExportEntry {
  name: string;
  alias?: string;
}

/** Parse a single dotted export entry: `Alias.Name` → `{name: "Name", alias: "Alias"}`,
 *  bare `Name` → `{name: "Name"}`. The single grammar for `exports.resources` and
 *  `exports.kinds`, shared by the kernel's import controller and the analyzer/editor so
 *  the dotted-name split can't drift. A leading dot (`.Name`) has no alias by design —
 *  the empty prefix isn't a valid alias. */
export function parseExportEntry(entry: string): ParsedExportEntry {
  const dot = entry.indexOf(".");
  return dot > 0 ? { name: entry.slice(dot + 1), alias: entry.slice(0, dot) } : { name: entry };
}

/** The documents a library's consumer needs whatever it uses: the kinds it
 *  declares and its imports. */
function declaresKindOrImport(m: { kind?: unknown }): boolean {
  return m.kind === "Telo.Import" || isKindDocument(m);
}

/** The import-boundary forwarding rule, shared by `flattenForAnalyzer` (the
 *  CLI / kernel loader path) and telo studio's workspace projection so the
 *  two cannot drift. Given one module's stamped manifests and whether that
 *  module is the analysis entry (root), returns the manifests that cross into
 *  the consumer's flat analysis list:
 *
 *  - **Root module** — every manifest is local; returned unchanged. The root's
 *    internals (CEL / schema / refs) are validated in full.
 *  - **Imported module** — only its kind documents, `Telo.CelEnvironment` and
 *    `Telo.Import` docs cross unconditionally, plus the instances named in the
 *    module's `exports.resources` (stamped `metadata.forwardedExport: true`).
 *    The module doc and internal (unexported) instances are dropped — they
 *    belong to that module's own analysis pass.
 *
 *  `forwardedExport` marks an instance as a cross-module resolution TARGET only
 *  (keyed by `metadata.module`), so `resolveRefSentinels` files it under
 *  `byModuleName` and `!ref Alias.name` resolves, while `validate-references` /
 *  the per-resource validation loop never re-walk or re-validate it against the
 *  consumer's scope. A consumer that instead emits every module doc as a peer
 *  local manifest silently breaks both.
 *
 *  Dropping the module doc costs the consumer's analysis the one thing a
 *  forwarded manifest's CEL still needs: the `variables` / `secrets` / `ports`
 *  contract its expressions are evaluated against. That contract is carried
 *  across as {@link ModuleGlobals} on each forwarded manifest instead, so the
 *  consumer can check those reads in the DECLARING module's scope rather than
 *  either skipping them (a diagnostic performed nowhere) or judging them by its
 *  own block (a hard error the library author cannot act on). Stamped here
 *  because this is the only point where a manifest and its module doc are both
 *  in hand — by the time `analyze()` sees the flat list, the doc is gone. */
export function selectModuleManifestsForAnalysis(
  moduleManifests: ResourceManifest[],
  isRoot: boolean,
): ResourceManifest[] {
  if (isRoot) return moduleManifests;

  const libDoc = moduleManifests.find((m) => isModuleKind(m.kind));
  // An `exports.resources` entry is a bare name or a dotted `Alias.Name` (re-export). Only the
  // export NAME matches a local instance below; re-exports are forwarded by `forwardReExports`.
  const exportedResources = new Set<string>();
  for (const entry of (libDoc as { exports?: { resources?: unknown[] } } | undefined)?.exports
    ?.resources ?? []) {
    if (typeof entry !== "string") continue;
    exportedResources.add(parseExportEntry(entry).name);
  }

  const moduleGlobals = readModuleGlobals(libDoc);

  const out: ResourceManifest[] = [];
  for (const m of moduleManifests) {
    if (declaresKindOrImport(m)) {
      out.push(withModuleGlobals(m, moduleGlobals));
    } else if (
      !isModuleKind(m.kind) &&
      typeof m.metadata?.name === "string" &&
      exportedResources.has(m.metadata.name as string)
    ) {
      out.push({
        ...m,
        metadata: {
          ...m.metadata,
          forwardedExport: true,
          ...(moduleGlobals ? { moduleGlobals } : {}),
        } as ResourceManifest["metadata"],
      });
    }
  }
  out.push(...forwardedInternalCalls(moduleManifests, out, libDoc, moduleGlobals));
  // A forwarded manifest's `variables` / `secrets` are read where the library
  // writes them, and the shapes their entries name travel with them.
  const carriesGlobals = moduleGlobals !== undefined && out.length > 0;
  if (carriesGlobals) recordDocumentPlaces(libDoc!);
  out.push(...forwardedContractShapes(moduleManifests, out, libDoc, carriesGlobals));
  return out;
}

/** The names a library spells its own resources with: `Self` and its own
 *  `metadata.name`. */
function ownModuleNames(libDoc: ResourceManifest | undefined): ReadonlySet<string> {
  const libName = libDoc?.metadata?.name;
  return new Set(typeof libName === "string" ? [SELF_ALIAS, libName] : [SELF_ALIAS]);
}

/**
 * The library's own resources a forwarded declaration's expressions call through
 * `Self` or the library's name, closed over the calls those make in turn.
 *
 * A consumer's analysis holds a library's exports and kinds, not its internals —
 * yet what an exported function IS depends on what it calls: whether it is
 * deterministic, whether it needs its host, and what a rule condition calling it
 * evaluates to. Left behind, a call reaching an internal helper reached nothing
 * the consumer could see, and every one of those answers would be a guess.
 * Stamped `forwardedInternal`: the library's code, written in its names, never
 * something the consumer can reach.
 */
function forwardedInternalCalls(
  moduleManifests: readonly ResourceManifest[],
  forwarded: readonly ResourceManifest[],
  libDoc: ResourceManifest | undefined,
  moduleGlobals: ModuleGlobals | undefined,
): ResourceManifest[] {
  const ownNames = ownModuleNames(libDoc);
  const byName = new Map<string, ResourceManifest>();
  for (const m of moduleManifests) {
    const name = m.metadata?.name;
    if (typeof name !== "string" || isModuleKind(m.kind)) continue;
    if (declaresKindOrImport(m)) continue;
    byName.set(name, m);
  }
  const present = new Set(
    forwarded
      .filter(
        (m) =>
          !isModuleKind(m.kind) && !isKindDocument(m),
      )
      .map((m) => m.metadata?.name as string),
  );
  // Only calls through the library's own names are followed, so only those are
  // resolved as calls.
  const names = new Set([...moduleCallNamesOfFile(moduleManifests)].filter((n) => ownNames.has(n)));
  const out: ResourceManifest[] = [];
  const queue = [...forwarded];
  while (queue.length > 0) {
    const manifest = queue.shift()!;
    for (const { call } of moduleCallSites(manifest, names)) {
      const dot = call.indexOf(".");
      if (!ownNames.has(call.slice(0, dot))) continue;
      const name = call.slice(dot + 1);
      if (present.has(name)) continue;
      const target = byName.get(name);
      if (!target) continue;
      present.add(name);
      const internal = {
        ...target,
        metadata: {
          ...target.metadata,
          forwardedInternal: true,
          ...(moduleGlobals ? { moduleGlobals } : {}),
        } as ResourceManifest["metadata"],
      };
      out.push(internal);
      queue.push(internal);
    }
  }
  return out;
}

/**
 * The library's own named shapes that a forwarded declaration's contract or
 * signature names, closed over the shapes those name in turn.
 *
 * A kind's `outputType: !ref Money` resolves in the module that wrote it, and
 * `Money` is usually not exported — a shape a contract names is part of the
 * contract, not an instance a consumer reaches. Left behind, the reference
 * resolved to nothing in a consumer's analysis, and every comparison through it
 * (a child's contract against the abstract it replaces, a call's result type)
 * silently compared nothing.
 */
function forwardedContractShapes(
  moduleManifests: readonly ResourceManifest[],
  forwarded: readonly ResourceManifest[],
  libDoc: ResourceManifest | undefined,
  carriesGlobals: boolean,
): ResourceManifest[] {
  const ownNames = ownModuleNames(libDoc);
  const byName = new Map<string, ResourceManifest>();
  for (const m of moduleManifests) {
    const name = m.metadata?.name;
    if (typeof name !== "string" || isModuleKind(m.kind)) continue;
    if (declaresKindOrImport(m)) continue;
    byName.set(name, m);
  }
  const present = new Set(
    forwarded.filter((m) => !isModuleKind(m.kind)).map((m) => m.metadata?.name as string),
  );
  const out: ResourceManifest[] = [];
  const queue: Array<{ manifest: ResourceManifest; fields: readonly string[] }> = forwarded.map(
    // `schema` is followed only on a named shape: another kind's `schema:` field
    // may name a resource that is no shape at all.
    (manifest) => ({
      manifest,
      fields: forwardedShapeFieldsOf(manifest).filter((field) => field !== "schema" || isShapeDocument(manifest)),
    }),
  );
  if (carriesGlobals && libDoc) queue.push({ manifest: libDoc, fields: ["variables", "secrets"] });
  while (queue.length > 0) {
    const { manifest, fields } = queue.shift()!;
    const record = manifest as unknown as Record<string, unknown>;
    const names: string[] = [];
    const byId = new Set<string>();
    // A shape extending another by name folds the parent in when it resolves.
    for (const parent of [record.extends].flat()) {
      if (typeof parent === "string") names.push(parent);
    }
    for (const field of fields) {
      for (const { sentinel } of refSentinelsIn(record[field], field)) {
        const target = refSentinelTarget(sentinel);
        if (target && (target.alias === undefined || ownNames.has(target.alias))) {
          names.push(target.name);
        }
      }
      for (const name of ownShapeIdsIn(record[field], ownNames)) byId.add(name);
    }
    for (const name of [...names, ...byId]) {
      if (present.has(name)) continue;
      const shape = byName.get(name);
      if (!shape) continue;
      // A schema id names a shape only: a resource of that name declaring no
      // schema of its own is not one.
      if (!names.includes(name) && !isShapeDocument(shape)) continue;
      present.add(name);
      out.push({
        ...shape,
        metadata: { ...shape.metadata, forwardedShape: true } as ResourceManifest["metadata"],
      });
      queue.push({ manifest: shape, fields: ["schema"] });
    }
  }
  return out;
}

/** Whether a manifest carries a schema of its own, as a named shape does — or,
 *  as a whole-document `!if` / `!switch`, declares one in some branch. */
function isShapeDocument(manifest: ResourceManifest): boolean {
  const holds = (value: unknown): boolean => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    if (isExpansionSentinel(value)) {
      const tag = expansionTagOf(value);
      if (tag !== "if" && tag !== "switch") return false;
      const body = value as Record<string, unknown>;
      const branches = tag === "if" ? [body.then, body.else] : [...Object.values((body.cases ?? {}) as object), body.default];
      return branches.some(holds);
    }
    const schema = (value as Record<string, unknown>).schema;
    return !!schema && typeof schema === "object" && !Array.isArray(schema);
  };
  return holds(manifest);
}

/** The names of the library's own shapes a `$ref` under `value` names by id —
 *  canonical (`telo:<Library>/<Type>`) or authored (`telo://Self/<Type>`) — the
 *  spellings a shape names a sibling shape by, besides `!ref`. */
function ownShapeIdsIn(value: unknown, ownNames: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const ref = (node as Record<string, unknown>).$ref;
    const canonical = parseCanonicalTypeSchemaId(ref);
    if (canonical && ownNames.has(canonical.moduleName)) out.push(canonical.typeName);
    const authored = parseTeloTypeRef(ref);
    if (authored && ownNames.has(authored.authority)) out.push(authored.typeName);
    Object.values(node as Record<string, unknown>).forEach(walk);
  };
  walk(value);
  return out;
}

/** The declaring module's config contract, carried on a forwarded manifest so
 *  the consumer's analysis can type its CEL globals in the right scope. Only the
 *  namespaces whose typing is scope-dependent: `resources` is deliberately
 *  absent, see {@link readModuleGlobals}. */
export interface ModuleGlobals {
  variables?: Record<string, unknown>;
  secrets?: Record<string, unknown>;
  ports?: Record<string, unknown>;
  /** The declaring module's own `metadata` — what `module.<field>` reads. Its
   *  values, not a schema, because the fields are literals in the manifest and
   *  the module a resource belongs to is fixed at analysis time. */
  module?: Record<string, unknown>;
}

/** Read the schema-map blocks off a module doc, or `undefined` when it declares
 *  none (the globals then stay permissive, exactly as an absent doc does).
 *
 *  `resources` is NOT carried. The flat list holds only this module's EXPORTED
 *  instances, so a name list built from it would omit every internal one — and a
 *  `with:`-scoped resource is declared inline rather than as a doc, so it would
 *  be missing too. Both would read as "no such resource" in a consumer's pass:
 *  a false positive worse than the unchecked read it replaced. The consumer
 *  leaves a forwarded manifest's `resources` node open and the library's own
 *  analysis, which sees every name, does that check. */
export function readModuleGlobals(libDoc: ResourceManifest | undefined): ModuleGlobals | undefined {
  const doc = libDoc as Record<string, any> | undefined;
  if (!doc) return undefined;
  const globals: ModuleGlobals = {};
  for (const key of ["variables", "secrets", "ports"] as const) {
    // A library's text parameter reads as the record its importer hands over.
    const block = key === "ports" ? doc[key] : moduleInputBlock(doc, key);
    if (block && typeof block === "object" && !Array.isArray(block)) globals[key] = block as Record<string, unknown>;
  }
  // `module` is the declaring module's own identity, so it travels with a
  // forwarded manifest for the same reason the config blocks do: a library's
  // `module.version` is the LIBRARY's, and typing it from the consumer's entry
  // doc would report the app's version to the library that asked.
  const metadata = doc.metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    globals.module = metadata as Record<string, unknown>;
  }
  return Object.keys(globals).length > 0 ? globals : undefined;
}

function withModuleGlobals(
  m: ResourceManifest,
  moduleGlobals: ModuleGlobals | undefined,
): ResourceManifest {
  if (!moduleGlobals) return m;
  return {
    ...m,
    metadata: { ...m.metadata, moduleGlobals } as ResourceManifest["metadata"],
  };
}

/** Produce the flat manifest list `analyze()` consumes today.
 *
 *  Combines the entry module's manifests with `Telo.Definition`,
 *  `Telo.Abstract`, and `Telo.Import` docs forwarded from imported libraries
 *  (plus their `exports.resources` instances) via `selectModuleManifestsForAnalysis`.
 *  Stamps three flavours of metadata along the way:
 *
 *  - `metadata.source` and `metadata.sourceLine` — already on each manifest
 *    from `parseLoadedFile`, copied here unchanged.
 *  - `metadata.module` — the owning module's `Telo.Application` /
 *    `Telo.Library` `metadata.name`, applied to non-module manifests that
 *    don't already carry one.
 *  - `metadata.resolvedModuleName` / `metadata.resolvedNamespace` — for every
 *    `Telo.Import` manifest, looked up via `graph.importEdges` to find the
 *    target module's own `Telo.Library` identity. Without this, the
 *    analyzer's alias resolver and `validate-extends` fall back to
 *    path-derived identity and produce spurious diagnostics.
 *
 *  Position metadata (`positionIndex`) is NOT stamped on manifests —
 *  callers look it up via `findPositions(graph, ...)` on the LoadedGraph. */
export function flattenForAnalyzer(graph: LoadedGraph, plane?: DeclarationPlane): ResourceManifest[] {
  const result = flattenGraph(graph);
  if (!plane) return result;
  // The documents of the plane are the ones its registration registered: the
  // flattened set holds those objects, so what a registry read returns and what
  // the analysis walks are one document.
  let next = 0;
  const out = result.map((m) => {
    if (!isDeclarationPlaneDocument(m)) return m;
    const registered = plane.manifests[next++];
    if (!registered || !samePlaneDocument(registered, m)) {
      throw new Error(
        `The declaration plane does not match the graph it is flattened with: ` +
          `expected ${describePlaneDocument(m)}, found ${registered ? describePlaneDocument(registered) : "nothing"}.`,
      );
    }
    return registered;
  });
  if (next !== plane.manifests.length) {
    throw new Error(
      `The declaration plane does not match the graph it is flattened with: it holds ` +
        `${plane.manifests.length} documents and the graph ${next}.`,
    );
  }
  return out;
}

/**
 * The declaration plane of a loaded graph — the documents registration reads:
 * the entry's module doc, every `Telo.Import` (stamped with its target's
 * identity and export gates) and every kind document, the entry's and those
 * forwarded from each library — read before flatten, which reuses them.
 */
export interface DeclarationPlane {
  readonly manifests: readonly ResourceManifest[];
}

/** Whether registration reads `m`: a module doc, an import or a kind document. */
function isDeclarationPlaneDocument(m: ResourceManifest): boolean {
  return isModuleKind(m.kind) || declaresKindOrImport(m);
}

function samePlaneDocument(a: ResourceManifest, b: ResourceManifest): boolean {
  return (
    a.kind === b.kind &&
    a.metadata?.name === b.metadata?.name &&
    (a.metadata as { source?: unknown } | undefined)?.source === (b.metadata as { source?: unknown } | undefined)?.source
  );
}

function describePlaneDocument(m: ResourceManifest): string {
  return `${m.kind} '${String(m.metadata?.name)}' of ${String((m.metadata as { source?: unknown } | undefined)?.source)}`;
}

/** The declaration plane of `graph`, in the order flatten places it. */
export function declarationPlaneOf(graph: LoadedGraph): DeclarationPlane {
  return { manifests: flattenGraph(graph).filter(isDeclarationPlaneDocument) };
}

function flattenGraph(graph: LoadedGraph): ResourceManifest[] {
  const result: ResourceManifest[] = [];

  result.push(...selectModuleManifestsForAnalysis(collectModuleManifests(graph.entry), true));

  const paths = importPathsOf(graph);
  const seen = new Set<string>([graph.rootSource]);
  const queue: string[] = [graph.rootSource];

  while (queue.length > 0) {
    const fromSource = queue.shift()!;
    for (const edge of edgesFrom(graph, fromSource)) {
      if (seen.has(edge.targetSource)) continue;
      seen.add(edge.targetSource);
      queue.push(edge.targetSource);

      const targetModule = graph.modules.get(edge.targetSource);
      if (!targetModule) continue;

      const selected = selectModuleManifestsForAnalysis(collectModuleManifests(targetModule), false);
      const reached = paths.get(edge.targetSource) ?? [];
      const instances = (source: string) => paths.get(source)?.length ?? 0;
      // A library imported more than once is one module instance per import,
      // and a library importing one says which instance its references reach
      // by its own path: each instance document is forwarded once per import
      // path, stamped `metadata.importPath`, as that instance's.
      const stamped =
        instances(edge.targetSource) > 1 ||
        edgesFrom(graph, edge.targetSource).some((e) => instances(e.targetSource) > 1);
      if (!stamped) {
        result.push(...selected);
        continue;
      }
      for (const m of selected) {
        if (!isForwardedInstance(m)) {
          result.push(m);
          continue;
        }
        for (const importPath of reached) {
          result.push({ ...withOwnChoices(m), metadata: { ...m.metadata, importPath } as ResourceManifest["metadata"] });
        }
      }
    }
  }

  stampScopedImportIdentity(graph);
  forwardReExports(graph, result);

  // Stamp resolved import identity on every Telo.Import in the result by
  // reading the edge's pre-resolved name/namespace — no re-derivation from
  // manifest metadata. The edge is keyed by (owner-file, alias) which is
  // exactly the (metadata.source, metadata.name) pair on each Telo.Import.
  for (let i = 0; i < result.length; i++) {
    const m = result[i];
    if (m.kind !== "Telo.Import") continue;
    const owner = (m.metadata as { source?: string } | undefined)?.source;
    const alias = m.metadata?.name as string | undefined;
    if (!owner || !alias) continue;
    const edge = graph.importEdges.get(owner)?.get(alias);
    if (!edge) continue;

    const newMetadata: Record<string, unknown> = {
      ...m.metadata,
      resolvedModuleName: edge.targetModuleName,
      resolvedNamespace: edge.targetNamespace,
    };
    result[i] = { ...m, metadata: newMetadata as ResourceManifest["metadata"] };
  }

  return result;
}

/** An import edge as the walks over a graph read it, with its alias: an
 *  `imports:` entry's or a scope member's. */
type WalkedEdge = (ImportEdge & { alias: string }) | ScopedImportEdge;

/** Every import edge of the module at `source` — its `imports:` entries, then
 *  the `Telo.Import` documents its files declare as scope members. */
export function edgesFrom(graph: LoadedGraph, source: string): WalkedEdge[] {
  const out: WalkedEdge[] = [];
  for (const [alias, edge] of graph.importEdges.get(source) ?? []) out.push({ ...edge, alias });
  const mod = graph.modules.get(source);
  const files = mod ? [mod.owner.source, ...mod.partials.map((p) => p.source)] : [source];
  for (const file of files) out.push(...(graph.scopedImportEdges?.get(file) ?? []));
  return out;
}

/** The holder names a scope member's import sits under; none for `imports:`. */
function holdersOf(edge: WalkedEdge): string[] {
  return "holders" in edge ? edge.holders.map((h) => h.name) : [];
}

/**
 * Stamp each scoped `Telo.Import` member, in place, with the identity a
 * top-level import is stamped with — `resolvedModuleName`, `resolvedNamespace`,
 * `resolvedSource`, `sharedLibrary` — plus `scopeHolders`, the holder names from
 * its module's top level down. Its alias is a scope's instance name, never a
 * module alias, so nothing registers it as one.
 */
export function stampScopedImportIdentity(graph: LoadedGraph): void {
  for (const [file, edges] of graph.scopedImportEdges ?? []) {
    for (const edge of edges) stampScopedMember(edge.member, edge, file, graph);
  }
}

/**
 * {@link stampScopedImportIdentity} over another reading of the graph's files —
 * `manifests`, top-level documents carrying `metadata.source` (a compiled load
 * of the same files, which the kernel runs) — each member found by its place.
 */
export function stampScopedImportsIn(graph: LoadedGraph, manifests: readonly ResourceManifest[]): void {
  if (!graph.scopedImportEdges?.size) return;
  for (const m of manifests) {
    const file = (m.metadata as { source?: string } | undefined)?.source;
    const edges = file ? graph.scopedImportEdges.get(file) : undefined;
    if (!edges) continue;
    for (const edge of edges) {
      if (edge.holders[0]!.name !== m.metadata?.name) continue;
      let node: unknown = m;
      for (const key of edge.place) node = (node as Record<string | number, unknown> | undefined)?.[key];
      const member = node as Record<string, unknown> | undefined;
      if (member?.kind === "Telo.Import" && (member === edge.member || sameName(member, edge))) {
        stampScopedMember(member, edge, file!, graph);
      }
    }
  }
}

/** Whether `member`, found at `edge`'s place, is the member it records: named
 *  as it is, or — a branch a choice declares — named by the tag. */
function sameName(member: Record<string, unknown>, edge: ScopedImportEdge): boolean {
  const name = (member.metadata as { name?: unknown } | undefined)?.name;
  return name === undefined ? (edge.member.metadata as { name?: unknown } | undefined)?.name === undefined : name === edge.alias;
}

function stampScopedMember(
  member: Record<string, unknown>,
  edge: ScopedImportEdge,
  file: string,
  graph: LoadedGraph,
): void {
  const target = graph.modules.get(edge.targetSource);
  const libDoc = target?.owner.manifests.find((m) => m && isModuleKind(m.kind));
  const meta = { ...((member.metadata as Record<string, unknown> | undefined) ?? {}) };
  meta.resolvedModuleName = edge.targetModuleName;
  meta.resolvedNamespace = edge.targetNamespace;
  meta.resolvedSource = edge.targetSource;
  meta.scopeHolders = edge.holders.map((h) => h.name);
  meta.scopePath = scopedMemberPath(edge.place);
  meta.scopeField = edge.holders[edge.holders.length - 1]!.field;
  meta.scopeAnchor = {
    filePath: file,
    resource: { kind: edge.holderKind, name: edge.holders[0]!.name },
    path: meta.scopePath,
  };
  if (readLibraryLifecycle(libDoc) === "shared") meta.sharedLibrary = true;
  member.metadata = meta;
}

export { scopeHoldersOf, scopedImportAnchorOf, scopedImportMembers, type ScopedImportAnchor, type ScopedImportMember };

/**
 * `manifest` with every `!if` / `!switch` / `!for-each` in it a node of its
 * own, and every container on the way to one: a choice is read and decided by
 * its node, so two instances of one document must not share one. Every other
 * node is shared, and a copied node carries the place and the authored `$ref`
 * of the node it copies.
 */
function withOwnChoices(manifest: ResourceManifest): ResourceManifest {
  const visit = (node: unknown): unknown => {
    if (!node || typeof node !== "object" || isTaggedSentinel(node) || isCompiledValue(node)) return node;
    let changed = isExpansionSentinel(node);
    const copy = Array.isArray(node)
      ? node.map((child) => {
          const next = visit(child);
          if (next !== child) changed = true;
          return next;
        })
      : Object.fromEntries(
          Object.entries(node).map(([key, child]) => {
            const next = key === "metadata" && node === manifest ? child : visit(child);
            if (next !== child) changed = true;
            return [key, next];
          }),
        );
    if (!changed) return node;
    inheritSchemaPlace(copy, node);
    carryAuthoredSchemaRef(node, copy);
    return copy;
  };
  return visit(manifest) as ResourceManifest;
}

/** An exported instance, an internal one it calls, or a named shape — a module
 *  instance's own document, as opposed to the module's kinds and imports. A
 *  shape is one: its choices read the instance's inputs. */
function isForwardedInstance(m: ResourceManifest): boolean {
  const meta = m.metadata as { forwardedExport?: unknown; forwardedInternal?: unknown; forwardedShape?: unknown } | undefined;
  return meta?.forwardedExport === true || meta?.forwardedInternal === true || meta?.forwardedShape === true;
}

/**
 * Every import path from the root reaching each library — the aliases from the
 * root down, the module-instance identity the need table names needs by. A
 * `lifecycle: shared` library is one instance, named by the library itself
 * whatever reaches it, and the libraries beneath it are reached under its name.
 */
function importPathsOf(graph: LoadedGraph): Map<string, string[][]> {
  const out = new Map<string, string[][]>();
  const walk = (source: string, path: readonly string[], stack: ReadonlySet<string>) => {
    for (const edge of edgesFrom(graph, source)) {
      const alias = edge.alias;
      if (stack.has(edge.targetSource)) continue;
      const target = graph.modules.get(edge.targetSource);
      const libDoc = target?.owner.manifests.find((m) => m && isModuleKind(m.kind));
      if (readLibraryLifecycle(libDoc) === "shared") {
        // One instance, walked once.
        if (out.has(edge.targetSource)) continue;
        const reached = [edge.targetModuleName];
        out.set(edge.targetSource, [reached]);
        walk(edge.targetSource, reached, new Set([...stack, edge.targetSource]));
        continue;
      }
      const reached = [...path, ...holdersOf(edge), alias];
      out.set(edge.targetSource, [...(out.get(edge.targetSource) ?? []), reached]);
      walk(edge.targetSource, reached, new Set([...stack, edge.targetSource]));
    }
  };
  walk(graph.rootSource, [], new Set([graph.rootSource]));
  return out;
}

/** A re-export declared in a library's `exports.resources` as a dotted `Alias.Name`:
 *  module `module` re-exports the instance `name` reached through its own import
 *  aliased `alias`. */
export interface ReExportSpec {
  module: string;
  alias: string;
  name: string;
}

/** Extract re-export specs from a library doc's `exports.resources` — the dotted `Alias.Name`
 *  entries (bare-name locals are forwarded by the BFS instead). Shared by the CLI graph path
 *  and the editor's workspace projection so the two cannot drift. */
export function reExportSpecsFromExports(
  moduleName: string,
  exportsResources: readonly unknown[] | undefined,
): ReExportSpec[] {
  const specs: ReExportSpec[] = [];
  for (const entry of exportsResources ?? []) {
    if (typeof entry !== "string") continue;
    const { name, alias } = parseExportEntry(entry);
    if (!alias || alias === "Self") continue;
    specs.push({ module: moduleName, alias, name });
  }
  return specs;
}

/** Forward re-exported instances (`exports.resources: [!ref Alias.name]`) transitively so a
 *  consumer's `!ref Consumer.name` resolves in `resolveRefSentinels` (keyed by the RE-EXPORTING
 *  module). The owning instance is already forwarded under its own module; here we emit an
 *  additional copy stamped under each re-exporting module (a declaration behind `!if`/`!switch`
 *  is forwarded as its choice, see `reExportedChoice`). A fixpoint loop forwards chains of arbitrary depth (`app → api → domain → …`): each pass can
 *  resolve a re-export whose source was emitted in a prior pass. Graph-agnostic: `aliasToModule`
 *  maps `(module, alias)` to the imported module's name. Mutates `result` in place. */
export function forwardReExportManifests(
  result: ResourceManifest[],
  specs: readonly ReExportSpec[],
  aliasToModule: (module: string, alias: string) => string | undefined,
): void {
  // Index forwarded instances by `module\0name` (only re-export TARGETS are
  // forwarded) — one per module instance, where flatten forwarded one per import.
  const forwarded = new Map<string, ResourceManifest[]>();
  const add = (key: string, m: ResourceManifest) => forwarded.set(key, [...(forwarded.get(key) ?? []), m]);
  for (const m of result) {
    const meta = m.metadata as { module?: string; name?: string; forwardedExport?: boolean };
    if (meta?.forwardedExport && meta.module && meta.name) add(`${meta.module}\0${meta.name}`, m);
  }

  // Canonicalize an authored/forwarded kind to a scope-independent `<module>.<Kind>` using the
  // owning module's own import aliases. Idempotent: an already-canonical kind whose prefix isn't
  // an alias of `ownerModule` is returned unchanged, so re-exports of re-exports stay stable.
  const canonicalKind = (kind: string, ownerModule: string): string => {
    if (kind.startsWith("Self.")) return `${ownerModule}.${kind.slice("Self.".length)}`;
    const dot = kind.indexOf(".");
    if (dot <= 0) return kind;
    const target = aliasToModule(ownerModule, kind.slice(0, dot));
    return target ? `${target}.${kind.slice(dot + 1)}` : kind;
  };

  // Fixpoint — bounded by the number of specs (each can be satisfied at most once).
  for (let pass = 0; pass <= specs.length; pass++) {
    let added = false;
    for (const spec of specs) {
      const key = `${spec.module}\0${spec.name}`;
      if (forwarded.has(key)) continue;
      const sourceModule = aliasToModule(spec.module, spec.alias);
      if (!sourceModule) continue;
      const sources = forwarded.get(`${sourceModule}\0${spec.name}`);
      if (!sources) continue; // source not forwarded yet — a later pass may satisfy it
      // A copy per instance of the re-exporting module: the source instance it
      // reaches through `spec.alias` is the one whose import path ends there.
      for (const src of sources) {
        const sourceMeta = src.metadata as {
          importPath?: readonly string[];
          reExport?: { importPath?: readonly string[] };
        };
        // A re-exported choice keeps its own stamps for deciding; the path its
        // instance is reached by is the re-export's.
        const sourcePath = sourceMeta.reExport ? sourceMeta.reExport.importPath : sourceMeta.importPath;
        if (sourcePath && sourcePath[sourcePath.length - 1] !== spec.alias) continue;
        if (isExpansionSentinel(src)) {
          const manifest = reExportedChoice(src, spec, sourceModule, sourcePath, canonicalKind);
          result.push(manifest);
          add(key, manifest);
          added = true;
          continue;
        }
        const kind = canonicalKind(src.kind as string, sourceModule);
        const manifest: ResourceManifest = {
          ...src,
          kind,
          metadata: {
            ...src.metadata,
            name: spec.name,
            module: spec.module,
            forwardedExport: true,
            // The module that DECLARED it, whose scope its own references are
            // written in — a projection hop through the copy resolves there.
            declaringModule:
              (src.metadata as { declaringModule?: string }).declaringModule ?? sourceModule,
            ...(sourcePath ? { importPath: sourcePath.slice(0, -1) } : {}),
          } as ResourceManifest["metadata"],
        };
        result.push(manifest);
        add(key, manifest);
        added = true;
      }
    }
    if (!added) break;
  }
}

/**
 * A re-export of a declaration written behind `!if` / `!switch`. The copy stays
 * the source's own document — its module and import path decide the choice,
 * since its condition reads the declaring library's inputs through the import
 * that library was reached by — with each branch's kind made canonical, so the
 * chosen declaration needs no alias of the library. `metadata.reExport` carries
 * the stamps the expansion puts on the declaration it yields (`expandChoices`).
 */
function reExportedChoice(
  src: ResourceManifest,
  spec: ReExportSpec,
  sourceModule: string,
  sourcePath: readonly string[] | undefined,
  canonicalKind: (kind: string, ownerModule: string) => string,
): ResourceManifest {
  const meta = src.metadata as {
    declaringModule?: string;
    reExport?: { declaringModule: string; importPath?: readonly string[] };
  };
  const previous = meta.reExport;
  const canonicalBranches = (value: unknown): unknown => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const record = value as Record<string, unknown>;
    if (isExpansionSentinel(value)) {
      const out: Record<string, unknown> = { ...record };
      for (const key of ["then", "else", "default"]) if (key in out) out[key] = canonicalBranches(out[key]);
      const cases = out.cases;
      if (cases && typeof cases === "object" && !Array.isArray(cases)) {
        out.cases = Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, canonicalBranches(v)]));
      }
      return out;
    }
    return typeof record.kind === "string" ? { ...record, kind: canonicalKind(record.kind, sourceModule) } : value;
  };
  const body = previous ? src : (canonicalBranches(src) as ResourceManifest);
  return {
    ...body,
    metadata: {
      ...src.metadata,
      reExport: {
        name: spec.name,
        module: spec.module,
        declaringModule: previous?.declaringModule ?? meta.declaringModule ?? sourceModule,
        ...(sourcePath ? { importPath: sourcePath.slice(0, -1) } : {}),
      },
    } as ResourceManifest["metadata"],
  };
}

/** Resolve every library's `exports.kinds` to a per-module map `suffix → canonical
 *  <owningModule>.<Kind>`, following re-exports (`Alias.Kind`) transitively via a fixpoint.
 *  `modules` lists each library's name + its raw `exports.kinds`; `aliasToModule(module, alias)`
 *  maps one of that module's import aliases to the imported module's name. Graph-agnostic —
 *  shared by the CLI graph path and the editor's workspace projection. */
export function resolveExportedKinds(
  modules: ReadonlyArray<{ module: string; exportsKinds: readonly string[] | undefined }>,
  aliasToModule: (module: string, alias: string) => string | undefined,
): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  // Modules declaring NO `exports.kinds` export every kind they define (the legacy permissive
  // default), so they have no table to look a re-exported suffix up in. `[]` is a real gate
  // that exports nothing — the two must stay distinguishable here.
  const ungated = new Set(
    modules.filter((m) => m.exportsKinds === undefined).map((m) => m.module),
  );
  const tableFor = (m: string): Map<string, string> => {
    let t = out.get(m);
    if (!t) out.set(m, (t = new Map()));
    return t;
  };
  for (let pass = 0; pass <= modules.length; pass++) {
    let changed = false;
    for (const { module, exportsKinds } of modules) {
      const table = tableFor(module);
      for (const entry of exportsKinds ?? []) {
        const { name: suffix, alias } = parseExportEntry(entry);
        if (table.has(suffix)) continue;
        if (!alias) {
          table.set(suffix, `${module}.${suffix}`);
          changed = true;
          continue;
        }
        const source = aliasToModule(module, alias);
        // Re-exporting FROM an ungated module resolves straight to it: the kernel derives
        // the gate from the raw entry list and allows this, so dropping it here would make
        // the analyzer reject a manifest the runtime accepts — the exact shape the migration
        // path relies on (a gated wrapper over an already-published, ungated module).
        const canonical = source
          ? (out.get(source)?.get(suffix) ??
            (ungated.has(source) ? `${source}.${suffix}` : undefined))
          : undefined;
        if (canonical) {
          table.set(suffix, canonical);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return out;
}

/** Stamp `metadata.reExportedKinds` (suffix → canonical kind) onto every `Telo.Import` whose
 *  target re-exports kinds, so the analyzer can register the re-export mappings. Only entries
 *  that point at a module OTHER than the import's own target are stamped (genuine re-exports;
 *  a locally-defined kind resolves through the normal alias path). Stamped on `metadata` (which
 *  permits additional properties, like `resolvedModuleName`) since the `Telo.Import` schema
 *  forbids extra top-level fields. Shared by both paths. */
export function stampReExportedKinds(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  exportedKinds: Map<string, Map<string, string>>,
): void {
  for (const { manifest, targetModule } of imports) {
    const table = exportedKinds.get(targetModule);
    if (!table) continue;
    const reExported: Record<string, string> = {};
    for (const [suffix, canonical] of table) {
      if (canonical !== `${targetModule}.${suffix}`) reExported[suffix] = canonical;
    }
    if (Object.keys(reExported).length === 0) continue;
    (manifest.metadata as Record<string, unknown>).reExportedKinds = reExported;
  }
}

/** Stamp `metadata.exportedKinds` (the target's `exports.kinds` gate as bare suffixes) onto
 *  every `Telo.Import` whose target declares one, so the analyzer enforces the same gate the
 *  kernel does. Stamped on `metadata` for the same reason as `reExportedKinds` — the
 *  `Telo.Import` schema forbids extra top-level fields.
 *
 *  The gate comes from the DECLARED entries, parsed exactly as the kernel parses them
 *  (`parseExportEntry` — `Alias.Kind` yields `Kind`), never from the resolved re-export
 *  table. That table drops a re-export whose source module declares no `exports.kinds`, so
 *  deriving the gate from it would reject `exports.kinds: [Cee.Thing]` — a gate the kernel
 *  honours — as "not exported".
 *
 *  A target that declares no `exports.kinds` is absent from `gatedModules` and goes unstamped,
 *  which the analyzer reads as unrestricted. That is the legacy permissive default, kept so
 *  already-published module versions stay importable; making kinds private by default means
 *  stamping every loaded target instead, which breaks those versions (see import-controller). */
export function stampExportedKinds(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  declaredKinds: ReadonlyMap<string, readonly string[]>,
): void {
  for (const { manifest, targetModule } of imports) {
    const declared = declaredKinds.get(targetModule);
    if (!declared) continue;
    (manifest.metadata as Record<string, unknown>).exportedKinds = [...declared];
  }
}

/** Every library's exported evaluation environments, `suffix → canonical
 *  <owningModule>.<Name>`: an `exports.resources` entry naming an environment the
 *  library declares, or — `Alias.Name`, followed transitively — one its import
 *  exports. `aliasToModule` maps one of a module's import aliases to the module
 *  it imports. */
export function resolveExportedEnvironments(
  modules: ReadonlyArray<{ module: string; exported: readonly unknown[]; declared: ReadonlySet<string> }>,
  aliasToModule: (module: string, alias: string) => string | undefined,
): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>(modules.map(({ module }) => [module, new Map()]));
  for (let pass = 0; pass <= modules.length; pass++) {
    let changed = false;
    for (const { module, exported, declared } of modules) {
      const table = out.get(module)!;
      for (const entry of exported) {
        if (typeof entry !== "string") continue;
        const { name, alias } = parseExportEntry(entry);
        if (table.has(name)) continue;
        const source = alias ? aliasToModule(module, alias) : undefined;
        const canonical = alias ? source && out.get(source)?.get(name) : declared.has(name) ? `${module}.${name}` : undefined;
        if (!canonical) continue;
        table.set(name, canonical);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return out;
}

/** Stamp `metadata.exportedEnvironments` (name → canonical environment) onto every
 *  `Telo.Import` whose target exports evaluation environments, on `metadata` for the
 *  reason `exportedKinds` is. */
export function stampExportedEnvironments(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  environments: ReadonlyMap<string, ReadonlyMap<string, string>>,
): void {
  for (const { manifest, targetModule } of imports) {
    const table = environments.get(targetModule);
    if (!table || table.size === 0) continue;
    (manifest.metadata as Record<string, unknown>).exportedEnvironments = Object.fromEntries(table);
  }
}

/** CLI/kernel adapter: collect re-export specs + alias map from a LoadedGraph. */
function forwardReExports(graph: LoadedGraph, result: ResourceManifest[]): void {
  const ownerSourceOf = new Map<string, string>();
  const specs: ReExportSpec[] = [];
  const kindModules: Array<{ module: string; exportsKinds: string[] | undefined }> = [];
  // Modules that DECLARE `exports.kinds` → the gate, as bare suffixes parsed the same way
  // the kernel parses them. A module that declares none is absent, leaving importers ungated
  // (see stampExportedKinds).
  const declaredKinds = new Map<string, readonly string[]>();
  const environmentModules: Array<{ module: string; exported: readonly unknown[]; declared: ReadonlySet<string> }> = [];
  /** Each library's declared `resources:` block, by module name — the inward
   *  half, stamped onto its importers below. */
  const requiredResources = new Map<string, readonly ResourceInput[]>();
  /** Each library's declared `needs:` block, by module name. */
  const requiredNeeds = new Map<string, readonly NeedDeclaration[]>();
  /** Libraries declaring `lifecycle: shared` — a singleton every import
   *  resolves to, so a per-import override of it is a contradiction. */
  const sharedModules = new Set<string>();
  /** Every resource name each library declares, exported or not. */
  const declaredResources = new Map<string, readonly string[]>();
  /** Each library's `variables.<name>` / `secrets.<name>` holding a host path,
   *  with the non-path constants each also accepts. */
  const hostPathInputs = new Map<string, Record<string, HostPathInput>>();
  for (const [source, mod] of graph.modules) {
    if (source === graph.rootSource) continue; // root is an Application — no exports
    const libDoc = mod.owner.manifests.find((m) => m && isModuleKind(m.kind)) as
      | (ResourceManifest & { exports?: { resources?: unknown[]; kinds?: string[] } })
      | undefined;
    const moduleName = libDoc?.metadata?.name as string | undefined;
    if (!libDoc || !moduleName) continue;
    ownerSourceOf.set(moduleName, mod.owner.source);
    specs.push(...reExportSpecsFromExports(moduleName, libDoc.exports?.resources));
    kindModules.push({ module: moduleName, exportsKinds: libDoc.exports?.kinds });
    environmentModules.push({
      module: moduleName,
      exported: libDoc.exports?.resources ?? [],
      declared: new Set(
        collectModuleManifests(mod)
          .filter(isCelEnvironmentDoc)
          .map((m) => m.metadata?.name as string),
      ),
    });
    const inputs = readResourceInputs(libDoc);
    if (inputs.length > 0) requiredResources.set(moduleName, inputs);
    const needs = readNeeds(libDoc);
    if (needs.length > 0) requiredNeeds.set(moduleName, needs);
    const hostPaths = hostPathInputsOf(libDoc as unknown as Record<string, unknown>);
    if (Object.keys(hostPaths).length > 0) hostPathInputs.set(moduleName, hostPaths);
    if (readLibraryLifecycle(libDoc) === "shared") sharedModules.add(moduleName);
    declaredResources.set(
      moduleName,
      collectModuleManifests(mod)
        .filter((m) => !isModuleKind(m.kind))
        .map((m) => m.metadata?.name)
        .filter((name): name is string => typeof name === "string"),
    );
    if (libDoc.exports?.kinds !== undefined) {
      declaredKinds.set(moduleName, libDoc.exports.kinds.map((e) => parseExportEntry(e).name));
    }
  }
  const aliasToModule = (module: string, alias: string): string | undefined => {
    const ownerSource = ownerSourceOf.get(module);
    return ownerSource
      ? (graph.importEdges.get(ownerSource)?.get(alias)?.targetModuleName ?? undefined)
      : undefined;
  };
  forwardReExportManifests(result, specs, aliasToModule);

  // Resolve every library's re-exported kinds and stamp them onto the consumer-facing
  // Telo.Import manifests so the analyzer can register the re-export mappings.
  const exportedKinds = resolveExportedKinds(kindModules, aliasToModule);
  const imports: Array<{ manifest: ResourceManifest; targetModule: string }> = [];
  const sources: Array<{ manifest: ResourceManifest; targetSource: string }> = [];
  for (const m of result) {
    if (m.kind !== "Telo.Import") continue;
    const owner = (m.metadata as { source?: string } | undefined)?.source;
    const alias = m.metadata?.name as string | undefined;
    const edge = owner && alias ? graph.importEdges.get(owner)?.get(alias) : undefined;
    if (edge?.targetModuleName) imports.push({ manifest: m, targetModule: edge.targetModuleName });
    if (edge?.targetSource) sources.push({ manifest: m, targetSource: edge.targetSource });
  }
  for (const edges of graph.scopedImportEdges?.values() ?? []) {
    for (const edge of edges) {
      const manifest = edge.member as unknown as ResourceManifest;
      imports.push({ manifest, targetModule: edge.targetModuleName });
      sources.push({ manifest, targetSource: edge.targetSource });
    }
  }
  stampResolvedSource(sources);
  stampReExportedKinds(imports, exportedKinds);
  stampExportedKinds(imports, declaredKinds);
  stampExportedEnvironments(imports, resolveExportedEnvironments(environmentModules, aliasToModule));
  stampRequiredResources(imports, requiredResources, aliasToModule);
  stampRequiredNeeds(imports, requiredNeeds);
  stampSharedLifecycle(imports, sharedModules);
  stampDeclaredResources(imports, declaredResources);
  for (const { manifest, targetModule } of imports) {
    const inputs = hostPathInputs.get(targetModule);
    if (inputs) (manifest.metadata as Record<string, unknown>).hostPathInputs = inputs;
  }
}

/** Stamp `metadata.declaredResources` — every resource name the target library
 *  declares, exported or not — onto every `Telo.Import`. The flattened set keeps
 *  only a library's exports, so without it a consumer's CEL call to a private
 *  function reads the same as a call to nothing; the kernel tells the two apart
 *  (`ERR_FUNCTION_NOT_EXPORTED`), and so must `telo check`. On `metadata` for
 *  the reason `exportedKinds` is. */
export function stampDeclaredResources(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  declared: ReadonlyMap<string, readonly string[]>,
): void {
  for (const { manifest, targetModule } of imports) {
    const names = declared.get(targetModule);
    if (!names) continue;
    (manifest.metadata as Record<string, unknown>).declaredResources = [...names];
  }
}

/** Stamp `metadata.resolvedSource` — the canonical resolved URL of an import's
 *  target — onto every `Telo.Import`. It is the identity the kernel keys a
 *  singleton's registry on, so a check that has to decide whether two imports
 *  reach the SAME library has to key on it too: `resolvedModuleName` is the
 *  module's own name, which two versions of it share. */
export function stampResolvedSource(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetSource: string }>,
): void {
  for (const { manifest, targetSource } of imports) {
    (manifest.metadata as Record<string, unknown>).resolvedSource = targetSource;
  }
}

/** Stamp `metadata.sharedLibrary` onto every `Telo.Import` whose target declares
 *  `lifecycle: shared`, so the consumer's pass can reject the per-import
 *  overrides a singleton has no room for. Stamped on `metadata` for the same
 *  reason `exportedKinds` is — the `Telo.Import` schema forbids extra top-level
 *  fields. */
export function stampSharedLifecycle(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  shared: ReadonlySet<string>,
): void {
  for (const { manifest, targetModule } of imports) {
    if (!shared.has(targetModule)) continue;
    (manifest.metadata as Record<string, unknown>).sharedLibrary = true;
  }
}

/** Stamp `metadata.requiredResources` — the target library's declared
 *  `resources:` block, with each kind constraint CANONICALIZED in the library's
 *  own alias scope — onto every `Telo.Import` whose target declares one.
 *
 *  Canonicalized here because this is the only point where the target's own
 *  import edges are in hand: the consumer's pass sees the flattened list, from
 *  which the library doc and its alias scope are both gone, so an entry written
 *  `Acme.Connection` would otherwise be read against whatever the CONSUMER
 *  happens to alias `Sql` to. Stamped on `metadata` for the same reason
 *  `exportedKinds` is — the `Telo.Import` schema forbids extra top-level
 *  fields. An entry whose alias resolves to nothing is stamped with its kind
 *  unchanged; `validate-resource-inputs.ts` reports that against the library
 *  that wrote it. The entries declared `optional: true` are stamped beside it
 *  as `metadata.optionalResources`, by name. */
export function stampRequiredResources(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  declared: ReadonlyMap<string, readonly ResourceInput[]>,
  aliasToModule: (module: string, alias: string) => string | undefined,
): void {
  for (const { manifest, targetModule } of imports) {
    const inputs = declared.get(targetModule);
    if (!inputs?.length) continue;
    // A plain name → canonical-kind MAP, deliberately not a list of
    // `{name, kind}` objects: that shape is character-identical to a resolved
    // `!ref`, and every reference walk in the analyzer recognises a reference by
    // exactly those two keys — so the stamp would be read as a malformed
    // reference sitting in `metadata`.
    const table: Record<string, string> = {};
    for (const input of inputs) {
      table[input.name] = canonicalizeInputKind(input.kind, targetModule, aliasToModule);
    }
    (manifest.metadata as Record<string, unknown>).requiredResources = table;
    const optional = inputs.filter((input) => input.optional).map((input) => input.name);
    if (optional.length > 0) (manifest.metadata as Record<string, unknown>).optionalResources = optional;
  }
}

/** One need of an import's target, as stamped by {@link stampRequiredNeeds}:
 *  its kind as the target WROTE it — resolved by the reader in the target's own
 *  alias scope, which the analysis holds, so a kind the target reaches through a
 *  re-export resolves to its true owner. */
export interface RequiredNeed {
  kind: string;
  optional: boolean;
  parameters?: unknown;
  version?: unknown;
  features?: unknown;
}

/** Stamp `metadata.requiredNeeds` — the target library's declared `needs:` —
 *  onto every `Telo.Import` whose target declares any: the consumer's pass sees
 *  the flattened list, from which the library doc is gone. Keyed by need name;
 *  an entry carries no `name` field, so it can never read as a resolved
 *  reference. */
export function stampRequiredNeeds(
  imports: ReadonlyArray<{ manifest: ResourceManifest; targetModule: string }>,
  declared: ReadonlyMap<string, readonly NeedDeclaration[]>,
): void {
  for (const { manifest, targetModule } of imports) {
    const needs = declared.get(targetModule);
    if (!needs?.length) continue;
    const table: Record<string, RequiredNeed> = {};
    for (const need of needs) {
      table[need.name] = {
        kind: need.kind,
        optional: need.optional,
        ...(need.parameters !== undefined ? { parameters: need.parameters } : {}),
        ...(need.version !== undefined ? { version: need.version } : {}),
        ...(need.features !== undefined ? { features: need.features } : {}),
      };
    }
    (manifest.metadata as Record<string, unknown>).requiredNeeds = table;
  }
}

/** The dotted path of every `parameters:` the `metadata.requiredNeeds` stamp
 *  on an import carries — the target's own, copied, never authored here. */
export function stampedNeedParametersPaths(manifest: ResourceManifest): string[] {
  const stamp = (manifest.metadata as { requiredNeeds?: unknown } | undefined)?.requiredNeeds;
  if (!stamp || typeof stamp !== "object") return [];
  return Object.entries(stamp as Record<string, RequiredNeed>)
    .filter(([, need]) => need?.parameters !== undefined)
    .map(([name]) => `metadata.requiredNeeds.${name}.parameters`);
}

/** `Alias.Kind` → `<owning module>.Kind` in the DECLARING library's scope.
 *  `Self.` names the library itself and `Telo.` the kernel built-ins, both of
 *  which cross no import edge. An unresolvable prefix is returned unchanged. */
function canonicalizeInputKind(
  kind: string,
  ownModule: string,
  aliasToModule: (module: string, alias: string) => string | undefined,
): string {
  const dot = kind.indexOf(".");
  if (dot <= 0) return kind;
  const alias = kind.slice(0, dot);
  const suffix = kind.slice(dot + 1);
  if (alias === "Self") return `${ownModule}.${suffix}`;
  if (alias === "Telo") return kind;
  const module = aliasToModule(ownModule, alias);
  return module ? `${module}.${suffix}` : kind;
}

/** Collect every imported library's FULL document set for the zone stage's
 *  per-library export derivation (`AnalysisOptions.moduleDocuments`) — the
 *  flat list above deliberately drops library internals, and the zone
 *  projection needs the internal dispatch chain to derive an export's open
 *  requirements. EVERY imported library is included, whatever it exports: each
 *  consumer selects what it reads (the zone stage, the libraries exporting
 *  instances; the need graph, every library's declarations and imports). */
export function collectModuleDocuments(graph: LoadedGraph): ModuleDocuments[] {
  stampScopedImportIdentity(graph);
  const reached = reachedModuleSources(graph);
  const out: ModuleDocuments[] = [];
  for (const [source, mod] of graph.modules) {
    if (source === graph.rootSource) continue;
    const libDoc = mod.owner.manifests.find((m) => m && isModuleKind(m.kind)) as
      | (ResourceManifest & { exports?: { resources?: unknown[] } })
      | undefined;
    const moduleName = libDoc?.metadata?.name as string | undefined;
    if (!libDoc || !moduleName) continue;
    const exportedNames: string[] = [];
    for (const entry of libDoc.exports?.resources ?? []) {
      if (typeof entry !== "string") continue;
      exportedNames.push(parseExportEntry(entry).name);
    }
    out.push({
      module: moduleName,
      sourceId: mod.owner.source,
      manifests: collectModuleManifests(mod),
      exportedNames,
      reached: reached.has(mod.owner.source),
    });
  }
  return out;
}

/** The owner source of every module the entry reaches through import edges —
 *  edges reconciliation repointed at their winner, so a replaced version is not
 *  among them. */
function reachedModuleSources(graph: LoadedGraph): Set<string> {
  const reached = new Set<string>();
  const visit = (mod: LoadedModule): void => {
    if (reached.has(mod.owner.source)) return;
    reached.add(mod.owner.source);
    for (const file of [mod.owner, ...mod.partials]) {
      const edges = [
        ...(graph.importEdges.get(file.source)?.values() ?? []),
        ...(graph.scopedImportEdges?.get(file.source) ?? []),
      ];
      for (const edge of edges) {
        const target = graph.modules.get(edge.targetSource);
        if (target) visit(target);
      }
    }
  };
  visit(graph.entry);
  reached.delete(graph.entry.owner.source);
  return reached;
}

/** Project a LoadedModule (owner + partials) to a flat ResourceManifest[]
 *  with `metadata.module` stamped on non-module docs. The kernel's runtime
 *  entry load uses this to convert a `Loader.loadModule` result into the
 *  classic ResourceManifest[] shape it iterates over. Imports are not
 *  followed — the kernel's import-controller loads each import's module
 *  separately at runtime. */
export function flattenLoadedModule(mod: LoadedModule): ResourceManifest[] {
  return collectModuleManifests(mod);
}

function collectModuleManifests(mod: LoadedModule): ResourceManifest[] {
  const owner = stampFile(mod.owner, ownerModuleName(mod.owner));
  const partials: ResourceManifest[] = [];
  for (const p of mod.partials) {
    partials.push(...stampFile(p, ownerModuleName(mod.owner)));
  }
  const all = [...owner, ...partials];
  // A library's `resources:` block declares the instances it requires from
  // whoever imports it. Standing a kind-only declaration behind each entry is
  // what makes `!ref connection` resolve and `resources.connection.<field>` type
  // in the library's OWN pass — the only pass that sees its internals, since a
  // consumer's flattened analysis drops the library doc. `selectModuleManifests-
  // ForAnalysis` drops them again for a non-root module (they are not exported),
  // and the kernel's import controller filters them out in favour of the
  // borrowed instance itself.
  const moduleDoc = all.find((m) => isModuleKind(m.kind));
  if (moduleDoc) {
    const ownModule = moduleDoc.metadata?.name as string | undefined;
    all.push(...injectedDeclarations(moduleDoc, ownModule));
    // A `needs:` entry is the same kind of stand-in: a declaration in the
    // module's scope, bound at load to whatever fulfils it.
    all.push(...injectedNeedDeclarations(moduleDoc, ownModule));
  }
  return all;
}

function ownerModuleName(file: LoadedFile): string | undefined {
  for (const m of file.manifests) {
    if (m && isModuleKind(m.kind)) {
      const name = m.metadata?.name;
      if (typeof name === "string") return name;
    }
  }
  return undefined;
}

function stampFile(
  file: LoadedFile,
  ownerModule: string | undefined,
): ResourceManifest[] {
  const out: ResourceManifest[] = [];
  for (let i = 0; i < file.manifests.length; i++) {
    const m = file.manifests[i];
    if (m === null || m === undefined) continue;
    // Refused by the loader at its alias, kind, source or integrity.
    if (isRefusedImport(m as unknown as Record<string, unknown>)) continue;
    const { sourceLine } = file.positions[i];

    const metadata: Record<string, unknown> = {
      ...m.metadata,
      source: file.source,
      sourceLine,
    };
    if (ownerModule && !isModuleKind(m.kind) && !metadata.module) {
      metadata.module = ownerModule;
    }

    out.push({ ...m, metadata: metadata as ResourceManifest["metadata"] });
  }
  return out;
}
