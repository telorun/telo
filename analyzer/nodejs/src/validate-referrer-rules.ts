/**
 * The strict half of the `x-telo-referrer-rules` accessor split
 * (`validate-resource-rules.ts` / `validate-zone-slots.ts` precedent), plus the
 * evaluation pass that runs a kind's rules against the resources referencing it.
 *
 * Both halves live here because they fail in opposite directions and must agree
 * about what a rule MEANS: a declaration the reader cannot parse is silently
 * unenforced — the check reads as passing when it never ran — while a rule that
 * throws would otherwise be reported against a consumer's manifest, blaming an
 * author for a defect in someone else's kind.
 *
 * A CONSUMER of the call graph with no traversal of its own: the referrers are
 * `edgesTo` on the resource's node, exactly as the zone projection consumes the
 * outgoing direction. What it hands back is plain findings; the caller pushes
 * them.
 *
 * Ownership splits by whose defect it is, and lands one hop further out than for
 * a resource rule. A VIOLATION belongs to the data — but the offending data is
 * the REFERRER's, so the finding names that manifest and the analyzer reports it
 * when the referrer is the entry's own. A rule that throws or exhausts its
 * budget is a defect in the rule, anchored on the declaring definition.
 *
 * Browser-safe: no Node built-ins.
 */
import { ruleKindsProblems } from "./rule-kinds.js";
import type { ResourceManifest } from "@telorun/sdk";
import type { CelCostBudget } from "@telorun/cel";
import { MODULE_CALL_DISPATCH_KEY, type ModuleCallDispatch } from "@telorun/templating";
import {
  REFERRER_RULES_ANNOTATION,
  readRawReferrerRules,
  readReferrerRules,
  type ReferrerRule,
  REFERRER_RULE_BINDINGS,
  referrerRuleBindings,
} from "./referrer-rule.js";
import {
  bindingFailureReason,
  isSilentBindingFailure,
  type PeerBinder,
  type PeerBindingFailure,
  type PeersTarget,
} from "./peer-binding.js";
import {
  celSourceOf,
  dynamicReadFinder,
  type DynamicLeaf,
  groupByBindings,
  isTaggedCondition,
  parseRulePointer,
  pointerSegments,
  pointerToPath,
  readsAncestors,
  resolveRuleSubjects,
  type RuleSubject,
  unfoldOnce,
} from "./resource-rule.js";
import { isJudgedDeclaration } from "./judged-declaration.js";
import { ruleListPath, uncheckedRuleText, unfinishedRuleText } from "./judgement-rules.js";
import { PREPARED_LIMIT_EXCEEDED, type PreparedLimit } from "./declaration-text.js";
import { groupByProblems, RuleGroupExhausted, RuleGroupFailure, RuleGroups } from "./rule-group.js";
import { isGeneratedDeclaration } from "./generated-name.js";
import type { InputsBinding, InputsUnreadable } from "./inputs-binding.js";
import { manifestDeclarationKey, markDeclarationIdentity } from "./rule-binding-marks.js";
import {
  RULE_BUDGET_EXHAUSTED,
  RULE_COST_BUDGET,
  UNTAGGED_CONDITION,
  compileRuleCondition,
  conditionRefused,
  conditionRefusals,
  exhaustedRuleBudget,
  groupByRefusals,
  groupByRefused,
  messageRefusals,
  readRuleMessage,
  ruleCostBudget,
  untaggedConditionFix,
} from "./rule-condition.js";
import { messageFailureText, renderRuleMessage, type RuleMessageFailure } from "./rule-message.js";
import { RefusedDataReader, typedElementAt, typedWithin, type DeclarationTyping, type RuleRoot } from "./rule-failing-read.js";
import { RuleShapeViews } from "./rule-shape-view.js";
import { isUnanswered } from "./schema-comparison.js";
import type { DiagnosticFix } from "./types.js";
import { ruleIdentity } from "./rule-inheritance.js";
import {
  groupOverReferenceMessage,
  inheritedCodeMessage,
  resolvedRuleView,
  type RulePointerVerdict,
} from "./validate-resource-rules.js";
import { printedKindOf, quotedKindOf } from "./kind-spelling.js";
import type { DeclarationLabels, Label } from "./declaration-label.js";
import { parseKeys, pathText } from "./template-expansion.js";
import type { WrittenPlace } from "./quoted-place.js";
import { elementPlace, unknownValuePlace, unknownValueText, writtenPlace, type UnknownValuePlace } from "./unknown-value-place.js";

export interface ReferrerRuleIssue {
  /** The family's own refusal, or the engine's verdict on a condition under its code. */
  code: string;
  manifest: ResourceManifest;
  path: string;
  message: string;
  fix?: DiagnosticFix;
}

/** One resource that reaches the resource under test, and where it does so. */
export interface Referrer {
  readonly manifest: ResourceManifest;
  readonly kind: string;
  readonly name: string;
  /** Concrete path of the slot in the referrer (`mounts[1].mount`) — the anchor. */
  readonly path: string;
}

/** One rule's verdict on one referrer. */
export type ReferrerRuleFinding =
  | {
      kind: "violation";
      rule: ReferrerRule;
      referrer: Referrer;
      message: string;
      /** Under `in:`, the element's path in the judged resource. */
      element?: string;
      /** The callers an `{ inputs: }` binding was read through. */
      through?: readonly ResourceManifest[];
      /** A hole of the message that failed: shown as written in `message`. */
      messageFailure?: RuleMessageFailure;
    }
  /** `unknown`: where the value was written, where a binding of the rule places it. */
  | { kind: "skipped"; rule: ReferrerRule; referrer: Referrer; dynamic: DynamicLeaf; unknown?: UnknownValuePlace }
  | { kind: "unbound"; rule: ReferrerRule; referrer: Referrer; failure: PeerBindingFailure }
  /** `in`: the expression that failed, the condition where absent; `element`,
   *  under `in:`: the path it failed at in the judged resource. */
  | { kind: "failed"; rule: ReferrerRule; referrer?: Referrer; reason: string; in?: "groupBy"; element?: string }
  /** The rule spent its cost budget judging `referrer`; the referrers after it
   *  went unjudged. `maximum`, in a judgement: the budget it ran out of. */
  | { kind: "over-budget"; rule: ReferrerRule; referrer: Referrer; maximum?: number };

/** What a peer rule needs beyond the referrers themselves: the binder that
 *  resolves a referrer's collection into declarations. Absent for a host that
 *  cannot resolve one — a rule declaring `peers:` then reports as unbound rather
 *  than running with the binding missing, which would evaluate a condition
 *  against names that are simply not there.
 *
 *  ONE binder per analysis, because it caches each referrer's resolved
 *  collection and both the evaluation and the exercised check ask for it. */
export interface ReferrerRuleContext {
  readonly peerBinder?: PeerBinder;
  /** The DECLARING kind's module names, so a call the condition makes resolves
   *  in the scope its author wrote it in. */
  readonly moduleNames?: ReadonlySet<string>;
  /** The functions the condition may call, evaluated by the analyzer
   *  (`function-body-evaluator.ts`). */
  readonly functions?: ModuleCallDispatch;
  /** What types the declarations a rule binds: a failure on data a schema
   *  already refuses is that schema finding's, not the rule's. */
  readonly typing?: DeclarationTyping;
  /** The declaring kind's `inputType`, typing a `resolveInputs:` rule's
   *  `inputs` as its strict half typed it. */
  readonly inputType?: Record<string, any>;
  /** What the slot reaching the resource passes, for a `resolveInputs:` rule:
   *  every distinct binding, or `"outside"` when the slot passes none of the
   *  members it names. Absent: the rule judges nothing. */
  readonly inputs?: (rule: ReferrerRule) => readonly InputsBinding[] | "outside" | InputsUnreadable;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** What a `peers:` pointer names in the referrer kind it is filtered to. Defined
 *  with the binding vocabulary; re-exported here because this is the surface
 *  that consumes it. The caller resolves it — only it holds the definition
 *  registry, and only after every kind is registered, since a rule may name a
 *  kind declared later in the same file. */
export type { PeersTarget };

export interface ReferrerRuleDeclarationContext {
  /** Resolves a rule's `peers:` against its `referrer:` kind. Omit to skip the
   *  check — the safe direction for a host with no registry. */
  readonly peersTarget?: (referrerKind: string, pointer: string) => PeersTarget;
  /** Whether the `referrer:` kind declares the field a `resolve:` pointer names
   *  — `unknown` when the kind cannot be judged here. Omit to skip the check. */
  readonly referrerDeclares?: (referrerKind: string, pointer: string) => RulePointerVerdict;
  /** Whether the `referrer:` kind declares a single reference slot at a
   *  `coReferrers:` pointer — `unknown` when the kind cannot be judged here.
   *  Omit to skip the check. */
  readonly referrerSlot?: (referrerKind: string, pointer: string) => "ok" | "absent" | "unknown";
  /** Whether THIS kind declares the field a `resolveSelf:` pointer names. Omit
   *  to skip the check. */
  readonly selfDeclares?: (pointer: string) => RulePointerVerdict;
  /** The declaring kind's module names — see {@link ReferrerRuleContext}. */
  readonly moduleNames?: ReadonlySet<string>;
  /** For a merge-form child, each rule identity it inherits (`ruleIdentity`)
   *  and the kind declaring it. */
  readonly inherited?: ReadonlyMap<string, string>;
  /** THIS kind's `inputType` along `extends`: a schema, `null` when it declares
   *  none, absent when it cannot be read here. */
  readonly inputType?: Record<string, any> | null;
  /** Whether the kind's `inputType` declares what a `resolveInputs:` pointer
   *  names. Omit to skip the check. */
  readonly inputsDeclare?: (pointer: string) => RulePointerVerdict;
  /** Why an `in:` pointer names no collection of THIS kind, or undefined when
   *  it names one. Omit to skip the check. */
  readonly selfCollection?: (pointer: string) => string | undefined;
}

/**
 * Report every way a kind's referrer-rule declarations are malformed. Runs on
 * the `Telo.Definition` / `Telo.Abstract` doc, so a defect lands on the line the
 * kind's author wrote rather than on a consumer's resource.
 *
 * The `referrer:` filter is NOT resolved here: the registered copy holds it
 * canonical in the declaring module's scope, and a name resolving to nothing is
 * reported by `refConstraintIssues`, which judges the document as written.
 */
export function validateReferrerRuleDeclarations(
  manifest: ResourceManifest,
  context: ReferrerRuleDeclarationContext = {},
): ReferrerRuleIssue[] {
  const own = (manifest as unknown as Record<string, unknown>).schema;
  const raw = readRawReferrerRules(own);
  if (raw === undefined) return [];

  const base = `schema.${REFERRER_RULES_ANNOTATION}`;
  const issues: ReferrerRuleIssue[] = [];
  const issue = (path: string, message: string, fix?: DiagnosticFix): void => {
    issues.push({ code: "REFERRER_RULE_INVALID", manifest, path, message, ...(fix ? { fix } : {}) });
  };

  if (!Array.isArray(raw)) {
    issue(base, `'${REFERRER_RULES_ANNOTATION}' must be an array of rules.`);
    return issues;
  }

  const seen = new Map<string, number>();
  raw.forEach((entry, index) => {
    const at = `${base}[${index}]`;
    if (!isObject(entry)) {
      issue(at, "A rule must be an object with 'condition', 'code' and 'message'.");
      return;
    }

    const condition = celSourceOf(entry.condition);
    if (condition === undefined || condition.length === 0) {
      issue(
        `${at}.condition`,
        "A rule needs a 'condition' — a CEL expression over 'referrer' (the resource that " +
          "references this one) and 'self', TRUE when the rule holds. Write it with the !cel tag.",
      );
    }
    if (typeof entry.code !== "string" || entry.code.length === 0) {
      issue(
        `${at}.code`,
        "A rule needs a 'code' naming it. It is reported in the diagnostic's data.rule, " +
          "not as a diagnostic code — every violation reports under REFERRER_RULE_VIOLATED.",
      );
    } else {
      // One code per referrer filter: two rules of one code over different
      // referrer kinds are one judgement told apart by the kind they judge.
      const key = ruleIdentity(REFERRER_RULES_ANNOTATION, entry)!;
      const first = seen.get(key);
      const ancestor = context.inherited?.get(key);
      if (ancestor !== undefined) {
        issue(
          `${at}.code`,
          inheritedCodeMessage(
            entry.code,
            ancestor,
            typeof entry.referrer === "string" ? ` for referrer '${entry.referrer}'` : "",
          ),
        );
      } else if (first !== undefined) {
        issue(
          `${at}.code`,
          `Rule code '${entry.code}' is already used by rule ${first} for the same referrer. A code ` +
            "names one rule per referrer kind, so two rules sharing both are indistinguishable in data.rule.",
        );
      } else {
        seen.set(key, index);
      }
    }
    const message = readRuleMessage(entry.message);
    if (!message) {
      issue(
        `${at}.message`,
        "A rule needs a 'message' saying what the referrer must do — only the kind's author " +
          "knows that, and the analyzer supplies only where and what. Write it as text, or as " +
          "!interpolate text whose holes read the rule's bindings.",
      );
    } else if (message.interpolated) {
      const typed = entry.resolveInputs !== undefined && isObject(context.inputType) ? { inputs: context.inputType } : undefined;
      for (const refusal of messageRefusals(message.source, context.moduleNames, referrerRuleBindings(entry), typed)) {
        issue(`${at}.message`, refusal.message, refusal.fix);
      }
    }
    if (entry.referrer !== undefined && typeof entry.referrer !== "string") {
      issue(
        `${at}.referrer`,
        "'referrer' names the kind a referring resource must be, in the same alias-qualified " +
          "grammar as extends: (Self.Server, Acme.Server, Telo.Something). Omit it to apply the " +
          "rule to every referrer.",
      );
    }
    if (entry.severity !== undefined && entry.severity !== "error" && entry.severity !== "warning") {
      issue(`${at}.severity`, "'severity' must be 'error' or 'warning'.");
    }

    if (condition !== undefined && condition.length > 0 && !isTaggedCondition(entry.condition)) {
      issue(`${at}.condition`, UNTAGGED_CONDITION, untaggedConditionFix(condition));
    }

    validatePeersDeclaration(entry, at, issue, context);
    validateCoReferrersDeclaration(entry, at, issue, context);
    validateResolveDeclaration(entry, at, issue, context);
    validateResolveSelfDeclaration(entry, at, issue, context);
    validateResolveInputsDeclaration(entry, at, issue, context);
    validateInDeclaration(entry, at, issue, context);
    if (entry.kinds !== undefined) {
      const named = typeof entry.code === "string" && entry.code.length > 0 ? entry.code : String(index);
      for (const problem of ruleKindsProblems(entry.kinds, named)) issue(`${at}${problem.at}`, problem.message);
    }

    const typed = entry.resolveInputs !== undefined && isObject(context.inputType) ? { inputs: context.inputType } : undefined;
    const bindings = referrerRuleBindings(entry);
    for (const [key, refusals] of [
      ["groupBy", groupByProblems(entry, context.moduleNames, groupByBindings(bindings), typed)],
      ["condition", condition ? conditionRefusals(condition, context.moduleNames, bindings, typed) : []],
    ] as const) {
      for (const refusal of refusals) {
        issues.push({
          code: refusal.code ?? "REFERRER_RULE_INVALID",
          manifest,
          path: `${at}.${key}`,
          message: refusal.message,
          ...(refusal.fix ? { fix: refusal.fix } : {}),
        });
      }
    }
  });

  return issues;
}

/** The strict half of `peers:` — the binding that lets a rule reach a referrer's
 *  OTHER entries, which is also the one that fails invisibly: a pointer naming a
 *  collection nothing in resolves would leave the rule seeing no declaration at
 *  all, and a check that never sees its subject reads as passing. */
function validatePeersDeclaration(
  entry: Record<string, unknown>,
  at: string,
  issue: (path: string, message: string) => void,
  context: ReferrerRuleDeclarationContext,
): void {
  const { peers } = entry;
  if (peers === undefined) return;
  if (typeof peers !== "string") {
    issue(
      `${at}.peers`,
      "'peers' is a JSON Pointer naming a collection OF THE REFERRER (e.g. /tables), whose " +
        "other entries bind as 'peers' and whose own entry binds as 'entry'.",
    );
    return;
  }
  if (pointerSegments(peers) === undefined || peers === "" || peers === "/") {
    issue(
      `${at}.peers`,
      `'peers' must be a JSON Pointer to a collection, e.g. /tables — '${peers}' is not one.`,
    );
    return;
  }
  if (typeof entry.referrer !== "string" || entry.referrer.length === 0) {
    issue(
      `${at}.peers`,
      "'peers' names a collection of the REFERRER, so the rule must also declare 'referrer:' — " +
        "without a kind there is nothing to check the pointer against, and a pointer that " +
        "resolves to nothing disables the rule in silence.",
    );
    return;
  }
  const target = context.peersTarget?.(entry.referrer, peers);
  if (target === "absent") {
    issue(
      `${at}.peers`,
      `'${entry.referrer}' declares no collection at '${peers}'. A pointer that resolves to ` +
        "nothing binds no peers, so the rule would never see a sibling declaration.",
    );
  } else if (target === "plain") {
    issue(
      `${at}.peers`,
      `'${peers}' on '${entry.referrer}' holds plain data — nothing in it is a reference, so ` +
        "no entry resolves to a declaration and the rule would run against values it cannot " +
        "compare. Name a collection whose items are, or contain, a reference.",
    );
  }
}

/** The strict half of `coReferrers:` — a pointer to the reference slot of the
 *  referrer kind through which it reaches `self`. A pointer naming no such slot
 *  matches no referrer, so the rule would never run, and say so nowhere. */
function validateCoReferrersDeclaration(
  entry: Record<string, unknown>,
  at: string,
  issue: (path: string, message: string) => void,
  context: ReferrerRuleDeclarationContext,
): void {
  const { coReferrers } = entry;
  if (coReferrers === undefined) return;
  if (
    typeof coReferrers !== "string" ||
    pointerSegments(coReferrers) === undefined ||
    coReferrers === "" ||
    coReferrers === "/"
  ) {
    issue(
      `${at}.coReferrers`,
      "'coReferrers' is a JSON Pointer naming the reference slot of the REFERRER kind through " +
        "which it reaches this resource (e.g. /table); the other declarations reaching it there " +
        "bind as 'coReferrers'.",
    );
    return;
  }
  if (typeof entry.referrer !== "string" || entry.referrer.length === 0) {
    issue(
      `${at}.coReferrers`,
      "'coReferrers' names a reference slot of the REFERRER, so the rule must also declare " +
        "'referrer:' — without a kind there is nothing to check the pointer against.",
    );
    return;
  }
  if (context.referrerSlot?.(entry.referrer, coReferrers) === "absent") {
    issue(
      `${at}.coReferrers`,
      `'${entry.referrer}' declares no reference slot at '${coReferrers}'. The pointer must name ` +
        "the slot through which the referrer reaches this resource — one reference, not a " +
        "collection — or no referrer ever matches and the rule never runs.",
    );
  }
}

const notAGroupedPointer = (key: string): string =>
  `Each '${key}' entry must be a JSON Pointer starting with '/', optionally with '*' and repeated groups '(…)*'.`;

/** The strict half of `resolveSelf:` — pointers into this kind's own reference
 *  slots, which may continue past one into the declaration it names. */
function validateResolveSelfDeclaration(
  entry: Record<string, unknown>,
  at: string,
  issue: (path: string, message: string) => void,
  context: ReferrerRuleDeclarationContext,
): void {
  const { resolveSelf } = entry;
  if (resolveSelf === undefined) return;
  if (!Array.isArray(resolveSelf)) {
    issue(`${at}.resolveSelf`, "'resolveSelf' must be a list of JSON Pointers to this kind's reference slots.");
    return;
  }
  resolveSelf.forEach((pointer: unknown, i: number) => {
    if (typeof pointer !== "string" || !unfoldOnce(pointer) || pointer === "" || pointer === "/") {
      issue(`${at}.resolveSelf[${i}]`, notAGroupedPointer("resolveSelf"));
      return;
    }
    const verdict = context.selfDeclares?.(pointer);
    if (verdict === "repeats-over-reference") {
      issue(`${at}.resolveSelf[${i}]`, groupOverReferenceMessage("resolveSelf", pointer));
    } else if (verdict === "absent") {
      issue(
        `${at}.resolveSelf[${i}]`,
        `'resolveSelf' names '${pointer}', which this kind does not declare. It must name a ` +
          "reference slot of this kind, or a collection of them, and may continue inside what it names.",
      );
    }
  });
}

/** The strict half of `resolveInputs:` — pointers into what the slot reaching
 *  this kind passes, typed by this kind's own `inputType`, so the kind must
 *  declare one and each pointer must name something it declares. */
function validateResolveInputsDeclaration(
  entry: Record<string, unknown>,
  at: string,
  issue: (path: string, message: string) => void,
  context: ReferrerRuleDeclarationContext,
): void {
  const { resolveInputs } = entry;
  if (resolveInputs === undefined) return;
  if (!Array.isArray(resolveInputs)) {
    issue(`${at}.resolveInputs`, "'resolveInputs' must be a list of JSON Pointers into the inputs this kind is called with.");
    return;
  }
  if (context.inputType === null) {
    issue(
      `${at}.resolveInputs`,
      "'resolveInputs' binds the inputs this kind is called with, typed by its 'inputType', and this kind declares " +
        "none — declare the members a caller passes in 'inputType'.",
    );
    return;
  }
  resolveInputs.forEach((pointer: unknown, i: number) => {
    if (typeof pointer !== "string" || !pointerSegments(pointer) || pointer === "" || pointer === "/") {
      issue(`${at}.resolveInputs[${i}]`, "Each 'resolveInputs' entry must be a JSON Pointer starting with '/', naming an input member.");
    } else if (context.inputsDeclare?.(pointer) === "absent") {
      issue(
        `${at}.resolveInputs[${i}]`,
        `'resolveInputs' names '${pointer}', which this kind's 'inputType' does not declare, so no call ever binds it.`,
      );
    }
  });
}

/** The strict half of a referrer rule's `in:` — a collection of THIS kind, as on
 *  a resource rule, and never beside `peers:`, which iterates the referrer's. */
function validateInDeclaration(
  entry: Record<string, unknown>,
  at: string,
  issue: (path: string, message: string) => void,
  context: ReferrerRuleDeclarationContext,
): void {
  const collection = entry.in;
  if (collection === undefined) return;
  if (entry.peers !== undefined) {
    issue(
      `${at}.in`,
      "'in' iterates a collection of this resource and 'peers' a collection of the referrer; a rule takes one of " +
        "them, so write two rules.",
    );
    return;
  }
  if (typeof collection !== "string" || !parseRulePointer(collection)) {
    issue(
      `${at}.in`,
      `'in' must be a JSON Pointer to a collection of this kind, optionally with '*' and repeated groups '(…)*', got ` +
        `${JSON.stringify(collection)}.`,
    );
    return;
  }
  const problem = context.selfCollection?.(collection);
  if (problem !== undefined) issue(`${at}.in`, problem);
}

/** The strict half of a referrer rule's `resolve:` — pointers into the
 *  referrer's own reference slots, so the rule names the kind they belong to. */
function validateResolveDeclaration(
  entry: Record<string, unknown>,
  at: string,
  issue: (path: string, message: string) => void,
  context: ReferrerRuleDeclarationContext,
): void {
  const { resolve } = entry;
  if (resolve === undefined) return;
  if (!Array.isArray(resolve)) {
    issue(`${at}.resolve`, "'resolve' must be a list of JSON Pointers to the referrer kind's reference slots.");
    return;
  }
  if (typeof entry.referrer !== "string" || entry.referrer.length === 0) {
    issue(
      `${at}.resolve`,
      "'resolve' names reference slots of the REFERRER, so the rule must also declare 'referrer:' — " +
        "without a kind there is nothing to check the pointers against.",
    );
    return;
  }
  const referrer = entry.referrer;
  resolve.forEach((pointer: unknown, i: number) => {
    if (typeof pointer !== "string" || !unfoldOnce(pointer) || pointer === "" || pointer === "/") {
      issue(`${at}.resolve[${i}]`, notAGroupedPointer("resolve"));
      return;
    }
    const verdict = context.referrerDeclares?.(referrer, pointer);
    if (verdict === "repeats-over-reference") {
      issue(`${at}.resolve[${i}]`, groupOverReferenceMessage("resolve", pointer));
    } else if (verdict === "absent") {
      issue(
        `${at}.resolve[${i}]`,
        `'resolve' names '${pointer}', which '${referrer}' does not declare. It must name a ` +
          "reference slot of the referrer kind, or a collection of them.",
      );
    }
  });
}

/**
 * Run a kind's referrer rules against every resource that references one of its
 * resources.
 *
 * `self` binds the referenced resource, `referrer` the one that reached it. A
 * referrer reaching the same resource through several slots is judged ONCE — by
 * manifest identity, since a name alone is module-scoped — because the condition
 * reads the two manifests and nothing about the site, so a second site could only
 * produce the identical verdict at a different path.
 *
 * **A rule declaring `peers:` is the exception, and evaluates once per ENTRY.**
 * That is a deliberate departure from judge-once rather than an inconsistency: a
 * rule that binds `entry` is about the entry, so a resource listed twice has two
 * entries to answer for, and the two sites can genuinely disagree.
 */
export function evaluateReferrerRules(
  manifest: ResourceManifest,
  /** The kind's author schema, or the rules one declarer of its chain declares
   *  (`declaredReferrerRules`). */
  definitionSchema: unknown,
  referrers: readonly Referrer[],
  /** Whether a referrer of `kind` satisfies a rule's `referrer:` filter —
   *  Liskov-substitutable, so a child of the named kind matches. Supplied by the
   *  caller, which holds the definition registry. */
  kindMatches: (filter: string, kind: string) => boolean,
  context: ReferrerRuleContext = {},
): ReferrerRuleFinding[] {
  const rules = Array.isArray(definitionSchema)
    ? (definitionSchema as readonly ReferrerRule[])
    : readReferrerRules(definitionSchema);
  if (rules.length === 0) return [];

  const findings: ReferrerRuleFinding[] = [];
  for (const rule of rules) {
    const compiled = compileRuleCondition(rule.condition, context.moduleNames);
    if ("reason" in compiled) {
      findings.push({ kind: "failed", rule, reason: compiled.reason });
      continue;
    }
    const coSlot = rule.coReferrers === undefined ? undefined : pointerToPath(rule.coReferrers);
    const throughSlot = coSlot === undefined ? [] : referrersThrough(rule, coSlot, referrers, kindMatches);
    // Identity is the MANIFEST, never `(kind, name)`: resource names are
    // module-scoped, so two libraries each declaring a `server` of the same kind
    // would share one bucket and the second violation would be dropped in
    // silence — the trap the migration provenance index names.
    const seen = new Set<ResourceManifest>();
    // One meter for the whole referrer loop: spending it stops the loop.
    const costBudget = ruleCostBudget();
    for (const referrer of referrers) {
      if (rule.referrer !== undefined && !kindMatches(rule.referrer, referrer.kind)) continue;
      if (coSlot !== undefined && referrer.path !== coSlot) continue;
      if (rule.peers === undefined && rule.resolveInputs === undefined) {
        if (seen.has(referrer.manifest)) continue;
        seen.add(referrer.manifest);
      }
      const found = evaluateReferrerRuleAt(manifest, rule, referrer, throughSlot, kindMatches, context, costBudget);
      findings.push(...found);
      if (found.some((each) => each.kind === "failed" || each.kind === "over-budget")) break;
    }
  }
  return findings;
}

/**
 * One rule's verdicts on ONE referrer, at the slot it reaches `manifest`
 * through — none when the rule holds, or does not apply there (the referrer's
 * kind is not the one it names, a `coReferrers:` rule's slot is not this one,
 * or a `resolveInputs:` rule's slot passes none of its members).
 * `coReferrers` are the referrers reaching `manifest` through that slot, this
 * one among them or not. `costBudget` is the meter of the caller's loop;
 * spending it is `over-budget`, and stops the verdicts. A `peers:` or
 * `resolveInputs:` rule is judged per slot; every other rule is the
 * referrer's whole, so a caller judging one referrer at several slots keeps
 * the first verdicts. A `resolveInputs:` rule is judged once per distinct
 * binding the slot passes, and an `in:` rule once per element of its
 * collection. A condition that does not compile is `failed` here, and
 * reported once per rule by {@link evaluateReferrerRules}.
 */
export function evaluateReferrerRuleAt(
  manifest: ResourceManifest,
  rule: ReferrerRule,
  referrer: Referrer,
  coReferrers: readonly Referrer[],
  kindMatches: (filter: string, kind: string) => boolean,
  context: ReferrerRuleContext,
  costBudget: CelCostBudget,
): ReferrerRuleFinding[] {
  if (rule.referrer !== undefined && !kindMatches(rule.referrer, referrer.kind)) return [];
  // A `coReferrers:` rule judges only the referrers reaching `self` through
  // its slot, and binds each one's fellows there.
  const coSlot = rule.coReferrers === undefined ? undefined : pointerToPath(rule.coReferrers);
  if (coSlot !== undefined && referrer.path !== coSlot) return [];
  // What the slot passes: nothing named is a slot outside the rule.
  let bindings: readonly (InputsBinding | undefined)[] = [undefined];
  if (rule.resolveInputs !== undefined) {
    const found = context.inputs?.(rule);
    if (found === undefined || found === "outside") return [];
    if ("failure" in found) return [{ kind: "unbound", rule, referrer, failure: found.failure }];
    bindings = found;
  }
  const typed = rule.resolveInputs !== undefined && context.inputType ? { inputs: context.inputType } : undefined;
  // A condition the kind's own check refuses is reported there, once — and, in
  // a judgement of either declaration, is a rule nothing checked.
  const { moduleNames } = context;
  const names = referrerRuleBindings(rule);
  const failsClosed = isJudgedDeclaration(manifest) || isJudgedDeclaration(referrer.manifest);
  if (conditionRefused(rule.condition, moduleNames, names, typed)) {
    return failsClosed
      ? [{ kind: "failed", rule, referrer, reason: conditionRefusals(rule.condition, moduleNames, names, typed)[0]!.message }]
      : [];
  }
  if (rule.groupBy !== undefined && groupByRefused(rule.groupBy, moduleNames, groupByBindings(names), typed)) {
    if (!failsClosed) return [];
    const reason = groupByRefusals(rule.groupBy, moduleNames, groupByBindings(names), typed)[0]!.message;
    return [{ kind: "failed", rule, referrer, reason, in: "groupBy" }];
  }
  const compiled = compileRuleCondition(rule.condition, moduleNames);
  if ("reason" in compiled) return [{ kind: "failed", rule, referrer, reason: compiled.reason }];
  const grouping = rule.groupBy === undefined ? undefined : compileRuleCondition(rule.groupBy, moduleNames);
  if (grouping && "reason" in grouping) return [{ kind: "failed", rule, referrer, reason: grouping.reason, in: "groupBy" }];
  const { parsed, reads: chains } = compiled;
  const view = <T extends ResourceManifest>(declaration: T): T =>
    context.peerBinder?.view(declaration) ?? declaration;
  const shapes = context.typing && new RuleShapeViews(context.typing);
  // `self` with the declarations its own `resolveSelf:` slots name.
  const selfView = rule.resolveSelf
    ? resolvedRuleView(manifest, rule.resolveSelf, context.peerBinder, manifest.kind, rule.kinds !== undefined, shapes)
    : ({ ok: true, self: view(manifest) as unknown as Record<string, unknown> } as const);
  // The declarations the referrer's `resolve:` slots name, in place of the
  // references — through the binder every rule family shares.
  const referrerView = rule.resolve
    ? resolvedRuleView(referrer.manifest, rule.resolve, context.peerBinder, referrer.kind, rule.kinds !== undefined, shapes)
    : { ok: true as const, self: view(referrer.manifest) as unknown as Record<string, unknown> };
  if (!referrerView.ok) return [{ kind: "unbound", rule, referrer, failure: referrerView.failure }];
  if (!selfView.ok) return [{ kind: "unbound", rule, referrer, failure: selfView.failure }];
  const always = {
    // Each is the declaration it binds: equal only to itself.
    self: markDeclarationIdentity(selfView.self, manifestDeclarationKey(manifest)),
    referrer: markDeclarationIdentity(referrerView.self, manifestDeclarationKey(referrer.manifest)),
  } satisfies Record<(typeof REFERRER_RULE_BINDINGS)[number], unknown>;
  const scope: Record<string, unknown> = {
    ...always,
    ...(context.functions ? { [MODULE_CALL_DISPATCH_KEY]: context.functions } : {}),
    ...(rule.kinds ? { kinds: rule.kinds } : {}),
  };
  if (rule.peers !== undefined) {
    const bound = context.peerBinder
      ? context.peerBinder.bind(referrer.manifest, referrer.kind, rule.peers, referrer.path)
      : ({ ok: false, failure: { reason: "unknown-shape", at: pointerToPath(rule.peers) } } as const);
    if (!bound.ok) return [{ kind: "unbound", rule, referrer, failure: bound.failure }];
    scope.peers = bound.binding.peers;
    scope.entry = bound.binding.entry;
  }
  if (coSlot !== undefined) {
    const bound = bindCoReferrers(referrer, coReferrers, context.peerBinder, coSlot);
    if (!bound.ok) return [{ kind: "unbound", rule, referrer, failure: bound.failure }];
    scope.coReferrers = bound.values;
  }
  // The elements an `in:` rule runs over, each with its path in `self`.
  const subjects = rule.in === undefined ? [undefined] : (resolveRuleSubjects(always.self, rule.in, readsAncestors(rule, context.moduleNames)) ?? []);
  const out: ReferrerRuleFinding[] = [];
  const findDynamic = dynamicReadFinder(chains, compiled.identityReads, compiled.typeReads);
  let refusedData: RefusedDataReader | undefined;
  let refusedKeys: RefusedDataReader | undefined;
  let element: ReturnType<typeof typedElementAt>;
  const { typing } = context;
  const typedElements = new WeakMap<readonly unknown[], RuleRoot["elements"]>();
  /** What each root an expression reads holds, typed. */
  const rootsOf = (at: Record<string, unknown>, group?: { elements: readonly unknown[]; indexes: readonly number[] }): Record<string, RuleRoot> => {
    element ??= rule.peers === undefined ? undefined : typedElementAt(always.referrer, rule.peers, typing!);
    const roots: Record<string, RuleRoot> = Object.fromEntries(Object.entries(at).map(([name, value]) => [name, { value }]));
    if (roots.peers) roots.peers = { value: at.peers, element };
    if (roots.entry) roots.entry = { value: at.entry, typed: element };
    if (group) {
      let elements = typedElements.get(group.elements);
      if (!elements) {
        elements = group.indexes.map((index) => typedWithin(always.self, subjects[index]!.path, subjects[index]!.value, typing!));
        typedElements.set(group.elements, elements);
      }
      roots.group = { value: group.elements, elements };
    }
    return roots;
  };
  for (const binding of bindings) {
    const scopeAt = (subject: (typeof subjects)[number]): Record<string, unknown> => ({
      ...scope,
      ...(binding ? { inputs: binding.inputs } : {}),
      ...(subject
        ? { this: subject.value, key: subject.key ?? null, ...(subject.ancestors ? { ancestors: subject.ancestors.values } : {}) }
        : {}),
    });
    let groups: RuleGroups | undefined;
    if (grouping) {
      const elements = subjects as readonly RuleSubject[];
      try {
        groups = new RuleGroups(
          elements,
          grouping,
          (index) => scopeAt(elements[index]),
          (error, index) =>
            typing !== undefined &&
            (refusedKeys ??= new RefusedDataReader(grouping.root, typing)).failedOnRefusedData(error, rootsOf(scopeAt(elements[index]))),
          costBudget,
        );
      } catch (err) {
        if (err instanceof RuleGroupExhausted) out.push({ kind: "over-budget", rule, referrer });
        else if (err instanceof RuleGroupFailure) {
          out.push({ kind: "failed", rule, referrer, reason: err.message, in: "groupBy", element: elements[err.index]!.path });
        } else throw err;
        return out;
      }
    }
    for (const [index, subject] of subjects.entries()) {
      if (subject?.dynamic) {
        const unknown = writtenPlace({ declaration: manifest, view: always.self, path: subject.dynamic.path });
        out.push({ kind: "skipped", rule, referrer, dynamic: subject.dynamic, ...(unknown ? { unknown } : {}) });
        continue;
      }
      const at = scopeAt(subject);
      let group: { elements: readonly unknown[]; indexes: readonly number[] } | undefined;
      let dynamic: DynamicLeaf | undefined;
      let held: unknown;
      try {
        const grouped = groups?.of(index);
        // Its keys failed on data its schema refuses, which that finding reports.
        if (grouped && "refused" in grouped) continue;
        // An element whose keys are not known is in no group, its own included.
        if (grouped && "dynamic" in grouped) dynamic = grouped.dynamic;
        else if (grouped) {
          group = grouped;
          at.group = grouped.elements;
        }
        // Only the nodes this condition READS decide whether it can run — the
        // resource-rule reasoning, and it bites harder here: the referrer is a
        // whole manifest, so scanning all of it would disable the rule for any
        // server carrying one unrelated expression.
        dynamic ??= findDynamic(at);
        if (dynamic === undefined) held = parsed(at, costBudget);
      } catch (err) {
        if (isUnanswered(err)) throw err;
        if (exhaustedRuleBudget(err)) {
          out.push({ kind: "over-budget", rule, referrer });
          return out;
        }
        if (typing && (refusedData ??= new RefusedDataReader(compiled.root, typing)).failedOnRefusedData(err, rootsOf(at, group))) continue;
        out.push({
          kind: "failed",
          rule,
          referrer,
          reason: err instanceof Error ? err.message : String(err),
          ...(subject ? { element: subject.path } : {}),
        });
        return out;
      }
      if (dynamic !== undefined) {
        const unknown = unknownValuePlace(dynamic.path, (binding, at) => {
          if (binding === "referrer") return { declaration: referrer.manifest, view: always.referrer, path: "" };
          const path = elementPlace(binding, at, subject ?? { path: "" }, (each) => subjects[group!.indexes[each]!]!.path);
          return path === undefined ? undefined : { declaration: manifest, view: always.self, path };
        });
        out.push(
          dynamic.failure
            ? { kind: "unbound", rule, referrer, failure: dynamic.failure }
            : { kind: "skipped", rule, referrer, dynamic, ...(unknown ? { unknown } : {}) },
        );
        continue;
      }
      if (held !== true) {
        const message = renderRuleMessage(rule.message, moduleNames, names, at, costBudget, typed);
        out.push({
          kind: "violation",
          rule,
          referrer,
          message: message.text,
          ...(message.failure ? { messageFailure: message.failure } : {}),
          ...(subject ? { element: subject.path } : {}),
          ...(binding && binding.through.length > 0 ? { through: binding.through } : {}),
        });
      }
    }
  }
  return out;
}

/** The referrers the filter matches that reach `self` through `slot`, one per
 *  manifest — identity, never `(kind, name)`, since names are module-scoped. */
function referrersThrough(
  rule: ReferrerRule,
  slot: string,
  referrers: readonly Referrer[],
  kindMatches: (filter: string, kind: string) => boolean,
): Referrer[] {
  const seen = new Set<ResourceManifest>();
  const out: Referrer[] = [];
  for (const referrer of referrers) {
    if (referrer.path !== slot || seen.has(referrer.manifest)) continue;
    if (rule.referrer !== undefined && !kindMatches(rule.referrer, referrer.kind)) continue;
    seen.add(referrer.manifest);
    out.push(referrer);
  }
  return out;
}

/** `coReferrers` for one referrer: every OTHER declaration reaching `self`
 *  through the slot, each resolved by the shared binder. One that cannot be
 *  resolved fails the whole binding — the `peers:` rule, since a duplicate check
 *  over a set missing a member answers wrongly and silently. */
function bindCoReferrers(
  referrer: Referrer,
  throughSlot: readonly Referrer[],
  binder: PeerBinder | undefined,
  slot: string,
): { ok: true; values: unknown[] } | { ok: false; failure: PeerBindingFailure } {
  if (!binder) return { ok: false, failure: { reason: "unknown-shape", at: slot } };
  const values: unknown[] = [];
  for (const other of throughSlot) {
    if (other.manifest === referrer.manifest) continue;
    const bound = binder.coReferrer(other.manifest, other.kind);
    if (!bound.ok) return bound;
    values.push(bound.value);
  }
  return { ok: true, values };
}

/** Whether a rule found any referrer to judge — the input to the never-exercised
 *  report, which is how a mistyped `referrer:` filter would otherwise disable a
 *  check in silence. */
export function referrerRuleExercised(
  rule: ReferrerRule,
  referrers: readonly Referrer[],
  kindMatches: (filter: string, kind: string) => boolean,
  context: ReferrerRuleContext = {},
): boolean {
  const matching =
    rule.referrer === undefined
      ? referrers
      : referrers.filter((referrer) => kindMatches(rule.referrer!, referrer.kind));
  if (matching.length === 0) return false;
  // A `coReferrers:` rule judges only the referrers reaching `self` through its
  // slot; one through any other slot proved nothing about it.
  if (rule.coReferrers !== undefined) {
    const slot = pointerToPath(rule.coReferrers);
    return matching.some((referrer) => referrer.path === slot);
  }
  if (rule.peers === undefined) return true;
  // A peer rule that ran against an EMPTY peer set proved nothing — and an empty
  // set everywhere is exactly what a typo in `peers:` looks like from outside,
  // which is silence that reads as passing. Asked through the binder, so it
  // shares the resolution the evaluation already paid for.
  const binder = context.peerBinder;
  if (!binder) return false;
  return matching.some((referrer) =>
    binder.hasPeers(referrer.manifest, referrer.kind, rule.peers!, referrer.path),
  );
}

/** Where a referrer-rule finding is reported, and how loudly. Plain data, so the
 *  caller pushes it exactly as it does for the resource-rule reports. */
export interface ReferrerRuleDiagnostic {
  code:
    | "REFERRER_RULE_VIOLATED"
    | "REFERRER_RULE_SKIPPED"
    | "REFERRER_RULE_INVALID"
    | "REFERRER_RULE_UNEXERCISED"
    | typeof PREPARED_LIMIT_EXCEEDED;
  severity: "error" | "warning" | "information";
  message: string;
  /** The resource the finding is reported ON — the REFERRER for a violation,
   *  the declaring definition for a defect in the rule itself; a declaration
   *  written inline is reported at its top-level holder. */
  manifest: ResourceManifest;
  path?: string;
  /** The places of `manifest` the message quotes, in order — `path` alone
   *  where absent. */
  quotes?: readonly (string | WrittenPlace)[];
  rule: string;
  /** Under `PREPARED_LIMIT_EXCEEDED`, the budget a judged document's rule ran out of. */
  limit?: PreparedLimit;
  /** An evaluation-time failure of the rule itself — see the resource-rule twin
   *  (`ResourceRuleDiagnostic.evaluationFailure`): one per `(declaring kind,
   *  rule code)` per analysis, anchored by the caller. */
  evaluationFailure?: true;
  /** A hole of a violated rule's message that failed: a defect beside the violation, which stands. */
  messageDefect?: true;
}

const nameOf =(manifest: ResourceManifest): string =>
  (manifest.metadata?.name as string | undefined) ?? "<unnamed>";

/**
 * Map one resource's findings to what should be reported.
 *
 * A violation names the declaring kind in the message. For a resource rule the
 * reported resource IS of the kind that declared it, so the origin is implicit;
 * here it is not — the diagnostic lands on an `Acme.Server` for a rule
 * `Acme.Reference` wrote — and leaving that to the author's prose would
 * make the trail depend on remembering to write it.
 */
export function reportReferrerRules(
  manifest: ResourceManifest,
  definition: ResourceManifest | undefined,
  findings: readonly ReferrerRuleFinding[],
  /** Whether the DECLARING definition is one of the entry's own modules. */
  declarationIsOurs: boolean,
  /** How a message names a referrer, where not as `<kind>/<name>`. */
  named?: (manifest: ResourceManifest) => string | undefined,
  /** Whether a verdict on an element (`in:`) is reported at the element in the
   *  judged resource — one the analysed modules wrote — rather than at the
   *  referrer's slot. */
  atElement = false,
  /** How a message names each declaration it mentions; absent, by its kind
   *  and name. */
  labels?: DeclarationLabels,
): ReferrerRuleDiagnostic[] {
  const declaringKind = printedKindOf(manifest);
  /** Where a finding about the place `path` of `m` is reported — a
   *  declaration written inline at its holder, the place in full — and how
   *  it names `m` there. */
  const placed = (m: ResourceManifest, path: string): { manifest: ResourceManifest; path: string; label: string; inline: boolean; judged: boolean } => {
    const judged = isJudgedDeclaration(m);
    const own = named?.(m);
    if (own !== undefined || !labels) {
      return {
        manifest: m,
        path,
        label: own ?? (isGeneratedDeclaration(m) ? `the inline ${printedKindOf(m)}` : `${printedKindOf(m)}/${nameOf(m)}`),
        inline: isGeneratedDeclaration(m),
        judged,
      };
    }
    const { holder, keys } = labels.writtenAt(m);
    return { manifest: holder, path: pathText([...keys, ...parseKeys(path)]), label: labels.holderLabel(holder), inline: keys.length > 0, judged };
  };
  /** What a violation says at the judged declaration, whose host reads it at
   *  its place: the rule's sentence, after `relation` — which kind required it —
   *  only where that names another declaration too. */
  const atJudged = (relation: string, message: string, namesAnother: boolean): string =>
    namesAnother ? `${relation} — ${message}` : message;
  /** The callers a binding was read through, named where `at` reports it,
   *  and the places of `at` they quote. */
  const callers = (through: readonly ResourceManifest[] | undefined, at: ResourceManifest): { text: string; quotes: string[] } => {
    if (!through || through.length === 0) return { text: "", quotes: [] };
    const named_ = through.map((m): Label => {
      const own = named?.(m);
      if (own !== undefined || !labels) return { text: own ?? `${printedKindOf(m)}/${nameOf(m)}` };
      return labels.label(m, at);
    });
    return {
      text: ` (called through ${named_.map((each) => each.text).join(", then ")})`,
      quotes: named_.flatMap((each) => (each.quoted === undefined ? [] : [each.quoted])),
    };
  };
  const out: ReferrerRuleDiagnostic[] = [];

  for (const finding of findings) {
    if (finding.kind === "violation") {
      if (finding.messageFailure) out.push(defect(finding.rule, messageFailureText(finding.messageFailure), finding.referrer, ".message"));
      const referrer = placed(finding.referrer.manifest, finding.referrer.path);
      if (finding.element !== undefined && atElement) {
        // The judged resource of an `in:` verdict: one written inline is "the inline <Kind>".
        const subject = placed(manifest, finding.element);
        const through = callers(finding.through, subject.manifest);
        out.push({
          code: "REFERRER_RULE_VIOLATED",
          severity: finding.rule.severity,
          message: subject.judged
            ? atJudged(
                `required by ${declaringKind} where ${referrer.judged ? "the declaration" : referrer.label} references it at '${referrer.path}'${through.text}`,
                finding.message,
                !referrer.judged || through.text !== "",
              )
            : `${subject.inline ? `the inline ${printedKindOf(manifest)}` : subject.label} at '${subject.path}': required by ${declaringKind} where ` +
              `${referrer.label} references it at '${referrer.path}'${through.text} — ${finding.message}`,
          manifest: subject.manifest,
          path: subject.path,
          quotes: [subject.path, ...through.quotes],
          rule: finding.rule.code,
        });
        continue;
      }
      const through = callers(finding.through, referrer.manifest);
      const relation = `required by ${declaringKind}${finding.element === undefined ? "" : ` of its '${finding.element}'`}${through.text}`;
      out.push({
        code: "REFERRER_RULE_VIOLATED",
        severity: finding.rule.severity,
        message: referrer.judged
          ? atJudged(relation, finding.message, finding.element !== undefined || through.text !== "")
          : `${referrer.label} at '${referrer.path}': ${relation} — ${finding.message}`,
        manifest: referrer.manifest,
        path: referrer.path,
        quotes: [referrer.path, ...through.quotes],
        rule: finding.rule.code,
      });
      continue;
    }
    if (finding.kind === "skipped") {
      const referrer = placed(finding.referrer.manifest, finding.referrer.path);
      const held = finding.unknown && placed(finding.unknown.declaration, finding.unknown.at);
      const ofReported = held !== undefined && held.manifest === referrer.manifest;
      out.push({
        code: "REFERRER_RULE_SKIPPED",
        severity: "information",
        message:
          `${referrer.judged ? "" : `${referrer.label}: `}rule ` +
          `'${finding.rule.code}' from ${declaringKind} did not run at ` +
          `'${referrer.path}' — ` +
          unknownValueText(
            finding.dynamic,
            held && { at: held.path, ...(finding.unknown!.beyond === undefined ? {} : { beyond: finding.unknown!.beyond }) },
            !held || ofReported ? undefined : held.judged ? "the declaration" : held.label,
          ),
        manifest: referrer.manifest,
        path: referrer.path,
        quotes: [referrer.path, ...(ofReported ? [{ text: held.path, anywhere: true }] : [])],
        rule: finding.rule.code,
      });
      continue;
    }
    if (finding.kind === "unbound") {
      // See `reportResourceRules`: a reference the slot refuses is already
      // reported at that slot, and the rule never saw its subject.
      if (isSilentBindingFailure(finding.failure)) continue;
      const referrer = placed(finding.referrer.manifest, finding.referrer.path);
      out.push({
        code: "REFERRER_RULE_SKIPPED",
        severity: "information",
        message:
          `${referrer.judged ? "" : `${referrer.label}: `}rule ` +
          `'${finding.rule.code}' from ${declaringKind} did not run at ` +
          `'${referrer.path}' — ${bindingFailureReason(finding.failure)}` +
          " Reported rather than dropped: a check whose coverage varies invisibly reads as passing.",
        manifest: referrer.manifest,
        path: referrer.path,
        rule: finding.rule.code,
      });
      continue;
    }

    // A judged document meets no controller of its own: a rule not checked to
    // its end is an error at it — at the list or element of the resource the
    // rule belongs to where the document wrote that inline, else at the slot
    // referencing it.
    const subjectJudged = atElement && isJudgedDeclaration(manifest);
    if (finding.referrer && (subjectJudged || isJudgedDeclaration(finding.referrer.manifest))) {
      const within = !subjectJudged
        ? undefined
        : finding.kind === "over-budget"
          ? finding.rule.in === undefined
            ? undefined
            : ruleListPath(finding.rule)
          : finding.element;
      const place = within === undefined ? placed(finding.referrer.manifest, finding.referrer.path) : placed(manifest, within);
      const base = { severity: "error" as const, manifest: place.manifest, path: place.path, rule: finding.rule.code };
      out.push(
        finding.kind === "over-budget"
          ? {
              ...base,
              code: PREPARED_LIMIT_EXCEEDED,
              message: unfinishedRuleText(finding.rule.code),
              limit: { limit: "rules", maximum: finding.maximum ?? RULE_COST_BUDGET },
            }
          : {
              ...base,
              code: "REFERRER_RULE_INVALID",
              message: uncheckedRuleText(finding.rule.code, finding.in ? `its 'groupBy' failed: ${finding.reason}` : finding.reason),
            },
      );
      continue;
    }

    const failedIn = finding.kind === "failed" ? finding.in : undefined;
    const because =
      finding.kind === "failed"
        ? `failed to evaluate${failedIn ? " its 'groupBy'" : ""}: ${finding.reason}. Guard an optional field with 'in' or '.?'.`
        : RULE_BUDGET_EXHAUSTED;
    // Once for the whole analysis, not per referrer.
    out.push(defect(finding.rule, because, finding.referrer, failedIn ? `.${failedIn}` : ""));
  }

  return out;

  function defect(rule: ReferrerRule, because: string, referrer: Referrer | undefined, part = ""): ReferrerRuleDiagnostic {
    return {
      code: "REFERRER_RULE_INVALID",
      // An ERROR when this workspace declares the rule — the author can fix it —
      // and a warning for a dependency's, where an error would block
      // `telo check` on a line the consumer cannot change.
      severity: declarationIsOurs ? "error" : "warning",
      message:
        `Referrer rule '${rule.code}' on kind ${quotedKindOf(manifest)} ${because} ` +
        "This is a defect in the rule, not in the manifest it ran against" +
        (referrer
          ? (() => {
              const first = placed(referrer.manifest, referrer.path);
              return ` (first seen at ${first.judged ? "the judged declaration" : first.label} at '${first.path}')`;
            })()
          : "") +
        (declarationIsOurs ? "." : " — it is declared by a module this workspace does not own.") +
        " Reported once for this rule, however many referrers it fails on.",
      // The rule's own declaration site is a path in the DEFINITION; with no
      // definition in hand the referenced resource is the only node to name.
      // Where the declaring kind is a dependency's the caller re-anchors this at
      // the `imports:` entry that brought it in.
      ...(definition ? { manifest: definition, path: `schema.${REFERRER_RULES_ANNOTATION}[${rule.index}]${part}` } : { manifest }),
      rule: rule.code,
      evaluationFailure: true,
      ...(part === ".message" ? { messageDefect: true as const } : {}),
    };
  }
}

/** The report for a rule nothing ever exercised — here that means no resource of
 *  the kind was referenced by anything the filter matches, which is what a typo
 *  in `referrer:` looks like from the outside. */
export function reportUnexercisedReferrerRule(
  definition: ResourceManifest,
  rule: ReferrerRule,
): ReferrerRuleDiagnostic {
  return {
    code: "REFERRER_RULE_UNEXERCISED",
    severity: "information",
    message:
      rule.coReferrers !== undefined
        ? `Referrer rule '${rule.code}' never ran: nothing` +
          (rule.referrer === undefined ? "" : ` of kind '${rule.referrer}'`) +
          ` references a resource of this kind through '${rule.coReferrers}', so nothing has ` +
          "proven the condition."
        : rule.peers !== undefined
        ? `Referrer rule '${rule.code}' never ran with peers to compare: nothing` +
          (rule.referrer === undefined ? "" : ` of kind '${rule.referrer}'`) +
          ` references a resource of this kind while '${rule.peers}' held another ` +
          "declaration, so nothing has proven the condition. An empty peer set " +
          "everywhere is what a typo in 'peers:' looks like from outside."
        : `Referrer rule '${rule.code}' never ran: nothing` +
          (rule.referrer === undefined ? "" : ` of kind '${rule.referrer}'`) +
          " references a resource of this kind, so nothing has proven the condition." +
          (rule.referrer === undefined
            ? ""
            : " A 'referrer' naming a kind no manifest uses disables the rule in silence."),
    manifest: definition,
    path: `schema.${REFERRER_RULES_ANNOTATION}[${rule.index}]`,
    rule: rule.code,
  };
}
