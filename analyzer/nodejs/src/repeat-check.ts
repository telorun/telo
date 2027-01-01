/**
 * The repeat check: a call that is not safe to repeat, inside anything that
 * repeats it.
 *
 * A kind says it is unsafe with `x-telo-violates-zone: { repeated: <reason> }`,
 * read as the union along `extends`. Two sorts of region repeat what is inside:
 *
 *  - a RETRY, which repeats a call after it failed — a step's own retry field,
 *    the invoked resource's own (or, where it writes none, the same field of a
 *    resource it depends on), and a policy a kind ties to a slot
 *    (`x-telo-retry-for`). Any budget but a literal `0` counts;
 *  - a RE-RUN, which repeats a call after it may have completed — a slot whose
 *    zone provision declares `repeated`.
 *
 * The walk goes down from each region along `call` edges, as every zone walk
 * does, carrying the arguments each call is written with. A nested slot
 * declaring `idempotent` and not `repeated` — a guard — ends a re-run for what
 * it contains when its holder's call is cleared by the holder's own marks, or
 * the holder has none. It never ends a retry, which fires after a failure, and a
 * failed guard body may run again; the retry is looked through it.
 *
 * A retry whose loop stops once an attempt may have taken effect — a step's own
 * always, any other where its field declares `honorsRetryable` — is accepted
 * over a kind marking codes after which nothing took effect
 * (`retryable-codes.ts`), where the call is the retried dispatch itself, or sits
 * at any depth in a guard whose key clears it: a guard that completed is
 * replayed, and one that failed passes its body's verdict on. Unguarded inside a
 * larger whole, the retry would silently end at the call, whatever follows it. A
 * guard recording its key in an `atomic` zone completes with the outermost such
 * zone, so it holds a call where that zone is opened inside what is retried. The
 * runtime reads the value a call sends, so of the call's own marks only a key
 * that changes between attempts is still refused.
 *
 * A call its kind's marks or codes clear speaks for its whole template body,
 * which the region then ends at.
 *
 * A call is judged where its arguments are written: a step, a slot naming its
 * argument map, a template body's `inputs:`; a bare entry of a boot list, and one
 * a template body runs or starts, is written with `{}`, which it is entered
 * with. A holder that hands its caller's
 * arguments on — a template body with no `inputs:`, a member of its contract
 * typed by its slot's target (`x-telo-value-schema-from: /<slot>/inputType`) —
 * leaves the call written at the outer site. A slot naming no argument map, whose
 * holder composes the call in code, is walked and not judged. A callee's own
 * retry lies inside the callee, so it is judged at every such place but a
 * detached one, a trigger's included, which no region around the holder reaches.
 *
 * A call clears when some member marked `x-telo-idempotent-input` holds a stable
 * value: the call's own, else its contract's `default:`, else what the resource
 * holds where the mark's `defaultAt` says, the places as written before what a
 * schema fills any of them with. What is stable depends on the region and on where the value is written
 * (see {@link Reread}). A body re-run from a record (a slot declaring `replayed`)
 * reads back what its own steps were called with, until the walk enters a slot
 * run as one unit or as a run of its own (see {@link Lapse}): beneath it, and
 * wherever a value is written outside a step, a re-run evaluates it again.
 * Whatever cannot be decided clears nothing.
 *
 * One algorithm, generic over how the graph holds: over one configuration
 * (`validate-repeats.ts`) and over every configuration at once
 * (`zone-region-findings.ts`). It names no kind. Browser-safe.
 */
import { admitsNull, type CelType } from "@telorun/cel";
import { isCompiledValue, type ResourceDefinition, type ResourceManifest, type ZoneAttributes } from "@telorun/sdk";
import { celExpressionsOf, INDEX_SEGMENT, isExpansionSentinel, isTaggedSentinel, plainChainOf } from "@telorun/templating";
import type { CallGraphEdge, ResourceGraphNode, StepGraphNode } from "./call-graph.js";
import type { CallableFlags } from "./callable-flags.js";
import { accessChains, moduleCallsInSource } from "./cel-access-chains.js";
import type { LoopLogic } from "./dependency-graph.js";
import { ancestorChain, contractDeclarer, kindRole } from "./extends-resolution.js";
import { atomicRequirements, guardsContents } from "./guard-slots.js";
import { idempotentContractOf, type IdempotentInput } from "./idempotent-input.js";
import { contractOfItsOwn, filledAt, markAccepts } from "./repeat-clearing.js";
import type { requirementSlotsOf } from "./resolve-zone-requirements.js";
import { retryableCodes } from "./retryable-codes.js";
import { propertySchemas, resolveLocalRef } from "./manifest-navigation.js";
import { isTriggerUse } from "./ref-slot.js";
import { patternKey, patternText, reachOfSchema, samePattern, type Pattern } from "./reference-reach.js";
import { clauseOf, repeatMessage, type Lapse, type RepeatFix, type RepeatNote, type RepeatWording, type RetryBarrier, type Unrecorded } from "./repeat-messages.js";
import { extendsZone, providingSlots } from "./resolve-zone-containment.js";
import {
  COMPUTED_BUDGET,
  retryBudgetsInForce,
  retryFieldsIn,
  retryStatementOf,
  type RetryBudget,
  type RetryField,
  type RetryStatement,
} from "./retry-budget.js";
import { retryForFields, retryForSites, retryForTargetField, type RetryFor } from "./retry-for-slot.js";
import { isStartSlot } from "./role-roster.js";
import { collectProperties, type ExternalSchemaResolver } from "./schema-compat.js";
import { schemaDefaults } from "./schema-defaults.js";
import { isStepSlot } from "./step-slot.js";
import { templateRunnerOf } from "./template-forward.js";
import { pointerSegments } from "./text-slot.js";
import { impureCalls } from "./validate-durable-regions.js";
import { observedStateRead } from "./validate-observed-state.js";
import { readValueSchemaLocations } from "./value-schema-slot.js";
import { registeredKinds, type DefinitionLookup } from "./zone-kinds.js";
import { kindViolations, readProvidesZone, readZoneEnlists } from "./zone-slot.js";

type Keys = readonly (string | number)[];
type Schema = Record<string, any>;

/** A node of the graph, as either driver holds it. */
export interface RepeatNode {
  readonly id: string;
  readonly node: ResourceGraphNode | StepGraphNode;
}

/** An edge of the graph, as either driver holds it. */
export interface RepeatEdge {
  readonly edge: CallGraphEdge;
}

/** Where an expression is written: beneath a node of the graph, or in the
 *  kind document whose body or mapping holds it. */
export type RepeatSource = { readonly node: RepeatNode } | { readonly document: ResourceManifest };

/** What the site judgement recorded for one expression. */
export interface RepeatFacts {
  readonly checkedType?: CelType;
  /** The schema of the value a plain chain names. */
  readonly produced?: Schema;
  readonly timeVarying?: boolean;
}

/** How a graph holds, and what is written in it. */
export interface RepeatWorld<T> {
  readonly logic: LoopLogic<T>;
  /** Every resource node, in graph order. */
  readonly resources: readonly RepeatNode[];
  node(id: string): RepeatNode | undefined;
  at(node: RepeatNode): T;
  stepsOf(id: string): readonly RepeatNode[];
  /** The resource whose body declares a step. */
  ownerOf(step: RepeatNode): RepeatNode;
  edgesFrom(id: string): readonly RepeatEdge[];
  targets(edge: RepeatEdge): readonly { readonly to: string | undefined; readonly held: T }[];
  /** The value a node stands for, as written: the resource, or the step. */
  valueOf(node: RepeatNode): unknown;
  /** Where an edge's reference is written, beneath the node it leaves. */
  keysOf(edge: RepeatEdge): Keys;
  /** Where a step is written, beneath the resource declaring it. */
  placeOf(step: RepeatNode): Keys;
  /** Each way `value` is written where `held` holds: its own choices taken, any
   *  inside it left as written, `undefined` where nothing is. */
  open(value: unknown, held: T): readonly { readonly value: unknown; readonly held: T }[];
  /** What the expression at `keys` of `source` was typed as, by class of
   *  configuration within `held`. */
  facts(source: RepeatSource, keys: Keys, held: T): readonly { readonly held: T; readonly facts: readonly RepeatFacts[] }[];
  /** `held` split by what `render` reads of the module-call flags. */
  flagParts<V>(
    held: T,
    render: (flags: (caller: ResourceManifest, qualified: string) => CallableFlags | undefined) => V,
  ): readonly { readonly held: T; readonly value: V }[];
}

/** What the check asks of the kinds and modules it reads. */
export interface RepeatScope {
  readonly resolveDef: DefinitionLookup;
  /** A definition's author schema along `extends`. */
  schemaOf(definition: ResourceDefinition): Schema | undefined;
  /** A definition's declared input contract, named shapes read. */
  contractOf(definition: ResourceDefinition): Schema | undefined;
  readonly external?: ExternalSchemaResolver;
  moduleCallNamesOf(manifest: ResourceManifest): ReadonlySet<string>;
  /** Whether a declaration is one of the entry's own modules. */
  owned(manifest: ResourceManifest): boolean;
  /** The definition whose body wrote what a forward view holds at `keys`; none
   *  for a value its consumer forwarded, and for any other declaration. */
  bodyWriterOf(node: RepeatNode, keys: Keys): ResourceManifest | undefined;
}

/** One finding: a call refused in the configurations `held` holds. */
export interface RepeatFinding<T> {
  readonly held: T;
  /** The resource it is reported at, and where beneath it. */
  readonly node: string;
  readonly keys?: Keys;
  message(wording: RepeatWording): string;
}

/** A value no manifest text states: an expression decides an ancestor of it. */
const COMPUTED: unique symbol = Symbol("telo.analyzer.repeat.computed");

interface Way<T> {
  readonly value: unknown;
  readonly held: T;
  /** For a value read beneath another and not there: how many of the keys lead
   *  to an object that is — negative where they lead to something else. */
  readonly reached?: number;
}

/** Whether a re-run from a record reads back what is evaluated here: `"kept"`, or
 *  what the walk entered that ended it. */
type RecordState = "kept" | Lapse;

/** What a repeat does with a value it sends again. */
interface Reread {
  /** Whether its expression is evaluated again, so a nondeterministic call, the
   *  clock and an observed state each yield another value. */
  readonly evaluates: boolean;
  /** Whether an earlier step's result is produced again too. */
  readonly steps: boolean;
  /** Why the region's record does not hold it. */
  readonly unrecorded?: Unrecorded;
}

/** Sent again as it was: only null is unstable. */
const SENT_AGAIN: Reread = { evaluates: false, steps: false };
const COMPUTED_AGAIN: Reread = { evaluates: true, steps: true };

/** The arguments a call is written with. */
interface Args<T> {
  readonly source: RepeatSource;
  /** The argument map, beneath the source. */
  readonly keys: Keys;
  readonly ways: readonly Way<T>[];
  /** The graph node the call leaves, and where its reference is written. */
  readonly from: RepeatNode;
  readonly at: Keys;
  /** True where the entry is started with nothing, and no manifest can write
   *  an argument beside it. */
  readonly bare?: true;
  /** The body entry it is made to, for a call a template body writes. */
  readonly entry?: string;
  /** Whether a record covers the place they are written; none in a region that
   *  keeps no record. */
  readonly record?: RecordState;
}

/** A guard a call sits inside, and why it ended no re-run. */
interface Crossed {
  readonly holder: string;
  readonly notes: readonly RepeatNote[];
}

interface Item<T> {
  readonly node: RepeatNode;
  readonly args?: Args<T>;
  readonly held: T;
  readonly guards: readonly Crossed[];
  readonly record?: RecordState;
  /** Why a retry covers no call reached here by the codes its kind marks; none
   *  where the call is the retried dispatch, or sits in a guard that holds. */
  readonly barrier?: RetryBarrier;
  /** Whether a guard that holds a retried call is around it. */
  readonly guarded?: true;
  /** The `atomic` zones opened on the way from what is retried, outermost first. */
  readonly zones?: readonly AtomicZone<T>[];
}

/** An `atomic` zone one resource opens at a slot. */
interface AtomicZone<T> extends ZoneSlot {
  readonly holder: RepeatNode;
  readonly held?: T;
  /** What the zone is keyed on: a pointer from the holder's root. */
  readonly key?: string;
  readonly attributes: ZoneAttributes;
}

/** Where a retry's loop stops once an attempt may have taken effect. */
interface Honoring<T> {
  /** Nowhere, for a field that does not declare it. */
  readonly held: T;
  /** The field that withdraws it where it is written. */
  readonly unless?: string;
  readonly undeclared?: true;
}

/** Something that repeats what is inside it. */
interface Region<T> {
  readonly retry: boolean;
  readonly sentence: (wording: RepeatWording) => string;
  /** What repeats, for a retry: the subject of its {@link sentence}. */
  readonly repeater?: (wording: RepeatWording) => string;
  readonly honors?: Honoring<T>;
  /** How the repeat is removed. */
  readonly fix: RepeatFix;
  /** Where it is declared: the resource, and beneath it. */
  readonly source: { readonly node: string; readonly keys: Keys };
  /** What a repeat does with a value written at `args`. A step's own retry sends
   *  the inputs it evaluated once, and a resource's own retry the call it was
   *  handed. */
  rereads(args: Args<T>): Reread;
  /** The node whose calls are repeated. */
  readonly within: string;
  readonly entries: readonly Item<T>[];
}

/** One region a call is refused in. */
interface Refusal<T> {
  readonly region: Region<T>;
  readonly held: T;
  readonly notes: readonly RepeatNote[];
  readonly guards: readonly Crossed[];
  /** Why the codes the kind marks do not clear the retry, for a kind marking any. */
  readonly barrier?: RetryBarrier;
  /** The marked member that failed, where one written at the call did. */
  readonly member?: { readonly keys: Keys; readonly rank: number };
}

/** A slot a kind provides a zone at. */
interface ZoneSlot {
  readonly slot: Pattern;
  readonly steps: boolean;
}

/** The attributes of a slot whose contents a re-run runs again as a whole. */
const LAPSING: readonly Lapse["attribute"][] = ["replayed", "atomic", "idempotent"];

interface KindFacts {
  readonly definition: ResourceDefinition | undefined;
  readonly schema: Schema;
  /** Why the kind is not safe to repeat. */
  readonly hazard?: string;
  readonly contract?: Schema;
  readonly marks: readonly IdempotentInput[];
  /** Whether its contract marks a member, or names a shape nothing reads: a
   *  holder with no key of its own always replays. */
  readonly keyed: boolean;
  /** The codes after which nothing took effect. */
  readonly retryable: readonly string[];
  /** The `atomic` zone of its caller's it records its key in. */
  readonly joins: ReturnType<typeof requirementSlotsOf>;
  readonly atomics: readonly Omit<AtomicZone<never>, "holder">[];
  /** The contract member each slot's target is handed as its arguments. */
  readonly forwards: ReadonlyMap<string, string>;
  readonly guards: readonly ZoneSlot[];
  /** The slots whose contents no record of a region around them covers. */
  readonly lapses: readonly (ZoneSlot & { readonly attribute: Lapse["attribute"] })[];
  readonly template?: ResourceDefinition;
}

/** Every call the regions of the graph refuse. */
export function repeatFindings<T>(world: RepeatWorld<T>, scope: RepeatScope): RepeatFinding<T>[] {
  const L = world.logic;
  const resolver = registeredKinds(scope.resolveDef);
  const manifestOf = (node: RepeatNode): ResourceManifest => (node.node as ResourceGraphNode).manifest;
  const moduleOf = (manifest: ResourceManifest) => (manifest.metadata as { module?: string } | undefined)?.module;
  const resourceOf = (node: RepeatNode): RepeatNode => (node.node.type === "step" ? world.ownerOf(node) : node);

  /** Where a node is written beneath the resource declaring it. */
  const placeIn = (node: RepeatNode): Keys => (node.node.type === "step" ? world.placeOf(node) : []);

  // -------------------------------------------------------------------------
  // Kinds
  // -------------------------------------------------------------------------

  const kinds = new Map<ResourceDefinition | undefined, KindFacts>();
  const kindsOfNodes = new Map<ResourceGraphNode, KindFacts>();
  const kindOf = (node: RepeatNode): KindFacts => {
    const resource = node.node as ResourceGraphNode;
    let facts = kindsOfNodes.get(resource);
    if (!facts) {
      const definition = scope.resolveDef(resource.kind, moduleOf(resource.manifest), resource);
      facts = kinds.get(definition) ?? readKind(definition);
      kinds.set(definition, facts);
      // A contract the resource writes itself replaces the one the marks are on.
      if (contractOfItsOwn(resource.manifest) && facts.marks.length > 0) facts = { ...facts, marks: [] };
      kindsOfNodes.set(resource, facts);
    }
    return facts;
  };

  function readKind(definition: ResourceDefinition | undefined): KindFacts {
    if (!definition) return { definition, schema: {}, marks: [], keyed: false, retryable: [], joins: [], atomics: [], forwards: new Map(), guards: [], lapses: [] };
    const schema = scope.schemaOf(definition) ?? {};
    const contract = scope.contractOf(definition);
    const { inputs: marks, whole } = idempotentContractOf(contract, scope.external);
    const hazard = kindViolations(definition, resolver).repeated;
    const forwards = new Map<string, string>();
    for (const [member, node] of Object.entries(contract ? collectProperties(contract) : {})) {
      for (const location of readValueSchemaLocations((node as Schema)?.["x-telo-value-schema-from"]) ?? []) {
        if ("invalid" in location || location.member || location.when || location.segments[location.segments.length - 1] !== "inputType") continue;
        forwards.set(location.segments.slice(0, -1).join("."), member);
      }
    }
    const zones = providingSlots(schema).map(([slot, node]) => ({
      slot,
      steps: isStepSlot(node),
      attributes: {},
      ...readProvidesZone(node),
    }));
    const guards = zones.filter(({ attributes }) => guardsContents(attributes));
    const lapses = zones.flatMap(({ slot, steps, attributes }) => {
      const attribute = LAPSING.find((name) => attributes[name] !== undefined);
      return attribute ? [{ slot, steps, attribute }] : [];
    });
    const runner = templateRunnerOf(definition, resolver) as (ResourceDefinition & Record<string, unknown>) | undefined;
    const template = runner && ["invoke", "run", "provide", "targets"].some((slot) => runner[slot] !== undefined) ? runner : undefined;
    return {
      definition,
      schema,
      marks,
      keyed: marks.length > 0 || !whole || (!contract && contractDeclarer(definition, resolver, "inputType") !== undefined),
      retryable: hazard === undefined ? [] : retryableCodes(definition, resolver),
      joins: guards.length > 0 ? atomicRequirements(schema, schemaOfKind) : [],
      atomics: zones.filter(({ attributes }) => attributes.atomic !== undefined),
      forwards,
      guards,
      lapses,
      ...(hazard !== undefined ? { hazard } : {}),
      ...(contract ? { contract } : {}),
      ...(template ? { template } : {}),
    };
  }

  function schemaOfKind(kind: string): Schema | undefined {
    const definition = resolver(kind);
    return definition && scope.schemaOf(definition);
  }

  /** Whether what a node is called with decides anything beneath it. */
  const readsCall = (facts: KindFacts): boolean =>
    facts.hazard !== undefined || facts.forwards.size > 0 || facts.guards.length > 0 || facts.template !== undefined;

  // -------------------------------------------------------------------------
  // What is written
  // -------------------------------------------------------------------------

  /** Each way the value at `keys` beneath `value` is written; `undefined` where
   *  nothing is, {@link COMPUTED} beneath an expression. */
  function waysAt(value: unknown, keys: Keys, held: T): Way<T>[] {
    let ways: Way<T>[] = [...world.open(value, held)];
    keys.forEach((key, depth) => {
      ways = ways.flatMap((way): Way<T>[] => {
        if (way.value === COMPUTED || isExpression(way.value)) return [{ value: COMPUTED, held: way.held }];
        if (way.value === undefined) return [way];
        if (way.value === null || typeof way.value !== "object") return [{ value: undefined, held: way.held, reached: -depth }];
        return world
          .open((way.value as Record<string | number, unknown>)[key], way.held)
          .map((at) => (at.value === undefined ? { ...at, reached: depth } : at));
      });
    });
    return ways.filter((way) => !L.isFalse(way.held));
  }

  /** What the schema fills at `keys` of a resource leaving it out, the first
   *  `reached` of them leading to an object it writes ({@link Way.reached}) and
   *  an absent object on the way read as an empty one — or, `asHeld`, as absent. */
  function defaultAt(schema: Schema, keys: Keys, reached = 0, asHeld = false): unknown {
    return filledAt(schemaDefaults(schema, scope.external ? { external: scope.external } : {}), keys, reached, asHeld);
  }

  /** A value of a resource's configuration, and where it is written. */
  interface Configured extends Way<T> {
    readonly source?: RepeatSource;
    readonly keys: Keys;
    /** True for what the schema of the kind reading it fills, nothing being
     *  written; what a `base:` mapping hands on is written. */
    readonly filled?: true;
  }

  /** The configuration of `node` at `keys`, as the kind `depth` levels up its
   *  `extends` chain reads it: through each `base:` mapping on the way, and as
   *  that kind's schema fills it. `asHeld` reads the instance itself, as a
   *  mapping's `self` does: nothing is filled beneath an object it leaves out. */
  function configured(
    node: RepeatNode,
    chain: readonly ResourceDefinition[],
    depth: number,
    keys: Keys,
    held: T,
    asHeld = false,
  ): Configured[] {
    const below = depth > 0 ? ((chain[depth - 1] as { base?: unknown }).base as Record<string, unknown> | undefined) : undefined;
    let ways: Configured[];
    if (depth === 0) ways = waysAt(world.valueOf(node), keys, held).map((way) => ({ ...way, source: { node }, keys }));
    else if (!below) ways = configured(node, chain, depth - 1, keys, held, asHeld);
    else ways = mapped(node, chain, depth - 1, below, keys, held);
    const schema = scope.schemaOf(chain[depth]!);
    return ways.map((way) => {
      if (way.value !== undefined || !schema) return way;
      const filled = defaultAt(schema, keys, way.reached, asHeld);
      return filled === undefined ? way : { value: filled, held: way.held, keys, filled: true };
    });
  }

  /** What a `base:` mapping hands the parent at `keys`: a bare `self.<path>` is
   *  the child's own configuration there. */
  function mapped(
    node: RepeatNode,
    chain: readonly ResourceDefinition[],
    depth: number,
    base: Record<string, unknown>,
    keys: Keys,
    held: T,
  ): Configured[] {
    let value: unknown = base;
    let reached: number | undefined;
    for (let i = 0; i <= keys.length; i++) {
      if (isExpression(value)) {
        const chainText = plainChainOf(value);
        if (chainText?.startsWith("self.")) {
          const path = chainText.slice("self.".length).split(".");
          return configured(node, chain, depth, [...path, ...keys.slice(i)], held, true).map((own) => ({
            value: own.value,
            held: own.held,
            source: own.source,
            keys: own.keys,
            reached: handedDepth(own.reached, path.length, i),
          }));
        }
        const source = { document: chain[depth] as unknown as ResourceManifest };
        return [{ value: i === keys.length ? value : COMPUTED, held, source, keys: ["base", ...keys.slice(0, i)] }];
      }
      if (i === keys.length) break;
      if (value === undefined) continue;
      const holder = value !== null && typeof value === "object" ? (value as Record<string | number, unknown>) : undefined;
      value = holder?.[keys[i]!];
      if (value === undefined) reached = holder ? i : -i;
    }
    return [{ value, held, source: { document: chain[depth] as unknown as ResourceManifest }, keys: ["base", ...keys], reached }];
  }

  const chainOf = (definition: ResourceDefinition): ResourceDefinition[] => [definition, ...ancestorChain(definition, resolver)];

  /** The configuration of `node` at `keys`, as the kind declaring its input
   *  contract reads it. */
  function configurationAt(node: RepeatNode, facts: KindFacts, keys: Keys, held: T): Configured[] {
    if (!facts.definition) return [];
    const chain = chainOf(facts.definition);
    const declarer = contractDeclarer(facts.definition, resolver, "inputType");
    return configured(node, chain, Math.max(0, declarer ? chain.indexOf(declarer) : 0), keys, held);
  }

  /** What `callee` sends for a member a call leaves out, which it keeps at
   *  `places`, highest precedence first: the first place holding anything decides,
   *  and what a schema fills is read once none does. */
  function fallbackAt(callee: RepeatNode, facts: KindFacts, places: readonly Keys[], held: T): Configured[] {
    const out: Configured[] = [];
    let open: { held: T; filled?: Configured }[] = [{ held }];
    for (const place of places) {
      open = open.flatMap((part) =>
        configurationAt(callee, facts, place, part.held).flatMap((way): typeof open => {
          if (way.value !== undefined && !way.filled) {
            out.push(way);
            return [];
          }
          const filled = part.filled ?? (way.filled ? way : undefined);
          return [{ held: way.held, ...(filled ? { filled } : {}) }];
        }),
      );
    }
    return [...out, ...open.map((part) => ({ value: undefined, keys: [], ...part.filled, held: part.held }))];
  }

  // -------------------------------------------------------------------------
  // Whether a value clears
  // -------------------------------------------------------------------------

  interface Verdict {
    readonly held: T;
    readonly clears: boolean;
    readonly note?: RepeatNote;
    readonly member?: Refusal<T>["member"];
    /** True where a repeat may send another value than the attempt before. */
    readonly changes?: true;
  }

  const callerOf = (source: RepeatSource, keys: Keys): ResourceManifest =>
    "document" in source ? source.document : (scope.bodyWriterOf(source.node, keys) ?? manifestOf(resourceOf(source.node)));

  /** Why the expressions of `value` yield no stable value, by class; none where
   *  they do. */
  function instability(value: unknown, source: RepeatSource | undefined, keys: Keys, reread: Reread, held: T, member: string): Verdict[] {
    if (value === null) return [{ held, clears: false, note: { kind: "null", member } }];
    if (value === COMPUTED) return [{ held, clears: false, note: { kind: "computed", member }, ...changing(reread) }];
    let parts: Verdict[] = [{ held, clears: true }];
    const split = (judge: (held: T) => Verdict[]): void => {
      parts = parts.flatMap((part) => (part.clears ? judge(part.held) : [part]));
    };
    if (!source) return parts;
    for (const leaf of leavesOf(value, keys, held)) {
      split((at) => {
        const within = L.and(at, leaf.held);
        const out: Verdict[] = [];
        const outside = L.and(at, L.not(leaf.held));
        if (!L.isFalse(outside)) out.push({ held: outside, clears: true });
        if (L.isFalse(within)) return out;
        if (leaf.sources === undefined) return [...out, { held: within, clears: false, note: { kind: "computed", member }, ...changing(reread) }];
        let judged: Verdict[] = [{ held: within, clears: true }];
        for (const expression of leaf.sources) {
          judged = judged.flatMap((part) =>
            part.clears && reread.evaluates ? recomputedReads(expression, source, leaf.keys, reread, part.held, member) : [part],
          );
        }
        return [
          ...out,
          ...judged
            .flatMap((part) => (part.clears ? typedReads(leaf, source, reread, part.held, member) : [part]))
            // A null within the value leaves what else it holds unjudged.
            .map((part) => (part.clears || part.changes || leaf.keys.length === keys.length ? part : { ...part, ...changing(reread) })),
        ];
      });
    }
    return parts;
  }

  /** What a repeat computes again in `expression`. */
  function recomputedReads(expression: string, source: RepeatSource, keys: Keys, reread: Reread, held: T, member: string): Verdict[] {
    const caller = callerOf(source, keys);
    const names = scope.moduleCallNamesOf(caller);
    const calls = moduleCallsInSource(expression, names);
    const chains = accessChains(expression, names);
    const step = reread.steps ? chains.find((chain) => chain[0] === "steps") : undefined;
    const why = reread.unrecorded ? { unrecorded: reread.unrecorded } : {};
    const status = chains.find((chain) => observedStateRead(chain) !== undefined);
    return world
      .flagParts(held, (flags): RepeatNote | undefined => {
        const impure = impureCalls(expression, names, (qualified) => flags(caller, qualified))[0];
        if (impure !== undefined) return { kind: "nondeterministic", member, call: impure, ...why };
        const unknown = calls.find((call) => flags(caller, call) === undefined);
        return unknown === undefined ? undefined : { kind: "unresolved-call", member, call: unknown, ...why };
      })
      .map(({ held: at, value: note }): Verdict => {
        if (note) return { held: at, clears: false, note, changes: true };
        const read = step ? readText(step.slice(0, 2)) : status && readText(status);
        if (read !== undefined) return { held: at, clears: false, note: { kind: "recomputed-read", member, read, ...why }, changes: true };
        if (chains.some((chain) => chain[0] === "clock")) return { held: at, clears: false, note: { kind: "nondeterministic", member, call: "clock", ...why }, changes: true };
        return { held: at, clears: true };
      });
  }

  /** What the site judgement says of an expression: whether its value may be
   *  null, and whether it varies with time. */
  function typedReads(leaf: Leaf, source: RepeatSource, reread: Reread, held: T, member: string): Verdict[] {
    return world.facts(source, leaf.keys, held).map(({ held: at, facts }): Verdict => {
      if (facts.some((each) => each.checkedType !== undefined && admitsNull(each.checkedType))) {
        return { held: at, clears: false, note: { kind: "null", member } };
      }
      if (reread.evaluates && facts.some((each) => each.timeVarying)) {
        const why = reread.unrecorded ? { unrecorded: reread.unrecorded } : {};
        return { held: at, clears: false, note: { kind: "nondeterministic", member, call: "clock", ...why }, changes: true };
      }
      return { held: at, clears: true };
    });
  }

  interface Leaf {
    readonly keys: Keys;
    /** The expressions it holds; absent for a construct no reader decides here. */
    readonly sources: readonly string[] | undefined;
    readonly held: T;
  }

  /** Every expression in `value`, where it is written. */
  function leavesOf(value: unknown, keys: Keys, held: T): Leaf[] {
    return world.open(value, held).flatMap((way): Leaf[] => {
      const at = way.value;
      if (isExpansionSentinel(at)) return [{ keys, sources: undefined, held: way.held }];
      if (isTaggedSentinel(at)) return [{ keys, sources: celExpressionsOf(at.engine, at.source), held: way.held }];
      if (isCompiledValue(at)) return [{ keys, sources: typeof at.source === "string" ? [at.source] : [], held: way.held }];
      if (Array.isArray(at)) return at.flatMap((item, i) => leavesOf(item, [...keys, i], way.held));
      if (at && typeof at === "object") return Object.entries(at).flatMap(([key, child]) => leavesOf(child, [...keys, key], way.held));
      return [];
    });
  }

  /** Whether `value`, sent for `input`, clears a repeat. */
  function clearing(
    input: IdempotentInput,
    value: unknown,
    source: RepeatSource | undefined,
    keys: Keys,
    reread: Reread,
    held: T,
    baked: boolean,
  ): Verdict[] {
    const member = input.item ?? input.member;
    const { values } = input.mark;
    if (!values) return instability(value, source, keys, reread, held, member);
    if (value === COMPUTED || isExpression(value)) return [{ held, clears: false, note: { kind: "not-literal", member, values } }];
    if (markAccepts(input.mark, value)) return [{ held, clears: true }];
    return [{ held, clears: false, note: { kind: "not-listed", member, values, value, baked } }];
  }

  /** Whether the call `args` writes to `callee` is cleared by `input`. */
  function cleared(input: IdempotentInput, args: Args<T>, callee: RepeatNode, facts: KindFacts, reread: Reread, held: T): Verdict[] {
    const keys = [...args.keys, input.member];
    const inNode = "node" in args.source;
    return within(args.ways, held).flatMap((way): Verdict[] => {
      // The whole map is one expression: it clears where its type carries the
      // member, as a list's elements do.
      if (isExpression(way.value)) {
        if (input.item !== undefined || input.mark.values) return [{ held: way.held, clears: false, note: { kind: "computed", member: "inputs" }, ...changing(reread) }];
        return carried(way.value, args.source, args.keys, "root", input.member, reread, way.held);
      }
      if (way.value === COMPUTED) return [{ held: way.held, clears: false, note: { kind: "computed", member: "inputs" }, ...changing(reread) }];
      return waysAt(way.value, [input.member], way.held).flatMap((written): Verdict[] => {
        if (written.value !== undefined) {
          if (input.item !== undefined) return clearedList(input, written, args, keys, facts, reread);
          const rank = input.mark.values ? (isExpression(written.value) ? 1 : 0) : 2;
          return clearing(input, written.value, args.source, keys, reread, written.held, false).map((verdict) =>
            verdict.clears || rank === 0 || !inNode ? verdict : { ...verdict, member: { keys, rank } },
          );
        }
        if (input.item !== undefined) return [{ held: written.held, clears: false }];
        // The contract's own default is in the call before the callee reads it.
        const own = facts.contract ? defaultAt(facts.contract, [input.member]) : undefined;
        if (own !== undefined) return clearing(input, own, undefined, [], reread, written.held, false);
        return fallbackAt(callee, facts, input.mark.defaultAt ?? [], written.held).flatMap((each): Verdict[] =>
          each.value === undefined
            ? [{ held: each.held, clears: false }]
            : clearing(input, each.value, each.source, each.keys, reread, each.held, !each.filled),
        );
      });
    });
  }

  /** A mark on a list's items: every element of a literal list, or the element
   *  type of an expression, carries the member. */
  function clearedList(input: IdempotentInput, list: Way<T>, args: Args<T>, keys: Keys, facts: KindFacts, reread: Reread): Verdict[] {
    const item = input.item!;
    if (isExpression(list.value)) {
      if (input.mark.values) return [{ held: list.held, clears: false, note: { kind: "not-literal", member: item, values: input.mark.values } }];
      return carried(list.value, args.source, keys, "elements", item, reread, list.held);
    }
    if (!Array.isArray(list.value)) return [{ held: list.held, clears: false, note: { kind: "computed", member: input.member }, ...changing(reread) }];
    let parts: Verdict[] = [{ held: list.held, clears: true }];
    list.value.forEach((element, index) => {
      const at = [...keys, index];
      parts = parts.flatMap((part) => {
        if (!part.clears) return [part];
        return world.open(element, part.held).flatMap((way): Verdict[] => {
          if (L.isFalse(way.held)) return [];
          // An element no configuration taking this option holds.
          if (way.value === undefined) return [{ held: way.held, clears: true }];
          if (isExpression(way.value)) {
            return input.mark.values
              ? [{ held: way.held, clears: false, note: { kind: "not-literal", member: item, values: input.mark.values } }]
              : carried(way.value, args.source, at, "root", item, reread, way.held);
          }
          return waysAt(way.value, [item], way.held).flatMap((written): Verdict[] => {
            if (written.value !== undefined) return clearing(input, written.value, args.source, [...at, item], reread, written.held, false);
            const own = facts.contract ? itemDefault(facts.contract, input.member, item) : undefined;
            return own === undefined
              ? [{ held: written.held, clears: false, note: missingItem(item, args, at) }]
              : clearing(input, own, undefined, [], reread, written.held, false);
          });
        });
      });
    });
    return parts;
  }

  const missingItem = (member: string, args: Args<T>, item: Keys): RepeatNote => {
    if (!("node" in args.source)) return { kind: "missing-item", member, map: args.keys, item };
    const { node } = args.source;
    const base = placeIn(node);
    return { kind: "missing-item", member, node: resourceOf(node).id, map: [...base, ...args.keys], item: [...base, ...item] };
  };

  /** The default an item of a contract's list leaves out. */
  function itemDefault(contract: Schema, list: string, item: string): unknown {
    const filled = schemaDefaults(contract, scope.external ? { external: scope.external } : {}).fill({ [list]: [{}] }) as Schema;
    return filled[list]?.[0]?.[item];
  }

  /** Whether an expression's own value — or each of its elements — always holds
   *  a stable, non-null `member`, as its type says. */
  function carried(
    value: unknown,
    source: RepeatSource,
    keys: Keys,
    of: "root" | "elements",
    member: string,
    reread: Reread,
    held: T,
  ): Verdict[] {
    return instability(value, source, keys, reread, held, member).flatMap((part): Verdict[] => {
      if (!part.clears) return [part];
      return world.facts(source, keys, part.held).map(({ held: at, facts }) => ({
        held: at,
        ...(facts.length > 0 && facts.every((each) => typeCarries(each, of, member))
          ? { clears: true }
          : { clears: false, note: { kind: "untyped", member, elements: of === "elements" } as RepeatNote }),
      }));
    });
  }

  function typeCarries(facts: RepeatFacts, of: "root" | "elements", member: string): boolean {
    const type = of === "elements" ? (facts.checkedType?.kind === "list" ? facts.checkedType.element : undefined) : facts.checkedType;
    const field = type?.kind === "record" ? type.fields.get(member) : undefined;
    if (!field || admitsNull(field)) return false;
    // A record's type does not say whether a member is always there; the schema
    // it was read off does.
    if (!facts.produced) return false;
    const schema = scope.external && typeof facts.produced.$ref === "string" ? { ...facts.produced, ...scope.external(facts.produced.$ref) } : facts.produced;
    const holder = of === "elements" ? resolvedNode(schema.items, schema) : schema;
    return Array.isArray(holder?.required) && holder.required.includes(member);
  }

  function resolvedNode(node: unknown, root: Schema): Schema | undefined {
    if (!node || typeof node !== "object" || Array.isArray(node)) return undefined;
    const schema = node as Schema;
    if (typeof schema.$ref !== "string") return schema;
    return schema.$ref.startsWith("#") ? resolveLocalRef(schema, root) : scope.external?.(schema.$ref);
  }

  /** `ways` where `held` holds too. */
  function within(ways: readonly Way<T>[], held: T): Way<T>[] {
    return ways.flatMap((way) => {
      const at = L.and(way.held, held);
      return L.isFalse(at) ? [] : [{ value: way.value, held: at }];
    });
  }

  /** A class a call is not cleared in, and what each mark lacked there. */
  interface Uncleared {
    readonly held: T;
    readonly notes: readonly RepeatNote[];
    readonly member?: Refusal<T>["member"];
    /** The member of a `true` mark whose value may change between repeats: a key
     *  a runtime would take for the same one. */
    readonly changing?: string;
  }

  /** Where no mark of `facts` clears the call `args` writes to `callee`. */
  function uncleared(
    args: Args<T> | undefined,
    callee: RepeatNode,
    facts: KindFacts,
    reread: Reread,
    held: T,
  ): Uncleared[] {
    let parts: Uncleared[] = [{ held, notes: [] }];
    for (const input of args ? facts.marks : []) {
      parts = parts.flatMap((part) =>
        cleared(input, args!, callee, facts, reread, part.held).flatMap((verdict) => {
          if (verdict.clears || L.isFalse(verdict.held)) return [];
          const member = !part.member || (verdict.member && verdict.member.rank > part.member.rank) ? verdict.member : part.member;
          const changing = part.changing ?? (verdict.changes && !input.mark.values ? (input.item ?? input.member) : undefined);
          return [
            {
              held: verdict.held,
              notes: verdict.note ? [...part.notes, verdict.note] : part.notes,
              ...(member ? { member } : {}),
              ...(changing !== undefined ? { changing } : {}),
            },
          ];
        }),
      );
    }
    return parts;
  }

  // -------------------------------------------------------------------------
  // The walk
  // -------------------------------------------------------------------------

  /** The object holding the reference at `keys`, and so its siblings. */
  function enclosing(keys: Keys): Keys {
    let end = keys.length;
    while (end > 0 && typeof keys[end - 1] === "number") end--;
    return keys.slice(0, Math.max(0, end - 1));
  }

  /** Whether `edge` is a bare entry of a boot list (`isStartSlot`), at `at`
   *  beneath the node it leaves. */
  function isBootEntry({ edge }: RepeatEdge, from: RepeatNode, at: Keys): boolean {
    if (edge.nested || edge.coReferrer || edge.moduleCall || !edge.use.includes("call")) return false;
    const kinds =
      from.node.type === "step"
        ? from.node.refSlots?.find((slot) => slot.key === at[0])?.kinds
        : edge.slotKeys && reachOfSchema(kindOf(from).schema).paths.get(patternKey(edge.slotKeys))?.refs.flatMap((entry) => entry.refs);
    return kinds !== undefined && isStartSlot(kinds, (kind) => kindRole(resolver(kind), resolver));
  }

  /** The arguments `edge` calls with, the node it leaves being called with
   *  `args`: written beside the reference or in the template body, `{}` for a
   *  bare boot entry, else handed on from the caller; undefined where the holder
   *  composes them in code. */
  function argsOf(
    edge: RepeatEdge,
    from: RepeatNode,
    args: Args<T> | undefined,
    held: T,
    recordState: RecordState | undefined,
  ): { args?: Args<T>; handedOn: boolean } {
    const { edge: call } = edge;
    const at = world.keysOf(edge);
    const record = inRecord(recordState);
    const pointer = call.inputs !== undefined ? pointerSegments(call.inputs) : undefined;
    if (pointer) {
      const keys = [...enclosing(at), ...pointer];
      const written = waysAt(world.valueOf(from), keys, held);
      // A map left out is dispatched as the default its property declares.
      const ways = from.node.type === "resource"
        ? written.map((way) => (way.value === undefined ? { ...way, value: defaultAt(kindOf(from).schema, keys) } : way))
        : written;
      return { args: { source: { node: from }, keys, ways, from, at, ...record }, handedOn: false };
    }
    if (isBootEntry(edge, from, at)) return { args: { source: { node: from }, keys: at, ways: [{ value: {}, held }], from, at, bare: true, ...record }, handedOn: false };
    if (from.node.type !== "resource") return { handedOn: false };
    const facts = kindOf(from);
    if (facts.template && isTemplateDispatch(edge)) {
      const { template } = facts;
      const source = { document: template as unknown as ResourceManifest };
      const entry = call.toName;
      // What `run:` and `targets:` start is handed nothing: neither the
      // caller's arguments nor the body's `inputs:`.
      if (call.slot === "run" || call.slot === "targets") {
        return { args: { source, keys: [call.slot], ways: [{ value: {}, held }], from, at: [], bare: true, entry, ...record }, handedOn: false };
      }
      const inputs = (template as { inputs?: unknown }).inputs;
      if (inputs !== undefined || call.slot !== "invoke") {
        return { args: { source, keys: ["inputs"], ways: [{ value: inputs, held }], from, at: [], entry, ...record }, handedOn: false };
      }
      return { ...(args ? { args } : {}), handedOn: true };
    }
    const member = facts.forwards.get(call.slot);
    if (member === undefined || !args) return { handedOn: member !== undefined };
    const ways = args.ways.flatMap((way) => waysAt(way.value, [member], way.held));
    return { args: { ...args, keys: [...args.keys, member], ways }, handedOn: true };
  }

  /** What `item` calls through each edge `admits` takes, with the arguments it
   *  is called with. */
  function* callsOf(item: Item<T>, admits: (edge: CallGraphEdge) => boolean): Generator<{ edge: RepeatEdge; target: RepeatNode; args?: Args<T>; handedOn: boolean; held: T }> {
    for (const edge of world.edgesFrom(item.node.id)) {
      if (!admits(edge.edge)) continue;
      for (const target of world.targets(edge)) {
        const node = target.to === undefined ? undefined : world.node(target.to);
        const held = L.and(item.held, target.held);
        if (!node || L.isFalse(held)) continue;
        yield { edge, target: node, held, ...argsOf(edge, item.node, item.args, held, item.record) };
      }
    }
  }

  /** The record state inside the slot of `node` that `within` takes: for good
   *  ended by the first slot on the way that no record covers. */
  function recordIn(state: RecordState | undefined, node: RepeatNode, facts: KindFacts | undefined, within: (zone: ZoneSlot) => boolean): RecordState | undefined {
    if (state !== "kept") return state;
    const lapse = facts?.lapses.find(within);
    return lapse ? { holder: node.id, slot: patternText(lapse.slot), attribute: lapse.attribute } : state;
  }

  const refusals = new Map<string, { callee: RepeatNode; args: Args<T>; found: Refusal<T>[] }>();

  /** Where `region` refuses the call `item` makes; the call is safe in the rest
   *  of what `item` holds. */
  function judge(region: Region<T>, item: Item<T>): T {
    const { node, args } = item;
    if (!args || node.node.type !== "resource") return item.held;
    const facts = kindOf(node);
    if (facts.hazard === undefined) return item.held;
    let refused = L.FALSE;
    const refuse = (part: Uncleared, held: T, barrier?: RetryBarrier): void => {
      if (L.isFalse(held)) return;
      refused = L.or(refused, held);
      const key = `${sourceKey(args)}\0${node.id}`;
      let site = refusals.get(key);
      if (!site) refusals.set(key, (site = { callee: node, args, found: [] }));
      site.found.push({
        region,
        held,
        notes: part.notes,
        guards: item.guards,
        ...(barrier ? { barrier } : {}),
        ...(part.member ? { member: part.member } : {}),
      });
    };
    for (const part of uncleared(args, node, facts, region.rereads(args), item.held)) {
      if (!region.retry || facts.retryable.length === 0) {
        refuse(part, part.held);
        continue;
      }
      const { held: stops = L.FALSE, unless } = region.honors ?? {};
      const { barrier } = item;
      // Where the loop does not stop, no guard helps.
      refuse(
        part,
        L.and(part.held, L.not(stops)),
        barrier?.kind === "composite" ? barrier : { kind: "unhonored", ...(unless !== undefined ? { unless } : {}) },
      );
      const honored = L.and(part.held, stops);
      if (barrier?.kind === "composite") refuse(part, honored, { ...barrier, guarding: guardAtHand() });
      else if (barrier) refuse(part, honored, barrier);
      else if (part.changing !== undefined) refuse(part, honored, { kind: "changing-key", member: part.changing });
    }
    return refused;
  }

  /** The first keyed guard the entry's own modules declare. */
  let atHand: { readonly by?: string } | undefined;
  const guardAtHand = (): NonNullable<typeof atHand> => {
    if (atHand) return atHand;
    const by = live.find((resource) => {
      const { guards, marks, joins } = kindOf(resource);
      return guards.length > 0 && marks.length > 0 && joins.length === 0 && scope.owned(manifestOf(resource));
    });
    return (atHand = by ? { by: by.id } : {});
  };

  // -------------------------------------------------------------------------
  // A guard's key in an `atomic` zone
  // -------------------------------------------------------------------------

  /** The declaration `pointers` reach from `node`, the first resolving winning,
   *  each hop a reference; undefined where none resolves. */
  function crossed(node: RepeatNode, pointers: readonly string[], held: T): { readonly to?: RepeatNode; readonly held: T }[] {
    const out: { to?: RepeatNode; held: T }[] = [];
    let rest = held;
    for (const pointer of pointers) {
      let parts: { to: RepeatNode; held: T }[] = [{ to: node, held: rest }];
      for (const segment of pointerSegments(pointer) ?? []) {
        parts = parts.flatMap((part) =>
          world.edgesFrom(part.to.id).flatMap((edge) => {
            const keys = world.keysOf(edge);
            if (keys.length !== 1 || keys[0] !== segment) return [];
            return world.targets(edge).flatMap((target) => {
              const to = target.to === undefined ? undefined : world.node(target.to);
              const at = L.and(part.held, target.held);
              return to?.node.type === "resource" && !L.isFalse(at) ? [{ to, held: at }] : [];
            });
          }),
        );
      }
      for (const part of parts) {
        out.push(part);
        rest = L.and(rest, L.not(part.held));
      }
    }
    return L.isFalse(rest) ? out : [...out, { held: rest }];
  }

  /** Where `zone` is keyed on `key`: on what its own pointer reaches, and on each
   *  declaration that one's kind enlists. One the graph does not reach is taken
   *  to be, as an open requirement is. */
  function keyedOn(zone: AtomicZone<T>, key: RepeatNode, held: T): T {
    if (zone.key === undefined) return L.FALSE;
    if (zone.slot.length > 1) return held;
    let out = L.FALSE;
    const seen = new Map<string, T>();
    const queue = crossed(zone.holder, [zone.key], held);
    while (queue.length > 0) {
      const { to, held: at } = queue.shift()!;
      const prior = (to && seen.get(to.id)) ?? L.FALSE;
      const fresh = L.and(at, L.not(prior));
      if (L.isFalse(fresh)) continue;
      if (!to || to.id === key.id) {
        out = L.or(out, fresh);
        continue;
      }
      seen.set(to.id, L.or(prior, fresh));
      for (const pointer of readZoneEnlists(kindOf(to).schema)) queue.push(...crossed(to, [pointer], fresh).filter((next) => next.to));
    }
    return out;
  }

  /** Where a guard records its key in `zone`. */
  function recordsIn(guard: RepeatNode, zone: AtomicZone<T>, held: T): T {
    const { definition } = kindOf(zone.holder);
    let out = L.FALSE;
    for (const { requires, field } of kindOf(guard).joins) {
      const at = L.and(L.and(held, zone.held ?? held), joinedAt(guard, field, held));
      const accepted =
        requires.attributes.every((name) => zone.attributes[name as keyof ZoneAttributes] !== undefined) &&
        (requires.zone === undefined ||
          (definition !== undefined && chainOf(definition).some(({ metadata }) => `${metadata.module}.${metadata.name}` === requires.zone)));
      for (const part of crossed(guard, requires.key, at)) {
        if (part.to) out = L.or(out, keyedOn(zone, part.to, part.held));
        else if (accepted) out = L.or(out, part.held);
      }
    }
    return out;
  }

  /** Where a guard's requirement holds: everywhere, or where it writes `field`. */
  const joinedAt = (guard: RepeatNode, field: string | undefined, held: T): T =>
    field === undefined
      ? held
      : waysAt(world.valueOf(guard), [field], held)
          .filter(({ value }) => value !== undefined && value !== null)
          .reduce((at, way) => L.or(at, way.held), L.FALSE);

  /** The `atomic` zones each node runs in, whoever opens them. */
  let around: Map<string, AtomicZone<T>[]> | undefined;
  function zonesAround(id: string): readonly AtomicZone<T>[] {
    if (!around) {
      around = new Map();
      for (const holder of live) {
        for (const zone of kindOf(holder).atomics) {
          const reached = new Map<string, T>();
          const queue: { id: string; held: T }[] = zone.steps
            ? world.stepsOf(holder.id).filter((step) => inArray((step.node as StepGraphNode).array, patternText(zone.slot))).map((step) => ({ id: step.id, held: L.and(world.at(holder), world.at(step)) }))
            : [];
          const follow = (from: string, held: T, admits: (edge: RepeatEdge) => boolean): void => {
            for (const edge of world.edgesFrom(from)) {
              if (admits(edge)) for (const { to, held: at } of world.targets(edge)) if (to !== undefined) queue.push({ id: to, held: L.and(held, at) });
            }
          };
          if (!zone.steps) follow(holder.id, world.at(holder), (edge) => inSlot(edge, zone.slot));
          while (queue.length > 0) {
            const next = queue.shift()!;
            const node = world.node(next.id);
            const prior = reached.get(next.id) ?? L.FALSE;
            const held = L.and(next.held, L.not(prior));
            if (!node || L.isFalse(held)) continue;
            reached.set(next.id, L.or(prior, held));
            if (node.node.type === "resource") for (const step of world.stepsOf(next.id)) queue.push({ id: step.id, held: L.and(held, world.at(step)) });
            follow(next.id, held, (edge) => extendsZone(edge.edge));
          }
          for (const [node, held] of reached) around.set(node, [...(around.get(node) ?? []), { ...zone, holder, held }]);
        }
      }
    }
    return around.get(id) ?? [];
  }

  /** Where a guard reached at `item` completes inside what `region` repeats: it
   *  joins no zone, or the outermost one it joins is opened there. */
  function completesWithin(region: Region<T>, item: Item<T>, held: T): T {
    const { joins } = kindOf(item.node);
    if (joins.length === 0) return held;
    const joined = joins.reduce((at, { field }) => L.or(at, joinedAt(item.node, field, held)), L.FALSE);
    const inside = (item.zones ?? []).reduce((at, zone) => L.or(at, recordsIn(item.node, zone, held)), L.FALSE);
    const free = L.and(held, L.not(joined));
    if (L.isFalse(inside)) return free;
    const outside = zonesAround(region.within).reduce((at, zone) => L.or(at, recordsIn(item.node, zone, held)), L.FALSE);
    return L.or(free, L.and(inside, L.not(outside)));
  }

  function walk(region: Region<T>): void {
    const visited = new Map<string, T>();
    const queue = [...region.entries];
    while (queue.length > 0) {
      const item = queue.shift()!;
      const { node } = item;
      const facts = node.node.type === "resource" ? kindOf(node) : undefined;
      // A record covering one way here says nothing of another.
      const reached = JSON.stringify([node.id, item.record === "kept", item.barrier === undefined, item.guarded === true, item.zones?.map(({ holder }) => holder.id)]);
      const key = facts && item.args && readsCall(facts) ? `${reached}\0${sourceKey(item.args)}\0${item.args.record === "kept"}` : reached;
      const prior = visited.get(key) ?? L.FALSE;
      const held = L.and(item.held, L.not(prior));
      if (L.isFalse(held)) continue;
      visited.set(key, L.or(prior, held));
      const current: Item<T> = { ...item, held };
      const refused = judge(region, current);

      /** What a guard of this node lets through, and why. */
      let opened: readonly Pick<Item<T>, "held" | "guards" | "barrier" | "guarded">[] | undefined;
      const guarded = (): NonNullable<typeof opened> => {
        if (opened) return opened;
        const { marks, keyed } = facts!;
        const through = (notes: readonly RepeatNote[]): readonly Crossed[] => [...item.guards, { holder: node.id, notes }];
        const [mark] = marks;
        const missing: RepeatNote = mark ? { kind: "unwritten", member: mark.item ?? mark.member } : { kind: "unmarked" };
        const open = !keyed
          ? []
          : (item.args ? uncleared(item.args, node, facts!, region.rereads(item.args), held) : [{ held, notes: [] }]).map((part) => ({
              held: part.held,
              notes: part.notes.length > 0 ? part.notes : [missing],
            }));
        if (!region.retry) return (opened = open.map((part) => ({ held: part.held, guards: through(part.notes) })));
        // The guard nearest what is retried is the one a refusal names.
        const barred = (barrier: RetryBarrier): RetryBarrier => (item.barrier && item.barrier.kind !== "composite" ? item.barrier : barrier);
        const stable = open.reduce((at, part) => L.and(at, L.not(part.held)), held);
        const completes = completesWithin(region, item, stable);
        return (opened = [
          ...open.map((part) => ({
            held: part.held,
            guards: through([]),
            barrier: barred({ kind: "unkeyed-guard", holder: node.id, notes: part.notes }),
          })),
          { held: L.and(stable, L.not(completes)), guards: through([]), barrier: barred({ kind: "joined-guard", holder: node.id }) },
          { held: completes, guards: through([]), guarded: true as const },
        ]);
      };
      const enqueue = (next: Pick<Item<T>, "node" | "args" | "held" | "record">, within: (zone: ZoneSlot) => boolean): void => {
        const opening = region.retry ? (facts?.atomics.filter(within) ?? []) : [];
        const entered = item.zones?.some(({ holder }) => holder.id === node.id) ? [] : opening.map((zone) => ({ ...zone, holder: node }));
        const zones = entered.length > 0 ? [...(item.zones ?? []), ...entered] : item.zones;
        const inside = { ...next, ...(zones ? { zones } : {}) };
        if (item.guarded) {
          queue.push({ ...inside, guards: item.guards, guarded: true });
          return;
        }
        if (!facts?.guards.some(within)) {
          // What a retried dispatch calls is one part of it.
          const barrier = item.barrier ?? (region.retry ? { kind: "composite" as const, holder: resourceOf(node).id } : undefined);
          queue.push({ ...inside, guards: item.guards, ...(barrier ? { barrier } : {}) });
          return;
        }
        for (const part of guarded()) {
          const at = L.and(next.held, part.held);
          if (!L.isFalse(at)) queue.push({ ...inside, ...part, held: at });
        }
      };

      if (facts) {
        for (const step of world.stepsOf(node.id)) {
          const array = (step.node as StepGraphNode).array;
          const within = ({ slot, steps }: ZoneSlot): boolean => steps && inArray(array, patternText(slot));
          enqueue({ node: step, held: L.and(held, world.at(step)), ...inRecord(recordIn(item.record, node, facts, within)) }, within);
        }
      }
      for (const call of callsOf(current, extendsZone)) {
        // A call its kind's marks or codes clear speaks for its template body.
        const at = facts?.template && isTemplateDispatch(call.edge) ? L.and(call.held, refused) : call.held;
        if (L.isFalse(at)) continue;
        const within = ({ slot, steps }: ZoneSlot): boolean => !steps && inSlot(call.edge, slot);
        enqueue(
          {
            node: call.target,
            held: at,
            ...(call.args ? { args: call.args } : {}),
            ...inRecord(recordIn(item.record, node, facts, within)),
          },
          within,
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // The regions
  // -------------------------------------------------------------------------

  /** Reads a holder's configuration at `keys`, each way it is written. */
  type ReadField = (keys: Keys, held: T) => readonly (Way<T> & { source?: RepeatSource; filled?: true })[];

  /** Where the loop a retry field declares stops once an attempt may have taken
   *  effect, what `read` reads being the resource holding the field. */
  function honoringOf(retryFor: RetryFor | undefined, read: ReadField, held: T): Honoring<T> {
    const honors = retryFor?.honorsRetryable;
    if (!honors) return { held: L.FALSE, undeclared: true };
    const { unless } = honors;
    if (unless === undefined) return { held };
    const written = read([unless], held).filter((way) => way.value !== undefined && way.value !== null && !way.filled);
    return { held: written.reduce((at, way) => L.and(at, L.not(way.held)), held), unless };
  }

  /** Each way the retry field `field` is written — nothing stated where nothing
   *  is, and a schema's own default of no re-attempt is nothing written. */
  function statementsOf(field: RetryField, read: ReadField, held: T): { statement?: RetryStatement; held: T }[] {
    return read([field.name], held).flatMap((way): { statement?: RetryStatement; held: T }[] => {
      if (way.value === undefined || way.value === null) return [{ held: way.held }];
      if (way.value === COMPUTED || isExpression(way.value)) return [{ statement: { field, budget: COMPUTED_BUDGET }, held: way.held }];
      if ("keys" in way && way.source === undefined) {
        const filled = retryStatementOf(field, way.value);
        return [{ ...(filled?.budget ? { statement: filled } : {}), held: way.held }];
      }
      return waysAt(way.value, field.budgetAt, way.held).map((leaf) => ({
        statement: { field, budget: leaf.value === COMPUTED ? COMPUTED_BUDGET : retryStatementOf({ ...field, budgetAt: [] }, leaf.value)?.budget },
        held: leaf.held,
      }));
    });
  }

  /** The budgets in force among the retry fields one holder writes, by class;
   *  none where it writes no such field. */
  function budgets(fields: readonly RetryField[], read: ReadField, held: T): { inForce: ReturnType<typeof retryBudgetsInForce>; held: T }[] {
    let parts: { statements: readonly RetryStatement[]; held: T }[] = [{ statements: [], held }];
    for (const field of fields) {
      parts = parts.flatMap((part) =>
        statementsOf(field, read, part.held).map(({ statement, held: at }) => ({
          statements: statement ? [...part.statements, statement] : part.statements,
          held: at,
        })),
      );
    }
    return parts.map(({ statements, held: at }) => ({ inForce: retryBudgetsInForce(statements), held: at }));
  }

  const entriesOf = (from: RepeatNode, held: T, admits: (edge: RepeatEdge) => boolean, record?: RecordState): Item<T>[] => {
    const out: Item<T>[] = [];
    for (const edge of world.edgesFrom(from.id)) {
      if (!admits(edge)) continue;
      for (const target of world.targets(edge)) {
        const node = target.to === undefined ? undefined : world.node(target.to);
        const at = L.and(held, target.held);
        if (!node || L.isFalse(at)) continue;
        const { args } = argsOf(edge, from, undefined, at, record);
        out.push({ node, held: at, guards: [], ...inRecord(record), ...(args ? { args } : {}) });
      }
    }
    return out;
  };

  function* stepRetries(resource: RepeatNode): Generator<Region<T>> {
    const { schema } = kindOf(resource);
    const fieldsOf = new Map<string, RetryField[]>();
    for (const step of world.stepsOf(resource.id)) {
      const { array } = step.node as StepGraphNode;
      const field = propertySchemas(schema).find(([name]) => inArray(array, name));
      if (!field) continue;
      let fields = fieldsOf.get(field[0]);
      if (!fields) fieldsOf.set(field[0], (fields = retryFieldsIn(resolveLocalRef(field[1].items as Schema, schema))));
      const at = L.and(world.at(resource), world.at(step));
      for (const { inForce, held } of budgets(fields, (keys, held) => waysAt(world.valueOf(step), keys, held), at)) {
        for (const { field: retry, budget } of inForce) {
          if (budget === 0) continue;
          const repeater = () => `the step's \`${retry.name}\` (attempts: ${budget})`;
          yield {
            retry: true,
            repeater,
            sentence: () => `${repeater()} repeats it after an attempt that may already have taken effect`,
            // The loop the running kernel ships.
            honors: { held: L.TRUE },
            fix: { kind: "remove-retry", field: retry.name },
            source: { node: resource.id, keys: world.placeOf(step) },
            rereads: (args) => ("node" in args.source && args.source.node.id === step.id ? SENT_AGAIN : COMPUTED_AGAIN),
            within: step.id,
            entries: entriesOf(step, held, (edge) => extendsZone(edge.edge)),
          };
        }
      }
    }
  }

  function* slotRetries(resource: RepeatNode): Generator<Region<T>> {
    const { schema } = kindOf(resource);
    for (const { field, retryFor } of retryForSites(schema)) {
      const target = retryForTargetField(retryFor);
      const retry = retryFieldsIn(schema).find(({ name }) => name === field);
      if (!retry) continue;
      const read = (keys: Keys, held: T) => ownConfiguration(resource, keys, held);
      for (const { inForce, held } of budgets([retry], read, world.at(resource))) {
        const budget = inForce[0]?.budget ?? 0;
        if (budget === 0) continue;
        const repeater = (wording: RepeatWording) => `the consumer's \`${field}\` (attempts: ${budget}) on ${wording.labelled(resource.id)}`;
        yield {
          retry: true,
          repeater,
          sentence: (wording) => `${repeater(wording)} repeats what its \`${target}\` calls after an attempt that may already have taken effect`,
          honors: honoringOf(retryFor, read, held),
          fix: { kind: "zero-budget", field, budgetAt: retry.budgetAt },
          source: { node: resource.id, keys: [field] },
          rereads: () => COMPUTED_AGAIN,
          within: resource.id,
          entries: entriesOf(resource, held, (edge) => (edge.edge.slotKeys?.[0] ?? edge.edge.slot) === target),
        };
      }
    }
  }

  /** What a re-run does with a value: read back where a step a record covers was
   *  called with it, computed again anywhere else. */
  function rereadFrom({ source, keys, record }: Args<T>): Reread {
    if (record === undefined) return COMPUTED_AGAIN;
    if (record !== "kept") return { ...COMPUTED_AGAIN, unrecorded: record };
    if ("document" in source) return { evaluates: true, steps: false, unrecorded: "body" };
    if (source.node.node.type === "step") return SENT_AGAIN;
    return { evaluates: true, steps: false, unrecorded: { node: source.node.id, keys } };
  }

  function* reruns(resource: RepeatNode): Generator<Region<T>> {
    const at = world.at(resource);
    for (const [slotKeys, node] of providingSlots(kindOf(resource).schema)) {
      const attributes = readProvidesZone(node)?.attributes;
      const reason = attributes?.repeated;
      if (reason === undefined) continue;
      const slot = patternText(slotKeys);
      const record: RecordState | undefined = attributes!.replayed !== undefined ? "kept" : undefined;
      yield {
        retry: false,
        sentence: (wording) => `${clauseOf(reason)} (${wording.labelled(resource.id)})`,
        fix: { kind: "guard" },
        source: { node: resource.id, keys: slotKeys.filter((key): key is string => typeof key === "string").slice(0, 1) },
        rereads: rereadFrom,
        within: resource.id,
        entries: isStepSlot(node)
          ? world
              .stepsOf(resource.id)
              .filter((step) => inArray((step.node as StepGraphNode).array, slot))
              .map((step) => ({ node: step, held: L.and(at, world.at(step)), guards: [], ...inRecord(record) }))
          : // Entered regardless of the slot's own use, as every zone is.
            entriesOf(resource, at, (edge) => inSlot(edge, slotKeys), record),
      };
    }
  }

  /** The configuration of a resource at `keys` as its own kind reads it. */
  const ownConfiguration = (node: RepeatNode, keys: Keys, held: T): Configured[] => {
    const { definition } = kindOf(node);
    return definition ? configured(node, chainOf(definition), 0, keys, held) : [];
  };

  /** The retry fields a kind declares for its own dispatch, by level of its chain
   *  a `base:` mapping configures; one tied to a slot is the slot's. */
  interface OwnRetries {
    readonly fields: readonly RetryField[];
    readonly read: ReadField;
    honoring(field: string, held: T): Honoring<T>;
  }

  function ownRetryFields(node: RepeatNode): OwnRetries[] {
    const { definition } = kindOf(node);
    if (!definition) return [];
    const chain = chainOf(definition);
    return chain.flatMap((level, depth): OwnRetries[] => {
      if (depth > 0 && !(chain[depth - 1] as { base?: unknown }).base) return [];
      const schema = scope.schemaOf(level);
      const declared = new Map(retryForFields(schema).map(({ field, retryFor }) => [field, retryFor]));
      const fields = retryFieldsIn(schema).filter(({ name }) => declared.get(name)?.slot === undefined);
      if (fields.length === 0) return [];
      const read: ReadField = (keys, held) => configured(node, chain, depth, keys, held);
      return [{ fields, read, honoring: (field, held) => honoringOf(declared.get(field), read, held) }];
    });
  }

  /** What re-attempts a call to `callee` inside `callee` itself. */
  function* ownRetries(callee: RepeatNode, held: T): Generator<Region<T>> {
    const own = ownRetryFields(callee);
    if (own.length === 0) return;
    const region = (
      budget: RetryBudget,
      field: RetryField,
      holder: string,
      whose: string,
      fix: RepeatFix,
      entry: T,
      honors: Honoring<T>,
    ): Region<T> => {
      const repeater = () => `${whose} \`${field.name}\` (attempts: ${budget})`;
      return {
        retry: true,
        repeater,
        sentence: () => `${repeater()} repeats it after an attempt that may already have taken effect`,
        honors,
        fix,
        source: { node: holder, keys: [field.name] },
        rereads: () => SENT_AGAIN,
        within: callee.id,
        entries: [{ node: callee, held: entry, guards: [] }],
      };
    };
    // A resource writing a retry of its own decides; the same fields of what it
    // depends on are read, in the same order, where it writes none.
    let unwritten = held;
    for (const { fields, read, honoring } of own) {
      for (const { inForce, held: at } of budgets(fields, read, held)) {
        if (inForce.length === 0) continue;
        unwritten = L.and(unwritten, L.not(at));
        for (const { field, budget } of inForce) {
          if (budget === 0) continue;
          const fix: RepeatFix = { kind: "zero-budget", field: field.name, budgetAt: field.budgetAt };
          yield region(budget, field, callee.id, "the resource's own", fix, at, honoring(field.name, at));
        }
      }
    }
    if (L.isFalse(unwritten)) return;
    const names = new Set(own.flatMap(({ fields }) => fields.map(({ name }) => name)));
    /** The dependency's loop honours the marks where the callee's own would: the
     *  callee's code runs the attempts, whichever resource states how many. */
    const both = (name: string, dependency: Honoring<T>, at: T): Honoring<T> => {
      const all = [dependency, ...own.filter(({ fields }) => fields.some((field) => field.name === name)).map(({ honoring }) => honoring(name, at))];
      if (all.some((each) => each.undeclared)) return { held: L.FALSE, undeclared: true };
      const unless = all.find((each) => each.unless !== undefined)?.unless;
      return { held: all.reduce((both, each) => L.and(both, each.held), at), ...(unless !== undefined ? { unless } : {}) };
    };
    for (const edge of world.edgesFrom(callee.id)) {
      const { use, moduleCall, nested, slot } = edge.edge;
      if (moduleCall || nested || use.length === 0 || !use.every((each) => each === "dependency")) continue;
      for (const target of world.targets(edge)) {
        const holder = target.to === undefined ? undefined : world.node(target.to);
        const at = L.and(unwritten, target.held);
        if (!holder || holder.node.type !== "resource" || L.isFalse(at)) continue;
        for (const { fields, read, honoring } of ownRetryFields(holder)) {
          for (const { inForce, held: within } of budgets(fields.filter(({ name }) => names.has(name)), read, at)) {
            for (const { field, budget } of inForce) {
              if (budget === 0) continue;
              const fix: RepeatFix = { kind: "zero-budget", field: field.name, budgetAt: field.budgetAt, on: slot };
              yield region(budget, field, holder.id, `the ${slot}'s`, fix, within, both(field.name, honoring(field.name, within), within));
            }
          }
        }
      }
    }
  }

  /** Every call written at `from`, whenever it is made, and each its arguments
   *  are handed on to, judged against the callee's own retry. */
  function judgeOwnRetries(from: RepeatNode, held: T): void {
    const visited = new Map<string, T>();
    const queue: Item<T>[] = [];
    for (const call of callsOf({ node: from, held, guards: [] }, dispatches)) {
      if (call.args && !call.handedOn) queue.push({ node: call.target, args: call.args, held: call.held, guards: [] });
    }
    while (queue.length > 0) {
      const item = queue.shift()!;
      const key = `${item.node.id}\0${sourceKey(item.args!)}`;
      const prior = visited.get(key) ?? L.FALSE;
      const at = L.and(item.held, L.not(prior));
      if (L.isFalse(at)) continue;
      visited.set(key, L.or(prior, at));
      if (kindOf(item.node).hazard !== undefined) {
        for (const region of ownRetries(item.node, at)) {
          for (const entry of region.entries) judge(region, { ...entry, args: item.args! });
        }
      }
      if (item.node.node.type !== "resource") continue;
      for (const call of callsOf({ ...item, held: at }, dispatches)) {
        if (call.handedOn && call.args) queue.push({ node: call.target, args: call.args, held: call.held, guards: [] });
      }
    }
  }

  if (!world.resources.some((resource) => kindOf(resource).hazard !== undefined)) return [];
  const live = world.resources.filter((resource) => !L.isFalse(world.at(resource)));
  // Retries first: a call both retried and re-run is named by its retry.
  for (const resource of live) for (const region of stepRetries(resource)) walk(region);
  for (const resource of live) {
    judgeOwnRetries(resource, world.at(resource));
    for (const step of world.stepsOf(resource.id)) judgeOwnRetries(step, L.and(world.at(resource), world.at(step)));
  }
  for (const resource of live) for (const region of slotRetries(resource)) walk(region);
  for (const resource of live) for (const region of reruns(resource)) walk(region);

  // -------------------------------------------------------------------------
  // What is reported
  // -------------------------------------------------------------------------

  const out: RepeatFinding<T>[] = [];
  for (const { callee, args, found } of refusals.values()) {
    const anchor = callSite(args);
    const facts = kindOf(callee);
    // A call the entry's modules wrote is one finding, naming the first region
    // it is refused in; any other is one at each region that repeats it.
    const named = new Map<string, T>();
    for (const refusal of found) {
      const { region } = refusal;
      const source = world.node(region.source.node)!;
      if (!anchor && !scope.owned(manifestOf(source))) continue;
      const place = anchor
        ? { node: anchor.node, keys: refusal.member && !writtenByBody(args, refusal.member.keys) ? [...anchor.base, ...refusal.member.keys] : anchor.keys }
        : region.source;
      const under = anchor ? "" : `${place.node}\0${JSON.stringify(place.keys)}`;
      const prior = named.get(under) ?? L.FALSE;
      const held = L.and(refusal.held, L.not(prior));
      if (L.isFalse(held)) continue;
      named.set(under, L.or(prior, held));
      out.push({
        held,
        node: place.node,
        ...(place.keys ? { keys: place.keys } : {}),
        message: (wording) =>
          repeatMessage(
            {
              callee: callee.id,
              hazard: facts.hazard!,
              region: {
                sentence: region.sentence(wording),
                retry: region.retry,
                fix: region.fix,
                ...(region.repeater ? { repeater: region.repeater(wording) } : {}),
              },
              retryable: facts.retryable,
              ...(refusal.barrier ? { barrier: refusal.barrier } : {}),
              notes: refusal.notes,
              guards: refusal.guards,
              marks: facts.marks,
              bare: args.bare === true,
              ...("document" in args.source
                ? { writtenAt: { node: resourceOf(args.from).id, entry: args.entry } }
                : anchor
                  ? {}
                  : { writtenAt: { node: resourceOf(args.from).id, keys: [...placeIn(args.from), ...args.at] } }),
            },
            wording,
          ),
      });
    }
  }
  return out;

  /** Whether a template body wrote what the call holds at `keys`: an expression of
   *  its own stands nowhere in the consumer's file, while the call's site does. */
  function writtenByBody({ source }: Args<T>, keys: Keys): boolean {
    return "node" in source && scope.bodyWriterOf(source.node, keys) !== undefined;
  }

  /** Where a call the entry's own modules wrote is reported: its step, its
   *  slot, or — written in a template body — the entry it dispatches. */
  function callSite(args: Args<T>): { node: string; keys?: Keys; base: Keys } | undefined {
    if ("document" in args.source) {
      return scope.owned(args.source.document) && scope.owned(manifestOf(resourceOf(args.from)))
        ? { node: resourceOf(args.from).id, base: [] }
        : undefined;
    }
    const { node } = args.source;
    const resource = resourceOf(node);
    const base = placeIn(node);
    if (!scope.owned(manifestOf(resource))) return undefined;
    const writer = scope.bodyWriterOf(node, args.at);
    if (writer && !scope.owned(writer)) return undefined;
    return { node: resource.id, keys: node.node.type === "step" ? base : args.at, base };
  }
}

/** That a value computed as a whole may change where a repeat evaluates it again. */
const changing = (reread: Reread): { changes?: true } => (reread.evaluates ? { changes: true } : {});

const inRecord = (record: RecordState | undefined): { record?: RecordState } => (record === undefined ? {} : { record });

const sourceKey = (args: { source: RepeatSource; keys: Keys; from: RepeatNode }): string =>
  JSON.stringify(["node" in args.source ? args.source.node.id : args.from.id, "document" in args.source, args.keys]);

/** A value a manifest does not state: an expression, an embed, or a construct
 *  a definition's own text writes, which each of its consumers decides. */
const isExpression = (value: unknown): boolean => isTaggedSentinel(value) || isCompiledValue(value) || isExpansionSentinel(value);

/** {@link Way.reached} for a mapping handing `self.<path>` on at its `at`-th key,
 *  from what reading it beneath the instance reached. */
const handedDepth = (reached: number | undefined, path: number, at: number): number => {
  const beyond = Math.abs(reached ?? 0) - path;
  if (beyond < 0) return Math.max(0, at - 1);
  return (reached ?? 0) < 0 ? -(at + beyond) : at + beyond;
};

/** Whether a step array sits in the slot `slot`: the slot's own, or one a step
 *  of it nests. */
const inArray = (array: string, slot: string): boolean => array === slot || array.startsWith(`${slot}[`);

const inSlot = (edge: RepeatEdge, slot: Pattern): boolean =>
  edge.edge.slotKeys ? samePattern(edge.edge.slotKeys, slot) : edge.edge.slot === patternText(slot);

/** What an access chain reads, up to its first computed segment. */
const readText = (chain: readonly string[]): string => {
  const computed = chain.indexOf(INDEX_SEGMENT);
  return (computed < 0 ? chain : chain.slice(0, computed)).join(".");
};

/** Whether control reaches an edge's target by a call its holder makes or
 *  registers, rather than only by a detached one. */
const dispatches = (edge: CallGraphEdge): boolean => edge.use.some((use) => use === "call" || isTriggerUse(use));

/** An edge the template's own dispatch adds, rather than one a slot writes. */
const isTemplateDispatch = (edge: RepeatEdge): boolean => edge.edge.slotKeys === undefined && edge.edge.injected !== true && !edge.edge.nested && !edge.edge.coReferrer;
