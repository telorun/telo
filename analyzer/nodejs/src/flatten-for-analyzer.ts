import { isCompiledValue, parseCanonicalTypeSchemaId, parseTeloTypeRef, type ResourceManifest } from "@telorun/sdk";
import { inheritSchemaPlace, recordDocumentPlaces } from "./schema-provenance.js";
import { carryAuthoredSchemaRef } from "./authored-schema-refs.js";
import { isCelEnvironmentDoc } from "./cel-environment-document.js";
import { isKindDocument } from "./kind-declaration.js";
import type { ImportEdge, LoadedGraph, LoadedModule, ScopedImportEdge } from "./loaded-types.js";
import { isModuleKind } from "./module-kinds.js";
import { hostPathInputs as hostPathInputsOf, type HostPathInput } from "./host-path-slot.js";
import { readLibraryLifecycle, readResourceInputs, type ResourceInput } from "./resource-input.js";
import { readNeeds, type NeedDeclaration } from "./need-type.js";
import { collectModuleDocuments, collectModuleManifests } from "./module-documents.js";
import { forwardedShapeFieldsOf, refSentinelsIn } from "./contract-shapes.js";
import { templateBodyEntries } from "./template-body.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { moduleCallSites } from "./cel-access-chains.js";
import { moduleCallNamesOfFile, SELF_ALIAS } from "./module-call-names.js";
import { expansionTagOf, isExpansionSentinel, isTaggedSentinel, makeTaggedSentinel, REF_ENGINE } from "@telorun/templating";
import {
  scopedImportAnchorOf,
  scopedImportMembers,
  scopeHoldersOf,
  type ScopedImportAnchor,
  type ScopedImportMember,
} from "./scoped-import-identity.js";
import {
  parseExportEntry,
  resolveExportedEnvironments,
  resolveExportedKinds,
  resolveExportedResourceOwners,
  stampExportedEnvironments,
  stampExportedKinds,
  stampReExportedKinds,
  stampReExportedResources,
} from "./export-entries.js";
import { forwardReExportManifests, reExportSpecsFromExports, type ReExportSpec } from "./re-export-forwarding.js";
import { readModuleGlobals, type ModuleGlobals } from "./module-globals.js";
import {
  stampDeclaredResources,
  stampRequiredNeeds,
  stampRequiredResources,
  stampResolvedSource,
  stampSharedLifecycle,
} from "./import-stamps.js";
import { stampScopedImportIdentity } from "./scoped-import-stamps.js";
import { graphReexports, reexportEntryTexts } from "./reexport-selection.js";
import type { NamedInlineDocument } from "./named-inline-documents.js";
import { moduleIdentitiesOf, moduleIdentityOfDocument } from "./module-identity.js";
import { loadedWrittenModules, standaloneWrittenModule, writtenModuleIdentity, writtenModuleOf } from "./written-schema-id.js";

// Re-exported so importers keep this path.
export { parseExportEntry, resolveExportedEnvironments, resolveExportedKinds, resolveExportedResourceOwners, stampExportedEnvironments, stampExportedKinds, stampReExportedKinds, stampReExportedResources };
export type { ParsedExportEntry } from "./export-entries.js";
export { forwardReExportManifests, reExportSpecsFromExports };
export type { ReExportSpec };
export { readModuleGlobals };
export type { ModuleGlobals };
export {
  stampDeclaredResources,
  stampRequiredNeeds,
  stampRequiredResources,
  stampResolvedSource,
  stampSharedLifecycle,
  stampedNeedParametersPaths,
  type RequiredNeed,
} from "./import-stamps.js";
export { stampScopedImportIdentity, stampScopedImportsIn } from "./scoped-import-stamps.js";
export { collectModuleDocuments };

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
  out.push(...forwardedBodyReferents(moduleManifests, out, libDoc, moduleGlobals));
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

/** Whether a written canonical id's module name `name` names the library
 *  `libDoc` declares itself, by the written-id rule. */
function namesOwnModule(name: string, libDoc: ResourceManifest | undefined): boolean {
  const own = libDoc?.metadata?.name;
  const identity = libDoc ? moduleIdentityOfDocument(libDoc) : undefined;
  if (typeof own !== "string" || identity === undefined) return false;
  return writtenModuleIdentity(writtenModuleOf(name, identity, standaloneWrittenModule(identity, own))) === identity;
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

/** A kind document's own schemas, whose `$ref`s name the library's shapes the
 *  kind's configuration and observed state are read through. */
const KIND_SCHEMA_FIELDS = ["schema", "status"] as const;

const isKindSchemaDocument = (m: ResourceManifest): boolean => m.kind === "Telo.Definition" || m.kind === "Telo.Abstract";

/**
 * The library's own declarations a forwarded kind's template body references
 * outside its entries, closed over the references those make in turn. A view
 * of the body in a consumer holds such a reference bound to the library, so
 * what is checked through it (a slot's kind, an `outputTo` contract) needs the
 * declaration in the consumer's set. Stamped `forwardedInternal`.
 */
function forwardedBodyReferents(
  moduleManifests: readonly ResourceManifest[],
  forwarded: readonly ResourceManifest[],
  libDoc: ResourceManifest | undefined,
  moduleGlobals: ModuleGlobals | undefined,
): ResourceManifest[] {
  const ownNames = ownModuleNames(libDoc);
  const byName = new Map<string, ResourceManifest>();
  for (const m of moduleManifests) {
    const name = m.metadata?.name;
    if (typeof name !== "string" || isModuleKind(m.kind) || declaresKindOrImport(m)) continue;
    byName.set(name, m);
  }
  const present = new Set(
    forwarded.filter((m) => !isModuleKind(m.kind) && !isKindDocument(m)).map((m) => m.metadata?.name as string),
  );
  const out: ResourceManifest[] = [];
  const queue: ResourceManifest[] = [];
  const follow = (value: unknown, siblings: ReadonlySet<string>): void => {
    for (const { sentinel } of refSentinelsIn(value, "")) {
      const target = refSentinelTarget(sentinel);
      if (!target || (target.alias !== undefined && !ownNames.has(target.alias))) continue;
      if (siblings.has(target.name) || present.has(target.name)) continue;
      const declaration = byName.get(target.name);
      if (!declaration) continue;
      present.add(target.name);
      const internal = {
        ...declaration,
        metadata: {
          ...declaration.metadata,
          forwardedInternal: true,
          ...(moduleGlobals ? { moduleGlobals } : {}),
        } as ResourceManifest["metadata"],
      };
      out.push(internal);
      queue.push(internal);
    }
  };
  for (const m of forwarded) {
    const entries = templateBodyEntries(m);
    if (entries.length === 0) continue;
    const siblings = new Set(entries.map((e) => e.manifest.metadata?.name).filter((n): n is string => typeof n === "string"));
    const definition = m as Record<string, unknown>;
    for (const value of [definition.resources, definition.targets, definition.inputs]) follow(value, siblings);
  }
  while (queue.length > 0) {
    const internal = queue.shift()!;
    follow(Object.entries(internal).filter(([key]) => key !== "metadata"), new Set());
  }
  return out;
}

/**
 * The library's own named shapes that a forwarded declaration's contract or
 * signature names — or a kind document's `schema:` / `status:` — closed over
 * the shapes those name in turn.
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
  const present = new Set(
    forwarded.filter((m) => !isModuleKind(m.kind)).map((m) => m.metadata?.name as string),
  );
  const queue: ShapeWalk[] = forwarded.map(
    // `schema` is followed only on a named shape: another kind's `schema:` field
    // may name a resource that is no shape at all.
    (manifest) => ({
      manifest,
      fields: isKindSchemaDocument(manifest)
        ? [...forwardedShapeFieldsOf(manifest), ...KIND_SCHEMA_FIELDS]
        : forwardedShapeFieldsOf(manifest).filter((field) => field !== "schema" || isShapeDocument(manifest)),
    }),
  );
  if (carriesGlobals && libDoc) queue.push({ manifest: libDoc, fields: ["variables", "secrets"] });
  return closeOverOwnShapes(moduleManifests, libDoc, present, queue, [], carriesGlobals ? readModuleGlobals(libDoc) : undefined);
}

/** A document whose `fields` name shapes of its module. */
interface ShapeWalk {
  readonly manifest: ResourceManifest;
  readonly fields: readonly string[];
}

/**
 * The module's own named shapes `queue` names — and `seedIds`, named by id from
 * outside the module — absent from `present`, closed over the shapes those name
 * in turn, each stamped `forwardedShape`.
 */
function closeOverOwnShapes(
  moduleManifests: readonly ResourceManifest[],
  libDoc: ResourceManifest | undefined,
  present: Set<string>,
  queue: ShapeWalk[],
  seedIds: readonly string[],
  moduleGlobals: ModuleGlobals | undefined,
): ResourceManifest[] {
  const ownNames = ownModuleNames(libDoc);
  const byName = new Map<string, ResourceManifest>();
  const kinds = new Map<string, ResourceManifest>();
  for (const m of moduleManifests) {
    const name = m.metadata?.name;
    if (typeof name !== "string" || isModuleKind(m.kind)) continue;
    if (isKindDocument(m)) kinds.set(name, m);
    if (declaresKindOrImport(m)) continue;
    byName.set(name, m);
  }
  const out: ResourceManifest[] = [];
  const forward = (names: readonly string[], byId: readonly string[]): void => {
    for (const name of [...names, ...byId]) {
      if (present.has(name)) continue;
      const shape = byName.get(name);
      if (!shape) continue;
      // A schema id names a shape only: a resource of that name declaring no
      // schema of its own, nor one its kind's root may derive, is not one.
      if (!names.includes(name) && !isShapeDocument(shape) && !mayDeriveShape(shape, kinds, ownNames)) continue;
      present.add(name);
      out.push({
        ...shape,
        // Its expressions read the declaring library's own `variables` / `secrets`.
        metadata: {
          ...shape.metadata,
          forwardedShape: true,
          ...(moduleGlobals ? { moduleGlobals } : {}),
        } as ResourceManifest["metadata"],
      });
      queue.push({ manifest: shape, fields: ["schema"] });
    }
  };
  forward([], seedIds);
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
      for (const name of ownShapeIdsIn(record[field], ownNames, libDoc)) byId.add(name);
    }
    forward(names, [...byId]);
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

/** Whether `manifest` writes no `schema` and its kind may be a `Telo.Type` — a
 *  derived shape, whose kind's schema root synthesizes the shape: a kind the
 *  module declares whose `extends` chain there reaches `Telo.Type`, or one it
 *  spells through an import, whose role the analysis reads. */
function mayDeriveShape(
  manifest: ResourceManifest,
  kinds: ReadonlyMap<string, ResourceManifest>,
  ownNames: ReadonlySet<string>,
): boolean {
  if (manifest.schema !== undefined) return false;
  const seen = new Set<string>();
  let kind: unknown = manifest.kind;
  while (typeof kind === "string") {
    const dot = kind.indexOf(".");
    if (dot < 0) return false;
    const prefix = kind.slice(0, dot);
    const name = kind.slice(dot + 1);
    if (prefix === "Telo") return name === "Type";
    if (!ownNames.has(prefix)) return true;
    if (seen.has(name)) return false;
    seen.add(name);
    kind = (kinds.get(name) as { extends?: unknown } | undefined)?.extends;
  }
  return false;
}

/** The names of the library's own shapes a `$ref` under `value` names by id —
 *  canonical (`telo:<Library>/<Type>`, read by the written-id rule) or authored
 *  (`telo://Self/<Type>`) — the spellings a shape names a sibling shape by,
 *  besides `!ref`. */
function ownShapeIdsIn(value: unknown, ownNames: ReadonlySet<string>, libDoc: ResourceManifest | undefined): string[] {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const ref = (node as Record<string, unknown>).$ref;
    const canonical = parseCanonicalTypeSchemaId(ref);
    if (canonical && namesOwnModule(canonical.moduleName, libDoc)) out.push(canonical.typeName);
    const authored = parseTeloTypeRef(ref);
    if (authored && ownNames.has(authored.authority)) out.push(authored.typeName);
    Object.values(node as Record<string, unknown>).forEach(walk);
  };
  walk(value);
  return out;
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

/** The named inline declarations of a library's documents. */
export type NamedInlinesOf = (manifests: readonly ResourceManifest[]) => readonly NamedInlineDocument[];

/** Produce the flat manifest list `analyze()` consumes today.
 *
 *  Combines the entry module's manifests with `Telo.Definition`,
 *  `Telo.Abstract`, and `Telo.Import` docs forwarded from imported libraries
 *  (plus their `exports.resources` instances) via `selectModuleManifestsForAnalysis`.
 *  Stamps three flavours of metadata along the way:
 *
 *  - `metadata.source` and `metadata.sourceLine` — already on each manifest
 *    from `parseLoadedFile`, copied here unchanged.
 *  - `metadata.module` — the owning module's identity (`module-identity.ts`):
 *    its `Telo.Application` / `Telo.Library` `metadata.name` unless another
 *    module of the graph holds that name, applied to non-module manifests that
 *    don't already carry one.
 *  - `metadata.resolvedModule` / `metadata.resolvedNamespace` — for every
 *    `Telo.Import` manifest, looked up via `graph.importEdges` to find the
 *    target module's own `Telo.Library` identity. Without this, the
 *    analyzer's alias resolver and `validate-extends` fall back to
 *    path-derived identity and produce spurious diagnostics.
 *
 *  With `named`, a library's named inline declarations cross as its documents do.
 *
 *  Position metadata (`positionIndex`) is NOT stamped on manifests —
 *  callers look it up via `findPositions(graph, ...)` on the LoadedGraph. */
export function flattenForAnalyzer(graph: LoadedGraph, plane?: DeclarationPlane, named?: NamedInlinesOf): ResourceManifest[] {
  const result = flattenGraph(graph, named);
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

function flattenGraph(graph: LoadedGraph, named?: NamedInlinesOf): ResourceManifest[] {
  const result: ResourceManifest[] = [];

  const identities = moduleIdentitiesOf(graph);
  const rootManifests = collectModuleManifests(graph.entry, identities.identityOf(graph.rootSource));
  result.push(...selectModuleManifestsForAnalysis(rootManifests, true));

  const paths = importPathsOf(graph);
  const selections = new Map<string, LibrarySelection>();
  const selectionOf = (source: string): LibrarySelection | undefined => {
    if (selections.has(source)) return selections.get(source);
    const mod = graph.modules.get(source);
    const selection = mod ? librarySelection(collectModuleManifests(mod, identities.identityOf(source)), named) : undefined;
    if (selection) selections.set(source, selection);
    return selection;
  };
  const imported = importedShapes(graph, paths, rootManifests, selectionOf);
  const seen = new Set<string>([graph.rootSource]);
  const queue: string[] = [graph.rootSource];

  while (queue.length > 0) {
    const fromSource = queue.shift()!;
    for (const edge of edgesFrom(graph, fromSource)) {
      if (seen.has(edge.targetSource)) continue;
      seen.add(edge.targetSource);
      queue.push(edge.targetSource);

      const selection = selectionOf(edge.targetSource);
      if (!selection) continue;

      const selected = selection.selected;
      const reached = paths.get(edge.targetSource) ?? [];
      const importedAt = (importPath: readonly string[]) =>
        imported.get(instanceKey(edge.targetSource, importPath)) ?? [];
      const instances = (source: string) => paths.get(source)?.length ?? 0;
      // A library imported more than once is one module instance per import,
      // and a library importing one says which instance its references reach
      // by its own path: each instance document is forwarded once per import
      // path, stamped `metadata.importPath`, as that instance's.
      const stamped =
        instances(edge.targetSource) > 1 ||
        edgesFrom(graph, edge.targetSource).some((e) => instances(e.targetSource) > 1);
      if (!stamped) {
        result.push(...selected, ...reached.flatMap(importedAt));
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
      for (const importPath of reached) {
        for (const m of importedAt(importPath)) {
          result.push({ ...withOwnChoices(m), metadata: { ...m.metadata, importPath } as ResourceManifest["metadata"] });
        }
      }
    }
  }

  stampScopedImportIdentity(graph);
  forwardReExports(graph, result, named);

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
      resolvedModule: edge.targetModule,
      resolvedNamespace: edge.targetNamespace,
    };
    result[i] = { ...m, metadata: newMetadata as ResourceManifest["metadata"] };
  }

  return result;
}

/** A library's documents and what of them crosses into a consumer's analysis. */
interface LibrarySelection {
  readonly manifests: readonly ResourceManifest[];
  readonly selected: readonly ResourceManifest[];
}

function librarySelection(written: ResourceManifest[], named: NamedInlinesOf | undefined): LibrarySelection {
  const inlines = named?.(written) ?? [];
  if (inlines.length === 0) return { manifests: written, selected: selectModuleManifestsForAnalysis(written, false) };
  const manifests = [...written, ...inlines.map((inline) => inline.document)];
  const selected = selectModuleManifestsForAnalysis(manifests, false);
  // One selected with the declaration it is written in is one declaration: its
  // holder refers to it.
  const crossing = new Set(selected.filter(isForwardedInstance).map((m) => m.metadata?.name));
  const drawn = new Map(inlines.flatMap((inline) => (crossing.has(inline.name) ? [[inline.inline, inline.name] as const] : [])));
  return { manifests, selected: selected.map((m) => (isForwardedInstance(m) ? withReferencesTo(m, drawn) : m)) };
}

/** A module instance's key: its module's source and its import path. */
const instanceKey = (source: string, importPath: readonly string[]): string => `${source}\0${importPath.join("/")}`;

/**
 * Per library instance, the named shapes beyond its own selection that the
 * module importing it names through that import — a kind document's `schema:` /
 * `status:`, or a shape it forwards, writing `telo://<Alias>/<Type>` or the
 * imported module's canonical id — closed over what those name, in the
 * library's own names and through its own imports in turn. Each is forwarded as
 * that instance's, so its choices read the binding of the import reaching it.
 */
function importedShapes(
  graph: LoadedGraph,
  paths: ReadonlyMap<string, string[][]>,
  rootManifests: readonly ResourceManifest[],
  selectionOf: (source: string) => LibrarySelection | undefined,
): Map<string, ResourceManifest[]> {
  const demanded = new Map<string, Set<string>>();
  const out = new Map<string, ResourceManifest[]>();
  const queue: Array<{ source: string; importPath: readonly string[] }> = [{ source: graph.rootSource, importPath: [] }];
  for (const [source, reached] of paths) for (const importPath of reached) queue.push({ source, importPath });
  while (queue.length > 0) {
    const { source, importPath } = queue.shift()!;
    const key = instanceKey(source, importPath);
    let read: readonly ResourceManifest[];
    if (source === graph.rootSource && importPath.length === 0) {
      const libDoc = rootManifests.find((m) => isModuleKind(m.kind));
      const kinds = rootManifests.filter(isKindSchemaDocument);
      read = [...kinds, ...forwardedContractShapes(rootManifests, kinds, libDoc, false)];
    } else {
      const selection = selectionOf(source);
      if (!selection) continue;
      const names = demanded.get(key);
      if (names) {
        const libDoc = selection.manifests.find((m) => isModuleKind(m.kind));
        const present = new Set(
          selection.selected.filter((m) => !isModuleKind(m.kind)).map((m) => m.metadata?.name as string),
        );
        out.set(key, closeOverOwnShapes(selection.manifests, libDoc, present, [], [...names], readModuleGlobals(libDoc)));
      }
      read = [...selection.selected, ...(out.get(key) ?? [])];
    }
    const refs = foreignShapeRefs(read);
    if (refs.length === 0) continue;
    // A written canonical id names the module the written-id rule answers from `source`.
    const written = loadedWrittenModules(graph);
    const writer = written.keyOf(source);
    const writtenTargets = refs.map((ref) =>
      ref.moduleName === undefined ? undefined : writtenModuleIdentity(writtenModuleOf(ref.moduleName, writer, written.graph)),
    );
    for (const [alias, edge] of graph.importEdges.get(source) ?? []) {
      const named = refs
        .filter((ref, index) => ref.alias === alias || (writtenTargets[index] !== undefined && writtenTargets[index] === edge.targetModule))
        .map((ref) => ref.typeName);
      if (named.length === 0) continue;
      const childPath = isSharedLibrary(graph, edge.targetSource)
        ? [moduleIdentitiesOf(graph).nameOf(edge.targetModule)]
        : [...importPath, alias];
      const childKey = instanceKey(edge.targetSource, childPath);
      if (!paths.get(edge.targetSource)?.some((p) => instanceKey(edge.targetSource, p) === childKey)) continue;
      const set = demanded.get(childKey) ?? new Set<string>();
      demanded.set(childKey, set);
      const size = set.size;
      for (const name of named) set.add(name);
      if (set.size > size) queue.push({ source: edge.targetSource, importPath: childPath });
    }
  }
  return out;
}

/** The `$ref`s naming a shape of another module that the kind documents'
 *  `schema:` / `status:` and the forwarded shapes' `schema:` of `read` write. */
function foreignShapeRefs(
  read: readonly ResourceManifest[],
): Array<{ alias?: string; moduleName?: string; typeName: string }> {
  const out: Array<{ alias?: string; moduleName?: string; typeName: string }> = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const ref = (node as Record<string, unknown>).$ref;
    const authored = parseTeloTypeRef(ref);
    if (authored) out.push({ alias: authored.authority, typeName: authored.typeName });
    const canonical = parseCanonicalTypeSchemaId(ref);
    if (canonical) out.push({ moduleName: canonical.moduleName, typeName: canonical.typeName });
    Object.values(node as Record<string, unknown>).forEach(walk);
  };
  for (const m of read) {
    const record = m as unknown as Record<string, unknown>;
    if (isKindSchemaDocument(m)) for (const field of KIND_SCHEMA_FIELDS) walk(record[field]);
    else if ((m.metadata as { forwardedShape?: unknown } | undefined)?.forwardedShape === true) walk(record.schema);
  }
  return out;
}

function isSharedLibrary(graph: LoadedGraph, source: string): boolean {
  const libDoc = graph.modules.get(source)?.owner.manifests.find((m) => m && isModuleKind(m.kind));
  return readLibraryLifecycle(libDoc) === "shared";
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

/** `manifest` with a reference in place of each declaration `drawn` maps to its name. */
function withReferencesTo(manifest: ResourceManifest, drawn: ReadonlyMap<object, string>): ResourceManifest {
  const visit = (node: unknown): unknown => {
    if (!node || typeof node !== "object" || isTaggedSentinel(node) || isCompiledValue(node)) return node;
    const name = drawn.get(node);
    if (name !== undefined) return makeTaggedSentinel(REF_ENGINE, name);
    let changed = false;
    const read = (child: unknown): unknown => {
      const next = visit(child);
      if (next !== child) changed = true;
      return next;
    };
    const copy = Array.isArray(node) ? node.map(read) : Object.fromEntries(Object.entries(node).map(([key, child]) => [key, read(child)]));
    if (!changed) return node;
    carryAuthoredSchemaRef(node, copy);
    return inheritSchemaPlace(copy, node);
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
 * `lifecycle: shared` library is one instance, named by the library's name
 * whatever reaches it, and the libraries beneath it are reached under its name.
 */
function importPathsOf(graph: LoadedGraph): Map<string, string[][]> {
  const out = new Map<string, string[][]>();
  const identities = moduleIdentitiesOf(graph);
  const walk = (source: string, path: readonly string[], stack: ReadonlySet<string>) => {
    for (const edge of edgesFrom(graph, source)) {
      const alias = edge.alias;
      if (stack.has(edge.targetSource)) continue;
      const target = graph.modules.get(edge.targetSource);
      const libDoc = target?.owner.manifests.find((m) => m && isModuleKind(m.kind));
      if (readLibraryLifecycle(libDoc) === "shared") {
        // One instance, walked once.
        if (out.has(edge.targetSource)) continue;
        const reached = [identities.nameOf(edge.targetModule)];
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

/** CLI/kernel adapter: collect re-export specs + alias map from a LoadedGraph. */
function forwardReExports(graph: LoadedGraph, result: ResourceManifest[], named?: NamedInlinesOf): void {
  const ownerSourceOf = new Map<string, string>();
  const specs: ReExportSpec[] = [];
  const kindModules: Array<{ module: string; exportsKinds: string[] | undefined; reexportedKinds: string[] }> = [];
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
  // What each library's `reexport: true` imports bring, joined to its written entries.
  const reexports = graphReexports(graph);
  const identities = moduleIdentitiesOf(graph);
  for (const [source, mod] of graph.modules) {
    if (source === graph.rootSource) continue; // root is an Application — no exports
    const libDoc = mod.owner.manifests.find((m) => m && isModuleKind(m.kind)) as
      | (ResourceManifest & { exports?: { resources?: unknown[]; kinds?: string[] } })
      | undefined;
    const moduleName = identities.identityOf(source);
    if (!libDoc || !moduleName) continue;
    const computed = reexports.get(mod);
    const computedKinds = computed ? reexportEntryTexts(computed, "kinds") : [];
    const exportedResources = [
      ...(libDoc.exports?.resources ?? []),
      ...(computed ? reexportEntryTexts(computed, "resources") : []),
    ];
    ownerSourceOf.set(moduleName, mod.owner.source);
    specs.push(...reExportSpecsFromExports(moduleName, exportedResources));
    kindModules.push({ module: moduleName, exportsKinds: libDoc.exports?.kinds, reexportedKinds: computedKinds });
    environmentModules.push({
      module: moduleName,
      exported: exportedResources,
      declared: new Set(
        collectModuleManifests(mod, moduleName)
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
    const documents = collectModuleManifests(mod, moduleName);
    declaredResources.set(
      moduleName,
      [...documents, ...(named?.(documents) ?? []).map((inline) => inline.document)]
        .filter((m) => !isModuleKind(m.kind))
        .map((m) => m.metadata?.name)
        .filter((name): name is string => typeof name === "string"),
    );
    if (libDoc.exports?.kinds !== undefined) {
      declaredKinds.set(moduleName, [...libDoc.exports.kinds, ...computedKinds].map((e) => parseExportEntry(e).name));
    }
  }
  // A module's own written name names the module itself, as an import alias
  // names its target.
  const aliasToModule = (module: string, alias: string): string | undefined => {
    if (ownerSourceOf.has(module) && alias === identities.nameOf(module)) return module;
    const ownerSource = ownerSourceOf.get(module);
    return ownerSource
      ? (graph.importEdges.get(ownerSource)?.get(alias)?.targetModule ?? undefined)
      : undefined;
  };
  const pathsBySource = importPathsOf(graph);
  forwardReExportManifests(result, specs, aliasToModule, (module) => {
    const source = ownerSourceOf.get(module);
    return source ? pathsBySource.get(source) : undefined;
  }, (module) => sharedModules.has(module));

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
    if (edge?.targetModule) imports.push({ manifest: m, targetModule: edge.targetModule });
    if (edge?.targetSource) sources.push({ manifest: m, targetSource: edge.targetSource });
  }
  for (const edges of graph.scopedImportEdges?.values() ?? []) {
    for (const edge of edges) {
      const manifest = edge.member as unknown as ResourceManifest;
      imports.push({ manifest, targetModule: edge.targetModule });
      sources.push({ manifest, targetSource: edge.targetSource });
    }
  }
  stampResolvedSource(sources);
  stampReExportedKinds(imports, exportedKinds);
  stampExportedKinds(imports, declaredKinds);
  stampExportedEnvironments(imports, resolveExportedEnvironments(environmentModules, aliasToModule));
  stampReExportedResources(imports, resolveExportedResourceOwners(environmentModules, aliasToModule));
  stampRequiredResources(imports, requiredResources, aliasToModule);
  stampRequiredNeeds(imports, requiredNeeds);
  stampSharedLifecycle(imports, sharedModules);
  stampDeclaredResources(imports, declaredResources);
  for (const { manifest, targetModule } of imports) {
    const inputs = hostPathInputs.get(targetModule);
    if (inputs) (manifest.metadata as Record<string, unknown>).hostPathInputs = inputs;
  }
}

/** Project a LoadedModule (owner + partials) to a flat ResourceManifest[]
 *  with `metadata.module` stamped on non-module docs — `identity`, the
 *  module's identity in the graph that holds it, else its name. The kernel's
 *  runtime entry load uses this to convert a `Loader.loadModule` result into
 *  the classic ResourceManifest[] shape it iterates over. Imports are not
 *  followed — the kernel's import-controller loads each import's module
 *  separately at runtime. */
export function flattenLoadedModule(mod: LoadedModule, identity?: string): ResourceManifest[] {
  return collectModuleManifests(mod, identity);
}

