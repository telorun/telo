/**
 * WHAT CALLS THE ENTRY A KIND HANDS ITS OWN CALL TO: the template body whose
 * `invoke:` names it, or the `base:` mapping that builds it. Nothing in the body
 * references such an entry, so its placement is the call itself — which
 * withholds in it, and in everything beneath it, what the kind withholds, and
 * the inputs the template's `inputs:` leaves out. No other root travels in: what
 * a consumer binds never enters what the body wrote.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import { bindingExistsAt } from "./context-eval.js";
import { CONTEXT_FROM_REFERRER } from "./context-from-referrer.js";
import { CONTEXT_REF_FROM } from "./context-ref-from.js";
import { withheldReason } from "./context-withheld.js";
import { isAlternatives, type BodyDispatch, type ChoiceDecider } from "./conditioned-expansion.js";
import type { CelEvalMode } from "./eval-mode.js";
import { MAPPING_ROOT, mappingPlaceOf } from "./extends-resolution.js";
import { TRUE, type Condition, type ConditionSpace } from "./presence-condition.js";
import { dispatchTargetOf } from "./template-body.js";

type Schema = Record<string, any>;

/** What a kind hands the entry it is called through. */
export interface EntryCall {
  /** The definition whose body, or `base:` mapping, writes the entry. */
  readonly definition: ResourceDefinition;
  /** The members the body's `inputs:` hands it; absent where what the kind was
   *  called with is handed on, or an expression builds it whole. */
  readonly given?: ReadonlySet<string>;
}

/** The members `inputs`, a body's `inputs:` at one configuration, hands on. */
export function givenInputs(inputs: unknown): ReadonlySet<string> | undefined {
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs) || isTaggedSentinel(inputs)) return undefined;
  if ((inputs as { __compiled?: unknown }).__compiled) return undefined;
  return new Set(Object.keys(inputs));
}

/** The call handing `entry` of the body or mapping of `definition` what
 *  `definition` was called with, or undefined for an entry it is not called
 *  through. */
export function entryCallOf(definition: ResourceManifest, entry: ResourceManifest): EntryCall | undefined {
  const writer = definition as unknown as ResourceDefinition;
  const place = mappingPlaceOf(entry);
  if (place !== undefined) return place === MAPPING_ROOT ? { definition: writer } : undefined;
  if (dispatchTargetOf(definition as Record<string, any>, "invoke")?.name !== entry.metadata?.name) return undefined;
  const given = givenInputs((definition as { inputs?: unknown }).inputs);
  return { definition: writer, ...(given ? { given } : {}) };
}

/** A view's {@link EntryCall} over every configuration: where the body calls the
 *  entry, and what it hands it, a choice in either an option node. */
export interface HeldEntryCall {
  readonly definition: ResourceDefinition;
  /** Each `invoke:` naming the entry; none for what a mapping builds, which is
   *  called wherever it is. */
  readonly dispatches?: readonly BodyDispatch[];
  /** The body's `inputs:` as its consumer expands it. */
  readonly inputs?: unknown;
}

/** `held` as `decide` reads it: the call the entry is made by there, or none. */
export function entryCallBy(held: HeldEntryCall | undefined, decide: ChoiceDecider): EntryCall | undefined {
  if (!held || (held.dispatches && !held.dispatches.some(({ holding }) => decide.taken(holding)))) return undefined;
  const settled = (value: unknown): unknown => {
    let at = value;
    while (isAlternatives(at)) {
      const option = at.options.find((each) => decide.taken(each));
      at = option?.present ? option.value : undefined;
    }
    return at;
  };
  const inputs = settled(held.inputs);
  const given = givenInputs(inputs);
  if (!given) return { definition: held.definition };
  return { definition: held.definition, given: new Set([...given].filter((name) => settled((inputs as Schema)[name]) !== undefined)) };
}

/**
 * Whether anything ever calls a body entry: a body may write one it neither
 * dispatches nor places in another it calls — what a choice of it left out —
 * and such an entry places nothing it holds. `callersOf` is the entry's
 * holder where the body dispatches it and each entry referencing it, or
 * `called` for one whose caller stands outside a body, or whose kind is not
 * entered by a call.
 */
export function reachesCall<View>(view: View, callersOf: (view: View) => readonly View[] | "called"): boolean {
  const met = new Set([view]);
  for (const each of met) {
    const callers = callersOf(each);
    if (callers === "called") return true;
    for (const caller of callers) met.add(caller);
  }
  return false;
}

/** What `held` is at a witness, as a class of it: the call as `decide` reads it,
 *  and the condition it is that. */
export function entryCallClass(
  held: HeldEntryCall | undefined,
  decide: ChoiceDecider,
  space: ConditionSpace,
): { readonly given: readonly string[] | null | undefined; readonly condition: Condition } | undefined {
  if (!held) return undefined;
  let condition = TRUE;
  const reading: ChoiceDecider = {
    taken: (element) => {
      const taken = decide.taken(element);
      condition = space.and(condition, taken ? element.condition : space.not(element.condition));
      return taken;
    },
  };
  const call = entryCallBy(held, reading);
  return { given: call && (call.given ? [...call.given].sort() : null), condition };
}

/** What the schema root of a kind says of the root `name` at `mode`, its own
 *  binding first: withheld there and why, bound there, or nothing. A binding
 *  something else types is no reason. */
export function rootContextSays(context: Schema | undefined, name: string, mode: CelEvalMode | undefined): { readonly withheld: string } | "bound" | undefined {
  const binding = context?.properties?.[name];
  if (!binding || typeof binding !== "object" || !bindingExistsAt(binding, mode)) return undefined;
  const reason = CONTEXT_FROM_REFERRER in binding || CONTEXT_REF_FROM in binding ? undefined : withheldReason(binding);
  return reason === undefined ? "bound" : { withheld: reason };
}
