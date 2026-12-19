/** The selector half of a migration: what a rule MATCHES, as data.
 *
 *  A patch addresses a known location; a migration has to find *every*
 *  occurrence of a legacy spelling, so selection is the half a plain patch
 *  format has none of. It is declarative for the same reason the operations
 *  are: an entry travels to a Rust and a Go kernel, and a predicate expressed
 *  in one language would mean one artifact is read two ways — invisibly, since
 *  a migration that succeeds is silent.
 *
 *  **Containment is POSITIVE and required.** A rule states which document kinds
 *  it may touch (`inKind`) and which region of those documents it may reach
 *  into (`under`); nothing outside is reachable. The alternative — walk
 *  everything and subtract — cannot be made sound, because the set to subtract
 *  is unbounded: a `Telo.Value` value, an assertion's expected, any kind
 *  whose config carries a user JSON blob can hold something shaped like the
 *  node a rule looks for, and forgetting one corrupts a manifest with no
 *  diagnostic. A denylist also cannot express the guarantee the module surface
 *  is promised to carry — *a dependency can rename its own field and provably
 *  nothing else* — which is a statement about what a rule may reach, so it has
 *  to be said positively. `notUnder` remains for subtracting inside a region a
 *  rule legitimately reaches, which is a narrowing, not the containment itself.
 *
 *  **`under` is ANCHORED at the document root**, not a set of key names to look
 *  for anywhere on the path. Anchoring is what makes the containment claim
 *  true: a `Telo.Definition`'s `resources:` template body carries other kinds'
 *  configuration, and any of it may hold a key spelled `schema` over data that
 *  merely looks like a schema — so "some segment of the path is `schema`" would
 *  reach the very user JSON blob the positive form exists to keep out, and
 *  would delete from it silently. Anchored, `under` names top-level document
 *  keys and a region is a genuine subtree.
 *
 *  **`inSchema` is the one region a kind list cannot name.** An annotation
 *  keyword occurs in author-written JSON Schema, and schema fragments are not
 *  confined to kind documents: an inline `inputType:` / `outputType:` on ANY kind
 *  that declares one, an API route's `request.schema.body`, a `Telo.JsonSchema`'s
 *  `schema`. That set of kinds is open — any kind may declare a schema-valued
 *  field — and enumerating the standard library's would put resource-kind
 *  knowledge into the analyzer, against the topology-driven constraint. So a rule
 *  may instead state that it reaches only inside a SCHEMA REGION, named by the
 *  KERNEL's own schema-valued keys, which no kind owns.
 *
 *  With `inSchema`, and only with it, `inKind` / `under` may be `["*"]` — and
 *  only for a rule keyed on a reserved `x-telo-*` annotation. That pairing IS the
 *  containment: the region gate bounds where the walk may go, and the reserved-key
 *  rule bounds what it may touch, since an `x-telo-*` key is Telo vocabulary
 *  wherever it appears and cannot mean something else in someone's config. Both
 *  halves are refused at entry-read time, so a module-shipped entry can no more
 *  spell `"*"` than it can name another module's kind.
 *
 *  The residue is stated rather than claimed away: a manifest that asserts ABOUT
 *  a schema — a schema literal under a key spelled `schema` inside an assertion's
 *  expected value — is reachable, and would be rewritten into its own synonym.
 *  That cannot be closed in a data-only matcher without naming kinds. It is
 *  accepted because the sites the wildcards reach are exactly the ones no
 *  enumeration covers, and the alternative leaves an author reading a deprecation
 *  `telo migrate` refuses to act on.
 *
 *  The vocabulary is closed, which is what makes it a trust boundary once
 *  module-shipped entries are aggregated beside core ones. An unrecognized key
 *  is refused rather than ignored — a selector that silently matches wider than
 *  it reads is the one failure this cannot tolerate. */

import { re2Pattern, type RE2Compiled } from "@telorun/cel";
import { interpolationShape, isTaggedSentinel } from "@telorun/templating";
import { isInSchemaRegion } from "../schema-region.js";
import { kindNamePositions } from "../kind-name-positions.js";
import type { MigrationPath } from "./types.js";

/** The wildcard `inKind` / `under` value. Legal alongside `inSchema` for a rule
 *  keyed on an `x-telo-*` annotation, and for a core entry's `scalar` rule. */
export const MATCH_ANY = "*";

/** What an untagged string scalar holds, read by the one hole grammar every tag
 *  with holes shares: exactly one `${{ }}` hole with only whitespace around it,
 *  or holes among text. */
export const SCALAR_SHAPES = ["lone-hole", "interpolated"] as const;
export type ScalarShape = (typeof SCALAR_SHAPES)[number];

/** Which entry surface a rule was read from. A module ships entries in its own
 *  artifact, so its rules may reach only its own kinds and never a wildcard. */
export type MigrationSurface = "core" | "module";

export interface MigrationMatch {
  /** The mapping key this rule rewrites. Exactly one of `key` / `scalar` /
   *  `entryOf` / `kindName`. */
  readonly key?: string;
  /** Every place the document names a KIND (`kind-name-positions.ts`, the one
   *  reader of them): a kind document's `extends:`, a library's `resources:` /
   *  `needs:` entries, and every annotation naming one at any depth. It selects
   *  by what a string IS rather than by its key, which is how a rename of a
   *  kind reaches every spelling of it. Takes a value test and nothing else. */
  readonly kindName?: true;
  /** Each ENTRY of the mapping at this top-level key — the value under every key
   *  of that mapping, whatever the key is named (`ports.<name>`). The one selector
   *  for an entry whose name the author chose, which `key` cannot spell. It must
   *  be one of `under`. */
  readonly entryOf?: string;
  /** An UNTAGGED string scalar — a mapping value or a sequence item, never a
   *  key — whose text has this shape. It selects by the value a legacy spelling
   *  IS rather than by where it sits, which is the one case a key cannot name:
   *  an untagged `${{ }}` was a value of every field of every kind. A tagged
   *  scalar (`!literal` included) is never matched. */
  readonly scalar?: ScalarShape;
  /** Document `kind:` values this rule may match in. Required and non-empty:
   *  a rule that does not say which documents it touches cannot be reasoned
   *  about, and is exactly the rule that reaches into a resource's config. */
  readonly inKind: readonly string[];
  /** The region of the document this rule may reach, named by TOP-LEVEL
   *  document keys: the matched node must be AT or BELOW one of them. Required
   *  and non-empty, for the same reason as `inKind`.
   *
   *  Anchored at the root rather than matched anywhere on the path — see the
   *  file header; an unanchored `under` reaches into a nested resource's own
   *  configuration and is not containment at all.
   *
   *  At-or-below rather than strictly-below so the vocabulary is complete — a
   *  rule that rewrites a top-level key names that key, instead of the region
   *  being unreachable and the grammar needing a second spelling for the
   *  document root. */
  readonly under: readonly string[];
  /** The value must deep-equal this. Mutually exclusive with `valueOneOf`. */
  readonly value?: unknown;
  /** The value must be one of these. Matching against the KNOWN legacy values
   *  rather than any value is what leaves an unrecognized one alone for the
   *  ordinary validator to report, instead of silently rewriting it. */
  readonly valueOneOf?: readonly unknown[];
  /** The value must be a string that FULLY matches this pattern — for a legacy
   *  spelling told apart by its shape rather than by a known list. An RE2 pattern,
   *  matched by the engine behind CEL's `matches` in every runtime. */
  readonly valuePattern?: string;
  /** The value must be a string that does NOT fully match this pattern — the
   *  exclusion a pattern without lookaround cannot express on its own. */
  readonly valueNotPattern?: string;
  /** A key that must be present in the same mapping. The matched key is often
   *  stale only *because* of what sits beside it. */
  readonly withSibling?: string;
  /** Ancestor keys that disqualify a match inside the region `under` allows.
   *  The data-bearing JSON Schema keywords (`const`, `default`, `enum`,
   *  `examples`) hold values that may look like schemas. */
  readonly notUnder?: readonly string[];
  /** Narrow to a JSON Schema region: the match must be at or below a node
   *  reached through one of {@link SCHEMA_REGION_KEYS}.
   *
   *  A second bound, never a replacement for `inKind` / `under` — it is what
   *  makes their wildcard forms safe, and it narrows an enumerated region just as
   *  usefully. See the file header for why an annotation rename needs it. */
  readonly inSchema?: boolean;
  /** A fixed suffix of the matched path, ending at the matched key, whose HEAD
   *  (its first segment) sits in a mapping holding `key` with `value` — what
   *  places a member by a structure it is written in when a key name alone would
   *  reach every mapping spelling that key. */
  readonly ancestor?: MatchAncestor;
  /** The matched value must be a mapping that holds none of these keys — the rule
   *  rewrites only a node the current spelling has not already reached. Written as
   *  one key or a list. */
  readonly withoutKey?: readonly string[];
  /** The matched value must be a plain mapping holding `key` with a value deep-equal
   *  to `value` — a legacy spelling told apart by an entry's value, not only its
   *  presence. */
  readonly withEntry?: MatchEntry;
}

export interface MatchEntry {
  readonly key: string;
  readonly value: unknown;
}

export interface MatchAncestor {
  readonly path: readonly string[];
  readonly key: string;
  readonly value: unknown;
}

export const MATCH_KEYS = [
  "key",
  "scalar",
  "entryOf",
  "kindName",
  "inKind",
  "under",
  "value",
  "valueOneOf",
  "valuePattern",
  "valueNotPattern",
  "withSibling",
  "notUnder",
  "inSchema",
  "ancestor",
  "withoutKey",
  "withEntry",
] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Structural equality over JSON values — what `value` / `valueOneOf` compare
 *  with, so a match on `true` never also matches `"true"`.
 *
 *  Exported because the PATCHER asks the same question in the other direction:
 *  "is the value already what this would write". Both answers have to come from
 *  one rule, or a rule could match a spelling the patch then declares current. */
export function deepEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => deepEquals(item, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a);
    if (aKeys.length !== Object.keys(b).length) return false;
    return aKeys.every((k) => Object.hasOwn(b, k) && deepEquals(a[k], b[k]));
  }
  return false;
}

function requireStringList(describe: string, raw: Record<string, unknown>, key: string): string[] {
  const value = raw[key];
  if (!Array.isArray(value) || value.length === 0 || value.some((v) => typeof v !== "string")) {
    throw new Error(`${describe}: 'match.${key}' must be a non-empty sequence of strings`);
  }
  return value as string[];
}

/** Read a rule's `match` block, refusing anything the vocabulary does not
 *  define. `describe` names the entry and rule so a failure says which. */
export function readMigrationMatch(
  describe: string,
  raw: unknown,
  surface: MigrationSurface = "core",
): MigrationMatch {
  if (!isPlainObject(raw)) throw new Error(`${describe}: 'match' must be a mapping`);

  for (const key of Object.keys(raw)) {
    if (!(MATCH_KEYS as readonly string[]).includes(key)) {
      throw new Error(
        `${describe}: 'match' has no key '${key}'. Known keys: ${MATCH_KEYS.join(", ")}.`,
      );
    }
  }
  const selectors = (["key", "scalar", "entryOf", "kindName"] as const).filter((key) => Object.hasOwn(raw, key));
  if (selectors.length !== 1) {
    throw new Error(`${describe}: 'match' takes exactly one of 'key', 'scalar', 'entryOf' or 'kindName'`);
  }
  if (selectors[0] === "kindName") {
    if (raw.kindName !== true) throw new Error(`${describe}: 'match.kindName' must be true`);
    // A kind name is selected by the reader of where kinds are written; a
    // sibling, an ancestor or a schema region would be a second selector.
    for (const key of ["withSibling", "withoutKey", "withEntry", "ancestor", "inSchema"] as const) {
      if (Object.hasOwn(raw, key)) {
        throw new Error(`${describe}: 'match.${key}' does not apply to a 'kindName' rule`);
      }
    }
  }
  const bySelector = selectors[0]!;
  if (bySelector === "key" && (typeof raw.key !== "string" || raw.key.length === 0)) {
    throw new Error(`${describe}: 'match.key' must be a non-empty string`);
  }
  if (bySelector === "scalar") {
    if (!(SCALAR_SHAPES as readonly unknown[]).includes(raw.scalar)) {
      throw new Error(
        `${describe}: 'match.scalar' must be one of ${SCALAR_SHAPES.join(", ")}`,
      );
    }
    // A scalar rule selects by the value's own text; a key, a value test or a
    // sibling would be a second selector with nothing to anchor it to.
    for (const key of ["value", "valueOneOf", "valuePattern", "valueNotPattern", "withSibling", "withEntry"] as const) {
      if (Object.hasOwn(raw, key)) {
        throw new Error(`${describe}: 'match.${key}' does not apply to a 'scalar' rule`);
      }
    }
  }
  if (bySelector === "entryOf") {
    if (typeof raw.entryOf !== "string" || raw.entryOf.length === 0) {
      throw new Error(`${describe}: 'match.entryOf' must be a non-empty string`);
    }
    // An entry is a mapping selected by where it sits; a value test or a sibling
    // would be a second selector reading something else.
    for (const key of ["value", "valueOneOf", "valuePattern", "valueNotPattern", "withSibling"] as const) {
      if (Object.hasOwn(raw, key)) {
        throw new Error(`${describe}: 'match.${key}' does not apply to an 'entryOf' rule`);
      }
    }
    if (!Array.isArray(raw.under) || !raw.under.includes(raw.entryOf)) {
      throw new Error(`${describe}: 'match.entryOf' must be one of 'match.under'`);
    }
  }
  if (Object.hasOwn(raw, "value") && Object.hasOwn(raw, "valueOneOf")) {
    throw new Error(`${describe}: 'match' takes at most one of 'value' or 'valueOneOf'`);
  }
  if (Object.hasOwn(raw, "valueOneOf") && !Array.isArray(raw.valueOneOf)) {
    throw new Error(`${describe}: 'match.valueOneOf' must be a sequence`);
  }
  for (const key of ["valuePattern", "valueNotPattern"] as const) {
    if (!Object.hasOwn(raw, key)) continue;
    // A pattern narrows a value test that a literal already states exactly.
    if (Object.hasOwn(raw, "value") || Object.hasOwn(raw, "valueOneOf")) {
      throw new Error(`${describe}: 'match.${key}' does not combine with 'value' / 'valueOneOf'`);
    }
    readValuePattern(`${describe}: 'match.${key}'`, raw[key]);
  }
  if (Object.hasOwn(raw, "withSibling") && typeof raw.withSibling !== "string") {
    throw new Error(`${describe}: 'match.withSibling' must be a string`);
  }
  if (
    Object.hasOwn(raw, "notUnder") &&
    (!Array.isArray(raw.notUnder) || raw.notUnder.some((k) => typeof k !== "string"))
  ) {
    throw new Error(`${describe}: 'match.notUnder' must be a sequence of strings`);
  }
  if (Object.hasOwn(raw, "inSchema") && typeof raw.inSchema !== "boolean") {
    throw new Error(`${describe}: 'match.inSchema' must be a boolean`);
  }
  if (Object.hasOwn(raw, "withoutKey")) readWithoutKey(describe, raw.withoutKey);
  if (Object.hasOwn(raw, "withEntry")) readWithEntry(describe, raw.withEntry);
  if (Object.hasOwn(raw, "ancestor")) {
    if (bySelector !== "key") {
      throw new Error(`${describe}: 'match.ancestor' applies only to a 'key' rule`);
    }
    readAncestor(describe, raw.ancestor, raw.key as string);
  }

  // The two conditions that make a wildcard safe, refused here rather than
  // narrowed later: a rule the reader accepts is a rule the driver will run, and
  // a selector that matches wider than it reads is exactly what this vocabulary
  // exists to prevent. A module-shipped entry therefore cannot spell `"*"` at
  // all, because it cannot satisfy both halves for a keyword it does not own.
  const wildcards = [
    ...(Array.isArray(raw.inKind) ? (raw.inKind as unknown[]) : []),
    ...(Array.isArray(raw.under) ? (raw.under as unknown[]) : []),
  ].filter((value) => value === MATCH_ANY);
  if (wildcards.length > 0 && bySelector === "kindName") {
    // The reach is every place a kind is named, which the reader bounds by the
    // annotation and document grammar itself. Core only: a module names its own kinds.
    if (surface !== "core") {
      throw new Error(
        `${describe}: a module's migration may not reach '${MATCH_ANY}' — it names only kinds it owns`,
      );
    }
  } else if (wildcards.length > 0 && bySelector === "entryOf") {
    throw new Error(`${describe}: an 'entryOf' rule may not reach '${MATCH_ANY}' — it names its own top-level key`);
  } else if (wildcards.length > 0 && bySelector === "scalar") {
    // The reach is exactly the strings the loader compiled as CEL before the
    // tag existed — every field of every kind — so the wildcard claims no more
    // than the spelling already meant. Core only: a module names its own kinds.
    if (surface !== "core") {
      throw new Error(
        `${describe}: a module's migration may not reach '${MATCH_ANY}' — it names only kinds it owns`,
      );
    }
  } else if (wildcards.length > 0) {
    if (raw.inSchema !== true) {
      throw new Error(
        `${describe}: 'match.inKind' / 'match.under' may only be '${MATCH_ANY}' together with ` +
          `'inSchema: true' — the schema region is what bounds a walk the wildcard unbounds`,
      );
    }
    if (!(raw.key as string).startsWith("x-telo-")) {
      throw new Error(
        `${describe}: '${MATCH_ANY}' is legal only for a rule keyed on an 'x-telo-*' annotation, ` +
          `which is Telo vocabulary wherever it appears — '${raw.key}' could mean something else ` +
          `inside a resource's own configuration`,
      );
    }
  }

  const match: {
    key?: string;
    kindName?: true;
    scalar?: ScalarShape;
    entryOf?: string;
    inKind: readonly string[];
    under: readonly string[];
    value?: unknown;
    valueOneOf?: readonly unknown[];
    valuePattern?: string;
    valueNotPattern?: string;
    withSibling?: string;
    notUnder?: readonly string[];
    inSchema?: boolean;
    ancestor?: MatchAncestor;
    withoutKey?: readonly string[];
    withEntry?: MatchEntry;
  } = {
    ...(bySelector === "key"
      ? { key: raw.key as string }
      : bySelector === "entryOf"
        ? { entryOf: raw.entryOf as string }
        : bySelector === "kindName"
          ? { kindName: true as const }
          : { scalar: raw.scalar as ScalarShape }),
    inKind: requireStringList(describe, raw, "inKind"),
    under: requireStringList(describe, raw, "under"),
  };
  if (Object.hasOwn(raw, "value")) match.value = raw.value;
  if (Object.hasOwn(raw, "valueOneOf")) match.valueOneOf = raw.valueOneOf as unknown[];
  if (Object.hasOwn(raw, "valuePattern")) match.valuePattern = raw.valuePattern as string;
  if (Object.hasOwn(raw, "valueNotPattern")) match.valueNotPattern = raw.valueNotPattern as string;
  if (Object.hasOwn(raw, "withSibling")) match.withSibling = raw.withSibling as string;
  if (Object.hasOwn(raw, "notUnder")) match.notUnder = raw.notUnder as string[];
  if (raw.inSchema === true) match.inSchema = true;
  if (Object.hasOwn(raw, "ancestor")) match.ancestor = readAncestor(describe, raw.ancestor, raw.key as string);
  if (Object.hasOwn(raw, "withoutKey")) match.withoutKey = readWithoutKey(describe, raw.withoutKey);
  if (Object.hasOwn(raw, "withEntry")) match.withEntry = readWithEntry(describe, raw.withEntry);
  return match;
}

const WITH_ENTRY_KEYS = ["key", "value"] as const;

/** Read `match.withEntry`: exactly a non-empty `key` and a `value`, any JSON. */
function readWithEntry(describe: string, raw: unknown): MatchEntry {
  if (!isPlainObject(raw)) throw new Error(`${describe}: 'match.withEntry' must be a mapping`);
  for (const key of Object.keys(raw)) {
    if (!(WITH_ENTRY_KEYS as readonly string[]).includes(key)) {
      throw new Error(
        `${describe}: 'match.withEntry' has no key '${key}'. Known keys: ${WITH_ENTRY_KEYS.join(", ")}.`,
      );
    }
  }
  if (typeof raw.key !== "string" || raw.key.length === 0) {
    throw new Error(`${describe}: 'match.withEntry.key' must be a non-empty string`);
  }
  if (!Object.hasOwn(raw, "value")) {
    throw new Error(`${describe}: 'match.withEntry.value' is required`);
  }
  return { key: raw.key, value: raw.value };
}

/** Read `match.withoutKey`: one non-empty key, or a non-empty list of them. */
function readWithoutKey(describe: string, raw: unknown): string[] {
  const keys = typeof raw === "string" ? [raw] : raw;
  if (
    !Array.isArray(keys) ||
    keys.length === 0 ||
    keys.some((key) => typeof key !== "string" || key.length === 0)
  ) {
    throw new Error(`${describe}: 'match.withoutKey' must be a non-empty string or a non-empty sequence of them`);
  }
  return keys as string[];
}

const ANCESTOR_KEYS = ["path", "key", "value"] as const;

/** Read `match.ancestor`: a non-empty suffix of mapping keys ending at the
 *  matched key, and the scalar sibling its head's mapping must hold. */
function readAncestor(describe: string, raw: unknown, matchedKey: string): MatchAncestor {
  if (!isPlainObject(raw)) throw new Error(`${describe}: 'match.ancestor' must be a mapping`);
  for (const key of Object.keys(raw)) {
    if (!(ANCESTOR_KEYS as readonly string[]).includes(key)) {
      throw new Error(
        `${describe}: 'match.ancestor' has no key '${key}'. Known keys: ${ANCESTOR_KEYS.join(", ")}.`,
      );
    }
  }
  const path = raw.path;
  if (!Array.isArray(path) || path.length === 0 || path.some((s) => typeof s !== "string" || s.length === 0)) {
    throw new Error(`${describe}: 'match.ancestor.path' must be a non-empty sequence of keys`);
  }
  if (path[path.length - 1] !== matchedKey) {
    throw new Error(`${describe}: 'match.ancestor.path' must end at the matched key '${matchedKey}'`);
  }
  if (typeof raw.key !== "string" || raw.key.length === 0) {
    throw new Error(`${describe}: 'match.ancestor.key' must be a non-empty string`);
  }
  const value = raw.value;
  if (!(value === null || ["string", "number", "boolean"].includes(typeof value))) {
    throw new Error(`${describe}: 'match.ancestor.value' must be a scalar`);
  }
  return { path: path as string[], key: raw.key, value };
}

/** Whether `site` ends in the ancestor's path suffix and its head sits in a
 *  mapping holding the ancestor's key and value. */
function ancestorMatches(document: unknown, site: MigrationPath, ancestor: MatchAncestor): boolean {
  const offset = site.length - ancestor.path.length;
  if (offset < 0) return false;
  for (let i = 0; i < ancestor.path.length; i++) {
    if (site[offset + i] !== ancestor.path[i]) return false;
  }
  let holder: unknown = document;
  for (let i = 0; i < offset; i++) {
    const segment = site[i]!;
    if (typeof segment === "number") {
      if (!Array.isArray(holder)) return false;
      holder = holder[segment];
    } else {
      if (!isPlainObject(holder)) return false;
      holder = holder[segment];
    }
  }
  return isPlainObject(holder) && Object.hasOwn(holder, ancestor.key) && deepEquals(holder[ancestor.key], ancestor.value);
}

/** Only a string holding the hole opener can have a hole shape, so no other
 *  string costs a site — this walk runs for every document on the boot path. */
function isHoleCandidate(value: unknown): value is string {
  return typeof value === "string" && value.includes("${{");
}

/** One candidate site: a mapping entry whose key some rule is interested in,
 *  or an untagged string scalar a `scalar` rule may select. */
interface MatchSite {
  readonly path: MigrationPath;
  readonly value: unknown;
  readonly parent: Record<string, unknown> | readonly unknown[];
}

/** Every candidate site in one document, keyed by mapping key.
 *
 *  Built ONCE per document and shared by every rule that can apply to it,
 *  because the walk is the expensive part and it does not depend on the rule —
 *  this is on the kernel's boot path for every file in the graph, so a walk per
 *  rule would scale the cost of loading any manifest with the size of the
 *  migration set.
 *
 *  The walk is bounded by the same containment the rules declare: `roots` is
 *  the union of the applicable rules' `under`, so a region no rule can reach is
 *  never descended into and a document no rule can match is never walked at
 *  all. Only keys some rule asked for allocate a path array. */
export interface MatchIndex {
  readonly byKey: ReadonlyMap<string, readonly MatchSite[]>;
  /** Each entry of the mapping at a top-level key some `entryOf` rule names. */
  readonly entries: ReadonlyMap<string, readonly MatchSite[]>;
  /** Every string value — collected only when some `scalar` rule applies. */
  readonly scalars: readonly MatchSite[];
  /** Every place a kind is named — collected only when some `kindName` rule applies. */
  readonly kindNames: readonly MatchSite[];
}

/**
 * Index `document`'s candidate sites for `keys`, descending only into the
 * top-level regions named by `roots`.
 *
 * The caller has already gated on `inKind` — see `selectMatches`, which repeats
 * the check because it holds the individual rule.
 */
export function buildMatchIndex(
  document: unknown,
  keys: ReadonlySet<string>,
  roots: ReadonlySet<string>,
  scalars = false,
  entryRoots: ReadonlySet<string> = new Set(),
  kindNames = false,
): MatchIndex {
  const index = new Map<string, MatchSite[]>();
  const scalarSites: MatchSite[] = [];
  const entries = new Map<string, MatchSite[]>();
  const kindNameSites: MatchSite[] = [];
  const result: MatchIndex = { byKey: index, entries, scalars: scalarSites, kindNames: kindNameSites };
  if (!isPlainObject(document)) return result;
  if (kindNames) {
    for (const { path, kind } of kindNamePositions(document)) {
      kindNameSites.push({ path, value: kind, parent: parentAt(document, path) });
    }
  }
  // An entry sits one level below its top-level key, so it costs no walk.
  for (const root of entryRoots) {
    const map = document[root];
    if (!isPlainObject(map) || isTaggedSentinel(map)) continue;
    entries.set(
      root,
      Object.entries(map).map(([name, value]) => ({ path: [root, name], value, parent: map })),
    );
  }
  if ((keys.size === 0 && !scalars) || roots.size === 0) return result;

  // A mutable stack, materialized into an array only when a site is recorded.
  const stack: (string | number)[] = [];

  const record = (key: string, value: unknown, parent: Record<string, unknown>): void => {
    const bucket = index.get(key) ?? [];
    bucket.push({ path: [...stack], value, parent });
    index.set(key, bucket);
  };

  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        stack.push(i);
        if (scalars && isHoleCandidate(node[i])) {
          scalarSites.push({ path: [...stack], value: node[i], parent: node });
        }
        walk(node[i]);
        stack.pop();
      }
      return;
    }
    // A tagged scalar is one value the author wrote, not a mapping to reach
    // into — its `source` is the tag's text, never a node of the document.
    if (!isPlainObject(node) || isTaggedSentinel(node)) return;

    for (const [key, value] of Object.entries(node)) {
      stack.push(key);
      if (keys.has(key)) record(key, value, node);
      if (scalars && isHoleCandidate(value)) {
        scalarSites.push({ path: [...stack], value, parent: node });
      }
      walk(value);
      stack.pop();
    }
  };

  // Anchored containment, enforced by where the walk STARTS: everything the
  // index holds is at or below a top-level key some rule named. A wildcard root
  // starts everywhere instead — bounded not by where the walk begins but by the
  // schema region and the reserved key its rule had to declare to earn it.
  const everywhere = roots.has(MATCH_ANY);
  for (const [key, value] of Object.entries(document)) {
    if (!everywhere && !roots.has(key)) continue;
    stack.push(key);
    if (keys.has(key)) record(key, value, document);
    if (scalars && isHoleCandidate(value)) {
      scalarSites.push({ path: [...stack], value, parent: document });
    }
    walk(value);
    stack.pop();
  }
  return result;
}

/** The rules in `entries` that may match a document of `kind`, with the key and
 *  root sets their shared index needs. Empty rules mean the document is not
 *  walked at all. */
export function applicableRules<T extends { readonly match: MigrationMatch }>(
  rules: Iterable<T>,
  kind: unknown,
): { rules: T[]; keys: Set<string>; roots: Set<string>; scalars: boolean; entryRoots: Set<string>; kindNames: boolean } {
  const applicable: T[] = [];
  const keys = new Set<string>();
  const roots = new Set<string>();
  const entryRoots = new Set<string>();
  let scalars = false;
  let kindNames = false;
  if (typeof kind !== "string") return { rules: applicable, keys, roots, scalars, entryRoots, kindNames };
  for (const rule of rules) {
    if (!rule.match.inKind.includes(kind) && !rule.match.inKind.includes(MATCH_ANY)) continue;
    applicable.push(rule);
    if (rule.match.entryOf !== undefined) {
      entryRoots.add(rule.match.entryOf);
      continue;
    }
    if (rule.match.kindName) {
      kindNames = true;
      continue;
    }
    if (rule.match.key !== undefined) keys.add(rule.match.key);
    else scalars = true;
    for (const root of rule.match.under) roots.add(root);
  }
  return { rules: applicable, keys, roots, scalars, entryRoots, kindNames };
}

/** The mapping or sequence holding the value at `path`. */
function parentAt(document: Record<string, unknown>, path: readonly (string | number)[]): Record<string, unknown> | readonly unknown[] {
  let at: unknown = document;
  for (const segment of path.slice(0, -1)) at = (at as Record<string | number, unknown>)[segment];
  return at as Record<string, unknown> | readonly unknown[];
}

function valueMatches(match: MigrationMatch, value: unknown): boolean {
  if (Object.hasOwn(match, "value")) return deepEquals(match.value, value);
  if (match.valueOneOf) return match.valueOneOf.some((candidate) => deepEquals(candidate, value));
  if (match.valuePattern !== undefined || match.valueNotPattern !== undefined) {
    if (typeof value !== "string") return false;
    if (match.valuePattern !== undefined && !fullMatch(match.valuePattern, value)) return false;
    if (match.valueNotPattern !== undefined && fullMatch(match.valueNotPattern, value)) return false;
  }
  return true;
}

/** A pattern anchored at both ends — it matches the WHOLE value, so an entry never
 *  depends on whether its author remembered to anchor it — compiled by the RE2
 *  engine behind CEL's `matches`, which every runtime shares: a pattern read by
 *  one regex dialect here and another elsewhere would make one manifest migrate
 *  on one kernel and not on another. That engine's cache holds the compile. */
function anchored(pattern: string): RE2Compiled {
  return re2Pattern(`^(?:${pattern})$`);
}

function fullMatch(pattern: string, value: string): boolean {
  const compiled = anchored(pattern);
  // A pattern reaches here only through `readValuePattern`, which refused one RE2
  // cannot parse; a hand-built match holding one is a defect, raised as one.
  if ("refused" in compiled) {
    throw new Error(`migration value pattern '${pattern}' is not an RE2 pattern: ${compiled.refused.message}`);
  }
  return compiled.pattern.matcher(value).find();
}

/**
 * Read a `valuePattern` / `valueNotPattern`, refusing anything RE2 does not read.
 * Lookaround and backreferences are named, since an author reaching for one is
 * reaching for a construct the dialect deliberately lacks; anything else RE2
 * cannot parse is refused in RE2's own words.
 */
function readValuePattern(describe: string, raw: unknown): void {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new Error(`${describe} must be a non-empty string`);
  }
  const refusal = outsideRe2Subset(raw);
  if (refusal) {
    throw new Error(
      `${describe} uses ${refusal}, which is outside the RE2 subset every runtime's migration ` +
        `reader accepts — no lookaround, no backreferences`,
    );
  }
  const compiled = anchored(raw);
  if ("refused" in compiled) {
    throw new Error(`${describe} is not a valid pattern: ${compiled.refused.message}`);
  }
}

/** The first construct in `pattern` RE2 does not support, or undefined. */
function outsideRe2Subset(pattern: string): string | undefined {
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "\\") {
      const next = pattern[i + 1] ?? "";
      if (next >= "1" && next <= "9") return `a backreference ('\\${next}')`;
      if (next === "k" && pattern[i + 2] === "<") return "a named backreference ('\\k<…>')";
      i++;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      continue;
    }
    if (char === "[") {
      inClass = true;
      // A `]` right after the opener (or after `^`) is a literal member.
      if (pattern[i + 1] === "^") i++;
      if (pattern[i + 1] === "]") i++;
      continue;
    }
    if (char === "(" && pattern[i + 1] === "?") {
      const rest = pattern.slice(i + 2, i + 4);
      if (rest.startsWith("=") || rest.startsWith("!")) return `a lookahead ('(?${rest[0]}')`;
      if (rest === "<=" || rest === "<!") return `a lookbehind ('(?${rest}')`;
    }
  }
  return undefined;
}

/** The sites in `index` this match selects, in document order. */
export function selectMatches(
  index: MatchIndex,
  document: unknown,
  match: MigrationMatch,
): MigrationPath[] {
  const kind = isPlainObject(document) ? document.kind : undefined;
  if (typeof kind !== "string") return [];
  if (!match.inKind.includes(kind) && !match.inKind.includes(MATCH_ANY)) return [];

  const sites =
    match.key !== undefined
      ? index.byKey.get(match.key)
      : match.entryOf !== undefined
        ? index.entries.get(match.entryOf)
        : match.kindName
          ? index.kindNames
          : index.scalars;
  if (!sites) return [];

  const anyRoot = match.under.includes(MATCH_ANY);
  const out: MigrationPath[] = [];
  for (const site of sites) {
    // The index may be shared with rules naming other regions, so the anchor is
    // re-checked per rule. A numeric first segment cannot occur — a document is
    // a mapping — but the guard keeps the containment claim independent of that.
    const anchor = site.path[0];
    if (!anyRoot && (typeof anchor !== "string" || !match.under.includes(anchor))) continue;
    // The schema region — the same ancestry rule every schema-bounded surface
    // reads, so the migration and the validators cannot disagree about where a
    // schema is.
    if (match.inSchema && !isInSchemaRegion(site.path)) continue;
    // `notUnder` subtracts within the region, so it reads the whole path. A
    // numeric segment never equals a key name, so the raw path is enough.
    if (match.notUnder?.some((segment) => site.path.includes(segment))) continue;
    if (match.scalar !== undefined) {
      if (interpolationShape(site.value as string) !== match.scalar) continue;
      out.push(site.path);
      continue;
    }
    if (!valueMatches(match, site.value)) continue;
    if (match.withSibling !== undefined && !Object.hasOwn(site.parent, match.withSibling)) continue;
    if (
      match.withoutKey !== undefined &&
      (!isPlainObject(site.value) ||
        isTaggedSentinel(site.value) ||
        match.withoutKey.some((key) => Object.hasOwn(site.value as Record<string, unknown>, key)))
    ) {
      continue;
    }
    if (
      match.withEntry !== undefined &&
      (!isPlainObject(site.value) ||
        isTaggedSentinel(site.value) ||
        !Object.hasOwn(site.value, match.withEntry.key) ||
        !deepEquals((site.value as Record<string, unknown>)[match.withEntry.key], match.withEntry.value))
    ) {
      continue;
    }
    if (match.ancestor && !ancestorMatches(document, site.path, match.ancestor)) continue;
    out.push(site.path);
  }
  return out;
}

/** Convenience for a single match against a document — builds a one-rule index.
 *  The driver uses `applicableRules` + `buildMatchIndex` + `selectMatches` so
 *  one walk serves every rule that can reach the document. */
export function findMatches(document: unknown, match: MigrationMatch): MigrationPath[] {
  const index = buildMatchIndex(
    document,
    new Set(match.key !== undefined ? [match.key] : []),
    new Set(match.entryOf !== undefined ? [] : match.under),
    match.scalar !== undefined,
    new Set(match.entryOf !== undefined ? [match.entryOf] : []),
    match.kindName === true,
  );
  return selectMatches(index, document, match);
}
