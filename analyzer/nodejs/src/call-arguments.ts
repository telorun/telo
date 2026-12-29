/**
 * Which inputs a call writes, read off what the call goes through: a step's
 * `inputs`, or the slot holding the target — the argument map its `x-telo-ref`
 * `inputs:` pointer names (the `default:` its property declares where none is
 * written), the members the holder passes itself (`inputType`, `passes`) and
 * those a sibling's `outputTo` fills. An input is written wherever its member
 * is there, whatever it holds. A map that is no literal object, a slot naming
 * no map whose holder composes the call in code, and what a holder completes
 * at run time (`completedWhen`, `restInputs: data`) are not read: any input may
 * be written there.
 *
 * One reading, generic over how a value holds: over one configuration and over
 * every configuration at once. It names no kind. Browser-safe.
 */
import { isCompiledValue } from "@telorun/sdk";
import { isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import { readArgumentMapDefault } from "./argument-map-default.js";
import type { LoopLogic } from "./dependency-graph.js";
import { enclosingDefault, enclosingProperty, feedingSlots, type FedMember, type ReachRef } from "./reach-sites.js";
import type { ReadKeys } from "./read-place.js";
import type { RefFieldEntry } from "./reference-field-map.js";
import { isWildcard, reachOfSchema, type Pattern } from "./reference-reach.js";
import { holderInputNames } from "./ref-slot.js";
import { pointerSegments } from "./text-slot.js";

/** What a call sends, by what says so; every place is read from the object
 *  enclosing the slot, or the step. */
export interface CallArguments {
  /** The inputs the holder passes itself. */
  readonly passed: readonly string[];
  /** The inputs a sibling's output fills where that sibling holds a value. */
  readonly fed: readonly FedMember[];
  /** The author's argument map, and the inputs sent where none is written —
   *  absent where nothing says which. */
  readonly map?: { readonly keys: readonly string[]; readonly omitted?: readonly string[] };
  /** The sibling under which the target obtains what the map leaves unbound,
   *  and what its absence reads as. */
  readonly completed?: { readonly keys: readonly string[]; readonly omitted: unknown };
  /** Nothing written bounds what the call sends. */
  readonly open: boolean;
}

/** A step's: its `inputs`, `{}` where it writes none. */
export const STEP_ARGUMENTS: CallArguments = { passed: [], fed: [], map: { keys: ["inputs"], omitted: [] }, open: false };

/** A reference slot's, every branch declaring a slot at the site counted. */
export function slotArguments(refs: readonly ReachRef[]): CallArguments {
  const passed = new Set<string>();
  const fed: FedMember[] = [];
  let map: CallArguments["map"];
  let completed: CallArguments["completed"];
  let declared = false;
  let open = false;
  for (const ref of refs) {
    const { slot } = ref;
    if (slot.inputType || slot.passes) declared = true;
    for (const name of holderInputNames(slot)) passed.add(name);
    fed.push(...feedingSlots(ref));
    if (slot.restInputs === "data") open = true;
    const inputs = slot.inputs === undefined ? undefined : pointerSegments(slot.inputs);
    if (inputs && !map) {
      const property = enclosingProperty(ref, slot.inputs!);
      const reading = property && readArgumentMapDefault(property);
      // A holder passing arguments of its own calls with only those where the
      // author writes no map and its property declares no default.
      const omitted =
        reading && "default" in reading ? Object.keys(reading.default) : slot.inputType || slot.passes ? [] : undefined;
      map = { keys: inputs, ...(omitted ? { omitted } : {}) };
    }
    const completedWhen = slot.completedWhen === undefined ? undefined : pointerSegments(slot.completedWhen);
    if (completedWhen && !completed) completed = { keys: completedWhen, omitted: enclosingDefault(ref, slot.completedWhen!) };
  }
  return {
    passed: [...passed],
    fed,
    ...(map ? { map } : {}),
    ...(completed ? { completed } : {}),
    open: open || (!map && !declared),
  };
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  !isTaggedSentinel(value) &&
  !isRefSentinel(value) &&
  !isCompiledValue(value);

/** Where a call writes each input: `readAt` answers each way the value at a
 *  place beneath the object the arguments are read from is written,
 *  `undefined` where nothing is. */
export function writtenInputs<T>(
  args: CallArguments,
  logic: LoopLogic<T>,
  readAt: (keys: readonly string[]) => readonly { readonly value: unknown; readonly held: T }[],
): (input: string) => T {
  const where = (keys: readonly string[], holds: (value: unknown) => boolean): T =>
    readAt(keys).reduce((all, way) => (holds(way.value) ? logic.or(all, way.held) : all), logic.FALSE);
  if (args.open) return () => logic.TRUE;
  let any = logic.FALSE;
  if (args.completed) {
    const { keys, omitted } = args.completed;
    any = where(keys, (value) => (value === undefined ? omitted !== undefined && omitted !== false : value !== false));
  }
  const { map } = args;
  let mapped = logic.FALSE;
  let absent = logic.FALSE;
  if (map) {
    mapped = where(map.keys, isMap);
    absent = where(map.keys, (value) => value === undefined);
    any = logic.or(any, where(map.keys, (value) => value !== undefined && !isMap(value)));
    if (!map.omitted) any = logic.or(any, absent);
  }
  return (input) => {
    if (args.passed.includes(input)) return logic.TRUE;
    let written = any;
    if (map) {
      if (map.omitted?.includes(input)) written = logic.or(written, absent);
      if (!logic.isFalse(mapped)) {
        written = logic.or(written, logic.and(mapped, where([...map.keys, input], (value) => value !== undefined)));
      }
    }
    for (const { member, from } of args.fed) {
      if (member === input) written = logic.or(written, where([from], (value) => value !== undefined && value !== null));
    }
    return written;
  };
}

/** The keys of the object enclosing a slot at `keys`: its parent, past the
 *  indexes of a list of references. */
export function enclosingObject(keys: ReadKeys): ReadKeys {
  let end = keys.length;
  while (end > 0 && typeof keys[end - 1] === "number") end--;
  return keys.slice(0, Math.max(0, end - 1));
}

/** The places {@link writtenInputs} reads for every reference slot `schema`
 *  declares: each a run of fixed property names from its root, ending at the
 *  list or map holding the slot, every member below it being read. */
export function argumentPlaces(schema: Record<string, any> | undefined): ReadKeys[] {
  if (!schema) return [];
  const out: ReadKeys[] = [];
  for (const { pattern, refs } of reachOfSchema(schema).paths.values()) {
    const wildcard = pattern.findIndex((segment) => typeof segment !== "string");
    const fixed = pattern.slice(0, wildcard < 0 ? pattern.length - 1 : wildcard) as string[];
    for (const segments of refs.flatMap(argumentPointers)) out.push(wildcard < 0 ? [...fixed, ...segments] : fixed);
  }
  return out;
}

/** The places {@link writtenInputs} reads for the slot at `at` of a value of
 *  `schema` — the whole object enclosing it, where no slot is found there. */
export function argumentPlacesAt(schema: Record<string, any> | undefined, at: ReadKeys): ReadKeys[] {
  const holder = enclosingObject(at);
  const beside = [...(schema ? reachOfSchema(schema).paths.values() : [])].filter(
    ({ pattern, refs }) => {
      const enclosing = enclosingPattern(pattern);
      return refs.length > 0 && enclosing.length === holder.length && enclosing.every((segment, i) => typeof segment !== "string" || segment === holder[i]);
    },
  );
  const own = beside.filter(({ pattern }) => pattern[holder.length] === at[holder.length]);
  if (own.length === 0) return [holder];
  return [
    ...own.flatMap(({ refs }) => refs.flatMap(argumentPointers)).map((segments) => [...holder, ...segments]),
    // A sibling whose output fills a member.
    ...beside
      .filter(({ pattern, refs }) => typeof pattern[holder.length] === "string" && refs.some((entry) => entry.outputTo !== undefined))
      .map(({ pattern }) => [...holder, pattern[holder.length] as string]),
  ];
}

const argumentPointers = ({ inputs, completedWhen }: RefFieldEntry): string[][] =>
  [inputs, completedWhen].flatMap((pointer) => {
    const segments = pointer === undefined ? undefined : pointerSegments(pointer);
    return segments ? [segments] : [];
  });

/** The pattern of the object enclosing a slot, as {@link enclosingObject} reads
 *  a slot's keys. */
function enclosingPattern(pattern: Pattern): Pattern {
  let end = pattern.length;
  while (end > 0 && isWildcard(pattern[end - 1]!, "[]")) end--;
  return pattern.slice(0, Math.max(0, end - 1));
}
