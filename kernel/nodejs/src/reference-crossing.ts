import type { ResourceInstance, ResourceManifest } from "@telorun/sdk";
import { getRefIdentity, isCompiledValue, refSentinelTarget } from "@telorun/sdk";
import { isResolvedReference, type ResolvedReference } from "@telorun/analyzer";
import { bindReferenceScope, boundScopeOf, declarationScopeOf } from "./declaration-scope.js";
import { instanceDeclaration } from "./instance-declaration.js";
import { liveInstance } from "./live-instance.js";
import { isNeedFulfilment } from "./need-fulfilment.js";
import { handleOfInstance } from "./resource-handle.js";

/**
 * THE crossing: every read that follows a reference into what it names — a
 * template body's `self.<path>`, a repeat binding's `<binding>.value.<path>`, a
 * `base:` / `inputs:` / `result:` mapping, and an `x-telo-provides-zone` /
 * `x-telo-requires-zone` `key` pointer — walks here, so a reference means the
 * same thing to each of them: what it means where it was WRITTEN.
 *
 * Past a live instance the walk continues in its OUTERMOST declaration, which
 * becomes the writer of the next hop; past a reference, in the declaration it
 * names, resolved in the scope of the declaration holding it — the instance's
 * own context for a reference its own manifest holds. A need is never crossed.
 */

/** Where a name a reference holds is resolved. */
export interface WrittenScope {
  resolveDeclaredManifest?(name: string, alias?: string): ResourceManifest | undefined;
  /** The context a reference written here is resolved in, for a scope that is
   *  not one itself (a resource's context answers its owning context). */
  referenceScope?(): ReferenceScope | undefined;
}

/** A context a reference written in it is resolved in, as Phase-5 injection
 *  resolves it there. */
export interface ReferenceScope extends WrittenScope {
  injectionInstance(name: string, alias?: string): ResourceInstance | undefined;
  injectionPending(name: string): boolean;
  declaredBeyondReach(name: string): boolean;
  readonly parent?: unknown;
  isNeed?(name: string): boolean;
  /** Whether a bare `name` read here names an instance this scope borrows: a
   *  resource input its importer supplied. */
  isBorrowed?(name: string): boolean;
  /** Whether `instance` is one this scope borrows. */
  borrowsInstance?(instance: unknown): boolean;
}

/** The name a reference holds, in either shape it is written in. */
export interface WrittenReference {
  readonly name: string;
  readonly alias?: string;
}

/** A resolved reference or a `!ref` sentinel, as the name it holds. */
export function writtenReference(value: unknown): WrittenReference | undefined {
  if (isResolvedReference(value)) {
    return typeof value.alias === "string" ? { name: value.name, alias: value.alias } : { name: value.name };
  }
  return refSentinelTarget(value);
}

/** The lookup `scope` resolves references written in it with. */
export function referenceScopeOf(scope: unknown): ReferenceScope | undefined {
  if (!scope || typeof scope !== "object") return undefined;
  if (typeof (scope as ReferenceScope).injectionInstance === "function") return scope as ReferenceScope;
  return (scope as WrittenScope).referenceScope?.();
}

/** The scope a reference `writer` holds is written in: where the kernel
 *  recorded `writer` was declared, else `fallback`. */
function writtenScopeOf(writer: unknown, fallback: WrittenScope): WrittenScope {
  return (declarationScopeOf(writer) as WrittenScope | undefined) ?? fallback;
}

/** Where `value`, a reference held by `writer`, is resolved: the scope it was
 *  handed on bound to, else its writer's. */
function scopeOfReference(value: unknown, writer: unknown, fallback: WrittenScope): WrittenScope {
  return (boundScopeOf(value) as WrittenScope | undefined) ?? writtenScopeOf(writer, fallback);
}

const isBare = (reference: WrittenReference): boolean =>
  reference.alias === undefined || reference.alias === "Self";

/**
 * What `reference` names in `scope`, as Phase-5 injection resolves it there —
 * and, for a template body's context, a resource of the module defining the
 * template, which the body's own lookup does not reach. A need's fulfilment is
 * answered as it is found; `need` says the name is a need.
 */
function locate(
  reference: WrittenReference,
  scope: ReferenceScope,
): { instance?: ResourceInstance; need: boolean } {
  const bare = isBare(reference);
  let at: ReferenceScope | undefined = scope;
  while (at) {
    const instance = at.injectionInstance(reference.name, reference.alias);
    if (instance) return { instance, need: isNeedFulfilment(instance) };
    if (bare && at.isNeed?.(reference.name)) return { need: true };
    if (!bare || !at.declaredBeyondReach(reference.name)) break;
    at = referenceScopeOf(at.parent);
  }
  return { need: false };
}

/** What `reference` names in `scope`, a need's fulfilment included — for a
 *  reader that refuses one in its own words. */
export function resolveInScope(reference: WrittenReference, scope: ReferenceScope): ResourceInstance | undefined {
  return locate(reference, scope).instance;
}

/** The live instance `reference` names in `scope`; a need's fulfilment is none. */
export function instanceInScope(reference: WrittenReference, scope: ReferenceScope): ResourceInstance | undefined {
  const { instance, need } = locate(reference, scope);
  return need ? undefined : instance;
}

/** Whether `reference`, read in `scope`, names a need. */
function namesNeed(reference: WrittenReference, scope: WrittenScope): boolean {
  const lookup = referenceScopeOf(scope);
  return lookup !== undefined && locate(reference, lookup).need;
}

/**
 * The declaration a reference names, resolved in the scope of the declaration
 * that WROTE it — `writer`, when the kernel recorded where it was declared, else
 * `fallback` (the instance's own context, for a reference its own manifest
 * holds), or the scope a handed-on reference was bound to. A reference read
 * past another reference is its writer's, never the reader's: a library's
 * `!ref users` means the library's `users`. A need names no declaration here.
 */
export function crossedDeclaration(
  reference: ResolvedReference,
  writer: unknown,
  fallback: WrittenScope,
): ResourceManifest | undefined {
  const scope = scopeOfReference(reference, writer, fallback);
  if (namesNeed(reference, scope)) return undefined;
  return scope.resolveDeclaredManifest?.(reference.name, reference.alias);
}

/** Whether `value`, held by `writer` — a reference resolved where
 *  {@link crossedDeclaration} resolves it, or the live instance injected for
 *  one — is a resource input of the scope that wrote it: a declaration its
 *  importer wrote. */
export function crossesBorrowed(value: unknown, writer: unknown, fallback: WrittenScope): boolean {
  if (isResolvedReference(value)) {
    if (!isBare(value)) return false;
    const lookup = referenceScopeOf(scopeOfReference(value, writer, fallback));
    return lookup?.isBorrowed?.(value.name) === true;
  }
  return referenceScopeOf(writtenScopeOf(writer, fallback))?.borrowsInstance?.(value) === true;
}

/** Plain data a key is read off: a mapping as written, never an instance, a
 *  list or an expression. */
export function isPlainMapping(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || isCompiledValue(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  // A live resource its controller built as a plain object is no data either.
  return (prototype === Object.prototype || prototype === null) && getRefIdentity(value) === undefined;
}

/** A value a crossing ended at, and the declaration holding it — undefined for
 *  a value the root itself holds — at `keys`. */
export interface Crossed {
  readonly value: unknown;
  readonly writer: unknown;
  readonly keys: readonly (string | number)[];
}

/**
 * Walk `keys` from `root`, reading declarations only, never a member of a live
 * instance. Each key is read off the plain data in hand (a list by index); past
 * a live instance, off its OUTERMOST declaration; past a reference, off the
 * declaration it names in its writer's scope — `writer` for the root's own
 * references, else `instanceScope`. Either declaration is read as `telo check`
 * reads it past a reference — a named shape with its `extends` folded
 * (`readDeclaration`) — and holds a live instance at each slot the kernel
 * injected. Undefined where a key holds nothing, or a hop is a need.
 */
export function crossReferences(
  root: unknown,
  keys: readonly (string | number)[],
  instanceScope: WrittenScope,
  readDeclaration: (declaration: ResourceManifest) => ResourceManifest,
  writer?: unknown,
): Crossed | undefined {
  let cur: unknown = root;
  let within: (string | number)[] = [];
  for (const key of keys) {
    if (isNeedFulfilment(cur)) return undefined;
    let data = cur;
    if (isResolvedReference(cur) || refSentinelTarget(cur)) {
      const reference = writtenReference(cur)!;
      const scope = scopeOfReference(cur, writer, instanceScope);
      if (namesNeed(reference, scope)) return undefined;
      const declaration = scope.resolveDeclaredManifest?.(reference.name, reference.alias);
      if (!declaration) return undefined;
      writer = declaration;
      within = [];
      data = readDeclaration(declaration);
    } else {
      const declaration = instanceDeclaration(cur);
      if (declaration) {
        writer = declaration;
        within = [];
        data = readDeclaration(declaration);
      }
    }
    within.push(key);
    if (Array.isArray(data)) cur = typeof key === "number" && Number.isInteger(key) ? data[key] : undefined;
    else cur = isPlainMapping(data) && Object.hasOwn(data, key) ? data[key] : undefined;
    if (cur === undefined) return undefined;
  }
  return { value: cur, writer, keys: within };
}

/**
 * The instance a crossing ended at: a live instance itself, or the instance the
 * reference it ended at names in its writer's scope. Undefined for anything
 * else, a need's fulfilment included — nothing is invented.
 */
export function crossedInstance(crossed: Crossed, instanceScope: WrittenScope): ResourceInstance | undefined {
  const { value, writer } = crossed;
  if (value === null || typeof value !== "object" || isNeedFulfilment(value)) return undefined;
  if (handleOfInstance(value)) return value as ResourceInstance;
  const reference = writtenReference(value);
  if (!reference) return undefined;
  const scope = referenceScopeOf(scopeOfReference(value, writer, instanceScope));
  return scope ? instanceInScope(reference, scope) : undefined;
}

/**
 * The declaration a crossing ended at: a live instance's outermost
 * declaration, or the declaration the reference it ended at names in its
 * writer's scope. Undefined for anything else, a need included.
 */
export function crossedDeclarationOf(crossed: Crossed, instanceScope: WrittenScope): ResourceManifest | undefined {
  const { value, writer } = crossed;
  if (value === null || typeof value !== "object" || isNeedFulfilment(value)) return undefined;
  if (handleOfInstance(value)) return instanceDeclaration(value);
  const reference = writtenReference(value);
  if (!reference) return undefined;
  const scope = scopeOfReference(value, writer, instanceScope);
  if (namesNeed(reference, scope)) return undefined;
  return scope.resolveDeclaredManifest?.(reference.name, reference.alias);
}

/**
 * `value` as it is handed on: every reference it holds as plain data bound to
 * `scope`, where it was written, and every dispatch-only handle replaced by the
 * instance it stands for, which the receiving slot holds as it declares. Copies
 * of the containers and references on the way, the rest shared.
 */
function handedOn(value: unknown, scope: ReferenceScope | undefined): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const next = handedOn(item, scope);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? out : value;
  }
  if (value === null || typeof value !== "object") return value;
  if (handleOfInstance(value)) return liveInstance(value);
  if (isResolvedReference(value)) {
    if (!scope || boundScopeOf(value)) return value;
    const copy = { ...value };
    bindReferenceScope(copy, scope);
    return copy;
  }
  if (!isPlainMapping(value)) return value;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const next = handedOn(item, scope);
    if (next !== item) changed = true;
    out[key] = next;
  }
  return changed ? out : value;
}

/**
 * The value a bare forward names — `self.<path>`, or a repeat binding's
 * `<binding>.value.<path>` from where the consumer wrote the element — read by
 * {@link crossReferences}. A reference it holds is handed on BOUND to the scope
 * that wrote it, so whoever receives it resolves it there: Phase-5 injection at
 * the receiving slot, `ctx.resolveRef`, `ctx.resolveDeclaredManifest`.
 */
export function forwardedValue(
  root: unknown,
  keys: readonly (string | number)[],
  instanceScope: WrittenScope,
  readDeclaration: (declaration: ResourceManifest) => ResourceManifest,
  writer?: unknown,
): unknown {
  const crossed = crossReferences(root, keys, instanceScope, readDeclaration, writer);
  if (!crossed) return undefined;
  const scope = referenceScopeOf(writtenScopeOf(crossed.writer, instanceScope));
  return handedOn(crossed.value, scope);
}
