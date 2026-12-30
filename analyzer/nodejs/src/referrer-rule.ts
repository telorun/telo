/**
 * The single reader for `x-telo-referrer-rules` — a kind declaring, as data,
 * what must be true of whoever REFERENCES one of its resources.
 *
 * `x-telo-resource-rules` relates the fields of one resource; this relates a
 * resource to the one that reached it. a reference kind renders the OpenAPI
 * document its server collects, so a server mounting it without an `openapi:`
 * block has nothing to render — a disagreement neither kind can state alone,
 * and one that otherwise surfaces only at boot, after the port is bound.
 *
 * Declared by the kind that HAS the requirement, never by the kind that must
 * satisfy it. That is what lets a third-party mount carry its own requirement
 * without the referenced kind knowing the kind exists — and it is what keeps the rule
 * free of a kind literal on the subject side, where the spelling would be the
 * consumer's import alias rather than anything the rule author controls.
 *
 * The CEL scope is `self` (the declaring resource) and `referrer` (the one that
 * references it), plus `peers` / `entry` with `peers:` and `coReferrers` with
 * `coReferrers:` — with `resolve:`, the referrer with the reference slots it
 * names replaced by the declarations they name, one level deep; with
 * `resolveInputs:`, `inputs` — what the slot reaching it passes. `this` (and
 * `key`) exist only under `in:`, as on a resource rule: an ELEMENT of the
 * declaring resource's collection, never a whole foreign manifest.
 *
 * Lenient by design, the `ref-slot.ts` precedent: anything unreadable here reads
 * as absent, and `validate-referrer-rules.ts` is the strict half that reports it.
 *
 * Browser-safe: no Node built-ins.
 */
import { readRuleKinds, type RuleKinds } from "./rule-kinds.js";
import { EACH_SEGMENT, INDEX_SEGMENT, PRESENCE_SEGMENT } from "@telorun/templating";
import {
  celSourceOf,
  chainPlace,
  concretePrefix,
  coReferrerReads,
  GROUP_BINDING,
  parseRulePointer,
  pointerSegments,
  readGroupBy,
  unfoldOnce,
  ancestorPlaces,
  ruleReferentReads,
  type ResourceRuleSeverity,
} from "./resource-rule.js";
import {
  crossingPlace,
  placeAt,
  READS_WHOLE,
  READS_WHOLE_THROUGH_SHAPES,
  type ReadKeys,
  type ReferentPlace,
  type ReferentReads,
} from "./read-place.js";
import { readRuleMessage, ruleReadPrograms, type RuleMessage } from "./rule-condition.js";
import type { ResourceDefinition } from "@telorun/sdk";
import { authorSchemaChain, type DefResolver } from "./extends-resolution.js";
import { REFERRER_RULES_ANNOTATION, ruleIdentity } from "./rule-inheritance.js";

export { REFERRER_RULES_ANNOTATION };

export interface ReferrerRule {
  /**
   * Kind the referring resource must be for this rule to apply, in the
   * alias-qualified grammar `extends:` and `x-telo-ref` use — canonicalized in
   * the declaring module's scope at registration, so evaluation never sees an
   * alias. Absent = any referrer, which conflates "references me" with the
   * relation the rule is about, so a kind should write it.
   */
  readonly referrer?: string;
  /**
   * JSON Pointer to a collection OF THE REFERRER to resolve — the binding that
   * lets a rule state a relation between SIBLING declarations, which neither a
   * resource rule (one resource) nor a plain referrer rule (a pair joined by one
   * reference) can reach.
   *
   * Declaring it binds `peers` (the collection's OTHER entries) and `entry` (my
   * own), and makes the rule evaluate once per entry rather than once per
   * referrer: a rule reading `entry` is about the entry, and a resource listed
   * twice has two entries to answer for.
   *
   * Entries bind AS WRITTEN with the references *inside them* resolved one level
   * — `p` is the declaration where the entry is a bare `!ref`, `p.mount` is the
   * declaration with `p.prefix` beside it where it is not. Nothing is guessed
   * from the item schema and there is no second pointer to write.
   */
  readonly peers?: string;
  /**
   * JSON Pointer to a reference slot OF THE REFERRER kind — the slot through
   * which it reaches `self`. Declaring it binds `coReferrers`: the OTHER
   * declarations reaching this same resolved declaration through that slot,
   * each with the references inside it resolved one level, as `peers` resolves
   * them. The rule then applies only to referrers reaching `self` through that
   * slot, judged once each, the referrer itself excluded — so two stores
   * claiming one name in one table can be told apart from two stores on two
   * tables.
   */
  readonly coReferrers?: string;
  /** JSON Pointers to the REFERRER kind's own reference slots whose
   *  declarations `referrer` reads in place of the references, resolved one
   *  level — the resource-rule `resolve:`, pointed at the referrer. */
  readonly resolve?: readonly string[];
  /** JSON Pointers to THIS kind's own reference slots whose declarations `self`
   *  reads in place of the references — the same view, pointed at `self`. */
  readonly resolveSelf?: readonly string[];
  /** JSON Pointers into what the slot reaching the resource passes it (its
   *  `x-telo-ref` `passes`), bound as `inputs`, typed by the kind's own
   *  `inputType`. Without `referrer:` the rule judges every referrer whose slot
   *  passes a named member, once per distinct binding. */
  readonly resolveInputs?: readonly string[];
  /** A collection of the DECLARING resource, as a resource rule's `in:`: the
   *  rule runs per element, binding `this`, `key` and `ancestors`, each verdict
   *  anchored at its element. Exclusive with `peers`. */
  readonly in?: string;
  /** Binds `kinds`: named lists of canonical kinds `satisfies` asks about. */
  readonly kinds?: RuleKinds;
  /** As a resource rule's `groupBy:`, over the elements `in:` names. */
  readonly groupBy?: string;
  /** CEL source. TRUE when the rule holds. */
  readonly condition: string;
  /** The rule's own name, carried in `data.rule`. Never a diagnostic code —
   *  every violation reports under the analyzer-owned envelope. */
  readonly code: string;
  /** Text, or `!interpolate` text whose holes read the condition's bindings. */
  readonly message: RuleMessage;
  readonly severity: ResourceRuleSeverity;
  /** Position in the annotation array — the anchor for a declaration defect. */
  readonly index: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The annotation exactly as written, for the strict half. `undefined` when the
 *  kind declares none; a non-array is returned as-is so the shape can be
 *  reported rather than silently skipped. */
export function readRawReferrerRules(schema: unknown): unknown {
  if (!isObject(schema)) return undefined;
  return schema[REFERRER_RULES_ANNOTATION];
}

/** Every rule this kind declares that is well-formed enough to run. */
export function readReferrerRules(schema: unknown): ReferrerRule[] {
  const raw = readRawReferrerRules(schema);
  if (!Array.isArray(raw)) return [];
  const rules: ReferrerRule[] = [];
  raw.forEach((entry, index) => {
    if (!isObject(entry)) return;
    const condition = celSourceOf(entry.condition);
    const { code, referrer, peers, coReferrers } = entry;
    const message = readRuleMessage(entry.message);
    if (!condition || typeof code !== "string" || !message) return;
    if (code.length === 0) return;
    if (referrer !== undefined && typeof referrer !== "string") return;
    if (peers !== undefined && typeof peers !== "string") return;
    if (coReferrers !== undefined && (typeof coReferrers !== "string" || !pointerSegments(coReferrers))) {
      return;
    }
    const { resolve, resolveSelf, resolveInputs } = entry;
    const pointers = (value: unknown, read: (pointer: string) => unknown) =>
      value === undefined || (Array.isArray(value) && value.every((p) => typeof p === "string" && read(p)));
    if (!pointers(resolve, unfoldOnce) || !pointers(resolveSelf, unfoldOnce) || !pointers(resolveInputs, pointerSegments)) return;
    const collection = entry.in;
    if (collection !== undefined && (typeof collection !== "string" || !parseRulePointer(collection) || peers !== undefined)) return;
    if (entry.severity !== undefined && entry.severity !== "warning" && entry.severity !== "error") {
      return;
    }
    const kinds = entry.kinds === undefined ? undefined : readRuleKinds(entry.kinds);
    if (entry.kinds !== undefined && !kinds) return;
    const groupBy = readGroupBy(entry);
    if (groupBy === null) return;
    rules.push({
      ...(referrer === undefined ? {} : { referrer }),
      ...(kinds === undefined ? {} : { kinds }),
      ...(peers === undefined ? {} : { peers }),
      ...(coReferrers === undefined ? {} : { coReferrers: coReferrers as string }),
      ...(resolve === undefined ? {} : { resolve: resolve as string[] }),
      ...(resolveSelf === undefined ? {} : { resolveSelf: resolveSelf as string[] }),
      ...(resolveInputs === undefined ? {} : { resolveInputs: resolveInputs as string[] }),
      ...(collection === undefined ? {} : { in: collection as string }),
      ...(groupBy === undefined ? {} : { groupBy }),
      condition,
      code,
      message,
      severity: entry.severity === "warning" ? "warning" : "error",
      index,
    });
  });
  return rules;
}

/** The referrer rules one definition of an `extends` chain declares itself. */
export interface DeclaredReferrerRules {
  readonly declarer: ResourceDefinition;
  readonly rules: readonly ReferrerRule[];
}

/** The referrer rules a kind's resources are judged by, grouped by declaring
 *  definition, ancestors first — the resource-rule twin
 *  (`declaredResourceRules`), a rule's identity its code under its filter. */
export function declaredReferrerRules(
  definition: ResourceDefinition,
  resolve: DefResolver,
): DeclaredReferrerRules[] {
  const seen = new Set<string>();
  const out: DeclaredReferrerRules[] = [];
  for (const declarer of authorSchemaChain(definition, resolve)) {
    const rules = readReferrerRules(declarer.schema).filter((rule) => !seen.has(ruleIdentity(REFERRER_RULES_ANNOTATION, rule)!));
    for (const rule of rules) seen.add(ruleIdentity(REFERRER_RULES_ANNOTATION, rule)!);
    if (rules.length > 0) out.push({ declarer, rules });
  }
  return out;
}

/** True when this node carries the annotation — the recognizer the schema-kind
 *  canonicalization walk tests, so shape knowledge stays in this file. */
export function hasReferrerRules(node: Record<string, unknown>): boolean {
  return Array.isArray(node[REFERRER_RULES_ANNOTATION]);
}

/**
 * `node` with each rule's `referrer:` kind mapped through `map` — a copy, or the
 * node itself when nothing maps.
 *
 * The mirror of `withRequiresZoneKind`: the alias→canonical rule lives in
 * `resolve-schema-ref-kinds.ts` and the shape lives here, so a filter is
 * canonical on every registered copy and a name that resolves to nothing is
 * reported once, at the kind that wrote it. `map` returning `undefined` keeps
 * the value as written — the caller reports it.
 */
export function withReferrerRuleKinds<T extends Record<string, unknown>>(
  node: T,
  map: (kind: string) => string | undefined,
): T {
  const raw = node[REFERRER_RULES_ANNOTATION];
  if (!Array.isArray(raw)) return node;
  let rules: unknown[] | undefined;
  raw.forEach((entry, index) => {
    if (!isObject(entry) || typeof entry.referrer !== "string") return;
    const referrer = map(entry.referrer);
    if (referrer !== undefined && referrer !== entry.referrer) (rules ??= [...raw])[index] = { ...entry, referrer };
  });
  return rules ? { ...node, [REFERRER_RULES_ANNOTATION]: rules } : node;
}

/** A rule as its declaring kind writes it: the call names its condition
 *  resolves in. */
export interface ReferrerRuleReading {
  readonly rule: ReferrerRule;
  readonly moduleNames?: ReadonlySet<string>;
}

/**
 * What referrer rules read in the referrer, at a slot reaching the resource
 * they judge: the place each chain of a condition reaches off `referrer`, each
 * `resolve:` pointer's reference place — with, by name, what the rules read in
 * the declarations it crosses into — and each `peers:` collection, with, by
 * name, what the rules read through `peers` and `entry` in the declarations
 * its entries name; and the module functions the conditions call.
 */
export function referrerSideReads(readings: readonly ReferrerRuleReading[]): {
  places: ReadKeys[];
  calls: string[];
  targets: { at: ReadKeys; reads: ReferentReads; transitive: boolean }[];
} {
  const places = new Map<string, ReadKeys>();
  const read = (keys: ReadKeys) => places.set(JSON.stringify(keys), keys);
  const calls = new Set<string>();
  const targets: { at: ReadKeys; reads: ReferentReads; transitive: boolean }[] = [];
  for (const { rule, moduleNames } of readings) {
    // An unparseable condition is refused at the kind: it reads nothing.
    const programs = ruleReadPrograms(rule, moduleNames);
    if (programs.length === 0) continue;
    const chains = programs.flatMap((compiled) => compiled.chains);
    for (const call of programs.flatMap((compiled) => compiled.calls)) calls.add(call);
    for (const chain of chains) if (chain[0] === "referrer") read(concretePrefix(chainPlace(chain)));
    for (const pointer of rule.resolve ?? []) {
      // A repeated group is recorded taken not at all and once, as a resource rule's is.
      const plain = unfoldOnce(pointer) ?? [pointer];
      const reads = ruleReferentReads([rule], plain, "referrer", moduleNames);
      for (const at of crossings(plain)) {
        read(at);
        targets.push({ at, reads, transitive: true });
      }
    }
    if (rule.peers !== undefined) {
      const at = placeAt([], rule.peers);
      read(at);
      targets.push({ at, reads: peerEntryReads(chains), transitive: false });
    }
    // What a slot passes is read off the referrer, past every reference on
    // the way.
    if (rule.resolveInputs !== undefined) {
      read([]);
      targets.push({ at: [], reads: READS_WHOLE_THROUGH_SHAPES, transitive: true });
    }
  }
  const all = [...places.values()];
  return {
    places: all.filter((keys) => !all.some((other) => other !== keys && other.length < keys.length && other.every((key, i) => String(key) === String(keys[i])))),
    calls: [...calls],
    targets,
  };
}

/**
 * What a condition reads through `peers` and `entry` in each declaration a
 * reference of an entry names. An entry binds as written with every reference
 * in it resolved one level, so a chain may cross into a declaration at any of
 * its members: at each, the member it reaches past there — the declaration
 * whole where it reads the declaration itself, nothing where a presence test
 * asks the keys of what holds it.
 */
function peerEntryReads(chains: readonly (readonly string[])[]): ReferentReads {
  const places = new Map<string, ReadKeys>();
  let whole = false;
  for (const chain of chains) {
    let path: string[];
    if (chain[0] === "entry") path = chain.slice(1);
    else if (chain[0] === "peers") {
      const element = chain[1];
      // A range only iterated reads none of its elements.
      if (element === EACH_SEGMENT && chain.length === 2) continue;
      // `peers` read whole: a bare use, its size.
      if (element !== EACH_SEGMENT && element !== INDEX_SEGMENT && !/^\d+$/.test(element ?? "")) {
        whole = true;
        continue;
      }
      path = chain.slice(2);
    } else continue;
    const presence = path[path.length - 1] === PRESENCE_SEGMENT;
    const member = (presence ? path.slice(0, -1) : path).map((segment) =>
      segment === INDEX_SEGMENT || segment === EACH_SEGMENT ? "*" : segment,
    );
    for (let depth = 0; depth <= member.length; depth++) {
      const rest = member.slice(depth);
      if (rest.length === 0) {
        if (!presence) whole = true;
        continue;
      }
      if (rest[0] === "*") continue;
      const keys = concretePrefix(presence && rest.length > 1 ? rest.slice(0, -1) : rest);
      places.set(JSON.stringify(keys), keys);
    }
  }
  if (whole) return READS_WHOLE;
  const out: ReferentPlace[] = [{ kind: "tagged", keys: [] }];
  for (const keys of places.values()) out.push({ kind: "value", keys });
  return () => out;
}

/** Where each of a rule's plain pointers first crosses, each once. */
function crossings(pointers: readonly string[]) {
  return new Map(pointers.map((pointer) => [JSON.stringify(crossingPlace(pointer)), crossingPlace(pointer)])).values();
}

/**
 * What referrer rules read in the resource they judge, reached through the
 * referrer's slot: the place each chain of a condition reaches off `self`,
 * each `resolveSelf:` pointer's reference place — read on in what it names —
 * and, for a `coReferrers:` rule, every other declaration referencing it.
 */
export function referrerRuleSubjectReads(readings: readonly ReferrerRuleReading[]): ReferentPlace[] {
  const places = new Map<string, ReadKeys>();
  const out: ReferentPlace[] = [];
  for (const { rule, moduleNames } of readings) {
    const programs = ruleReadPrograms(rule, moduleNames);
    if (programs.length === 0) continue;
    // An `in:` rule reads its collection's elements as `this`.
    const collection = rule.in === undefined ? undefined : concretePrefix(pointerSegments(rule.in.split("(")[0]!.replace(/\/\*.*$/, "")) ?? []);
    if (collection) places.set(JSON.stringify(collection), collection);
    for (const chain of programs.flatMap((compiled) => compiled.chains)) {
      for (const keys of ancestorPlaces(chain, (collection ?? []).map(String))) places.set(JSON.stringify(keys), keys);
      if (chain[0] !== "self") continue;
      const keys = concretePrefix(chainPlace(chain));
      places.set(JSON.stringify(keys), keys);
    }
    if (rule.resolveSelf !== undefined) {
      const plain = rule.resolveSelf.flatMap((pointer) => unfoldOnce(pointer) ?? [pointer]);
      const reads = ruleReferentReads([rule], plain, "self", moduleNames);
      for (const keys of crossings(plain)) out.push({ kind: "reference", keys, transitive: true, reads });
    }
    if (rule.coReferrers !== undefined) out.push({ kind: "referrers", reads: coReferrerReads(rule, moduleNames) });
  }
  return [...[...places.values()].map((keys): ReferentPlace => ({ kind: "value", keys })), ...out];
}

/** Every name a referrer rule's condition is always evaluated with — the scope
 *  `evaluateReferrerRule` builds: the referenced resource and its referrer. */
export const REFERRER_RULE_BINDINGS = ["self", "referrer"] as const;

/** The bindings one referrer rule's condition reads from: the peers and their
 *  entry, and the co-referrers, where the rule asks for them. */
export function referrerRuleBindings(rule: {
  readonly peers?: unknown;
  readonly coReferrers?: unknown;
  readonly kinds?: unknown;
  readonly resolveInputs?: unknown;
  readonly in?: unknown;
  readonly groupBy?: unknown;
}): readonly string[] {
  return [
    ...REFERRER_RULE_BINDINGS,
    ...(rule.resolveInputs === undefined ? [] : ["inputs"]),
    ...(rule.in === undefined ? [] : ["this", "key", "ancestors"]),
    ...(rule.groupBy === undefined ? [] : [GROUP_BINDING]),
    ...(rule.peers === undefined ? [] : ["peers", "entry"]),
    ...(rule.coReferrers === undefined ? [] : ["coReferrers"]),
    ...(rule.kinds === undefined ? [] : ["kinds"]),
  ];
}
