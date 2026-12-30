/**
 * The binding of a referrer rule's `resolveInputs:` — what the slot reaching a
 * resource passes it, read off the slot's `x-telo-ref` `passes` (`passes-slot.ts`)
 * as the target's controller receives it: a schema reference anywhere in the
 * binding as its effective JSON Schema, any other reference as its
 * declaration, as `resolve:` reads one.
 *
 * A relative location is read in the holder, past reference slots, through the
 * rule binder (`PeerBinder.resolveAlong`). An `{ inputs: }` location is read in
 * the inputs the holder is itself called with: each direct caller's slot
 * reaching the holder is bound the same way, one level at each call site, so a
 * holder called from two places yields a binding per caller. Each distinct
 * binding is judged once, naming the first callers it was read through.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { PeerBindingFailure } from "./peer-binding.js";
import { readPassesLocation } from "./passes-slot.js";
import { pointerSegments, resolvePointer } from "./resource-rule.js";
import type { RefSlot } from "./ref-slot.js";
import { writingModuleAt, writtenValueOf } from "./rule-shape-view.js";

/** One set of inputs a call passes, and the callers it was read through. */
export interface InputsBinding {
  readonly inputs: Record<string, unknown>;
  /** The callers an `{ inputs: }` location was read through, outermost last. */
  readonly through: readonly ResourceManifest[];
}

/** What the binding reads of the analysis. */
export interface InputsBindingEnv {
  /** The reference slots at the concrete place `keys` of `holder`, as its kind
   *  declares them. */
  slotsAt(holder: ResourceManifest, keys: readonly (string | number)[]): readonly Pick<RefSlot, "passes">[];
  /** The declarations referencing `holder`, each with the concrete keys of the
   *  slot it reaches `holder` through. */
  callersOf(holder: ResourceManifest): readonly { readonly manifest: ResourceManifest; readonly keys: readonly (string | number)[] }[];
  /** `holder` read with every reference along `pointer` replaced by the
   *  declaration it names, a hop at a time; the failure where a hop cannot be
   *  resolved. */
  along(
    holder: ResourceManifest,
    pointer: string,
  ): { readonly ok: true; readonly view: Record<string, unknown> } | { readonly ok: false; readonly failure: PeerBindingFailure };
  /** The effective JSON Schema a declaration of a type stands for, read
   *  through the shapes it names (`rule-shape-view.ts`), or undefined for any
   *  other declaration; `module` is the one holding it, which wrote one
   *  written inline. */
  schemaOf(declaration: Record<string, unknown>, module: string | undefined): Record<string, unknown> | undefined;
  /** The reference sites a declaration holds, by concrete keys, each with
   *  what it names — schema references only are replaced. */
  schemaReferencesIn(declaration: Record<string, unknown>): readonly { readonly keys: readonly (string | number)[]; readonly schema: Record<string, unknown> }[];
}

/** A member the slot passes that cannot be read: the rule is reported as unbound, as under `resolve:`. */
export interface InputsUnreadable {
  readonly failure: PeerBindingFailure;
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

const toPointer = (keys: readonly (string | number)[]): string =>
  keys.map((key) => `/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");

/** A value as a call hands it over. */
function bound(value: unknown, module: string | undefined, env: InputsBindingEnv): unknown {
  if (!isObject(value) || typeof value.kind !== "string" || !isObject(value.metadata)) return value;
  const schema = env.schemaOf(value, module);
  if (schema) return schema;
  let out: Record<string, unknown> = value;
  for (const { keys, schema: replaced } of env.schemaReferencesIn(value)) {
    out = replaceAt(out, keys, replaced);
  }
  return out;
}

function replaceAt(value: Record<string, unknown>, keys: readonly (string | number)[], replacement: unknown): Record<string, unknown> {
  const write = (node: unknown, at: number): unknown => {
    if (at === keys.length) return replacement;
    const key = keys[at]!;
    if (Array.isArray(node)) {
      const copy = [...node];
      copy[Number(key)] = write(node[Number(key)], at + 1);
      return copy;
    }
    if (!isObject(node)) return node;
    return { ...node, [key]: write(node[String(key)], at + 1) };
  };
  return write(value, 0) as Record<string, unknown>;
}

/**
 * The inputs the slot at `keys` of `holder` passes, restricted to `members`:
 * `"outside"` when the slot passes none of them, otherwise every distinct
 * binding (none where an `{ inputs: }` location's holder is called from
 * nowhere). A member whose location reads nothing is left out of a binding; one
 * that cannot be read is the failure.
 */
export function inputBindings(
  holder: ResourceManifest,
  keys: readonly (string | number)[],
  /** The members to bind; `"all"` for every member the slot passes. */
  members: readonly string[] | "all",
  env: InputsBindingEnv,
  visiting: ReadonlySet<ResourceManifest> = new Set(),
): readonly InputsBinding[] | "outside" | InputsUnreadable {
  const passes: Record<string, unknown> = {};
  for (const slot of env.slotsAt(holder, keys)) for (const [member, value] of Object.entries(slot.passes ?? {})) passes[member] ??= value;
  const named = members === "all" ? Object.keys(passes) : members.filter((member) => Object.hasOwn(passes, member));
  if (named.length === 0) return "outside";
  let bindings: InputsBinding[] = [{ inputs: {}, through: [] }];
  for (const member of named) {
    const location = readPassesLocation(passes[member]);
    // A malformed location is the kind's own refusal; it binds nothing.
    if (!location) continue;
    const values: { value: unknown; through: readonly ResourceManifest[] }[] = [];
    if (location.kind === "relative") {
      if (location.up > keys.length) continue;
      const segments = pointerSegments(location.pointer === "" ? "/" : location.pointer) ?? [];
      const pointer = toPointer([...keys.slice(0, keys.length - location.up), ...segments]);
      const read = env.along(holder, pointer);
      if (!read.ok) return { failure: read.failure };
      const value = pointer === "" ? read.view : resolvePointer(read.view, pointer);
      if (value !== undefined) {
        const module = writingModuleAt(read.view, pointerSegments(pointer) ?? []);
        values.push({ value: bound(value, module, env), through: [] });
      }
    } else {
      if (visiting.has(holder)) continue;
      const first = pointerSegments(location.pointer)?.[0];
      const inner = new Set(visiting).add(holder);
      for (const caller of env.callersOf(holder)) {
        const outer = inputBindings(caller.manifest, caller.keys, first === undefined ? "all" : [first], env, inner);
        if (outer === "outside") continue;
        if ("failure" in outer) return outer;
        for (const binding of outer) {
          const value = location.pointer === "" ? binding.inputs : resolvePointer(binding.inputs, location.pointer);
          const module = writingModuleAt(binding.inputs, pointerSegments(location.pointer) ?? []);
          if (value !== undefined) values.push({ value: bound(value, module, env), through: [caller.manifest, ...binding.through] });
        }
      }
    }
    const next: InputsBinding[] = [];
    for (const binding of bindings) {
      if (values.length === 0) next.push(binding);
      for (const { value, through } of values) {
        next.push({ inputs: { ...binding.inputs, [member]: value }, through: through.length > 0 ? through : binding.through });
      }
    }
    bindings = next;
  }
  const seen = new Set<string>();
  return bindings.filter((binding) => {
    if (Object.keys(binding.inputs).length === 0) return false;
    // Told apart as written: no shape a binding names is followed to compare it.
    const key = JSON.stringify(writtenValueOf(binding.inputs));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
