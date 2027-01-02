/**
 * ONE CONSUMER'S EXPANSION OF A TEMPLATE BODY — the single function the
 * analyzer's consumer check and the kernel's `init()` both call.
 *
 * It owns every structural decision and refusal: each choice decided by the
 * consumer's literal values (read through any chain of bare `self.` /
 * `<binding>.value.` forwards, across a reference into a declaration of the
 * module that wrote it, or into what an importer supplied for a resource input
 * — as written, its kind's defaults filled by one filler
 * over the effective schema — or by a dimension a value is chained to); each
 * repeat iterating the consumer's literal collection in declaration order; each
 * splice keyed per element; and what is refused where the consumer wrote it
 * (`REPEAT_COMPUTED`, `BRANCH_UNDECIDABLE`, `REPEAT_NUMERIC_KEY`,
 * `REPEAT_KEY_DUPLICATE`, and a `targets:` list the expansion leaves naming no
 * entry or starting what is never run).
 *
 * Three seams, nothing else, are the caller's: `declarationAt` — the
 * declaration a reference names and the module it belongs to (the analyzer
 * resolves a name, the kernel a reference in the scope that wrote it or a live
 * instance's declaration); `readDeclaration` — that declaration as a read past
 * the reference sees it (`namedShapeReading`, over each half's declarations);
 * and `emitted`, what an
 * emitted item receives for a value that reads a loop's binding (the analyzer
 * gives the forward marker, the kernel the live value or the expression closed
 * over its bindings). `decidedValue` reads a value computed from its writer's
 * own inputs, in that writer's scope, and `decidedRead` what the body reads of
 * its own module's inputs and needs, from the configuration in force. A
 * presence test (`has(a.b)`, `'b' in a`) asks whether the consumer wrote the
 * key and reads no value.
 *
 * What a decision reads and nothing decides is a value not known: the decision
 * is made over it, and only one depending on it is refused — at each place a
 * consumer wrote such a value, and for one an import binds, at the binding
 * (`ConsumerExpansion.bound`), which the configuration reading refuses once.
 *
 * Browser-safe.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { isCompiledValue, literalStepValue } from "@telorun/sdk";
import { celUnknown } from "@telorun/cel";
import {
  CEL_ENGINE,
  expansionBody,
  isRefSentinel,
  isTaggedSentinel,
  type ExpansionSentinel,
} from "@telorun/templating";
import type { AliasResolver } from "./alias-resolver.js";
import { branchesOf as optionsOf } from "./choice-branches.js";
import { branchForValue, evaluate, evaluatePartially, type WrittenExpression } from "./choice-reading.js";
import {
  EVERYWHERE,
  holdingOf,
  isAlternatives,
  isEverywhere,
  meet,
  type AlternativeOption,
  type Alternatives,
  type ChoiceStep,
  type Holding,
} from "./conditioned-expansion.js";
import { FALSE, TRUE, type Condition, type ConditionSpace } from "./presence-condition.js";
import { inputReadThrough, readDecisionExpression, readsOnlyInputs, withPresenceRead, type ModuleRead, type PresenceTest } from "./decision-reads.js";
import { declaredCelViewAt, declaredViewPaths } from "./declared-cel-view.js";
import type { DeclaredScalarPath } from "./invocation-contract.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import type { ExpansionSite } from "./expansion-sites.js";
import { STAND_IN_SOURCE, isStandInDeclaration } from "./choice-expansion.js";
import { definitionInScope } from "./module-alias-scope.js";
import { injectedNeedOf } from "./need-type.js";
import { bindInputReads, withReplaced, type InputFinding, type OpenRead, type ReadValue } from "./open-reads.js";
import { isInjectedDeclaration } from "./resource-input.js";
import { isResolvedReference } from "./resolved-reference.js";
import { finishedFill, schemaDefaults, type SchemaDefaults } from "./schema-defaults.js";
import { schemaIfJudgement, shapeNodeValidator } from "./schema-if-judgement.js";
import type { NamedShapeLookup } from "./schema-reference.js";
import { gatherPropertySchemas, resolveLocalRef } from "./schema-walk.js";
import { computedValueOf, templateExpressionOf } from "./template-expression.js";
import { templateTargetProblems } from "./template-targets.js";
import { forwardKeys, isIndexedForward, readForwardPath, type ForwardIndex } from "./template-self-forward.js";
import {
  assembleTemplateBody,
  parseKeys,
  walkTemplateBody,
  pathText,
  type ConsumerForward,
  type LoopBinding,
  type LoopElement,
  type LoopInstance,
  type RawTemplateBody,
  type TemplateBodyExpansion,
} from "./template-expansion.js";
import { messageLead } from "./declaration-label.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import type { BindingOutcome, ViewBinding } from "./view-binding.js";
import { printedModuleName } from "./kind-spelling.js";
import type { ConsumerBody } from "./template-forward.js";

const SOURCE = "telo-analyzer";

/** A kind's scalar paths, by its effective schema. */
const scalarPathsBySchema = new WeakMap<object, readonly DeclaredScalarPath[]>();

/** Where a consumer wrote a value. */
export interface Location {
  readonly holder: ResourceManifest;
  readonly keys: readonly (string | number)[];
  /** LIFTED: where it is written in its holder's document, where that differs
   *  from {@link keys} (a choice's branch on the way), and the value itself. */
  readonly written?: readonly (string | number)[];
}

/** LIFTED: a value a forward reads, where it holds and where it is written. */
export interface LiftedForward {
  readonly holder: ResourceManifest;
  readonly value: unknown;
  /** Where the value is in its holder. */
  readonly keys: readonly (string | number)[];
  readonly written: readonly (string | number)[];
  readonly holding: Holding;
}

/** One consumer's expansion of the body its kind runs. */
export interface ConsumerExpansion {
  readonly consumer: ResourceManifest;
  readonly runner: ResourceDefinition;
  readonly expansion: TemplateBodyExpansion;
  /** True when a choice or repeat was refused, leaving the body incomplete:
   *  the refusal is the one report about it. */
  readonly refused: boolean;
  /** Each open value an import binds that a decision needs, where it does:
   *  refused at the binding, once, whoever expands the body. */
  readonly bound: readonly { readonly open: OpenRead; readonly holding: Holding }[];
  /** Where each element its repeats read is written. */
  readonly located: WeakMap<LoopElement, Location>;
  /** The place a consumer wrote the element an instance stands in. */
  readonly locate: (instance: LoopInstance) => Location | undefined;
}

/** A consumer's expanded body, as the view builder reads it. */
export function consumerBody(expansion: ConsumerExpansion | undefined): ConsumerBody | undefined {
  return (
    expansion && {
      definition: expansion.expansion.definition,
      refused: expansion.refused,
      emitted: expansion.expansion.emitted.map((each) => each.at),
    }
  );
}

/** What a reference names, as a seam answers it. */
export interface CrossedDeclaration {
  readonly declaration: ResourceManifest | undefined;
  readonly module: string | undefined;
  /** The module that wrote the reference, where it is not its holder's: a
   *  value forwarded into a body's entry is its consumer's. */
  readonly writer?: { readonly module: string | undefined };
  /** The reference names a resource input of its writer's module: the
   *  declaration its importer supplied, read past wherever it was written. */
  readonly borrowed?: true;
  /** What the reference names is another report's to say, or the run's to
   *  read: a choice reading past it is refused with no report of its own. */
  readonly undecided?: true;
}

/** LIFTED: a declaration a reference names, and where it names it. */
export type HeldCrossing = CrossedDeclaration & { readonly holding: Holding };

export interface ConsumerExpansionEnvironment {
  readonly registry: DefinitionRegistry;
  /** The named shapes a schema `$ref` names; the registry's when absent. */
  readonly shapes?: NamedShapeLookup;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  /** SEAM. The declaration `value` names, when it is a reference: undefined when
   *  it is none; `declaration` undefined when it names nothing; `module` the
   *  module the declaration belongs to. */
  declarationAt(
    value: unknown,
    at: Location,
    consumer: ResourceManifest,
  ): CrossedDeclaration | undefined;
  /** SEAM. A declaration a reference names, as it is read past the reference:
   *  a named shape with its `extends` parents folded. */
  readDeclaration(declaration: ResourceManifest): ResourceManifest;
  /** SEAM. What an emitted item receives for a CEL value that reads a loop's
   *  binding; `forward` is where the consumer wrote the value when the
   *  expression is a bare `<binding>.value.<path>`, and `self` the path it
   *  reads when it is a bare `self` forward indexed by a binding. */
  emitted(
    value: unknown,
    instance: LoopInstance,
    forward: Location | undefined,
    self?: readonly (string | number)[],
  ): unknown;
  /** The value `source`, written in `holder` (`node` its value), has in the
   *  configuration in force, or the open reads it depends on — undefined when
   *  it is not decided and nothing says by what; `keys` where `holder` holds
   *  it. */
  decidedValue(
    holder: ResourceManifest,
    source: string,
    node?: unknown,
    keys?: readonly (string | number)[],
  ): ReadValue | undefined;
  /** What `read`, one `runner`'s body makes of its own module's inputs or
   *  needs, finds in the configuration in force: for a presence test `null` or
   *  something, for a member of what is absent an undefined value. Undefined
   *  when the configuration does not decide it. */
  decidedRead(runner: ResourceManifest, read: ModuleRead): ReadValue | undefined;
  /** `runner` as read in the instance of its module `standing` reaches through
   *  its kind; absent where the seams read one instance's own scope. */
  runnerAt?(runner: ResourceManifest, standing: ResourceManifest): ResourceManifest;
  /** The consumers expanded are views of body entries, each reported apart
   *  from every other. */
  readonly ofViews?: boolean;
  /** True when the `targets:` of a consumer's expansion are judged. */
  judgesTargets(runner: ResourceDefinition): boolean;
  /** LIFTED: the consumer expanded over every configuration at once — its
   *  values the union's, every choice inside them an option node. Read in
   *  place of `declarationAt`, `decidedValue`, `decidedRead` and `emitted`. */
  readonly lift?: ConsumerLift;
}

/** What a consumer expansion over every configuration at once reads. */
export interface ConsumerLift {
  readonly space: ConditionSpace;
  /** Every declaration `value` names, when it is a reference, each with where
   *  it names it; undefined when it is none. */
  declarationsAt(
    value: unknown,
    at: Location,
    consumer: ResourceManifest,
  ): readonly HeldCrossing[] | undefined;
  /** The choices a value read was reached through. */
  choicesRead?(path: readonly ChoiceStep[]): void;
  /** What the unlifted `decidedValue` answers, each where it holds. */
  valueOutcomes(holder: ResourceManifest, source: string): readonly (ReadValue & { readonly holding: Holding })[] | undefined;
  /** What the expression `node` of `holder`, an entry of a body being read
   *  through, holds at `rest` beneath it, as the instance writing it reads it —
   *  `presence`: whether it holds a value there; undefined for a holder no body
   *  wrote. */
  computedAt?(holder: ResourceManifest, node: unknown, rest: readonly string[], presence: boolean): readonly Outcome[] | undefined;
  /** Where the choice `sentinel`, one the declaration `holder` writes, is not
   *  decided, and by what: each option of it stands there, and none is the
   *  value it gives. Two imports of one library decide it apart. */
  undecidedAt?(sentinel: ExpansionSentinel, holder: ResourceManifest): readonly { readonly open: readonly OpenRead[]; readonly condition: Condition }[];
  /** Every option of a choice nothing decides is read: for the expressions a
   *  body's decisions may read, before any is decided. */
  readonly everyOption?: true;
  /** What the unlifted `decidedRead` answers, each where it holds; undefined
   *  when no configuration decides it. */
  readOutcomes(runner: ResourceManifest, read: ModuleRead): readonly (ReadValue & { readonly holding: Holding })[] | undefined;
  /** What an emitted item receives for a value reading a loop's binding:
   *  `forwards` every place it reads, each where it holds; `self` as the
   *  unlifted seam's. */
  emitted(
    value: unknown,
    instance: LoopInstance,
    forwards: readonly LiftedForward[] | undefined,
    self?: readonly (string | number)[],
  ): unknown;
  /** Where a consumer's root is written in its holder's document. */
  writtenAt(consumer: ResourceManifest): readonly (string | number)[];
  /** Whether a holding holds where the expansion is read: absent, wherever its
   *  condition is not FALSE; at a branch no configuration takes, its witness. */
  holds?(holding: Holding): boolean;
  /** Where a consumer is declared: a place two consumers' expansions refuse
   *  is reported for the first present one. Absent, everywhere. */
  presence?(consumer: ResourceManifest): Condition;
}

/** LIFTED: one report of an expansion — the place it is about, where it holds
 *  relative to its consumer's own presence, and what it says past the label of
 *  the declaration it is about. */
export interface HeldReport {
  readonly code: string;
  readonly text: string;
  readonly consumer: ResourceManifest;
  /** The declaration it is about, and the place: `keys` its union keys. */
  readonly at: Location;
  readonly holding: Holding;
  /** A value refused as computed or undecided: what else is found there is its
   *  consequence. */
  readonly refusal: boolean;
  /** A value no configuration decides: a library's own, its own check's to
   *  refuse. */
  readonly open: boolean;
  /** Computed from more than its module's inputs, so no run settles it either. */
  readonly unsettled: boolean;
}

/** LIFTED: a consumer's expansion whose `targets:` are judged where none of
 *  its refusals holds, on the body as each configuration decides it. */
export interface HeldTargets {
  readonly consumer: ResourceManifest;
  readonly runner: ResourceDefinition;
  /** The body expanded over every configuration at once. */
  readonly definition: ResourceManifest;
  /** Where each refusal of the expansion holds. */
  readonly refusals: readonly Holding[];
}

export interface ConsumerExpansionRecords {
  readonly diagnostics: AnalysisDiagnostic[];
  /** Every expression a decision reads in a consumer's own values. */
  readonly reads: WrittenExpression[];
  /** Each value refused as computed or undecided. */
  readonly refused: { holder: ResourceManifest; path: string }[];
  /** The refusals whose value no configuration decides. */
  readonly open: Set<AnalysisDiagnostic>;
  /** LIFTED: every report, each where it holds — in place of `diagnostics`. */
  readonly held: HeldReport[];
  /** LIFTED: every expansion whose `targets:` are judged. */
  readonly targets: HeldTargets[];
}

/** A value a decision reads that is not known, where it is written. */
interface PlacedOpen {
  readonly at: Location;
  readonly reason: string;
  /** No configuration decides it. */
  readonly undecided?: true;
  /** Computed from more than its module's inputs, so no run settles it either. */
  readonly unsettled?: true;
  /** Another report says it, or the run reads it. */
  readonly unreported?: true;
}

/** Why a value a decision reads is not known: where it is written, or the open
 *  read of a module's input an import binds. */
type OpenSource = PlacedOpen | OpenRead;

type Resolved =
  | {
      readonly kind: "value";
      readonly value: unknown;
      readonly at?: Location;
      readonly partial?: true;
      /** Evaluated from an expression, so nothing is written beneath it. */
      readonly computed?: true;
    }
  | { readonly kind: "open"; readonly sources: readonly OpenSource[] };

/** A resolution and where it holds — one, holding everywhere, unless lifted. */
export interface Outcome {
  readonly resolved: Resolved;
  readonly holding: Holding;
}

/** One answer to a presence test: whether the member is there, the value a
 *  membership is asked of instead, or what nothing decides. */
interface PresenceOutcome {
  readonly present?: boolean;
  readonly of?: Resolved;
  readonly open?: readonly OpenSource[];
  readonly holding: Holding;
}

const openAt = (at: Location, reason: string, marks: Omit<PlacedOpen, "at" | "reason"> = {}): Resolved => ({
  kind: "open",
  sources: [{ at, reason, ...marks }],
});

/** What a read of a module's inputs, or a value chained to one, found: each open
 *  read no import binds is `own`'s. */
const resolvedOf = (found: ReadValue, at: Location | undefined, own: (open: OpenRead) => OpenSource): Resolved =>
  found.open
    ? { kind: "open", sources: [...new Set(found.open.map((open) => (open.binding || open.refused ? open : own(open))))] }
    : { kind: "value", value: found.value, computed: true, ...(at ? { at } : {}), ...(found.partial ? { partial: true } : {}) };

/** What a body's expressions hold in one expansion of it. */
export interface BodyWriter {
  /** What the expression `source` holds at `rest` beneath it, in `instance` —
   *  `presence`: whether it holds a value there. */
  partOf(source: string, instance: LoopInstance, rest: readonly string[], presence: boolean): readonly Outcome[];
}

/** Expand consumers' runner bodies, accumulating what is refused. */
export function createConsumerExpander(env: ConsumerExpansionEnvironment): {
  readonly records: ConsumerExpansionRecords;
  expand(
    consumer: ResourceManifest,
    runner: ResourceDefinition,
    sites: ReadonlyMap<unknown, ExpansionSite>,
    standing?: ResourceManifest,
  ): ConsumerExpansion;
  /** What `consumer` gives each expression `runner`'s body reads. For both,
   *  `standing` is the declaration a view stands for, as the body writes it. */
  binding(consumer: ResourceManifest, runner: ResourceDefinition, standing?: ResourceManifest): ViewBinding;
  /** The expressions of the body `runner` runs for `consumer`, as they are read
   *  there: a repeat's elements where `located` places them. */
  writerOf(consumer: ResourceManifest, runner: ResourceDefinition, located?: WeakMap<LoopElement, Location>): BodyWriter;
} {
  const { registry, aliases, aliasesByModule } = env;
  const records: ConsumerExpansionRecords = { diagnostics: [], reads: [], refused: [], open: new Set(), held: [], targets: [] };
  const reported = new Set<string>();

  const lift = env.lift;
  const space = lift?.space;
  const both = (a: Holding, b: Holding): Holding => {
    if (b.path.length > 0) lift?.choicesRead?.(b.path);
    return meet(space, a, b);
  };
  const holds = (h: Holding): boolean => (lift?.holds ? lift.holds(h) : h.condition !== FALSE);
  /** LIFTED: where each (code, place) is reported already. */
  const claimed = new Map<string, Condition | true>();

  const report = (code: string, at: Location, message: string, open = false, holding: Holding = EVERYWHERE, consumer?: ResourceManifest, unsettled = false) => {
    const meta = at.holder.metadata as { name?: unknown; source?: unknown } | undefined;
    const path = pathText(at.keys);
    const key = `${code}\0${String(meta?.name)}\0${String(meta?.source)}\0${path}`;
    if (lift && consumer) {
      // The first report of a place holds where it does; a later one only
      // where no earlier one of the same code there holds.
      const known = env.ofViews ? undefined : claimed.get(key);
      let where = holding;
      if (lift.holds) {
        if (known !== undefined) return;
        claimed.set(key, true);
      } else {
        const present = lift.presence ? space!.and(holding.condition, lift.presence(consumer)) : holding.condition;
        const condition = known === undefined ? present : space!.and(present, space!.not(known as Condition));
        if (condition === FALSE) return;
        claimed.set(key, known === undefined ? present : space!.or(known as Condition, present));
        where = { condition, path: holding.path };
      }
      records.held.push({
        code,
        text: message,
        consumer,
        at,
        holding: where,
        refusal: code === "REPEAT_COMPUTED" || code === "BRANCH_UNDECIDABLE",
        open,
        unsettled,
      });
      return;
    }
    if (reported.has(key)) return;
    reported.add(key);
    if (code === "REPEAT_COMPUTED" || code === "BRANCH_UNDECIDABLE") records.refused.push({ holder: at.holder, path });
    const diagnostic: AnalysisDiagnostic = {
      severity: DiagnosticSeverity.Error,
      code,
      source: SOURCE,
      message: `${reportLead(at.holder)}${message}`,
      data: {
        resource: { kind: at.holder.kind, name: meta?.name },
        ...(typeof meta?.source === "string" ? { filePath: meta.source } : {}),
        path,
      },
    };
    records.diagnostics.push(diagnostic);
    if (open) records.open.add(diagnostic);
  };

  /** How `consumer`'s values are read for `runner`'s body: each chain an
   *  expression reads, and each expression's value — every outcome, each where
   *  it holds. `recording`: the reads are the expansion's, which the
   *  configuration reading takes. */
  const readerOf = (
    consumer: ResourceManifest,
    runner: ResourceDefinition,
    located: WeakMap<LoopElement, Location>,
    recording: boolean,
    standing: ResourceManifest = consumer,
  ) => {
    const registered = runner as unknown as ResourceManifest;
    const runnerDoc = env.runnerAt?.(registered, standing) ?? registered;
    /** What the consumer's `self` holds at `keys`, the last of which its value
     *  leaves out: the one default rule over its kind's schema. */
    let ownDefaults: SchemaDefaults | undefined;
    const selfDefaultAt = (keys: readonly (string | number)[]): unknown => {
      if (!ownDefaults) {
        const kind = definitionInScope<ResourceDefinition>(registry, consumer.kind, consumer.metadata, aliases, aliasesByModule);
        const schema = (kind ? registry.effectiveSchemaOf(kind) : undefined) as Record<string, any> | undefined;
        const external = env.shapes ?? registry.shapeLookup;
        ownDefaults = schemaDefaults(schema ?? {}, {
          external,
          read: (part) => structuredClone(part.schema.default),
          decide: schemaIfJudgement(shapeNodeValidator(external), { unknown: isAlternatives }),
        });
      }
      // What the consumer holds above the member, which an `if` there reads.
      const path: unknown[] = [];
      let node: unknown = consumer;
      for (const key of keys.slice(0, -1)) {
        path.push(node);
        node = node !== null && typeof node === "object" ? (node as Record<string | number, unknown>)[key] : undefined;
      }
      path.push(node);
      const defaults = ownDefaults;
      return finishedFill(() => defaults.missingAt(keys, [], path), undefined);
    };
    /** The schema default of a field `holder`'s kind declares at `keys`. A
     *  declaration read past a reference is read as it always was. */
    const defaultAt = (holder: ResourceManifest, keys: readonly (string | number)[]): unknown => {
      if (holder === consumer) return selfDefaultAt(keys);
      const kind = definitionInScope<ResourceDefinition>(registry, holder.kind, holder.metadata, aliases, aliasesByModule);
      const schema = kind ? (registry.effectiveSchemaOf(kind) as Record<string, any> | undefined) : undefined;
      let node: Record<string, any> | undefined = schema;
      for (const key of keys) {
        if (!node) return undefined;
        node = resolveLocalRef(node, schema!);
        if (!node) return undefined;
        if (typeof key === "number") node = node.items;
        else {
          const property = gatherPropertySchemas(node, schema).find(([name]) => name === key)?.[1];
          node = property ?? (typeof node.additionalProperties === "object" ? node.additionalProperties : undefined);
        }
      }
      return node && Object.hasOwn(node, "default") ? node.default : undefined;
    };

    /** A value written at `at`, as an expression reads it: the step engine's
     *  literal rule, then the representation its kind declares there. */
    const celView = (value: unknown, at: Location | undefined): unknown => {
      const literal = literalStepValue(value);
      return at ? declaredCelViewAt(literal, at.keys, scalarsOf(at.holder)) : literal;
    };
    const scalarsOf = (holder: ResourceManifest): readonly DeclaredScalarPath[] => {
      const kind = definitionInScope<ResourceDefinition>(registry, holder.kind, holder.metadata, aliases, aliasesByModule);
      const schema = kind ? (registry.effectiveSchemaOf(kind) as Record<string, any> | undefined) : undefined;
      if (!schema) return [];
      let paths = scalarPathsBySchema.get(schema);
      if (!paths) {
        paths = declaredViewPaths(schema, registry.shapeLookup);
        scalarPathsBySchema.set(schema, paths);
      }
      return paths;
    };

    /** `segments` read down from `start`, which `at` locates — every outcome,
     *  each where it holds (one, everywhere, unless lifted). `presence`: each
     *  outcome says whether a value is there, and reads none. */
    const navigate = (start: unknown, at: Location, segments: readonly string[], within: Holding = EVERYWHERE, presence = false): Outcome[] => {
      type State = {
        node: unknown;
        holder: ResourceManifest;
        keys: (string | number)[];
        written: (string | number)[] | undefined;
        holding: Holding;
      };
      const out: Outcome[] = [];
      const step = (state: State, i: number): void => {
        let { node, holder, keys, written, holding } = state;
        // A lifted value a choice decides: each of its options in turn.
        if (isAlternatives(node)) {
          for (const option of node.options) {
            let h = both(holding, holdingOf(option));
            for (const { open, condition } of lift?.undecidedAt ? undecidedOf(node, option, (sentinel) => lift.undecidedAt!(sentinel, holder)) : []) {
              const unknown = both(h, { condition, path: [] });
              if (holds(unknown)) {
                const own: PlacedOpen = { at: { holder, keys }, reason: `a choice nothing decides gives it`, undecided: true };
                out.push({ resolved: resolvedOf({ open }, undefined, () => own), holding: unknown });
              }
              h = { condition: space!.and(h.condition, space!.not(condition)), path: h.path };
            }
            if (!holds(h)) continue;
            const value = option.present ? option.value : i > 0 ? defaultAt(holder, keys) : undefined;
            step({ node: value, holder, keys, written: option.present && option.moved ? [...option.at] : written, holding: h }, i);
          }
          return;
        }
        if (i === segments.length) {
          finish({ node, holder, keys, written, holding });
          return;
        }
        const segment = segments[i]!;
        // A reference may still be the `!ref` its writer wrote (lifted, or a
        // dependency's declaration as written).
        const crossable = isRefSentinel(node) || !isTaggedSentinel(node);
        if (crossable && !isCompiledValue(node)) {
          const location = { holder, keys, ...(written ? { written } : {}) };
          const crossings = lift
            ? lift.declarationsAt(node, location, consumer)
            : (() => {
                const crossed = env.declarationAt(node, location, consumer);
                return crossed && [{ ...crossed, holding: EVERYWHERE }];
              })();
          if (crossings) {
            for (const crossed of crossings) {
              const h = both(holding, crossed.holding);
              if (!holds(h)) continue;
              if (!crossed.declaration || isUnread(crossed.declaration)) {
                out.push({
                  resolved: openAt({ holder, keys }, `the reference names nothing`, crossed.undecided || crossed.declaration ? { unreported: true } : {}),
                  holding: h,
                });
                continue;
              }
              // A crossing stays in the module that wrote the reference, which
              // a borrowed resource input's supply extends.
              if (crossed.module !== (crossed.writer ? crossed.writer.module : moduleOf(holder)) && !crossed.borrowed) {
                out.push({
                  resolved: openAt(
                    { holder, keys },
                    `it crosses into a declaration of module '${crossed.module === undefined ? "<entry>" : printedModuleName(crossed.module)}', whose configuration is not this one's to decide`,
                  ),
                  holding: h,
                });
                continue;
              }
              descend(
                { node: env.readDeclaration(crossed.declaration), holder: crossed.declaration, keys: [], written: lift ? [] : undefined, holding: h },
                i,
                segment,
              );
            }
            return;
          }
        }
        descend({ node, holder, keys, written, holding }, i, segment);
      };
      const descend = (state: State, i: number, segment: string): void => {
        const { node, holder, keys, written, holding } = state;
        if (isTaggedSentinel(node) || isCompiledValue(node)) {
          const computed = lift?.computedAt?.(holder, node, segments.slice(i), presence);
          if (computed) pushHeld(computed, holding);
          else out.push({ resolved: openAt({ holder, keys }, `it is computed`, isUndecidedChoice(node) || templateExpressionOf(node) ? { unreported: true } : {}), holding });
          return;
        }
        if (!node || typeof node !== "object") {
          out.push({ resolved: { kind: "value", value: undefined }, holding });
          return;
        }
        const key = Array.isArray(node) ? Number(segment) : segment;
        const next = Array.isArray(node) ? node[key as number] : (node as Record<string, unknown>)[segment];
        const nextKeys = [...keys, key];
        const value = next === undefined && holder !== undefined ? defaultAt(holder, nextKeys) : next;
        step({ node: value, holder, keys: nextKeys, written: written && [...written, key], holding }, i + 1);
      };
      const pushHeld = (outcomes: readonly Outcome[], holding: Holding): void => {
        for (const outcome of outcomes) {
          const h = both(holding, outcome.holding);
          if (holds(h)) out.push({ resolved: outcome.resolved, holding: h });
        }
      };
      const finish = (state: State): void => {
        const { node, holder, keys, written, holding } = state;
        const location = { holder, keys, ...(written ? { written } : {}) };
        if (isUndecidedChoice(node)) {
          out.push({ resolved: openAt({ holder, keys }, `no configuration decides it`, { unreported: true }), holding });
          return;
        }
        if (presence) {
          const computed = isTaggedSentinel(node) || isCompiledValue(node) ? lift?.computedAt?.(holder, node, [], true) : undefined;
          pushHeld(computed ?? [{ resolved: { kind: "value", value: node !== undefined }, holding: EVERYWHERE }], holding);
          return;
        }
        // A reference is data the consumer wrote: the value, not a computation.
        if (isRefSentinel(node)) {
          out.push({ resolved: { kind: "value", value: node, at: location }, holding });
          return;
        }
        // What the body wrote, the kernel evaluates as it expands the body.
        if (templateExpressionOf(node)) {
          const known = computedValueOf(node);
          out.push({
            resolved: known
              ? { kind: "value", value: known.value, at: location, computed: true }
              : openAt({ holder, keys }, `it is computed`, { unreported: true }),
            holding,
          });
          return;
        }
        if (isTaggedSentinel(node) || isCompiledValue(node)) {
          const computed = lift?.computedAt?.(holder, node, [], false);
          if (computed) {
            pushHeld(computed, holding);
            return;
          }
          const source = celSource(node);
          const undecided: PlacedOpen = {
            at: { holder, keys },
            reason: `it is computed, and no configuration decides it`,
            undecided: true,
            ...(source === undefined || !readsOnlyInputs(source) ? { unsettled: true } : {}),
          };
          if (source !== undefined) {
            if (recording) records.reads.push({ holder, source });
            const decided = lift ? undefined : env.decidedValue(holder, source, node, keys);
            const found = lift ? lift.valueOutcomes(holder, source) : decided && [{ ...decided, holding: EVERYWHERE }];
            if (found) {
              pushHeld(found.map((each) => ({ resolved: resolvedOf(each, location, () => undecided), holding: each.holding })), holding);
              return;
            }
          }
          out.push({ resolved: { kind: "open", sources: [undecided] }, holding });
          return;
        }
        out.push({ resolved: { kind: "value", value: node, at: location }, holding });
      };
      const written = lift ? (at.written ? [...at.written] : [...at.keys]) : undefined;
      step({ node: start, holder: at.holder, keys: [...at.keys], written, holding: within }, 0);
      return out;
    };

    /** What a chain an expression reads resolves to, in `instance` —
     *  `presence`: whether it holds a value. */
    const resolveChain = (chain: readonly string[], instance: LoopInstance, presence = false): Outcome[] | undefined => {
      const held = (value: unknown): Outcome[] => [{ resolved: { kind: "value", value: presence ? value !== undefined : value }, holding: EVERYWHERE }];
      const [root, ...rest] = chain;
      if (root === "self") {
        return navigate(consumer, { holder: consumer, keys: [], ...(lift ? { written: lift.writtenAt(consumer) } : {}) }, rest, EVERYWHERE, presence);
      }
      for (let i = instance.length - 1; i >= 0; i--) {
        const frame = instance[i]!;
        if (frame.binding.name !== root) continue;
        if (rest[0] === "key") return held(frame.element.key);
        if (rest[0] === "index") return held(BigInt(frame.element.index));
        const at = rest[0] === "value" ? located.get(frame.element) : undefined;
        return at ? navigate(frame.element.value, at, rest.slice(1), EVERYWHERE, presence) : held(undefined);
      }
      return undefined;
    };

    /** A value an expression reads whole, each part of it the consumer computes
     *  a value not known — but what a view recorded of one its body wrote. */
    const boundValue = (value: unknown, at: Location | undefined): { readonly value: unknown; readonly replaced: boolean } =>
      withReplaced(celView(value, at), (part) => {
        if (!at || isRefSentinel(part) || !(isTaggedSentinel(part) || isCompiledValue(part))) return undefined;
        const unreported = isUndecidedChoice(part) || templateExpressionOf(part);
        return (
          computedValueOf(part) ?? {
            value: celUnknown([
              { at: { holder: at.holder, keys: at.keys }, reason: `a part of it is computed`, undecided: true, ...(unreported ? { unreported: true } : {}) } satisfies OpenSource,
            ]),
          }
        );
      });

    /** What `test` answers in `instance`: `present`, or the value a membership
     *  over anything but a map or a declaration is asked of. */
    const presenceOutcomes = (test: PresenceTest, instance: LoopInstance): PresenceOutcome[] | undefined => {
      const answered = ({ resolved, holding }: Outcome): PresenceOutcome =>
        resolved.kind === "open" ? { open: resolved.sources, holding } : { present: resolved.value === true, holding };
      if (!test.membership) return resolveChain([...test.of, test.member], instance, true)?.map(answered);
      return resolveChain(test.of, instance)?.flatMap(({ resolved, holding }): PresenceOutcome[] => {
        if (resolved.kind === "open") return [{ open: resolved.sources, holding }];
        const { value, at, computed } = resolved;
        if (value === undefined) return [{ present: false, holding }];
        if (!at || computed || value === null || typeof value !== "object" || Array.isArray(value)) return [{ of: resolved, holding }];
        return navigate(value, at, [test.member], holding, true).map(answered);
      });
    };

    /** `source`'s value in `instance` — every outcome, each where it holds —
     *  or what it depends on that no configuration decides. */
    const valueIn = (source: string, instance: LoopInstance): Outcome[] => {
      const expression = readDecisionExpression(source);
      // Each read's outcomes, combined: one activation per combination.
      interface Combination {
        readonly activation: Record<string, unknown>;
        readonly findings: readonly InputFinding[];
        /** What each presence test decided so far answers. */
        readonly presence: readonly { readonly test: PresenceTest; readonly answer: unknown }[];
        readonly partial: boolean;
        readonly holding: Holding;
      }
      let combinations: Combination[] = [{ activation: {}, findings: [], presence: [], partial: false, holding: EVERYWHERE }];
      const combine = <T extends { readonly holding: Holding }>(outcomes: readonly T[], taking: (each: Combination, outcome: T) => Omit<Combination, "holding">) => {
        combinations = combinations.flatMap((each) =>
          outcomes.flatMap((outcome) => {
            const holding = both(each.holding, outcome.holding);
            return holds(holding) ? [{ ...taking(each, outcome), holding }] : [];
          }),
        );
      };
      /** `each` with what a chain at `path` resolved to bound there. */
      const reading = (each: Combination, path: readonly string[], found: Resolved): Combination => {
        if (found.kind === "open") return { ...each, partial: true, activation: withAt(each.activation, path, celUnknown(found.sources)) };
        const { value, replaced } = boundValue(found.value, found.at);
        return { ...each, activation: withAt(each.activation, path, value), partial: each.partial || replaced || found.partial === true };
      };
      const root: Location = { holder: consumer, keys: [] };
      for (const read of expression.reads) {
        if (read.class === "call") continue;
        if (read.class === "open" && read.presence) {
          const test = read.presence;
          combine(presenceOutcomes(test, instance) ?? [], (each, { present, open, of }) =>
            of
              ? reading(each, test.of, of)
              : { ...each, partial: each.partial || open !== undefined, presence: [...each.presence, { test, answer: open ? celUnknown(open) : present }] },
          );
          continue;
        }
        const through = read.class === "open" ? inputReadThrough(read) : undefined;
        if (read.class === "open" && !through) {
          const resolved = resolveChain(read.through, instance);
          if (!resolved) {
            // A whole block read by a computed name: none of it is known.
            if (!MODULE_ROOTS.has(read.through[0]!)) continue;
            const unknown: OpenSource = { at: root, reason: `it reads '${read.chain}', which is not known before boot` };
            combine([{ holding: EVERYWHERE }], (each) => ({ ...each, partial: true, activation: withAt(each.activation, read.through, celUnknown([unknown])) }));
            continue;
          }
          combine(resolved, (each, { resolved: found }) => reading(each, read.through, found));
          continue;
        }
        const of: ModuleRead = through ? { class: "input", read: through } : (read as ModuleRead);
        const decided = lift ? undefined : env.decidedRead(runnerDoc, of);
        const outcomes = lift ? lift.readOutcomes(runnerDoc, of) : decided && [{ ...decided, holding: EVERYWHERE }];
        if (!outcomes) continue;
        combine(outcomes, (each, { holding, ...found }) => {
          const partial = each.partial || found.open !== undefined || found.partial === true;
          if (of.class === "input") return { ...each, findings: [...each.findings, { read: of.read, found }], partial };
          return { ...each, activation: withAt(each.activation, of.chain.split("."), found.value), partial };
        });
      }
      return combinations.map(({ activation: own, findings, presence, partial, holding }): Outcome => {
        const activation = { ...own };
        bindInputReads(activation, findings);
        try {
          const decided = withPresenceRead(source, presence, activation);
          const found: ReadValue = partial ? evaluatePartially(decided, activation) : { value: evaluate(decided, activation) };
          // A value's own parts not known are placed already.
          return { resolved: resolvedOf(found, undefined, (open) => ("at" in open ? (open as unknown as OpenSource) : { at: root, reason: open.reason })), holding };
        } catch (error) {
          return { resolved: openAt(root, `it does not evaluate: ${error instanceof Error ? error.message : String(error)}`), holding };
        }
      });
    };

    /** What the expression `source` of the body holds at `rest` beneath it: a
     *  bare chain's value is read on where it is written. */
    const partOf = (source: string, instance: LoopInstance, rest: readonly string[], presence: boolean): readonly Outcome[] => {
      const path = readForwardPath(source);
      const keys = path && forwardKeys(path, (name) => bindingIndexOf(instance, name));
      const forwarded =
        path && keys ? resolveChain([path.root, ...(path.root === "self" ? [] : ["value"]), ...keys.map(String), ...rest], instance, presence) : undefined;
      if (forwarded) return forwarded;
      // Anything else the body computes is there, whatever it holds.
      if (presence && rest.length === 0) return [{ resolved: { kind: "value", value: true }, holding: EVERYWHERE }];
      return valueIn(source, instance).map((outcome) => {
        const { resolved, holding } = outcome;
        if (resolved.kind === "open" || rest.length === 0) return outcome;
        let value: unknown = resolved.value;
        for (const key of rest) value = value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
        return { resolved: { kind: "value", value: presence ? value !== undefined : value, computed: true, ...(resolved.partial ? { partial: true } : {}) }, holding };
      });
    };

    return { navigate, resolveChain, valueIn, celView, partOf };
  };

  /** What `consumer` gives the expressions `runner`'s body reads, as its
   *  expansion reads them, each memoized. */
  const binding = (consumer: ResourceManifest, runner: ResourceDefinition, standing?: ResourceManifest): ViewBinding => {
    let reader: ReturnType<typeof readerOf> | undefined;
    const known = new Map<string, readonly BindingOutcome[]>();
    return {
      outcomesOf: (source) => {
        let outcomes = known.get(source);
        if (outcomes) return outcomes;
        reader ??= readerOf(consumer, runner, new WeakMap(), false, standing);
        outcomes = reader.valueIn(source, []).map(({ resolved, holding }): BindingOutcome =>
          resolved.kind === "open" ? { open: true, ...holding } : { value: resolved.value, ...holding },
        );
        known.set(source, outcomes);
        return outcomes;
      },
    };
  };

  const expand = (
    consumer: ResourceManifest,
    runner: ResourceDefinition,
    sites: ReadonlyMap<unknown, ExpansionSite>,
    standing?: ResourceManifest,
  ): ConsumerExpansion => {
    const runnerDoc = runner as unknown as ResourceManifest;
    const located = new WeakMap<LoopElement, Location>();
    const bindings = new Map<ExpansionSite, LoopBinding>();
    let refusals = 0;
    /** LIFTED: where each refusal holds. */
    const refusedWhere: Holding[] = [];
    const bound: { open: OpenRead; holding: Holding }[] = [];
    const refuse = (code: string, at: Location, message: string, source?: PlacedOpen, holding: Holding = EVERYWHERE) => {
      refusals++;
      if (lift) refusedWhere.push(holding);
      if (!source?.unreported) report(code, at, message, source?.undecided === true, holding, consumer, source?.unsettled === true);
    };
    /** Refuses each value of `sources` a decision needs: where the consumer
     *  wrote it, as `text` words it, and what an import binds at the binding. */
    const refuseOpen = (sources: readonly OpenSource[], code: string, holding: Holding, text: (reason: string) => string) => {
      for (const source of sources) {
        if ("at" in source) {
          refuse(code, source.at, text(source.reason), source, holding);
          continue;
        }
        refusals++;
        bound.push({ open: source, holding });
        if (lift) refusedWhere.push(holding);
      }
    };
    const bindingOf = (site: ExpansionSite): LoopBinding => {
      const known = bindings.get(site);
      if (known) return known;
      const body = expansionBody(site.value as ExpansionSentinel);
      const binding: LoopBinding = {
        name: typeof body.as === "string" ? body.as : "each",
        sentinel: site.value as ExpansionSentinel,
        site: parseKeys(site.path),
        keyed: false,
        element: undefined,
      };
      bindings.set(site, binding);
      return binding;
    };

    const { navigate, resolveChain, valueIn, celView } = readerOf(consumer, runner, located, true, standing);

    /** The key a splice's element emits in `instance` — every outcome, each
     *  where it holds; undefined leaves the element out there. */
    const keysOf = (
      sentinel: ExpansionSentinel,
      instance: LoopInstance,
      within: Holding = EVERYWHERE,
    ): { key: string | undefined; holding: Holding }[] => {
      const written = (sentinel as Record<string, unknown>).key;
      if (typeof written === "string") return [{ key: written, holding: EVERYWHERE }];
      const source = celSource(written);
      if (source === undefined) return [{ key: undefined, holding: EVERYWHERE }];
      const element = instance[instance.length - 1]?.element;
      const elementAt = element ? located.get(element) : undefined;
      return valueIn(source, instance).map(({ resolved, holding }) => {
        if (resolved.kind === "open") {
          refuseOpen(resolved.sources, "REPEAT_COMPUTED", both(within, holding), (reason) =>
            `the key ${runnerLabel(runner)} splices this element under reads a value that ${reason}. ` +
              `A splice's key reads only the element's literal parts and its binding.`);
          return { key: undefined, holding };
        }
        if (typeof resolved.value !== "string") return { key: undefined, holding };
        if (isIntegerLike(resolved.value) && elementAt) {
          refuse("REPEAT_NUMERIC_KEY", elementAt,
            `this element is spliced under the integer-like key '${resolved.value}', which a map orders ` +
              `numerically rather than as written. Choose a key that is not an integer.`, undefined, both(within, holding));
        }
        return { key: resolved.value, holding };
      });
    };

    /** The branch of each outcome of the choice `sentinel` in `instance`. */
    const branchesOf = (
      sentinel: ExpansionSentinel,
      instance: LoopInstance,
      within: Holding = EVERYWHERE,
    ): { branch: string | null; holding: Holding }[] | undefined => {
      const site = sites.get(sentinel);
      if (!site) return undefined;
      const tag = site.construct === "if" ? "if" : "switch";
      const written = (sentinel as Record<string, unknown>)[tag];
      if (!isTaggedSentinel(written) && !isCompiledValue(written)) {
        const branch = branchForValue(sentinel, tag, written);
        return branch === undefined ? undefined : [{ branch, holding: EVERYWHERE }];
      }
      const source = celSource(written);
      if (source === undefined) return undefined;
      const out: { branch: string | null; holding: Holding }[] = [];
      for (const value of valueIn(source, instance)) {
        if (value.resolved.kind === "open") {
          refuseOpen(value.resolved.sources, "BRANCH_UNDECIDABLE", both(within, value.holding), (reason) =>
            `a choice of ${runnerLabel(runner)} is decided by this value when the instance is created, but ` +
              `${reason}. Write a literal here, or a '!cel' reading only inputs whose values are decided ` +
              `before boot (an 'enum', 'const' or boolean variable, a member an 'enum' argument binds, a presence test).`);
          // Undecided, the choice contributes nothing: its refusal is the one report.
          const options = lift?.everyOption ? optionsOf({ sentinel, tag }).map(([branch]) => branch) : [null];
          for (const branch of options) out.push({ branch, holding: value.holding });
          continue;
        }
        const branch = branchForValue(sentinel, tag, value.resolved.value);
        if (branch === undefined) return undefined;
        out.push({ branch, holding: value.holding });
      }
      return out;
    };

    const locate = (instance: LoopInstance): Location | undefined => {
      const element = instance[instance.length - 1]?.element;
      return element ? located.get(element) : undefined;
    };

    /** The elements one resolved collection holds — lifted, each where it is an
     *  element at its index. */
    const elementsOf = (
      collection: unknown,
      at: Location,
      holding: Holding,
      out: LoopElement[],
      keyed: { value: boolean },
      within: Holding,
    ): void => {
      const written = (key: string | number, option?: { at: readonly (string | number)[]; moved: boolean }) =>
        lift ? { written: option?.moved ? [...option.at] : [...(at.written ?? at.keys), key] } : {};
      const entries: [string | number, unknown][] = Array.isArray(collection)
        ? collection.map((value, i) => [i, value])
        : Object.keys(collection as Record<string, unknown>).map((key) => [key, (collection as Record<string, unknown>)[key]]);
      keyed.value = !Array.isArray(collection);
      // Where each element stands: an item a choice may leave out moves every
      // later one, so each index is held where the items before it leave it.
      let states: { index: number; holding: Holding }[] = [{ index: 0, holding }];
      for (const [key, value] of entries) {
        const elementAt = { holder: at.holder, keys: [...at.keys, key] };
        const options = isAlternatives(value)
          ? value.options.map((option) => ({ option, holding: holdingOf(option) }))
          : [{ option: undefined, holding: EVERYWHERE }];
        const next: { index: number; holding: Holding }[] = [];
        for (const state of states) {
          for (const { option, holding: own } of options) {
            const h = both(state.holding, own);
            if (!holds(h)) continue;
            if (option && !option.present) {
              next.push({ index: state.index, holding: h });
              continue;
            }
            const item = option ? option.value : value;
            const location = { ...elementAt, ...written(key, option) };
            if (typeof key === "string" && isIntegerLike(key)) {
              refuse("REPEAT_NUMERIC_KEY", elementAt,
                `'${key}' is an integer-like key of a map ${runnerLabel(runner)} repeats over. Such keys are ` +
                  `ordered numerically, not as written, so the order the repeat emits in would not be the ` +
                  `one written here. Give it a key that is not an integer.`, undefined, both(within, h));
            }
            const element: LoopElement = {
              ...(typeof key === "string" ? { key } : {}),
              index: state.index,
              value: item,
              view: celView(item, elementAt),
              ...(lift && !isEverywhere(h) ? { holding: h } : {}),
            };
            located.set(element, location);
            out.push(element);
            next.push({ index: state.index + 1, holding: h });
          }
        }
        states = mergeStates(next);
      }
    };
    /** States at one index, one: where any of them holds. */
    const mergeStates = (states: { index: number; holding: Holding }[]) => {
      const byIndex = new Map<number, Holding>();
      for (const { index, holding } of states) {
        const known = byIndex.get(index);
        byIndex.set(
          index,
          !known
            ? holding
            : {
                condition: space ? space.or(known.condition, holding.condition) : known.condition,
                path: known.path.filter((step: ChoiceStep) => holding.path.includes(step)),
              },
        );
      }
      return [...byIndex].map(([index, holding]) => ({ index, holding }));
    };

    const raw = walkTemplateBody(runnerDoc, {
      positionOf: (sentinel) => sites.get(sentinel)?.position,
      ...(lift ? { space: lift.space, branches: branchesOf } : {}),
      decide: (sentinel, instance) => {
        const outcomes = branchesOf(sentinel, instance);
        return outcomes?.[0]?.branch;
      },
      elements: (sentinel, instance, within = EVERYWHERE) => {
        const site = sites.get(sentinel);
        if (!site) return undefined;
        const binding = bindingOf(site);
        const source = celSource((sentinel as Record<string, unknown>).in);
        const chain = source === undefined ? undefined : forwardChain(source, instance);
        if (!chain) return undefined;
        const resolved = resolveChain(chain, instance);
        if (!resolved) return undefined;
        const elements: LoopElement[] = [];
        const keyed = { value: false };
        for (const outcome of resolved) {
          const r = outcome.resolved;
          if (r.kind === "open") {
            refuseOpen(r.sources, "REPEAT_COMPUTED", both(within, outcome.holding), (reason) =>
              `${runnerLabel(runner)} repeats over this value, but ${reason}. A repeat's source is a ` +
                `collection written literally, so the analysis knows every element before boot; write the ` +
                `elements out here.`);
            if (!lift) return { binding, elements: [] };
            continue;
          }
          if (r.at && r.value !== undefined && !isLiteralCollection(r.value)) {
            refuse("REPEAT_COMPUTED", r.at,
              `${runnerLabel(runner)} repeats over this value, but it is not a collection written literally.`,
              undefined, both(within, outcome.holding));
            if (!lift) return { binding, elements: [] };
            continue;
          }
          if (r.value === undefined || r.value === null || !r.at) continue;
          elementsOf(r.value, r.at, outcome.holding, elements, keyed, within);
        }
        return { binding: { ...binding, keyed: keyed.value }, elements };
      },
      ...(lift
        ? {
            keys: (sentinel: ExpansionSentinel, instance: LoopInstance, within?: Holding) =>
              keysOf(sentinel, instance, within).flatMap((k) => (k.key === undefined ? [] : [{ key: k.key, holding: k.holding }])),
          }
        : {}),
      key: (sentinel, instance) => keysOf(sentinel, instance)[0]?.key,
      emitted: (value, instance) => {
        const source = celSource(value);
        const path = source === undefined ? undefined : readForwardPath(source);
        const keys = path && forwardKeys(path, (name) => bindingIndexOf(instance, name));
        if (path?.root === "self") {
          const self = keys && isIndexedForward(path) ? keys : undefined;
          return lift ? lift.emitted(value, instance, undefined, self) : env.emitted(value, instance, undefined, self);
        }
        const frame = path && keys ? [...instance].reverse().find((f) => f.binding.name === path.root) : undefined;
        const at = frame ? located.get(frame.element) : undefined;
        const rest = keys ?? [];
        if (lift) {
          const forwards = at
            ? navigate(frame!.element.value, at, rest.map(String)).flatMap((o) =>
                o.resolved.kind === "value" && o.resolved.at
                  ? [{
                      holder: o.resolved.at.holder,
                      value: o.resolved.value,
                      keys: o.resolved.at.keys,
                      written: o.resolved.at.written ?? o.resolved.at.keys,
                      holding: o.holding,
                    }]
                  : [],
              )
            : undefined;
          return lift.emitted(value, instance, forwards);
        }
        const forward = at ? { holder: at.holder, keys: [...at.keys, ...rest] } : undefined;
        return env.emitted(value, instance, forward);
      },
    });

    const expansion = assembleTemplateBody(raw);
    if (lift) {
      for (const duplicate of heldDuplicateSplicedKeys(raw, space!, holds, lift.holds !== undefined)) {
        const at = locate(duplicate.instance);
        if (!at) continue;
        refuse("REPEAT_KEY_DUPLICATE", at, duplicateKeyText(duplicate.key), undefined, duplicate.holding);
      }
      // Judged where none of the expansion's refusals holds.
      if (env.judgesTargets(runner)) {
        records.targets.push({ consumer, runner, definition: expansion.definition, refusals: refusedWhere });
      }
      return { consumer, runner, expansion, refused: refusals > 0, bound, located, locate };
    }
    for (const d of duplicateSplicedKeys(expansion, locate)) {
      refusals++;
      records.diagnostics.push(d);
    }
    // A body the expansion left undecided has no `targets:` to judge: its
    // refusal is the one report.
    if (refusals === 0 && env.judgesTargets(runner)) {
      for (const problem of consumerTargetProblems(registry, aliases, aliasesByModule, runner, expansion.definition)) {
        report(problem.code, { holder: consumer, keys: [] }, problem.text);
      }
    }
    return { consumer, runner, expansion, refused: refusals > 0, bound, located, locate };
  };

  const writerOf = (consumer: ResourceManifest, runner: ResourceDefinition, located: WeakMap<LoopElement, Location> = new WeakMap()): BodyWriter =>
    readerOf(consumer, runner, located, true);

  return { records, expand, binding, writerOf };
}

/** Each spliced key emitted twice in one mapping, or beside a literal key of
 *  it, as `REPEAT_KEY_DUPLICATE` at the consumer's element. */
function duplicateSplicedKeys(
  expansion: TemplateBodyExpansion,
  locate: (instance: LoopInstance) => Location | undefined,
): AnalysisDiagnostic[] {
  const out: AnalysisDiagnostic[] = [];
  const seen = new Map<string, Set<string>>();
  for (const spliced of expansion.splicedKeys) {
    const container = pathText(spliced.container);
    const keys = seen.get(container) ?? new Set(expansion.literalKeys.get(container) ?? []);
    seen.set(container, keys);
    if (!keys.has(spliced.key)) {
      keys.add(spliced.key);
      continue;
    }
    const at = locate(spliced.instance);
    if (!at) continue;
    const meta = at.holder.metadata as { name?: unknown; source?: unknown } | undefined;
    out.push({
      severity: DiagnosticSeverity.Error,
      code: "REPEAT_KEY_DUPLICATE",
      source: SOURCE,
      message: `${reportLead(at.holder)}${duplicateKeyText(spliced.key)}`,
      data: {
        resource: { kind: at.holder.kind, name: meta?.name },
        ...(typeof meta?.source === "string" ? { filePath: meta.source } : {}),
        path: pathText(at.keys),
      },
    });
  }
  return out;
}

function duplicateKeyText(key: string): string {
  return (
    `this element is spliced under the key '${key}', which another entry of the same mapping already holds. ` +
    `Each element's key must be unique, and differ from every key written beside the splice.`
  );
}

/** LIFTED: each spliced key emitted where an earlier element of the same
 *  mapping, or a key written beside the splice, already holds it — where both
 *  hold. At a witness (`witness`), every record holds there. */
function heldDuplicateSplicedKeys(
  raw: RawTemplateBody,
  space: ConditionSpace,
  holds: (holding: Holding) => boolean,
  witness: boolean,
): { key: string; instance: LoopInstance; holding: Holding }[] {
  const out: { key: string; instance: LoopInstance; holding: Holding }[] = [];
  const taken = new Map<string, Map<string, Condition>>();
  const takenIn = (container: string) => {
    let known = taken.get(container);
    if (!known) taken.set(container, (known = new Map()));
    return known;
  };
  for (const { item, holding } of raw.literalKeys) {
    if (!holds(holding)) continue;
    const known = takenIn(pathText(item.container));
    for (const key of item.keys) known.set(key, witness ? TRUE : space.or(known.get(key) ?? FALSE, holding.condition));
  }
  for (const { item, holding } of raw.splicedKeys) {
    if (!holds(holding)) continue;
    const known = takenIn(pathText(item.container));
    const earlier = known.get(item.key);
    if (witness) {
      if (earlier !== undefined) out.push({ key: item.key, instance: item.instance, holding });
      known.set(item.key, TRUE);
      continue;
    }
    const twice = earlier === undefined ? FALSE : space.and(holding.condition, earlier);
    if (twice !== FALSE) out.push({ key: item.key, instance: item.instance, holding: { condition: twice, path: holding.path } });
    known.set(item.key, space.or(earlier ?? FALSE, holding.condition));
  }
  return out;
}

/** The `targets:` problems of `definition`, `runner`'s body as one consumer's
 *  expansion decides it, worded at the consumer. */
export function consumerTargetProblems(
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  runner: ResourceDefinition,
  definition: ResourceManifest,
): { readonly code: string; readonly text: string }[] {
  return templateTargetProblems(
    definition as unknown as Record<string, unknown>,
    undefined,
    (kind) =>
      registry.effectiveKindOf(
        definitionInScope<ResourceDefinition>(registry, kind, runner.metadata, aliases, aliasesByModule),
      )?.role,
    undefined,
    registry.effectiveKindOf(runner)?.role,
  )
    .filter((p) => p.code === "TEMPLATE_TARGET_UNKNOWN" || p.code === "REFERENCE_KIND_MISMATCH")
    .map((problem) => ({ code: problem.code, text: `${runnerLabel(runner)}, expanded for this instance: ${problem.message}` }));
}

/** What a report about `holder` opens with. */
export function reportLead(holder: ResourceManifest): string {
  return messageLead(holder, (holder.metadata as { name?: unknown } | undefined)?.name);
}

/** The marker the analyzer's consumer check hands an emitted item for a value it
 *  forwards. */
export function forwardMarker(at: Location): ConsumerForward {
  return { __templateForward: { holder: at.holder, keys: at.keys } };
}

/** The marker the analyzer's consumer check hands an emitted item for a bare
 *  `self` forward indexed by a loop's binding: `self` at `keys`, the binding's
 *  key or index read in. */
export function selfForwardMarker(source: unknown, keys: readonly (string | number)[]): ConsumerForward {
  return { __templateForward: { holder: undefined as unknown as ResourceManifest, keys, self: { source } } };
}

export function runnerLabel(runner: ResourceDefinition): string {
  const { name, module } = runner.metadata;
  return `the template of ${module ? `${module}.${name}` : name}`;
}

export function moduleOf(m: ResourceManifest): string | undefined {
  const module = (m.metadata as { module?: unknown } | undefined)?.module;
  return typeof module === "string" ? module : undefined;
}

function celSource(value: unknown): string | undefined {
  if (isTaggedSentinel(value)) return value.engine === CEL_ENGINE ? value.source : undefined;
  if (isCompiledValue(value)) return typeof value.source === "string" ? value.source : undefined;
  return undefined;
}

/** A declaration nothing here reads the fields of: the stand-in for a resource
 *  input, whose fields are its importer's, or for a choice nothing decides. */
function isUnread(declaration: ResourceManifest): boolean {
  return (isInjectedDeclaration(declaration) && !injectedNeedOf(declaration)) || isStandInDeclaration(declaration);
}

/** What a choice nothing decides leaves in its place. */
function isUndecidedChoice(value: unknown): boolean {
  return isTaggedSentinel(value) && value.source === STAND_IN_SOURCE;
}

function isLiteralCollection(value: unknown): boolean {
  return (
    !!value &&
    typeof value === "object" &&
    !isTaggedSentinel(value) &&
    !isCompiledValue(value) &&
    !isResolvedReference(value)
  );
}

function isIntegerLike(key: string): boolean {
  return /^-?(0|[1-9][0-9]*)$/.test(key);
}

/** `target` with `value` at `segments`, each record on the way copied. Nothing
 *  is written beneath what is no record of the activation's own: an absent
 *  value, one not known, one a type builds. An undefined value leaves its member
 *  out, so a presence test reads it as unset. */
function withAt(target: Record<string, unknown>, segments: readonly string[], value: unknown): Record<string, unknown> {
  const [segment, ...rest] = segments as [string, ...string[]];
  if (rest.length === 0) return value === undefined ? target : { ...target, [segment]: value };
  const held = target[segment];
  const next = held === undefined || (typeof held !== "object" && typeof held !== "function") ? {} : held;
  if (next === null || Object.getPrototypeOf(next) !== Object.prototype || Object.getOwnPropertySymbols(next).length > 0) return target;
  return { ...target, [segment]: withAt(next as Record<string, unknown>, rest, value) };
}

/** The records a module's own inputs and identity are read from. */
const MODULE_ROOTS: ReadonlySet<string> = new Set(["variables", "secrets", "needs", "module"]);

/** Where the choices `node` itself is, among those on the way to `option`, are
 *  not decided: the steps every option shares enclose it. */
function undecidedOf(
  node: Alternatives,
  option: AlternativeOption,
  undecidedAt: (sentinel: ExpansionSentinel) => ReturnType<NonNullable<ConsumerLift["undecidedAt"]>>,
): readonly { readonly open: readonly OpenRead[]; readonly condition: Condition }[] {
  const enclosing = (step: ChoiceStep) => node.options.length > 1 && node.options.every((each) => each.path.includes(step));
  return option.path.filter((step) => !enclosing(step)).flatMap((step) => undecidedAt(step.sentinel));
}

/** What the innermost loop binding `name` of `instance` indexes by. */
function bindingIndexOf(instance: LoopInstance, name: string): ForwardIndex | undefined {
  const frame = [...instance].reverse().find((f) => f.binding.name === name);
  return frame && { ...(frame.element.key !== undefined ? { key: frame.element.key } : {}), index: frame.element.index };
}

/** A repeat source as the chain it reads in `instance` — each index a binding
 *  reads written in — or split as written when it is no bare forward. A binding
 *  holding no such index leaves no chain. */
function forwardChain(source: string, instance: LoopInstance): string[] | undefined {
  const path = readForwardPath(source);
  if (!path) return source.trim().split(".");
  const keys = forwardKeys(path, (name) => bindingIndexOf(instance, name));
  if (!keys) return undefined;
  return [path.root, ...(path.root === "self" ? [] : ["value"]), ...keys.map(String)];
}
