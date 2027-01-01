/**
 * A rule's CEL — its condition, its `groupBy` and the holes of an `!interpolate` message:
 * compiling it once, and refusing what cannot run at `telo check`.
 *
 * Shared by `x-telo-resource-rules` (fields of one resource) and
 * `x-telo-referrer-rules` (a requirement on whoever references it). The two
 * families differ in what they bind — `this` and `key` versus `referrer` — and
 * in nothing else: same polarity, same cache, same refusals, same cost budget. Two
 * copies would eventually disagree about which functions a rule may call, which
 * is a soundness property rather than a style one.
 *
 * Browser-safe: no Node built-ins.
 */
import {
  celFunctionCatalog,
  buildCelEnvironment,
  celEngine,
  EACH_SEGMENT,
  ELEMENT_SEGMENT,
  extractReadChains,
  extractValueReadChains,
  interpolateEngine,
  interpolationShape,
  isTaggedSentinel,
  readInterpolationHoles,
  MODULE_CALL_DISPATCH_KEY,
  moduleCallNames,
  moduleCallOf,
} from "@telorun/templating";
import {
  BOOL,
  CelCostBudget,
  CelEvaluationError,
  DYN,
  celEqual,
  celError,
  celLookup,
  childNodes,
  MISSING,
  isCelRecord,
  formatType,
  type CelNode,
  type CelPartialAnswer,
  type CelPartialProgram,
  type CelType,
  type CelValue,
  celTimestampFromMillis,
  isCelTimestamp,
  type CelTimestamp,
} from "@telorun/cel";
import type { InterpolationHole, ModuleCallDispatch, TemplatingEngine } from "@telorun/templating";
import { catalogCallNeedsRuntimeHost, runtimeHostReason } from "./runtime-host-supply.js";
import { renderChain, type CallableFlags } from "./callable-flags.js";
import { moduleNamesEnvironment } from "./cel-environment.js";
import type { DiagnosticFix } from "./types.js";
import { declarationIdentityOf } from "./rule-binding-marks.js";
import { kindTestOf } from "./rule-kinds.js";
import { dispatchOverViews, plainSchemaOver, writtenSchemaOf, writtenValueOf } from "./rule-shape-view.js";
import { tagSampleOf } from "./rule-tag-type.js";

/**
 * The evaluation cost one rule may spend over one subject loop, in the engine's
 * abstract units (`@telorun/cel`'s `costBudget`). A dependency's quadratic rule
 * must not hang a consumer's `telo check` or the editor's keystroke-time
 * analysis, and a count, unlike a clock, gives every host and every load the
 * same verdict. The most expensive rule in the standard library and the
 * analyzer's fixtures spends under a tenth of it.
 */
export const RULE_COST_BUDGET = 1_000_000;

/** A fresh meter for one rule's subject loop, shared by every subject it judges. */
export function ruleCostBudget(): CelCostBudget {
  return new CelCostBudget(RULE_COST_BUDGET);
}

/** Whether an evaluation stopped because it spent the rule's cost budget. */
export function exhaustedRuleBudget(err: unknown): boolean {
  return err instanceof CelEvaluationError && err.code === "cost_budget_exhausted";
}

/** The sentence a rule stopped by its budget is reported with, after its name. */
export const RULE_BUDGET_EXHAUSTED =
  `exceeded its evaluation cost budget of ${RULE_COST_BUDGET} units and was stopped, so ` +
  "coverage from here on is incomplete. Simplify the condition, or compare the elements of a list with `groupBy`.";

/**
 * Collapses an EVALUATION-TIME rule failure — a condition that threw on a
 * subject the static check could not foresee, or one that exhausted its cost budget —
 * to one diagnostic per `(declaring kind, rule code)` per analysis.
 *
 * It used to report per SITE. One upstream defect produced 107 diagnostics
 * across 99 lines, every one pointing at a line the reader does not own and
 * cannot fix: a count that grows with the consumer's manifest size for a single
 * defect in someone else's kind is not an actionable error, it is noise whose
 * cost is superlinear in the thing being checked.
 *
 * Shared by both rule families, like everything else here, because the two would
 * otherwise come to disagree about what one defect costs.
 */
export class RuleFailureLedger {
  private readonly seen = new Set<string>();

  /** True the FIRST time this rule of this kind fails, false after. The caller
   *  drops everything but the first. */
  first(declaringKind: string, rule: string): boolean {
    const key = `${declaringKind}\u0000${rule}`;
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    return true;
  }
}

/**
 * The one message for an untagged `condition:`, shared by every rule family so
 * all of them say the same thing about the same defect.
 *
 * The readers stay lenient and a bare string still runs. What it loses is
 * everything outside evaluation — to the editor's colouring, completion and
 * hover an untagged condition is a plain string, so its author writes CEL with
 * no help and none of the checks a `!cel` scalar gets. Losing that silently is
 * the failure a strict half exists to move earlier.
 */
export const UNTAGGED_CONDITION =
  "Write 'condition' with the !cel tag. The reader is lenient and a bare string still " +
  "runs, but untagged the expression is not CEL to the editor's colouring, completion " +
  "or hover, so a rule silently stops being CEL to every surface but this one.";

/** The repair for {@link UNTAGGED_CONDITION}: the same expression behind the tag.
 *  None for text holding `${{`, which is not the expression. */
export function untaggedConditionFix(condition: string): DiagnosticFix | undefined {
  return interpolationShape(condition) === "none" ? { replacement: condition, tag: "cel" } : undefined;
}

// Read off the catalog's one listing surface.
const NON_DETERMINISTIC = new Set(
  celFunctionCatalog()
    .filter((f) => !f.deterministic)
    .map((f) => f.name),
);

/** The calls a condition's `==` / `!=` and `in` evaluate through — names no
 *  source can spell, so only the rewrite below reaches them. */
const SAME_VALUE = "@telo.rule.same";
const MEMBER_OF = "@telo.rule.in";
/** What `type` is asked of: the value, or one of the type its tag fixes. */
const TYPED_BY_TAG = "@telo.rule.typed";
/** What `plainSchema` evaluates through, and what an operation taking a value
 *  whole is handed: a schema read through the shapes it names stands for its
 *  node as written there (`rule-shape-view.ts`). */
const PLAIN_SCHEMA = "@telo.rule.plain";
const WRITTEN = "@telo.rule.written";
const WRITTEN_ITEMS = "@telo.rule.writtenItems";
/** The functions that read an argument at every depth: by what they answer, or
 *  by a cost the meter takes of everything the argument holds. */
const DEEP_READERS: ReadonlySet<string> = new Set(["avg", "distinct", "join", "json", "max", "mergePatch", "min", "sort", "sum"]);

/**
 * CEL equality, except that a bound declaration is a value equal only to
 * itself: two are equal exactly when they bind the same declaration, whatever
 * each holds. A list or map is compared member by member, so a written entry
 * holding declarations compares its literals by value and its declarations by
 * identity. A schema is compared as written, no shape it names followed.
 */
export function ruleValuesEqual(readLeft: unknown, readRight: unknown): boolean {
  const left = writtenSchemaOf(readLeft);
  const right = writtenSchemaOf(readRight);
  const a = declarationIdentityOf(left);
  const b = declarationIdentityOf(right);
  if (a !== undefined || b !== undefined) return a !== undefined && a === b;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, i) => ruleValuesEqual(item, right[i]));
  }
  if (isCelRecord(left) && isCelRecord(right)) {
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    return keys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && ruleValuesEqual(left[key], right[key]));
  }
  // An optional or a typed-key map may hold a view.
  return celEqual(writtenValueOf(left) as CelValue, writtenValueOf(right) as CelValue);
}

/** `satisfies(<bound declaration>, kinds.<name>)` — whether the declaration's
 *  kind is, or extends, a kind of the list; a rule condition's own function. */
export function registerSatisfies(env: ReturnType<typeof buildCelEnvironment>): void {
  env.registerFunction(
    { name: "satisfies", form: "global", parameters: [DYN, DYN], returns: BOOL },
    {
      cost: { size: 1 },
      implementation: (ctx, declaration, kinds) => {
        const test = kindTestOf(declaration);
        if (!test || !Array.isArray(kinds) || !kinds.every((kind) => typeof kind === "string")) {
          return celError("invalid_argument", "'satisfies' takes a declaration the rule bound and a list of kinds ('kinds.<name>')", ctx.range);
        }
        const held = test(kinds as string[]);
        return held === undefined ? celError("invalid_argument", "whether the declaration's kind satisfies the list is not known here", ctx.range) : held;
      },
    },
  );
}

let sharedEnv: ReturnType<typeof buildCelEnvironment> | undefined;
/** The analyzer's own environment — no host handlers, so every catalog function
 *  only the running host supplies is a throwing stub, while a dialect-supplied
 *  one answers. Built once; it is stateless. */
export function ruleEnv(): ReturnType<typeof buildCelEnvironment> {
  if (sharedEnv) return sharedEnv;
  const env = buildCelEnvironment();
  env.registerFunction(
    { name: SAME_VALUE, form: "global", parameters: [DYN, DYN], returns: BOOL },
    { cost: { size: "all" }, implementation: (_ctx, a, b) => ruleValuesEqual(a, b) },
  );
  env.registerFunction(
    { name: MEMBER_OF, form: "global", parameters: [DYN, DYN], returns: BOOL },
    {
      cost: { size: 1 },
      implementation: (ctx, a, b) => {
        if (Array.isArray(b)) return b.some((held) => ruleValuesEqual(a, held));
        const found = celLookup(b as CelValue, a as CelValue);
        if (found === MISSING) return false;
        if (typeof found !== "symbol") return true;
        return celError("no_matching_overload", "'in' needs a list or a map on its right", ctx.range);
      },
    },
  );
  env.registerFunction(
    { name: TYPED_BY_TAG, form: "global", parameters: [DYN], returns: DYN },
    {
      implementation: (_ctx, value) => {
        const sample = tagSampleOf(value);
        return sample ? (sample.value as CelValue) : value!;
      },
    },
  );
  registerSatisfies(env);
  registerShapeReads(env);
  sharedEnv = env;
  return env;
}

/** Registers what a tree {@link readingShapes} rewrote calls. */
function registerShapeReads(env: ReturnType<typeof buildCelEnvironment>): void {
  env.registerFunction(
    { name: PLAIN_SCHEMA, form: "global", parameters: [DYN], returns: DYN },
    { cost: { size: 0 }, implementation: (_ctx, schema) => plainSchemaOver(schema) as CelValue },
  );
  env.registerFunction(
    { name: WRITTEN, form: "global", parameters: [DYN], returns: DYN },
    { cost: { size: 0 }, implementation: (_ctx, value) => writtenValueOf(value) as CelValue },
  );
  // A list is asked for a value among its items, a map for one of its keys.
  env.registerFunction(
    { name: WRITTEN_ITEMS, form: "global", parameters: [DYN], returns: DYN },
    { cost: { size: 0 }, implementation: (_ctx, held) => (Array.isArray(held) ? (writtenValueOf(held) as CelValue) : held!) },
  );
}

const written = (node: CelNode, name = WRITTEN): CelNode =>
  node.kind === "literal" || isTypeCall(node) ? node : { kind: "call", name, nameRange: node.range, args: [node], range: node.range };

/** A call reading its argument at every depth, over the argument as written;
 *  `plainSchema` through the shapes the schema names, a level at a time. */
function shapeReadingCall(node: CelNode): CelNode {
  if (node.kind === "receiverCall") return DEEP_READERS.has(node.name) ? { ...node, receiver: written(node.receiver) } : node;
  if (node.kind !== "call") return node;
  if (node.name === "plainSchema" && node.args.length === 1) return { ...node, name: PLAIN_SCHEMA };
  return DEEP_READERS.has(node.name) ? { ...node, args: node.args.map((arg) => written(arg)) } : node;
}

/** The tree of a module function's body, which a rule may hand a schema read
 *  through the shapes it names: what reads a value whole reads it as written. */
function readingShapes(node: CelNode): CelNode {
  const rebuilt = shapeReadingCall(mapChildren(node, readingShapes));
  if (rebuilt.kind !== "binary" || !IDENTITY_OPERATORS.has(rebuilt.operator)) return rebuilt;
  // Compared with a literal or a type, a value is not walked.
  if ([rebuilt.left, rebuilt.right].some((side) => side.kind === "literal" || isTypeCall(side))) return rebuilt;
  return { ...rebuilt, left: written(rebuilt.left), right: written(rebuilt.right, rebuilt.operator === "in" ? WRITTEN_ITEMS : WRITTEN) };
}

let bodyEnv: ReturnType<typeof buildCelEnvironment> | undefined;

/** Compiles a module function's body against `moduleNames`, or undefined where
 *  it does not parse. */
export function compileFunctionBody(source: string, moduleNames: ReadonlySet<string>): ReturnType<ReturnType<typeof ruleEnv>["compile"]> | undefined {
  if (!bodyEnv) registerShapeReads((bodyEnv = buildCelEnvironment()));
  const env = moduleNamesEnvironment(bodyEnv, moduleNames);
  const parsed = env.parse(source);
  return parsed.diagnostics.length > 0 ? undefined : env.compile({ ...parsed, root: readingShapes(parsed.root) });
}

/** Whether a node is a plain chain of member reads off a name — what a read
 *  chain follows, and what a comparison can take as a declaration whole. */
function isPlainChain(node: CelNode): boolean {
  if (node.kind === "ident") return true;
  return node.kind === "select" && !node.optional && isPlainChain(node.operand);
}

const IDENTITY_OPERATORS = new Set(["==", "!=", "in"]);

/** `node` with each child rebuilt by `map`. */
export function mapChildren(node: CelNode, map: (child: CelNode) => CelNode): CelNode {
  switch (node.kind) {
    case "literal":
    case "ident":
    case "unparsed":
      return node;
    case "list":
      return { ...node, elements: node.elements.map((element) => ({ ...element, value: map(element.value) })) };
    case "map":
      return { ...node, entries: node.entries.map((entry) => ({ ...entry, key: map(entry.key), value: map(entry.value) })) };
    case "struct":
      return { ...node, entries: node.entries.map((entry) => ({ ...entry, value: map(entry.value) })) };
    case "select":
    case "unary":
      return { ...node, operand: map(node.operand) };
    case "index":
      return { ...node, operand: map(node.operand), index: map(node.index) };
    case "call":
    case "qcall":
      return { ...node, args: node.args.map(map) };
    case "receiverCall":
      return { ...node, receiver: map(node.receiver), args: node.args.map(map) };
    case "binary":
      return { ...node, left: map(node.left), right: map(node.right) };
    case "conditional":
      return { ...node, condition: map(node.condition), whenTrue: map(node.whenTrue), whenFalse: map(node.whenFalse) };
  }
}

const isTypeCall = (node: CelNode): node is Extract<CelNode, { kind: "call" }> =>
  node.kind === "call" && node.name === "type" && node.args.length === 1;

/** The tree with every `==`, `!=` and `in` evaluated through the rule's own
 *  comparison, and every `type(…)` asked of what a tag fixes. */
function comparedByRule(node: CelNode): CelNode {
  const rebuilt = shapeReadingCall(mapChildren(node, comparedByRule));
  if (isTypeCall(rebuilt)) {
    const [asked] = rebuilt.args;
    return { ...rebuilt, args: [{ kind: "call", name: TYPED_BY_TAG, nameRange: rebuilt.nameRange, args: [asked!], range: asked!.range }] };
  }
  if (rebuilt.kind !== "binary" || !IDENTITY_OPERATORS.has(rebuilt.operator)) return rebuilt;
  const call: CelNode = {
    kind: "call",
    name: rebuilt.operator === "in" ? MEMBER_OF : SAME_VALUE,
    nameRange: rebuilt.range,
    args: [rebuilt.left, rebuilt.right],
    range: rebuilt.range,
  };
  return rebuilt.operator === "!=" ? { kind: "unary", operator: "!", operand: call, range: rebuilt.range } : call;
}

/** The tree with each plain chain a comparison takes as an operand read as
 *  nothing — what the condition reads beyond the values it only compares. */
function withoutComparedOperands(node: CelNode): CelNode {
  const rebuilt = mapChildren(node, withoutComparedOperands);
  const nothing = (operand: CelNode): CelNode =>
    isPlainChain(operand) ? { kind: "literal", literal: { type: "null" }, range: operand.range } : operand;
  // `satisfies` reads its first argument, the declaration, only by identity.
  if (rebuilt.kind === "call" && rebuilt.name === "satisfies")
    return { ...rebuilt, args: rebuilt.args.map((arg, i) => (i === 0 ? nothing(arg) : arg)) };
  if (rebuilt.kind !== "binary" || !IDENTITY_OPERATORS.has(rebuilt.operator)) return rebuilt;
  return { ...rebuilt, left: nothing(rebuilt.left), right: nothing(rebuilt.right) };
}

/** The tree with each plain chain `type(…)` asks about read as nothing — what
 *  the condition reads beyond the types of values. */
function withoutTypeOperands(node: CelNode): CelNode {
  const rebuilt = mapChildren(node, withoutTypeOperands);
  if (!isTypeCall(rebuilt) || !isPlainChain(rebuilt.args[0]!)) return rebuilt;
  return { ...rebuilt, args: [{ kind: "literal", literal: { type: "null" }, range: rebuilt.args[0]!.range }] };
}

/** The bindings that list objects of the resource, whose count is known
 *  whatever they hold: those around an element, and those of its group. */
const COUNTED_BINDINGS: ReadonlySet<string> = new Set(["ancestors", "group"]);

const isCounted = (node: CelNode | undefined): boolean => node?.kind === "ident" && COUNTED_BINDINGS.has(node.name);

/** The tree with each `size` of a counted binding read as nothing. */
function withoutCounts(node: CelNode): CelNode {
  if (node.kind === "receiverCall") {
    // A comprehension's own variable of that name is another list.
    if (isCounted(node.args[0])) return node;
    if (node.name === "size" && isCounted(node.receiver)) return { kind: "literal", literal: { type: "null" }, range: node.range };
  }
  if (node.kind === "call" && node.name === "size" && isCounted(node.args[0])) {
    return { kind: "literal", literal: { type: "null" }, range: node.range };
  }
  return mapChildren(node, withoutCounts);
}

/**
 * The chains `extract` finds in a rule's tree, `ancestors` read as what it is:
 * objects of the resource, the first of them the resource itself. One read
 * whole is therefore the resource read whole, once and not once per level, and
 * a member of the one at an index is that member of any of them.
 */
function ruleChains(root: CelNode, extract: (root: CelNode) => readonly (readonly string[])[]): (readonly string[])[] {
  const chains = extract(withoutCounts(root)).map((chain): readonly string[] => {
    if (chain[0] !== "ancestors") return chain;
    const [, element, member] = chain;
    if (chain.length === 2 && element === EACH_SEGMENT) return chain;
    if (member === undefined || member === ELEMENT_SEGMENT) return ["self"];
    return ["ancestors", EACH_SEGMENT, ...chain.slice(2)];
  });
  return [...new Map(chains.map((chain) => [JSON.stringify(chain), chain])).values()];
}

/** The chains of `reads` that `rest`, the tree without one use of them, does not read. */
function readOnlyThere(reads: readonly (readonly string[])[], rest: CelNode): (readonly string[])[] {
  const beyond = new Set(ruleChains(rest, extractValueReadChains).map((chain) => JSON.stringify(chain)));
  return reads.filter((chain) => !beyond.has(JSON.stringify(chain)));
}

export type CompiledRule =
  | {
      /** The condition's value; past `costBudget` it throws, read by {@link exhaustedRuleBudget}. */
      parsed: (ctx: Record<string, unknown>, costBudget?: CelCostBudget) => unknown;
      /** The expression's value where `ctx` holds values not known (`celUnknown`),
       *  or those it depends on. No declaration is compared by identity here. */
      partially: (ctx: Record<string, unknown>) => CelPartialAnswer;
      chains: readonly (readonly string[])[];
      /** The same reads told apart by what a range holds, for the check of which
       *  VALUES a condition reads (`findDynamicRead`): an iteration variable and
       *  an `in` test read a map's keys, never its values. `chains` stays the
       *  whole-range reading the places a rule reads are worked out from. */
      reads: readonly (readonly string[])[];
      /** The chains of `reads` read only as an operand of `==`, `!=` or `in`, or
       *  as the declaration `satisfies` asks about: a bound declaration there is
       *  read by identity, so what it holds is not read. */
      identityReads: readonly (readonly string[])[];
      /** The chains of `reads` read only to ask `type(…)`: a tag that fixes its
       *  value's type answers for a value not known yet. */
      typeReads: readonly (readonly string[])[];
      /** The module functions it calls, as written (`Self.fits`). */
      calls: readonly string[];
      /** The condition's tree as written, for what a failed evaluation read. */
      root: CelNode;
    }
  | { reason: string };

/**
 * A rule's condition, parsed once per process rather than once per resource.
 *
 * The pass runs over every resource of a kind and at the editor's
 * keystroke-time analysis, so a workspace with fifty tables parsed the same
 * six conditions fifty times each. The source string is the whole key: the
 * environment is stateless and shared, so two identical conditions genuinely
 * compile to the same program. A parse FAILURE is cached too — it is a property
 * of the condition, and re-deriving it per resource costs the same as the
 * success it replaced.
 *
 * BOUNDED, because the editor analyses on every keystroke: a kind author editing
 * a `condition:` interns one entry per character typed, and every one of those
 * intermediate strings is dead the moment the next arrives. Insertion-ordered
 * eviction is enough — the working set is the conditions a workspace actually
 * declares, and a stale entry costs one re-parse.
 */
const RULE_CACHE_LIMIT = 512;
const compiledRules = new Map<string, CompiledRule>();

const EMPTY_NAMES: ReadonlySet<string> = new Set();

function calledFunctions(root: CelNode): string[] {
  const out = new Set<string>();
  const walk = (node: CelNode): void => {
    const call = moduleCallOf(node);
    if (call) out.add(call.qualified);
    for (const child of childNodes(node)) walk(child);
  };
  walk(root);
  return [...out];
}

export function compileRuleCondition(
  condition: string,
  /** The DECLARING kind's module names. A condition is written by the kind's
   *  author, so a call it makes resolves in that module's scope — not in the
   *  scope of whichever manifest the rule is run against. */
  moduleNames?: ReadonlySet<string>,
): CompiledRule {
  const key = cacheKey(condition, moduleNames);
  const cached = compiledRules.get(key);
  if (cached) return cached;
  let result: CompiledRule;
  // Read against the declaring kind's own names, so a call it writes resolves
  // in that module's scope rather than in whichever manifest the rule runs
  // against.
  const env = moduleNamesEnvironment(ruleEnv(), moduleNames ?? EMPTY_NAMES);
  const parsed = env.parse(condition);
  const diagnostic = parsed.diagnostics[0];
  if (diagnostic) {
    // The text the condition's own CEL pass reports; "unknown", not "reads
    // nothing", so the caller checks the whole of every binding.
    result = { reason: diagnostic.message };
  } else {
    // Equality and membership are the rule's own: a bound declaration is equal
    // only to itself.
    const program = env.compile({ ...parsed, root: comparedByRule(parsed.root) });
    const reads = ruleChains(parsed.root, extractValueReadChains);
    let partial: CelPartialProgram | undefined;
    result = {
      // The caller hands the module's dispatch table in the activation, under
      // a key outside CEL's identifier grammar, so no author can reach past
      // the export gate. The engine takes it as the per-evaluation namespace
      // seam instead — nothing in an activation can name a function — so it is
      // lifted out here rather than left as a binding the expression could
      // never read.
      parsed: (ctx, costBudget) => {
        const { [MODULE_CALL_DISPATCH_KEY]: table, ...activation } = ctx;
        return program.evaluate(activation as never, {
          namespaceFunction: dispatchOverViews(table as ModuleCallDispatch | undefined),
          // Decided at load, so a deprecated clock call reads the time it is decided at.
          now: loadTimeNow(),
          ...(costBudget ? { costBudget } : {}),
        });
      },
      partially: (ctx) => {
        const { [MODULE_CALL_DISPATCH_KEY]: table, ...activation } = ctx;
        return (partial ??= env.compilePartial(parsed)).evaluate(activation as never, {
          namespaceFunction: dispatchOverViews(table as ModuleCallDispatch | undefined),
          now: loadTimeNow(),
        });
      },
      // What the condition reads, a comprehension's iteration variable followed
      // to the member it reads on each element — so an expression in a field of
      // an element the condition never reads does not stop the rule running.
      chains: ruleChains(parsed.root, extractReadChains),
      reads,
      identityReads: readOnlyThere(reads, withoutComparedOperands(parsed.root)),
      typeReads: readOnlyThere(reads, withoutTypeOperands(parsed.root)),
      calls: calledFunctions(parsed.root),
      root: parsed.root,
    };
  }
  if (compiledRules.size >= RULE_CACHE_LIMIT) {
    const oldest = compiledRules.keys().next();
    if (!oldest.done) compiledRules.delete(oldest.value);
  }
  compiledRules.set(key, result);
  return result;
}

/** The cache key: source AND the name set it was resolved against.
 *
 *  The same text means two different programs in two modules — `Billing.f(x)`
 *  is a module call where `Billing` is imported and a method call on an unknown
 *  receiver where it is not — so keying on the source alone would serve one
 *  module's compilation to the other. Sorted, so declaration order is not a
 *  second entry. */
function cacheKey(condition: string, moduleNames?: ReadonlySet<string>): string {
  return moduleNames === undefined || moduleNames.size === 0
    ? condition
    : `${[...moduleNames].sort().join(",")}\u0000${condition}`;
}

/** Where in a rule an expression is written: how it is analyzed, and the words
 *  its refusals open with. */
interface RuleExpressionSite {
  readonly engine: TemplatingEngine;
  readonly label: string;
  /** Why a non-deterministic call cannot stand here. */
  readonly nondeterministic: string;
  /** Why an expression of the type `type` cannot stand here, where one cannot. */
  readonly refusesType?: (type: CelType) => string | undefined;
}

const CONDITION_SITE: RuleExpressionSite = {
  engine: celEngine,
  label: "Rule condition",
  nondeterministic: "A check whose verdict depends on when it ran is not a check.",
};

/** Whether a value of the checked type may be a list. */
const mayBeList = (type: CelType): boolean =>
  type.kind === "union" ? type.members.some(mayBeList) : !["primitive", "map", "record", "optional"].includes(type.kind);

const GROUP_BY_SITE: RuleExpressionSite = {
  engine: celEngine,
  label: "Rule 'groupBy'",
  nondeterministic: CONDITION_SITE.nondeterministic,
  refusesType: (type) =>
    mayBeList(type) ? undefined : `answers '${formatType(type)}', not a list of keys. Write each key in a list, e.g. [this.name].`,
};

const MESSAGE_SITE: RuleExpressionSite = {
  engine: interpolateEngine,
  label: "Rule message",
  nondeterministic: "A message evaluated at telo check must say the same whenever it ran.",
};

/**
 * Why a condition cannot serve as a check, as messages for the declaring kind.
 *
 * Two refusals beyond the CEL diagnostics themselves, for a catalog function: one
 * only the running host supplies (a throwing stub here, so the rule could never run
 * at `telo check`), and a non-deterministic one (a verdict that depends on when
 * it ran is not a verdict). A MODULE call is judged by the same two flags,
 * derived for the function it reaches — {@link conditionCallRefusals}, asked
 * once every function in the analysis is known.
 */
export function conditionRefusals(
  condition: string,
  moduleNames: ReadonlySet<string> | undefined,
  bindings: readonly string[],
  /** Bindings typed to full depth by a JSON Schema (a referrer rule's `inputs`,
   *  by the kind's `inputType`); every other binding is `dyn`. */
  typed?: Readonly<Record<string, Record<string, any>>>,
): RuleConditionFinding[] {
  return expressionRefusals(CONDITION_SITE, condition, moduleNames, bindings, typed);
}

/** Why a rule's `groupBy` source cannot group: held to what a condition is
 *  held to, over `bindings` (the condition's without `group`), and to
 *  answering a list. */
export function groupByRefusals(
  source: string,
  moduleNames: ReadonlySet<string> | undefined,
  bindings: readonly string[],
  typed?: Readonly<Record<string, Record<string, any>>>,
): RuleConditionFinding[] {
  return expressionRefusals(GROUP_BY_SITE, source, moduleNames, bindings, typed);
}

/** Whether {@link groupByRefusals} refuses the source: such a rule is reported
 *  at the kind that declares it and never evaluated. */
export function groupByRefused(
  source: string,
  moduleNames: ReadonlySet<string> | undefined,
  bindings: readonly string[],
  typed?: Readonly<Record<string, Record<string, any>>>,
): boolean {
  return expressionRefused(GROUP_BY_SITE, source, moduleNames, bindings, typed);
}

/** Why an `!interpolate` message's holes cannot run: each held to what a
 *  condition is held to, over the same bindings. */
export function messageRefusals(
  message: string,
  moduleNames: ReadonlySet<string> | undefined,
  bindings: readonly string[],
  typed?: Readonly<Record<string, Record<string, any>>>,
): RuleConditionFinding[] {
  return expressionRefusals(MESSAGE_SITE, message, moduleNames, bindings, typed);
}

function expressionRefusals(
  site: RuleExpressionSite,
  source: string,
  moduleNames: ReadonlySet<string> | undefined,
  bindings: readonly string[],
  typed?: Readonly<Record<string, Record<string, any>>>,
): RuleConditionFinding[] {
  const out: RuleConditionFinding[] = [];
  const env = moduleNamesEnvironment(ruleEnv(), moduleNames ?? EMPTY_NAMES).clone();
  // Exactly the bindings the family's evaluation binds, so any other root is the
  // engine's unknown identifier at the kind, whether or not a resource exists.
  for (const name of bindings) {
    if (env.hasVariable(name)) continue;
    const schema = typed?.[name];
    env.registerVariable(name, schema ? { schema } : "dyn");
  }
  const result = site.engine.analyze(source, {
    celEnv: env,
    moduleNames,
    rootsDeclared: true,
  });
  for (const diagnostic of result.diagnostics) {
    if (diagnostic.severity === "warning") continue;
    out.push({
      ...(diagnostic.code ? { code: diagnostic.code } : {}),
      message: `${site.label}: ${diagnostic.message}`,
      ...(diagnostic.fix ? { fix: diagnostic.fix } : {}),
    });
  }
  for (const call of result.calls) {
    const forbidden = forbiddenCatalogCall(call);
    if (forbidden === "runtime-host") {
      out.push({ message: `${site.label}: ${runtimeHostReason(call.name)}, so the rule cannot run at telo check.` });
    } else if (forbidden === "non-deterministic") {
      out.push({ message: `${site.label} calls '${call.name}()', which re-evaluates per call. ${site.nondeterministic}` });
    }
  }
  const mistyped = out.length === 0 && result.checkedType !== undefined ? site.refusesType?.(result.checkedType) : undefined;
  if (mistyped !== undefined) out.push({ message: `${site.label} ${mistyped}` });
  return out;
}

const refusedExpressions = new Map<string, boolean>();

/**
 * Whether {@link conditionRefusals} refuses the condition: such a rule is reported at the
 * kind that declares it and never evaluated, so its defect is not reported a second time
 * as a failure to run. Memoized and bounded like the compiled conditions.
 */
export function conditionRefused(
  condition: string,
  moduleNames: ReadonlySet<string> | undefined,
  bindings: readonly string[],
  typed?: Readonly<Record<string, Record<string, any>>>,
): boolean {
  return expressionRefused(CONDITION_SITE, condition, moduleNames, bindings, typed);
}

/** Whether {@link messageRefusals} refuses the message: its holes are then shown
 *  as written and never evaluated, the defect reported at the kind alone. */
export function messageRefused(
  message: string,
  moduleNames: ReadonlySet<string> | undefined,
  bindings: readonly string[],
  typed?: Readonly<Record<string, Record<string, any>>>,
): boolean {
  return expressionRefused(MESSAGE_SITE, message, moduleNames, bindings, typed);
}

function expressionRefused(
  site: RuleExpressionSite,
  source: string,
  moduleNames: ReadonlySet<string> | undefined,
  bindings: readonly string[],
  typed?: Readonly<Record<string, Record<string, any>>>,
): boolean {
  const key = `${site.label}\u0002${bindings.join(",")}\u0001${typed ? JSON.stringify(typed) : ""}\u0001${cacheKey(source, moduleNames)}`;
  const cached = refusedExpressions.get(key);
  if (cached !== undefined) return cached;
  const refused = expressionRefusals(site, source, moduleNames, bindings, typed).length > 0;
  if (refusedExpressions.size >= RULE_CACHE_LIMIT) {
    const oldest = refusedExpressions.keys().next();
    if (!oldest.done) refusedExpressions.delete(oldest.value);
  }
  refusedExpressions.set(key, refused);
  return refused;
}

/** One refusal of a rule's condition: the engine's verdict under its own code, or the
 *  rule's own refusal (no code — the family's `*_RULE_INVALID`). */
export interface RuleConditionFinding {
  readonly code?: string;
  readonly message: string;
  readonly fix?: DiagnosticFix;
}

/** Why a catalog call cannot appear in an expression the analyzer evaluates
 *  before boot — one only the running host supplies (`runtimeHostReason` words
 *  it), or one that re-evaluates per call — or undefined. A module call is judged
 *  by its callee's flags instead. */
export function forbiddenCatalogCall(call: {
  readonly name: string;
  readonly moduleCall?: true;
  readonly deterministic?: boolean;
}): "runtime-host" | "non-deterministic" | undefined {
  if (call.moduleCall) return undefined;
  if (catalogCallNeedsRuntimeHost(call.name)) return "runtime-host";
  if (NON_DETERMINISTIC.has(call.name) || call.deterministic === false) return "non-deterministic";
  return undefined;
}

/**
 * Why the MODULE calls a condition makes stop it serving as a check — the
 * catalog's two refusals applied through each function's derived flags.
 *
 * A function written in CEL whose body reaches neither kind of leaf passes, and
 * is evaluated by the analyzer when the rule runs. One that reaches a function
 * only the running host supplies — a native function above all, whose code the analyzer never has —
 * could never run here; one that reaches a non-deterministic function would make
 * the verdict depend on when it ran. Each message names the chain to the leaf.
 * A call reaching no function at all could not run either.
 */
export function conditionCallRefusals(
  condition: string,
  moduleNames: ReadonlySet<string>,
  flagsOf: (qualified: string) => CallableFlags | undefined,
): string[] {
  return callRefusals(CONDITION_SITE, [condition], moduleNames, flagsOf);
}

/** {@link conditionCallRefusals} for a `groupBy`. */
export function groupByCallRefusals(
  source: string,
  moduleNames: ReadonlySet<string>,
  flagsOf: (qualified: string) => CallableFlags | undefined,
): string[] {
  return callRefusals(GROUP_BY_SITE, [source], moduleNames, flagsOf);
}

/** {@link conditionCallRefusals} for the holes of an `!interpolate` message. */
export function messageCallRefusals(
  message: RuleMessage,
  moduleNames: ReadonlySet<string>,
  flagsOf: (qualified: string) => CallableFlags | undefined,
): string[] {
  return callRefusals(MESSAGE_SITE, ruleMessageHoles(message).map((hole) => hole.expr), moduleNames, flagsOf);
}

/** The module functions a condition calls, as written (`Self.fits`), in call
 *  order; none where it does not parse — `conditionRefusals` reports that. */
export function conditionModuleCalls(condition: string, moduleNames: ReadonlySet<string>): string[] {
  const parsed = moduleNamesEnvironment(ruleEnv(), moduleNames).parse(condition);
  return parsed.diagnostics.length > 0 ? [] : [...moduleCallNames(parsed.root)];
}

function callRefusals(
  site: RuleExpressionSite,
  sources: readonly string[],
  moduleNames: ReadonlySet<string>,
  flagsOf: (qualified: string) => CallableFlags | undefined,
): string[] {
  const out: string[] = [];
  const reported = new Set<string>();
  for (const source of sources) {
    for (const qualified of conditionModuleCalls(source, moduleNames)) {
      if (reported.has(qualified)) continue;
      reported.add(qualified);
      const flags = flagsOf(qualified);
      if (!flags) {
        out.push(
          `${site.label} calls '${qualified}', which reaches no function this module can call. ` +
            "A rule is evaluated at telo check, so every call it makes must reach a function " +
            "written in CEL.",
        );
      } else if (flags.needsRuntimeHost) {
        out.push(
          `${site.label} calls '${qualified}', which needs the runtime's host ` +
            `(${renderChain(flags.needsRuntimeHostVia)}): a native function's code is never available ` +
            "to the analyzer, so the rule could never run at telo check.",
        );
      } else if (!flags.deterministic) {
        out.push(
          `${site.label} calls '${qualified}', which re-evaluates per call ` +
            `(${renderChain(flags.nondeterministicVia)}). ${site.nondeterministic}`,
        );
      }
    }
  }
  return out;
}

/**
 * A rule's `message`: plain text, or `!interpolate` text whose holes read the
 * rule's own bindings and are evaluated only when the rule is violated.
 */
export interface RuleMessage {
  readonly source: string;
  readonly interpolated: boolean;
}

/** A non-empty `message` as written, or undefined. A plain string holding `${{`
 *  is plain text here; the untagged-interpolation refusal reports it. */
export function readRuleMessage(value: unknown): RuleMessage | undefined {
  if (typeof value === "string") return value.length > 0 ? { source: value, interpolated: false } : undefined;
  if (isTaggedSentinel(value) && value.engine === interpolateEngine.name && value.source.length > 0) {
    return { source: value.source, interpolated: true };
  }
  return undefined;
}

/** The holes of an `!interpolate` message — none for plain text, or for one
 *  whose holes cannot be read, which its own refusal reports. */
export function ruleMessageHoles(message: RuleMessage | undefined): readonly InterpolationHole[] {
  if (!message?.interpolated) return [];
  const reading = readInterpolationHoles(message.source);
  return reading.ok ? reading.holes : [];
}

/** A compiled rule expression. */
export type CompiledRuleProgram = Exclude<CompiledRule, { reason: string }>;

/**
 * Every expression a rule evaluates, compiled: its condition, then its
 * `groupBy` and each hole of its message that compiles — what the places a rule reads are worked out
 * from. None when the condition does not compile, which the kind's own check
 * refuses: such a rule reads nothing.
 */
export function ruleReadPrograms(
  rule: { readonly condition: string; readonly groupBy?: string; readonly message?: RuleMessage },
  moduleNames?: ReadonlySet<string>,
): CompiledRuleProgram[] {
  const condition = compileRuleCondition(rule.condition, moduleNames);
  if ("reason" in condition) return [];
  const out: CompiledRuleProgram[] = [condition];
  for (const source of [...(rule.groupBy === undefined ? [] : [rule.groupBy]), ...ruleMessageHoles(rule.message).map((hole) => hole.expr)]) {
    const compiled = compileRuleCondition(source, moduleNames);
    if (!("reason" in compiled)) out.push(compiled);
  }
  return out;
}

/** The instant a condition decided at load is evaluated at: the host's clock, read now. */
export function loadTimeNow(): CelTimestamp | undefined {
  const now = celTimestampFromMillis(Date.now());
  return isCelTimestamp(now) ? now : undefined;
}
