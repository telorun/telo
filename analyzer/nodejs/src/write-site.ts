/**
 * What a NEW value at a write site must be written with, judged against the
 * kind's schema — the half of a module-graph port that says WHAT is written
 * where the port says WHERE.
 *
 * A site the graph makes up (an append path, an unwritten slot, another
 * spelling of a folded list's entry) may sit inside an item or object that
 * does not exist yet. Writing only the reference there leaves that item
 * without its required members — a tagged union's tag above all — so the site
 * answers the members too, or is withheld when no value of them makes the
 * write valid.
 */
import { isTaggedSentinel } from "@telorun/templating";
import { followSchemaReferences, type NamedShapeLookup } from "./schema-reference.js";
import { collectProperties, fittingUnionBranches, undeclaredKeySchema } from "./schema-compat.js";
import { schemaDefaults, type SchemaDefaults } from "./schema-defaults.js";
import { appendConcreteKey, concretePathBelow, parseConcretePath } from "@telorun/sdk";

/** One value written beside a reference, at its concrete path (`navigation.items[2].type`,
 *  `tokens["font.body"]`). */
export interface WriteMember {
  path: string;
  value: unknown;
}

/** What a site is judged with. */
export interface WriteSiteJudge {
  /** The resource's kind schema, as its instances are written against it. */
  schema: Record<string, any>;
  /** A registered shape an external `$ref` names. */
  namedShape?: NamedShapeLookup;
  /** The schema issues validating a whole resource reports — the validation
   *  behind `SCHEMA_VIOLATION` — or undefined when it cannot finish. Without
   *  it a site is judged by the fill rule and union selection alone. */
  issues?: (resource: Record<string, unknown>) => readonly { path: string; message: string }[] | undefined;
}

/** Nesting a filled member may reach. */
const MAX_FILL_DEPTH = 8;
/** Compositions tried per site before it is withheld. */
const MAX_CANDIDATES = 32;

type Schema = Record<string, any>;
type Token = { key: string } | { index: number };
interface Located {
  schema: Schema;
  root: Schema | undefined;
}
/** A value for a position that does not exist yet, and the members it holds. */
interface Composed {
  value: unknown;
  members: WriteMember[];
  /** The item form a new entry was composed from, and its paths written null. */
  entry?: { form: ItemForm; unfilled: string[] };
}

/** One way a list's next entry can be written. */
export interface NewEntrySite {
  path: string;
  /** Written in order; the one at `path` is the entry itself. */
  members: WriteMember[];
  /** The entry as written at `path`. */
  value: unknown;
  /** The branch's identity — its required keys, sorted, joined by `+` — on a
   *  union item whose branch requires a key. */
  variant?: string;
  /** The branch's `title`, as written. */
  title?: string;
  /** Concrete paths written null for the author to fill, in written order. */
  unfilled: string[];
}

/** A list item's entry composed with no reference, before its name and place. */
export interface ItemForm {
  index: number;
  value: unknown;
  /** Keys written null. */
  unfilled: string[];
  schema: Schema;
  variant?: string;
  title?: string;
}

/**
 * The members to write before a reference at `path` of `resource`: `[]` when
 * the reference alone is valid there, undefined when the site is withheld.
 *
 * Each object the write creates takes the first `oneOf` / `anyOf` branch
 * declaring the key on the way that the composed object both selects (as
 * `selectUnionBranch` reads it) and, with the whole write, validates against;
 * its other required members are filled by {@link fillValue}. `named` are
 * members the site's grammar writes with every new entry (a step's generated
 * name), placed in the object they name a key of before it is filled.
 *
 * The whole-resource validation runs only where the fill rule alone cannot
 * decide: a member is written, or a schema on the way constrains more than
 * the members and types the fill rule reads.
 */
export function writeSiteMembers(
  resource: Record<string, unknown>,
  path: string,
  standIn: unknown,
  judge: WriteSiteJudge,
  before: () => ReadonlySet<string> | undefined,
  named: readonly WriteMember[] = [],
): WriteMember[] | undefined {
  return judgedWrite(resource, path, () => [{ value: standIn, members: [] }], judge, before, named);
}

/** What a list's new entries are composed with beyond the item schema. */
export interface NewEntryOptions {
  /** The member the grammar names every entry by, and the fresh name. */
  name?: { key: string; value: string };
  /** A reference as a slot holds it: on an item that is itself a reference
   *  slot, a branch it takes is the reference, written by the slot's port. */
  reference?: unknown;
  /** Item forms by item schema, shared across the lists one build judges. */
  forms?: WeakMap<Schema, ItemForm[]>;
}

/**
 * The new entries of a list at `path` (its next index): one per branch of a
 * union item, or one. Each writes the name the grammar names every entry by,
 * every required member that has one value ({@link fillValue}), and every
 * other required member as null — its `unfilled` paths. An entry is stated
 * only when every schema issue its write adds sits at one of those paths.
 */
export function newEntrySites(
  resource: Record<string, unknown>,
  path: string,
  judge: WriteSiteJudge,
  before: () => ReadonlySet<string> | undefined,
  options: NewEntryOptions = {},
): NewEntrySite[] {
  const site = locate(resource, path, judge);
  if (!site) return [];
  const lookup = judge.namedShape;
  const formsAt: ValuesAt = (at, entryPath) => {
    let forms = options.forms?.get(at.schema);
    if (!forms) {
      forms = itemForms(at, lookup, options.reference);
      options.forms?.set(at.schema, forms);
    }
    return forms.map((form) => namedEntry(form, entryPath, options.name));
  };
  const accepted = new Map<number, NewEntrySite>();
  let tried = 0;
  for (const candidate of compose(site.childAt, site.tokens, site.from, site.firstPath, formsAt, lookup, [])) {
    const { form, unfilled } = candidate.entry!;
    if (accepted.has(form.index)) continue;
    if (++tried > MAX_CANDIDATES) break;
    if (judge.issues) {
      const written = withValueAt(resource, site.tokens.slice(0, site.from), candidate.value);
      if (introducesIssues(judge, written, site.anchor, before, unfilled)) continue;
    }
    const entry = candidate.members.find((member) => member.path === path);
    if (!entry) continue;
    accepted.set(form.index, {
      path,
      members: candidate.members,
      value: entry.value,
      ...(form.variant !== undefined ? { variant: form.variant } : {}),
      ...(form.title !== undefined ? { title: form.title } : {}),
      unfilled,
    });
  }
  return [...accepted.entries()].sort(([a], [b]) => a - b).map(([, entry]) => entry);
}

/** What a new declaration is judged with: the whole-resource schema issues,
 *  undefined when the validation cannot finish. */
export interface NewDeclarationJudge {
  namedShape?: NamedShapeLookup;
  issues: (resource: Record<string, unknown>) => readonly { path: string; message: string }[] | undefined;
}

/** The name a new declaration holds while it is judged. */
const DECLARATION_STAND_IN = "newDeclarationStandIn";

/**
 * The members a new declaration of `kind` is written with beside `kind` and
 * `metadata`, composed from the kind's author-facing `schema`: each required
 * member (outside a root union, in declared order, `allOf` parts' included)
 * that is no reference slot, no accessor and has no default, written as its
 * `const` or one-value `enum`, `[]` for a list with no `minItems`, or — for an
 * object that is no union — an object composed by the same rule, to
 * {@link MAX_FILL_DEPTH} and up to a cycle. Every other required member is
 * left unwritten.
 *
 * Judged before it is stated: an issue the members add over the bare
 * declaration, outside every unwritten member, drops the top-level member
 * holding it, and the rest is judged again. Nothing is written when an issue
 * holds at no member or the validation cannot finish.
 */
export function newDeclarationMembers(
  kind: string,
  schema: Schema,
  judge: NewDeclarationJudge,
): Record<string, unknown> {
  const lookup = judge.namedShape;
  const defaults = schemaDefaults(schema, { ...(lookup ? { external: lookup } : {}) });
  const root = enter(schema, schema, lookup);
  const holder: Record<string, unknown> = {};
  const unwritten: string[] = [];
  composeMembers(root, "", [], [holder], holder, unwritten, defaults, lookup, 0, new Set([root.schema]), true);

  const declaration = (members: Record<string, unknown>) => ({
    kind,
    metadata: { name: DECLARATION_STAND_IN },
    ...members,
  });
  const before = judge.issues(declaration({}));
  if (!before) return {};
  const known = new Set(before.map(issueKey));
  const members = { ...holder };
  for (let rounds = Object.keys(members).length; rounds >= 0; rounds--) {
    if (Object.keys(members).length === 0) return {};
    const after = judge.issues(declaration(members));
    if (!after) return {};
    const counted = after.filter(
      (issue) => !known.has(issueKey(issue)) && !unwritten.some((path) => isWithin(issue.path, path)),
    );
    if (counted.length === 0) return members;
    for (const issue of counted) {
      const key = Object.keys(members).find((name) => isWithin(issue.path, appendConcreteKey("", name)));
      if (key === undefined) return {};
      delete members[key];
      unwritten.push(appendConcreteKey("", key));
    }
  }
  return {};
}

/** Writes into `holder` the required members of the object `at` describes,
 *  standing at `keys` (`path` spelled) with `values` what the declaration
 *  holds along them; each member left unwritten is recorded in `unwritten`. */
function composeMembers(
  at: Located,
  path: string,
  keys: readonly string[],
  values: readonly unknown[],
  holder: Record<string, unknown>,
  unwritten: string[],
  defaults: SchemaDefaults,
  lookup: NamedShapeLookup | undefined,
  depth: number,
  chain: ReadonlySet<Schema>,
  declarationRoot = false,
): void {
  const properties = collectProperties(at.schema);
  for (const key of orderedRequired(at.schema, properties)) {
    if (declarationRoot && (key === "kind" || key === "metadata")) continue;
    const memberPath = appendConcreteKey(path, key);
    const memberKeys = [...keys, key];
    const member = properties[key] ?? undeclaredKeySchema(at.schema, key);
    const value = member
      ? memberValue(member, at.root, memberPath, memberKeys, values, unwritten, defaults, lookup, depth, chain)
      : undefined;
    if (value) holder[key] = value.value;
    else unwritten.push(memberPath);
  }
}

/** The value a new declaration writes for one required member, or undefined
 *  when it is left unwritten. */
function memberValue(
  member: Schema,
  root: Schema | undefined,
  path: string,
  keys: readonly string[],
  values: readonly unknown[],
  unwritten: string[],
  defaults: SchemaDefaults,
  lookup: NamedShapeLookup | undefined,
  depth: number,
  chain: ReadonlySet<Schema>,
): { value: unknown } | undefined {
  const entered = enter(member, root, lookup);
  const node = entered.schema;
  const either = (read: (schema: Schema) => unknown): unknown => read(member) ?? read(node);
  if (either((schema) => schema["x-telo-ref"]) !== undefined) return undefined;
  if (either((schema) => (schema["x-telo-eval"] === "accessor" ? true : undefined)) === true) return undefined;
  if (defaults.missingAt(keys, [], values) !== undefined) return undefined;
  const pinned = pinnedValueOf(member) ?? pinnedValueOf(node);
  if (pinned) return pinned;
  if (unionOf(node)) return undefined;
  const shape = shapeOf(node);
  if (shape === "array") {
    const minItems = typeof node.minItems === "number" ? node.minItems : 0;
    return minItems > 0 ? undefined : { value: [] };
  }
  if (shape !== "object" || depth > MAX_FILL_DEPTH || chain.has(node)) return undefined;
  const value: Record<string, unknown> = {};
  composeMembers(entered, path, keys, [...values, value], value, unwritten, defaults, lookup, depth + 1, new Set(chain).add(node));
  return { value };
}

/** A `const` or a single-value `enum`. */
function pinnedValueOf(schema: Schema): { value: unknown } | undefined {
  if ("const" in schema) return { value: structuredClone(schema.const) };
  if (Array.isArray(schema.enum) && schema.enum.length === 1) return { value: structuredClone(schema.enum[0]) };
  return undefined;
}

/** The values a write site is judged with, at the position it names. */
type ValuesAt = (at: Located, path: string) => Iterable<Composed>;

/** Where a write lands: the tokens, the first one creating a position, the
 *  deepest written container (`anchor`) and the schema of that position. */
interface LocatedSite {
  tokens: Token[];
  /** Index of the token after the first created position. */
  from: number;
  anchor: string;
  firstPath: string;
  container: Located;
  childAt: Located;
}

function locate(resource: Record<string, unknown>, path: string, judge: WriteSiteJudge): LocatedSite | undefined {
  const tokens = parsePath(path);
  if (!tokens) return undefined;
  const lookup = judge.namedShape;
  let at: Located = enter(judge.schema, judge.schema, lookup);
  let existing: unknown = resource;
  let concrete = "";
  let i = 0;
  // Through what is written: the written value decides each union on the way.
  for (; i < tokens.length; i++) {
    const token = tokens[i]!;
    if ("key" in token) {
      // A computed or referenced value on the way holds no member to write into.
      if (!isRecord(existing) || isTaggedSentinel(existing)) return undefined;
      if (existing[token.key] === undefined) break;
      const child = propertySchemaOf(at, token.key, existing, lookup);
      if (!child) return undefined;
      at = child;
      existing = existing[token.key];
      concrete = appendConcreteKey(concrete, token.key);
    } else {
      if (!Array.isArray(existing)) return undefined;
      if (token.index > existing.length) return undefined;
      if (token.index === existing.length) break;
      const items = itemSchemaOf(at, lookup);
      if (!items) return undefined;
      at = items;
      existing = existing[token.index];
      concrete = `${concrete}[${token.index}]`;
    }
  }
  if (i === tokens.length) return undefined;

  const anchor = concrete;
  const first = tokens[i]!;
  const firstPath = "key" in first ? appendConcreteKey(anchor, first.key) : `${anchor}[${first.index}]`;
  const childAt =
    "key" in first ? propertySchemaOf(at, first.key, existing as Record<string, unknown>, lookup) : itemSchemaOf(at, lookup);
  if (!childAt) return undefined;
  return { tokens, from: i + 1, anchor, firstPath, container: at, childAt };
}

function judgedWrite(
  resource: Record<string, unknown>,
  path: string,
  valuesAt: ValuesAt,
  judge: WriteSiteJudge,
  before: () => ReadonlySet<string> | undefined,
  named: readonly WriteMember[],
): WriteMember[] | undefined {
  const site = locate(resource, path, judge);
  if (!site) return undefined;
  const lookup = judge.namedShape;
  const { tokens, from, anchor, childAt } = site;
  const constrained = !judge.issues || constrainsBeyondFill(site.container, childAt, tokens, from, lookup);
  let tried = 0;
  for (const candidate of compose(childAt, tokens, from, site.firstPath, valuesAt, lookup, named)) {
    if (++tried > MAX_CANDIDATES) return undefined;
    if (!judge.issues || (!constrained && candidate.members.length === 0)) return candidate.members;
    const written = withValueAt(resource, tokens.slice(0, from), candidate.value);
    if (introducesIssues(judge, written, anchor, before)) continue;
    return candidate.members;
  }
  return undefined;
}

/** The issue keys of `resource`, read once, for {@link writeSiteMembers}'s `before`. */
export function issueKeysOf(judge: WriteSiteJudge, resource: Record<string, unknown>): ReadonlySet<string> | undefined {
  const issues = judge.issues?.(resource);
  return issues ? new Set(issues.map(issueKey)) : undefined;
}

/**
 * The one value a required member can take, when its schema leaves exactly
 * one: a `const`, a single-value `enum`, a declared `default`, `[]` for a list
 * whose `minItems` is absent or 0, `{}` for an object with its own required
 * members filled by the same rule. A reference slot, a choice between several
 * values, a cycle and anything deeper than {@link MAX_FILL_DEPTH} are
 * unfillable.
 */
export function fillValue(
  schema: Schema,
  root: Schema | undefined,
  lookup: NamedShapeLookup | undefined,
  depth = 0,
  chain: ReadonlySet<Schema> = new Set(),
): { value: unknown } | undefined {
  if (schema["x-telo-ref"] !== undefined) return undefined;
  // A pin written beside a `$ref` is the member's own, read before the reference.
  const pinned = singleValueOf(schema);
  if (pinned) return pinned;
  const { schema: node, root: at } = enter(schema, root, lookup);
  if (node["x-telo-ref"] !== undefined) return undefined;
  if (chain.has(node) || depth > MAX_FILL_DEPTH) return undefined;
  const own = singleValueOf(node);
  if (own) return own;
  if (node.oneOf !== undefined || node.anyOf !== undefined) return undefined;
  const shape = shapeOf(node);
  if (shape === "array") {
    const minItems = typeof node.minItems === "number" ? node.minItems : 0;
    return minItems > 0 ? undefined : { value: [] };
  }
  if (shape !== "object") return undefined;
  const inner = new Set(chain).add(node);
  const properties = collectProperties(node);
  const value: Record<string, unknown> = {};
  for (const key of orderedRequired(node, properties)) {
    const member = properties[key] ?? undeclaredKeySchema(node, key);
    const filled = member ? fillValue(member, at, lookup, depth + 1, inner) : undefined;
    if (!filled) return undefined;
    value[key] = filled.value;
  }
  return { value };
}

/** A `const`, a single-value `enum` or a `default`, in that order. */
function singleValueOf(schema: Schema): { value: unknown } | undefined {
  if ("const" in schema) return { value: structuredClone(schema.const) };
  if (Array.isArray(schema.enum) && schema.enum.length === 1) return { value: structuredClone(schema.enum[0]) };
  if ("default" in schema) return { value: structuredClone(schema.default) };
  return undefined;
}

/** Every value the positions from `tokens[from]` on can be created with,
 *  in the order a site prefers them. */
function* compose(
  at: Located,
  tokens: readonly Token[],
  from: number,
  path: string,
  valuesAt: ValuesAt,
  lookup: NamedShapeLookup | undefined,
  named: readonly WriteMember[],
): Generator<Composed> {
  if (from === tokens.length) {
    yield* valuesAt(at, path);
    return;
  }
  const token = tokens[from]!;
  if ("index" in token) {
    // A new list holds the one entry written into it.
    if (token.index !== 0) return;
    const items = itemSchemaOf(at, lookup);
    if (!items) return;
    for (const item of compose(items, tokens, from + 1, `${path}[0]`, valuesAt, lookup, named)) {
      yield { ...item, value: [item.value] };
    }
    return;
  }
  const key = token.key;
  const childPath = appendConcreteKey(path, key);
  const branches = declaringBranches(at, key, lookup);
  for (const branch of branches) {
    const properties = collectProperties(branch.schema);
    const child = properties[key] ?? undeclaredKeySchema(branch.schema, key);
    if (!child && branch.schema.additionalProperties === false) continue;
    const filled = new Map<string, unknown>();
    let fillable = true;
    for (const required of orderedRequired(branch.schema, properties)) {
      if (required === key) continue;
      const member = properties[required] ?? undeclaredKeySchema(branch.schema, required);
      const value = member ? fillValue(member, branch.root, lookup) : undefined;
      if (!value) {
        fillable = false;
        break;
      }
      filled.set(required, value.value);
    }
    if (!fillable) continue;
    for (const member of named) {
      const below = concretePathBelow(member.path, path);
      const keys = below === undefined || below === "" ? undefined : parseConcretePath(below);
      const own = keys?.length === 1 && typeof keys[0] === "string" ? keys[0] : undefined;
      if (own === undefined || own === key) continue;
      if (!properties[own] && !undeclaredKeySchema(branch.schema, own)) fillable = false;
      else filled.set(own, member.value);
    }
    if (!fillable) continue;
    const childAt = child ? enter(child, branch.root, lookup) : { schema: {}, root: branch.root };
    for (const inner of compose(childAt, tokens, from + 1, childPath, valuesAt, lookup, named)) {
      const value: Record<string, unknown> = {};
      const members: WriteMember[] = [];
      for (const name of [...Object.keys(properties), ...filled.keys()]) {
        if (name in value) continue;
        if (name === key) {
          value[key] = inner.value;
          members.push(...inner.members);
        } else if (filled.has(name)) {
          value[name] = filled.get(name);
          members.push({ path: appendConcreteKey(path, name), value: filled.get(name) });
        }
      }
      if (!(key in value)) {
        value[key] = inner.value;
        members.push(...inner.members);
      }
      if (branch.index !== undefined && !selects(at, value, branch.index, lookup)) continue;
      yield { ...inner, value, members };
    }
  }
}

/**
 * The entries a list item can be written as with no reference: one per branch
 * of a union item, or one. A branch a reference written at an item that is
 * itself a reference slot takes is that reference, not an entry; a branch whose
 * value reads as an earlier branch (the first whose required keys it carries)
 * is that branch's.
 */
function itemForms(at: Located, lookup: NamedShapeLookup | undefined, reference: unknown): ItemForm[] {
  const union = unionOf(at.schema);
  if (!union) {
    const form = formOf(at.schema, at.root, lookup);
    return form ? [{ index: 0, ...form }] : [];
  }
  const base: Schema = { ...at.schema };
  delete base[union.key];
  const entered = union.branches.map((raw) => (isRecord(raw) ? enter(raw, at.root, lookup) : undefined));
  const requiredOf = (index: number): string[] => {
    const required = entered[index]?.schema.required;
    return Array.isArray(required) ? required.filter((key): key is string => typeof key === "string") : [];
  };
  const forms: ItemForm[] = [];
  union.branches.forEach((raw, index) => {
    const branch = entered[index];
    if (!isRecord(raw) || !branch) return;
    if (
      reference !== undefined &&
      at.schema["x-telo-ref"] !== undefined &&
      (fittingUnionBranches({ ...at.schema, [union.key]: [raw] }, reference, at.root ?? {}, lookup)?.length ?? 0) > 0
    ) {
      return;
    }
    const form = formOf(mergedOverBase(base, branch.schema), branch.root, lookup);
    if (!form) return;
    const carried = (key: string) => isRecord(form.value) && form.value[key] !== undefined;
    let reads = -1;
    for (let other = 0; other < union.branches.length && reads === -1; other++) {
      const keys = requiredOf(other);
      if (keys.length > 0 && keys.every(carried)) reads = other;
    }
    const required = requiredOf(index);
    if (reads !== (required.length > 0 ? index : -1)) return;
    const title = typeof raw.title === "string" ? raw.title : typeof branch.schema.title === "string" ? branch.schema.title : undefined;
    forms.push({
      index,
      ...form,
      ...(required.length > 0 ? { variant: [...required].sort().join("+") } : {}),
      ...(title !== undefined ? { title } : {}),
    });
  });
  return forms;
}

/** An item's value with no reference: {@link fillValue}'s, or, for an object
 *  with a required member that has no one value, that member written null. */
function formOf(
  schema: Schema,
  root: Schema | undefined,
  lookup: NamedShapeLookup | undefined,
): { value: unknown; unfilled: string[]; schema: Schema } | undefined {
  const { schema: node, root: at } = enter(schema, root, lookup);
  const filled = fillValue(schema, root, lookup);
  if (filled) return { value: filled.value, unfilled: [], schema: node };
  if (node["x-telo-ref"] !== undefined || unionOf(node) || shapeOf(node) !== "object") return undefined;
  const properties = collectProperties(node);
  const value: Record<string, unknown> = {};
  const unfilled: string[] = [];
  for (const key of orderedRequired(node, properties)) {
    const member = properties[key] ?? undeclaredKeySchema(node, key);
    const one = member ? fillValue(member, at, lookup) : undefined;
    value[key] = one ? one.value : null;
    if (!one) unfilled.push(key);
  }
  return { value, unfilled, schema: node };
}

/** A form placed at `path`, the grammar's name written first where it names
 *  every entry. */
function namedEntry(form: ItemForm, path: string, name: NewEntryOptions["name"]): Composed {
  let value = form.value;
  let unfilled = form.unfilled;
  if (name && isRecord(value) && (collectProperties(form.schema)[name.key] || undeclaredKeySchema(form.schema, name.key))) {
    const named: Record<string, unknown> = { [name.key]: name.value };
    for (const [key, member] of Object.entries(value)) if (key !== name.key) named[key] = member;
    value = named;
    unfilled = unfilled.filter((key) => key !== name.key);
  }
  return {
    value,
    members: [{ path, value }],
    entry: { form, unfilled: unfilled.map((key) => appendConcreteKey(path, key)) },
  };
}

/** A union's branches declaring `key`, each merged over the union's shared
 *  base and tagged with its index; the node itself when it is no union. */
function declaringBranches(
  at: Located,
  key: string,
  lookup: NamedShapeLookup | undefined,
): { schema: Schema; root: Schema | undefined; index?: number }[] {
  const union = unionOf(at.schema);
  if (!union) return [at];
  const base: Schema = { ...at.schema };
  delete base[union.key];
  const out: { schema: Schema; root: Schema | undefined; index?: number }[] = [];
  union.branches.forEach((raw, index) => {
    if (!isRecord(raw)) return;
    const entered = enter(raw, at.root, lookup);
    const merged = mergedOverBase(base, entered.schema);
    const properties = collectProperties(merged);
    if (!(key in properties) && merged.additionalProperties === false) return;
    if (!(key in properties) && !undeclaredKeySchema(merged, key)) return;
    out.push({ schema: merged, root: entered.root, index });
  });
  return out;
}

/** Whether `selectUnionBranch` takes branch `index` of the union at `at` for `value`. */
function selects(at: Located, value: unknown, index: number, lookup: NamedShapeLookup | undefined): boolean {
  const union = unionOf(at.schema)!;
  const fitting = union.branches.flatMap((branch, i) =>
    (fittingUnionBranches({ ...at.schema, [union.key]: [branch] }, value, at.root ?? {}, lookup)?.length ?? 0) > 0 ? [i] : [],
  );
  return fitting.length === 1 && fitting[0] === index;
}

/** The schema a key of an object reads, the written object choosing its union branch. */
function propertySchemaOf(
  at: Located,
  key: string,
  written: Record<string, unknown>,
  lookup: NamedShapeLookup | undefined,
): Located | undefined {
  let node = at.schema;
  const union = unionOf(node);
  if (union) {
    const fits = fittingUnionBranches(node, written, at.root ?? {}, lookup);
    if (fits?.length === 1) node = fits[0]!;
  }
  const child = collectProperties(node)[key] ?? undeclaredKeySchema(node, key);
  if (child) return enter(child, at.root, lookup);
  return node.additionalProperties === false ? undefined : { schema: {}, root: at.root };
}

/** The schema of a list's items. */
function itemSchemaOf(at: Located, lookup: NamedShapeLookup | undefined): Located | undefined {
  const items = at.schema.items;
  if (isRecord(items)) return enter(items, at.root, lookup);
  return at.schema.items === false ? undefined : { schema: {}, root: at.root };
}

/** `schema` with every `$ref` it is followed, in the document it lives in. */
function enter(schema: Schema, root: Schema | undefined, lookup: NamedShapeLookup | undefined): Located {
  const followed = followSchemaReferences(schema, root, lookup);
  return { schema: followed.node as Schema, root: followed.document as Schema | undefined };
}

function unionOf(schema: Schema): { key: "oneOf" | "anyOf"; branches: unknown[] } | undefined {
  const key = schema.oneOf !== undefined ? "oneOf" : schema.anyOf !== undefined ? "anyOf" : undefined;
  if (!key || !Array.isArray(schema[key]) || schema[key].length === 0) return undefined;
  return { key, branches: schema[key] };
}

function mergedOverBase(base: Schema, branch: Schema): Schema {
  if (base.type === undefined && base.properties === undefined && base.required === undefined) return branch;
  const required = [...(base.required ?? []), ...(branch.required ?? [])];
  return {
    ...base,
    ...branch,
    properties: { ...(base.properties ?? {}), ...(branch.properties ?? {}) },
    ...(required.length > 0 ? { required: [...new Set(required)] } : {}),
  };
}

/** Required member names, in the order the schema declares its properties. */
function orderedRequired(schema: Schema, properties: Schema): string[] {
  const required = new Set<string>(Array.isArray(schema.required) ? schema.required : []);
  for (const part of Array.isArray(schema.allOf) ? schema.allOf : []) {
    if (isRecord(part) && Array.isArray(part.required)) for (const name of part.required) required.add(name);
  }
  return [...Object.keys(properties).filter((name) => required.has(name)), ...[...required].filter((name) => !(name in properties))];
}

function shapeOf(schema: Schema): "array" | "object" | undefined {
  if (schema.type === "array") return "array";
  if (schema.type === "object") return "object";
  if (schema.type !== undefined) return undefined;
  if (schema.items !== undefined) return "array";
  if (schema.properties !== undefined || schema.required !== undefined) return "object";
  return undefined;
}

/** Keywords the fill rule and union selection read in full; any other
 *  constraint on the way is judged by the whole-resource validation. */
const FILL_DECIDED_KEYWORDS = new Set([
  "type",
  "properties",
  "items",
  "required",
  "additionalProperties",
  "title",
  "description",
  "default",
  "examples",
  "readOnly",
  "writeOnly",
  "deprecated",
  "$comment",
  "$defs",
  "definitions",
  "$id",
  "$schema",
]);

/**
 * Whether a schema on the way of a write constrains it beyond what the fill
 * rule reads: the container written into, each position the write creates and
 * the slot itself. A union or a conditional, a bound on a list or an object,
 * a pattern, and a slot typed as anything but an object all do.
 */
function constrainsBeyondFill(
  container: Located,
  created: Located,
  tokens: readonly Token[],
  from: number,
  lookup: NamedShapeLookup | undefined,
): boolean {
  if (constrains(container.schema)) return true;
  let at: Located | undefined = created;
  for (let i = from; i < tokens.length; i++) {
    if (constrains(at.schema)) return true;
    const token = tokens[i]!;
    const type = at.schema.type;
    if (type !== undefined && type !== ("key" in token ? "object" : "array")) return true;
    if ("key" in token) {
      const child: Schema | undefined = collectProperties(at.schema)[token.key] ?? undeclaredKeySchema(at.schema, token.key);
      if (!child) return true;
      at = enter(child, at.root, lookup);
    } else {
      at = itemSchemaOf(at, lookup);
      if (!at) return true;
    }
  }
  return constrains(at.schema) || (at.schema.type !== undefined && at.schema.type !== "object");
}

function constrains(schema: Schema): boolean {
  return Object.keys(schema).some((key) => !FILL_DECIDED_KEYWORDS.has(key) && !key.startsWith("x-"));
}

/** Whether writing `written` adds an issue at or under `anchor`, other than at
 *  or under a path written null for the author to fill. */
function introducesIssues(
  judge: WriteSiteJudge,
  written: Record<string, unknown>,
  anchor: string,
  before: () => ReadonlySet<string> | undefined,
  unfilled: readonly string[] = [],
): boolean {
  const after = judge.issues!(written);
  const known = before();
  if (!after || !known) return true;
  return after.some(
    (issue) =>
      isWithin(issue.path, anchor) &&
      !known.has(issueKey(issue)) &&
      !unfilled.some((path) => isWithin(issue.path, path)),
  );
}

function issueKey(issue: { path: string; message: string }): string {
  return `${issue.path}\0${issue.message}`;
}

function isWithin(path: string, anchor: string): boolean {
  return anchor === "" || path === anchor || path.startsWith(`${anchor}.`) || path.startsWith(`${anchor}[`);
}

/** A copy of `resource` with `value` at the position `tokens` name, every
 *  container on the way copied. */
function withValueAt(resource: Record<string, unknown>, tokens: readonly Token[], value: unknown): Record<string, unknown> {
  const set = (holder: unknown, at: number): unknown => {
    const token = tokens[at]!;
    const last = at === tokens.length - 1;
    if ("key" in token) {
      const copy = { ...(holder as Record<string, unknown>) };
      copy[token.key] = last ? value : set(copy[token.key], at + 1);
      return copy;
    }
    const copy = [...(holder as unknown[])];
    copy[token.index] = last ? value : set(copy[token.index], at + 1);
    return copy;
  };
  return set(resource, 0) as Record<string, unknown>;
}

/** The value `resource` holds at a concrete path, undefined where nothing is. */
export function writtenValueAt(resource: Record<string, unknown>, path: string): unknown {
  const tokens = parsePath(path);
  if (!tokens) return undefined;
  let value: unknown = resource;
  for (const token of tokens) {
    if ("key" in token) value = isRecord(value) ? value[token.key] : undefined;
    else value = Array.isArray(value) ? value[token.index] : undefined;
    if (value === undefined) return undefined;
  }
  return value;
}

/** `navigation.items[2].page` → its keys and indexes; undefined off the grammar. */
function parsePath(path: string): Token[] | undefined {
  return parseConcretePath(path)?.map((key) => (typeof key === "number" ? { index: key } : { key }));
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
