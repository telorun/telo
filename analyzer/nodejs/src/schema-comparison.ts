/**
 * COMPARISONS AS DATA: what a check holds a value or a schema to, declared by
 * the check and judged by the one judge for its kind (`schema-judge.ts`).
 *
 * A check that compares no longer validates: it returns a {@link Judgement} —
 * the comparisons it declares, the schema places it reads, and how its
 * findings are phrased from the verdicts. A comparison carries its own
 * preparation (CEL leaves substituted, plain-encoded literals decoded, contract
 * defaults filled), which the judge runs, so two checks preparing one value
 * alike state it alike.
 *
 * Browser-safe; holds no validator.
 */
import type { SchemaIssue } from "./schema-error-report.js";
import type { CompatibilityConflict, CompatibilityOptions, CompatibilityRoles } from "./schema-compat.js";
import type { ValidationUnfinished } from "./schema-validation.js";
import type { OwnValuePositions } from "./value-depth.js";

/** A value held to a schema. */
export interface ValueComparison {
  readonly kind: "value";
  /** The value as the call site produced it: CEL leaves as written. */
  readonly value: unknown;
  /** The schema as declared, references intact. */
  readonly schema: Record<string, any> | boolean;
  /** Each CEL leaf replaced by its slot's stand-in before validation, the
   *  stand-ins recorded: `decode` decodes a literal written in a value type's
   *  plain encoding, as the kernel does where it creates the resource; `root`
   *  is the document the schema's local references resolve against; a named
   *  shape is seen through unless `throughShapes` is false. Absent, the value
   *  is validated as written. */
  readonly substitute?: {
    readonly decode: boolean;
    /** The schema the leaves are substituted against, where it is not the one
     *  validated against. */
    readonly schema?: Record<string, any>;
    readonly root?: Record<string, any>;
    readonly throughShapes?: false;
  };
  /** Defaults filled after substitution: `contract` as the kernel's binding
   *  fills a call's arguments, the verdict naming each path a default was
   *  filled at; `creation` as its create-time validation fills a resource's
   *  configuration, through the one default rule (`schema-defaults.ts`) with
   *  no `if` deciding. */
  readonly defaults?: "contract" | "creation";
  /** The values held validated on their own, each a leaf of the value's depth. */
  readonly ownValues?: OwnValuePositions;
  /** `none`: judged with no named shape held, as written — a modifier
   *  default's condition. Absent: against the registry's shapes. */
  readonly shapes?: "none";
  /** With `shapes: none`, `open`: a value not known yet — the value itself or a
   *  part of it — leaves the verdict open where the rest does not decide it,
   *  answered as a schema that does not compile is: `uncompiled`. Absent, it is
   *  the object it is written as. */
  readonly unknown?: "open";
  /** A value branch: compiled before it is validated, and a schema that does
   *  not compile refuses the value; only whether it accepts is read. */
  readonly uncompiled?: "refuses";
  /** `own`: the value against only what the node says of the value itself —
   *  for a scalar its type, `enum`, `const`, string and number bounds; for a
   *  list its type and item count; for a map its type — as written. */
  readonly keywords?: "own";
}

/** A side of a schema comparison: the node, the document its `#/…` references
 *  resolve against, and its JSON Pointer there. */
export interface SchemaPosition {
  readonly schema: Record<string, any>;
  readonly root?: Record<string, any>;
  readonly at?: string;
}

/** One schema held to another, each at its position. */
export interface SchemaComparison {
  readonly kind: "schema";
  readonly source: SchemaPosition;
  readonly target: SchemaPosition;
  readonly roles?: CompatibilityRoles;
  readonly options?: CompatibilityOptions;
  /** `plain`: each named shape is read in its plain form — a delegated
   *  expression's result, which leaves its evaluator as plain JSON. */
  readonly shapes?: "plain";
  /** Documents a hoisted fragment reference (`#/$defs/<fragment>`) is read in
   *  first, where a side's own root may not hold it: a signature's slots. */
  readonly fragments?: readonly Record<string, any>[];
  /** `document`: a `#…` reference is read in the document its side is
   *  written in, and a named shape's own references in that shape. */
  readonly references?: "document";
}

/** Comparisons joined: `any` accepts where one does, `all` where every one
 *  does — each judged lazily, in written order. */
export interface ComparisonJoin {
  readonly kind: "any" | "all";
  readonly of: readonly ComparisonPlan[];
}

export type Comparison = ValueComparison | SchemaComparison;
export type ComparisonPlan = Comparison | ComparisonJoin;

/** What the judge says of a comparison or a plan. */
export type ComparisonVerdict =
  | { readonly verdict: "accepts"; readonly filled: readonly string[] }
  | {
      readonly verdict: "refuses";
      readonly issues: readonly SchemaIssue[];
      readonly filled: readonly string[];
      /** A schema comparison's conflicts. */
      readonly conflicts?: readonly CompatibilityConflict[];
    }
  | { readonly verdict: "unfinished"; readonly unfinished: ValidationUnfinished }
  | { readonly verdict: "uncompiled" };

/** A schema place a check reads: the node `path` names in `schema`, a CEL
 *  chain's path past its root; or the named shape `id` names, across the
 *  reference — as the driver reads it, per class. Answered by the judge's
 *  driver, never by the registry through the check. */
export type SchemaRead = SchemaNodeRead | ShapeRead;

export interface SchemaNodeRead {
  readonly kind?: "node";
  readonly schema: Record<string, any>;
  readonly path: string;
}

export interface ShapeRead {
  readonly kind: "shape";
  readonly id: string;
  /** Read as announced to the reference reach where it is, else as
   *  registered: what a rule's typing reads. */
  readonly announced?: true;
}

/** What a check's verdict is phrased from: each comparison's verdict and each
 *  read's answer, in declared order. */
export interface DeclaredJudgement<R> {
  readonly declared: true;
  readonly comparisons: readonly ComparisonPlan[];
  readonly reads?: readonly SchemaRead[];
  phrase(verdicts: readonly ComparisonVerdict[], answers: readonly (Record<string, any> | undefined)[]): Judgement<R>;
}

/** A check's result: found outright, or declared comparisons to judge first. */
export type Judgement<R> = R | DeclaredJudgement<R>;

export function isDeclaredJudgement<R>(judgement: Judgement<R>): judgement is DeclaredJudgement<R> {
  return (
    typeof judgement === "object" &&
    judgement !== null &&
    (judgement as { declared?: unknown }).declared === true &&
    typeof (judgement as { phrase?: unknown }).phrase === "function"
  );
}

/** `comparisons` and `reads` declared, phrased by `phrase`. */
export function declared<R>(
  comparisons: readonly ComparisonPlan[],
  phrase: DeclaredJudgement<R>["phrase"],
  reads?: readonly SchemaRead[],
): DeclaredJudgement<R> {
  return { declared: true, comparisons, ...(reads && reads.length > 0 ? { reads } : {}), phrase };
}

/** `judgement` with what it finds mapped by `map`. */
export function mapJudgement<R, S>(judgement: Judgement<R>, map: (found: R) => Judgement<S>): Judgement<S> {
  if (!isDeclaredJudgement(judgement)) return map(judgement);
  return declared(judgement.comparisons, (verdicts, answers) => mapJudgement(judgement.phrase(verdicts, answers), map), judgement.reads);
}

/** Several judgements as one, what each finds in order. */
export function joinJudgements<R>(judgements: readonly Judgement<R>[]): Judgement<R[]> {
  const step = (done: R[], rest: readonly Judgement<R>[]): Judgement<R[]> => {
    if (rest.length === 0) return done;
    return mapJudgement(rest[0]!, (found) => step([...done, found], rest.slice(1)));
  };
  return step([], judgements);
}

/** How a modifier default's condition is judged: the entry as written against
 *  the `if`, with no named shape held. */
export type ConditionJudge = (comparison: ValueComparison) => ComparisonVerdict;

/** The judge where no condition can be asked: a check resolving no projected
 *  contract. */
export const NO_CONDITIONS: ConditionJudge = () => {
  throw new Error("internal: a modifier default's condition was asked where its check declares none.");
};

/** A driver whose every answer is at hand: what it holds never varies, so a check
 *  has no stage to declare. */
export interface Answers {
  compare(comparison: ComparisonPlan): ComparisonVerdict;
  read(read: ShapeRead): Record<string, any> | undefined;
}

let atHand: Answers | undefined;

/** `body`, each comparison, condition and named shape it asks answered where it
 *  is asked, so a check runs once rather than once a question. */
export function answeredAtOnce<T>(answers: Answers, body: () => T): T {
  const outer = atHand;
  atHand = answers;
  try {
    return body();
  } finally {
    atHand = outer;
  }
}

/** The answer a question pass gives: nothing is decided yet. */
const UNDECIDED: ComparisonVerdict = { verdict: "uncompiled" };

/**
 * A computation reaching modifier-default conditions, judged in two passes:
 * the question pass records each condition it asks (which conditions are asked
 * does not depend on their verdicts) and its result is discarded; the phrase
 * pass runs it again reading only the declared verdicts. With none asked, the
 * question pass's result stands.
 */
export function withConditions<R>(compute: (conditions: ConditionJudge) => Judgement<R>): Judgement<R> {
  const answers = atHand;
  if (answers) return compute((comparison) => answers.compare(comparison));
  const asked: ValueComparison[] = [];
  const first = compute((comparison) => {
    asked.push(comparison);
    return UNDECIDED;
  });
  if (asked.length === 0) return first;
  return declared<R>(asked, (verdicts) => compute(answeringConditions(asked, verdicts)));
}

/** The conditions `asked` answered by `verdicts`, in the order declared; a
 *  condition asked out of that order was never declared. */
function answeringConditions(asked: readonly ValueComparison[], verdicts: readonly ComparisonVerdict[]): ConditionJudge {
  let next = 0;
  return (comparison) => {
    const expected = asked[next];
    if (!expected || expected.value !== comparison.value || expected.schema !== comparison.schema) {
      throw new Error("internal: a modifier default's condition was asked that its check did not declare.");
    }
    return verdicts[next++]!;
  };
}

/** The issues of a verdict that refuses; none otherwise. */
export function issuesOf(verdict: ComparisonVerdict): readonly SchemaIssue[] {
  return verdict.verdict === "refuses" ? verdict.issues : [];
}

/** The paths a default was filled at. */
export function filledOf(verdict: ComparisonVerdict): readonly string[] {
  return verdict.verdict === "accepts" || verdict.verdict === "refuses" ? verdict.filled : [];
}

/** Why a validation could not finish, where it could not. */
export function unfinishedOf(verdict: ComparisonVerdict): ValidationUnfinished | undefined {
  return verdict.verdict === "unfinished" ? verdict.unfinished : undefined;
}

/** What a check asks as it goes: a comparison's verdict, and the named shape
 *  an id names — as registered, or as announced (`ShapeRead.announced`). */
export interface Ask {
  compare(comparison: Comparison): ComparisonVerdict;
  shape(id: string): Record<string, any> | undefined;
  announcedShape(id: string): Record<string, any> | undefined;
}

/** A question no stage has answered yet. */
class Unanswered {
  constructor(readonly comparison: Comparison | undefined, readonly read: ShapeRead | undefined) {}
}

/** Whether `error` is a question a stage has yet to answer, which whatever
 *  catches what a check's own evaluation throws passes on. */
export const isUnanswered = (error: unknown): boolean => error instanceof Unanswered;

const readKey = (read: ShapeRead): string => (read.announced ? `announced\0${read.id}` : read.id);

interface AskState {
  readonly verdicts: readonly ComparisonVerdict[];
  readonly shapes: ReadonlyMap<string, Record<string, any> | undefined>;
  asked: number;
}

/**
 * A computation that asks its comparisons and reads its named shapes where its
 * own walk meets them, declared stage by stage: a run stops at the first
 * question no stage answered and declares it; the next stage runs it again,
 * answering each shape by its id and the comparisons in the order asked. A
 * phrase it returns is run the same way, its comparisons counted from its own
 * start. What is asked depends only on what was answered, so a run asks the
 * questions of the runs before it in their order.
 */
export function asking<R>(compute: (ask: Ask) => Judgement<R>): Judgement<R> {
  const answers = atHand;
  if (answers) {
    return compute({
      compare: (comparison) => answers.compare(comparison),
      shape: (id) => answers.read({ kind: "shape", id }),
      announcedShape: (id) => answers.read({ kind: "shape", id, announced: true }),
    });
  }
  let state: AskState = { verdicts: [], shapes: new Map(), asked: 0 };
  const read = (wanted: ShapeRead): Record<string, any> | undefined => {
    const key = readKey(wanted);
    if (state.shapes.has(key)) return state.shapes.get(key);
    throw new Unanswered(undefined, wanted);
  };
  const ask: Ask = {
    compare: (comparison) => {
      if (state.asked < state.verdicts.length) return state.verdicts[state.asked++]!;
      throw new Unanswered(comparison, undefined);
    },
    shape: (id) => read({ kind: "shape", id }),
    announcedShape: (id) => read({ kind: "shape", id, announced: true }),
  };
  const attempt = (
    body: () => Judgement<R>,
    verdicts: readonly ComparisonVerdict[],
    shapes: ReadonlyMap<string, Record<string, any> | undefined>,
  ): Judgement<R> => {
    const outer = state;
    state = { verdicts, shapes, asked: 0 };
    let result: Judgement<R>;
    try {
      result = body();
    } catch (error) {
      if (!(error instanceof Unanswered)) throw error;
      if (error.comparison) {
        return declared([error.comparison], ([verdict]) => attempt(body, [...verdicts, verdict!], shapes));
      }
      const wanted = error.read!;
      return declared([], (_verdicts, [answer]) => attempt(body, verdicts, new Map(shapes).set(readKey(wanted), answer)), [wanted]);
    } finally {
      state = outer;
    }
    if (!isDeclaredJudgement(result)) return result;
    const next = result;
    return declared(next.comparisons, (v, a) => attempt(() => next.phrase(v, a), [], shapes), next.reads);
  };
  return attempt(() => compute(ask), [], new Map());
}
