/**
 * Where a REGION of a declaration of the union stands at one witness — the
 * unit a relation site's key is normalized in, never its whole declaration.
 *
 * A region is named by its root: union keys (each choice transparent) or the
 * keys it is projected at. Locating it walks only the way to it: the options
 * taken on that way (what its existence rests on), the earlier list items
 * deciding its projected index, where it is written, and the `kind` of every
 * object on the way (what an inline declaration above it is judged by).
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import {
  isAlternatives,
  witnessDecider,
  type AlternativeOption,
  type ChoiceDecider,
  type ConditionedDeclaration,
  type ConditionedExpansion,
  type PlaceMapping,
  type World,
  worldText,
} from "./conditioned-expansion.js";
import { FALSE, TRUE, type Condition } from "./presence-condition.js";
import { isAtOrAbove } from "./relation-sites.js";
import { scopeMemberOf } from "./scope-members.js";
import { shallowMember } from "./shallow-member.js";
import { parseKeys } from "./template-expansion.js";

type Keys = readonly (string | number)[];

/** A region root of a declaration at one witness. */
export interface UnionPlace {
  /** Whether the root is there at the witness. */
  readonly present: boolean;
  /** The union node at the root, every choice on the way settled. */
  readonly node: unknown;
  readonly unionKeys: Keys;
  /** Its projected keys. */
  readonly at: Keys;
  /** Where it is written in the holder document. */
  readonly written: Keys;
  /** The options taken on the way, innermost last. */
  readonly options: readonly AlternativeOption[];
  /** The conjunction of their conditions: where the root exists. */
  readonly path: Condition;
  /** The conditions of the earlier list items deciding its projected index. */
  readonly position: Condition;
  /** {@link position} by the list step it decides: at each depth of
   *  {@link unionKeys} holding a list index — and, where the walk found no item
   *  at a projected index, at the depth it stopped — the earlier items' part. */
  readonly positions: ReadonlyMap<number, Condition>;
  /** The identity of every declaration on the way — the declaration itself at
   *  depth 0, an inline one or a scope member beneath — the root's own
   *  included, by depth: what it is normalized and judged as. */
  readonly identities: ReadonlyMap<number, { readonly kind: unknown; readonly metadata: unknown }>;
  /** What each object on the way holds beside the way, by depth, each member
   *  shallow ({@link shallowMember}): what a union branch on the way is
   *  selected by. */
  readonly enclosing: ReadonlyMap<number, Record<string, unknown>>;
  /** Every node on the way, its choices settled, by depth — the root's last,
   *  none where the root is not there. */
  readonly way: readonly unknown[];
}

export { shallowMember } from "./shallow-member.js";

/** The option of a choice the witness takes there. */
export function optionAt(union: ConditionedExpansion, value: unknown, witness: World): AlternativeOption | undefined {
  return optionBy(value, witnessDecider(union.space, witness));
}

/** The option of a choice `decide` takes. */
function optionBy(value: unknown, decide: ChoiceDecider): AlternativeOption | undefined {
  if (!isAlternatives(value)) return undefined;
  return value.options.find((option) => decide.taken(option));
}

/** The projected `kind` and `metadata` of an object of the union holding a
 *  `kind`. */
function identityOf(
  union: ConditionedExpansion,
  value: unknown,
  decide: ChoiceDecider,
): { kind: unknown; metadata: unknown } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind === undefined) return undefined;
  const project = (field: unknown) => union.projectBy(field, decide).value;
  return { kind: project(record.kind), metadata: record.metadata === undefined ? undefined : project(record.metadata) };
}

/** What was read of a union at one world: every key reading the same way down
 *  a declaration, or the same object on it, reads it once. */
class WorldPlaces {
  readonly projected = new PlaceMemo();
  readonly byUnion = new PlaceMemo();
  readonly identities = new WeakMap<object, { kind: unknown; metadata: unknown } | undefined>();
  readonly beside = new WeakMap<object, Map<string | number, Record<string, unknown>>>();
}

/** The places of each declaration by their keys — by the array naming them
 *  first, one naming a place again being mostly the same. */
class PlaceMemo {
  private readonly held = new WeakMap<ConditionedDeclaration, { readonly manifest: unknown; readonly byKeys: WeakMap<Keys, UnionPlace>; readonly byText: Map<string, UnionPlace> }>();

  read(declaration: ConditionedDeclaration, keys: Keys, walk: () => UnionPlace): UnionPlace {
    let known = this.held.get(declaration);
    if (known?.manifest !== declaration.manifest) {
      this.held.set(declaration, (known = { manifest: declaration.manifest, byKeys: new WeakMap(), byText: new Map() }));
    }
    const same = known.byKeys.get(keys);
    if (same) return same;
    const text = keysText(keys);
    let place = known.byText.get(text);
    if (!place) known.byText.set(text, (place = walk()));
    known.byKeys.set(keys, place);
    return place;
  }
}

const worldPlaces = new WeakMap<ConditionedExpansion, { readonly byWorld: WeakMap<World, WorldPlaces>; readonly byText: Map<string, WorldPlaces> }>();
function placesAt(union: ConditionedExpansion, witness: World): WorldPlaces {
  let worlds = worldPlaces.get(union);
  if (!worlds) worldPlaces.set(union, (worlds = { byWorld: new WeakMap(), byText: new Map() }));
  let places = worlds.byWorld.get(witness);
  if (places) return places;
  const text = worldText(witness);
  places = worlds.byText.get(text);
  if (!places) worlds.byText.set(text, (places = new WorldPlaces()));
  worlds.byWorld.set(witness, places);
  return places;
}

const keysTexts = new WeakMap<Keys, string>();
/** The text of `keys`, written once per array. */
export function keysText(keys: Keys): string {
  let text = keysTexts.get(keys);
  if (text === undefined) keysTexts.set(keys, (text = JSON.stringify(keys)));
  return text;
}

/**
 * Walk to a region root, by union keys (`byUnion`) or by projected keys, each
 * choice on the way decided by `decide`. The last key's node is left as the
 * union holds it beneath the choices settled on the way. What the way passes
 * beside — the identities and the enclosing members — is read when asked for,
 * once per object in `places`.
 */
function walkTo(
  union: ConditionedExpansion,
  declaration: ConditionedDeclaration,
  keys: Keys,
  decide: ChoiceDecider,
  byUnion: boolean,
  places: Pick<WorldPlaces, "identities" | "beside"> = new WorldPlaces(),
): UnionPlace {
  const { space } = union;
  let node: unknown = declaration.manifest;
  let written: Keys = declaration.at;
  // Beneath an exact option every place is written at the option itself.
  let exact = false;
  let path = declaration.condition;
  let position = TRUE;
  const positions = new Map<number, Condition>();
  const options: AlternativeOption[] = [];
  const unionKeys: (string | number)[] = [];
  const at: (string | number)[] = [];
  /** Every node on the way, its choices settled, by depth — the root's last. */
  const way: unknown[] = [];
  const found = (present: boolean) => {
    let identities: Map<number, { kind: unknown; metadata: unknown }> | undefined;
    let enclosing: Map<number, Record<string, unknown>> | undefined;
    return {
      present,
      node: present ? node : undefined,
      unionKeys,
      at,
      written,
      options,
      path,
      position,
      positions,
      way,
      get identities() {
        if (identities) return identities;
        identities = new Map();
        for (const [depth, passed] of way.entries()) {
          if (!passed || typeof passed !== "object" || Array.isArray(passed)) continue;
          if (!places.identities.has(passed)) places.identities.set(passed, identityOf(union, passed, decide));
          const identity = places.identities.get(passed);
          if (identity) identities.set(depth, identity);
        }
        return identities;
      },
      get enclosing() {
        if (enclosing) return enclosing;
        enclosing = new Map();
        for (const [depth, passed] of way.entries()) {
          // The root itself, and a node the way does not go on from, encloses nothing.
          if (depth >= keys.length || passed === null || typeof passed !== "object" || Array.isArray(passed)) continue;
          let byKey = places.beside.get(passed);
          if (!byKey) places.beside.set(passed, (byKey = new Map()));
          const key = keys[depth]!;
          let members = byKey.get(key);
          if (!members) byKey.set(key, (members = besideTheWay(passed, key)));
          enclosing.set(depth, members);
        }
        return enclosing;
      },
    };
  };
  const absent = () => found(false);
  /** The members of `object` beside `key`, each settled as the way is decided
   *  and shallow. */
  const besideTheWay = (object: object, key: string | number): Record<string, unknown> => {
    const members: Record<string, unknown> = {};
    for (const [member, field] of Object.entries(object)) {
      if (member === String(key)) continue;
      let value = field;
      let present = true;
      while (isAlternatives(value)) {
        const option = optionBy(value, decide);
        if (!option?.present) {
          present = false;
          break;
        }
        value = option.value;
      }
      if (present) members[member] = shallowMember(value);
    }
    return members;
  };
  /** Settle the choices at `node`; false where the place is not there. */
  const settle = (): boolean => {
    while (isAlternatives(node)) {
      const option = optionBy(node, decide);
      if (!option) return false;
      options.push(option);
      path = space.and(path, option.condition);
      if (!option.present) return false;
      if (!exact) written = option.at;
      if (option.exact) exact = true;
      node = option.value;
    }
    return true;
  };
  for (const key of keys) {
    if (!settle()) return absent();
    way.push(node);
    if (Array.isArray(node) && typeof key === "number") {
      let index: number | undefined;
      let projected = 0;
      let step = TRUE;
      if (byUnion) {
        index = key;
        for (let i = 0; i < key; i++) {
          let item: unknown = node[i];
          let present = true;
          while (isAlternatives(item)) {
            const option = optionBy(item, decide);
            step = space.and(step, option?.condition ?? FALSE);
            present = !!option?.present;
            if (!present) break;
            item = option!.value;
          }
          if (present) projected++;
        }
      } else {
        for (let i = 0; i < node.length; i++) {
          let item: unknown = node[i];
          let present = true;
          let held = TRUE;
          while (isAlternatives(item)) {
            const option = optionBy(item, decide);
            held = space.and(held, option?.condition ?? FALSE);
            present = !!option?.present;
            if (!present) break;
            item = option!.value;
          }
          if (projected === key && present) {
            index = i;
            break;
          }
          step = space.and(step, held);
          if (present) projected++;
        }
      }
      position = space.and(position, step);
      positions.set(unionKeys.length, step);
      if (index === undefined) return absent();
      if (index >= node.length) return absent();
      unionKeys.push(index);
      at.push(byUnion ? projected : key);
      if (!exact) written = [...written, index];
      node = node[index];
      continue;
    }
    if (node === null || typeof node !== "object" || Array.isArray(node)) return absent();
    const next = (node as Record<string, unknown>)[key as string];
    if (next === undefined) return absent();
    unionKeys.push(key);
    at.push(key);
    if (!exact) written = [...written, key];
    node = next;
  }
  if (!settle()) return absent();
  way.push(node);
  return found(true);
}

/** The scope fields read of each identity a place holds, by their reader. */
const scopeFieldsRead = new WeakMap<object, WeakMap<object, readonly string[]>>();

/**
 * The scope fields declared on the way to a region root — the declaration's
 * own, and each declaration's on the way down to the root itself — by
 * projected keys: whose members normalizing the region reads beside it, since
 * an inline declaration extraction draws out joins its holder's scope and a
 * `!ref` in a scope's region names the scope's members first.
 */
export function scopePlacesOf(
  place: Pick<UnionPlace, "at" | "identities">,
  scopeFields: (holder: { readonly kind: unknown; readonly metadata: unknown }) => readonly string[],
): Keys[] {
  const out: Keys[] = [];
  let fieldsOf = scopeFieldsRead.get(scopeFields);
  if (!fieldsOf) scopeFieldsRead.set(scopeFields, (fieldsOf = new WeakMap()));
  for (const [depth, holder] of place.identities) {
    let fields = fieldsOf.get(holder);
    if (!fields) fieldsOf.set(holder, (fields = scopeFields(holder)));
    for (const field of fields) out.push([...place.at.slice(0, depth), field]);
  }
  return out;
}

/**
 * The members of the scopes declared on the way to the region roots `roots`
 * that a region holds as their identities: each member present at the witness
 * that no root is at, above or beneath — a member on the way to a root is held
 * as the way, one a root lies in as that root holds it. A scope a root holds is
 * that root's.
 */
export function scopeMemberPlaces(
  union: ConditionedExpansion,
  declaration: ConditionedDeclaration,
  roots: readonly Pick<UnionPlace, "at" | "identities">[],
  witness: World,
  scopeFields: (holder: { readonly kind: unknown; readonly metadata: unknown }) => readonly string[],
): UnionPlace[] {
  const out: UnionPlace[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    for (const keys of scopePlacesOf(root, scopeFields)) {
      if (roots.some((other) => isAtOrAbove(other.at, keys))) continue;
      const scope = placeByProjectedKeys(union, declaration, keys, witness);
      if (!scope.present || !Array.isArray(scope.node)) continue;
      for (let i = 0; i < scope.node.length; i++) {
        const member = placeByUnionKeys(union, declaration, [...scope.unionKeys, i], witness);
        if (!member.present) continue;
        if (roots.some((other) => isAtOrAbove(member.at, other.at) || isAtOrAbove(other.at, member.at))) continue;
        const text = JSON.stringify(member.unionKeys);
        if (seen.has(text)) continue;
        seen.add(text);
        out.push(member);
      }
    }
  }
  return out;
}

/** What a region holds of a scope member it holds as its identity: its
 *  `kind` and `metadata` as the witness projects them, with where each of
 *  their positions is written. */
export function memberIdentity(
  union: ConditionedExpansion,
  member: UnionPlace,
  witness: World,
): { readonly value: Record<string, unknown>; readonly mappings: PlaceMapping[] } {
  const value: Record<string, unknown> = {};
  const mappings: PlaceMapping[] = [];
  const node = member.node as Record<string, unknown> | null;
  for (const field of ["kind", "metadata"]) {
    const written = node && typeof node === "object" ? node[field] : undefined;
    if (written === undefined) continue;
    const projected = union.project(written, witness.assignment, witness.forcing);
    if (!projected.present) continue;
    value[field] = projected.value;
    mappings.push(...projected.places.mappings.map((m) => ({ ...m, from: [field, ...m.from] })));
  }
  return { value, mappings };
}

/** The region whose root is at `unionKeys` of `declaration`, at `witness`. */
export function placeByUnionKeys(
  union: ConditionedExpansion,
  declaration: ConditionedDeclaration,
  unionKeys: Keys,
  witness: World,
): UnionPlace {
  const places = placesAt(union, witness);
  return places.byUnion.read(declaration, unionKeys, () => walkTo(union, declaration, unionKeys, witnessDecider(union.space, witness), true, places));
}

/** Where the place at `unionKeys` of `declaration` is projected and written,
 *  each choice on the way and each list item before it decided by `decide` —
 *  nothing beside the way read. */
export function placeByUnionKeysBy(
  union: ConditionedExpansion,
  declaration: ConditionedDeclaration,
  unionKeys: Keys,
  decide: ChoiceDecider,
): UnionPlace {
  return walkTo(union, declaration, unionKeys, decide, true);
}

/** The region whose root is projected at `keys` of `declaration`, at `witness`. */
export function placeByProjectedKeys(
  union: ConditionedExpansion,
  declaration: ConditionedDeclaration,
  keys: Keys,
  witness: World,
): UnionPlace {
  const places = placesAt(union, witness);
  return places.projected.read(declaration, keys, () => walkTo(union, declaration, keys, witnessDecider(union.space, witness), false, places));
}

/** The regions no other region holds: one beneath another, or written twice,
 *  is the other's. */
function heldRegions<T extends { readonly place: Pick<UnionPlace, "at"> }>(regions: readonly T[]): T[] {
  interface Step {
    readonly beneath: Map<string, Step>;
    /** Whether a region is rooted here. */
    root: boolean;
  }
  const top: Step = { beneath: new Map(), root: false };
  const stepTo = (at: Step, key: string | number): Step => {
    let next = at.beneath.get(String(key));
    if (!next) at.beneath.set(String(key), (next = { beneath: new Map(), root: false }));
    return next;
  };
  // The first of the regions written twice.
  const first = regions.filter(({ place }) => {
    const step = place.at.reduce(stepTo, top);
    if (step.root) return false;
    return (step.root = true);
  });
  return first.filter(({ place }) => {
    let step = top;
    for (const key of place.at) {
      if (step.root) return false;
      step = step.beneath.get(String(key))!;
    }
    return true;
  });
}

/**
 * A manifest holding only some regions: the declaration's `kind` and
 * `metadata`, the way to each region's root (each declaration on it keeping
 * its `kind` and `metadata`, a list holding a region at its projected index
 * alone) and each region's content. A region beneath another is held by it.
 */
export function regionSkeleton(
  identity: { kind: unknown; metadata: unknown },
  regions: readonly {
    readonly place: Pick<UnionPlace, "at" | "identities"> & { readonly enclosing?: UnionPlace["enclosing"] };
    readonly content: unknown;
  }[],
): ResourceManifest {
  const whole = regions.find((region) => region.place.at.length === 0);
  if (whole) return whole.content as ResourceManifest;
  const root: Record<string, unknown> = { kind: identity.kind, metadata: identity.metadata };
  const beside = (holder: Record<string | number, unknown>, members: Record<string, unknown> | undefined) => {
    for (const [member, value] of Object.entries(members ?? {})) if (!(member in holder)) holder[member] = value;
  };
  for (const { place, content } of heldRegions(regions)) {
    let holder: Record<string | number, unknown> = root;
    beside(root, place.enclosing?.get(0));
    place.at.forEach((key, depth) => {
      if (depth === place.at.length - 1) {
        holder[key as string] = content;
        return;
      }
      const nextKey = place.at[depth + 1]!;
      let next = holder[key as string] as Record<string | number, unknown> | undefined;
      if (next === undefined || next === null || typeof next !== "object" || isEmptyPlaceholder(next)) {
        next = typeof nextKey === "number" ? ([] as unknown as Record<number, unknown>) : {};
        const declared = place.identities.get(depth + 1);
        if (declared && typeof nextKey !== "number") {
          next.kind = declared.kind;
          if (declared.metadata !== undefined) next.metadata = declared.metadata;
        }
        holder[key as string] = next;
      }
      if (typeof nextKey !== "number") beside(next, place.enclosing?.get(depth + 1));
      holder = next;
    });
  }
  return root as ResourceManifest;
}

/** A shallow member standing for an object or list of the way. */
function isEmptyPlaceholder(value: object): boolean {
  return Array.isArray(value) ? value.length === 0 : Object.keys(value).length === 0;
}

/** The mappings moving the projected positions of some regions to where they
 *  are written: their declaration's root mapping, each region's own root, and
 *  those inside each. */
export function regionMappings(
  declarationRoot: readonly PlaceMapping[],
  regions: readonly {
    readonly place: Pick<UnionPlace, "at" | "written"> & { readonly options?: readonly AlternativeOption[] };
    readonly inner: readonly PlaceMapping[];
  }[],
): PlaceMapping[] {
  const whole = regions.find((region) => region.place.at.length === 0);
  if (whole) return [...declarationRoot, ...whole.inner];
  const out: PlaceMapping[] = [...declarationRoot];
  for (const { place, inner } of heldRegions(regions)) {
    const root = regionRootMapping(place);
    if (root.exact) {
      out.push(root);
      continue;
    }
    out.push(root, ...inner.map((m) => ({ ...m, from: [...place.at, ...m.from] })));
  }
  return out;
}

/** How a place of a projection is written: where its union walk wrote it. A
 *  place inside a value written in another declaration is written at that
 *  value itself, whatever it holds. The one rule a region's root and a body
 *  view's place share, since a view's options stand where the lifted body
 *  wrote them (entry and branch keys included) and the projection moves none. */
function regionRootMapping(place: Pick<UnionPlace, "at" | "written"> & { readonly options?: readonly AlternativeOption[] }): PlaceMapping {
  return place.options?.some((option) => option.exact)
    ? { from: place.at, to: place.written, exact: true }
    : { from: place.at, to: place.written };
}

/** The value at `keys` beneath `root`. */
export function valueAtKeys(root: unknown, keys: Keys): unknown {
  let node = root;
  for (const key of keys) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[key as string];
  }
  return node;
}

/**
 * Where each manifest a normalization produced stands in the declaration it
 * was produced from, by projected keys: the declaration's own at the root,
 * what extraction drew out at its place in its parent — even where it joined a
 * scope beside its parent — and a scope member at its place in its holder's
 * scope. A manifest whose place cannot be traced is
 * left out.
 */
export function positionsOf(manifests: readonly ResourceManifest[]): Map<ResourceManifest, Keys> {
  const out = new Map<ResourceManifest, Keys>();
  if (manifests.length === 0) return out;
  out.set(manifests[0]!, []);
  let grown = true;
  while (grown) {
    grown = false;
    for (const m of manifests) {
      if (out.has(m)) continue;
      const origin = (m.metadata as { xTeloOrigin?: { parentKind?: string; parentName?: string; pathFromParent?: string; keysFromParent?: Keys } })
        ?.xTeloOrigin;
      // A member the union drew into its holder's scope names no parent: it
      // stands where the scope holds it.
      if (origin?.parentName !== undefined) {
        const parent = manifests.find((p) => out.has(p) && p.metadata?.name === origin.parentName && p.kind === origin.parentKind);
        if (!parent) continue;
        out.set(m, [...out.get(parent)!, ...(origin.keysFromParent ?? parseKeys(origin.pathFromParent ?? ""))]);
        grown = true;
        continue;
      }
      const member = scopeMemberOf(m);
      if (!member) continue;
      const holder = out.get(member.holder);
      if (!holder) continue;
      out.set(m, [...holder, ...member.scope.keys, member.scope.declarations.indexOf(member.declaration)]);
      grown = true;
    }
  }
  return out;
}

/** The manifest of a normalization holding the place at `keys` of its
 *  declaration — the deepest standing at or above it — and the place's keys in
 *  it. */
export function manifestHolding(
  positions: ReadonlyMap<ResourceManifest, Keys>,
  keys: Keys,
): { manifest: ResourceManifest; keys: Keys } | undefined {
  let best: { manifest: ResourceManifest; keys: Keys } | undefined;
  let depth = -1;
  for (const [manifest, at] of positions) {
    if (!isAtOrAbove(at, keys) || at.length <= depth) continue;
    depth = at.length;
    best = { manifest, keys: keys.slice(at.length) };
  }
  return best;
}

/**
 * A value of the union with the content of every option it holds kept, for a
 * walk that FINDS places — never one that judges them: a choice between
 * objects is the union of its options (`anyOf`), a choice among other values
 * expands the object holding it into one variant per option, and a choice in a
 * list contributes every option as an item. Each option's content is reached
 * by some variant; no variant is a configuration's.
 */
export function everyOptionOf(value: unknown): unknown {
  if (isAlternatives(value)) {
    const present = value.options.filter((option) => option.present).map((option) => everyOptionOf(option.value));
    return present.length === 1 ? present[0] : { anyOf: present };
  }
  if (value === null || typeof value !== "object" || (value as { __compiled?: unknown }).__compiled) return value;
  if (Array.isArray(value)) {
    return value.flatMap((item) =>
      isAlternatives(item)
        ? item.options.filter((option) => option.present).map((option) => everyOptionOf(option.value))
        : [everyOptionOf(item)],
    );
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return value;
  const fixed: Record<string, unknown> = {};
  const scalarChoices: [string, readonly AlternativeOption[]][] = [];
  for (const [key, field] of Object.entries(value)) {
    if (!isAlternatives(field)) {
      fixed[key] = everyOptionOf(field);
      continue;
    }
    const present = field.options.filter((option) => option.present);
    if (present.length > 0 && present.every((option) => isPlainRecord(option.value))) {
      fixed[key] = everyOptionOf(field);
      continue;
    }
    scalarChoices.push([key, field.options]);
  }
  if (scalarChoices.length === 0) return fixed;
  const variants: Record<string, unknown>[] = [];
  for (const [key, options] of scalarChoices) {
    for (const option of options) {
      variants.push(option.present ? { ...fixed, [key]: everyOptionOf(option.value) } : fixed);
    }
  }
  return variants.length === 1 ? variants[0] : { anyOf: variants };
}

function isPlainRecord(value: unknown): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

