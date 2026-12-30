/**
 * The groups a rule's `groupBy:` makes of the elements its `in:` iterates: the
 * keys each element answers, and — as the binding `group` — every element
 * sharing at least one of them, itself included, in written order. Shared by
 * both rule families.
 *
 * Two keys are one where the rule's own `==` calls them equal. An index finds
 * them, so a rule comparing the elements of a list with one another costs one
 * evaluation of `groupBy` per element and the elements joined where several
 * keys are shared, all of it charged to the rule.
 *
 * Browser-safe: no Node built-ins.
 */
import { celTypeNameOf, isCelMap, isCelRecord, isCelUint, type CelCostBudget, type CelMap, type CelNode, type CelValue } from "@telorun/cel";
import { celSourceOf, dynamicReadFinder, isTaggedCondition, type DynamicLeaf } from "./resource-rule.js";
import { declarationIdentityOf } from "./rule-binding-marks.js";
import { writtenSchemaOf } from "./rule-shape-view.js";
import { isUnanswered } from "./schema-comparison.js";
import {
  exhaustedRuleBudget,
  groupByRefusals,
  ruleValuesEqual,
  untaggedConditionFix,
  type CompiledRuleProgram,
  type RuleConditionFinding,
} from "./rule-condition.js";

/** Why a rule's `groupBy:` cannot group, for the strict half of its family:
 *  each refusal is about the key itself. `bindings` are what it reads. */
export function groupByProblems(
  rule: Readonly<Record<string, unknown>>,
  moduleNames: ReadonlySet<string> | undefined,
  bindings: readonly string[],
  typed?: Readonly<Record<string, Record<string, any>>>,
): RuleConditionFinding[] {
  const { groupBy } = rule;
  if (groupBy === undefined) return [];
  const source = isTaggedCondition(groupBy) ? celSourceOf(groupBy) : undefined;
  if (!source) {
    const fix = typeof groupBy === "string" ? untaggedConditionFix(groupBy) : undefined;
    return [
      {
        message:
          "'groupBy' must be a CEL expression written with the !cel tag, answering the list of keys an element " +
          'is grouped by, e.g. !cel "[this.name]".',
        ...(fix ? { fix } : {}),
      },
    ];
  }
  if (rule.in === undefined) {
    return [{ message: "'groupBy' groups the elements 'in:' iterates, so the rule must also declare 'in:'." }];
  }
  return groupByRefusals(source, moduleNames, bindings, typed);
}

/** An element the rule iterates, as grouping reads it. */
export interface GroupedSubject {
  readonly value: unknown;
  /** Set for a place known only once the resource is created: in no group. */
  readonly dynamic?: DynamicLeaf;
}

/** What `groupBy` answered for one element. */
export type ElementGroup =
  | { readonly elements: readonly unknown[]; readonly indexes: readonly number[] }
  /** Its keys read a value not known until the resource is created, or a member
   *  that could not be bound. */
  | { readonly dynamic: DynamicLeaf }
  /** Its keys failed on data its schema refuses, which that finding reports. */
  | { readonly refused: true };

/** `groupBy` failed at the element `index`: a defect in the rule. */
export class RuleGroupFailure extends Error {
  constructor(
    readonly index: number,
    reason: string,
  ) {
    super(reason);
    this.name = "RuleGroupFailure";
  }
}

/** The budget ran out at the element `index`. */
export class RuleGroupExhausted extends Error {
  constructor(readonly index: number) {
    super("the rule's evaluation cost budget ran out grouping its elements");
    this.name = "RuleGroupExhausted";
  }
}

/** The elements sharing one key. */
interface Bucket {
  readonly id: number;
  readonly key: unknown;
  readonly indexes: number[];
}

type Keyed = { readonly buckets: readonly Bucket[] } | { readonly dynamic: DynamicLeaf } | { readonly refused: true };

export class RuleGroups {
  private readonly byText = new Map<string, Bucket[]>();
  private readonly keyed: (Keyed | undefined)[] = [];
  private readonly joined = new Map<string, ElementGroup>();
  private buckets = 0;

  constructor(
    private readonly subjects: readonly GroupedSubject[],
    program: CompiledRuleProgram,
    /** The bindings `groupBy` reads at one element. */
    scopeAt: (index: number) => Record<string, unknown>,
    /** Whether a failure is one of data a schema already refuses. */
    refusedAt: (error: unknown, index: number, root: CelNode) => boolean,
    private readonly costBudget: CelCostBudget,
  ) {
    const findDynamic = dynamicReadFinder(program.reads, program.identityReads, program.typeReads);
    subjects.forEach((subject, index) => {
      if (subject.dynamic) return;
      const scope = scopeAt(index);
      const dynamic = findDynamic(scope);
      if (dynamic) {
        this.keyed[index] = { dynamic };
        return;
      }
      let keys: unknown;
      try {
        keys = program.parsed(scope, costBudget);
      } catch (error) {
        if (isUnanswered(error)) throw error;
        if (exhaustedRuleBudget(error)) throw new RuleGroupExhausted(index);
        if (refusedAt(error, index, program.root)) {
          this.keyed[index] = { refused: true };
          return;
        }
        throw new RuleGroupFailure(index, error instanceof Error ? error.message : String(error));
      }
      if (!Array.isArray(keys)) {
        // An operation handed a value of another type, for the reader of refused data.
        if (refusedAt({ code: "no_matching_overload", range: program.root.range }, index, program.root)) {
          this.keyed[index] = { refused: true };
          return;
        }
        throw new RuleGroupFailure(index, `it answered ${typeWords(keys)}, not a list of keys`);
      }
      try {
        this.keyed[index] = { buckets: this.bucketsOf(keys, index) };
      } catch (error) {
        if (exhaustedRuleBudget(error)) throw new RuleGroupExhausted(index);
        throw error;
      }
    });
  }

  /** The group of the element `index`; the same list for every element of one
   *  group. Past the budget it throws what an evaluation past it throws. */
  of(index: number): ElementGroup {
    const keyed = this.keyed[index];
    if (!keyed) throw new Error("internal: the group of an element grouping never read was asked for.");
    if (!("buckets" in keyed)) return keyed;
    const { buckets } = keyed;
    if (buckets.length === 0) return { elements: [this.subjects[index]!.value], indexes: [index] };
    const id = buckets.map((bucket) => bucket.id).join(",");
    const known = this.joined.get(id);
    if (known) return known;
    if (buckets.length > 1) this.costBudget.charge(buckets.reduce((sum, bucket) => sum + bucket.indexes.length, 0));
    const indexes =
      buckets.length === 1
        ? buckets[0]!.indexes
        : [...new Set(buckets.flatMap((bucket) => bucket.indexes))].sort((a, b) => a - b);
    const group = { indexes, elements: indexes.map((each) => this.subjects[each]!.value) };
    this.joined.set(id, group);
    return group;
  }

  /** The bucket of each distinct key of the element `index`, which joins it. */
  private bucketsOf(keys: readonly unknown[], index: number): Bucket[] {
    const out: Bucket[] = [];
    for (const key of keys) {
      const before = this.costBudget.spent;
      const text = keyText(key, this.costBudget);
      const size = this.costBudget.spent - before;
      let alike = this.byText.get(text);
      if (!alike) this.byText.set(text, (alike = []));
      let bucket = alike.find((each) => {
        this.costBudget.charge(size);
        return ruleValuesEqual(each.key, key);
      });
      if (!bucket) alike.push((bucket = { id: this.buckets++, key, indexes: [] }));
      if (out.includes(bucket)) continue;
      out.push(bucket);
      bucket.indexes.push(index);
    }
    return out.sort((a, b) => a.id - b.id);
  }
}

/** A text two equal keys share: exact for the values a manifest holds, the
 *  type alone for any other, whose keys are then compared one by one. */
function keyText(read: unknown, budget: CelCostBudget): string {
  budget.charge(1);
  const value = writtenSchemaOf(read);
  const identity = declarationIdentityOf(value);
  if (identity !== undefined) return `d${JSON.stringify(identity)}`;
  if (value === null || value === undefined) return "z";
  if (typeof value === "string") {
    budget.charge(value.length >>> 4);
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") return value ? "t" : "f";
  if (typeof value === "bigint") return `n${value}`;
  // An integral double equals the integer it is.
  if (typeof value === "number") return Number.isInteger(value) ? `n${BigInt(value)}` : `n${value}`;
  if (Array.isArray(value)) return `[${value.map((item) => keyText(item, budget)).join(",")}]`;
  const members = isCelMap(value as CelValue)
    ? [...(value as CelMap).entries.values()].map((entry) => [entry.key, entry.value] as const)
    : isCelRecord(value)
      ? Object.entries(value)
      : undefined;
  if (members) return `{${members.map(([name, held]) => `${keyText(name, budget)}:${keyText(held, budget)}`).sort().join(",")}}`;
  // A uint equals the int and the double of its value.
  if (isCelUint(value as CelValue)) return `n${BigInt((value as { value: bigint | number }).value)}`;
  return `o${celTypeNameOf(value as CelValue) ?? ""}`;
}

const TYPE_WORDS: Readonly<Record<string, string>> = {
  null_type: "null",
  int: "an integer",
  uint: "an unsigned integer",
  double: "a number",
  bool: "a boolean",
  string: "a string",
  map: "a map",
};

function typeWords(value: unknown): string {
  const name = celTypeNameOf(value as CelValue);
  return (name && TYPE_WORDS[name]) ?? (name === undefined ? "a value" : `a value of type ${name}`);
}
