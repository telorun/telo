import type { ResourceDefinition } from "@telorun/sdk";
import { mergeTypeSchemas } from "@telorun/sdk";
import { withInheritedUndeclaredRoots, withJoinedRootContext } from "./root-context-inheritance.js";
import { withRootShape, type NamedShapeLookup } from "./schema-reference.js";
import { joinInheritedRules, RULE_ANNOTATIONS } from "./rule-inheritance.js";
import { hasTextKeys, TEXT_KEYS_ANNOTATION } from "./text-keys.js";
import { isRole, isRosterEntry } from "./role-roster.js";

/** Resolves a kind string (canonical or alias form, depending on the caller's
 *  registry) to its `Telo.Definition` / `Telo.Abstract`, or undefined.
 *
 *  `from` is the definition the kind was read off. An `extends` alias belongs to
 *  the file that DECLARES the definition, not to whoever is reading it, so a
 *  resolver that walks an inheritance chain across module boundaries must
 *  re-scope at each hop — `from.metadata.module` is what it scopes to. Resolvers
 *  that operate in a single scope ignore the parameter. */
export type DefResolver = (
  kind: string,
  from?: ResourceDefinition,
) => ResourceDefinition | undefined;

/** The resolver of kinds in an importer's alias scope. A kind read off a
 *  registered definition (`from`) is already canonical — the registry holds
 *  `extends` resolved in the module that wrote it — so it is looked up as it is
 *  and never run through the importer's aliases, which may map the same name
 *  elsewhere (an alias named after a contract module). */
export function importerDefResolver(
  defs: { resolve(kind: string): ResourceDefinition | undefined },
  aliases: { resolveKind(kind: string): string | undefined },
): DefResolver {
  return (kind, from) =>
    from
      ? (defs.resolve(kind) ?? defs.resolve(aliases.resolveKind(kind) ?? kind))
      : (defs.resolve(aliases.resolveKind(kind) ?? kind) ?? defs.resolve(kind));
}

/** The template-body / controller fields a definition may carry. Kept local
 *  because `ResourceDefinition` intentionally types only the stable surface;
 *  template bodies are read structurally. */
interface DefinitionBody {
  extends?: string;
  controllers?: unknown[];
  invoke?: unknown;
  run?: unknown;
  provide?: unknown;
  mount?: unknown;
  resources?: unknown[];
  targets?: unknown;
  base?: Record<string, unknown>;
  schema?: Record<string, any>;
  status?: Record<string, any>;
  inputType?: unknown;
  outputType?: unknown;
  inputs?: unknown;
  result?: unknown;
  params?: unknown;
  returns?: unknown;
  deterministic?: unknown;
}

const body = (def: ResourceDefinition | undefined): DefinitionBody =>
  (def ?? {}) as unknown as DefinitionBody;

/** The definition a given definition directly `extends`, or undefined when it
 *  extends nothing / the target can't be resolved. */
export function resolveParent(
  def: ResourceDefinition | undefined,
  resolve: DefResolver,
): ResourceDefinition | undefined {
  const ext = body(def).extends;
  if (typeof ext !== "string" || ext.length === 0) return undefined;
  return resolve(ext, def);
}

/** The `extends` ancestor chain, nearest-first, excluding `def` itself.
 *  Cycle-guarded so a malformed self/mutual `extends` can't loop forever. */
export function ancestorChain(
  def: ResourceDefinition | undefined,
  resolve: DefResolver,
): ResourceDefinition[] {
  const chain: ResourceDefinition[] = [];
  const seen = new Set<ResourceDefinition>();
  let cur = resolveParent(def, resolve);
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    chain.push(cur);
    cur = resolveParent(cur, resolve);
  }
  return chain;
}

/** Where the configuration a mapping builds stands in its definition. */
export const MAPPING_ROOT = "base";

/** Where in its definition a declaration a `base:` mapping writes inline
 *  stands, once normalization drew it out (`base.content[0]`) — or, for the
 *  entry the mapping itself is read as beside them, {@link MAPPING_ROOT};
 *  undefined for any other declaration. */
export function mappingPlaceOf(declaration: unknown): string | undefined {
  const origin = (declaration as { metadata?: { xTeloOrigin?: { mappingPlace?: unknown } } } | null)?.metadata?.xTeloOrigin;
  return typeof origin?.mappingPlace === "string" ? origin.mappingPlace : undefined;
}

/**
 * True when the `resources:` of a definition are its `base:` mapping read as a
 * body, which normalization writes where the mapping holds inline declarations
 * (`normalize-inline-resources.ts`): the configuration it builds, then each
 * declaration drawn out of it — created with each instance as a body's entries
 * are, beside the one instance the inherited controller creates. No author
 * writes one beside `base:` — that is a template body `base:` is refused with.
 */
export function holdsMappingResources(def: ResourceDefinition | undefined): boolean {
  const { base, resources } = body(def) as { base?: unknown; resources?: unknown };
  if (base == null || !Array.isArray(resources) || resources.length === 0) return false;
  return resources.every((entry) => mappingPlaceOf(entry) !== undefined);
}

/** True when a definition carries its own controller (`controllers:`) or a
 *  template body (`invoke:` / `run:` / `targets:` / `provide:` / `mount:` /
 *  `resources:`). */
export function hasOwnControllerOrTemplate(def: ResourceDefinition | undefined): boolean {
  const d = body(def);
  return !!(
    (d.controllers && d.controllers.length) ||
    d.invoke ||
    d.run ||
    d.targets ||
    d.provide ||
    d.mount ||
    (d.resources && !holdsMappingResources(def))
  );
}

/** The nearest concrete ancestor that provides a controller (own `controllers:`
 *  or a template body) — the definition whose controller an inherited child
 *  delegates to. Undefined when no controller-bearing concrete ancestor exists. */
export function controllerBearingAncestor(
  def: ResourceDefinition | undefined,
  resolve: DefResolver,
): ResourceDefinition | undefined {
  for (const a of ancestorChain(def, resolve)) {
    if (a.kind === "Telo.Abstract") continue;
    if (hasOwnControllerOrTemplate(a)) return a;
  }
  return undefined;
}

/** True when a resource of this kind hands the values it holds to a controller
 *  — its own or an inherited one — rather than on to a template body's entries
 *  or a `base:` mapping's parent. */
export function deliversToController(def: ResourceDefinition | undefined, resolve: DefResolver): boolean {
  if (body(def).base != null) return false;
  const bearer = hasOwnControllerOrTemplate(def) ? def : controllerBearingAncestor(def, resolve);
  return !bearer || (body(bearer).controllers?.length ?? 0) > 0;
}

/** True when this definition inherits its controller by delegation: it declares
 *  `extends`, has no own controller/template body, and its nearest concrete
 *  ancestor is controller-bearing. */
export function isInheritedDelegation(
  def: ResourceDefinition | undefined,
  resolve: DefResolver,
): boolean {
  if (!body(def).extends || hasOwnControllerOrTemplate(def)) return false;
  return controllerBearingAncestor(def, resolve) !== undefined;
}

/** The kind a definition is registered under: `<module>.<Name>`. */
export function definitionKind(def: ResourceDefinition | undefined): string | undefined {
  const name = def?.metadata?.name;
  if (typeof name !== "string") return undefined;
  const mod = (def!.metadata as { module?: unknown }).module;
  return typeof mod === "string" && mod.length > 0 ? `${mod}.${name}` : name;
}

/** A definition whose author schema folds nothing into its children: a roster
 *  entry (a role, or `Telo.Executable`) — what a kind IS, never a schema it
 *  extends. A role's own schema reaches a kind through its eval sites alone. */
function foldsNoSchema(def: ResourceDefinition): boolean {
  const kind = definitionKind(def);
  return kind !== undefined && isRosterEntry(kind);
}

/**
 * The ROLE of a kind: the nearest role along its `extends:` chain, self first.
 * Undefined when the chain reaches none — a missing parent, or a chain that
 * ends without one (`KIND_ROLE_MISSING`). A parent named by a role is that
 * role even where the resolver does not hold the built-in.
 */
export function kindRole(def: ResourceDefinition | undefined, resolve: DefResolver): string | undefined {
  const seen = new Set<ResourceDefinition>();
  for (let at = def; at && !seen.has(at); at = resolveParent(at, resolve)) {
    seen.add(at);
    const kind = definitionKind(at);
    if (kind !== undefined && isRole(kind)) return kind;
    const ext = body(at).extends;
    if (typeof ext === "string" && isRole(ext)) return ext;
  }
  return undefined;
}

/** The author-facing schema for a definition:
 *  - with `base:` present → the definition's **own** schema (the parent's config
 *    fields are internal, set solely through `base:`), beside what the parent says
 *    at its root of the roots nothing declares (`withInheritedUndeclaredRoots`).
 *  - without `base:` but with `extends` → `merge(parent-effective, own)` (a pure
 *    additive extension; child overrides on key conflicts), reusing the same
 *    `mergeTypeSchemas` that `Telo.JsonSchema.extends` uses — except the two
 *    rule annotations, which join the parent's rules and the child's
 *    (`rule-inheritance.ts`), the root `x-telo-context`, the child's laid over
 *    the parent's (`root-context-inheritance.ts`), and `x-telo-text-keys`, which is the child's own
 *    or absent: its names are spelled in the declaring module's scope, so it is
 *    inherited by {@link textKeysDeclarer}, never copied.
 *  - no `extends` → the own schema unchanged.
 *  `shapes` answers the named shapes a parent's schema root or root context
 *  names; absent, neither is read through one. */
export function effectiveAuthorSchema(
  def: ResourceDefinition | undefined,
  resolve: DefResolver,
  shapes?: NamedShapeLookup,
): Record<string, any> {
  const ownOf = (at: ResourceDefinition | undefined) => (body(at).schema ?? {}) as Record<string, any>;
  const [root, ...children] = foldedChain(def, resolve);
  let folded = ownOf(root);
  for (const child of children) folded = authorSchemaOver(child, folded, ownOf(child), shapes);
  return folded;
}

/** `own`, the schema `def` writes, over what its parent's folds to. */
function authorSchemaOver(
  def: ResourceDefinition | undefined,
  parentSchema: Record<string, any>,
  own: Record<string, any>,
  shapes: NamedShapeLookup | undefined,
): Record<string, any> {
  if (body(def).base) return withInheritedUndeclaredRoots(own, withRootShape(parentSchema, shapes), shapes);
  const merged = withJoinedRootContext(mergeTypeSchemas([parentSchema, own]) as Record<string, any>, [parentSchema, own]);
  for (const annotation of RULE_ANNOTATIONS) {
    const joined = joinInheritedRules(parentSchema[annotation], own[annotation]);
    if (joined !== undefined) merged[annotation] = joined;
  }
  if (hasTextKeys(own)) merged[TEXT_KEYS_ANNOTATION] = own[TEXT_KEYS_ANNOTATION];
  else delete merged[TEXT_KEYS_ANNOTATION];
  return merged;
}

/** The definitions a fold along `extends` merges, the root-most first and `def`
 *  last. A chain closing on itself starts at the definition it closes on, which so
 *  stands in it twice. */
function foldedChain(def: ResourceDefinition | undefined, resolve: DefResolver): (ResourceDefinition | undefined)[] {
  const chain = [def];
  const seen = new Set<ResourceDefinition | undefined>();
  for (let at = def; ; ) {
    const parent = resolveParent(at, resolve);
    if (!parent || seen.has(at) || foldsNoSchema(parent)) return chain.reverse();
    seen.add(at);
    chain.push(parent);
    at = parent;
  }
}

/**
 * The definition whose own schema root names the keyed sets `def`'s resources
 * show (`x-telo-text-keys`): `def` itself, else the nearest along `extends` that
 * names any — a merge-form child, a `base:` child and an abstract's
 * implementation alike. Its names are read in ITS module's scope, the one that
 * wrote them. Undefined when nothing in the chain names one.
 */
export function textKeysDeclarer(
  def: ResourceDefinition | undefined,
  resolve: DefResolver,
): ResourceDefinition | undefined {
  const names = (candidate: ResourceDefinition) => {
    const schema = body(candidate).schema;
    return !!schema && typeof schema === "object" && hasTextKeys(schema);
  };
  if (def && names(def)) return def;
  return ancestorChain(def, resolve).find(names);
}

/**
 * The definitions whose own schemas {@link effectiveAuthorSchema} folds into
 * `def`'s, the root-most first and `def` last: the `extends` chain up to and
 * including the first with `base:`, whose fields are its own.
 */
export function authorSchemaChain(
  def: ResourceDefinition | undefined,
  resolve: DefResolver,
): ResourceDefinition[] {
  if (!def) return [];
  const chain: ResourceDefinition[] = [def];
  const seen = new Set<ResourceDefinition>(chain);
  let cur = def;
  while (!body(cur).base) {
    const parent = resolveParent(cur, resolve);
    if (!parent || seen.has(parent) || foldsNoSchema(parent)) break;
    seen.add(parent);
    chain.push(parent);
    cur = parent;
  }
  return chain.reverse();
}

/**
 * The parent's required fields that a merge-form child leaves on its OWN author
 * surface — inherited by the rule above, and not redeclared by the child.
 *
 * The one fact behind a confusing diagnostic: a kind written to wire a field
 * internally still demands it from its consumer, because without `base:` the
 * child is authored against merge(parent, own) and the parent's `required` comes
 * along. Empty for a child with `base:` (its surface is its own schema) and for
 * a kind that extends nothing, so a caller can use a non-empty result as the
 * condition itself.
 */
export function inheritedRequiredFields(
  def: ResourceDefinition | undefined,
  resolve: DefResolver,
): string[] {
  if (!body(def).extends || body(def).base) return [];
  const parent = resolveParent(def, resolve);
  if (!parent) return [];
  const required = effectiveAuthorSchema(parent, resolve).required;
  if (!Array.isArray(required)) return [];
  const own = ((body(def).schema ?? {}).properties ?? {}) as Record<string, unknown>;
  return required.filter((f): f is string => typeof f === "string" && !(f in own));
}

/**
 * The fields a merge-form inheriting child publishes over its parent's reading.
 *
 * A child that inherits its controller by delegation and declares no `base:` IS
 * the parent instance, so `resources.<child>` is the parent's `snapshot()` — and
 * a field the parent has never heard of would be readable from nowhere. These
 * are exactly those fields: the ones the effective (merged) schema declares that
 * the controller-bearing ancestor's does not.
 *
 * A REDECLARED name is deliberately excluded. Narrowing an inherited field (a
 * description, a pattern, a widget hint) is ordinary in an additive extension and
 * says nothing about publication, while the parent's `snapshot()` is the sole
 * authority on what a parent instance publishes — its normalizations, its
 * deliberate omissions, and its redactions. Republishing such a field from raw
 * config would silently undo a provider's decision to keep it out.
 *
 * Empty for the `base:` form, whose fields are construction inputs consumed by
 * the mapping, and for a child with its own controller, which publishes itself.
 */
export function publishedOwnFields(
  def: ResourceDefinition | undefined,
  resolve: DefResolver,
): string[] {
  if (body(def).base || !isInheritedDelegation(def, resolve)) return [];
  const ancestor = controllerBearingAncestor(def, resolve);
  if (!ancestor) return [];
  const inherited = new Set(
    Object.keys((effectiveAuthorSchema(ancestor, resolve).properties ?? {}) as object),
  );
  const own = (effectiveAuthorSchema(def, resolve).properties ?? {}) as Record<string, unknown>;
  return Object.keys(own).filter((name) => !inherited.has(name));
}

/** The two directions of a kind's invocation contract. `inputType` is what a
 *  caller sends to `invoke()`; `outputType` is what `invoke()` / `provide()`
 *  returns. */
export type ContractDirection = "inputType" | "outputType";

/** The two halves of a callable's signature. `params` is the ordered argument
 *  list a call site fills; `returns` is what the call evaluates to. */
export type SignatureDirection = "params" | "returns";

/**
 * Every declaration that resolves to the NEAREST along `extends` and REPLACES
 * rather than merges: the invocation contract's two directions and the callable
 * signature's two halves.
 *
 * One union, because the layering rule is one rule. A signature is a call
 * signature exactly as `inputType` / `outputType` are, and the argument for not
 * merging is the same: folding a child's parameters into its parent's yields a
 * list no caller can satisfy. Keeping {@link ContractDirection} narrow is what
 * stops the widening rippling into the kernel's per-direction error table, which
 * genuinely has only the two entries.
 */
export type ReplacingDeclaration = ContractDirection | SignatureDirection;

/**
 * The **nearest declaration** of an invocation contract along the `extends`
 * chain, self first — the raw type-field value, still to be resolved to a schema
 * by the caller (which is what keeps this module free of manifest lookup).
 *
 * Contracts RESOLVE, they never merge. A definition that declares one fully
 * replaces its ancestor's; one that declares none inherits its ancestor's
 * verbatim, at any depth. This is deliberately unlike {@link
 * effectiveAuthorSchema} and {@link effectiveStatusSchema}: construction config
 * and observed state are additive, a call signature is not. Folding a child's
 * required fields into its parent's yields a union no caller can satisfy, and it
 * would reject the very remapping `base:` + `inputs:` exists for — the point of
 * a child declaring a signature is that it accepts something *different*.
 *
 * Substitutability is not weakened by that, because `extends` never carried the
 * dispatch contract: it decides which slots accept a resource. Whether a
 * particular slot may hold a resource whose contract differs from the slot's
 * declared kind is a wiring question, answered per slot by
 * `validate-invocation-contract`'s wiring rule.
 */
export function effectiveContractField(
  def: ResourceDefinition | undefined,
  resolve: DefResolver,
  direction: ReplacingDeclaration,
): unknown {
  const own = body(def)[direction];
  if (own !== undefined && own !== null) return own;
  for (const a of ancestorChain(def, resolve)) {
    const inherited = body(a)[direction];
    if (inherited !== undefined && inherited !== null) return inherited;
  }
  return undefined;
}

/** The definition in the `extends` chain (self first) that actually DECLARES the
 *  contract for `direction` — the one whose scope its `telo#Type` references
 *  resolve in, and the one a diagnostic should name. Undefined when nothing in
 *  the chain declares it. */
export function contractDeclarer(
  def: ResourceDefinition | undefined,
  resolve: DefResolver,
  direction: ReplacingDeclaration,
): ResourceDefinition | undefined {
  if (!def) return undefined;
  const own = body(def)[direction];
  if (own !== undefined && own !== null) return def;
  for (const a of ancestorChain(def, resolve)) {
    const inherited = body(a)[direction];
    if (inherited !== undefined && inherited !== null) return a;
  }
  return undefined;
}

/** True when this definition declares its own contract for `direction` while
 *  inheriting the controller that will execute it — the case that REQUIRES a
 *  bridging mapping (`inputs:` for inputs, `result:` for outputs), because the
 *  inherited controller only understands the ancestor's shape. A definition with
 *  its own controller or template body is exempt: its controller *is* the
 *  implementation of whatever it declares. */
export function needsContractMapping(
  def: ResourceDefinition | undefined,
  resolve: DefResolver,
  direction: ContractDirection,
): boolean {
  const own = body(def)[direction];
  if (own === undefined || own === null) return false;
  if (hasOwnControllerOrTemplate(def)) return false;
  return controllerBearingAncestor(def, resolve) !== undefined;
}

/** The mapping field that bridges a replaced contract back to the inherited
 *  controller: `inputs:` maps the child's signature onto the parent's call,
 *  `result:` maps the parent's result back to the child's declared output. */
export function mappingFieldFor(direction: ContractDirection): "inputs" | "result" {
  return direction === "inputType" ? "inputs" : "result";
}

/** The observed state a kind reports (`status:`), folded through `extends`:
 *  - with `base:` present → the **parent's** effective status unchanged; the
 *    child delegates to the parent's controller and *is* a parent instance, so
 *    it publishes exactly what the parent publishes.
 *  - without `base:` but with `extends` → `merge(parent-effective, own)`, so a
 *    contract can mandate what its implementations report and an implementation
 *    can add to it.
 *  - no `extends` → the own block unchanged.
 *  Undefined when nothing in the chain declares one — the signal that the kind
 *  has not opted into typed `.status` reads. */
export function effectiveStatusSchema(
  def: ResourceDefinition | undefined,
  resolve: DefResolver,
): Record<string, any> | undefined {
  const [root, ...children] = foldedChain(def, resolve);
  let folded = body(root).status;
  for (const child of children) {
    const own = body(child).status;
    if (body(child).base) continue;
    folded = folded && own ? (mergeTypeSchemas([folded, own]) as Record<string, any>) : folded || own;
  }
  return folded;
}
