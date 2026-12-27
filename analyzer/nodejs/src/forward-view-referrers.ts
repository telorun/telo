/**
 * The forward views of the union that reference a declaration: a view
 * references what its upstream references at a place the view forwards, so a
 * referrer's views are found through the referrer — the declaration of the
 * union writing the reference, or one written inline in it — and the places
 * each view holds what its upstream wrote. Read as written in the union: the
 * key solver classes a referrers read by it, and a key's door answers the
 * views among a declaration's referrers by it, so both read one rule.
 *
 * Browser-safe.
 */
import { EVERYWHERE, isAlternatives, takenAt, worldText, type AlternativeOption, type ConditionedDeclaration, type ConditionedExpansion, type ConditionedView, type Holding, type World } from "./conditioned-expansion.js";
import { isTaggedSentinel } from "@telorun/templating";
import { reachesCall } from "./entry-call.js";
import { isExtractedWhere, type NestedPlaces } from "./own-check-sites.js";
import { TRUE, type Condition } from "./presence-condition.js";
import { placeByProjectedKeys, placeByUnionKeys, type UnionPlace } from "./region-part.js";
import { isAtOrAbove } from "./relation-sites.js";
import { isResolvedReference } from "./resolved-reference.js";
import { parseKeys, pathText } from "./template-expansion.js";
import { formatPath, linksWhere, movedWith, upstreamPathOf } from "./template-forward.js";

type Keys = readonly (string | number)[];

/** A place a view holds a value its upstream wrote. */
interface ForwardedPlace {
  /** The view's union keys of the value. */
  readonly unionKeys: Keys;
  /** Where the upstream's holder document writes it. */
  readonly written: Keys;
  /** The options on the way to it. */
  readonly options: readonly AlternativeOption[];
}

/** Whether `holding` holds at `witness`. */
const heldAt = ({ space }: ConditionedExpansion, { condition, path }: Holding, witness: World): boolean =>
  takenAt(space, condition, path, witness.assignment, witness.forcing);

/** Whether every option of `options` is taken at `witness`. */
const taken = ({ space }: ConditionedExpansion, options: readonly AlternativeOption[], witness: World): boolean =>
  options.every((option) => takenAt(space, option.condition, option.path, witness.assignment, witness.forcing));

const forwardedPlaces = new WeakMap<ConditionedView, readonly ForwardedPlace[]>();

/** Each value `view` holds that its upstream wrote — never one taken across a
 *  reference, which another declaration wrote. */
function forwardedIn(view: ConditionedView): readonly ForwardedPlace[] {
  let found = forwardedPlaces.get(view);
  if (found) return found;
  const out: ForwardedPlace[] = [];
  const visit = (value: unknown, keys: Keys, options: readonly AlternativeOption[]): void => {
    if (isAlternatives(value)) {
      for (const option of value.options) {
        if (!option.present) continue;
        const on = [...options, option];
        if (option.moved && !option.exact) out.push({ unionKeys: keys, written: option.at, options: on });
        visit(option.value, keys, on);
      }
      return;
    }
    if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return;
    if (Array.isArray(value)) value.forEach((item, i) => visit(item, [...keys, i], options));
    else for (const [key, field] of Object.entries(value)) visit(field, [...keys, key], options);
  };
  visit(view.manifest, [], []);
  forwardedPlaces.set(view, (found = out));
  return found;
}

/** Whether `view` holds `declaration`, written inline in a value its consumer
 *  forwards into it. */
export function forwardsDeclaration(view: ConditionedView, declaration: ConditionedDeclaration): boolean {
  const writer = declaration.declaredIn;
  if (!writer || writer !== (view.consumer.declaredIn ?? view.consumer)) return false;
  return forwardedIn(view).some((place) => isAtOrAbove(place.written, declaration.at));
}

/** Where a view holds what its upstream writes, by union keys of each. */
const linkedPlaces = new WeakMap<ConditionedView, readonly LinkedPlace[]>();

interface LinkedPlace {
  readonly at: Keys;
  readonly from: Keys;
  readonly holding: Holding;
}

/** The places `view` holds a value its upstream holds, each where it does —
 *  never one read on across a reference, which another declaration holds. */
function forwardedPlacesOf(view: ConditionedView): readonly LinkedPlace[] {
  let found = linkedPlaces.get(view);
  if (!found) {
    found = view.links.filter((link) => !link.crossed).map((link) => ({ at: parseKeys(link.at), from: parseKeys(link.from), holding: link.holding ?? EVERYWHERE }));
    linkedPlaces.set(view, found);
  }
  return found;
}

/** Each union's views holding a reference to a view, by the name it names. */
const aimedByName = new WeakMap<ConditionedExpansion, Map<string, { readonly view: ConditionedView; readonly aimed: AimedPlace[] }[]>>();

/** A place holding a reference, and the options on the way to it. */
interface AimedPlace {
  readonly unionKeys: Keys;
  readonly options: readonly AlternativeOption[];
}

function aimedReferences(union: ConditionedExpansion): ReadonlyMap<string, readonly { readonly view: ConditionedView; readonly aimed: readonly AimedPlace[] }[]> {
  let index = aimedByName.get(union);
  if (index) return index;
  index = new Map();
  const names = new Set(union.views.map((view) => view.manifest.metadata?.name));
  for (const view of union.views) {
    const held = new Map<string, AimedPlace[]>();
    const visit = (value: unknown, unionKeys: Keys, options: readonly AlternativeOption[]): void => {
      if (isAlternatives(value)) {
        for (const option of value.options) if (option.present) visit(option.value, unionKeys, [...options, option]);
        return;
      }
      if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return;
      if (isResolvedReference(value)) {
        if (!names.has(value.name)) return;
        const known = held.get(value.name);
        if (known) known.push({ unionKeys, options });
        else held.set(value.name, [{ unionKeys, options }]);
        return;
      }
      if (Array.isArray(value)) value.forEach((item, i) => visit(item, [...unionKeys, i], options));
      else for (const [key, field] of Object.entries(value)) visit(field, [...unionKeys, key], options);
    };
    visit(view.manifest, [], []);
    for (const [name, aimed] of held) {
      const list = index.get(name);
      if (list) list.push({ view, aimed });
      else index.set(name, [{ view, aimed }]);
    }
  }
  aimedByName.set(union, index);
  return index;
}

/** Each union's views by the declaration they forward from, or one of whose
 *  inline declarations they forward from, in the union's order. */
const viewsByDeclaration = new WeakMap<ConditionedExpansion, Map<ConditionedDeclaration, ConditionedView[]>>();

function viewsOf(union: ConditionedExpansion, target: ConditionedDeclaration): readonly ConditionedView[] {
  let index = viewsByDeclaration.get(union);
  if (!index) {
    index = new Map();
    const add = (declaration: ConditionedDeclaration | undefined, view: ConditionedView) => {
      if (!declaration) return;
      const list = index!.get(declaration);
      if (list) list.push(view);
      else index!.set(declaration, [view]);
    };
    for (const view of union.views) {
      add(view.upstream, view);
      if (view.upstream.declaredIn !== view.upstream) add(view.upstream.declaredIn, view);
    }
    viewsByDeclaration.set(union, index);
  }
  return index.get(target) ?? [];
}

/** A declaration referencing the one asked about: the declaration of the union
 *  it is — or, `within` it, the one written inline there — and the places of
 *  its references, by projected keys of `target`. */
export interface ReferringPlace {
  readonly target: ConditionedDeclaration;
  readonly within: Keys;
  readonly slots: readonly Keys[];
}

/** A place of a view, by union keys, and whether the witness takes the options
 *  a carried reference stands behind there. */
interface CarriedPlace {
  readonly unionKeys: Keys;
  readonly there: boolean;
}

/** What a forward view answers of a reference it may carry forward. */
export type CarryingView =
  | { readonly view: ConditionedView; readonly referring: readonly ReferringPlace[]; readonly absent: readonly { readonly unionKeys: Keys; readonly place: UnionPlace }[] }
  /** One the witness does not declare. */
  | { readonly view: ConditionedView; readonly undeclared: true };

/**
 * THE RELATION BETWEEN A DECLARATION AND WHAT REFERENCES IT THROUGH WHAT IS
 * WRITTEN INLINE AND WHAT IS FORWARDED: the one reader of it. The key solver
 * classes a referrers read by it and a key's door answers a request by it, so
 * the places a key covers are the places its judgement is answered from. Each
 * answer names the innermost declaration a slot stands in — one a body or a
 * `base:` mapping writes inline included — as normalization draws it out.
 */
export class UnionReferrers {
  private readonly nested = new Map<ConditionedDeclaration, NestedPlaces>();
  /** The depths at which the way to a place passes a declaration drawn out. */
  private readonly drawn = new WeakMap<UnionPlace, readonly number[]>();

  constructor(
    private readonly union: ConditionedExpansion,
    private readonly enumerate: (declaration: ConditionedDeclaration) => NestedPlaces,
  ) {}

  /** How the objects written beneath `declaration` are judged, read once. */
  nestedPlacesOf(declaration: ConditionedDeclaration): NestedPlaces {
    let known = this.nested.get(declaration);
    if (!known) this.nested.set(declaration, (known = this.enumerate(declaration)));
    return known;
  }

  private drawnOn(declaration: ConditionedDeclaration, keys: Keys, witness: World): readonly number[] {
    const place = placeByProjectedKeys(this.union, declaration, keys, witness);
    let found = this.drawn.get(place);
    if (!found) {
      const nested = this.nestedPlacesOf(declaration);
      const { space } = this.union;
      found = place.way.flatMap((node, depth) =>
        depth > 0 &&
        node !== null &&
        typeof node === "object" &&
        isExtractedWhere(nested.of(node), (condition) => space.holds(condition, witness.assignment))
          ? [depth]
          : [],
      );
      this.drawn.set(place, found);
    }
    return found;
  }

  /** Whether the object at projected `keys` of `declaration` is a declaration
   *  normalization draws out of it at `witness`. */
  isDrawnOut(declaration: ConditionedDeclaration, keys: Keys, witness: World): boolean {
    return keys.length > 0 && this.drawnOn(declaration, keys, witness).includes(keys.length);
  }

  /** The projected keys of the declaration the place at `keys` stands in: the
   *  nearest one drawn out above it, or `declaration` itself. */
  enclosing(declaration: ConditionedDeclaration, keys: Keys, witness: World): Keys {
    const above = this.drawnOn(declaration, keys, witness).filter((depth) => depth < keys.length);
    return keys.slice(0, above.at(-1) ?? 0);
  }

  /** The projected keys of the declaration standing at `keys` — one drawn out
   *  there — or, where none is, of the one they stand in. */
  holding(declaration: ConditionedDeclaration, keys: Keys, witness: World): Keys {
    return this.isDrawnOut(declaration, keys, witness) ? keys : this.enclosing(declaration, keys, witness);
  }

  /**
   * The views of the referrer at `within` (projected keys) of `target` — the
   * declaration itself, or one written inline in it — carrying forward the
   * references it holds at `slots` (projected keys of `target`), at `witness`:
   * each view built from the referrer that holds what one of its places
   * forwards, at or above a slot. A referrer its consumer wrote into a view is
   * the consumer's own there too, and its views are built from it where the
   * consumer writes it.
   */
  viewsCarrying(target: ConditionedDeclaration, within: Keys, slots: readonly Keys[], witness: World): CarryingView[] {
    const { union } = this;
    if (this.holdsConsumersOwn(target, within, witness)) {
      const { consumer } = target as ConditionedView;
      const writer = consumer.declaredIn ?? consumer;
      const inWriter = (keys: Keys) => projectedAt(union, writer, placeByProjectedKeys(union, target, keys, witness).written, witness);
      const own = inWriter(within);
      if (!own) return [];
      return this.viewsCarrying(writer, own, slots.flatMap((slot) => { const at = inWriter(slot); return at ? [at] : []; }), witness);
    }
    const views = this.viewsBuiltFrom(target, within, witness);
    if (views.length === 0) return [];
    const owner = placeByProjectedKeys(union, target, within, witness).unionKeys;
    const written = slots.map((keys) => placeByProjectedKeys(union, target, keys, witness).unionKeys.slice(owner.length));
    const out: CarryingView[] = [];
    for (const view of views) {
      const carried: CarriedPlace[] = [];
      for (const { at: to, from, holding } of forwardedPlacesOf(view)) {
        const there = heldAt(union, holding, witness);
        for (const slot of written) if (isAtOrAbove(from, slot)) carried.push({ unionKeys: [...to, ...slot.slice(from.length)], there });
      }
      if (carried.length > 0) out.push(this.carrying(view, carried, witness));
    }
    return out;
  }

  /** The views of `target`, or of a declaration written inline in it, built from
   *  the one at `within` (projected keys) at `witness`. */
  private viewsBuiltFrom(target: ConditionedDeclaration, within: Keys, witness: World): readonly ConditionedView[] {
    let byWorld = this.builtFrom.get(target);
    if (!byWorld) this.builtFrom.set(target, (byWorld = new Map()));
    const world = worldText(witness);
    let byPlace = byWorld.get(world);
    if (!byPlace) {
      byWorld.set(world, (byPlace = new Map()));
      for (const view of viewsOf(this.union, target)) {
        const at = view.upstream === target ? [] : projectedAt(this.union, target, view.upstream.at, witness);
        if (!at) continue;
        const list = byPlace.get(pathText(at));
        if (list) list.push(view);
        else byPlace.set(pathText(at), [view]);
      }
    }
    return byPlace.get(pathText(within)) ?? [];
  }

  private readonly builtFrom = new Map<ConditionedDeclaration, Map<string, Map<string, ConditionedView[]>>>();

  /** The views holding a reference a body or a `base:` mapping aimed at `view`,
   *  one of its siblings written there: `view`'s referrers beside those of the
   *  consumer it stands for. */
  viewsAimedAt(view: ConditionedDeclaration, witness: World): CarryingView[] {
    const name = view.manifest.metadata?.name;
    if (!isView(view) || typeof name !== "string") return [];
    return (aimedReferences(this.union).get(name) ?? []).map(({ view: holder, aimed }) =>
      this.carrying(holder, aimed.map(({ unionKeys, options }) => ({ unionKeys, there: taken(this.union, options, witness) })), witness),
    );
  }

  /** Whether anything ever calls `view` at `witness` ({@link reachesCall}), and
   *  the condition it is that. */
  isCalled(view: ConditionedView, witness: World): { readonly called: boolean; readonly condition: Condition } {
    const { union } = this;
    const { space } = union;
    const known = witness.forcing === undefined ? this.called.get(view)?.find(({ condition }) => space.holds(condition, witness.assignment)) : undefined;
    if (known) return known;
    let condition: Condition = TRUE;
    const holds = (holding: Holding): boolean => {
      const held = heldAt(union, holding, witness);
      condition = space.and(condition, held ? holding.condition : space.not(holding.condition));
      return held;
    };
    const called = reachesCall<ConditionedView>(view, (each) => {
      if (!each.invoked) return "called";
      const dispatched = each.dispatches.some(({ holding }) => holds(holding)) || (each.call !== undefined && !each.call.dispatches);
      if (dispatched && !isView(each.upstream)) return "called";
      const callers = dispatched ? [each.upstream as ConditionedView] : [];
      for (const { view: holder, aimed } of aimedReferences(union).get(each.manifest.metadata!.name as string) ?? []) {
        if (holds(holder) && aimed.some(({ options }) => options.every(holds))) callers.push(holder);
      }
      return callers;
    });
    const found = { called, condition };
    if (witness.forcing === undefined) this.called.set(view, [...(this.called.get(view) ?? []), found]);
    return found;
  }

  private readonly called = new Map<ConditionedView, { readonly called: boolean; readonly condition: Condition }[]>();

  /** What `view` answers of the references it holds at `carried` (union keys). */
  private carrying(view: ConditionedView, carried: readonly CarriedPlace[], witness: World): CarryingView {
    const { union } = this;
    if (!takenAt(union.space, view.condition, view.path, witness.assignment, witness.forcing)) return { view, undeclared: true };
    const absent: { unionKeys: Keys; place: UnionPlace }[] = [];
    const slots: Keys[] = [];
    for (const { unionKeys, there } of carried) {
      const place = placeByUnionKeys(union, view, unionKeys, witness);
      if (!there || !place.present) {
        absent.push({ unionKeys, place });
        continue;
      }
      slots.push(place.at);
    }
    return { view, referring: this.referringAt(view, slots, witness), absent };
  }

  /** Whether the declaration at projected `within` of a view is one its consumer
   *  wrote, held there with the value holding it: the consumer's own document
   *  declares it, and what it references is that one's to say. */
  holdsConsumersOwn(view: ConditionedDeclaration, within: Keys, witness: World): boolean {
    if (!isView(view) || within.length === 0) return false;
    const { unionKeys } = placeByProjectedKeys(this.union, view, within, witness);
    return forwardedPlacesOf(view).some(({ at, holding }) => isAtOrAbove(at, unionKeys) && heldAt(this.union, holding, witness));
  }

  /** The declarations the references at `slots` (projected keys of `target`)
   *  stand in, each with its own. */
  referringAt(target: ConditionedDeclaration, slots: readonly Keys[], witness: World): ReferringPlace[] {
    const out = new Map<string, { target: ConditionedDeclaration; within: Keys; slots: Keys[] }>();
    for (const slot of slots) {
      const within = this.enclosing(target, slot, witness);
      const known = out.get(pathText(within));
      if (known) known.slots.push(slot);
      else out.set(pathText(within), { target, within, slots: [slot] });
    }
    return [...out.values()];
  }

  /**
   * Where a consumer writes the declaration `view` holds inline at `inline`
   * (projected keys) of the one at `within` of it, at `witness`: the slot of the
   * root consumer's declaration, or undefined for one the body wrote, or one
   * moved there with the declaration holding it.
   */
  consumerSlot(view: ConditionedDeclaration, within: Keys, inline: Keys, witness: World): ReferringPlace | undefined {
    if (!isView(view)) return undefined;
    const { union } = this;
    const held = placeByProjectedKeys(union, view, inline, witness);
    if (!held.present) return undefined;
    const holder = within.length === 0 ? undefined : placeByProjectedKeys(union, view, within, witness).unionKeys;
    const forwarded = forwardedIn(view).some(
      (place) =>
        isAtOrAbove(place.unionKeys, held.unionKeys) && !(holder && isAtOrAbove(place.unionKeys, holder)) && taken(union, place.options, witness),
    );
    if (!forwarded) return undefined;
    const target = view.consumer.declaredIn ?? view.consumer;
    const slot = projectedAt(union, target, held.written, witness);
    return slot && { target, within: this.enclosing(target, slot, witness), slots: [slot] };
  }

  /**
   * Where the declaration `view` was built from writes the value the view holds
   * at `keys` (projected), at `witness` — at the reference for one read across
   * it, at the declaration drawn out of the upstream for one it holds. A value
   * moved there with the declaration at `within` is read where the upstream
   * holds that declaration, one template further out each time. Undefined for a
   * value the body wrote, or one its consumer wrote inside its own declaration.
   */
  upstreamPlace(view: ConditionedDeclaration, within: Keys, keys: Keys, witness: World): ReferringPlace | undefined {
    if (!isView(view)) return undefined;
    const { union } = this;
    const held = placeByProjectedKeys(union, view, keys, witness);
    if (!held.present) return undefined;
    const holder = within.length === 0 ? [] : placeByProjectedKeys(union, view, within, witness).unionKeys;
    const { upstream } = view;
    const links = linksWhere(view.links, (holding) => heldAt(union, holding, witness));
    const from = upstreamPathOf(links, formatPath(held.unionKeys), formatPath(holder));
    if (from === undefined) {
      const moved = isView(upstream) ? movedWith(links, formatPath(held.unionKeys), formatPath(holder)) : undefined;
      if (!moved) return undefined;
      const value = placeByUnionKeys(union, upstream, parseKeys(moved.path), witness);
      const around = placeByUnionKeys(union, upstream, parseKeys(moved.within), witness);
      return value.present && around.present ? this.upstreamPlace(upstream, around.at, value.at, witness) : undefined;
    }
    let target: ConditionedDeclaration = upstream;
    let upstreamAt: Keys | undefined = [];
    let slot: Keys | undefined;
    if (isView(upstream)) {
      const at = placeByUnionKeys(union, upstream, parseKeys(from), witness);
      if (at.present) slot = at.at;
    } else {
      target = upstream.declaredIn ?? upstream;
      upstreamAt = projectedAt(union, target, upstream.at, witness);
      slot = projectedAt(union, target, held.written, witness);
    }
    if (!upstreamAt || !slot) return undefined;
    const first = this.drawnOn(target, slot, witness).find((depth) => depth > upstreamAt!.length && depth < slot!.length);
    return { target, within: upstreamAt, slots: [first === undefined ? slot : slot.slice(0, first)] };
  }
}

const isView = (declaration: ConditionedDeclaration): declaration is ConditionedView => "consumer" in declaration && "upstream" in declaration;

/** The projected keys of `target` the place `written` of its document stands
 *  at, at `witness`. */
function projectedAt(union: ConditionedExpansion, target: ConditionedDeclaration, written: Keys, witness: World): Keys | undefined {
  let keys: Keys = [];
  for (;;) {
    const at = placeByProjectedKeys(union, target, keys, witness);
    if (!at.present || !isAtOrAbove(at.written, written)) return undefined;
    if (at.written.length === written.length) return keys;
    const node = at.node;
    if (node === null || typeof node !== "object") return undefined;
    const reaches = (key: string | number): boolean => {
      const child = placeByProjectedKeys(union, target, [...keys, key], witness);
      return child.present && isAtOrAbove(child.written, written);
    };
    // A position no choice moves is written under its own key.
    const own = written[at.written.length]!;
    const next = reaches(own) ? own : (Array.isArray(node) ? node.map((_, i) => i) : Object.keys(node)).find(reaches);
    if (next === undefined) return undefined;
    keys = [...keys, next];
  }
}
