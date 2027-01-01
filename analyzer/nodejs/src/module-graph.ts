/**
 * The module graph — what a module IS, as boxes, rows and classed edges.
 *
 * One fold over the call graph, each kind's reference reach and its own
 * schema, producing the three primitives an editor draws:
 *
 *  - **Box** — a declaration and what it owns. Every resource is a node whatever
 *    declaration form it arrived in (named, inline, `with:`-scoped, imported,
 *    injected), plus the module root, which is not a resource but owns `targets`.
 *  - **Row** — one ORDERED entry inside a box: a step, an entry-list item (a
 *    route, a mount), a boot target. Order is manifest data, so it is carried
 *    rather than re-derived; a row is where reordering is expressible at all.
 *  - **Edge** — a reference leaving a PORT, classed by what the slot's `use`
 *    says happens at it.
 *
 * **Ports are declared, not discovered.** A port exists because the kind's
 * schema declares a ref slot, so an EMPTY slot is a port with an empty
 * occupancy — the fact that `notFoundHandler` is unset is as much a property of
 * the application as the fact that `mounts` has two entries, and it is the only
 * thing an editor can offer to fill.
 *
 * **Three edge classes, not six uses.** What a reader must distinguish is
 * whether control transfers, not which of four ways it does:
 * `call` / `detached` / `trigger.inbound` / `trigger.consumer` are **flow**,
 * `dependency` is **holds**, `schema` is **shape** — a type annotation rather
 * than a runtime relation. The six-value `use` stays on the edge for consumers
 * that need the distinction; the class is what a view draws.
 *
 * **Identity is anchored on names, never on indices.** A row addressed by array
 * index shifts when a sibling is inserted above it, so selection and sticky
 * expansion would detach precisely while the user is editing — the primary use
 * case. Where the grammar offers a name (a step's `name:`, a resource's
 * `metadata.name`) the name is the identity; where it does not (an unnamed
 * route, an unnamed step) the identity is the nearest named ancestor plus a
 * content-derived key. The same reason the migration driver refuses indexed
 * matches into a resized array: a stale key resolves to nothing, a stale index
 * silently names a different element.
 *
 * **What is deliberately NOT here: view policy.** Bands, labels, layout and
 * expansion are the editor's, so nothing in this file reads a schema `title` or
 * decides where a node is drawn. What it emits is the fact each of those
 * decisions is taken from — role, ownership, edge class, `boot` — so two
 * hosts drawing the same module cannot disagree about what it contains.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import {
  buildCelEnvironment,
  celExpressionsOf,
  extractAccessChains,
  isExpansionSentinel,
  isRefSentinel,
  type ExpansionSentinel,
  isTaggedSentinel,
} from "@telorun/templating";
import {
  writtenLeafOf,
  writtenMap,
  type WrittenValue,
  type WrittenValueContext,
} from "./written-value.js";
import {
  classifyStep,
  nodeIdFor,
  resourceId,
  type CallGraph,
  type CallGraphEdge,
  type ResourceGraphNode,
  type StepFact,
  type StepGraphNode,
  type StepPlace,
} from "./call-graph.js";
import { declarableBuiltinKinds } from "./builtins.js";
import { scopeAddress, type ScopeAddress, type ScopeSite } from "./scope-address.js";
import { celScopeAt, keysUnder, type CelScopeHolder } from "./scope-declarations.js";
import { walkOwnCelExpressions } from "./scope-members.js";
import { ScopedNameResolver } from "./scoped-name-resolver.js";
import { propertySchemas, resolveLocalRef } from "./manifest-navigation.js";
import { appendConcreteKey, concretePathBelow, concretePathOf, fieldPathOf, joinConcretePath, navigateConcretePath, parseConcretePath, parseFieldPath } from "@telorun/sdk";
import { freshStepName, isStepSlot, readStepSlot } from "./step-slot.js";
import {
  isInlineDeclaration as isInlineDeclarationValue,
  isResolvedReference,
  resolvedReference,
} from "./resolved-reference.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { findZoneProviders } from "./resolve-zone-containment.js";
import { isTriggerUse, topFieldOf, type CoReferrerCall, type RefUse } from "./ref-slot.js";
import { CoReferrerSearch } from "./co-referrers.js";
import { canonicalJson } from "./canonical-json.js";
import { isForwardedShape } from "./forwarded-declaration.js";
import { isKindDocument, kindDeclarationOf } from "./kind-declaration.js";
import { accessChains } from "./cel-access-chains.js";
import { injectedNeedOf } from "./need-type.js";
import { moduleCallNamesByModule, moduleCallNamesOf } from "./module-call-names.js";
import { selfForwardPath } from "./template-forward.js";
import { pointerToPath } from "./resource-rule.js";
import { branchValue, branchesOf } from "./choice-reading.js";
import { entryListsOf, rootMatchersOf, type EntryListDeclaration } from "./topology-role.js";
import {
  issueKeysOf,
  newEntrySites,
  writeSiteMembers,
  writtenValueAt,
  type ItemForm,
  type WriteMember,
  type WriteSiteJudge,
} from "./write-site.js";
import { dispatchKeysOf, dispatchTargetsOf, isRole } from "./role-roster.js";

/** How a node's declaration reached the module, which is what decides where a
 *  view may draw it — an inline child exists nowhere but its parent's YAML, so
 *  it is never a peer of the resource holding it.
 *
 *  Two exist only on a template body's graph (see {@link templateModule}):
 *  `enclosing` is a resource of the defining module a body entry references —
 *  reached from the body, declared outside it — and `forwarded` stands for what
 *  the instance supplies at one top-level field, reached by a `self.<field>`
 *  forward. Neither is an entry of the body. */
export type NodeOwnership =
  | "root"
  | "named"
  | "inline"
  | "scoped"
  | "imported"
  | "injected"
  | "enclosing"
  | "forwarded";

/**
 * What happens at a site, reduced to what a view draws.
 *
 * The first three classify a REFERENCE by its `use`; `data` is not a reference
 * at all — it is one resource reading another's published state in CEL
 * (`resources.<name>.status.<field>`), which is a real dependency the reference
 * graph does not carry and which no slot declares.
 */
export type EdgeClass = "flow" | "holds" | "shape" | "data";

/**
 * What a line of a body is.
 *
 * The first four are ORDERED entries of an array — a step, an entry-list item,
 * a boot target, a repeat — and reordering one is the point of drawing them. A
 * `reference` row is a template body's dispatch slot (`invoke:` / `provide:`).
 * `inline` is an older engine's row for a declaration written at a site; this
 * one draws such a declaration as an `inline` NODE docked on its host row or
 * port slot, and emits no `inline` row. See {@link isOrderedRow}.
 *
 * `export` is not a position either, for a different reason: a library's
 * `exports.kinds` / `exports.resources` is a SET. Nothing reads an earlier
 * export, so no entry is before any other, and offering a "move up" on one
 * would be an affordance over a distinction that does not exist.
 */
export type RowKind = "step" | "entry" | "target" | "repeat" | "inline" | "reference" | "export";

/**
 * Rows that are ordered entries of their array.
 *
 * A consumer offering reorder, removal or an index must ask — a `reference`
 * row (and an older engine's `inline` row) carries an `index` of 0 and an
 * `array` that mean nothing like what they mean on a step.
 */
export function isOrderedRow(row: GraphRow): boolean {
  return row.kind === "step" || row.kind === "entry" || row.kind === "target" || row.kind === "repeat";
}

/** One occupancy of a port: the concrete site, and the name it holds. */
export interface PortSlot {
  /** Concrete path of this site (`mounts[1].mount`), the write target. */
  path: string;
  /** Referenced resource name, absent for an empty slot. */
  target?: string;
  /** Node id the name resolves to, absent when it resolves to nothing; the
   *  `inline` node when the site holds a declaration. */
  targetNode?: string;
  /** The site holds a declaration rather than a reference; `targetNode` is the
   *  `inline` node drawn for it. */
  inline?: boolean;
  /** On a slot this graph synthesized: what is written before a reference
   *  there, in order. Absent when nothing is. */
  members?: WriteMember[];
}

/** Another spelling of a folded list's new entry: where the reference is
 *  written, what it accepts, and what is written before it. */
export interface PortAlternative {
  path: string;
  refs: string[];
  members?: WriteMember[];
}

/** A reference slot the kind declares, filled or not. */
export interface GraphPort {
  /** Field-map path with `[]` / `{}` markers — the port's identity on its node. */
  slot: string;
  /** Accepted `x-telo-ref` constraints, canonicalized. */
  refs: string[];
  /** Roles a target may have — what validates a wire. */
  roles: string[];
  /** The slot traverses at least one array, so it takes many targets. */
  array: boolean;
  class: EdgeClass;
  slots: PortSlot[];
  /** Concrete path a new array item would be written at. Array ports only. */
  addPath?: string;
  /** What is written before a reference at `addPath`, in order. Absent when
   *  nothing is. */
  addMembers?: WriteMember[];
  /** The other spellings of the new entry a folded list of references hides
   *  (a boot target's invoke step), each judged as `addPath` is. */
  addAlternatives?: PortAlternative[];
  /** This slot's occupancy is drawn as ROWS rather than as port slots — the
   *  slot sits inside a step body or an entry list, where order is semantic and
   *  the row is the thing a reader manipulates. */
  rowOwned?: boolean;
  /** The slot may hold a declaration written at the site rather than only a
   *  reference — the analyzer's own `acceptsInline` answer. Always set here;
   *  optional for a model an older engine served. */
  acceptsInline?: boolean;
}

/** One ordered entry inside a box. */
export interface GraphRow {
  /** Name-anchored identity, stable across insertion of a sibling. */
  id: string;
  kind: RowKind;
  /** What the manifest calls this line: a step's `name:`, or — for a
   *  `reference` row — the field holding it. Absent where the grammar offers
   *  neither (an unnamed route, an `inline` row, which is named by its kind). */
  name?: string;
  /** Concrete path of the row (`steps[0].do[1]`, `routes[2]`) — the write
   *  target, and what a position index is keyed by. */
  path: string;
  /** Concrete path of the array holding it, the reorder domain. */
  array: string;
  /** Lexical index within that array. */
  index: number;
  /** Nesting depth: 0 at the body's top level, +1 inside each branch. */
  depth: number;
  /** Row id of the enclosing row, when this one nests inside a branch. */
  parent?: string;
  /** Referenced name this row dispatches to, when it dispatches. */
  target?: string;
  /** Node id of that target, when it resolves. */
  targetNode?: string;
  /** JSON Pointer to this call's argument map, when the slot declares one. */
  inputs?: string;
  /** The values a matcher-role field holds (`{path: "/orders", method: "POST"}`)
   *  — what identifies an entry to a reader, and what its content key is
   *  derived from — as written-values (`written-value.ts`): a list in written
   *  order, an expression or a reference as `{ tag, source }`, a literal
   *  mapping as `{ map }`; a field left unwritten is absent. Untyped, so an
   *  expression's type never moves the id. Entry rows only. */
  match?: Record<string, WrittenValue>;
  /**
   * What this row IS, in the grammar's own words — `invoke`, `if/then/else`,
   * `while/do`, `switch/cases/default`, `try/catch/finally`, `throw`, `value`.
   *
   * Without it every statement in a body reads alike: a loop and a dispatch are
   * both a name and an arrow, so a reader has to open the source to find out
   * which is which. Read off the branch the step matches, so a kind declaring a
   * body of its own is described in the words its author chose.
   */
  variant?: string;
  /** The branch's title as its author wrote it — a label to render, never to
   *  parse. See `StepGraphNode.variantLabel`. */
  variantLabel?: string;
  /**
   * The expression deciding whether or how this row runs, as written — an
   * `if:`, a `while:`, a `switch:`, or a dispatch's `when:` guard.
   *
   * A step drawn without it says it is conditional and not on what, which for a
   * loop is the whole behaviour.
   */
  predicate?: string;
  /** The field holding {@link predicate} — `if`, `while`, `switch`, a
   *  dispatch's `when` — as the step grammar names it; a boot target's guard is
   *  `when`. Where a reader finds the expression: `<path>.<predicateField>`. */
  predicateField?: string;
  /**
   * The step arrays this step's grammar variant declares — `then`, `else`,
   * `elseif[i].then`, `do`, the written `cases.<key>`, `try`, `catch`,
   * `finally` — read off the step schema, each with the path it is written at
   * and whether it holds no step. An unwritten branch is listed too (`empty`),
   * so a row can be dropped into it. Absent for a row with none, and for a
   * model an older engine served. `addEntries`: the list's new entries, as a
   * row array's.
   */
  branches?: { path: string; empty: boolean; addEntries?: GraphNewEntry[] }[];
  /** This row declares an error branch — a field the kind annotated
   *  `x-telo-error-context`, which is where a raised code is discharged. Found
   *  by the annotation, so a third-party composer's `catches:` is seen too. */
  catches?: boolean;
  /**
   * Where this row's call is WRITTEN, and what may fill it.
   *
   * A row is the dispatch site a reader manipulates — a step's `invoke:`, a
   * route's `handler:`, a boot target — and until now the site was recoverable
   * only from an edge, so a row dispatching to nothing yet had no address at
   * all. That is exactly the row an editor has something to offer at: it is
   * where a reference is written, and where a new resource would be wired in.
   *
   * Absent for a row that dispatches nothing by grammar (a pure `value:` step).
   */
  dispatch?: {
    path: string;
    refs: string[];
    /** The slot holds a DECLARATION written at the site rather than a reference
     *  to one elsewhere — the `inline` node the row's `targetNode` names. A
     *  consumer offers different things at the two: nothing can be wired into an
     *  occupied declaration without destroying it, and a declaration is the one
     *  thing that can be given a name of its own. */
    inline?: boolean;
    /** The site may hold a declaration rather than only a reference. Always
     *  set here; optional for a model an older engine served. */
    acceptsInline?: boolean;
    /**
     * The row's OTHER sites — the same call, written a different way, under a
     * different constraint.
     *
     * A boot target is the case that forced it: the entry takes a bare
     * `!ref` to a `Telo.Executable | Telo.Service`, and it takes an invoke step
     * whose `invoke:` takes any `Telo.Executable`. Reporting only the first made
     * every `Telo.Operation` in the application unbootable from the editor —
     * legal in the manifest, and offered nowhere, since a slot with nothing to
     * put in it reads as an empty module rather than as a missing site.
     *
     * Primary first, and a site is listed once per CONSTRAINT: a boot target's
     * `ref:` accepts exactly what its bare form does, so the two are one site
     * and the bare spelling wins. Which spelling to write is a choice a reader
     * should not have to make, and the constraint is the only thing that
     * changes what may be written at all.
     */
    alternatives?: GraphDispatchSite[];
  };
  /** `repeat` rows: the loop a list item is. Identified by its source path
   *  and its ordinal among the list's repeats of that source. */
  repeat?: GraphRepeat;
  /** A step a template repeat emitted: its identity text, in place of a name. */
  emitted?: string;
  /** An older engine's `inline` row: the kind the declaration names. */
  declares?: string;
  /** An older engine's `inline` row: that kind resolved to no definition. */
  unknownKind?: boolean;
}

/** One site a row's call may be written at, and what may fill it. */
export interface GraphDispatchSite {
  path: string;
  refs: string[];
  /** The site may hold a declaration rather than only a reference. Always
   *  set here; optional for a model an older engine served. */
  acceptsInline?: boolean;
}

/** One alternative of a `!if` / `!switch`: the key it is written under
 *  (`then`, `else`, `default`, a case key; `absent` for the outcome of an `!if`
 *  with no `else:` whose condition is false) and, at a declaration position,
 *  the kind the branch declares. */
export interface GraphAlternative {
  key: string;
  kind?: string;
}

/** A choice drawn at a box: the alternatives it writes and the one the picked
 *  configuration selects (`null` when it selects none). At a declaration
 *  position the box is the choice — identified by its name, its kind the
 *  selected alternative's; in a field it names the field's path. */
export interface GraphChoice {
  /** `""` for the declaration itself, else the written path of the field. */
  path: string;
  tag: "if" | "switch";
  alternatives: GraphAlternative[];
  selected: string | null;
}

/** A `!for-each` as the graph draws it: one box (a family) or one row (a
 *  repeat in a list), never one per element. */
export interface GraphRepeat {
  /** The collection iterated, as written (`self.routes`). */
  source: string;
  /** The binding the loop declares, `each` when `as:` is omitted. */
  as: string;
}

/** An ordered array a node can hold rows in, whether or not any exist. */
export interface GraphRowArray {
  field: string;
  kind: RowKind;
  /**
   * What an entry of this list names, for a list whose entries are plain name
   * strings rather than references or objects: `resource` — an instance,
   * `kind` — a kind. An entry is written bare for one the module declares, or
   * `<Alias>.<Name>` for one reached through the import aliased `<Alias>`;
   * never as a `!ref`. Absent for every other list.
   */
  names?: "resource" | "kind";
  /**
   * The list's new entries: one per branch of its item's `oneOf` / `anyOf`, or
   * one where the item has none, each judged — stated only when every schema
   * issue its write adds sits at one of its `unfilled` paths. Empty where none
   * is. Absent from a model built without judging it.
   */
  addEntries?: GraphNewEntry[];
}

/** One way a list's next entry is written. */
export interface GraphNewEntry {
  /** Concrete path of the entry (`steps[3]`). */
  path: string;
  /** Written in order, the entry itself last: the grammar's fresh name where
   *  it names every entry, each required member that has one value, and every
   *  other required member as null. */
  members: WriteMember[];
  /** The branch's identity, as a row of the entry reads it: its required keys,
   *  sorted, joined by `+` (`if+then`). Absent off a union. */
  variant?: string;
  /** The branch's `title`, as written — a label, never parsed. */
  variantLabel?: string;
  /** Concrete paths written null for the author to fill, in written order;
   *  empty for a complete entry. */
  unfilled: string[];
}

/** A resource, the module root, or a declaration owned by either. */
export interface GraphNode {
  /** `<kind>\0<name>` for a module-level resource — the call graph's own id, so
   *  a consumer holding one can address the other. */
  id: string;
  kind: string;
  name: string;
  /** The kind's role, absent when the kind does not resolve — an unresolved
   *  import, a kind with no definition. A view must render it as unknown rather
   *  than guessing a placement it would have to take back. */
  role?: string;
  /**
   * `<module>.<Kind>` — what `kind` NAMES, resolved.
   *
   * `kind` is the string the author wrote, and it is written in the DECLARING
   * module's alias scope: a library declares its own instances as
   * `kind: Self.WriteLine`, and `Self` means that library. Carried into a
   * flattened application the spelling survives and resolves to nothing there,
   * so every consumer joining on a kind — does this slot accept it, which
   * instances does this kind have, what schema does the form use — silently
   * missed a whole imported library.
   *
   * Absent when the kind is already canonical, and when it resolves to nothing
   * (which `unknownKind` says).
   */
  canonicalKind?: string;
  /** The kind resolved to no definition at all. */
  unknownKind?: boolean;
  ownership: NodeOwnership;
  /** Node that owns this declaration — set for `inline` and `scoped`. An
   *  `inline` node's owner is its IMMEDIATE holder: a box, or another `inline`
   *  node it is written inside. */
  owner?: string;
  /** Site on the owner that declares it (`/with`, `mounts[0].mount`) — for an
   *  `inline` node, the concrete path on the owner it is written at. */
  ownerSite?: string;
  /** Module that declared it, when stamped. */
  module?: string;
  /** True when the declaring module is not the entry module — an instance
   *  reached across an import boundary. */
  external?: boolean;
  /** Import alias the entry module reaches it under, when it is external and
   *  one alias points at its module. What a boundary box is labelled by, and
   *  what a reference to it is written with. */
  alias?: string;
  ports: GraphPort[];
  rows: GraphRow[];
  /**
   * The ordered arrays this kind can hold rows in, whether or not any exist.
   *
   * Declared rather than observed, for the same reason a port is: a server with
   * no mounts still HAS mounts, and a canvas that lists only what is there
   * offers no way to add the first one. Each is a field name plus what its rows
   * would be.
   */
  rowArrays: GraphRowArray[];
  /** What invoking this can raise, resolved along its own call graph — the
   *  error contract a caller has to render or let escape. `unbounded` means the
   *  union could not be closed statically, so a catch-all is required. */
  throws?: { codes: string[]; unbounded: boolean };
  /** The module root, which owns `targets` and the module's own config. */
  root?: boolean;
  /** What a root stands for where it is not the module document itself: a
   *  template body's root is the definition (`{ kind: "Telo.Definition",
   *  name }`), while `kind` / `name` stay the boot root's own identity. */
  display?: { kind: string; name: string };
  /** This box is a declaration-position `!if` / `!switch`. */
  choice?: GraphChoice;
  /** Choices written in this box's fields. */
  choices?: GraphChoice[];
  /** This box is a family: one name, one member per element of the source. */
  family?: GraphRepeat;
}

/** A reference site, classed. */
export interface GraphEdge {
  /** Stable within the graph: source, slot and site. */
  id: string;
  /** Node id of the declaring resource — never a step, since a step is a ROW of
   *  its owner here rather than a node. `row` says which row declared it. */
  from: string;
  /** Node id of the target, absent when the name resolves to nothing. */
  to?: string;
  /** The referenced name as written, always present — a `!ref` to a name that
   *  does not exist is a real edge some other pass reports, and dropping it
   *  would make the graph disagree with the manifest about what was written. */
  toName: string;
  class: EdgeClass;
  /** The declared uses at this site, unreduced. */
  use: RefUse[];
  /** Field-map path of the slot — part of the edge's identity, so two slots
   *  naming one target are two edges. */
  slot: string;
  /** Concrete path of the site. */
  path: string;
  /** Row this edge leaves from, when a row declares it. */
  row?: string;
  /** JSON Pointer to this call's argument map, when declared. */
  inputs?: string;
  /** The edge is a boot target of the module root: ordered, and the reason the
   *  target runs at all. */
  boot?: boolean;
  /** The target is declared inside the source's own scope. */
  scoped?: boolean;
  /** A call the slot's `callsCoReferrers` adds to a co-referrer of its target:
   *  nothing written at `path` names the target. */
  coReferrer?: boolean;
  /** Data edges only: the access chain as written (`resources.db.status.port`),
   *  so a reader is told WHAT is read rather than only that something is. */
  read?: string;
  /** Module-call edges only: the function as the call names it — bare for one of
   *  the module's own, `<Alias>.<name>` through an import. A call is written in
   *  an expression, so these edges leave from no port (`slot` is `cel`). */
  call?: string;
  /**
   * A trigger edge outside the declaring resource's entry lists: the values its
   * kind's top-level `matcher` fields hold (`{every: "5m"}`), in the shape an
   * entry row's `match` takes. Absent when the kind declares none. An edge
   * inside an entry list is labelled by its row's `match` instead.
   */
  match?: Record<string, WrittenValue>;
}

/**
 * A genuine containment: a set of nodes something else encloses.
 *
 * Reference reachability is NOT containment — that mistake is what drew a mount
 * as a child of its server while the slot said `dependency`. The three that ARE:
 * an **inline** declaration and a **scope**'s resources exist nowhere but their
 * owner's YAML, and a **zone** is a region of execution every dispatch inside it
 * runs within.
 */
export interface GraphRegion {
  id: string;
  kind: "inline" | "scope" | "zone";
  /** Node whose declaration encloses the members. */
  owner: string;
  /** Site on the owner (`/with`, `invoke`, `steps`). */
  site: string;
  /** Node ids inside. */
  members: string[];
  /** Zone regions only: what the region GUARANTEES about its contents, as the
   *  declaring kind wrote it — the attribute name mapped to the author's
   *  reason, which a consumer quotes rather than paraphrases. */
  attributes?: Readonly<Record<string, string>>;
  /** Zone regions only: dispatches inside the region the zone does NOT extend
   *  through — a detached call, an inbound trigger. Recorded because the site is
   *  inside the region even though its target is not. */
  boundaries?: { from: string; toName: string; escaping: string[] }[];
}

/**
 * A kind declaration — the second plane.
 *
 * Kept apart from the instance nodes rather than mixed in: a `Telo.Definition`
 * is a TYPE, and drawing it among the instances would put things that exist at
 * runtime and things that do not on one surface with nothing separating them.
 * A module that declares only kinds has this plane and no other, which is why
 * it is a first-class list rather than a flag on a node.
 */
export interface GraphKind {
  /** Canonical `<module>.<Name>` — what a `kind:` resolves to. */
  id: string;
  name: string;
  module?: string;
  /** Non-instantiable: the contract has no default implementation. */
  abstract: boolean;
  /** The nearest role along `extends`. */
  role?: string;
  /** Canonical id of the kind this one specializes, when it resolves. */
  extendsId?: string;
  /** The `extends` target as WRITTEN, kept when it resolves to nothing — an
   *  unresolved parent is a fact about the manifest, not a reason to draw the
   *  kind as having none. */
  extendsName?: string;
  /** Ids of the instance nodes declared of this kind — the join between the
   *  two planes. */
  instances: string[];
  /** Declares a body of its own (`resources:` / `invoke:` / `run:` / `provide:`)
   *  rather than naming a controller — the kind's interior. */
  template: boolean;
  /** Declared by the entry module rather than reached through an import. */
  own: boolean;
  /** Listed in the entry module's `exports.kinds`, so an importer may construct
   *  one. Undefined for a kind this module did not declare, whose gate is its
   *  own library's to state. */
  exported?: boolean;
  /** A kind of the built-in vocabulary a module may declare (`Telo.<Name>`). */
  builtin?: true;
}

export interface ModuleGraph {
  /** The module root, when one was supplied. */
  root?: GraphNode;
  nodes: GraphNode[];
  edges: GraphEdge[];
  regions: GraphRegion[];
  /** The kind plane — every kind declaration in scope, and the built-in
   *  vocabulary's declarable kinds. */
  kinds: GraphKind[];
  nodeById(id: string): GraphNode | undefined;
  edgesFrom(id: string): GraphEdge[];
  edgesTo(id: string): GraphEdge[];
}

/**
 * A hold whose target is ambient infrastructure — the collapse candidate.
 *
 * Stated here rather than in the view because it is the rule the plan fixes,
 * and two hosts applying it differently would disagree about which edges exist:
 * a hold into a shared connection or store is fan-in that swamps a layout and
 * carries no structure, while a hold BETWEEN working resources is the
 * application's spine — a server holding its mounts — and demoting the second
 * with the first is exactly the mistake this replaces.
 */
/**
 * Is anything reaching this declaration at all?
 *
 * "Declared, referenced by nothing, in no `targets`" — the resource a reader
 * cannot otherwise tell apart from a wired one, since a manifest states no
 * difference between the two. Every incoming edge counts, not only flow: a
 * connection is HELD rather than called, and reading it as unwired would mark
 * every provider in the module. An owned declaration is reached by its owner,
 * and the root is what reaches everything else.
 *
 * A declaration this module did not write is NEVER unwired, however little it
 * is used here. An imported library exports what it exports, and the flatten
 * forwards all of it; "nothing references this" would be a true sentence about
 * an unused export and a useless one, since the reader cannot act on it — the
 * declaration is not theirs to remove.
 */
export function isUnwired(node: GraphNode, graph: ModuleGraph): boolean {
  if (node.root || node.external) return false;
  if (node.ownership === "inline" || node.ownership === "scoped") return false;
  return graph.edgesTo(node.id).length === 0;
}

export function isAmbientHold(edge: GraphEdge, graph: ModuleGraph): boolean {
  if (edge.class !== "holds" || !edge.to) return false;
  const target = graph.nodeById(edge.to);
  return isAmbientRole(target?.role);
}

/**
 * Roles whose resources are AMBIENT: held and read, never run, and never drawn
 * as the target of a line. A view classification, not a dispatch: a mount and
 * a shape share the entry point `none` and draw differently.
 *
 * Exported because the view partitions on the same fact — which boxes go off
 * the canvas into the drawer — and two spellings of it is how a host ends up
 * collapsing a hold the other still draws an edge for.
 */
export const AMBIENT_ROLES: ReadonlySet<string> = new Set([
  "Telo.Provider",
  "Telo.Type",
]);

/** Is this an ambient declaration — held and read rather than run? */
/** A definition's role: the effective kind's where the deps answer one, else
 *  the role it is or directly extends. */
function roleOfDefinition(deps: ModuleGraphDeps, definition: ResourceDefinition): string | undefined {
  const effective = deps.effectiveKind?.(definition);
  if (effective) return effective.role;
  const name = definition.metadata?.module === "Telo" ? `Telo.${definition.metadata.name as string}` : undefined;
  if (name && isRole(name)) return name;
  return typeof definition.extends === "string" && isRole(definition.extends) ? definition.extends : undefined;
}

export function isAmbientRole(role: string | undefined): boolean {
  return !!role && AMBIENT_ROLES.has(role);
}

/** Uses that transfer control, so the site is drawn as flow. */
const FLOW_USES: ReadonlySet<string> = new Set([
  "call",
  "detached",
  "trigger.inbound",
  "trigger.consumer",
]);

/**
 * The class a site is drawn as.
 *
 * A slot declaring NO use reads as flow, the same conservative direction the
 * call graph takes: the cost of a false "control reaches here" is an edge drawn
 * more prominently than it deserved, while the cost of a false "it never does"
 * is a call the picture denies exists.
 */
export function edgeClassOf(use: readonly RefUse[]): EdgeClass {
  if (use.length === 0) return "flow";
  if (use.some((u) => FLOW_USES.has(u))) return "flow";
  if (use.includes("dependency" as RefUse)) return "holds";
  return "shape";
}

/** What the projection needs from a registry, as a structural contract — so it
 *  folds over stubs in tests and over the real registry in a host, and so this
 *  module imports no registry class. */
export interface ModuleGraphDeps {
  /** Every reference slot a resource's kind declares, filled or not, with the
   *  union of the uses every slot at the pattern can take. */
  refFields(resource: ResourceManifest): {
    path: string;
    isArray: boolean;
    refs: string[];
    roles: string[];
    uses: RefUse[];
    /** The slot's `callsCoReferrers`, when it declares one. */
    callsCoReferrers?: CoReferrerCall;
    /** The slot, on this resource, may hold a declaration written at the site. */
    acceptsInline: boolean;
  }[];
  /** A step of this resource's step bodies may hold a declaration written at
   *  its dispatch slot. */
  stepTargetsAcceptInline(resource: ResourceManifest): boolean;
  /** Each shared-grammar step list the resource's kind declares (`field`), the
   *  reference slots its invoke step dispatches through, and the field naming
   *  each step where the grammar requires one — what a new step is written
   *  with, which the reference reach does not enter. Optional: without it a
   *  step list states no add site. */
  stepListSlots?(resource: ResourceManifest): {
    field: string;
    nameField?: string;
    slots: { key: string; refs: string[]; roles: string[]; uses: RefUse[] }[];
  }[];
  /** The steps a declaration's step bodies hold and the references they write
   *  — the call graph's own walk, for a declaration written inline at a site,
   *  which is no node of the call graph. */
  declarationSteps(declaration: ResourceManifest): {
    steps: readonly StepFact[];
    places: readonly StepPlace[];
  };
  /** Every filled reference site of a resource — its concrete path, the
   *  declared slot (a `refFields` path) it is an occurrence of, and its value. */
  refSites(resource: ResourceManifest): { path: string; fieldPath: string; value: unknown }[];
  /** Every concrete position of a resource at or above one of its reference
   *  slots — the slot and each container on the way — with the declared slot
   *  it leads to, recursion unrolled to data depth. */
  refPositions(resource: ResourceManifest): { path: string; fieldPath: string; value: unknown }[];
  /** The resource's definition, resolved in its declaring module's scope. */
  definition(kind: string, module?: string): ResourceDefinition | undefined;
  /** What a definition means along `extends`. Optional: without it a
   *  definition is read as written. */
  effectiveKind?(definition: ResourceDefinition): { schema?: Record<string, any>; role?: string } | undefined;
  /** The schema issues validating a resource reports — the validation behind
   *  `SCHEMA_VIOLATION` — and the registered shapes its kind's `$ref`s name,
   *  which a write site the graph makes up is judged by. Optional: without it
   *  a site is judged by the fill rule and union selection alone. */
  writeJudge?: {
    issues(resource: ResourceManifest): readonly { path: string; message: string }[] | undefined;
    namedShape(id: string): Record<string, any> | undefined;
  };
  /** Where the resource holds inline declarations and how its fields are
   *  evaluated — what decides where its CEL sees a scope's members. */
  celScopeHolder(resource: ResourceManifest): CelScopeHolder;
  /** What invoking this resource can raise. Optional: a host without the
   *  resolver gets nodes with no error contract rather than a wrong one. */
  throwsOf?(manifest: ResourceManifest): { codes: string[]; unbounded: boolean } | undefined;
  /** Import aliases pointing at a module, so a reference written across the
   *  boundary as `!ref <Alias>.<name>` resolves to the instance it names. The
   *  call graph resolves bare names only — correct for a name declared here,
   *  and the reason every cross-module reference otherwise reads as dangling. */
  aliasesForModule(module: string): string[];
}

export interface BuildModuleGraphOptions {
  /** The module doc (`Telo.Application` / `Telo.Library`), which is not a
   *  resource but owns `targets` and is the boot root. */
  root?: ResourceManifest;
  /** Module name of the entry module, so an instance declared elsewhere is
   *  marked external rather than being told apart by a heuristic. */
  entryModule?: string;
  /** The kind whose instance a `self.<field>` forward reads — set for a
   *  template body, where a reference slot holding exactly `self.<path>` names
   *  what the instance supplies. Each forwarded top-level field becomes a
   *  `forwarded` node of this kind, named by the field. */
  forwardsOf?: string;
  /** Set by {@link templateModule} when `root` is a template body's: what the
   *  root is displayed as, and the one field it dispatches through when it has
   *  one. Never read off the manifest, which an author writes. */
  templateRoot?: TemplateRoot;
  /** The configuration the choices are expanded in. A set with no choice
   *  ignores it. */
  configuration?: Readonly<Record<string, unknown>>;
}

/**
 * Documents that declare a TYPE or a module rather than an instance.
 *
 * The flattened analysis carries every imported library's definitions beside
 * its instances, so without this the instance plane fills with the abstracts a
 * dependency happens to declare (a connection, an encoder) — boxes for
 * things that never exist at runtime, drawn among the things that do. They are
 * the kind plane's, which is a separate surface. The module docs are here too:
 * the entry module's is minted as the ROOT, and an imported library's is not an
 * instance at all.
 */
const isDeclarationDocument = (manifest: ResourceManifest): boolean =>
  manifest.kind === "Telo.Import" ||
  manifest.kind === "Telo.Application" ||
  manifest.kind === "Telo.Library" ||
  isKindDocument(manifest);

const moduleOf = (manifest: ResourceManifest): string | undefined =>
  (manifest.metadata as { module?: string } | undefined)?.module;

/** A definition's schema as its instances are written against it. */
const kindSchemaOf = (
  deps: ModuleGraphDeps,
  definition: ResourceDefinition | undefined,
): Record<string, any> | undefined =>
  definition && (deps.effectiveKind?.(definition) ?? (definition as { schema?: Record<string, any> })).schema;

/** The canonical id of a resolved kind definition — where it was declared plus
 *  what it is called there, which is the one spelling every module agrees on. */
const canonicalKindOf = (definition: ResourceDefinition | undefined): string | undefined => {
  const metadata = definition?.metadata as { module?: string; name?: string } | undefined;
  if (!metadata?.name) return undefined;
  return metadata.module ? `${metadata.module}.${metadata.name}` : metadata.name;
};

interface InlineOrigin {
  parentKind: string;
  parentName: string;
  pathFromParent: string;
  keysFromParent?: (string | number)[];
}

const originOf = (manifest: ResourceManifest): InlineOrigin | undefined =>
  (manifest.metadata as { xTeloOrigin?: InlineOrigin } | undefined)?.xTeloOrigin;

const isForwardedExport = (manifest: ResourceManifest): boolean =>
  (manifest.metadata as { forwardedExport?: boolean } | undefined)?.forwardedExport === true;

const isInjected = (manifest: ResourceManifest): boolean =>
  (manifest.metadata as Record<string, unknown> | undefined)?.["xTeloInjected"] === true;

/** Stamped by {@link templateModule} on a module resource a body references. */
const ENCLOSING_STAMP = "xTeloEnclosing";

const isEnclosing = (manifest: ResourceManifest): boolean =>
  (manifest.metadata as Record<string, unknown> | undefined)?.[ENCLOSING_STAMP] === true;

/** Stamped by {@link templateModule} on the declaration standing for a
 *  template body's `!if` / `!switch` entry. */
export const CHOICE_STAMP = "xTeloGraphChoice";
/** The kind a choice's id is spelled with in place of the kind it declares. */
const CHOICE_KIND = "!choice";
/** Stamped by {@link templateModule} on the declaration standing for a
 *  template body's family. */
export const FAMILY_STAMP = "xTeloGraphFamily";

/** The loop a list item is, when it is a `!for-each`. */
function repeatOf(item: unknown): GraphRepeat | undefined {
  if (!isExpansionSentinel(item) || item.__expand !== "for-each") return undefined;
  const body = item as Record<string, unknown>;
  const source = body.in;
  return {
    source: isTaggedSentinel(source) ? source.source : typeof source === "string" ? source : canonicalJson(source),
    as: typeof body.as === "string" ? body.as : "each",
  };
}

/** The identity of a repeat row: its source path, then its ordinal among the
 *  repeats of that source in the container. */
function repeatKey(repeat: GraphRepeat, seen: Map<string, number>): string {
  const ordinal = seen.get(repeat.source) ?? 0;
  seen.set(repeat.source, ordinal + 1);
  return `${repeat.source}#${ordinal}`;
}

/** A forwarded field's node id — led by a separator no kind or module name
 *  starts with, so it cannot collide with a resource's. */
const forwardedNodeId = (field: string): string => `\0self\0${field}`;

/**
 * A short, stable key over a value's shape.
 *
 * FNV-1a over canonical JSON: what is wanted is that the same written entry
 * keeps the same identity when a sibling is inserted above it, which a hash of
 * the entry's own content gives and an index cannot. Collisions are resolved by
 * declaration order at the call site, so two byte-identical rows stay
 * distinguishable without either one's identity depending on the other's
 * position.
 */
export function contentKey(value: unknown): string {
  const json = canonicalJson(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/** Mints ids that are unique without being positional: the name where one
 *  exists, a content key where none does, and a `~n` suffix only when two
 *  siblings are genuinely indistinguishable. */
class IdMinter {
  private readonly used = new Set<string>();

  mint(base: string): string {
    if (!this.used.has(base)) {
      this.used.add(base);
      return base;
    }
    for (let n = 2; ; n++) {
      const candidate = `${base}~${n}`;
      if (!this.used.has(candidate)) {
        this.used.add(candidate);
        return candidate;
      }
    }
  }
}

/** An entry list as the topology-role reader declares it, plus the sub-fields
 *  that discharge a raised code. No kind is named: a third-party router
 *  declaring the same roles renders identically. */
interface EntryListSpec extends EntryListDeclaration {
  /** Sub-fields annotated `x-telo-error-context` — where an entry discharges a
   *  raised code. */
  errorBranches: string[];
}

/**
 * Does this field hold the branch that DISCHARGES a raised error?
 *
 * Two annotations mark one, from two layers, and both are read: the shared CEL
 * one (`x-telo-error-context`, which types the `error` variable inside a
 * `catch:`) and the dispatch outcome vocabulary (`x-telo-outcome-list: catches`,
 * which an HTTP-style router uses to render a code as a response). Neither is a
 * field NAME, so a third-party composer spelling its branch differently is seen
 * as long as it annotates it; recognizing only one would silently mark every
 * route in the standard library as handling nothing.
 */
function isErrorBranch(schema: Record<string, any> | undefined): boolean {
  return (
    schema?.["x-telo-error-context"] !== undefined ||
    schema?.["x-telo-outcome-list"] === "catches"
  );
}

function entryListSpecsOf(rootSchema: Record<string, any> | undefined): EntryListSpec[] {
  return entryListsOf(rootSchema).map((list) => ({
    ...list,
    errorBranches: propertySchemas(list.items ?? {})
      .filter(([, subSchema]) => isErrorBranch(subSchema))
      .map(([subKey]) => subKey),
  }));
}

/** A value written AT a ref slot that declares a resource rather than naming
 *  one — `{kind, …config}` without the resolved-reference marker. */
function isInlineDeclaration(value: unknown): boolean {
  if (isRefSentinel(value)) return false;
  // The shape test itself is `resolved-reference.ts`'s — one reader for "is this
  // a declaration rather than a reference", since the extraction pass keys on
  // the same answer and a second opinion here would decide differently.
  return isInlineDeclarationValue(value);
}

/** The referenced name a ref value carries, across both written forms: an
 *  unresolved `!ref <name>` sentinel and the resolved reference
 *  `resolveRefSentinels` rewrites it into. */
function refName(value: unknown): string | undefined {
  if (isRefSentinel(value)) return refSentinelTarget(value)?.name;
  return isResolvedReference(value) ? value.name : undefined;
}

/**
 * Fold a manifest set into the module graph.
 *
 * The call graph supplies what calls what — including the scoped nodes and step
 * bodies it already discovers — and this pass adds what a picture needs and a
 * call graph has no reason to carry: declared-but-empty ports, ownership,
 * ordered rows, region membership, and the reduction of six uses to three
 * classes.
 */
export function buildModuleGraph(
  resources: ResourceManifest[],
  callGraph: CallGraph,
  deps: ModuleGraphDeps,
  options: BuildModuleGraphOptions = {},
): ModuleGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const regions: GraphRegion[] = [];
  const byId = new Map<string, GraphNode>();
  const rowIdByPath = new Map<string, string>();
  /** References written inside inline declarations, resolved once every node
   *  exists — a declaration may name a resource declared later in the file. */
  const inlineEdgeSeeds: InlineEdgeSeed[] = [];
  /** Each declaration written inline at a site, by its node id. */
  const writtenInline = new Map<string, WrittenInline>();
  /** Each box's inline declarations at any depth, by their path in the box —
   *  what an edge the box's own walks found inside one is re-homed by. */
  const inlineSitesByBox = new Map<string, { path: string; node: string }[]>();
  /** The inline node written at `<holder id>\0<site path>`. */
  const inlineNodeAt = new Map<string, string>();

  const add = (node: GraphNode): GraphNode => {
    nodes.push(node);
    byId.set(node.id, node);
    return node;
  };

  // --- the module root -------------------------------------------------------
  // Not a resource: it owns `targets` and the module's own configuration, and
  // the call graph deliberately skips it. Minting it here is what makes a boot
  // target an ordinary edge rather than a fact a consumer has to fetch from
  // somewhere else.
  let root: GraphNode | undefined;
  const rootDispatch = options.root ? options.templateRoot?.dispatch : undefined;
  if (options.root) {
    const name = (options.root.metadata?.name as string | undefined) ?? "";
    const module = moduleOf(options.root);
    const display = options.templateRoot?.display;
    root = add({
      id: resourceId(options.root.kind as string, name),
      kind: options.root.kind as string,
      name,
      ownership: "root",
      ...(module ? { module } : {}),
      ...(display ? { display } : {}),
      ports: [],
      rows: [],
      // What the module root lists depends on what KIND of root it is. An
      // Application's boot targets are an ordered list it always has, empty or
      // not — but `targets:` is FORBIDDEN on a `Telo.Library`, so stamping it
      // unconditionally drew a library an affordance for a field it may not
      // have. A library's lists are its public surface instead, and a template
      // body dispatching through one slot has that slot and no list.
      rowArrays: rootDispatch
        ? []
        : isApplicationRoot(options.root)
        ? [{ field: "targets", kind: "target" }]
        : [
            { field: "exports.kinds", kind: "export", names: "kind" },
            { field: "exports.resources", kind: "export", names: "resource" },
            { field: "exports.browser", kind: "export" },
          ],
      root: true,
    });
  }

  // --- resource nodes --------------------------------------------------------
  // Minted from the MANIFEST LIST, not from the call graph's node map.
  //
  // The call graph keys a resource by `(kind, name)`, which is unique within one
  // module and not across a flattened set: two libraries each exporting an
  // router named `routes` collapse onto one node there, and a picture built
  // from that map draws one box for two declarations. Minting here from the
  // manifests keeps both, qualified by their declaring module. What is still the
  // call graph's — steps and edges — is translated through `projectedId`, and
  // the collapsed twin's own edges are missing from it; its ports and rows are
  // read from its manifest here, so the box is drawn and wired correctly and
  // only the edges the call graph lost are absent.
  // One id scheme, the call graph's — a resource name is module-scoped, so the
  // module is part of the identity wherever one is stamped. Stating it here a
  // second way is how the two halves would disagree about which box an edge
  // arrives at.
  // A declaration-position choice keeps one identity whatever kind a
  // configuration gives it.
  const idOf = (manifest: ResourceManifest): string => {
    const stamped = manifest.metadata as Record<string, unknown> | undefined;
    return stamped?.xTeloChoice || stamped?.[CHOICE_STAMP]
      ? nodeIdFor({ ...manifest, kind: CHOICE_KIND } as ResourceManifest)
      : nodeIdFor(manifest);
  };

  const manifestById = new Map<string, ResourceManifest>();
  for (const manifest of resources) {
    const name = manifest.metadata?.name;
    if (typeof name !== "string" || !manifest.kind || isDeclarationDocument(manifest)) continue;
    if (root && manifest === options.root) continue;
    // Carried across an import only so a contract resolves; nothing in this
    // module declares or reaches it.
    if (isForwardedShape(manifest)) continue;
    const id = idOf(manifest);
    if (byId.has(id)) continue;
    add(projectResource(id, manifest, deps, options));
    manifestById.set(id, manifest);
  }

  // Call-graph node id → the node it designates here, so a step or an edge the
  // call graph produced lands on the box this pass minted.
  const projectedId = new Map<string, string>();
  const scopedIdByKey = new Map<string, string>();
  const scopedByOwner = new Map<string, Map<string, string[]>>();
  /** Each owner's scopes, by field, with the regions their names resolve in. */
  const scopeRegionsByOwner = new Map<string, Map<string, readonly (readonly string[])[]>>();
  for (const graphNode of callGraph.nodes.values()) {
    if (graphNode.type !== "resource") continue;
    if (isDeclarationDocument(graphNode.manifest)) continue;
    if (graphNode.scoped) {
      // A `with:`-scoped resource is declared inside another's body, so it is in
      // no manifest list of its own — the call graph is where it exists.
      //
      // One declaration, one box: the call graph keys a scoped node by the
      // scope POINTER, and `x-telo-scope` lists every region a scoped name
      // resolves in (`Telo.Sequence` names both `/steps` and `/targets`), so one
      // `with:` entry arrives once per pointer. The pointers say where the name
      // is visible, not where the resource was declared.
      const key = `${graphNode.scopeOwner ?? ""}#scope#${resourceId(graphNode.kind, graphNode.name)}`;
      const already = scopedIdByKey.get(key);
      if (already) {
        projectedId.set(graphNode.id, already);
        continue;
      }
      const node = add(projectResource(graphNode.id, graphNode.manifest, deps, options));
      scopedIdByKey.set(key, node.id);
      node.ownership = "scoped";
      if (graphNode.scopeOwner) node.owner = graphNode.scopeOwner;
      if (graphNode.scopeSite) node.ownerSite = graphNode.scopeSite;
      manifestById.set(node.id, graphNode.manifest);
      projectedId.set(graphNode.id, node.id);
      const owner = graphNode.scopeOwner;
      if (owner) {
        const sites = scopedByOwner.get(owner) ?? new Map<string, string[]>();
        const site = graphNode.scopeSite ?? "";
        sites.set(site, [...(sites.get(site) ?? []), node.id]);
        scopedByOwner.set(owner, sites);
        const regions = scopeRegionsByOwner.get(owner) ?? new Map<string, readonly (readonly string[])[]>();
        regions.set(site, graphNode.scopeRegions ?? []);
        scopeRegionsByOwner.set(owner, regions);
      }
      continue;
    }
    projectedId.set(graphNode.id, idOf(graphNode.manifest));
  }
  // A scoped node's owner is a call-graph id; translate it now that every
  // resource node has one.
  for (const node of nodes) {
    if (node.ownership === "scoped" && node.owner) {
      node.owner = projectedId.get(node.owner) ?? node.owner;
    }
  }
  for (const [owner, sites] of [...scopedByOwner]) {
    const translated = projectedId.get(owner);
    if (translated && translated !== owner) {
      scopedByOwner.delete(owner);
      scopedByOwner.set(translated, sites);
      scopeRegionsByOwner.set(translated, scopeRegionsByOwner.get(owner)!);
      scopeRegionsByOwner.delete(owner);
    }
  }

  // Inline children: the extraction stamps the parent and the path it was
  // written at, so ownership is read off the declaration rather than guessed
  // from a name pattern. The stamp names the parent by `(kind, name)`, so it is
  // translated through the same table a call-graph id is — and, where the
  // extraction carries its parent's module stamp, qualified by it, since a
  // stamped parent's id is module-scoped.
  const inlineByOwner = new Map<string, Map<string, string[]>>();
  for (const node of nodes) {
    if (node.ownership !== "inline" || !node.owner) continue;
    const qualified = node.module ? `${node.module}\0${node.owner}` : undefined;
    node.owner =
      projectedId.get(node.owner) ??
      (qualified && byId.has(qualified) ? qualified : node.owner);
    const sites = inlineByOwner.get(node.owner) ?? new Map<string, string[]>();
    const site = node.ownerSite ?? "";
    sites.set(site, [...(sites.get(site) ?? []), node.id]);
    inlineByOwner.set(node.owner, sites);
  }

  for (const [owner, sites] of inlineByOwner) {
    for (const [site, members] of sites) {
      regions.push({ id: `${owner}#inline:${site}`, kind: "inline", owner, site, members });
    }
  }
  for (const [owner, sites] of scopedByOwner) {
    for (const [site, members] of sites) {
      regions.push({ id: `${owner}#scope:${site}`, kind: "scope", owner, site, members });
    }
  }

  // Execution zones: a region every dispatch inside runs within. Read from the
  // containment walk rather than re-derived, so what the editor draws and what
  // `telo check` enforces are the same region — including one declaring no
  // attributes, which is still a zone.
  for (const zone of findZoneProviders(
    callGraph,
    (kind, module) => deps.definition(kind, module),
    (definition) => kindSchemaOf(deps, definition),
  )) {
    const owner = projectedId.get(zone.provider.id) ?? zone.provider.id;
    if (!byId.has(owner)) continue;
    const members: string[] = [];
    for (const [id, contained] of zone.contents) {
      // A step is a ROW of its owner here, so a zone reaching one is a zone
      // reaching the resource whose body declares it.
      const memberId =
        contained.node.type === "step"
          ? (projectedId.get(contained.node.owner) ?? contained.node.owner)
          : (projectedId.get(id) ?? id);
      if (memberId !== owner && byId.has(memberId) && !members.includes(memberId)) {
        members.push(memberId);
      }
    }
    const boundaries = zone.boundaries.map((b) => ({
      from: projectedId.get(b.from.id) ?? b.from.id,
      toName: b.edge.toName,
      escaping: b.escaping,
    }));
    regions.push({
      id: `${owner}#zone:${zone.slot}`,
      kind: "zone",
      owner,
      site: zone.slot,
      members,
      attributes: zone.attributes,
      ...(boundaries.length > 0 ? { boundaries } : {}),
    });
  }

  // --- rows ------------------------------------------------------------------
  // Steps come from the call graph, which owns the analyzer's only step-array
  // recursion; entry lists and boot targets are read here, since neither is a
  // step body and neither has a node of its own.
  const callGraphIdByNode = invertProjectedIds(projectedId);
  // The concrete paths of a resource's filled reference sites — what decides
  // that a matcher value is a reference. Read once per node, on demand.
  const refSitePaths = new Map<string, ReadonlySet<string>>();
  const refSitePathsOf = (nodeId: string, manifest: ResourceManifest): ReadonlySet<string> => {
    let paths = refSitePaths.get(nodeId);
    if (!paths) {
      paths = new Set(deps.refSites(manifest).map((site) => site.path));
      refSitePaths.set(nodeId, paths);
    }
    return paths;
  };
  const callGraphIdOf = (nodeId: string): string => callGraphIdByNode.get(nodeId) ?? nodeId;
  const stepSources = new Map<string, readonly StepSource[]>();
  /** A node's steps: the call graph's for a box, its own walk's for an inline
   *  declaration (recorded when it is minted). */
  const stepsOfNode = (node: GraphNode): readonly StepSource[] => {
    let found = stepSources.get(node.id);
    if (!found) {
      found = callGraph.steps(callGraphIdOf(node.id)).map((step) => ({ ...step, key: step.id, parentKey: step.parent }));
      stepSources.set(node.id, found);
    }
    return found;
  };
  const manifestOfNode = (node: GraphNode): ResourceManifest | undefined =>
    node.root ? options.root : (writtenInline.get(node.id)?.manifest ?? manifestById.get(node.id));

  for (const node of nodes) {
    const manifest = node.root ? options.root : manifestById.get(node.id);
    if (!manifest) continue;
    const definition = deps.definition(node.kind, node.module);
    const schema = kindSchemaOf(deps, definition);
    // The root's rows are its BOOT LIST and nothing else. `targets` carries the
    // step grammar, so the call graph mints a step node for every entry that is
    // not a bare `!ref` — and `listRows` already renders every shape an entry
    // takes, so collecting both listed an inline target twice. A step list's
    // bare references, which the call graph skips, are read by `listRows` too.
    if (node.root) {
      node.rows = rootDispatch
        ? [dispatchRow(node, manifest, rootDispatch, options.templateRoot?.accepts ?? [], rowIdByPath)]
        : isApplicationRoot(manifest)
          ? listRows(node, manifest, "targets", "target", schema, rowIdByPath)
          : exportRows(node, manifest, rowIdByPath);
      continue;
    }
    node.rowArrays = declaredRowArrays(schema);
    const minter = new IdMinter();
    node.rows = [
      ...withReferenceRows(
        stepRows(node, stepsOfNode(node), rowIdByPath, minter),
        node.rowArrays
          .filter((array) => array.kind === "step")
          .flatMap((array) =>
            listRows(node, manifest, array.field, "step", schema, rowIdByPath, minter, isWrittenReference),
          ),
      ),
      ...entryRows(node, manifest, schema, rowIdByPath, () => refSitePathsOf(node.id, manifest)),
    ];
  }

  // --- ports and edges -------------------------------------------------------
  const entryForms = new WeakMap<Record<string, any>, ItemForm[]>();
  for (const node of nodes) {
    const manifest = node.root ? options.root : manifestById.get(node.id);
    if (!manifest) continue;
    // A slot whose occupancy is DRAWN AS ROWS is not also a port: a route, a
    // boot target and a step are manipulated as the ordered thing they are, and
    // a second rendering of the same occupancy beside it is two controls for
    // one fact. Read off the DECLARED arrays, not the rows: an empty `mounts`
    // would otherwise be row-owned only once it had a mount in it, so a fresh
    // server showed both a port and an add control for the same list.
    const rowArrays = new Set(node.rowArrays.map((a) => a.field));
    // A dispatch root's one slot is its row; the boot root's kind has no other.
    const schema = kindSchemaOf(deps, deps.definition(node.kind, node.module));
    node.ports = node.root && rootDispatch ? [] : buildPorts(manifest, deps, rowArrays, schema, stepsOfNode(node));
    stateEntrySites(node, manifest, deps, schema, entryForms, stepsOfNode(node));
    if (node.root && options.templateRoot) {
      // Template expansion extracts a declaration written as a boot target.
      for (const port of node.ports) if (port.slot === "targets[]") port.acceptsInline = true;
    }
    const throws = deps.throwsOf?.(manifest);
    if (throws && (throws.codes.length > 0 || throws.unbounded)) node.throws = throws;
  }

  // A declaration the loader already extracted (`xTeloOrigin`) is docked at the
  // site it is written, as one read in place is: its owner's slot holds it.
  for (const node of nodes) {
    const owner = node.ownership === "inline" ? node.owner : undefined;
    const manifest = owner ? manifestById.get(node.id) : undefined;
    const origin = manifest && originOf(manifest);
    if (!owner || !origin) continue;
    const keys = origin.keysFromParent ?? parseConcretePath(origin.pathFromParent);
    if (!keys) throw new Error(`'${origin.pathFromParent}' is not a concrete path`);
    const site = concretePathOf(keys);
    inlineNodeAt.set(`${owner}\0${site}`, node.id);
    const slot = byId.get(owner)?.ports.flatMap((port) => port.slots).find((s) => s.path === site);
    if (!slot) continue;
    delete slot.target;
    slot.inline = true;
    slot.targetNode = node.id;
  }

  // --- declarations written inline at a site ---------------------------------
  // Each is a node of its own, owned by its immediate holder and docked on the
  // row or port slot it is written at. After the ports, because a route's
  // `handler:` is a port slot and its occupancy is what names the site. An
  // enclosing resource's references resolve in the module's scope, not the
  // body's, so nothing written in one is drawn.
  const forwarding = options.forwardsOf !== undefined;
  const declareInline = (holder: GraphNode, holderManifest: ResourceManifest, box: GraphNode, prefix: string): void => {
    const sites = inlineSitesOf(holder, holderManifest, stepsOfNode(holder), deps, rowIdByPath);
    const minter = new IdMinter();
    for (const site of sites) {
      const value = site.value;
      const kind = value.kind as string;
      const at = joinPath(prefix, site.path);
      const written = (value.metadata as { name?: unknown } | undefined)?.name;
      const id = site.row
        ? inlineIdUnderRow(site.row, site.path)
        : site.port!.array
          ? minter.mint(`${holder.id}#inline:${site.port!.slot}/${typeof written === "string" ? written : arrayIndexKey(site.path)}`)
          : `${holder.id}#inline:${site.path}`;
      const view = inlineDeclarationView(value, holder.module);
      const definition = deps.definition(kind, holder.module);
      const schema = kindSchemaOf(deps, definition);
      const node = add({
        id,
        kind,
        name: typeof written === "string" ? written : "",
        ownership: "inline",
        owner: holder.id,
        ownerSite: site.path,
        ports: [],
        rows: [],
        rowArrays: declaredRowArrays(schema),
      });
      const role = definition && roleOfDefinition(deps, definition);
      if (role) node.role = role;
      const canonical = canonicalKindOf(definition);
      if (canonical && canonical !== kind) node.canonicalKind = canonical;
      if (!definition) node.unknownKind = true;
      if (holder.module) node.module = holder.module;
      if (holder.external) node.external = true;
      if (holder.alias) node.alias = holder.alias;
      writtenInline.set(id, { manifest: view, box: box.id, path: at });
      inlineNodeAt.set(`${holder.id}\0${site.path}`, id);
      const boxSites = inlineSitesByBox.get(box.id) ?? [];
      boxSites.push({ path: at, node: id });
      inlineSitesByBox.set(box.id, boxSites);
      regions.push({ id: `${holder.id}#inline:${site.path}`, kind: "inline", owner: holder.id, site: site.path, members: [id] });
      const slot = holder.ports.flatMap((port) => port.slots).find((s) => s.path === site.path);
      if (slot) slot.targetNode = id;

      const declared = deps.declarationSteps(view);
      stepSources.set(id, declared.steps.map((step) => ({ ...step, key: step.path, parentKey: step.parent })));
      const rowMinter = new IdMinter();
      node.rows = [
        ...withReferenceRows(
          stepRows(node, stepsOfNode(node), rowIdByPath, rowMinter),
          node.rowArrays
            .filter((array) => array.kind === "step")
            .flatMap((array) => listRows(node, view, array.field, "step", schema, rowIdByPath, rowMinter, isWrittenReference)),
        ),
        ...entryRows(node, view, schema, rowIdByPath, () => new Set(deps.refSites(view).map((s) => s.path))),
      ];
      node.ports = buildPorts(view, deps, new Set(node.rowArrays.map((a) => a.field)), schema, stepsOfNode(node));
      stateEntrySites(node, view, deps, schema, entryForms, stepsOfNode(node));
      const throws = deps.throwsOf?.(view);
      if (throws && (throws.codes.length > 0 || throws.unbounded)) node.throws = throws;
      inlineEdgeSeeds.push(
        ...inlineReferences(node, view, stepsOfNode(node), declared.places, deps, forwarding).map((seed) => ({
          ...seed,
          box: box.id,
          at: joinPath(at, seed.path),
          ...rowOf(node, seed.path, rowIdByPath),
        })),
      );
      declareInline(node, view, box, at);
    }
  };
  for (const node of [...nodes]) {
    if (node.ownership === "enclosing") continue;
    const manifest = manifestOfNode(node);
    if (manifest) declareInline(node, manifest, node, "");
  }

  // Alias-qualified names, so a reference across an import boundary resolves.
  // The call graph matches bare names — right for a name declared here, and the
  // reason `!ref Console.writeLine` reached this pass as a dangling edge.
  // Every row is known by now, so the per-owner index the longest-prefix walk
  // needs is built once rather than re-scanned per edge.
  const rowsByOwner = rowsByOwnerOf(rowIdByPath);

  /** A reference reaches a declaration written inline at a site by the name its
   *  author wrote on it alone. */
  const isNameable = (node: GraphNode): boolean => !writtenInline.has(node.id) || node.name !== "";

  const byQualifiedName = new Map<string, string>();
  for (const node of nodes) {
    if (!node.module || !isNameable(node)) continue;
    for (const alias of deps.aliasesForModule(node.module)) {
      const key = `${alias}.${node.name}`;
      if (!byQualifiedName.has(key)) byQualifiedName.set(key, node.id);
    }
  }

  // What labels a node's trigger edges outside its entry lists — its kind's
  // top-level matchers and the values the resource gives them — read once per
  // node.
  const labels = new Map<string, TriggerLabels | undefined>();
  const labelsOf = (nodeId: string): TriggerLabels | undefined => {
    if (labels.has(nodeId)) return labels.get(nodeId);
    const node = byId.get(nodeId);
    const manifest = manifestById.get(nodeId);
    const schema = node && manifest ? kindSchemaOf(deps, deps.definition(node.kind, node.module)) : undefined;
    const matchers = rootMatchersOf(schema).map((p) => p.name);
    const found =
      manifest && matchers.length > 0
        ? {
            match: matchOf(manifest as unknown as Record<string, unknown>, matchers, "", {
              isReferenceSite: (at) => refSitePathsOf(nodeId, manifest).has(at),
            }),
            entryFields: new Set(entryListsOf(schema).map((list) => list.field)),
          }
        : undefined;
    labels.set(nodeId, found);
    return found;
  };

  // Edges come from the call graph — one per site, already resolved — re-keyed
  // onto the boxes a view draws: a step's edge is attributed to the resource
  // whose body declares it, with the row that declared it named, because a step
  // is a row here rather than a node of its own.
  const seenCalls = new Set<string>();
  for (const edge of callGraph.edges) {
    const projected = projectEdge(
      edge,
      callGraph,
      byId,
      rowIdByPath,
      rowsByOwner,
      byQualifiedName,
      projectedId,
    );
    if (!projected) continue;
    // A dispatch root's one edge is its slot's, minted below as no boot target.
    if (root && rootDispatch && projected.from === root.id) continue;
    if (edge.moduleCall) {
      // A module call sits in an expression, not at a slot: it leaves from no
      // port, like a data edge, and the resource holds the function it calls —
      // one edge per function per site, however often the expression calls it.
      projected.slot = "cel";
      projected.call = edge.toName;
      projected.id = `${projected.from}\0call\0${edge.path}\0${edge.toName}`;
      if (seenCalls.has(projected.id)) continue;
      seenCalls.add(projected.id);
    }
    // A reference leaving the module root IS a boot target — the root has no
    // other slots — so the flag is stamped here rather than by a second pass
    // over `targets`, which emitted a duplicate edge for every one of them.
    if (root && projected.from === root.id) projected.boot = true;
    else if (callGraph.nodes.get(edge.from)?.type === "resource" && !edge.moduleCall) {
      const match = triggerMatchOf(projected, labelsOf(projected.from));
      if (match) projected.match = match;
    }
    edges.push(projected);
  }

  // Data edges: one resource reading another's published state in CEL. Parsed,
  // never scanned — `extractAccessChains` reads `resources.db.status.port` as a
  // chain and a name inside a string literal as nothing, which a token scan
  // cannot tell apart.
  // A bare name resolves in the module that WROTE it — the call graph's own
  // rule, shared rather than restated. Keeping a first-wins index here would
  // have put every inline declaration's reference and every CEL state read back
  // on whichever module happened to come first in the flattened list, which is
  // the collision module-scoped identity exists to prevent.
  //
  // A scoped box is filed under its holder's scope, so a name resolves to it
  // only where its scope is read, and a nested scope chains outward.
  const addresses = new Map<string, ScopeAddress>();
  const addressOfNode = (id: string): ScopeAddress => {
    const known = addresses.get(id);
    if (known) return known;
    const node = byId.get(id);
    const site = node ? declaringSite(node) : undefined;
    const address = site ? scopeAddress(site, node!.name) : scopeAddress(node?.module, id);
    addresses.set(id, address);
    return address;
  };
  /** One written inline is declared where the box holding it is. */
  const declaringBox = (node: GraphNode): GraphNode => {
    const written = writtenInline.get(node.id);
    return written ? byId.get(written.box)! : node;
  };
  const declaringSite = (node: GraphNode): ScopeSite | undefined => {
    const box = declaringBox(node);
    return box.ownership === "scoped" && box.owner !== undefined
      ? { holder: addressOfNode(box.owner), field: box.ownerSite ?? "" }
      : undefined;
  };
  const names = new ScopedNameResolver(
    nodes.filter((node) => !node.root && isNameable(node)),
    { nameOf: (node) => node.name, moduleOf: (node) => node.module, scopeOf: declaringSite },
  );
  /** Each scope member's node, by its scope — the box declaring it, then the
   *  field — and its name. */
  const membersByScope = new Map<string, Map<string, string>>();
  const scopeKey = (owner: string, field: string): string => `${owner}\0${field}`;
  for (const node of nodes) {
    const box = declaringBox(node);
    if (box.ownership !== "scoped" || box.owner === undefined || box.ownerSite === undefined) continue;
    const key = scopeKey(box.owner, box.ownerSite);
    const members = membersByScope.get(key) ?? new Map<string, string>();
    if (!members.has(node.name)) members.set(node.name, node.id);
    membersByScope.set(key, members);
  }
  const scopesOf = (id: string): { field: string; regions: readonly (readonly string[])[] }[] =>
    [...(scopeRegionsByOwner.get(id) ?? [])].map(([field, regions]) => ({ field, regions }));
  const keysOf = (path: string): string[] => path.split(/[.[\]]/).filter((key) => key !== "");
  /** A bare name a reference at `path` of box `from` names: the scope a
   *  region there declares, then the scope `from` is declared in, outward, then
   *  the module. */
  const resolveName = (name: string, from: GraphNode | undefined, path?: string): string | undefined => {
    const keys = path === undefined ? [] : keysOf(path);
    const region = from
      ? scopesOf(from.id).find((scope) => scope.regions.some((r) => keysUnder(keys, r)))
      : undefined;
    const within = region
      ? { holder: addressOfNode(from!.id), field: region.field }
      : from && declaringSite(from);
    return names.resolve(name, from?.module, within)?.id;
  };
  /** What `resources.<name>` names, read at `path` of box `from`: a member of
   *  the one scope whose region holds the read — a scope run's `resources` is
   *  the module's readings plus that run's members — else a module-level box. */
  const holders = new Map<ResourceManifest, CelScopeHolder>();
  const resolveRead = (name: string, from: GraphNode, manifest: ResourceManifest, path: string): string | undefined => {
    const scopes = scopesOf(from.id);
    let holder = scopes.length > 0 ? holders.get(manifest) : undefined;
    if (scopes.length > 0 && !holder) holders.set(manifest, (holder = deps.celScopeHolder(manifest)));
    const scope = holder ? celScopeAt(holder, scopes, path) : undefined;
    const member = scope ? membersByScope.get(scopeKey(from.id, scope.field))?.get(name) : undefined;
    return member ?? names.resolve(name, from.module)?.id;
  };
  // A need's node is its module's own declaration, which no scope member hides.
  const needNode = (name: string, module: string | undefined): string | undefined => {
    const id = names.resolve(name, module)?.id;
    return id !== undefined && injectedNeedOf(manifestById.get(id)) ? id : undefined;
  };
  // The call graph holds no node for a declaration written inline at a site.
  for (const edge of edges) {
    if (edge.to !== undefined || edge.call !== undefined) continue;
    const to = resolveName(edge.toName, byId.get(edge.from), edge.path) ?? byQualifiedName.get(edge.toName);
    if (to && writtenInline.has(to)) edge.to = to;
  }
  const memberManifests = new Set<unknown>(
    nodes.filter((node) => node.ownership === "scoped").map((node) => manifestById.get(node.id)),
  );

  // What the instance supplies at a forwarded field, minted on first use and
  // AFTER the name index: it is no declaration, so no bare name or CEL read may
  // resolve to it.
  const forwardTarget = (self: readonly string[]): string => {
    const field = self[0]!;
    const id = forwardedNodeId(field);
    if (!byId.has(id)) {
      add({
        id,
        kind: options.forwardsOf!,
        name: field,
        ownership: "forwarded",
        ports: [],
        rows: [],
        rowArrays: [],
      });
    }
    return id;
  };

  // References written INSIDE a declaration. Resolved here rather than where
  // they were found, because a declaration may name a resource declared later
  // in the file — and against the same name index every other edge uses, so a
  // hold reached through an inline declaration counts exactly as one written at
  // a named resource's own slot.
  // A name is read where it is written in the box, so a scope of the box holds
  // for a declaration written inside one.
  const coReferrerCalls: { edge: GraphEdge; call: CoReferrerCall }[] = [];
  for (const seed of inlineEdgeSeeds) {
    const to = seed.forward
      ? forwardTarget(seed.forward)
      : (resolveName(seed.toName, byId.get(seed.box), seed.at) ?? byQualifiedName.get(seed.toName));
    const edge: GraphEdge = {
      id: `${seed.from}\0${seed.slot}\0${seed.path}`,
      from: seed.from,
      toName: seed.toName,
      class: edgeClassOf(seed.uses),
      use: seed.uses,
      slot: seed.slot,
      path: seed.path,
      ...(seed.row ? { row: seed.row } : {}),
      ...(seed.inputs !== undefined ? { inputs: seed.inputs } : {}),
    };
    if (to) edge.to = to;
    edges.push(edge);
    if (to && seed.callsCoReferrers) coReferrerCalls.push({ edge, call: seed.callsCoReferrers });
  }

  // An inline declaration is no call-graph node, so the calls its
  // `callsCoReferrers` slot makes are read here, over the boxes drawn, by the
  // definition the call graph's own edges come from.
  if (coReferrerCalls.length > 0) edges.push(...inlineCoReferrerEdges(coReferrerCalls, nodes, edges, deps));

  if (options.forwardsOf !== undefined) {
    for (const node of [...nodes]) {
      // An enclosing resource's `self` is its own configuration, not the
      // instance's.
      if (node.ownership === "enclosing") continue;
      const manifest = node.root ? options.root : manifestById.get(node.id);
      if (!manifest) continue;
      for (const site of forwardSitesOf(manifest, callGraph, callGraphIdOf(node.id), deps)) {
        const edge: GraphEdge = {
          id: `${node.id}\0self\0${site.path}`,
          from: node.id,
          to: forwardTarget(site.self),
          toName: `self.${site.self.join(".")}`,
          class: edgeClassOf(site.uses),
          use: site.uses,
          slot: site.slot,
          path: site.path,
        };
        const row = rowIdByPath.get(`${node.id}\0${site.path}`) ?? rowAt(rowsByOwner, node.id, site.path);
        if (row) edge.row = row;
        if (root && node.id === root.id) edge.boot = true;
        edges.push(edge);
      }
    }
  }

  // A CEL read is a chain rooted at `resources` or `needs`, so the declaring module's call
  // names decide what is a chain at all: a module call's receiver names a
  // module and states no data edge.
  const moduleCallNames = moduleCallNamesByModule(resources);
  for (const node of nodes) {
    const manifest = node.root ? options.root : manifestById.get(node.id);
    if (!manifest) continue;
    edges.push(
      ...dataEdges(
        node,
        manifest,
        (root, name, path) => (root === "needs" ? needNode(name, node.module) : resolveRead(name, node, manifest, path)),
        (value) => memberManifests.has(value),
        rowIdByPath,
        rowsByOwner,
        moduleCallNamesOf(moduleCallNames, manifest),
        (path) => innermostInlineSite(inlineSitesByBox.get(node.id), path)?.node ?? "",
      ),
    );
  }

  // A library's exported INSTANCES, as edges from the root to what it hands out.
  //
  // Minted here rather than through `projectEdge`, which flags every edge
  // leaving the root as a boot target on the premise that the root has no other
  // slots. That premise held while `targets:` was the root's only reference and
  // stops holding now — an export is not a boot target, and one reported as one
  // would claim the library starts something.
  if (root && !isApplicationRoot(options.root)) {
    edges.push(
      ...exportEdges(
        root,
        options.root!,
        (name, fromModule) => names.resolve(name, fromModule)?.id,
        byQualifiedName,
        rowIdByPath,
      ),
    );
  }

  if (root && rootDispatch) {
    const edge = dispatchEdge(
      root,
      options.root!,
      rootDispatch,
      (name) => names.resolve(name, root.module)?.id ?? byQualifiedName.get(name),
    );
    if (edge) edges.push(edge);
  }

  // Where each row's call is WRITTEN, and what may fill it — see
  // `GraphRow.dispatch`. Three shapes, because the grammar has three: a step's
  // slot is declared on its item schema and reachable only through the step
  // walk; an entry's is a row-owned port of the array it sits in; a boot target
  // IS its own slot. All three are stated even when nothing fills them, since
  // an empty site is exactly the one an editor has something to offer at.
  for (const node of nodes) {
    const manifest = manifestOfNode(node);
    // Template expansion extracts a declaration a boot target writes.
    const stepsAccept =
      !!manifest && (node.root && options.templateRoot ? true : deps.stepTargetsAcceptInline(manifest));
    const stepSlots = new Map<string, GraphRow["dispatch"]>();
    const stepSites = new Map<string, GraphDispatchSite[]>();
    for (const step of stepsOfNode(node)) {
      // A slot declared by another branch of the step grammar is no site of this one.
      const own = step.variant === undefined ? undefined : new Set(step.variant.split("+"));
      const slots = own ? step.refSlots?.filter((slot) => own.has(slot.key)) : step.refSlots;
      const first = slots?.[0];
      if (first) {
        stepSlots.set(step.path, {
          path: first.path,
          refs: first.kinds,
          ...(first.inline || inlineNodeAt.has(`${node.id}\0${first.path}`) ? { inline: true } : {}),
          acceptsInline: stepsAccept,
        });
      }
      if (slots?.length) {
        stepSites.set(
          step.path,
          slots.map((slot) => ({ path: slot.path, refs: slot.kinds, acceptsInline: stepsAccept })),
        );
      }
    }
    // Whether a port-derived site holds a declaration, by its concrete path.
    const inlineAt = new Set(
      node.ports.flatMap((port) => port.slots.filter((s) => s.inline).map((s) => s.path)),
    );
    const rowOwnedPorts = node.ports.filter((port) => port.rowOwned);
    for (const row of node.rows) {
      if (row.kind === "step") {
        const slot = stepSlots.get(row.path);
        if (slot) {
          row.dispatch = withAlternatives(slot, stepSites.get(row.path) ?? []);
          continue;
        }
      }
      // A bare reference in a step list is no step: its site is the list's own.
      if (row.kind === "target" || (row.kind === "step" && !row.parent)) {
        const port = node.ports.find((p) => p.slot === `${row.array}[]`);
        if (port) {
          row.dispatch = withAlternatives(
            {
              path: row.path,
              refs: port.refs,
              ...(inlineAt.has(row.path) ? { inline: true } : {}),
              acceptsInline: port.acceptsInline,
            },
            // A boot target IS a step, and the step walk is what sees the sites
            // the entry's own grammar declares — the bare reference the port
            // reports is one spelling of one of them.
            stepSites.get(row.path) ?? [],
          );
        }
        continue;
      }
      if (row.kind !== "entry") continue;
      // `routes[].handler` → the handler of THIS route, whether or not one is
      // written: the port's own slots list only the routes that have one.
      const port = rowOwnedPorts.find((p) => containerArrayOf(p.slot) === row.array);
      if (port) {
        const path = `${row.path}${port.slot.slice(port.slot.indexOf("[]") + 2)}`;
        row.dispatch = {
          path,
          refs: port.refs,
          ...(inlineAt.has(path) ? { inline: true } : {}),
          acceptsInline: port.acceptsInline,
        };
      }
    }
    // A row holding a declaration at its dispatch site is docked by it.
    for (const row of node.rows) {
      if (!row.dispatch?.inline) continue;
      const declared = inlineNodeAt.get(`${node.id}\0${row.dispatch.path}`);
      if (declared) row.targetNode = declared;
    }
  }

  // An edge a box's own walks found inside a declaration written inline in it
  // — a CEL read, a module call — leaves from that declaration's node.
  for (const edge of edges) {
    const site = innermostInlineSite(inlineSitesByBox.get(edge.from), edge.path);
    if (!site) continue;
    const path = concretePathBelow(edge.path, site.path)!;
    edge.id = `${site.node}${edge.id.slice(edge.from.length).replace(`\0${edge.path}`, `\0${path}`)}`;
    edge.from = site.node;
    edge.path = path;
    const row = rowIdByPath.get(`${site.node}\0${path}`) ?? rowAt(rowsByOwner, site.node, path);
    if (row) edge.row = row;
    else delete edge.row;
  }

  // An enclosing resource is drawn for the references reaching it. Its own were
  // written in the module's scope, not the body's — resolved here, one could
  // land on a same-named entry — so none leaves it.
  const kept = edges.filter((edge) => byId.get(edge.from)?.ownership !== "enclosing");
  edges.length = 0;
  edges.push(...kept);

  // Back-fill what a row learns from the edge it declares: where its target
  // resolved, and where this call's arguments are written. Both are the edge's
  // to know — a row is read off the manifest, while `inputs` is a POINTER the
  // slot declares and the target is a name the graph resolved — so they are
  // stamped here rather than guessed twice.
  const rowById = new Map<string, GraphRow>();
  for (const node of nodes) for (const row of node.rows) rowById.set(row.id, row);
  for (const edge of edges) {
    const row = edge.row ? rowById.get(edge.row) : undefined;
    if (!row) continue;
    if (edge.to && row.targetNode === undefined) row.targetNode = edge.to;
    // A declaration docked at the row is no reference it names.
    if (row.target === undefined && !row.dispatch?.inline) row.target = edge.toName;
    if (edge.inputs !== undefined && row.inputs === undefined) {
      // The pointer is relative to the object ENCLOSING the slot, which for a
      // step or an entry is the row itself.
      row.inputs = `${row.path}${edge.inputs.replace(/\//g, ".")}`;
    }
  }

  const fromIndex = new Map<string, GraphEdge[]>();
  const toIndex = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    fromIndex.set(edge.from, [...(fromIndex.get(edge.from) ?? []), edge]);
    if (edge.to) toIndex.set(edge.to, [...(toIndex.get(edge.to) ?? []), edge]);
  }

  return {
    root,
    nodes,
    edges,
    regions,
    kinds: buildKindPlane(resources, nodes, deps, options),
    nodeById: (id) => byId.get(id),
    edgesFrom: (id) => fromIndex.get(id) ?? [],
    edgesTo: (id) => toIndex.get(id) ?? [],
  };
}

/**
 * The call-graph id a projected node came from — the reverse of `projectedId`.
 *
 * Built ONCE. Inverting the map per lookup was a linear scan inside three
 * per-node loops, so a module of n boxes paid O(n²) three times over on every
 * keystroke.
 */
function invertProjectedIds(projectedId: ReadonlyMap<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [callGraphId, projected] of projectedId) {
    if (!out.has(projected)) out.set(projected, callGraphId);
  }
  return out;
}

function projectResource(
  id: string,
  manifest: ResourceManifest,
  deps: ModuleGraphDeps,
  options: BuildModuleGraphOptions,
): GraphNode {
  const module = moduleOf(manifest);
  const kind = manifest.kind as string;
  const definition = deps.definition(kind, module);
  const origin = originOf(manifest);

  const node: GraphNode = {
    id,
    kind,
    name: manifest.metadata?.name as string,
    ownership: "named",
    ports: [],
    rows: [],
    rowArrays: [],
  };
  const role = definition && roleOfDefinition(deps, definition);
  if (role) node.role = role;
  const canonical = canonicalKindOf(definition);
  if (canonical && canonical !== kind) node.canonicalKind = canonical;
  if (!definition) node.unknownKind = true;
  if (module) node.module = module;
  const stamped = manifest.metadata as Record<string, unknown> | undefined;
  if (stamped?.[CHOICE_STAMP]) node.choice = stamped[CHOICE_STAMP] as GraphChoice;
  if (stamped?.[FAMILY_STAMP]) node.family = stamped[FAMILY_STAMP] as GraphRepeat;

  if (isEnclosing(manifest)) {
    node.ownership = "enclosing";
  } else if (origin) {
    node.ownership = "inline";
    node.owner = resourceId(origin.parentKind, origin.parentName);
    node.ownerSite = origin.pathFromParent;
  } else if (isInjected(manifest)) {
    node.ownership = "injected";
  } else if (isForwardedExport(manifest)) {
    node.ownership = "imported";
  }

  // External is a fact about the DECLARING module, not about the ownership
  // class: a library's own named resource forwarded into an app is `imported`,
  // while a resource the app declares in an included partial is not — both are
  // decided by the module stamp rather than by how the reference reached here.
  if (options.entryModule && module && module !== options.entryModule) {
    node.external = true;
    // The alias the reference is WRITTEN with. Several may point at one module;
    // the first is taken, because a boundary box needs one label and every
    // alias designates the same module.
    const alias = module ? deps.aliasesForModule(module)[0] : undefined;
    if (alias) node.alias = alias;
  }

  return node;
}

/** A step a row is minted from: the call graph's step node of a box, or a step
 *  fact of an inline declaration's own walk. `key` / `parentKey` are what
 *  nesting is recorded by. */
type StepSource = Pick<
  StepFact,
  "path" | "array" | "index" | "step" | "name" | "emitted" | "variant" | "variantLabel" | "predicate" | "predicateField" | "refSlots" | "branches"
> & { key: string; parentKey?: string };

/** Step rows. Depth and parent come from the nesting the step walk recorded;
 *  identity is re-anchored on names. */
function stepRows(
  node: GraphNode,
  steps: readonly StepSource[],
  rowIdByPath: Map<string, string>,
  minter: IdMinter,
): GraphRow[] {
  if (steps.length === 0) return [];
  const idByStep = new Map<string, string>();
  const depthByStep = new Map<string, number>();
  const rows: GraphRow[] = [];

  for (const step of steps) {
    const parentId = step.parentKey !== undefined ? idByStep.get(step.parentKey) : undefined;
    const depth = step.parentKey !== undefined ? (depthByStep.get(step.parentKey) ?? 0) + 1 : 0;
    const anchor = parentId ? `${parentId}/` : `${node.id}#step:`;
    const key = step.name ?? step.emitted ?? `@${contentKey(step.step)}`;
    const id = minter.mint(`${anchor}${key}`);
    idByStep.set(step.key, id);
    depthByStep.set(step.key, depth);
    rowIdByPath.set(`${node.id}\0${step.path}`, id);

    rows.push({
      id,
      kind: "step",
      path: step.path,
      array: step.array,
      index: step.index,
      depth,
      ...(step.name !== undefined ? { name: step.name } : {}),
      ...(step.emitted !== undefined ? { emitted: step.emitted } : {}),
      ...(step.variant !== undefined ? { variant: step.variant } : {}),
      ...(step.variantLabel !== undefined ? { variantLabel: step.variantLabel } : {}),
      ...(step.predicate !== undefined ? { predicate: step.predicate, predicateField: step.predicateField } : {}),
      ...(step.branches ? { branches: step.branches.map((b) => ({ ...b })) } : {}),
      ...(parentId ? { parent: parentId } : {}),
    });
  }
  return rows;
}

/**
 * One dispatch, with the other ways its grammar lets it be written.
 *
 * Deduplicated by CONSTRAINT, not by path: two spellings accepting the same
 * kinds are one site, and which of them to write is a choice a reader should
 * never be asked to make (the primary is the plainer form). A spelling that
 * accepts something the primary cannot is a site of its own, because it is the
 * only address a reference to such a target could be written at.
 */
function withAlternatives(
  primary: NonNullable<GraphRow["dispatch"]>,
  sites: readonly GraphDispatchSite[],
): NonNullable<GraphRow["dispatch"]> {
  const key = (refs: readonly string[]) => [...refs].sort().join("\u0000");
  const seen = new Set([key(primary.refs)]);
  const alternatives: GraphDispatchSite[] = [];
  for (const site of sites) {
    if (site.path === primary.path || seen.has(key(site.refs))) continue;
    seen.add(key(site.refs));
    alternatives.push(site);
  }
  return alternatives.length > 0 ? { ...primary, alternatives } : primary;
}

/** A declaration written inline at a site, as the graph read it. */
interface WrittenInline {
  manifest: ResourceManifest;
  /** The box it is written in, at any depth. */
  box: string;
  /** Its concrete path in that box. */
  path: string;
}

/**
 * The declaration an `inline` node stands for, read as a resource of the
 * module its holder is written in. A name written on it is not carried: it is
 * no address the declaration is reached by until extraction.
 */
export function inlineDeclarationView(value: Record<string, unknown>, module: string | undefined): ResourceManifest {
  const { name: _written, ...metadata } = (value.metadata ?? {}) as Record<string, unknown>;
  return { ...value, metadata: { ...metadata, ...(module ? { module } : {}) } } as unknown as ResourceManifest;
}

/** One declaration written at a site of a holder, and what hosts it there: the
 *  row the site sits in, else the port it occupies. */
interface InlineSite {
  path: string;
  value: Record<string, unknown>;
  row?: GraphRow;
  port?: GraphPort;
}

/**
 * Every declaration written directly at a site of `holder`, keyed by concrete
 * path — a step's `invoke:` is both a step dispatch slot and a row-owned port
 * slot, so the two walks overlap.
 *
 * A STEP's dispatch slot is recorded by the step walk, the only one reaching a
 * step's item schema; every other slot — a route's `handler:`, a
 * `mounts[].mount`, a plain `handler:` — is a port slot.
 */
function inlineSitesOf(
  holder: GraphNode,
  manifest: ResourceManifest,
  steps: readonly StepSource[],
  deps: ModuleGraphDeps,
  rowIdByPath: ReadonlyMap<string, string>,
): InlineSite[] {
  const rowById = new Map(holder.rows.map((row) => [row.id, row] as const));
  const ownRows = new Map([[holder.id, holder.rows]]);
  const sites = new Map<string, InlineSite>();
  for (const step of steps) {
    for (const slot of step.refSlots ?? []) {
      const value = step.step[slot.key];
      if (!slot.inline || sites.has(slot.path) || !isInlineDeclaration(value)) continue;
      const row = rowById.get(rowIdByPath.get(`${holder.id}\0${step.path}`) ?? "");
      if (row) sites.set(slot.path, { path: slot.path, value: value as Record<string, unknown>, row });
    }
  }
  let filled: RefSite[] | undefined;
  for (const port of holder.ports) {
    if (!port.slots.some((slot) => slot.inline)) continue;
    for (const entry of sitesOf((filled ??= deps.refSites(manifest)), port.slot)) {
      if (sites.has(entry.path) || !isInlineDeclaration(entry.value)) continue;
      const row = rowById.get(rowIdByPath.get(`${holder.id}\0${entry.path}`) ?? rowAt(ownRows, holder.id, entry.path) ?? "");
      sites.set(entry.path, { path: entry.path, value: entry.value as Record<string, unknown>, ...(row ? { row } : { port }) });
    }
  }
  return [...sites.values()];
}

/** An inline node's id under the row hosting it: the row's id plus the site's
 *  key within the row, or `#inline` when the row's own value is the
 *  declaration (a template body's boot target). */
function inlineIdUnderRow(row: GraphRow, path: string): string {
  const key = path === row.path ? "" : path.slice(row.path.length).replace(/^\./, "");
  return key ? `${row.id}/${key}` : `${row.id}#inline`;
}

/** An unnamed declaration's key at an array slot: its index, outermost first.
 *  Not its content, which changes while the declaration is edited. */
function arrayIndexKey(path: string): string {
  return [...path.matchAll(/\[(\d+)\]/g)].map((m) => m[1]).join(".");
}

function joinPath(prefix: string, path: string): string {
  return joinConcretePath(prefix, path);
}

/** The deepest inline declaration of a box holding `path`. */
function innermostInlineSite(
  sites: readonly { path: string; node: string }[] | undefined,
  path: string,
): { path: string; node: string } | undefined {
  let best: { path: string; node: string } | undefined;
  for (const site of sites ?? []) {
    if (path !== site.path && concretePathBelow(path, site.path) !== undefined && (!best || site.path.length > best.path.length)) best = site;
  }
  return best;
}

/** The row of `node` a site at `path` sits in. */
function rowOf(node: GraphNode, path: string, rowIdByPath: ReadonlyMap<string, string>): { row?: string } {
  const row = rowIdByPath.get(`${node.id}\0${path}`) ?? rowAt(new Map([[node.id, node.rows]]), node.id, path);
  return row ? { row } : {};
}

/** A reference written inside an inline declaration, before its target is
 *  resolved. `path` is the declaration's own; `at` the same site in `box`. */
interface InlineEdgeSeed {
  from: string;
  box: string;
  at: string;
  row?: string;
  toName: string;
  slot: string;
  path: string;
  uses: RefUse[];
  inputs?: string;
  /** The `self` path a forward at this site reads, instead of a name. */
  forward?: string[];
  /** The declared kind's slot declares `callsCoReferrers`. */
  callsCoReferrers?: CoReferrerCall;
}

/**
 * The references a declaration written inline writes itself: at its own slots
 * (read through its kind's reach, as a named resource's ports are) and at its
 * steps' slots, plus each `self.<path>` forward in a template body. A
 * declaration written inside it is a node of its own and is not read here.
 */
function inlineReferences(
  node: GraphNode,
  view: ResourceManifest,
  steps: readonly StepSource[],
  places: readonly StepPlace[],
  deps: ModuleGraphDeps,
  forwarding: boolean,
): Omit<InlineEdgeSeed, "box" | "at" | "row">[] {
  const out: Omit<InlineEdgeSeed, "box" | "at" | "row">[] = [];
  const sites = deps.refSites(view);
  const positions = forwarding ? deps.refPositions(view) : [];
  for (const field of deps.refFields(view)) {
    for (const entry of sitesOf(sites, field.path)) {
      if (isInlineDeclaration(entry.value)) continue;
      const target = refName(entry.value);
      if (target === undefined) continue;
      out.push({
        from: node.id,
        toName: target,
        slot: field.path,
        path: entry.path,
        uses: field.uses,
        ...(field.callsCoReferrers ? { callsCoReferrers: field.callsCoReferrers } : {}),
      });
    }
    for (const forward of forwardsAt(positions, field.path)) {
      out.push({
        from: node.id,
        toName: `self.${forward.self.join(".")}`,
        slot: field.path,
        path: forward.path,
        uses: field.uses,
        forward: forward.self,
      });
    }
  }
  for (const place of places) {
    out.push({
      from: node.id,
      toName: place.toName,
      slot: place.slot,
      path: place.path,
      uses: place.use,
      ...(place.inputs !== undefined ? { inputs: place.inputs } : {}),
      ...(place.callsCoReferrers ? { callsCoReferrers: place.callsCoReferrers } : {}),
    });
  }
  if (!forwarding) return out;
  for (const step of steps) {
    for (const slot of step.refSlots ?? []) {
      const self = selfForwardPath(step.step[slot.key]);
      if (!self) continue;
      out.push({
        from: node.id,
        toName: `self.${self.join(".")}`,
        slot: appendConcreteKey(`${appendConcreteKey("", topFieldOf(step.array))}[]`, slot.key),
        path: slot.path,
        uses: slot.uses,
        forward: self,
      });
    }
  }
  return out;
}

/** The positions at or above one declared slot holding exactly `self.<path>` —
 *  a value the template instance forwards into the body there. Read off the
 *  reach's positions, so a forward at any depth of a recursive shape counts. */
function forwardsAt(
  positions: readonly { path: string; fieldPath: string; value: unknown }[],
  fieldPath: string,
): { path: string; self: string[] }[] {
  const out: { path: string; self: string[] }[] = [];
  for (const position of positions) {
    if (position.fieldPath !== fieldPath) continue;
    const self = selfForwardPath(position.value);
    if (self) out.push({ path: position.path, self });
  }
  return out;
}

/**
 * The forwards a resource's own sites hold: its reference fields, and each
 * step's dispatch slots — which the field map does not reach, being declared on
 * the step item schema. One site per concrete path, since a boot target is both
 * a field-map entry and a step.
 */
function forwardSitesOf(
  manifest: ResourceManifest,
  callGraph: CallGraph,
  callGraphId: string,
  deps: ModuleGraphDeps,
): { path: string; self: string[]; slot: string; uses: RefUse[] }[] {
  const byPath = new Map<string, { path: string; self: string[]; slot: string; uses: RefUse[] }>();
  const positions = deps.refPositions(manifest);
  for (const field of deps.refFields(manifest)) {
    for (const site of forwardsAt(positions, field.path)) {
      if (byPath.has(site.path)) continue;
      byPath.set(site.path, { ...site, slot: field.path, uses: field.uses });
    }
  }
  for (const step of callGraph.steps(callGraphId)) {
    for (const slot of step.refSlots ?? []) {
      const self = selfForwardPath(step.step[slot.key]);
      if (!self || byPath.has(slot.path)) continue;
      // Every step slot of one body shares its field-map path, however deeply
      // the step nests — the call graph's own spelling of it.
      const fieldPath = appendConcreteKey(`${appendConcreteKey("", topFieldOf(step.array))}[]`, slot.key);
      byPath.set(slot.path, {
        path: slot.path,
        self,
        slot: fieldPath,
        uses: slot.uses,
      });
    }
  }
  return [...byPath.values()];
}

/** Entry rows: one per item of an `x-telo-topology-role: entries` array. The
 *  matcher fields are what identifies an entry to a reader, so they are also
 *  what its identity is derived from — a route keeps its identity when a route
 *  is inserted above it, and loses it only when its own path or method change,
 *  which is what makes it a different route. */
function entryRows(
  node: GraphNode,
  manifest: ResourceManifest,
  schema: Record<string, any> | undefined,
  rowIdByPath: Map<string, string>,
  refSites: () => ReadonlySet<string>,
): GraphRow[] {
  const rows: GraphRow[] = [];
  for (const spec of entryListSpecsOf(schema)) {
    const value = (manifest as Record<string, unknown>)[spec.field];
    if (!Array.isArray(value)) continue;
    const list = appendConcreteKey("", spec.field);
    const minter = new IdMinter();
    const repeats = new Map<string, number>();
    value.forEach((item, index) => {
      const entry = (item ?? {}) as Record<string, unknown>;
      const repeat = repeatOf(item);
      if (repeat) {
        const at = `${list}[${index}]`;
        const id = minter.mint(`${node.id}#repeat:${spec.field}/${repeatKey(repeat, repeats)}`);
        rowIdByPath.set(`${node.id}\0${at}`, id);
        rows.push({ id, kind: "repeat", path: at, array: list, index, depth: 0, repeat });
        return;
      }
      // What IDENTIFIES an entry to a reader is the scalars its matcher holds —
      // a path and a method — not the whole matcher, which for an HTTP route
      // also carries the request schema. Taking the schema would put a row's
      // identity at the mercy of an edit to a property it does not show, so a
      // reader loses their selection by editing something else entirely.
      const path = `${list}[${index}]`;
      const match =
        spec.matchers.length > 0
          ? matchOf(entry, spec.matchers, path, { isReferenceSite: (at) => refSites().has(at) })
          : {};
      const key = Object.keys(match).length > 0 ? contentKey(match) : contentKey(entry);
      const id = minter.mint(`${node.id}#entry:${spec.field}/${key}`);
      rowIdByPath.set(`${node.id}\0${path}`, id);

      const handlerField = spec.handlers.find((h) => entry[h] !== undefined);
      const target = handlerField ? refName(entry[handlerField]) : undefined;
      const catches = spec.errorBranches.some((b) => {
        const value = entry[b];
        return Array.isArray(value) ? value.length > 0 : value !== undefined;
      });
      rows.push({
        id,
        kind: "entry",
        path,
        array: list,
        index,
        depth: 0,
        ...(Object.keys(match).length > 0 ? { match } : {}),
        ...(target !== undefined ? { target } : {}),
        ...(catches ? { catches: true } : {}),
      });
    });
  }
  return rows;
}

/**
 * What identifies an entry, or labels a trigger slot: the values the matcher
 * fields hold, in the written-value encoding (`written-value.ts`). A field left
 * unwritten is absent.
 *
 * A matcher is whatever the kind declared it to be: a flat `path` / `method`
 * pair on one router, a nested `request:` object on another, a list of
 * references on a mount. An object is read for its leaves, flattened to one map
 * to a bounded depth — which works for every shape without naming one, and
 * keeps a nested JSON Schema (an object all the way down) out of what a reader
 * recognizes the row by. A list is carried whole, in written order, only as a
 * matcher field's own value — an object element as the mapping of its leaves;
 * one nested deeper is schema, not identity.
 *
 * The caller's `context` decides what a reference is — the kind's reference
 * sites, concrete paths under `at`, never the value's shape: a `{kind, name}`
 * object at a field no slot declares is author data — and whether an expression
 * carries a type. The module graph passes no typing, since a row's id derives
 * from its `match`; the outline re-reads the same fields with its own.
 */
function matchOf(
  record: Record<string, unknown>,
  matchers: readonly string[],
  at: string,
  context: WrittenValueContext,
): Record<string, WrittenValue> {
  const out: Record<string, WrittenValue> = {};
  for (const field of matchers) {
    const value = record[field];
    if (value === undefined || value === null) continue;
    const path = appendConcreteKey(at, field);
    if (Array.isArray(value)) {
      out[field] = value.flatMap((item, index) => {
        const element = matchElementOf(item, `${path}[${index}]`, context);
        return element === undefined ? [] : [element];
      });
    } else readMatchLeaves(out, field, value, path, context, 1);
  }
  return out;
}

/** One element of a matcher list: a leaf, or the mapping of an object's leaves. */
function matchElementOf(value: unknown, path: string, context: WrittenValueContext): WrittenValue | undefined {
  if (value === null) return undefined;
  const leaf = writtenLeafOf(value, path, context);
  if (leaf !== undefined) return leaf;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, WrittenValue> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    readMatchLeaves(out, key, child, appendConcreteKey(path, key), context, 2);
  }
  return Object.keys(out).length > 0 ? writtenMap(out) : undefined;
}

/** Read `value` into `out` under `key` when it is a leaf, else its own leaves,
 *  descending two object levels below the matcher field. */
function readMatchLeaves(
  out: Record<string, WrittenValue>,
  key: string,
  value: unknown,
  path: string,
  context: WrittenValueContext,
  level: number,
): void {
  if (value === null || value === undefined) return;
  const leaf = writtenLeafOf(value, path, context);
  if (leaf !== undefined) {
    out[key] = leaf;
    return;
  }
  if (level > 2 || typeof value !== "object" || Array.isArray(value)) return;
  for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
    readMatchLeaves(out, childKey, child, appendConcreteKey(path, childKey), context, level + 1);
  }
}

/**
 * The `match` the module graph carries for an entry `row` — or, with no row, for
 * a trigger edge outside every entry list — read again from `manifest` by the
 * same matcher reader, with the caller's written-value `context`. `schema` is
 * the kind's, resolved as the graph resolved it. `undefined` when nothing
 * matcher-role is written.
 */
export function readGraphMatch(
  manifest: ResourceManifest,
  schema: Record<string, any> | undefined,
  row: Pick<GraphRow, "array" | "index" | "path"> | undefined,
  context: WrittenValueContext,
): Record<string, WrittenValue> | undefined {
  const record = manifest as unknown as Record<string, unknown>;
  let match: Record<string, WrittenValue>;
  if (row) {
    const matchers = entryListsOf(schema).find((list) => list.field === row.array)?.matchers ?? [];
    const entry = (record[row.array] as unknown[] | undefined)?.[row.index];
    if (matchers.length === 0 || !entry || typeof entry !== "object") return undefined;
    match = matchOf(entry as Record<string, unknown>, matchers, row.path, context);
  } else {
    match = matchOf(record, rootMatchersOf(schema).map((p) => p.name), "", context);
  }
  return Object.keys(match).length > 0 ? match : undefined;
}

/**
 * The ordered arrays a kind declares — its entry lists and its step bodies.
 *
 * Both are found by annotation (`x-telo-topology-role: entries`, and the shared
 * step-body stamp), so a third-party composer's list is offered the same
 * affordances as a router's routes with no editor change.
 */
function declaredRowArrays(
  schema: Record<string, any> | undefined,
): { field: string; kind: RowKind }[] {
  const out: { field: string; kind: RowKind }[] = [];
  for (const spec of entryListSpecsOf(schema)) out.push({ field: appendConcreteKey("", spec.field), kind: "entry" });
  for (const [key, propSchema] of propertySchemas(schema ?? {})) {
    if (isStepSlot(propSchema)) out.push({ field: appendConcreteKey("", key), kind: "step" });
  }
  return out;
}

/** Whether the module root is an Application. A `Telo.Library` is the other
 *  root, and the two differ in what the doc may even carry: `targets:` is an
 *  Application's, `exports:` is a Library's. */
function isApplicationRoot(manifest: ResourceManifest | undefined): boolean {
  return manifest?.kind === "Telo.Application";
}

/**
 * A library's public surface: what it exports, as rows.
 *
 * This is the Library's answer to the Application's boot list — the one list a
 * reader opens the module doc to see. The two export lists stay SEPARATE
 * arrays rather than one `exports` list, because a kind and an instance are
 * different things to export: a kind lets an importer construct its own, an
 * instance is one the library already built and hands over.
 *
 * An entry is a bare name or an alias-qualified `Alias.Name` re-export, and it
 * is carried AS WRITTEN — resolving it to a canonical spelling would report a
 * name the author never typed, and for a re-export the alias is the fact.
 * Only `exports.resources` names something the graph draws, so only those rows
 * carry a `target`; an exported KIND lives on the kind plane, which is a
 * separate surface with no box to point at, and selecting it there already
 * rings its instances.
 *
 * A browser entry is a row named and identified by its `specifier`, with no
 * target: it is served to a page, and nothing in the module graph names it.
 */
function exportRows(
  node: GraphNode,
  manifest: ResourceManifest,
  rowIdByPath: Map<string, string>,
): GraphRow[] {
  const exports = (manifest as Record<string, unknown>).exports as
    | Record<string, unknown>
    | undefined;
  if (!exports || typeof exports !== "object") return [];

  const minter = new IdMinter();
  const rows: GraphRow[] = [];
  // `code` is deliberately absent: it names a bundle a dependent's IMPORT
  // resolves, not a resource or a kind, so it has nothing to draw.
  for (const field of ["kinds", "resources"] as const) {
    const listed = exports[field];
    if (!Array.isArray(listed)) continue;
    listed.forEach((entry, index) => {
      if (typeof entry !== "string") return;
      const array = `exports.${field}`;
      const path = `${array}[${index}]`;
      const id = minter.mint(`${node.id}#export:${field}/${entry}`);
      rowIdByPath.set(`${node.id}\0${path}`, id);
      rows.push({
        id,
        kind: "export" as const,
        name: entry,
        path,
        array,
        index,
        depth: 0,
        ...(field === "resources" ? { target: entry } : {}),
      });
    });
  }
  if (Array.isArray(exports.browser)) {
    exports.browser.forEach((entry, index) => {
      const written = (entry as { specifier?: unknown } | null)?.specifier;
      const specifier = typeof written === "string" && written.trim() !== "" ? written.trim() : undefined;
      const array = "exports.browser";
      const path = `${array}[${index}]`;
      const id = minter.mint(`${node.id}#export:browser/${specifier ?? `@${contentKey(entry)}`}`);
      rowIdByPath.set(`${node.id}\0${path}`, id);
      rows.push({
        id,
        kind: "export" as const,
        ...(specifier !== undefined ? { name: specifier } : {}),
        path,
        array,
        index,
        depth: 0,
      });
    });
  }
  return rows;
}

/**
 * The rows of a list of boot entries — the root's `targets`, or a step list
 * whose items may be bare references (a `Telo.Target`'s): ordered, since a later
 * entry reads an earlier one's result. What each entry IS comes off the kind's
 * own branches for the list, read as a step's are (`classifyStep`). `only`
 * picks the entries to mint, the rest being the call graph's step rows.
 */
function listRows(
  node: GraphNode,
  manifest: ResourceManifest,
  field: string,
  kind: "target" | "step",
  schema: Record<string, any> | undefined,
  rowIdByPath: Map<string, string>,
  minter: IdMinter = new IdMinter(),
  only?: (entry: unknown) => boolean,
): GraphRow[] {
  const entries = navigateConcretePath(manifest as Record<string, any>, field);
  if (!Array.isArray(entries)) return [];
  const [listKey, ...below] = parseConcretePath(field) ?? [];
  const listSchema =
    schema && below.length === 0 ? propertySchemas(schema).find(([key]) => key === listKey)?.[1] : undefined;
  const itemSchema = schema ? resolveLocalRef(listSchema?.items as Record<string, any> | undefined, schema) : undefined;
  const anchor = kind === "target" ? "target" : "step";
  const repeats = new Map<string, number>();
  const rows: GraphRow[] = [];
  entries.forEach((entry, index) => {
    if (only && !only(entry)) return;
    const record = (entry ?? {}) as Record<string, unknown>;
    const path = `${field}[${index}]`;
    const repeat = repeatOf(entry);
    if (repeat) {
      const id = minter.mint(`${node.id}#repeat:${field}/${repeatKey(repeat, repeats)}`);
      rowIdByPath.set(`${node.id}\0${path}`, id);
      rows.push({ id, kind: "repeat" as const, path, array: field, index, depth: 0, repeat });
      return;
    }
    const target =
      refName(entry) ?? refName(record.ref) ?? refName(record.invoke) ?? undefined;
    const name = typeof record.name === "string" ? record.name : undefined;
    const key = name ?? target ?? `@${contentKey(entry)}`;
    const id = minter.mint(`${node.id}#${anchor}:${key}`);
    rowIdByPath.set(`${node.id}\0${path}`, id);
    // A bare `!ref` still a sentinel names nothing that resolved; it is read as
    // the reference it stands for, so a broken target keeps its label.
    const classified =
      itemSchema && schema
        ? classifyStep(
            isRefSentinel(entry) ? { ...resolvedReference("", target ?? "") } : record,
            itemSchema,
            schema,
          )
        : {};
    rows.push({
      id,
      kind,
      path,
      array: field,
      index,
      depth: 0,
      ...(name !== undefined ? { name } : {}),
      ...(target !== undefined ? { target } : {}),
      ...(classified.variant !== undefined ? { variant: classified.variant } : {}),
      ...(classified.variantLabel !== undefined ? { variantLabel: classified.variantLabel } : {}),
      // A GATED target is the same fact a step's `when:` is, and a target drawn
      // without its guard says it always runs.
      ...(guardOf(record) !== undefined ? { predicate: guardOf(record)!, predicateField: "when" } : {}),
    });
  });
  return rows;
}

/** An entry written as a bare reference, which the step walk makes no step of. */
function isWrittenReference(entry: unknown): boolean {
  return isRefSentinel(entry) || isResolvedReference(entry);
}

/**
 * Step rows with the list's bare references woven in at their places: each
 * before the first top-level row of its list written after it, so the body
 * stays pre-order.
 */
function withReferenceRows(steps: GraphRow[], references: readonly GraphRow[]): GraphRow[] {
  if (references.length === 0) return steps;
  const out = [...steps];
  for (const reference of references) {
    const at = out.findIndex(
      (row) => row.array === reference.array && !row.parent && row.index > reference.index,
    );
    if (at === -1) out.push(reference);
    else out.splice(at, 0, reference);
  }
  return out;
}

/** A template body's root, as {@link templateModule} describes it. */
export interface TemplateRoot {
  display: { kind: string; name: string };
  dispatch?: DispatchField;
  /** The kinds the definition's role lets {@link dispatch} name — the row's
   *  reference constraints. */
  accepts?: readonly string[];
}

/** The template dispatch slots a root draws as its one row. */
type DispatchField = "invoke" | "provide";

/** A dispatch root's one row: the field, and the entry it names, constrained to
 *  the kinds the definition's role lists for it (`accepts`). */
function dispatchRow(
  node: GraphNode,
  manifest: ResourceManifest,
  field: DispatchField,
  accepts: readonly string[],
  rowIdByPath: Map<string, string>,
): GraphRow {
  const target = refName((manifest as Record<string, unknown>)[field]);
  const id = `${node.id}#dispatch:${field}`;
  rowIdByPath.set(`${node.id}\0${field}`, id);
  return {
    id,
    kind: "reference",
    name: field,
    path: field,
    array: field,
    index: 0,
    depth: 0,
    ...(target !== undefined ? { target } : {}),
    // A dispatch target is a reference to an entry, never a declaration.
    dispatch: { path: field, refs: [...accepts], acceptsInline: false },
  };
}

/** The edge from a dispatch root's row to the entry it names. Minted here, as
 *  an export is: it is a dispatch, never a boot target. */
function dispatchEdge(
  root: GraphNode,
  manifest: ResourceManifest,
  field: DispatchField,
  resolve: (name: string) => string | undefined,
): GraphEdge | undefined {
  const toName = refName((manifest as Record<string, unknown>)[field]);
  if (toName === undefined) return undefined;
  const to = resolve(toName);
  return {
    id: `${root.id}\0dispatch\0${field}`,
    from: root.id,
    ...(to ? { to } : {}),
    toName,
    class: "flow",
    use: ["call"],
    slot: field,
    path: field,
    row: `${root.id}#dispatch:${field}`,
  };
}

/** The `when:` guard on a boot target, as written. */
function guardOf(entry: Record<string, unknown>): string | undefined {
  const written = entry.when;
  if (typeof written === "string") return written;
  if (written && typeof written === "object") {
    const source = (written as { source?: unknown }).source;
    if (typeof source === "string") return source;
  }
  return undefined;
}

type RefSite = ReturnType<ModuleGraphDeps["refSites"]>[number];

/** The filled sites of one declared slot, out of a resource's sites. */
function sitesOf(sites: readonly RefSite[], fieldPath: string): RefSite[] {
  return sites.filter((site) => site.fieldPath === fieldPath);
}

/** Every declared reference slot as a port, with its occupancy read off the
 *  manifest — so an empty slot is a port with no filled sites rather than an
 *  absence a view has to infer. */
function buildPorts(
  manifest: ResourceManifest,
  deps: ModuleGraphDeps,
  rowArrays: ReadonlySet<string>,
  schema: Record<string, any> | undefined,
  steps: readonly StepSource[],
): GraphPort[] {
  const fields = deps.refFields(manifest);
  const filled = deps.refSites(manifest);
  const judgeSite = writeSiteJudgement(manifest, deps, schema);

  // The `anyOf` sub-shapes of one array-of-refs are ONE slot, not three. A boot
  // target may be written bare, as `{ref, when}` or as an inline invoke step, so
  // the field map lists `targets[]`, `targets[].ref` and `targets[].invoke` —
  // rendering each as its own port offers three sockets for one position and
  // says the module has slots it does not have.
  const arrayRefBases = new Set(
    fields.filter((f) => isArrayOfRefs(f.path)).map((f) => arrayBaseOf(f.path)),
  );

  // An array of objects holding several ref slots is content (a region of
  // nodes), not a list of one thing: its unwritten slots are alternatives for
  // an item that does not exist, so none is a place to draw. An entry list is
  // not content: its add port is where its first entry is written.
  const slotsPerArray = new Map<string, number>();
  for (const field of fields) {
    const array = objectArrayOf(field.path);
    if (array !== undefined) slotsPerArray.set(array, (slotsPerArray.get(array) ?? 0) + 1);
  }

  const ports: GraphPort[] = [];
  for (const field of fields) {
    if ([...arrayRefBases].some((base) => itemMemberOf(field.path, base) !== undefined)) continue;
    const uses = field.uses;
    const slots: PortSlot[] = [];
    for (const { value, path } of sitesOf(filled, field.path)) {
      // A list or a plain value at a slot holding one reference is another
      // branch of its union, written: `type: integer` beside `type: !ref Enum`.
      if (!field.path.endsWith("[]") && isOtherBranchValue(value)) continue;
      const target = refName(value);
      const slot: PortSlot = { path };
      if (target !== undefined) slot.target = target;
      // A slot holding a declaration rather than a reference is FILLED, and a
      // view that reads only `target` would draw it as an empty socket — the
      // one reading that is wrong in both directions, since it invites filling
      // a slot that is already occupied.
      else if (isInlineDeclaration(value)) slot.inline = true;
      slots.push(slot);
    }

    // **An unwritten slot still has a write site.** Resolving the manifest for
    // `notFoundHandler.invoke` on a server that declares no `notFoundHandler`
    // yields nothing, so the port had no path at all — it rendered as an empty
    // socket that could not be filled, which is worse than not drawing it: it
    // offers an affordance and then refuses. The path IS the site for a slot in
    // no array, so it is synthesized here rather than left to every consumer to
    // reconstruct.
    // A slot of a union branch the written value does not take is no place to
    // write: `tokens` written as one set has no `tokens[].tokens` to append to.
    const otherBranch = slots.length === 0 && writtenAsOtherBranch(field.path, manifest);
    // A site made up here is judged: what it is written with, or withheld when
    // nothing written with it is valid.
    if (slots.length === 0 && !otherBranch && !field.path.includes("[]") && !field.path.includes("{}")) {
      const members = judgeSite(field.path, field.refs);
      if (members) slots.push({ path: field.path, ...(members.length > 0 ? { members } : {}) });
    }
    const appendAt = otherBranch ? undefined : appendPathFor(field.path, manifest);
    const addMembers = appendAt === undefined ? undefined : judgeSite(appendAt, field.refs);
    const append = addMembers ? appendAt : undefined;
    // The other spellings of the same new entry a folded list hides.
    const alternatives: PortAlternative[] = [];
    if (appendAt !== undefined && isArrayOfRefs(field.path)) {
      const base = arrayBaseOf(field.path);
      for (const hidden of fields) {
        const suffix = itemMemberOf(hidden.path, base);
        if (suffix === undefined || suffix.includes("[]") || suffix.includes("{}")) continue;
        const path = `${appendAt}${suffix}`;
        const members = judgeSite(path, hidden.refs);
        if (members) alternatives.push({ path, refs: hidden.refs, ...(members.length > 0 ? { members } : {}) });
      }
    }

    // **A port is a place a value is or could be written; one that is neither is
    // not a port.** The synthesis above deliberately invents no write site for a
    // slot nested past an array or a map, and `appendPathFor` declines the same
    // shapes — so such a slot, unwritten, has no site at all: nothing occupies
    // it and there is nowhere to put anything. That is the very socket the
    // comment above calls worse than not drawing it, reached by the other road.
    //
    // It is also why a server drew `notFoundHandler` twice. That property
    // holds two ref slots — `invoke`, and an `encoder` the `returns:` schema
    // pulls in through `x-telo-schema-from` — and a rail port renders one line
    // per port under its top-level property's name, so the dead one came out as
    // a second, identical, unfillable `notFoundHandler`.
    if (slots.length === 0 && !append && alternatives.length === 0) continue;
    const array = objectArrayOf(field.path);
    if (
      slots.length === 0 &&
      array !== undefined &&
      !rowArrays.has(array) &&
      (slotsPerArray.get(array) ?? 0) > 1
    ) {
      continue;
    }

    const port: GraphPort = {
      slot: field.path,
      refs: field.refs,
      roles: field.roles,
      array: field.isArray,
      class: edgeClassOf(uses),
      slots,
      acceptsInline: field.acceptsInline,
    };
    if (append) port.addPath = append;
    if (append && addMembers && addMembers.length > 0) port.addMembers = addMembers;
    if (alternatives.length > 0) port.addAlternatives = alternatives;
    if (rowArrays.has(containerArrayOf(field.path))) port.rowOwned = true;
    ports.push(port);
  }
  ports.push(...stepListPorts(manifest, deps, steps, ports, judgeSite));
  return ports;
}

/**
 * The add site of every shared-grammar step list of a resource — each list its
 * kind declares and every branch list its steps declare, written or not — as a
 * row-owned port per list and invoke-step slot: `steps[].invoke` for a list the
 * kind declares, `steps[1].then[].invoke` for a branch. Its occupancy is the
 * list's rows, so it has no slots. The reference reach stops at a step body, so
 * nothing else states these; a list the reach enters (a boot list) keeps its
 * own ports. Where the grammar names every step, the new step's name is written
 * first: the first `step<N>` no step of the resource holds.
 */
function stepListPorts(
  manifest: ResourceManifest,
  deps: ModuleGraphDeps,
  steps: readonly StepSource[],
  covered: readonly GraphPort[],
  judgeSite: (path: string, refs: readonly string[], named?: readonly WriteMember[]) => WriteMember[] | undefined,
): GraphPort[] {
  const declared = deps.stepListSlots?.(manifest) ?? [];
  if (declared.length === 0) return [];
  const acceptsInline = deps.stepTargetsAcceptInline(manifest);
  const name = freshStepName(new Set(steps.flatMap((step) => (step.name !== undefined ? [step.name] : []))));
  const ports: GraphPort[] = [];
  for (const { field, nameField, slots } of declared) {
    const fieldPath = appendConcreteKey("", field);
    if (covered.some((port) => port.slot === `${fieldPath}[]` || itemMemberOf(port.slot, fieldPath) !== undefined)) continue;
    const lists = new Set([fieldPath]);
    for (const step of steps) {
      for (const branch of step.branches ?? []) if (branch.path.startsWith(`${fieldPath}[`)) lists.add(branch.path);
    }
    for (const list of lists) {
      const written = writtenValueAt(manifest as Record<string, unknown>, list);
      const entry = `${list}[${Array.isArray(written) ? written.length : 0}]`;
      for (const slot of slots) {
        const addPath = appendConcreteKey(entry, slot.key);
        const members = judgeSite(addPath, slot.refs, nameField ? [{ path: appendConcreteKey(entry, nameField), value: name }] : []);
        if (!members) continue;
        ports.push({
          slot: appendConcreteKey(`${list}[]`, slot.key),
          refs: slot.refs,
          roles: slot.roles,
          array: true,
          class: edgeClassOf(slot.uses),
          slots: [],
          addPath,
          ...(members.length > 0 ? { addMembers: members } : {}),
          rowOwned: true,
          acceptsInline,
        });
      }
    }
  }
  return ports;
}

/** The name a judged write site holds while it is judged. */
const STAND_IN_NAME = "writeSiteStandIn";

/**
 * Judges a write site of one resource: the members a reference written at a
 * concrete path needs before it, or undefined when the site is withheld. With
 * no kind schema every site is taken as it is, members none.
 */
function writeSiteJudgement(
  manifest: ResourceManifest,
  deps: ModuleGraphDeps,
  schema: Record<string, any> | undefined,
): (path: string, refs: readonly string[], named?: readonly WriteMember[]) => WriteMember[] | undefined {
  if (!schema) return (path, refs, named) => [...(named ?? [])];
  const { judge, beforeKeys } = siteJudgeOf(manifest, deps, schema);
  return (path, refs, named) =>
    writeSiteMembers(
      manifest as Record<string, unknown>,
      path,
      resolvedReference(refs[0] ?? "", STAND_IN_NAME),
      judge,
      beforeKeys,
      named,
    );
}

/**
 * States the new entries of each row array and of each step row's branch list
 * (`newEntrySites`): one per branch of the item's union, each named with the
 * fresh step name where the grammar names every step. The variant is the one
 * a row of the written entry reads (`classifyStep`, over the list's item
 * schema as the row walks read it), and an entry whose value that reading
 * takes for another branch is withheld. With no kind schema nothing is
 * composed, so every list states none.
 */
function stateEntrySites(
  node: GraphNode,
  manifest: ResourceManifest,
  deps: ModuleGraphDeps,
  schema: Record<string, any> | undefined,
  forms: WeakMap<Record<string, any>, ItemForm[]>,
  steps: readonly StepSource[],
): void {
  const judged = schema ? siteJudgeOf(manifest, deps, schema) : undefined;
  const resource = manifest as Record<string, unknown>;
  const name = freshStepName(new Set(steps.flatMap((step) => (step.name !== undefined ? [step.name] : []))));
  const entriesOf = (list: string, top: string | undefined): GraphNewEntry[] => {
    const written = writtenValueAt(resource, list);
    if (!judged || !schema || (written !== undefined && !Array.isArray(written))) return [];
    const listSchema = top === undefined ? undefined : propertySchemas(schema).find(([key]) => key === top)?.[1];
    const itemSchema = resolveLocalRef(listSchema?.items as Record<string, any> | undefined, schema);
    const nameField = readStepSlot(listSchema)?.name;
    const path = `${list}[${Array.isArray(written) ? written.length : 0}]`;
    return newEntrySites(resource, path, judged.judge, judged.beforeKeys, {
      ...(nameField ? { name: { key: nameField, value: name } } : {}),
      reference: resolvedReference("", STAND_IN_NAME),
      forms,
    }).flatMap((entry) => {
      const read =
        itemSchema && entry.value !== null && typeof entry.value === "object" && !Array.isArray(entry.value)
          ? classifyStep(entry.value as Record<string, unknown>, itemSchema, schema)
          : undefined;
      if (read?.variant !== undefined && read.variant !== entry.variant) return [];
      const variant = read ? read.variant : entry.variant;
      const variantLabel = read?.variantLabel ?? entry.title;
      return [
        {
          path: entry.path,
          members: entry.members,
          ...(variant !== undefined ? { variant } : {}),
          ...(variant !== undefined && variantLabel !== undefined ? { variantLabel } : {}),
          unfilled: entry.unfilled,
        },
      ];
    });
  };
  for (const array of node.rowArrays) {
    const [top, ...below] = parseConcretePath(array.field) ?? [];
    array.addEntries = entriesOf(array.field, below.length === 0 && typeof top === "string" ? top : undefined);
  }
  for (const row of node.rows) {
    if (!row.branches) continue;
    const top = parseConcretePath(row.path)?.[0];
    for (const branch of row.branches) branch.addEntries = entriesOf(branch.path, typeof top === "string" ? top : undefined);
  }
}

/** A resource's write-site judge, its issues before any write read once. */
function siteJudgeOf(
  manifest: ResourceManifest,
  deps: ModuleGraphDeps,
  schema: Record<string, any>,
): { judge: WriteSiteJudge; beforeKeys: () => ReadonlySet<string> | undefined } {
  const writeJudge = deps.writeJudge;
  const judge: WriteSiteJudge = {
    schema,
    ...(writeJudge
      ? {
          namedShape: (id: string) => writeJudge.namedShape(id),
          issues: (resource: Record<string, unknown>) => writeJudge.issues(resource as ResourceManifest),
        }
      : {}),
  };
  let before: { keys: ReadonlySet<string> | undefined } | undefined;
  return { judge, beforeKeys: () => (before ??= { keys: issueKeysOf(judge, manifest as Record<string, unknown>) }).keys };
}

/** `items[].to` → `items`: the top-level array a slot sits inside as a
 *  property of its items; undefined for a slot in no such array. */
function objectArrayOf(path: string): string | undefined {
  const marker = path.indexOf("[]");
  if (marker === -1 || path.endsWith("[]") || path.slice(0, marker).includes("{}")) return undefined;
  return path.slice(0, marker);
}

/** A top-level array of direct refs (`targets[]`): the trailing `[]` is the
 *  path's only marker. */
function isArrayOfRefs(path: string): boolean {
  return path.endsWith("[]") && !path.slice(0, -2).match(/\[\]|\{\}/);
}

/** `targets[]` → `targets`. */
function arrayBaseOf(path: string): string {
  return path.slice(0, -2);
}

/**
 * Where a NEW occupancy of this slot would be written.
 *
 * Both array shapes reach here: a direct array of refs (`targets[]` →
 * `targets[2]`) and a ref inside an array of objects (`mounts[].mount` →
 * `mounts[2].mount`). The second was missing, so a server with no mounts
 * offered no way to add one — the port drew an empty rail and the drag had
 * nowhere to land. Undefined for a slot in no array, and for one nested past a
 * single array, where the index of the outer item is not determined by the slot
 * alone.
 */
function appendPathFor(path: string, manifest: ResourceManifest): string | undefined {
  const segments = parseFieldPath(path);
  const marker = segments?.findIndex((segment) => typeof segment === "object" && segment.wildcard === "[]") ?? -1;
  if (!segments || marker === -1) return undefined;
  if (segments.some((segment, i) => i !== marker && typeof segment === "object")) return undefined;
  let existing: unknown = manifest;
  for (const key of segments.slice(0, marker)) existing = isPlainRecord(existing) ? existing[key as string] : undefined;
  return `${path.slice(0, path.indexOf("[]"))}[${Array.isArray(existing) ? existing.length : 0}]${path.slice(path.indexOf("[]") + 2)}`;
}

/** The part of field-map `path` below an item of the list `base` (`.handler`,
 *  `["a.b"]`), or undefined when `path` is not inside one. */
function itemMemberOf(path: string, base: string): string | undefined {
  const below = concretePathBelow(path, `${base}[]`);
  return below === undefined || below === "" || below.startsWith("[]") ? undefined : path.slice(base.length + 2);
}

/**
 * Whether the manifest writes, on the way to an unfilled slot, a value of
 * another shape than the slot's path says: a list where the path walks into an
 * object, an object or scalar where it walks into a list, or a list or a
 * plain value at a slot holding one reference. Only the containers above the
 * slot's first list or map are read; past one the item the slot would sit in
 * is not determined.
 */
function writtenAsOtherBranch(path: string, manifest: ResourceManifest): boolean {
  const segments = parseFieldPath(path);
  if (!segments) return false;
  let value: unknown = manifest;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    if (typeof segment !== "string") return false;
    if (!isPlainRecord(value)) return true;
    value = value[segment];
    if (value === undefined) return false;
    const next = segments[i + 1];
    if (typeof next === "object") return next.wildcard === "[]" ? !Array.isArray(value) : !isPlainRecord(value);
    if (i === segments.length - 1) return isOtherBranchValue(value);
  }
  return false;
}

/** A value no reference slot holds: a list, or a scalar that is no reference. */
function isOtherBranchValue(value: unknown): boolean {
  return Array.isArray(value) || (value !== null && typeof value !== "object");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The array a slot's occupancy sits in (`routes[].handler` → `routes`,
 *  `targets[]` → `targets`), or the path itself when it is in no array. */
function containerArrayOf(path: string): string {
  const segments = parseFieldPath(path);
  const marker = segments?.findIndex((segment) => typeof segment === "object" && segment.wildcard === "[]") ?? -1;
  return marker === -1 ? path : fieldPathOf(segments!.slice(0, marker));
}

/** A node's top-level matcher values, and the entry lists whose edges its rows
 *  label instead. */
interface TriggerLabels {
  match: Record<string, WrittenValue>;
  entryFields: ReadonlySet<string>;
}

/** The `match` a resource-level edge carries: its node's top-level matcher
 *  values, when the edge is a trigger outside every entry list. */
function triggerMatchOf(
  edge: GraphEdge,
  labels: TriggerLabels | undefined,
): Record<string, WrittenValue> | undefined {
  if (!labels || !edge.use.some(isTriggerUse)) return undefined;
  if (labels.entryFields.has(topFieldOf(edge.slot))) return undefined;
  return Object.keys(labels.match).length > 0 ? { ...labels.match } : undefined;
}

/** Re-key one call-graph edge onto the boxes a view draws. A step's edge is
 *  attributed to the resource whose body declares it — a step is a row here,
 *  not a node — with the row named so the edge can dock onto it. */
function projectEdge(
  edge: CallGraphEdge,
  callGraph: CallGraph,
  byId: ReadonlyMap<string, GraphNode>,
  rowIdByPath: ReadonlyMap<string, string>,
  rowsByOwner: ReadonlyMap<string, readonly { path: string; id: string }[]>,
  byQualifiedName: ReadonlyMap<string, string>,
  projectedId: ReadonlyMap<string, string>,
): GraphEdge | undefined {
  const source = callGraph.nodes.get(edge.from);
  const rawFrom = source?.type === "step" ? source.owner : edge.from;
  const fromId = projectedId.get(rawFrom) ?? rawFrom;
  if (!byId.has(fromId)) return undefined;

  const projected: GraphEdge = {
    id: `${fromId}\0${edge.slot}\0${edge.path}`,
    from: fromId,
    toName: edge.toName,
    class: edgeClassOf(edge.use),
    use: edge.use,
    slot: edge.slot,
    path: edge.path,
  };
  const to = edge.to ? (projectedId.get(edge.to) ?? edge.to) : undefined;
  if (to && byId.has(to)) projected.to = to;
  else {
    const qualified = byQualifiedName.get(edge.toName);
    if (qualified) projected.to = qualified;
  }
  if (edge.inputs !== undefined) projected.inputs = edge.inputs;
  if (edge.scoped) projected.scoped = true;
  if (edge.coReferrer) {
    // One per co-referrer, all leaving the one calling slot.
    projected.id = `${projected.id}\0${projected.to ?? edge.toName}`;
    projected.coReferrer = true;
  }

  // The row an edge leaves from: the step that declares it, or the entry whose
  // handler slot holds it. Longest-prefix on the concrete path, so a site
  // nested inside a branch docks onto the row that actually declares it.
  const row = rowIdByPath.get(`${fromId}\0${edge.path}`) ?? rowAt(rowsByOwner, fromId, edge.path);
  if (row) projected.row = row;
  return projected;
}

/** One edge per co-referrer of each inline slot's target, among the module's
 *  own named boxes in document order. */
function inlineCoReferrerEdges(
  calls: readonly { edge: GraphEdge; call: CoReferrerCall }[],
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  deps: ModuleGraphDeps,
): GraphEdge[] {
  const written = new Map<string, string>();
  for (const edge of edges) {
    if (!edge.to || edge.coReferrer) continue;
    const key = `${edge.from}\0${edge.path}`;
    if (!written.has(key)) written.set(key, edge.to);
  }
  const instance = { key: "", declarations: nodes.filter((n) => n.ownership === "named"), imports: [] };
  const resolve = (kind: string) => deps.definition(kind);
  const search = new CoReferrerSearch<GraphNode, string>(
    instance,
    {
      kindOf: (node) => canonicalKindOf(deps.definition(node.kind, node.module)),
      targetAt: (node, call) => written.get(`${node.id}\0${pointerToPath(call.slot)}`),
    },
    resolve,
  );
  const out: GraphEdge[] = [];
  for (const { edge, call } of calls) {
    for (const coReferrer of search.of(call, edge.to!)) {
      out.push({
        ...edge,
        id: `${edge.id}\0${coReferrer.id}`,
        to: coReferrer.id,
        toName: coReferrer.name ?? coReferrer.id,
        class: "flow",
        use: ["call"],
        coReferrer: true,
      });
    }
  }
  return out;
}

/** The row whose path is the longest prefix of a site's path. */
function rowAt(
  rowsByOwner: ReadonlyMap<string, readonly { path: string; id: string }[]>,
  ownerId: string,
  path: string,
): string | undefined {
  let best: string | undefined;
  let bestLength = -1;
  for (const row of rowsByOwner.get(ownerId) ?? []) {
    const inside = path.startsWith(`${row.path}.`) || path.startsWith(`${row.path}[`);
    if (inside && row.path.length > bestLength) {
      best = row.id;
      bestLength = row.path.length;
    }
  }
  return best;
}

/**
 * The rows each box owns, by owner — so finding the row a nested site sits in
 * is a scan of one box's rows rather than of every row in the module.
 *
 * The flat `<owner>\0<path>` map is the right shape for an exact hit and the
 * wrong one for the longest-prefix walk, which is the COMMON case: a step's ref
 * is nested inside the step, so the exact lookup misses and the fallback ran
 * over every row of every box, for every edge and every CEL chain.
 */
function rowsByOwnerOf(
  rowIdByPath: ReadonlyMap<string, string>,
): Map<string, { path: string; id: string }[]> {
  const out = new Map<string, { path: string; id: string }[]>();
  for (const [key, id] of rowIdByPath) {
    // The LAST separator: a node id contains NULs of its own (`kind\0name`, and
    // `module\0kind\0name` across a boundary) while a concrete path contains
    // none, so splitting at the first one takes the kind for the owner and
    // leaves the name glued to the path — an index that matches nothing.
    const marker = key.lastIndexOf("\0");
    if (marker === -1) continue;
    const owner = key.slice(0, marker);
    out.set(owner, [...(out.get(owner) ?? []), { path: key.slice(marker + 1), id }]);
  }
  return out;
}

/** Kinds a definition body declares — the marks of a template rather than a
 *  controller-backed kind. */
const TEMPLATE_FIELDS = ["resources", "invoke", "run", "targets", "provide", "mount"] as const;

/**
 * The kind plane: every `Telo.Definition` / `Telo.Abstract` in scope, with its
 * lineage and the instances that were declared of it.
 *
 * Built from the same manifest list the instance plane skips them from, so a
 * kind-only library — one whose whole content is declarations — has a plane to
 * render rather than an empty canvas.
 */
function buildKindPlane(
  resources: ResourceManifest[],
  nodes: readonly GraphNode[],
  deps: ModuleGraphDeps,
  options: BuildModuleGraphOptions,
): GraphKind[] {
  const exportedKinds = new Set(
    (((options.root as Record<string, any> | undefined)?.exports?.kinds ?? []) as unknown[]).filter(
      (k): k is string => typeof k === "string",
    ),
  );

  // Keyed on the CANONICAL kind, because that is what a kind's own id is: an
  // instance a library declared as `kind: Self.WriteLine` belongs to
  // `console.WriteLine`, and keying on the written spelling gave every such kind
  // an empty instance list.
  const instancesByKind = new Map<string, string[]>();
  for (const node of nodes) {
    // A forwarded field names the kind whose instance supplies it; it is no
    // instance of that kind.
    if (node.root || node.ownership === "forwarded") continue;
    const key = node.canonicalKind ?? node.kind;
    instancesByKind.set(key, [...(instancesByKind.get(key) ?? []), node.id]);
  }

  const out: GraphKind[] = [];
  for (const manifest of resources) {
    const declared = kindDeclarationOf(manifest);
    if (!declared) continue;
    const name = manifest.metadata?.name as string | undefined;
    if (!name) continue;
    const module = moduleOf(manifest);
    const id = module ? `${module}.${name}` : name;
    const record = declared as unknown as Record<string, unknown>;
    const extendsName = typeof record.extends === "string" ? record.extends : undefined;
    const parent = extendsName ? deps.definition(extendsName, module) : undefined;
    const parentModule = parent ? moduleOf(parent as unknown as ResourceManifest) : undefined;
    const parentName = parent?.metadata?.name as string | undefined;

    const kind: GraphKind = {
      id,
      name,
      abstract: declared.kind === "Telo.Abstract",
      instances: instancesByKind.get(id) ?? [],
      template: TEMPLATE_FIELDS.some((f) => record[f] !== undefined),
      own: !!options.entryModule && module === options.entryModule,
    };
    if (module) kind.module = module;
    const role = roleOfDefinition(deps, deps.definition(id, module) ?? declared);
    if (typeof role === "string") kind.role = role;
    if (extendsName) kind.extendsName = extendsName;
    if (parent && parentName) kind.extendsId = parentModule ? `${parentModule}.${parentName}` : parentName;
    // Only the entry module's gate is in hand — an imported library's
    // `exports.kinds` is stamped on the import, not on the definition, so a
    // claim about it here would be a guess.
    if (kind.own) kind.exported = exportedKinds.has(name);
    out.push(kind);
  }
  // Every module may declare the built-in vocabulary's declarable kinds.
  for (const definition of declarableBuiltinKinds()) {
    const name = definition.metadata.name as string;
    const id = `Telo.${name}`;
    const role = roleOfDefinition(deps, definition);
    out.push({
      id,
      name,
      module: "Telo",
      abstract: false,
      ...(typeof role === "string" ? { role } : {}),
      instances: instancesByKind.get(id) ?? [],
      template: false,
      own: false,
      builtin: true,
    });
  }
  return out;
}

/**
 * A templated definition's body, laid out as a module of its own — what an
 * editor draws when a reader opens the kind's interior.
 *
 * The body IS a module in miniature: named declarations that reference each
 * other, plus a boot sequence. So rather than a second projection, it is handed
 * to the one that already draws modules. Each `resources:` entry becomes a
 * top-level declaration of the DEFINING module — that stamp is what resolves
 * its kind in the scope it was written in, and what keeps a sibling `!ref`
 * resolving to the sibling rather than to a same-named resource elsewhere. The
 * definition becomes the boot root: its `targets:`, or its one `run:` target,
 * is the boot sequence an Application root carries, so the boot markers, the
 * boot edges and the boot constraint all come from the machinery that draws an
 * Application's.
 *
 * `moduleDoc` is the defining module's own doc: its `imports:` are what name a
 * module call's receiver in the body's CEL, exactly as they do at top level.
 *
 * `moduleResources` are the defining module's own declarations. One a body
 * `!ref` names — and no entry shadows — is carried along as an `enclosing`
 * node, so the reference reaches a box rather than nothing; it is the module's,
 * not the body's, and is drawn as such.
 *
 * A reference slot holding exactly `self.<path>` forwards what the instance
 * supplies; `options.forwardsOf` is what makes each such field a node.
 *
 * The root is displayed as the definition (`GraphNode.display`). A definition
 * dispatching through `invoke:` or `provide:` — written, or the one its role
 * (`role`) writes where it writes neither — has that one slot
 * as its root's row instead of a boot list.
 *
 * An entry named by CEL (the deprecated form) has no name a reference could
 * reach and none a box could be addressed by, so it is left out.
 */
export interface TemplateModule {
  /** The boot root: the definition as an Application-shaped root whose
   *  `targets` is the body's boot sequence. */
  root: ResourceManifest;
  /** Each literally named `resources:` entry, as a declaration of the defining
   *  module, then each module resource the body references. */
  resources: ResourceManifest[];
  /** What the body's graph is built with. */
  options: BuildModuleGraphOptions;
}

export function templateModule(
  definition: ResourceManifest,
  moduleDoc?: ResourceManifest,
  moduleResources: readonly ResourceManifest[] = [],
  role?: string,
): TemplateModule {
  const record = definition as unknown as Record<string, unknown>;
  const metadata = (definition.metadata ?? {}) as Record<string, unknown>;
  const module = typeof metadata.module === "string" ? metadata.module : undefined;
  const source = typeof metadata.source === "string" ? metadata.source : undefined;
  const stamp = {
    ...(module ? { module } : {}),
    ...(source ? { source } : {}),
  };

  const resources: ResourceManifest[] = [];
  for (const entry of Array.isArray(record.resources) ? record.resources : []) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    if (isExpansionSentinel(entry)) {
      const standing = standInFor(entry, stamp);
      if (standing) resources.push(standing);
      continue;
    }
    const written = entry as Record<string, unknown>;
    const entryMetadata = (written.metadata ?? {}) as Record<string, unknown>;
    if (typeof written.kind !== "string" || typeof entryMetadata.name !== "string") continue;
    resources.push({
      ...written,
      metadata: { ...entryMetadata, ...stamp },
    } as unknown as ResourceManifest);
  }

  const targets = Array.isArray(record.targets)
    ? record.targets
    : record.run !== undefined && record.run !== null
      ? [record.run]
      : [];
  // A caller that read the role along `extends` passes it; else the role the
  // definition extends directly.
  const definingRole = role ?? (typeof record.extends === "string" && isRole(record.extends) ? record.extends : undefined);
  const dispatch = dispatchFieldOfDefinition(record, definingRole);
  const accepts = dispatch ? dispatchTargetsOf(definingRole, dispatch) : undefined;
  const moduleName = moduleDoc?.metadata?.name ?? module ?? metadata.name;
  const imports = (moduleDoc as Record<string, unknown> | undefined)?.imports;
  const templateRoot: TemplateRoot = {
    display: {
      kind: definition.kind as string,
      name: typeof metadata.name === "string" ? metadata.name : "",
    },
    ...(dispatch ? { dispatch } : {}),
    ...(accepts ? { accepts } : {}),
  };
  // No module stamp, as the loader leaves an entry module's own doc: the root's
  // id and its call-graph id are then one id, which is what makes its boot
  // references edges at all.
  const root = {
    kind: "Telo.Application",
    metadata: { name: moduleName, ...(source ? { source } : {}) },
    ...(imports !== undefined ? { imports } : {}),
    ...(dispatch ? { [dispatch]: record[dispatch] } : { targets }),
  } as unknown as ResourceManifest;

  const entryNames = new Set(resources.map((r) => r.metadata!.name as string));
  const referenced = new Set<string>();
  collectReferencedNames([record.resources, targets], referenced);
  for (const declared of moduleResources) {
    const name = declared.metadata?.name;
    if (typeof name !== "string" || typeof declared.kind !== "string") continue;
    if (isDeclarationDocument(declared)) continue;
    if (moduleOf(declared) !== module || entryNames.has(name) || !referenced.has(name)) continue;
    resources.push({
      ...declared,
      metadata: { ...declared.metadata, [ENCLOSING_STAMP]: true },
    } as unknown as ResourceManifest);
  }

  const kindName = typeof metadata.name === "string" ? metadata.name : "";
  return {
    root,
    resources,
    options: {
      root,
      ...(module ? { entryModule: module } : {}),
      forwardsOf: module ? `${module}.${kindName}` : kindName,
      templateRoot,
    },
  };
}

/** The slot a definition dispatches through as its root's one row: the one it
 *  writes, else the one its role's kinds write. */
function dispatchFieldOfDefinition(
  record: Record<string, unknown>,
  role: string | undefined,
): DispatchField | undefined {
  for (const field of ["invoke", "provide"] as const) {
    if (record[field] !== undefined && record[field] !== null) return field;
  }
  if (Array.isArray(record.targets) || (record.run !== undefined && record.run !== null)) return undefined;
  return dispatchKeysOf(role).find((key): key is DispatchField => key === "invoke" || key === "provide");
}

/** The first declaration a tag's branches write, nested tags followed. */
function leafDeclaration(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (!isExpansionSentinel(value)) {
    return typeof (value as Record<string, unknown>).kind === "string" ? (value as Record<string, unknown>) : undefined;
  }
  const body = value as Record<string, unknown>;
  const branches: unknown[] =
    value.__expand === "for-each"
      ? [body.emit]
      : value.__expand === "if"
        ? [body.then, body.else]
        : [...Object.values((body.cases ?? {}) as Record<string, unknown>), body.default];
  for (const branch of branches) {
    const found = leafDeclaration(branch);
    if (found) return found;
  }
  return undefined;
}

/** The alternatives a declaration-position tag writes, each with the kind it
 *  declares. An `!if` with no `else:` has the outcome `absent` as well. */
function alternativesOf(sentinel: ExpansionSentinel): GraphAlternative[] {
  const out: GraphAlternative[] = [];
  for (const [id] of branchesOf({ sentinel, tag: sentinel.__expand as "if" | "switch" })) {
    const key = id.startsWith("case:") ? id.slice("case:".length) : id;
    const kind = leafDeclaration(branchValue(sentinel, id).value)?.kind;
    out.push({ key, ...(typeof kind === "string" ? { kind } : {}) });
  }
  if (sentinel.__expand === "if" && !out.some((a) => a.key === "else")) out.push({ key: ABSENT_ALTERNATIVE });
  return out;
}

/** The outcome of an `!if` with no `else:` whose condition is false. */
export const ABSENT_ALTERNATIVE = "absent";

/**
 * The declaration a template body's tagged `resources:` entry stands for in its
 * graph: one box under the tag's name, its kind the first alternative's (a
 * definition has no configuration of its own to pick), marked as a choice or a
 * family. An entry whose branches declare nothing has no box.
 */
function standInFor(
  sentinel: ExpansionSentinel,
  stamp: Record<string, unknown>,
): ResourceManifest | undefined {
  const metadata = (sentinel as Record<string, unknown>).metadata as Record<string, unknown> | undefined;
  const leaf = leafDeclaration(sentinel);
  if (typeof metadata?.name !== "string" || !leaf) return undefined;
  const { kind, metadata: _own, ...fields } = leaf;
  const marks: Record<string, unknown> = {};
  if (sentinel.__expand === "for-each") {
    marks[FAMILY_STAMP] = repeatOf(sentinel);
  } else {
    const alternatives = alternativesOf(sentinel);
    marks[CHOICE_STAMP] = {
      path: "",
      tag: sentinel.__expand,
      alternatives,
      selected: alternatives[0]?.key ?? null,
    } satisfies GraphChoice;
  }
  return { ...fields, kind, metadata: { ...metadata, ...stamp, ...marks } } as unknown as ResourceManifest;
}

/** Every bare name a `!ref` in `value` writes, in either form it arrives in —
 *  an alias-qualified one names another module's resource, never this one's. */
function collectReferencedNames(value: unknown, out: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectReferencedNames(item, out);
    return;
  }
  if (!value || typeof value !== "object") return;
  if (isRefSentinel(value)) {
    const target = refSentinelTarget(value);
    if (target && target.alias === undefined) out.add(target.name);
    return;
  }
  if (isTaggedSentinel(value) || (value as { __compiled?: unknown }).__compiled) return;
  const record = value as Record<string, unknown>;
  if (isResolvedReference(record)) {
    if (record.alias === undefined) out.add(record.name);
    return;
  }
  for (const child of Object.values(record)) collectReferencedNames(child, out);
}

/**
 * A library's exported instances, as edges from the root to each one.
 *
 * Only `exports.resources` produces an edge. An exported KIND is a type, and
 * types live on the kind plane — a separate surface, deliberately, so that
 * things which exist at runtime and things which do not are not drawn among
 * each other. There is no box to point at, and selecting a kind already rings
 * its instances, which is what stands in for the line.
 *
 * Classed `holds`: the module owns the instance and hands it out, and control
 * never transfers along this edge. It is not `flow` (nothing is invoked), not
 * `shape` (which names a type, and is filtered off the rails), and not `data`
 * (which is a CEL read).
 *
 * An entry resolves the way it is written — a bare name in this module's scope,
 * or `Alias.name` for an instance re-exported from an import. An entry that
 * resolves to nothing keeps its row and loses only its edge: a name the library
 * lists but nothing provides is a fact about the manifest, and dropping the row
 * would hide exactly the export that is broken.
 */
function exportEdges(
  root: GraphNode,
  manifest: ResourceManifest,
  resolveName: (name: string, fromModule: string | undefined) => string | undefined,
  byQualifiedName: ReadonlyMap<string, string>,
  rowIdByPath: ReadonlyMap<string, string>,
): GraphEdge[] {
  const listed = (manifest as Record<string, unknown>).exports as
    | { resources?: unknown }
    | undefined;
  if (!Array.isArray(listed?.resources)) return [];

  const out: GraphEdge[] = [];
  listed.resources.forEach((entry, index) => {
    if (typeof entry !== "string") return;
    const to = byQualifiedName.get(entry) ?? resolveName(entry, root.module);
    if (!to) return;
    const path = `exports.resources[${index}]`;
    const edge: GraphEdge = {
      id: `${root.id}\0export\0${path}`,
      from: root.id,
      to,
      toName: entry,
      class: "holds",
      use: [],
      slot: "exports.resources",
      path,
    };
    const row = rowIdByPath.get(`${root.id}\0${path}`);
    if (row) edge.row = row;
    out.push(edge);
  });
  return out;
}

/**
 * Every `resources.<name>…` and `needs.<name>…` read in one resource's CEL, as
 * an edge.
 *
 * This is the dependency a manifest states without a slot: a config provider
 * read by five resources has five edges the reference graph cannot show, and an
 * observed-state read is the same shape one level in. Deduplicated per
 * (target, chain), since the same read at two sites is one fact about the pair.
 */
function dataEdges(
  node: GraphNode,
  manifest: ResourceManifest,
  resolveRead: (root: string, name: string, path: string) => string | undefined,
  isMember: (value: unknown) => boolean,
  rowIdByPath: ReadonlyMap<string, string>,
  rowsByOwner: ReadonlyMap<string, readonly { path: string; id: string }[]>,
  moduleNames: ReadonlySet<string>,
  /** What a read at `path` is deduplicated within: the inline declaration
   *  holding it, so each declaration keeps its own reads. */
  readerOf: (path: string) => string,
): GraphEdge[] {
  const out: GraphEdge[] = [];
  const seen = new Set<string>();
  // A scope member's reads are its own box's, never its holder's.
  walkOwnCelExpressions(manifest, "", (source, path, engine) => {
    for (const chain of celExpressionsOf(engine, source).flatMap((x) => accessChains(x, moduleNames))) {
      const root = chain[0]!;
      if ((root !== "resources" && root !== "needs") || chain.length < 2) continue;
      const targetName = chain[1]!;
      const to = resolveRead(root, targetName, path);
      if (!to || to === node.id) continue;
      const read = chain.join(".");
      const key = `${readerOf(path)}\0${to}\0${read}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const edge: GraphEdge = {
        id: `${node.id}\0data\0${path}\0${read}`,
        from: node.id,
        to,
        toName: targetName,
        class: "data",
        use: [],
        slot: "cel",
        path,
        read,
      };
      const row = rowIdByPath.get(`${node.id}\0${path}`) ?? rowAt(rowsByOwner, node.id, path);
      if (row) edge.row = row;
      out.push(edge);
    }
  }, isMember);
  return out;
}
