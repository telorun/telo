/**
 * A condition on a declaration's own value, `{ at, matches, absent }`: the value
 * at `at` passes the JSON Schema `matches`, or — `absent: true` — nothing is
 * there. Read by `x-telo-context-nullable-when` and by the `when` of an
 * `x-telo-value-schema-from` location, each with its own grammar for `at` and
 * its own answer where the value is not known yet.
 *
 * `matches` is self-contained: it compiles on its own, naming no named shape.
 *
 * Browser-safe: no Node built-ins.
 */
import { isCompiledValue } from "@telorun/sdk";
import { expansionTagOf, isTaggedSentinel } from "@telorun/templating";

type Schema = Record<string, any>;

const isSchema = (node: unknown): node is Schema => !!node && typeof node === "object" && !Array.isArray(node);

/** What a condition asks of the value it reads. */
export interface ValueCondition {
  /** The schema a present value passes; absent, no present value does. */
  readonly matches: Schema | undefined;
  /** Whether a value that is not there passes. */
  readonly absent: boolean;
}

/** How one reader words its conditions. */
export interface ValueConditionGrammar {
  /** Whether `at` is in the reader's pointer grammar. */
  readonly reads: (at: unknown) => boolean;
  /** What a refused `at` is told. */
  readonly at: string;
  /** What a passing value makes, as an object and its complement: `the node
   *  nullable`. */
  readonly makes: string;
}

/** Why a written value is not `{ at, matches, absent }`, or undefined. */
export function valueConditionProblem(value: unknown, { reads, at, makes }: ValueConditionGrammar): string | undefined {
  if (!isSchema(value)) return "it must be an object '{ at, matches, absent }'";
  const extra = Object.keys(value).filter((key) => key !== "at" && key !== "matches" && key !== "absent");
  if (extra.length > 0) return `'${extra[0]}' is not one of its keys — it takes 'at', 'matches' and 'absent'`;
  if (!reads(value.at)) return `'at' must be ${at}`;
  if (typeof value.absent !== "boolean") return `'absent' must be true or false — whether a value missing at 'at' makes ${makes}`;
  if (!("matches" in value)) return value.absent ? undefined : "'matches' is omitted and 'absent' is false, so it never applies";
  if (!isSchema(value.matches)) return `'matches' must be a JSON Schema object the value at 'at' passes to make ${makes}`;
  return undefined;
}

/** A value whose content is known only once it is evaluated or chosen. */
export function isUndecidedValue(value: unknown): boolean {
  return isTaggedSentinel(value) || isCompiledValue(value) || expansionTagOf(value) !== undefined;
}

/**
 * Whether `value`, what stands at the condition's place — undefined for
 * nothing — passes `condition`; undefined where a value not known yet leaves it
 * open. `judge` holds a present value to `matches`, answering undefined for the
 * same reason.
 */
export function conditionJudgement(
  condition: ValueCondition,
  value: unknown,
  judge: (value: unknown, schema: Schema) => boolean | undefined,
): boolean | undefined {
  if (value === undefined) return condition.absent;
  if (isUndecidedValue(value)) return undefined;
  return condition.matches ? judge(value, condition.matches) : false;
}
