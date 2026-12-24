import {
  callClears,
  contractDeclarer,
  ancestorChain,
  guardsContents,
  schemaDefaults,
  zonesProvided,
  type DefResolver,
  type IdempotentInput,
  type KeptConfiguration,
} from "@telorun/analyzer";
import {
  deriveContext,
  isInvokeError,
  type AttemptRecord,
  type GuardedAttempt,
  type InvokeContext,
  type ResourceDefinition,
  type ResourceManifest,
  type ZoneAttributes,
  type ZoneEntry,
} from "@telorun/sdk";
import { isEffectChain } from "./effect-scope.js";
import { ambientInvokeContext, runWithAmbientContext } from "./evaluation-context.js";

/**
 * How a call is written into the record of the attempt it runs under
 * (`InvokeContext.attempt`) — normative in `kernel/specs/invocation-contract.md`
 * §4.10. Two sorts of kind are, whatever their controller does:
 *
 *  - one MARKING codes `retryable: true`. Its call enters once its inputs passed
 *    their contract, as one that may take effect, and is taken back only where it
 *    fails with a marked code. A call carrying a value that makes it safe to
 *    repeat (`x-telo-idempotent-input`) is never entered. Either way its body runs
 *    without the record, passed or ambient, so the kind's own verdict stands for
 *    everything the body dispatched;
 *  - one holding a GUARD, a slot declaring `idempotent` and not `repeated`, called
 *    with a key that holds. What the slot dispatches is entered beneath the guard
 *    and taken back whole once the guard completed: with its own call, or, for a
 *    key recorded in an `atomic` zone, with the call that opened the outermost
 *    such zone. While the guard runs its call counts as one that may take effect.
 *
 * Bound to the instances of such kinds, and of those opening an `atomic` zone, so
 * a call of any other costs nothing.
 */
export interface AttemptedCall {
  /** As a message names it. */
  readonly kind: string;
  readonly name: string;
  readonly marked?: {
    /** The codes after which nothing took effect (`EffectiveKind.retryableCodes`). */
    readonly retryable: ReadonlySet<string>;
    /** Whether a call sent these inputs is safe to repeat. */
    clears(inputs: unknown): boolean;
  };
  readonly guard?: {
    /** Whether a repeat sent these inputs replays what the guard recorded. */
    holds(inputs: unknown): boolean;
    /** The outermost open `atomic` zone holding the guard's key, if one is; no
     *  answer for a guard recording its key elsewhere. */
    recordedIn(ctx: InvokeContext): { readonly zone?: ZoneEntry } | undefined;
  };
}

/** What the slots of a kind mean to an attempt. */
export interface AttemptSlots {
  readonly guard: boolean;
  readonly atomic: boolean;
}

const slotsOfKinds = new WeakMap<object, AttemptSlots>();

/** Read once per kind, off its registered schema. */
export function attemptSlotsOf(schema: Record<string, any>): AttemptSlots {
  let slots = slotsOfKinds.get(schema);
  if (!slots) {
    const zones = zonesProvided(schema);
    slotsOfKinds.set(schema, (slots = { guard: zones.some(guardsContents), atomic: zones.some(({ atomic }) => atomic !== undefined) }));
  }
  return slots;
}

/** One call of a kind with such slots, while it runs. */
interface OpenDispatch {
  /** What its guard dispatches under, where its key holds. */
  readonly guard?: GuardedAttempt;
  /** The guards whose key is recorded in the `atomic` zone it opened. */
  readonly recorded: GuardedAttempt[];
}

/** The record handed to a holder's body, which is what tells its slots apart from
 *  another holder's. */
const openDispatches = new WeakMap<AttemptRecord, OpenDispatch>();
const openers = new WeakMap<ZoneEntry, OpenDispatch>();

/** The record what a slot dispatches runs under, `attempt` being its holder's and
 *  `entry` the zone the slot opens. */
export function attemptInZone(attempt: AttemptRecord, entry: ZoneEntry, attributes: ZoneAttributes): AttemptRecord {
  const dispatch = openDispatches.get(attempt);
  if (!dispatch) return attempt;
  if (attributes.atomic !== undefined) openers.set(entry, dispatch);
  return dispatch.guard && guardsContents(attributes) ? dispatch.guard.record : attempt;
}

type Outcome = { readonly error?: unknown };

interface Entered {
  /** The record its body runs under; none for a marked call's. */
  readonly attempt?: AttemptRecord;
  ended(outcome: Outcome): void;
}

/** Enters the call where it runs under an attempt. */
function enterAttempt(call: AttemptedCall, inputs: unknown, current: InvokeContext | undefined): Entered | undefined {
  const attempt = current?.attempt;
  if (!attempt) return undefined;
  const { kind, name, marked, guard } = call;
  if (marked) {
    if (marked.clears(inputs)) return { ended: () => {} };
    const settle = attempt.enter({ kind, name });
    return {
      ended: (outcome) => {
        const code = isInvokeError(outcome.error) ? outcome.error.code : undefined;
        settle(code !== undefined && marked.retryable.has(code), code);
      },
    };
  }
  const holds = guard?.holds(inputs) ?? false;
  const running = holds ? attempt.enter({ kind, name }) : undefined;
  const dispatch: OpenDispatch = { ...(holds ? { guard: attempt.guard() } : {}), recorded: [] };
  const within: AttemptRecord = { enter: (each) => attempt.enter(each), guard: () => attempt.guard() };
  openDispatches.set(within, dispatch);
  return {
    attempt: within,
    ended: (outcome) => {
      running?.(true);
      if ("error" in outcome) return;
      if (dispatch.guard) {
        const recorded = guard!.recordedIn(current);
        if (!recorded) dispatch.guard.clear();
        // A zone opened outside every attempt completes after they are over.
        else if (recorded.zone) openers.get(recorded.zone)?.recorded.push(dispatch.guard);
      }
      for (const each of dispatch.recorded) each.clear();
    },
  };
}

/** Invoke a controller, its call written into the attempt it runs under. */
export async function invokeUnderAttempt(
  call: AttemptedCall,
  inputs: unknown,
  ctx: InvokeContext | undefined,
  invoke: (ctx: InvokeContext | undefined) => Promise<unknown>,
): Promise<unknown> {
  const current = ctx ?? ambientInvokeContext();
  const entered = enterAttempt(call, inputs, current);
  if (!entered) return invoke(ctx);
  const within = deriveContext(current!, { attempt: entered.attempt });
  try {
    // A caller passing no context hands the controller none.
    const produced = await runWithAmbientContext(within, () => invoke(ctx && within));
    entered.ended({});
    return produced;
  } catch (error) {
    entered.ended({ error });
    throw error;
  }
}

/** The calls of tasks that end once the chain their `run()` returned has executed. */
const pendingChains = new WeakMap<object, Entered>();

/** Run a task, its call written into the attempt it runs under: one returning an
 *  effect chain has run once that chain has executed ({@link executeUnderAttempt}). */
export async function runUnderAttempt(
  call: AttemptedCall,
  inputs: unknown,
  ctx: InvokeContext | undefined,
  run: (ctx: InvokeContext | undefined) => unknown,
): Promise<unknown> {
  const current = ctx ?? ambientInvokeContext();
  const entered = enterAttempt(call, inputs, current);
  if (!entered) return run(ctx);
  const within = deriveContext(current!, { attempt: entered.attempt });
  try {
    const returned = await runWithAmbientContext(within, () => run(ctx && within));
    if (isEffectChain(returned)) pendingChains.set(returned, entered);
    else entered.ended({});
    return returned;
  } catch (error) {
    entered.ended({ error });
    throw error;
  }
}

/** Execute what a `run()` returned, ending the call of the task that returned it. */
export async function executeUnderAttempt(returned: unknown, execute: () => Promise<void>): Promise<void> {
  const entered = returned !== null && typeof returned === "object" ? pendingChains.get(returned) : undefined;
  if (!entered) return execute();
  const ambient = ambientInvokeContext();
  try {
    await (ambient ? runWithAmbientContext(deriveContext(ambient, { attempt: entered.attempt }), execute) : execute());
    entered.ended({});
  } catch (error) {
    entered.ended({ error });
    throw error;
  }
}

/** The configuration a resource's kind received at one level of its `extends`
 *  chain: the declared resource's, then what each `base:` mapping built. */
export interface ConfigurationLevel {
  readonly definition: ResourceDefinition;
  readonly configuration: ResourceManifest;
}

/** The controller registry keeps a definition as written, the analysis one a copy. */
const sameKind = (one: ResourceDefinition, other: ResourceDefinition): boolean =>
  one.metadata.name === other.metadata.name && one.metadata.module === other.metadata.module;

/** Whether a call is safe to repeat, read off what it sends and, for a member it
 *  leaves out, off the configuration the kind declaring the input contract
 *  received — as the repeat check reads it. */
export function clearingReader(args: {
  readonly marks: () => readonly IdempotentInput[];
  /** Outermost first. */
  readonly levels: readonly ConfigurationLevel[];
  readonly resolveDef: DefResolver;
  readonly schemaOf: (definition: ResourceDefinition) => Record<string, any> | undefined;
  readonly external: (ref: string) => Record<string, any> | undefined;
}): (inputs: unknown) => boolean {
  let kept: { readonly found: KeptConfiguration | undefined } | undefined;
  const keptConfiguration = (): KeptConfiguration | undefined => {
    const declarer = contractDeclarer(args.levels[0]?.definition, args.resolveDef, "inputType");
    if (!declarer) return undefined;
    for (const { definition, configuration } of args.levels) {
      const chain = [definition, ...ancestorChain(definition, args.resolveDef)];
      const mapper = chain.findIndex((each) => (each as { base?: unknown }).base != null);
      const at = chain.findIndex((each) => sameKind(each, declarer));
      if (at < 0 || (mapper >= 0 && at > mapper)) continue;
      const defaults = chain
        .slice(0, at + 1)
        .flatMap((each) => args.schemaOf(each) ?? [])
        .map((schema) => schemaDefaults(schema, { external: args.external }));
      return { configuration, defaults };
    }
    return undefined;
  };
  return (inputs) => callClears(args.marks(), inputs, () => (kept ??= { found: keptConfiguration() }).found);
}
