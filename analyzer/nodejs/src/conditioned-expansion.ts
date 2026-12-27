/**
 * Every configuration's documents at once: each `!if` / `!switch` outside a
 * template body replaced by ALL its branches, each carrying the presence
 * condition it is taken under — the condition of the branch, AND the
 * conditions of every branch enclosing it.
 *
 * A declaration carries the condition it is declared under; a field value or
 * a list item a choice decides is an {@link Alternatives} node in its place,
 * one option per branch (absent, a stand-in, or the branch's value). The
 * options of one node never hold together, and together they hold wherever
 * the node is reached. Its projection at one configuration ({@link
 * ConditionedExpansion.at}) is that configuration's expansion, exactly as
 * {@link expandChoices} writes it — the one expansion read twice, never a
 * second one.
 *
 * A branch no configuration takes stays in the union as an UNREACHABLE option
 * (condition FALSE), carrying its local condition and, for a branch the choice
 * reading names, the configuration reaching its choice. A projection under a
 * FORCING (choice → branch) takes a forced choice's named branch and every
 * other choice's branch by its local condition, so a dead branch's own choices
 * are decided too.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import { isCompiledValue } from "@telorun/sdk";
import {
  CEL_ENGINE,
  expansionTagLabel,
  isExpansionSentinel,
  isTaggedSentinel,
  makeTaggedSentinel,
  type ExpansionSentinel,
} from "@telorun/templating";
import { carryAuthoredSchemaRef } from "./authored-schema-refs.js";
import { inheritSchemaPlace } from "./schema-provenance.js";
import { branchKeys, branchValue, declaresNoResource, STAND_IN, type Decisions } from "./choice-reading.js";
import { withBranchStamps } from "./chosen-scoped-import.js";
import { declaredMetadata, isChoice, relocatePath, STAND_IN_MARK, STAND_IN_SOURCE, type ChoiceExpansion, type Relocation } from "./choice-expansion.js";
import { assignmentKey, type Assignment } from "./configuration-dimensions.js";
import { isModuleKind } from "./module-kinds.js";
import { ConditionSpace, FALSE, TRUE, type Condition } from "./presence-condition.js";
import { labelledByHolder } from "./quoted-place.js";
import type { HeldEntryCall } from "./entry-call.js";
import { setOwnProperty } from "./own-property.js";
import { isKindDocumentOrImport } from "./system-kinds.js";
import { isKindDocument } from "./kind-declaration.js";
import type { TemplateBodyReading } from "./template-definition-check.js";
import { pathText } from "./template-expansion.js";
import type { ForwardLink, ViewWriter } from "./template-forward.js";
import type { AnalysisDiagnostic } from "./types.js";

type Keys = readonly (string | number)[];

/** The condition each branch of a choice is taken under: a branch id, `null`
 *  for none, or {@link STAND_IN}. */
export type BranchConditions = ReadonlyMap<ExpansionSentinel, ReadonlyMap<string | null, Condition>>;

/** A branch of a choice no configuration takes, and a configuration reaching
 *  its choice. */
export interface UnreachableOption {
  readonly site: { readonly sentinel: ExpansionSentinel };
  readonly branch: string;
  readonly baseline: Assignment;
  /** The choices forced to take it there, its own included. */
  readonly forcing: Forcing;
  readonly world: DeadBranchWorld;
}

/** One choice decided on the way to an option or a declaration: the branch it
 *  takes and the condition it takes it under, regardless of what encloses it. */
export interface ChoiceStep {
  readonly sentinel: ExpansionSentinel;
  /** A branch id, `null` for none, {@link STAND_IN}; undefined for a choice
   *  nothing reads, left as written. */
  readonly branch: string | null | undefined;
  readonly taken: Condition;
}

/** Where a lifted value holds: the configurations, and the choices taken to
 *  reach it — how a forced witness decides it. */
export interface Holding {
  readonly condition: Condition;
  readonly path: readonly ChoiceStep[];
}

/** What holds in every configuration, reached through no choice. */
export const EVERYWHERE: Holding = { condition: TRUE, path: [] };

/** Whether `holding` holds everywhere, through no choice. */
export function isEverywhere(holding: Holding): boolean {
  return holding.condition === TRUE && holding.path.length === 0;
}

/** Both holdings at once: their conditions met, their paths joined. */
export function meet(space: ConditionSpace | undefined, a: Holding, b: Holding): Holding {
  if (isEverywhere(a)) return b;
  if (isEverywhere(b)) return a;
  const path = [...a.path];
  for (const step of b.path) if (!path.includes(step)) path.push(step);
  return { condition: space ? space.and(a.condition, b.condition) : TRUE, path };
}

/** The holding of a choice's option, outside every choice enclosing it. */
export function holdingOf(option: AlternativeOption): Holding {
  return { condition: option.condition, path: option.path };
}

/** A node holding `value` only where `holding` holds, written at `at`. */
export function heldNode(value: unknown, holding: Holding, at: Keys, moved: boolean, exact = false): Alternatives {
  return new Alternatives([
    {
      condition: holding.condition,
      taken: holding.condition,
      path: holding.path,
      present: true,
      value,
      at,
      moved,
      ...(exact ? { exact: true as const } : {}),
    },
  ]);
}

/** `options` as a node reached where `within` holds: what none of them takes
 *  there is one more, taken last, at which nothing is there. */
export function completeNode(options: readonly AlternativeOption[], within: Holding, space: ConditionSpace | undefined): Alternatives {
  const rest = space ? space.and(within.condition, space.not(space.some(options.map((option) => option.condition)))) : FALSE;
  if (rest === FALSE) return new Alternatives(options);
  return new Alternatives([...options, { condition: rest, taken: rest, path: within.path, present: false, at: [], moved: false }]);
}

/** Where the list item standing at `place`, a declaration drawn into the list
 *  out of another place, is written; nothing for one written in the list. */
export function drawnIntoList(item: unknown, place: Keys): Keys | undefined {
  const at = isAlternatives(item) ? item.options.find((option) => option.present && option.moved)?.at : undefined;
  return at && !place.every((key, i) => String(key) === String(at[i])) ? at : undefined;
}

/** One branch of a choice in place. */
export interface AlternativeOption {
  /** Every configuration it is taken in — FALSE for an unreachable one. */
  readonly condition: Condition;
  /** The choices taken to reach it, innermost last: the conjunction of their
   *  local conditions, regardless of the branches enclosing the node. */
  readonly taken: Condition;
  readonly path: readonly ChoiceStep[];
  readonly present: boolean;
  readonly value?: unknown;
  /** Where the option's value is written in its holder. */
  readonly at: Keys;
  /** For a branch declaring a scope member: where its tag's `metadata` is. */
  readonly metadataAt?: Keys;
  /** Whether its value moves from where the node stands to {@link at} — false
   *  for a choice nothing reads, left as written. */
  readonly moved: boolean;
  /** Every place inside its value is reported at {@link at} itself: a value a
   *  forward view takes across a reference, written in another declaration. */
  readonly exact?: true;
  /** Taken in no configuration. */
  readonly unreachable?: true;
  /** For a branch the choice reading names unreachable: a configuration
   *  reaching its choice, and the choices forced to take it there. */
  readonly baseline?: Assignment;
  readonly world?: DeadBranchWorld;
  readonly forcing?: Forcing;
}

/** A value or list item a choice decides: its options, in branch order. */
export class Alternatives {
  constructor(readonly options: readonly AlternativeOption[]) {}
}

export function isAlternatives(value: unknown): value is Alternatives {
  return value instanceof Alternatives;
}

/** A declaration of the union with the condition it is declared under. */
export interface ConditionedDeclaration {
  /** FALSE for one only an unreachable branch declares. */
  readonly condition: Condition;
  /** As expanded, every choice inside it an {@link Alternatives} node. */
  readonly manifest: ResourceManifest;
  /** The document it is written in, and where in it — a whole document's
   *  branch, or the document itself. */
  readonly holder: ResourceManifest;
  readonly at: Keys;
  /** The whole-document choices taken to declare it — for a nested one, those
   *  and the options on the way to it. */
  readonly path: readonly ChoiceStep[];
  readonly unreachable?: true;
  /** For a declaration written inside another — inline, or a scope member —
   *  the declaration of the union holding it; it is no declaration of the
   *  union itself, and is reported where it is written there, which is its
   *  identity. */
  readonly declaredIn?: ConditionedDeclaration;
}

/** How a projected position moves back to where it is written: `from` the
 *  projected root, `to` the holder document's root — {@link expandChoices}'s
 *  relocation, entry for entry. */
export interface PlaceMapping {
  readonly from: Keys;
  readonly to: Keys;
  /** For a chosen declaration: where its `metadata` is written (the tag's). */
  readonly metadataAt?: Keys;
  /** Every position beneath {@link from} is written at {@link to} itself. */
  readonly exact?: true;
}

/** Where a projection's positions are written: the mappings, and for a whole
 *  document behind a tag the identity it is reported under. */
export interface PlaceMap {
  readonly mappings: readonly PlaceMapping[];
  readonly resource?: { readonly kind: string; readonly name: string };
  /** For a declaration drawn out of another: the one it is written in, which
   *  labels each finding about it. */
  readonly drawnFrom?: DrawnFrom;
}

/** The declaration another is written in, and its kind as its file spells it. */
export interface DrawnFrom {
  readonly kind: string;
  readonly name: string;
  readonly label: string;
}

/** `d`, moved by `places` to where it is written. */
export function movedBy(d: AnalysisDiagnostic, places: PlaceMap, path: string | undefined): AnalysisDiagnostic {
  const was = (d.data as { resource?: { kind?: string; name?: string } }).resource!;
  const moved: AnalysisDiagnostic = {
    ...d,
    data: {
      ...(d.data as Record<string, unknown>),
      ...(places.resource ? { resource: places.resource } : {}),
      ...(path !== undefined ? { path } : {}),
    },
  };
  return places.drawnFrom ? labelledByHolder(moved, was, places.drawnFrom) : moved;
}

/** A value of the union in one configuration: whether it is there, what it
 *  is, the condition of every option taken inside it — the configurations
 *  holding it as it is here — and where its positions are written. */
export interface Projected {
  readonly present: boolean;
  readonly value?: unknown;
  readonly taken: Condition;
  readonly places: PlaceMap;
}

/** One element a choice decides: a branch, where it is written, and every
 *  configuration it is in. */
export interface ConditionedElement {
  /** The document the choice is written in (a whole document's own tag). */
  readonly holder: ResourceManifest;
  /** Where the branch is written in its holder (`steps[2].value.then`). */
  readonly keys: Keys;
  readonly condition: Condition;
  /** False for a branch that leaves the place empty. */
  readonly present: boolean;
  /** True for a choice nothing decides there. */
  readonly standIn: boolean;
  /** True for a branch no configuration takes. */
  readonly unreachable: boolean;
}

/** A forward view held beside the union's declarations: a resource of a
 *  template body entry's kind holding what a consumer forwards into it, under
 *  the consumer's condition AND the body options it is built through. */
export interface ConditionedView extends ConditionedDeclaration {
  /** The declaration of the union whose values the view holds — the root
   *  consumer of a view built from a view. */
  readonly consumer: ConditionedDeclaration;
  /** The declaration it was built from: its consumer, or the view one template
   *  further out. */
  readonly upstream: ConditionedDeclaration;
  /** The body entry's kind as written and its name, for messages. */
  readonly entryKind: string;
  readonly entryName: string;
  /** Every reference its forwards read across: the declaration holding it —
   *  its consumer, a declaration another crossing named, a view further out,
   *  or, for one a scope member holds, the declaration of the union holding
   *  that member — where it stands there (a choice node transparent), and the
   *  path read on in what it names. */
  readonly crossed: readonly ViewCrossing[];
  /** What the view holds of its upstream, each into its paths. */
  readonly links: readonly ForwardLink[];
  /** What the view holds of the body itself. */
  readonly body?: ViewBody;
  /** Where its upstream's body dispatches this entry. */
  readonly dispatches: readonly BodyDispatch[];
  /** Set for one whose kind is entered only by being called. */
  readonly invoked?: true;
  /** The call handing it what its upstream was called with, if any is. */
  readonly call?: HeldEntryCall;
}

/** One key of a template body dispatching an entry: `invoke` / `run` /
 *  `provide` / `mount`, or `targets` for an item of it. */
export interface BodyDispatch {
  readonly key: string;
  /** Its place among the body's dispatches. */
  readonly rank: readonly number[];
  /** Where the body as its consumer expands it dispatches the entry there. */
  readonly holding: Holding;
}

/** One place of a view, in one option of every choice on the way to it. */
export interface ViewPlace {
  readonly unionKeys: Keys;
  /** Whether a forward moved a value there, rather than the body writing it. */
  readonly moved: boolean;
  /** Where those options hold. */
  readonly condition: Condition;
}

/** The place of `view` at `unionKeys` in the options holding under `condition`. */
export function viewPlaceWhere(view: ConditionedView, unionKeys: Keys, condition: Condition, space: ConditionSpace): ViewPlace {
  let node: unknown = view.manifest;
  let moved = false;
  const settle = () => {
    while (isAlternatives(node)) {
      const option = node.options.find((each) => condition === FALSE || space.and(each.condition, condition) !== FALSE);
      moved ||= option?.moved === true;
      node = option?.value;
    }
  };
  settle();
  for (const key of unionKeys) {
    if (node === null || typeof node !== "object") break;
    node = (node as Record<string | number, unknown>)[key];
    settle();
  }
  return { unionKeys, moved, condition };
}

/** What a view holds of its body entry as written. */
export interface ViewBody {
  /** The kind of the declaration whose body holds the entry, as written. */
  readonly holderKind: string;
  /** Who wrote each place no value of the consumer's stands at, with what the
   *  consumer gives that definition's own dimensions, shared by every view of
   *  one holder; no binding where no body the analysis reads holds a construct. */
  readonly writer: ViewWriter;
  /** True when the consumer's expansion refused a choice or a repeat of the
   *  body: the refusal is the one report, and nothing at a body place is. */
  readonly incomplete: boolean;
  /** The view's places no written place of its consumer's answers. */
  readonly noPlace: NoWrittenPlace;
  /** The view's places holding a reference aimed at a sibling's view. */
  readonly siblings: readonly string[];
}

/**
 * The places of a view that have no written place in its consumer's world,
 * built once by the view builder: the view's generated `metadata`, a body
 * reference the defining module resolves, and an expression the body wrote
 * that no forward reaches — each the defining module's to judge. Read by
 * placement and by the CEL-site census's deferral alone.
 */
export class NoWrittenPlace {
  constructor(
    /** Each place holding a body expression, by union keys. */
    private readonly expressions: readonly string[],
    /** Each place holding a body reference to anything but a sibling. */
    private readonly references: readonly string[],
  ) {}

  has(path: string): boolean {
    if (path === "metadata" || path.startsWith("metadata.")) return true;
    if (this.references.includes(path)) return true;
    return this.expressions.some((at) => path === at || path.startsWith(`${at}.`) || path.startsWith(`${at}[`));
  }
}

/** One reference a view's forwards read across. */
export interface ViewCrossing {
  readonly holder: ConditionedDeclaration;
  readonly at: Keys;
  readonly rest: Keys;
}

/** Which branch each forced choice takes. */
export type Forcing = Decisions;

/** A branch no configuration takes, as it is read. */
export type DeadBranchWorld = World & { readonly dead: true };

/**
 * Where a key is read: a configuration, and — for a branch no configuration
 * takes — the choices forced to reach it. Every reader of a union-world
 * structure takes one and none builds it: the key enumeration makes one per
 * key class ({@link World.key}), the dead-branch enumeration one per branch
 * ({@link World.deadBranch}).
 */
export class World {
  private readonly brand = "world";

  private constructor(
    readonly assignment: Assignment,
    readonly forcing: Forcing | undefined,
    /** The choices of a template body forced to take a branch no value the
     *  definition can be given takes: its body is read with them forced. */
    readonly bodyForcing: Forcing | undefined,
    readonly dead: boolean,
  ) {}

  /** The world of a key class: a configuration it holds in. */
  static key(assignment: Assignment, forcing?: Forcing, bodyForcing?: Forcing): World {
    return new World(assignment, forcing, bodyForcing, false);
  }

  /** The world of a branch no configuration takes: a configuration reaching
   *  its choice, the choices forced there. */
  static deadBranch(baseline: Assignment, forcing: Forcing): DeadBranchWorld {
    return new World(baseline, forcing, undefined, true) as DeadBranchWorld;
  }

  /** The world of a configuration a narrowed analysis leaves out: read as a
   *  forced one is, for the whole space, and forcing no choice. */
  static leftOut(assignment: Assignment): World {
    return new World(assignment, NOTHING_FORCED, undefined, false);
  }

  /** This world's configuration over `base`'s values. */
  over(base: Assignment): World {
    return new World({ ...base, ...this.assignment }, this.forcing, this.bodyForcing, this.dead);
  }

  /** This world with `assignment` in place of its own, its forcing kept. */
  withAssignment(assignment: Assignment): World {
    return new World(assignment, this.forcing, undefined, this.dead);
  }

  /** This world as the body of a template reads it: its forcing forced in the body. */
  asBody(base: Assignment): World {
    return new World({ ...base, ...this.assignment }, undefined, this.forcing, this.dead);
  }
}

const NOTHING_FORCED: Forcing = new Map();
const forcingIds = new WeakMap<object, number>();
let nextForcingId = 0;
const worldTexts = new WeakMap<World, string>();
/** What `world` decides, as text: two worlds of one text read the same. */
export function worldText(world: World): string {
  let known = worldTexts.get(world);
  if (known === undefined) {
    const idOf = (forcing: Forcing | undefined): number => {
      if (!forcing) return -1;
      let id = forcingIds.get(forcing);
      if (id === undefined) forcingIds.set(forcing, (id = nextForcingId++));
      return id;
    };
    known = `${idOf(world.forcing)}\0${idOf(world.bodyForcing)}\0${assignmentKey(world.assignment)}`;
    worldTexts.set(world, known);
  }
  return known;
}

/** Whether an option or a declaration of the union is taken in `assignment`:
 *  unforced, by its condition; forced, each step of `path` by its forced branch
 *  or else by its local condition. */
export function takenAt(
  space: ConditionSpace,
  condition: Condition,
  path: readonly ChoiceStep[],
  assignment: Assignment,
  forcing?: Forcing,
): boolean {
  if (!forcing) return space.holds(condition, assignment);
  return path.every((step) =>
    forcing.has(step.sentinel) ? forcing.get(step.sentinel) === step.branch : space.holds(step.taken, assignment),
  );
}

/** Something a choice decides: an option, or a declaration of the union. */
export interface Decided {
  readonly condition: Condition;
  readonly path: readonly ChoiceStep[];
}

/** How a reading decides each choice it meets — at a witness, or by asking
 *  where a finding holds whether each option's condition does. */
export interface ChoiceDecider {
  taken(element: Decided): boolean;
}

/** The decider of `witness`: {@link takenAt} there. */
export function witnessDecider(space: ConditionSpace, witness: World): ChoiceDecider {
  return { taken: (element) => takenAt(space, element.condition, element.path, witness.assignment, witness.forcing) };
}

/** How diagnostics about projected declarations move to where each is written:
 *  {@link expandChoices}' relocation, built from the projections' place maps. */
export function relocatorOf(
  projections: readonly { readonly value?: unknown; readonly places: PlaceMap }[],
): (diagnostics: readonly AnalysisDiagnostic[]) => AnalysisDiagnostic[] {
  const byIdentity = new Map<string, PlaceMap>();
  for (const { value, places } of projections) {
    if (places.mappings.length === 0) continue;
    const meta = (value as { metadata?: { name?: unknown; source?: unknown } } | undefined)?.metadata;
    byIdentity.set(JSON.stringify([(value as { kind?: unknown }).kind, meta?.name, meta?.source]), places);
  }
  return (diagnostics) => {
    if (byIdentity.size === 0) return [...diagnostics];
    return diagnostics.map((d) => {
      const data = d.data as
        | { resource?: { kind?: unknown; name?: unknown }; filePath?: unknown; path?: unknown }
        | undefined;
      if (!data?.resource) return d;
      const places = byIdentity.get(JSON.stringify([data.resource.kind, data.resource.name, data.filePath]));
      if (!places) return d;
      return movedBy(d, places, typeof data.path === "string" ? relocatePath(data.path, places.mappings) : undefined);
    });
  };
}

export interface ConditionedExpansion {
  readonly space: ConditionSpace;
  readonly declarations: readonly ConditionedDeclaration[];
  /** The forward views, beside the declarations: named by nothing, so no name
   *  index holds one. Filled once by the forward-view builder. */
  readonly views: readonly ConditionedView[];
  addView(view: ConditionedView): void;
  /** Each template definition's body, read once over the definition's own
   *  dimensions, beside its kind document — which stays as written. */
  readonly bodies: ReadonlyMap<ResourceManifest, TemplateBodyReading>;
  addBody(reading: TemplateBodyReading): void;
  /** Registers a container the union did not build so a projection rebuilds
   *  it: `written`, where it is written in its holder, or undefined for one
   *  written nowhere (a forward view's own skeleton), whose positions move
   *  nowhere. */
  hold(container: object, written?: Keys): void;
  /** Registers a copy of a container as the container it copies is held. */
  holdCopy(copy: object, original: object): void;
  /** Holds `manifest` as what `declaration` declares, in its place — written
   *  behind a tag as `root` says, or as `declaration` is. */
  replace(
    declaration: ConditionedDeclaration,
    manifest: ResourceManifest,
    root?: { readonly mapping: PlaceMapping; readonly resource?: { readonly kind: string; readonly name: string } },
  ): void;
  /** Adds a declaration drawn out of the one it is written in, reported as
   *  `resource`, the declaration holding it. */
  declareDrawnOut(
    declaration: ConditionedDeclaration,
    resource: { readonly kind: string; readonly name: string },
    drawnFrom: DrawnFrom,
  ): void;
  /** Where a declaration of the union is written in its holder, and the
   *  identity it is reported under when a tag declares it whole. */
  placeOf(declaration: ResourceManifest): { readonly at: Keys; readonly resource?: { readonly kind: string; readonly name: string } };
  readonly elements: readonly ConditionedElement[];
  /** The expansion in one configuration: every declaration and option whose
   *  condition holds in it — under `forcing`, every one its forced choices and
   *  the local conditions of the rest select. */
  at(assignment: Assignment, forcing?: Forcing): ResourceManifest[];
  /** One value of the union (a declaration, or anything beneath one) in one
   *  configuration. Under `forcing`, `taken` is the conjunction of the local
   *  conditions of the choices it did not force. */
  project(value: unknown, assignment: Assignment, forcing?: Forcing): Projected;
  /** `value` with each choice decided by `decide` — what {@link project} gives
   *  where `decide` answers as its configuration does; `taken` is the
   *  conjunction of the conditions of the options taken. */
  projectBy(value: unknown, decide: ChoiceDecider): Projected;
  /** Of `value`'s place map as `decide` decides it, the mappings a position at
   *  the projected `keys` moves by — those at or above it — reading only the
   *  choices on the way and the list items before it. */
  placesAlong(value: unknown, keys: Keys, decide: ChoiceDecider): PlaceMap;
  /** Of `value`'s place map as `decide` decides it, the mappings writing a
   *  place at or above the written `written`, and those of its root. */
  placesToward(value: unknown, written: Keys, decide: ChoiceDecider): PlaceMap;
  /** `value` with each place at `paths` beneath it — union keys, a choice
   *  transparent — replaced by `standIn`, whatever any configuration takes
   *  there: a copy a projection reads as it reads the union. */
  carve(value: unknown, paths: readonly Keys[], standIn: unknown): unknown;
}

/**
 * The union of `manifests` — in written order, whole documents behind a tag
 * among them — over `conditions`. `skip` and `mark` are {@link expandChoices}';
 * `unreachable` names the branches the choice reading finds no configuration
 * takes.
 */
export function expandUnion(
  manifests: readonly ResourceManifest[],
  space: ConditionSpace,
  conditions: BranchConditions,
  skip?: (sentinel: ExpansionSentinel) => boolean,
  mark = false,
  unreachable: readonly UnreachableOption[] = [],
): ConditionedExpansion {
  const declarations: ConditionedDeclaration[] = [];
  const elements: ConditionedElement[] = [];
  /** Containers the union built — the only ones a projection rebuilds — and
   *  where each is written in its holder. */
  const built = new WeakMap<object, Keys>();
  /** Containers held for a projection that are written nowhere. */
  const unwritten = new WeakSet<object>();
  const views: ConditionedView[] = [];
  const bodies = new Map<ResourceManifest, TemplateBodyReading>();
  /** A whole document's declaration: what moves its root, and its identity. */
  const roots = new WeakMap<object, { readonly mapping: PlaceMapping } & Pick<PlaceMap, "resource" | "drawnFrom">>();
  const identityOf = (root: Pick<PlaceMap, "resource" | "drawnFrom"> | undefined) => ({
    ...(root?.resource ? { resource: root.resource } : {}),
    ...(root?.drawnFrom ? { drawnFrom: root.drawnFrom } : {}),
  });
  const deadBranches = new Map<ExpansionSentinel, Map<string, UnreachableOption>>();
  for (const entry of unreachable) {
    let byBranch = deadBranches.get(entry.site.sentinel);
    if (!byBranch) deadBranches.set(entry.site.sentinel, (byBranch = new Map()));
    byBranch.set(entry.branch, entry);
  }

  const unionTag = (
    holder: ResourceManifest,
    sentinel: ExpansionSentinel,
    from: Keys,
    within: Condition,
    withinTaken: Condition,
    path: readonly ChoiceStep[],
    metadata: { value: unknown; at: Keys } | undefined,
  ): AlternativeOption[] => {
    const branches = conditions.get(sentinel);
    if (branches === undefined) {
      return [
        {
          condition: within,
          taken: withinTaken,
          path: [...path, { sentinel, branch: undefined, taken: TRUE }],
          present: true,
          value: sentinel,
          at: from,
          moved: false,
        },
      ];
    }
    const ownMetadata = (sentinel as Record<string, unknown>).metadata;
    const named = ownMetadata !== undefined ? { value: ownMetadata, at: from } : metadata;
    const checked = deadBranches.get(sentinel);
    const all: [string | null, Condition][] = [...branches];
    for (const branch of checked?.keys() ?? []) {
      if (!branches.has(branch)) all.push([branch, FALSE]);
    }
    const out: AlternativeOption[] = [];
    for (const [branch, local] of all) {
      const condition = space.and(within, local);
      const taken = space.and(withinTaken, local);
      const steps = [...path, { sentinel, branch, taken: local }];
      const dead = condition === FALSE;
      const entry = branch === null ? undefined : checked?.get(branch);
      const marks = {
        ...(dead ? { unreachable: true as const } : {}),
        ...(entry ? { baseline: entry.baseline, forcing: entry.forcing, world: entry.world } : {}),
      };
      const at = branch === null || branch === STAND_IN ? from : [...from, ...branchKeys(branch)];
      const element = (present: boolean) =>
        elements.push({ holder, keys: at, condition, present, standIn: branch === STAND_IN, unreachable: dead });
      const option = (present: boolean, value?: unknown, metadataAt?: Keys): AlternativeOption => ({
        condition,
        taken,
        path: steps,
        present,
        ...(present ? { value } : {}),
        at,
        ...(metadataAt ? { metadataAt } : {}),
        moved: present,
        ...marks,
      });
      if (branch === null) {
        element(false);
        out.push(option(false));
        continue;
      }
      if (branch === STAND_IN) {
        element(true);
        out.push(
          option(
            true,
            named
              ? { metadata: { ...declaredMetadata(named.value, true), [STAND_IN_MARK]: true } }
              : makeTaggedSentinel(CEL_ENGINE, STAND_IN_SOURCE),
            named?.at,
          ),
        );
        continue;
      }
      const chosen = branchValue(sentinel, branch);
      if (!chosen.written) {
        element(false);
        out.push(option(false));
        continue;
      }
      if (isChoice(chosen.value) && !skip?.(chosen.value as ExpansionSentinel)) {
        out.push(...unionTag(holder, chosen.value as ExpansionSentinel, at, condition, taken, steps, named));
        continue;
      }
      if (named) {
        // A branch that is no resource declaration declares nothing.
        if (!chosen.value || typeof chosen.value !== "object" || Array.isArray(chosen.value) || declaresNoResource(chosen.value, named.at.length > 0)) {
          element(false);
          out.push(option(false));
          continue;
        }
        element(true);
        const { kind, ...fields } = chosen.value as Record<string, unknown>;
        const declared: Record<string, unknown> = { kind, metadata: withBranchStamps(declaredMetadata(named.value, mark), chosen.value) };
        for (const [key, field] of Object.entries(fields)) {
          if (key === "metadata") continue;
          declared[key] = unionValue(holder, field, [...at, key], condition, taken, steps).value;
        }
        built.set(declared, at);
        out.push(option(true, declared, named.at));
        continue;
      }
      element(true);
      out.push(option(true, unionValue(holder, chosen.value, at, condition, taken, steps).value));
    }
    return out;
  };

  const unionValue = (
    holder: ResourceManifest,
    value: unknown,
    from: Keys,
    within: Condition,
    withinTaken: Condition,
    path: readonly ChoiceStep[],
  ): { value: unknown; changed: boolean } => {
    if (isChoice(value) && !skip?.(value as ExpansionSentinel)) {
      return {
        value: new Alternatives(unionTag(holder, value as ExpansionSentinel, from, within, withinTaken, path, undefined)),
        changed: true,
      };
    }
    if (value === null || typeof value !== "object" || isTaggedSentinel(value) || isCompiledValue(value)) {
      return { value, changed: false };
    }
    if (isExpansionSentinel(value)) return { value, changed: false };
    if (Array.isArray(value)) {
      let changed = false;
      const items = value.map((item, i) => {
        const r = unionValue(holder, item, [...from, i], within, withinTaken, path);
        changed ||= r.changed;
        return r.value;
      });
      if (!changed) return { value, changed: false };
      built.set(items, from);
      return { value: items, changed: true };
    }
    let changed = false;
    const record: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) {
      const r = unionValue(holder, field, [...from, key], within, withinTaken, path);
      changed ||= r.changed;
      record[key] = r.value;
    }
    if (!changed) return { value, changed: false };
    built.set(record, from);
    return { value: record, changed: true };
  };

  for (const doc of manifests) {
    if (isExpansionSentinel(doc)) {
      if (skip?.(doc as unknown as ExpansionSentinel) || !isChoice(doc)) continue;
      const label = expansionTagLabel(doc);
      for (const option of unionTag(doc, doc as unknown as ExpansionSentinel, [], TRUE, TRUE, [], undefined)) {
        if (!option.present || option.value === doc) continue;
        const name = (option.value as { metadata?: { name?: unknown } }).metadata?.name;
        roots.set(option.value as object, {
          mapping: { from: [], to: option.at, metadataAt: option.metadataAt ?? [] },
          ...(label && typeof name === "string" ? { resource: { kind: label, name } } : {}),
        });
        declarations.push({
          condition: option.condition,
          manifest: option.value as ResourceManifest,
          holder: doc,
          at: option.at,
          path: option.path,
          ...(option.unreachable ? { unreachable: true as const } : {}),
        });
      }
      continue;
    }
    // An import's inputs are values chosen per option; its alias, kind,
    // source and integrity never hold a choice (the loader refuses one).
    if (isKindDocument(doc)) {
      declarations.push({ condition: TRUE, manifest: doc, holder: doc, at: [], path: [] });
      continue;
    }
    if (isModuleKind(doc.kind)) {
      const targets = (doc as Record<string, unknown>).targets;
      const r = Array.isArray(targets) ? unionValue(doc, targets, ["targets"], TRUE, TRUE, []) : undefined;
      if (!r?.changed) {
        declarations.push({ condition: TRUE, manifest: doc, holder: doc, at: [], path: [] });
        continue;
      }
      const manifest = { ...doc, targets: r.value } as ResourceManifest;
      built.set(manifest, []);
      declarations.push({ condition: TRUE, manifest, holder: doc, at: [], path: [] });
      continue;
    }
    let changed = false;
    const fields: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(doc)) {
      if (key === "kind" || key === "metadata") {
        fields[key] = field;
        continue;
      }
      const r = unionValue(doc, field, [key], TRUE, TRUE, []);
      changed ||= r.changed;
      fields[key] = r.value;
    }
    if (changed) built.set(fields, []);
    declarations.push({ condition: TRUE, manifest: (changed ? fields : doc) as ResourceManifest, holder: doc, at: [], path: [] });
  }

  /** Whether `path` is taken: unforced, by the conjunction its option carries;
   *  forced, each step by its forced branch or else by its local condition. */
  const selects = (
    condition: Condition,
    path: readonly ChoiceStep[],
    assignment: Assignment,
    forcing: Forcing | undefined,
  ): boolean => takenAt(space, condition, path, assignment, forcing);
  /** The condition a forced projection holds a taken option under: its local
   *  conditions, the forced choices aside. */
  const unforcedTaken = (path: readonly ChoiceStep[], forcing: Forcing): Condition =>
    space.every(path.filter((step) => !forcing.has(step.sentinel)).map((step) => step.taken));

  /** How a projection decides: the option it takes of a choice, and the
   *  condition the projection holds the option it takes under. */
  interface Selection {
    select(option: AlternativeOption): boolean;
    own(option: AlternativeOption): Condition;
  }
  const atWitness = (assignment: Assignment, forcing: Forcing | undefined): Selection => ({
    select: (o) => selects(o.condition, o.path, assignment, forcing),
    own: (o) => (forcing ? unforcedTaken(o.path, forcing) : o.condition),
  });
  const byDecider = (decide: ChoiceDecider): Selection => ({ select: (o) => decide.taken(o), own: (o) => o.condition });
  /** The mapping a moved option writes its value by. */
  const movedMapping = (option: AlternativeOption, to: Keys): PlaceMapping => ({
    from: to,
    to: option.at,
    ...(option.metadataAt ? { metadataAt: option.metadataAt } : {}),
    ...(option.exact ? { exact: true as const } : {}),
  });

  const walk = (
    value: unknown,
    selection: Selection,
    to: Keys,
    mappings: PlaceMapping[],
  ): { present: boolean; value?: unknown; taken: Condition } => {
    if (isAlternatives(value)) {
      const option = value.options.find((o) => selection.select(o));
      // The options of a node hold wherever the node is reached; none holding
      // means the node is not reached here.
      if (!option) return { present: false, taken: FALSE };
      const own = selection.own(option);
      if (!option.present) return { present: false, taken: own };
      if (option.moved) mappings.push(movedMapping(option, to));
      // Beneath an exact option every place is reported at the option itself.
      const inner = walk(option.value, selection, to, option.exact ? [] : mappings);
      return { ...inner, taken: space.and(own, inner.taken) };
    }
    if (value === null || typeof value !== "object") return { present: true, value, taken: TRUE };
    const isUnwritten = unwritten.has(value);
    if (!isUnwritten && !built.has(value)) return { present: true, value, taken: TRUE };
    // A container's positions are where IT is written, whatever led here.
    const own = isUnwritten ? undefined : built.get(value)!;
    let taken = TRUE;
    if (Array.isArray(value)) {
      const items: unknown[] = [];
      value.forEach((item, i) => {
        const r = walk(item, selection, [...to, items.length], mappings);
        taken = space.and(taken, r.taken);
        if (!r.present) return;
        if (own && items.length !== i && !drawnIntoList(item, [...own, i])) {
          mappings.push({ from: [...to, items.length], to: [...own, i] });
        }
        items.push(r.value);
      });
      return { present: true, value: inheritSchemaPlace(items, value), taken };
    }
    const record: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) {
      const r = walk(field, selection, [...to, key], mappings);
      taken = space.and(taken, r.taken);
      if (r.present) record[key] = r.value;
    }
    carryAuthoredSchemaRef(value, record);
    return { present: true, value: inheritSchemaPlace(record, value), taken };
  };

  const projectWith = (value: unknown, selection: Selection): Projected => {
    const mappings: PlaceMapping[] = [];
    const root = value && typeof value === "object" ? roots.get(value) : undefined;
    if (root) mappings.push(root.mapping);
    const r = walk(value, selection, [], mappings);
    return { ...r, places: { mappings, ...identityOf(root) } };
  };
  const project = (value: unknown, assignment: Assignment, forcing?: Forcing): Projected =>
    projectWith(value, atWitness(assignment, forcing));

  /** Whether a list item is there, its choices decided by `select`. */
  const presentBy = (item: unknown, select: (option: AlternativeOption) => boolean): boolean => {
    while (isAlternatives(item)) {
      const option = item.options.find(select);
      if (!option?.present) return false;
      item = option.value;
    }
    return true;
  };

  /**
   * The walk of {@link walk} along one way down `value`, recording the
   * mappings it would: `next` names the member to descend into at each
   * container — by its projected key and, for a list, its projected index —
   * or ends the way.
   */
  const placesOnWay = (
    value: unknown,
    decide: ChoiceDecider,
    next: (container: unknown[] | Record<string, unknown>, place: { readonly own: Keys | undefined; readonly to: Keys }) => { key: string | number; index?: number } | undefined,
    keep: (mapping: PlaceMapping) => boolean,
  ): PlaceMap => {
    const select = (o: AlternativeOption) => decide.taken(o);
    const mappings: PlaceMapping[] = [];
    const root = value && typeof value === "object" ? roots.get(value) : undefined;
    if (root) mappings.push(root.mapping);
    let at: unknown = value;
    let to: Keys = [];
    let recording = true;
    // A list item's own move, recorded after what the item's choices move, as
    // the walk records it.
    let reindexed: PlaceMapping | undefined;
    for (;;) {
      while (isAlternatives(at)) {
        const option = at.options.find(select);
        if (!option?.present) return { mappings, ...identityOf(root) };
        if (option.moved && recording) {
          const mapping = movedMapping(option, to);
          if (keep(mapping)) mappings.push(mapping);
        }
        if (option.exact) recording = false;
        at = option.value;
      }
      if (reindexed) {
        mappings.push(reindexed);
        reindexed = undefined;
      }
      if (at === null || typeof at !== "object") break;
      const isUnwritten = unwritten.has(at);
      if (!isUnwritten && !built.has(at)) break;
      const own = isUnwritten ? undefined : built.get(at)!;
      const step = next(at as unknown[] | Record<string, unknown>, { own, to });
      if (!step) break;
      if (Array.isArray(at)) {
        const i = step.index!;
        const projected = at.slice(0, i).filter((item) => presentBy(item, select)).length;
        if (!presentBy(at[i], select)) break;
        if (own && projected !== i && recording && !drawnIntoList(at[i], [...own, i])) {
          const mapping = { from: [...to, projected], to: [...own, i] };
          if (keep(mapping)) reindexed = mapping;
        }
        to = [...to, projected];
        at = at[i];
        continue;
      }
      to = [...to, step.key];
      at = (at as Record<string, unknown>)[step.key as string];
    }
    return { mappings, ...identityOf(root) };
  };

  const placesAlong = (value: unknown, keys: Keys, decide: ChoiceDecider): PlaceMap => {
    const select = (o: AlternativeOption) => decide.taken(o);
    return placesOnWay(
      value,
      decide,
      (container, { to }) => {
        if (to.length >= keys.length) return undefined;
        const key = keys[to.length]!;
        if (!Array.isArray(container)) return Object.hasOwn(container, String(key)) ? { key } : undefined;
        if (typeof key !== "number" && !/^\d+$/.test(String(key))) return undefined;
        // The item standing at the projected index.
        let projected = -1;
        for (let i = 0; i < container.length; i++) {
          if (presentBy(container[i], select)) projected++;
          if (projected === Number(key)) return { key, index: i };
        }
        return undefined;
      },
      () => true,
    );
  };

  const isPrefix = (keys: Keys, of: Keys): boolean =>
    keys.length <= of.length && keys.every((key, i) => String(key) === String(of[i]));
  const placesToward = (value: unknown, written: Keys, decide: ChoiceDecider): PlaceMap =>
    placesOnWay(
      value,
      decide,
      (container, { own }) => {
        if (!own || own.length >= written.length || !isPrefix(own, written)) return undefined;
        const key = written[own.length]!;
        if (!Array.isArray(container)) return Object.hasOwn(container, String(key)) ? { key } : undefined;
        const index = Number(key);
        return Number.isInteger(index) && index >= 0 && index < container.length ? { key, index } : undefined;
      },
      (mapping) => mapping.from.length === 0 || isPrefix(mapping.to, written),
    );

  const at = (assignment: Assignment, forcing?: Forcing): ResourceManifest[] =>
    declarations
      .filter((d) => selects(d.condition, d.path, assignment, forcing))
      .map((d) => project(d.manifest, assignment, forcing).value as ResourceManifest);

  const carve = (value: unknown, paths: readonly Keys[], standIn: unknown): unknown => {
    if (paths.length === 0) return value;
    if (paths.some((path) => path.length === 0)) return standIn;
    if (isAlternatives(value)) {
      return new Alternatives(
        value.options.map((option) => (option.present ? { ...option, value: carve(option.value, paths, standIn) } : option)),
      );
    }
    if (value === null || typeof value !== "object" || isTaggedSentinel(value) || isCompiledValue(value)) return value;
    const beneath = (key: string | number) =>
      paths.filter((path) => String(path[0]) === String(key)).map((path) => path.slice(1));
    const copy = (Array.isArray(value) ? [] : {}) as Record<string | number, unknown>;
    for (const [key, field] of Object.entries(value)) copy[Array.isArray(value) ? Number(key) : key] = carve(field, beneath(key), standIn);
    holdCopy(copy, value);
    return copy;
  };

  const hold = (container: object, written?: Keys): void => {
    if (written) built.set(container, written);
    else unwritten.add(container);
  };

  const holdCopy = (copy: object, original: object): void => {
    const written = built.get(original);
    if (written) built.set(copy, written);
    else if (unwritten.has(original)) unwritten.add(copy);
  };

  const replace: ConditionedExpansion["replace"] = (declaration, manifest, root) => {
    const at = declarations.indexOf(declaration);
    if (at < 0) throw new Error("internal: a declaration the union does not hold is replaced.");
    declarations[at] = { ...declaration, manifest, ...(root ? { at: root.mapping.to } : {}) };
    const placed = root ?? roots.get(declaration.manifest);
    if (placed) roots.set(manifest, placed);
  };

  const declareDrawnOut: ConditionedExpansion["declareDrawnOut"] = (declaration, resource, drawnFrom) => {
    declarations.push(declaration);
    roots.set(declaration.manifest, { mapping: { from: [], to: declaration.at }, resource, drawnFrom });
  };

  const placeOf = (declaration: ResourceManifest) => {
    const root = roots.get(declaration);
    if (root) return { at: root.mapping.to, ...(root.resource ? { resource: root.resource } : {}) };
    return { at: built.get(declaration) ?? [] };
  };

  return {
    space,
    declarations,
    views,
    addView: (view) => views.push(view),
    bodies,
    addBody: (reading) => {
      if (!declarations.some((d) => d.manifest === reading.definition)) {
        throw new Error(`internal: the body of '${String(reading.definition.metadata?.name)}' is held beside no kind document of the union.`);
      }
      bodies.set(reading.definition, reading);
    },
    hold,
    holdCopy,
    replace,
    declareDrawnOut,
    placeOf,
    elements,
    at,
    project,
    projectBy: (value, decide) => projectWith(value, byDecider(decide)),
    placesAlong,
    placesToward,
    carve,
  };
}

/**
 * `expansion`, one configuration's, as a union holding nothing else: no choice
 * is left to decide, and each place is where its author wrote it — what a step
 * over the union reads to give, of one configuration, what it gives of all.
 */
export function unionOfExpansion(expansion: ChoiceExpansion): ConditionedExpansion {
  const union = expandUnion(expansion.manifests, new ConditionSpace([]), new Map());
  for (const declaration of [...union.declarations]) {
    const relocation = expansion.placesOf(declaration.holder);
    if (relocation) placeAsWritten(union, declaration, relocation);
  }
  return union;
}

/** Holds `declaration` of `union`, moved by `relocation`, as the written
 *  document's branch taken: a moved value behind the option it is written at,
 *  and each list as long as written up to its last item, what a choice leaves
 *  out standing empty. */
function placeAsWritten(union: ConditionedExpansion, declaration: ConditionedDeclaration, { mappings, resource }: Relocation): void {
  const moves = new Map<string, PlaceMapping[]>();
  const above = new Set<string>();
  for (const mapping of mappings) {
    const at = pathText(mapping.from);
    moves.set(at, [...(moves.get(at) ?? []), mapping]);
    for (let n = 0; n < mapping.from.length; n++) above.add(pathText(mapping.from.slice(0, n)));
  }
  const held = (at: Keys, moved: boolean, value?: { readonly value: unknown }, metadataAt?: Keys) =>
    new Alternatives([
      { condition: TRUE, taken: TRUE, path: [], present: value !== undefined, ...value, at, moved, ...(metadataAt ? { metadataAt } : {}) },
    ]);
  /** `value` of the expansion's place `from`, written at `written`. */
  const contentOf = (value: unknown, from: Keys, written: Keys): unknown => {
    if (!above.has(pathText(from))) return value;
    let copy: unknown[] | Record<string, unknown>;
    if (Array.isArray(value)) {
      const items: unknown[] = (copy = []);
      value.forEach((item, i) => {
        const at = [...from, i];
        const own = moves.get(pathText(at)) ?? [];
        const index = own.length > 0 ? (own[0]!.to[written.length] as number) : i;
        while (items.length < index) items.push(held([...written, items.length], false));
        // An item standing at another index than it is written at moves last.
        items.push(movedTo(index === i ? own[0] : own.length > 1 ? own[0] : undefined, item, at, [...written, index]));
      });
    } else {
      const record: Record<string, unknown> = (copy = {});
      for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
        const at = [...from, key];
        setOwnProperty(record, key, movedTo(moves.get(pathText(at))?.[0], field, at, [...written, key]));
      }
    }
    union.hold(copy, written);
    carryAuthoredSchemaRef(value as object, copy);
    return inheritSchemaPlace(copy, value as object);
  };
  const movedTo = (move: PlaceMapping | undefined, value: unknown, from: Keys, written: Keys): unknown =>
    move ? held(move.to, true, { value: contentOf(value, from, move.to) }, move.metadataAt) : contentOf(value, from, written);

  const root = moves.get(pathText([]))?.[0];
  const manifest = contentOf(declaration.manifest, [], root?.to ?? []) as ResourceManifest;
  union.replace(declaration, manifest, root && { mapping: root, ...(resource ? { resource } : {}) });
}

/** What a view is known by beside its consumer: the body entries from its
 *  consumer to it, as its name spells them past its consumer's — the same
 *  wherever a builder made it. */
export function viewChainOf(view: ResourceManifest, root: ResourceManifest): string {
  const name = String(view.metadata?.name);
  const prefix = `${String(root.metadata?.name)}→`;
  if (!name.startsWith(prefix)) {
    throw new Error(`internal: the forward view '${name}' is not named for its consumer '${String(root.metadata?.name)}'.`);
  }
  return name.slice(prefix.length);
}
