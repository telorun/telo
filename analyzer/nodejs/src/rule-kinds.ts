/**
 * A rule's `kinds:` — named lists of kinds a condition asks about with
 * `satisfies(<bound declaration>, kinds.<name>)`, which holds when the
 * declaration's kind is, or extends, one of the listed kinds. One key both rule
 * families share (`x-telo-resource-rules`, `x-telo-referrer-rules`): written
 * alias-qualified (`Self.Histogram`), canonical on the registered copy as a
 * `reachable.kind` is, and a name resolving to nothing is the family's
 * `*_RULE_INVALID` at the kind.
 *
 * Browser-safe: no Node built-ins.
 */

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Each name mapped to the kinds it lists. */
export type RuleKinds = Readonly<Record<string, readonly string[]>>;

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A well-formed `kinds:` value, normalized to lists, or `undefined`. */
export function readRuleKinds(value: unknown): RuleKinds | undefined {
  if (!isObject(value)) return undefined;
  const out: Record<string, readonly string[]> = {};
  for (const [name, entry] of Object.entries(value)) {
    if (!NAME.test(name)) return undefined;
    const list = typeof entry === "string" ? [entry] : entry;
    if (!Array.isArray(list) || list.length === 0 || !list.every((kind) => typeof kind === "string" && kind.length > 0)) return undefined;
    out[name] = list as string[];
  }
  return out;
}

/** Why a written `kinds:` is malformed, each at its place relative to the
 *  rule; an unresolved kind is reported by canonicalization. */
export function ruleKindsProblems(value: unknown, rule: string): { at: string; message: string }[] {
  if (!isObject(value)) {
    return [{ at: ".kinds", message: `rule ${rule}: 'kinds' must map names to a kind or a list of kinds, alias-qualified.` }];
  }
  const out: { at: string; message: string }[] = [];
  for (const [name, entry] of Object.entries(value)) {
    if (!NAME.test(name)) {
      out.push({ at: `.kinds.${name}`, message: `rule ${rule}: '${name}' is no name a condition can read as 'kinds.<name>'.` });
      continue;
    }
    const list = typeof entry === "string" ? [entry] : entry;
    if (!Array.isArray(list) || list.length === 0 || !list.every((kind) => typeof kind === "string" && kind.length > 0)) {
      out.push({ at: `.kinds.${name}`, message: `rule ${rule}: 'kinds.${name}' must be a kind or a non-empty list of kinds, alias-qualified.` });
    }
  }
  return out;
}

/** `node` with every kind each rule's `kinds:` lists mapped through `map` — a
 *  copy, or the node itself when nothing maps; a kind resolving to nothing is
 *  kept as written for the caller to report. */
export function withRuleKinds<T extends Record<string, unknown>>(
  node: T,
  annotation: string,
  map: (kind: string, at: string) => string | undefined,
): T {
  const raw = node[annotation];
  if (!Array.isArray(raw)) return node;
  let rules: unknown[] | undefined;
  raw.forEach((entry, index) => {
    if (!isObject(entry) || !isObject(entry.kinds)) return;
    let kinds: Record<string, unknown> | undefined;
    for (const [name, value] of Object.entries(entry.kinds)) {
      const list = typeof value === "string" ? [value] : value;
      if (!Array.isArray(list)) continue;
      let mapped: unknown[] | undefined;
      list.forEach((kind, i) => {
        if (typeof kind !== "string") return;
        const canonical = map(kind, `[${index}].kinds.${name}${typeof value === "string" ? "" : `[${i}]`}`);
        if (canonical !== undefined && canonical !== kind) (mapped ??= [...list])[i] = canonical;
      });
      if (mapped) (kinds ??= { ...entry.kinds })[name] = typeof value === "string" ? mapped[0] : mapped;
    }
    if (kinds) (rules ??= [...raw])[index] = { ...entry, kinds };
  });
  return rules ? { ...node, [annotation]: rules } : node;
}

const kindTests = new WeakMap<object, (kinds: readonly string[]) => boolean | undefined>();

/** Records how to ask whether the bound declaration `value`'s kind is, or
 *  extends, one of a list of canonical kinds — `undefined` where the host
 *  cannot decide. */
export function markKindTest<T extends object>(value: T, test: (kinds: readonly string[]) => boolean | undefined): T {
  kindTests.set(value, test);
  return value;
}

/** Gives `copy` the kind test of the declaration it was copied from, if any. */
export function carryKindTest(from: object, copy: object): void {
  const test = kindTests.get(from);
  if (test) kindTests.set(copy, test);
}

/** The kind test of a bound declaration, or `undefined` for any other value. */
export function kindTestOf(value: unknown): ((kinds: readonly string[]) => boolean | undefined) | undefined {
  return value && typeof value === "object" ? kindTests.get(value as object) : undefined;
}
