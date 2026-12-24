/**
 * THE SCHEMA JUDGE: the one place a declared comparison is judged. A value
 * comparison runs its own preparation — CEL leaves substituted by their
 * stand-ins, plain-encoded literals decoded, contract defaults filled — then
 * validates; a schema comparison is judged by the comparison judge
 * (`comparison-judge.ts`); a plan judges its leaves lazily, in written order.
 */
import { comparisonJudgeFor } from "./comparison-judge.js";
import { isHoistedFragmentDefKey } from "./manifest-schemas.js";
import { plainFormSchema } from "./plain-form-schema.js";
import {
  navigateSchemaToExprPath,
  substituteCelFields,
  type CompatSide,
} from "./schema-compat.js";
import { substituteDecodedCelFields } from "./plain-literal-decoding.js";
import { withContractDefaults } from "./invocation-contract.js";
import { schemaDefaults, type SchemaPart } from "./schema-defaults.js";
import { currentCarveContext, isReachedBoundary, reachBoundary } from "./schema-carve.js";
import {
  isValidationOverflow,
  judgeWithoutShapes,
  validateAgainstSchema,
  VALIDATION_UNFINISHED,
  type SchemaValidationOutcome,
  type ValidationUnfinished,
} from "./schema-validation.js";
import type { StandIns } from "./stand-in-findings.js";
import type { OwnValuePositions } from "./value-depth.js";
import {
  isDeclaredJudgement,
  type Comparison,
  type ComparisonPlan,
  type ComparisonVerdict,
  type Judgement,
  type SchemaComparison,
  type SchemaRead,
  type ValueComparison,
} from "./schema-comparison.js";

/** What judging needs of a definition registry: its validation, compile and
 *  named-shape reads. */
export interface SchemaJudgeRegistry extends SchemaComparisonLookup {
  validateResourceConfig(
    data: unknown,
    schema: Record<string, any>,
    standIns?: StandIns,
    ownValues?: OwnValuePositions,
  ): SchemaValidationOutcome;
  validateWithRefs(data: unknown, schema: Record<string, any>, standIns?: StandIns): SchemaValidationOutcome<string>;
  schemaCompileError(schema: Record<string, any>): string | undefined;
  /** Whether a value is validated against `schema`: neither refused by the compiler nor
   *  recursing in place, each reported at its declaration. */
  validatesAgainst(schema: Record<string, any>): boolean;
}

/** A value as a comparison prepared it: the data validated, the stand-ins its
 *  substitution recorded, and each path a default was filled at. */
export interface PreparedValue {
  readonly data: unknown;
  readonly standIns: StandIns | undefined;
  readonly filled: string[];
  /** Set where preparing it could not finish — a default whose own members fill it
   *  again nests without end — and `data` is the value as written. */
  readonly unfinished?: ValidationUnfinished;
}

/** `comparison`'s value prepared as it declares: substituted, decoded and
 *  filled, with the stand-ins recorded and each path a default filled. */
export function prepared(
  comparison: ValueComparison,
  schema: Record<string, any>,
  registry: SchemaComparisonLookup,
): PreparedValue {
  try {
    return finishedPreparation(comparison, schema, registry);
  } catch (error) {
    if (!isValidationOverflow(error)) throw error;
    return { data: comparison.value, standIns: undefined, filled: [], unfinished: VALIDATION_UNFINISHED };
  }
}

function finishedPreparation(
  comparison: ValueComparison,
  schema: Record<string, any>,
  registry: SchemaComparisonLookup,
): PreparedValue {
  let data = comparison.value;
  let standIns: StandIns | undefined;
  const external = (ref: string) => registry.schemaForId(ref);
  const { substitute } = comparison;
  if (substitute) {
    standIns = new Map();
    const options = { standIns, ...(substitute.throughShapes === false ? {} : { external }) };
    data = substitute.decode
      ? substituteDecodedCelFields(data, substitute.schema ?? schema, substitute.root, options)
      : substituteCelFields(data, substitute.schema ?? schema, substitute.root, options);
  }
  const filled: string[] = [];
  if (comparison.defaults === "contract") data = withContractDefaults(data, schema, external, (path) => filled.push(path));
  else if (comparison.defaults === "creation") {
    const root = data;
    // In a door, each boundary's fill is written where the walk reaches its stand-in.
    const reaches = currentCarveContext()
      ? {
          at: (part: SchemaPart) => isReachedBoundary(part.schema),
          reach: (part: SchemaPart, value: unknown, keys: readonly (string | number)[]) =>
            reachBoundary(part.schema, value, pointerOfKeys(keys), root),
        }
      : undefined;
    data = schemaDefaults(schema, { external, ...(reaches ? { reaches } : {}) }).fill(data);
  }
  return { data, standIns, filled };
}

const pointerOfKeys = (keys: readonly (string | number)[]): string =>
  keys.map((key) => `/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");

/** What a node says of a scalar value itself. */
export const SCALAR_KEYWORDS = [
  "type", "enum", "const", "pattern", "format", "minLength", "maxLength",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
] as const;
const LIST_KEYWORDS = ["type", "minItems", "maxItems"] as const;
const MAP_KEYWORDS = ["type"] as const;

/** A node's keywords about the value itself, kept per node for the validator. */
const ownKeywordSchemas = new WeakMap<Record<string, any>, Map<readonly string[], Record<string, any>>>();

/**
 * What `node` says of `value` itself, as a schema of its own — or undefined
 * where it says nothing: a value type reads encodings of its own, and a map's
 * member count says nothing of the members a rule binds.
 */
export function ownKeywordSchema(node: Record<string, any>, value: unknown): Record<string, any> | undefined {
  if (node["x-telo-type"] !== undefined) return undefined;
  const keywords = Array.isArray(value)
    ? LIST_KEYWORDS
    : value && typeof value === "object"
      ? MAP_KEYWORDS
      : SCALAR_KEYWORDS;
  let kept = ownKeywordSchemas.get(node);
  if (!kept) ownKeywordSchemas.set(node, (kept = new Map()));
  let own = kept.get(keywords);
  if (!own) {
    own = Object.fromEntries(keywords.filter((key) => key in node).map((key) => [key, node[key]]));
    kept.set(keywords, own);
  }
  return Object.keys(own).length === 0 ? undefined : own;
}

function judgeOwnKeywords(comparison: ValueComparison): ComparisonVerdict {
  const own = typeof comparison.schema === "object" ? ownKeywordSchema(comparison.schema, comparison.value) : undefined;
  if (!own) return { verdict: "accepts", filled: [] };
  const outcome = validateAgainstSchema(comparison.value, own);
  if (!outcome.finished) return { verdict: "unfinished", unfinished: outcome };
  return outcome.issues.length === 0 ? { verdict: "accepts", filled: [] } : { verdict: "refuses", issues: outcome.issues, filled: [] };
}

/** Whether a value comparison validates through the registry's named shapes:
 *  what a judgement stopping at boundaries reads beneath. */
export function validatesThroughShapes(comparison: ValueComparison): comparison is ValueComparison & { schema: Record<string, any> } {
  return comparison.keywords !== "own" && comparison.shapes !== "none" && typeof comparison.schema === "object";
}

function judgeValue(comparison: ValueComparison, registry: SchemaJudgeRegistry): ComparisonVerdict {
  if (comparison.keywords === "own") return judgeOwnKeywords(comparison);
  if (comparison.shapes === "none") return judgeWithoutShapes(comparison);
  const schema = comparison.schema;
  if (typeof schema === "boolean") {
    throw new Error("internal: a boolean schema is judged only with no named shape held.");
  }
  if (comparison.uncompiled === "refuses" && registry.schemaCompileError(schema) !== undefined) return { verdict: "uncompiled" };
  return judgePrepared(comparison, schema, prepared(comparison, schema, registry), registry);
}

/** `comparison`'s value, prepared as `value`, validated against `schema`. */
export function judgePrepared(
  comparison: ValueComparison,
  schema: Record<string, any>,
  value: PreparedValue,
  registry: SchemaJudgeRegistry,
): ComparisonVerdict {
  const { data, standIns, filled, unfinished } = value;
  // A schema nothing is validated against is its declaration's finding.
  if (unfinished) return registry.validatesAgainst(schema) ? { verdict: "unfinished", unfinished } : { verdict: "accepts", filled };
  if (comparison.uncompiled === "refuses") {
    const outcome = registry.validateWithRefs(data, schema, standIns);
    if (!outcome.finished) return { verdict: "unfinished", unfinished: outcome };
    return outcome.issues.length === 0 ? { verdict: "accepts", filled } : { verdict: "refuses", issues: [], filled };
  }
  const outcome = registry.validateResourceConfig(data, schema, standIns, comparison.ownValues);
  if (!outcome.finished) return { verdict: "unfinished", unfinished: outcome };
  return outcome.issues.length === 0
    ? { verdict: "accepts", filled }
    : { verdict: "refuses", issues: outcome.issues, filled };
}

function side(at: SchemaComparison["source"]): CompatSide {
  return { node: at.schema, root: at.root ?? at.schema, at: at.at ?? "#", doc: { label: "" } };
}

/** What judging a schema comparison and answering a read reads: the named
 *  shapes, as registered and as announced. */
export interface SchemaComparisonLookup {
  schemaForId(id: string): Record<string, any> | undefined;
  namedShapeAt(ref: string, module: string | undefined, scope: undefined): { readonly schema: Record<string, any> } | undefined;
}

const HOISTED_PREFIX = "#/$defs/";

/**
 * A schema comparison, judged by the comparison judge of `registry`: each
 * reference read through the registry — in its plain form where the
 * comparison says so, a hoisted fragment first in the documents it names.
 */
export function judgeSchemaComparison(comparison: SchemaComparison, registry: SchemaComparisonLookup): ComparisonVerdict {
  const { conflicts } = comparisonJudgeFor(registry).schemas(
    side(comparison.source),
    side(comparison.target),
    schemaComparisonReading(comparison, registry),
    comparison.roles,
    comparison.options,
  );
  return conflicts.length === 0
    ? { verdict: "accepts", filled: [] }
    : { verdict: "refuses", issues: [], filled: [], conflicts: [...conflicts] };
}

/** How `comparison` reads the references it meets: every one through
 *  `registry`, a hoisted fragment through the fragments it carries, a named
 *  shape in its plain form where it asks for one. */
export function schemaComparisonReading(
  comparison: Pick<SchemaComparison, "fragments" | "shapes" | "references">,
  registry: SchemaComparisonLookup,
): {
  kind: string;
  resolve: (ref: string) => Record<string, any> | undefined;
  answer: (ref: string) => Record<string, any> | undefined;
  inDocument?: true;
} {
  const { fragments, shapes } = comparison;
  const answer = (ref: string): Record<string, any> | undefined => {
    if (fragments && ref.startsWith(HOISTED_PREFIX) && isHoistedFragmentDefKey(ref.slice(HOISTED_PREFIX.length))) {
      const key = ref.slice(HOISTED_PREFIX.length);
      for (const document of fragments) {
        const body = document?.$defs?.[key];
        if (body && typeof body === "object") return body as Record<string, any>;
      }
      return undefined;
    }
    return registry.schemaForId(ref);
  };
  const resolve =
    shapes === "plain"
      ? (ref: string) => {
          const shape = answer(ref);
          return shape && plainFormSchema(shape);
        }
      : answer;
  const kind = shapes === "plain" ? "plainSchemaComparison" : "schemaComparison";
  return comparison.references === "document" ? { kind: `${kind}\0document`, resolve, answer, inDocument: true } : { kind, resolve, answer };
}

/** A schema comparison's two sides, where it compares them. */
export function schemaComparisonSides(comparison: SchemaComparison): { source: CompatSide; target: CompatSide } {
  return { source: side(comparison.source), target: side(comparison.target) };
}

/** One comparison, judged. */
export function judgeComparison(comparison: Comparison, registry: SchemaJudgeRegistry): ComparisonVerdict {
  return comparison.kind === "value" ? judgeValue(comparison, registry) : judgeSchemaComparison(comparison, registry);
}

/** Whether a verdict refuses: a leaf that did not compile refuses. */
const refusing = (verdict: ComparisonVerdict): boolean => verdict.verdict === "refuses" || verdict.verdict === "uncompiled";

const ACCEPTS: ComparisonVerdict = { verdict: "accepts", filled: [] };
const REFUSES: ComparisonVerdict = { verdict: "refuses", issues: [], filled: [] };

/**
 * A plan, judged lazily in written order: `any` accepts at the first leaf that
 * accepts, else is the first unfinished verdict, else refuses; `all` refuses at
 * the first that refuses, else is the first unfinished, else accepts. A leaf
 * plan is its comparison's verdict.
 */
export function judgePlan(plan: ComparisonPlan, registry: SchemaJudgeRegistry): ComparisonVerdict {
  return judgePlanWith(plan, (leaf) => judgeComparison(leaf, registry));
}

/** {@link judgePlan} with each leaf judged by `leaf`. */
export function judgePlanWith(plan: ComparisonPlan, leaf: (comparison: Comparison) => ComparisonVerdict): ComparisonVerdict {
  if (plan.kind === "value" || plan.kind === "schema") return leaf(plan);
  let unfinished: ComparisonVerdict | undefined;
  for (const each of plan.of) {
    const verdict = judgePlanWith(each, leaf);
    if (plan.kind === "any" ? verdict.verdict === "accepts" : refusing(verdict)) return plan.kind === "any" ? ACCEPTS : REFUSES;
    if (verdict.verdict === "unfinished") unfinished ??= verdict;
  }
  return unfinished ?? (plan.kind === "any" ? REFUSES : ACCEPTS);
}

/** What a declared read answers: the node its path names, or the named shape
 *  an id names as `registry` reads it. */
export function answerRead(read: SchemaRead, registry: SchemaComparisonLookup): Record<string, any> | undefined {
  if (read.kind !== "shape") return navigateSchemaToExprPath(read.schema, read.path);
  return read.announced ? registry.namedShapeAt(read.id, undefined, undefined)?.schema : registry.schemaForId(read.id);
}

/** A judgement resolved: each stage's comparisons judged by `judge` and its
 *  reads answered by `registry`, then phrased, until what it finds is known. */
export function resolveJudgement<R>(
  judgement: Judgement<R>,
  judge: (plan: ComparisonPlan) => ComparisonVerdict,
  registry: SchemaComparisonLookup,
): R {
  let current = judgement;
  while (isDeclaredJudgement(current)) {
    const verdicts = current.comparisons.map(judge);
    const answers = (current.reads ?? []).map((read) => answerRead(read, registry));
    current = current.phrase(verdicts, answers);
  }
  return current;
}

/** {@link resolveJudgement} against `registry`. */
export function judgedBy<R>(judgement: Judgement<R>, registry: SchemaJudgeRegistry): R {
  return resolveJudgement(judgement, (plan) => judgePlan(plan, registry), registry);
}

/** The lookup of a part whose reads its check did not declare: a named shape
 *  asked there is an internal error. */
const undeclaredShape = (id: string): never => {
  throw new Error(`internal: a part read the named shape '${id}', which its check did not declare.`);
};
export const NO_SHAPE_READS: SchemaComparisonLookup = { schemaForId: undeclaredShape, namedShapeAt: undeclaredShape };

/** A judge answering the comparisons it is asked with `verdicts`, in order:
 *  how a check phrases a part whose comparisons it declared with its own. */
export function answeringInOrder(verdicts: readonly ComparisonVerdict[]): (plan: ComparisonPlan) => ComparisonVerdict {
  let next = 0;
  return () => {
    const verdict = verdicts[next++];
    if (!verdict) throw new Error("internal: a part asked for a verdict its check did not declare.");
    return verdict;
  };
}
