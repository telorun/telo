/**
 * Judging one declaration a host hands in after load, inside the analysis of
 * that load: the judged copy, the part of the load's set it is judged among,
 * and its findings as the host reads them.
 *
 * A judgement reads the set the load's analysis read and the registration it
 * consumed. It is judged among only what it can reach — every module, import
 * and kind document, the named shapes, the stand-ins, and of the declarations
 * those it names, reads or calls, transitively, the others referencing what it
 * references (a co-referrer group it joins) and, where its kind's rules bind
 * them, the others of its module — so its cost is bounded by the declaration
 * and what it reaches, never by the size of the module it joins.
 *
 * Browser-safe.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { expansionTagOf, extractAccessChains, isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import { isCompiledValue } from "@telorun/sdk";
import { moduleCallsInSource, readSourcesOf } from "./cel-access-chains.js";
import { parseCelSource } from "./cel-environment.js";
import type { ApplicationSourceRecords } from "./child-application.js";
import { isStandInDeclaration } from "./choice-expansion.js";
import { isModuleInstanceDeclaration } from "./declaration-requests.js";
import type { DefinitionRegistration } from "./definition-registration.js";
import { kindRole, resolveParent } from "./extends-resolution.js";
import { JUDGED_DECLARATION_SOURCE, JUDGED_DECLARATION_STAMP, JUDGED_RELATION } from "./judged-declaration.js";
import { isKindDocument } from "./kind-declaration.js";
import { isKindExample } from "./kind-example.js";
import { definitionInScope } from "./module-alias-scope.js";
import type { ModuleDocuments } from "./module-documents.js";
import { readModuleGlobals } from "./flatten-for-analyzer.js";
import { isModuleKind } from "./module-kinds.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { refSentinelsIn } from "./contract-shapes.js";
import type { PreparedStandIn } from "./prepared-document.js";
import { isResolvedReference, referenceBindingOf, resolvedReference } from "./resolved-reference.js";
import { moduleCallNamesByModule, moduleCallNamesOf, SELF_ALIAS } from "./module-call-names.js";
import { isInjectedDeclaration } from "./resource-input.js";
import { declaredResourceRules } from "./resource-rule.js";
import { targetStandInDeclaration } from "./target-stand-in.js";
import { parseKeys } from "./template-expansion.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";

/** What a load's analysis judged and read beside it: the set, its
 *  registration, every library's full documents and the child applications. */
export interface JudgedLoad {
  readonly manifests: ResourceManifest[];
  readonly registration: DefinitionRegistration;
  readonly moduleDocuments: ModuleDocuments[];
  readonly applicationSources?: ApplicationSourceRecords;
}

/** The module instance a judged declaration is a declaration of. */
export interface DeclarationPlacement {
  /** The declaring module's name (`metadata.module`). */
  readonly module: string;
  /** The imports the module instance is reached through, for a library. */
  readonly importPath?: readonly string[];
}

/** One finding of a judgement. */
export interface DeclarationFinding {
  /** Where in the judged document it is (a JSON Pointer, `""` for the whole
   *  document); absent for a finding at another declaration the judged one
   *  took part in a relation with. */
  readonly pointer?: string;
  readonly code: string;
  readonly message: string;
  readonly severity: "error" | "warning" | "information" | "hint";
  /** The finding as the analysis reports it, at the place it reports it. */
  readonly diagnostic: AnalysisDiagnostic;
}

const SEVERITIES: Record<number, DeclarationFinding["severity"]> = {
  [DiagnosticSeverity.Error]: "error",
  [DiagnosticSeverity.Warning]: "warning",
  [DiagnosticSeverity.Information]: "information",
  [DiagnosticSeverity.Hint]: "hint",
};

/** What one declaration reads of the others: the names it references, reads
 *  under `resources` or calls, and whether it reads `resources` whole. */
interface Reads {
  readonly names: Set<string>;
  open: boolean;
}

/** The load's set, indexed for the reach of a judged declaration. */
interface Population {
  /** Never left out: everything that is no module instance declaration, the
   *  stand-ins, and the instances whose kind is a type or an environment. */
  readonly kept: Set<ResourceManifest>;
  readonly byName: Map<string, ResourceManifest[]>;
  /** Each instance declaration by its module instance. */
  readonly byInstance: Map<string, ResourceManifest[]>;
  /** The declarations naming each name — the candidates of a co-referrer group. */
  readonly referrers: Map<string, ResourceManifest[]>;
  /** Each kind document by its canonical kind. */
  readonly kindDocuments: Map<string, ResourceManifest>;
  readonly readsOf: (m: ResourceManifest) => Reads;
  /** The call names of each declaring module of the set. */
  readonly callNames: ReadonlyMap<string, ReadonlySet<string>>;
  /** Every instance declaration the set holds, by module instance and name. */
  readonly held: Set<string>;
  /** A library's own declarations forwarded for a bound reference, by module
   *  instance and name; null where the library declares none. */
  readonly internals: Map<string, ResourceManifest | null>;
}

const populations = new WeakMap<ResourceManifest[], Population>();

/** The names `declaration` references, reads under `resources` or calls, at any
 *  depth, read off each expression's parsed tree: a compiled value's own
 *  `refs` and `calls`, a tag no loader compiled parsed against `moduleNames`,
 *  the declaring module's call names. */
function readsOfDeclaration(declaration: ResourceManifest, moduleNames: ReadonlySet<string>): Reads {
  const reads: Reads = { names: new Set(), open: false };
  const call = (qualified: string) => reads.names.add(qualified.slice(qualified.lastIndexOf(".") + 1));
  /** Reads what `expression` reads under `resources`; false when it does not parse. */
  const chains = (expression: string): boolean => {
    const parsed = parseCelSource(expression, moduleNames);
    if (!parsed) return false;
    for (const chain of extractAccessChains(parsed.root)) {
      if (chain[0] !== "resources") continue;
      if (chain.length < 2) reads.open = true;
      else for (const name of chain.slice(1, 3)) reads.names.add(name);
    }
    return true;
  };
  const walk = (node: unknown, keys: readonly (string | number)[]): void => {
    if (node === null || typeof node !== "object") return;
    if (isRefSentinel(node)) {
      const target = refSentinelTarget(node);
      if (target) reads.names.add(target.name);
      return;
    }
    if (isTaggedSentinel(node)) {
      if (typeof node.source !== "string" || isKindExample(declaration, keys)) return;
      for (const expression of readSourcesOf(node.engine, node.source)) {
        // One that does not parse is refused by the analysis; read whole until then.
        if (!chains(expression)) reads.open = true;
        for (const qualified of moduleCallsInSource(expression, moduleNames)) call(qualified);
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, [...keys, index]));
      return;
    }
    const record = node as Record<string, unknown>;
    if (isCompiledValue(record)) {
      for (const qualified of record.calls ?? []) call(qualified);
      // A compiled value names its roots but not which engine wrote its text: a
      // `resources` read in text that is no one expression is read whole, which
      // keeps every declaration it could name.
      if (record.refs?.includes("resources") && !(typeof record.source === "string" && chains(record.source))) {
        reads.open = true;
      }
      return;
    }
    // A resolved reference, or the `{ kind, name }` form a dependency may hold.
    if (typeof record.kind === "string" && typeof record.name === "string") reads.names.add(record.name);
    for (const [key, field] of Object.entries(record)) if (key !== "metadata") walk(field, [...keys, key]);
  };
  walk(declaration, []);
  return reads;
}

const instanceKey = (m: { metadata?: unknown }): string => {
  const metadata = (m.metadata ?? {}) as { module?: unknown; importPath?: unknown };
  return JSON.stringify([metadata.module ?? null, metadata.importPath ?? null]);
};

const heldKey = (m: { metadata?: unknown }): string => {
  const metadata = (m.metadata ?? {}) as { module?: unknown; importPath?: unknown; name?: unknown };
  return JSON.stringify([metadata.module ?? null, metadata.importPath ?? null, metadata.name ?? null]);
};

const push = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

/** The definition `m`'s kind names, read in its module's scope. */
function definitionOf(m: ResourceManifest, registration: DefinitionRegistration): ResourceDefinition | undefined {
  if (typeof m.kind !== "string") return undefined;
  const ctx = registration.registry._context();
  return definitionInScope(ctx.definitions!, m.kind, m.metadata, ctx.aliases, ctx.aliasesByModule) as ResourceDefinition | undefined;
}

const canonicalOf = (definition: ResourceDefinition): string => {
  const module = (definition.metadata as { module?: string } | undefined)?.module;
  return module ? `${module}.${definition.metadata?.name as string}` : String(definition.metadata?.name);
};

function populationOf(load: JudgedLoad): Population {
  const known = populations.get(load.manifests);
  if (known) return known;
  const { registration } = load;
  const defs = registration.registry._context().definitions!;
  const kept = new Set<ResourceManifest>();
  const byName = new Map<string, ResourceManifest[]>();
  const byInstance = new Map<string, ResourceManifest[]>();
  const referrers = new Map<string, ResourceManifest[]>();
  const kindDocuments = new Map<string, ResourceManifest>();
  const reads = new WeakMap<ResourceManifest, Reads>();
  const held = new Set<string>();
  const callNames = moduleCallNamesByModule(load.manifests);
  const readsOf = (m: ResourceManifest): Reads => {
    let found = reads.get(m);
    if (!found) reads.set(m, (found = readsOfDeclaration(m, moduleCallNamesOf(callNames, m))));
    return found;
  };
  for (const m of load.manifests) {
    if (isKindDocument(m)) {
      const module = (m.metadata as { module?: string } | undefined)?.module;
      if (module) kindDocuments.set(`${module}.${m.metadata?.name as string}`, m);
    }
    if (!isModuleInstanceDeclaration(m) || isInjectedDeclaration(m) || isStandInDeclaration(m)) {
      kept.add(m);
      continue;
    }
    const definition = definitionOf(m, registration);
    const role = definition ? kindRole(definition, (kind) => defs.resolve(kind)) : undefined;
    if (role === "Telo.Type" || role === "Telo.Template") {
      kept.add(m);
      continue;
    }
    push(byName, m.metadata!.name as string, m);
    push(byInstance, instanceKey(m), m);
    held.add(heldKey(m));
    for (const name of readsOf(m).names) push(referrers, name, m);
  }
  const population: Population = { kept, byName, byInstance, referrers, kindDocuments, readsOf, callNames, held, internals: new Map() };
  populations.set(load.manifests, population);
  return population;
}

/** Whether `definition` (or a kind it extends) declares a rule binding every
 *  other declaration of its module. */
function bindsCoDeclared(definition: ResourceDefinition, registration: DefinitionRegistration): boolean {
  const defs = registration.registry._context().definitions!;
  return declaredResourceRules(definition, (kind) => defs.resolve(kind)).some((group) =>
    group.rules.some((rule) => rule.coDeclared === true),
  );
}

/** What a judgement of one declaration reads of the load. */
export interface JudgementPopulation {
  /** The load's set it is judged among, in the set's order, then each
   *  declaration of a library's instance a reference it holds is bound to that
   *  the set does not hold. */
  readonly manifests: ResourceManifest[];
  /** Whether `m` is one of the declarations whose rules' sets it may join —
   *  read by module instance and name, as the analysis judges a copy. */
  readonly peer: (m: { readonly metadata?: unknown }) => boolean;
}

/** The load's set a judgement of `judged` reads. */
export function judgementPopulation(load: JudgedLoad, judged: ResourceManifest): JudgementPopulation {
  const population = populationOf(load);
  const { registration } = load;
  const defs = registration.registry._context().definitions!;
  const reached = new Set<ResourceManifest>();
  const peers = new Set<string>();
  const internals: ResourceManifest[] = [];
  const queue: ResourceManifest[] = [];
  const reach = (m: ResourceManifest) => {
    if (population.kept.has(m) || reached.has(m)) return;
    reached.add(m);
    queue.push(m);
  };
  const readsFrom = (m: ResourceManifest, reads: Reads) => {
    for (const name of reads.names) for (const named of population.byName.get(name) ?? []) reach(named);
    if (reads.open) for (const each of population.byInstance.get(instanceKey(m)) ?? []) reach(each);
    // A body of its kind, or of a kind it extends, reaches what it names too.
    for (let definition = definitionOf(m, registration); definition; definition = resolveParent(definition, (kind) => defs.resolve(kind))) {
      const document = population.kindDocuments.get(canonicalOf(definition));
      if (!document) break;
      const kindReads = population.readsOf(document);
      for (const name of kindReads.names) for (const named of population.byName.get(name) ?? []) reach(named);
    }
  };
  const own = readsOfDeclaration(judged, moduleCallNamesOf(population.callNames, judged));
  readsFrom(judged, own);
  // A declaration of the same name, and the others referencing what it references.
  for (const named of population.byName.get(judged.metadata?.name as string) ?? []) reach(named);
  const joins = (m: ResourceManifest) => {
    peers.add(heldKey(m));
  };
  for (const name of own.names) {
    for (const referrer of population.referrers.get(name) ?? []) {
      reach(referrer);
      joins(referrer);
    }
  }
  const definition = definitionOf(judged, registration);
  const coDeclared = definition !== undefined && bindsCoDeclared(definition, registration);
  if (coDeclared) {
    for (const each of population.byInstance.get(instanceKey(judged)) ?? []) {
      reach(each);
      joins(each);
    }
  }
  const bindings = boundReferencesIn(judged);
  // Placed in a library, the library's own declarations the set does not hold
  // are members of the groups it joins as much as the ones it does.
  const placement = (judged.metadata ?? {}) as { module?: string; importPath?: readonly string[] };
  if (placement.module && !registration.rootModules.has(placement.module)) {
    for (const peer of libraryPeers(load, population, placement.module, placement.importPath, own.names, coDeclared)) {
      if (!internals.includes(peer)) internals.push(peer);
      joins(peer);
      for (const { sentinel } of refSentinelsIn(peer, "")) {
        const target = refSentinelTarget(sentinel);
        if (target && (target.alias === undefined || target.alias === SELF_ALIAS || target.alias === placement.module)) {
          bindings.push({ module: placement.module, ...(placement.importPath ? { importPath: placement.importPath } : {}), name: target.name });
        }
      }
    }
  }
  for (const binding of bindings) {
    for (const internal of boundInternals(load, population, binding)) {
      if (!internals.includes(internal)) internals.push(internal);
    }
  }
  for (let i = 0; i < queue.length; i++) readsFrom(queue[i]!, population.readsOf(queue[i]!));
  return {
    manifests: [...load.manifests.filter((m) => population.kept.has(m) || reached.has(m)), ...internals],
    peer: (m) => peers.has(heldKey(m)),
  };
}

/** The declarations of a library's instance the set does not hold that name
 *  one of `names`, or every one when its kind's rules bind the whole module —
 *  each forwarded as a library internal is. */
function libraryPeers(
  load: JudgedLoad,
  population: Population,
  module: string,
  importPath: readonly string[] | undefined,
  names: ReadonlySet<string>,
  coDeclared: boolean,
): ResourceManifest[] {
  const documents = load.moduleDocuments.find((d) => d.module === module && d.reached !== false);
  if (!documents) return [];
  const out: ResourceManifest[] = [];
  const callNames = moduleCallNamesByModule(documents.manifests);
  for (const m of documents.manifests) {
    if (!isModuleInstanceDeclaration(m) || isInjectedDeclaration(m)) continue;
    const name = m.metadata!.name as string;
    const key = JSON.stringify([module, importPath ?? null, name]);
    if (population.held.has(key)) continue;
    if (!coDeclared && ![...readsOfDeclaration(m, moduleCallNamesOf(callNames, m)).names].some((read) => names.has(read))) continue;
    let forwarded = population.internals.get(key);
    if (forwarded === undefined) {
      forwarded = libraryInternal(load, { module, ...(importPath ? { importPath } : {}), name }) ?? null;
      population.internals.set(key, forwarded);
    }
    if (forwarded) out.push(forwarded);
  }
  return out;
}

/** A reference bound to a declaration of a library's instance. */
interface LibraryBinding {
  readonly module: string;
  readonly importPath?: readonly string[];
  readonly name: string;
}

/** Every reference `value` holds bound to a library's instance. */
function boundReferencesIn(value: unknown): LibraryBinding[] {
  const out: LibraryBinding[] = [];
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== "object" || isTaggedSentinel(node)) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (isResolvedReference(node)) {
      const bound = referenceBindingOf(node);
      if (typeof bound?.module === "string") {
        out.push({ module: bound.module, ...(bound.importPath ? { importPath: bound.importPath } : {}), name: node.name });
      }
      return;
    }
    for (const [key, field] of Object.entries(node)) if (key !== "metadata") walk(field);
  };
  walk(value);
  return out;
}

/**
 * The declaration `binding` names when the set holds none — a library's own,
 * never exported — forwarded as flatten forwards a library's internals,
 * closed over the library's own declarations it references in turn. Each is
 * forwarded once per load.
 */
function boundInternals(load: JudgedLoad, population: Population, binding: LibraryBinding): ResourceManifest[] {
  const out: ResourceManifest[] = [];
  const queue: LibraryBinding[] = [binding];
  while (queue.length > 0) {
    const next = queue.shift()!;
    const key = JSON.stringify([next.module, next.importPath ?? null, next.name]);
    if (population.held.has(key)) continue;
    let forwarded = population.internals.get(key);
    if (forwarded === undefined) {
      forwarded = libraryInternal(load, next) ?? null;
      population.internals.set(key, forwarded);
    }
    if (!forwarded || out.includes(forwarded)) continue;
    out.push(forwarded);
    const ownNames = new Set([SELF_ALIAS, next.module]);
    for (const { sentinel } of refSentinelsIn(forwarded, "")) {
      const target = refSentinelTarget(sentinel);
      if (!target || (target.alias !== undefined && !ownNames.has(target.alias))) continue;
      queue.push({ module: next.module, ...(next.importPath ? { importPath: next.importPath } : {}), name: target.name });
    }
  }
  return out;
}

/** The library's own declaration `binding` names, stamped as a forwarded
 *  internal of the instance it names. */
function libraryInternal(load: JudgedLoad, binding: LibraryBinding): ResourceManifest | undefined {
  const documents = load.moduleDocuments.find((d) => d.module === binding.module && d.reached !== false);
  if (!documents) return undefined;
  const declaration = documents.manifests.find(
    (m) => m.metadata?.name === binding.name && isModuleInstanceDeclaration(m),
  );
  if (!declaration) return undefined;
  const moduleGlobals = readModuleGlobals(documents.manifests.find((m) => isModuleKind(m.kind)));
  return {
    ...declaration,
    metadata: {
      ...declaration.metadata,
      forwardedInternal: true,
      ...(moduleGlobals ? { moduleGlobals } : {}),
      ...(binding.importPath ? { importPath: [...binding.importPath] } : {}),
    } as ResourceManifest["metadata"],
  };
}

/** Whether `value` holds a choice or an iteration anywhere. */
function holdsExpansion(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  if (expansionTagOf(value) !== undefined) return true;
  if (isTaggedSentinel(value)) return false;
  return Object.values(value as Record<string, unknown>).some(holdsExpansion);
}

let generatedNames = 0;

/** A name no declaration of the load's set holds. */
function freshName(load: JudgedLoad, prefix: string, taken: ReadonlySet<string> = new Set()): string {
  const names = populationOf(load).byName;
  let name: string;
  do name = `${prefix}${++generatedNames}`;
  while (names.has(name) || taken.has(name));
  return name;
}

/** The copy of `document` the analysis judges, as a declaration of
 *  `placement`, the name it was given when it wrote none, and the stand-in of
 *  each target `standIns` gives its slot, which the copy's slot references. */
export function judgedCopy(
  load: JudgedLoad,
  document: ResourceManifest,
  placement: DeclarationPlacement,
  standIns: readonly PreparedStandIn[] = [],
): { judged: ResourceManifest; generated?: string; standIns: ResourceManifest[] } {
  if (typeof document?.kind !== "string" || !isModuleInstanceDeclaration({ ...document, metadata: { name: "_" } } as ResourceManifest)) {
    throw new Error("A declaration judgement takes a resource declaration: a document with a kind that is no module, import or kind document.");
  }
  if (holdsExpansion(document)) {
    throw new Error("A declaration judgement takes a declaration no choice or iteration varies: it holds an expansion tag.");
  }
  const copy = structuredClone(document) as ResourceManifest;
  const written = copy.metadata?.name;
  const generated = typeof written !== "string" ? freshName(load, "judgedDeclaration") : undefined;
  const taken = new Set<string>(generated === undefined ? [] : [generated]);
  const declarations = standIns.map((standIn) => {
    const name = freshName(load, "targetStandIn", taken);
    taken.add(name);
    const parent = standIn.keys.slice(0, -1).reduce<unknown>((at, key) => (at as Record<string, unknown>)?.[key], copy);
    if (parent === null || typeof parent !== "object") {
      throw new Error(`A stand-in's slot '${standIn.keys.join("/")}' has no place in the judged document.`);
    }
    const slot = standIn.keys[standIn.keys.length - 1]!;
    if (standIn.keys.some((key) => key === "__proto__" || key === "constructor" || key === "prototype")) {
      throw new Error(`A stand-in's slot '${standIn.keys.join("/")}' names a key no document may hold.`);
    }
    Object.defineProperty(parent, slot, { value: resolvedReference(standIn.kind, name), enumerable: true, writable: true, configurable: true });
    return targetStandInDeclaration(standIn, name, placement);
  });
  const judged = {
    ...copy,
    metadata: {
      ...(copy.metadata ?? {}),
      name: written ?? generated,
      module: placement.module,
      ...(placement.importPath ? { importPath: [...placement.importPath] } : {}),
      ...moduleGlobalsOf(load, placement),
      source: JUDGED_DECLARATION_SOURCE,
      sourceLine: 0,
      [JUDGED_DECLARATION_STAMP]: true,
    },
  } as ResourceManifest;
  return generated === undefined ? { judged, standIns: declarations } : { judged, generated, standIns: declarations };
}

/** A library instance's declarations type their CEL against its inputs, which
 *  each forwarded one carries: the judged one carries them too. */
function moduleGlobalsOf(load: JudgedLoad, placement: DeclarationPlacement): Record<string, unknown> {
  const key = JSON.stringify([placement.module, placement.importPath ?? null]);
  const sibling = populationOf(load).byInstance.get(key)?.find((m) => (m.metadata as { moduleGlobals?: unknown }).moduleGlobals !== undefined);
  const globals = (sibling?.metadata as { moduleGlobals?: unknown } | undefined)?.moduleGlobals;
  return globals === undefined ? {} : { moduleGlobals: globals };
}

/** `text` with a generated name left out, as every message about an extracted
 *  declaration leaves its own out, and a stand-in's said to be the target. */
function withoutGenerated(text: string, generated: string | undefined, standIns: readonly string[]): string {
  let out = text;
  if (generated !== undefined) {
    out = out.replaceAll(`/${generated}`, "").replaceAll(`'${generated}'`, "the declaration").replaceAll(generated, "the declaration");
  }
  for (const name of [...standIns].sort((a, b) => b.length - a.length)) out = out.replaceAll(`'${name}'`, "the target").replaceAll(name, "the target");
  return out;
}

/** The findings of a judgement: every one at the judged declaration, with its
 *  pointer, and every one a relation it took part in reports elsewhere. */
export function judgementFindings(
  found: readonly AnalysisDiagnostic[],
  generated: string | undefined,
  standIns: readonly string[] = [],
): DeclarationFinding[] {
  const out: DeclarationFinding[] = [];
  for (const diagnostic of found) {
    const { [JUDGED_RELATION]: elsewhere, ...data } = (diagnostic.data ?? {}) as Record<string, unknown>;
    const at = data.filePath === JUDGED_DECLARATION_SOURCE;
    if (!at && elsewhere !== true) continue;
    const message = withoutGenerated(diagnostic.message, generated, standIns);
    const path = typeof data.path === "string" ? data.path : "";
    const pointer = parseKeys(path)
      .map((key) => `/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`)
      .join("");
    out.push({
      ...(at ? { pointer } : {}),
      code: String(diagnostic.code),
      message,
      severity: SEVERITIES[diagnostic.severity ?? DiagnosticSeverity.Error] ?? "error",
      diagnostic: { ...diagnostic, message, data } as AnalysisDiagnostic,
    });
  }
  return out;
}
