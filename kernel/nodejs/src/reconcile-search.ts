/**
 * What a reconcile replaces, across every module context that stands, by one
 * rule in each: a changed resource with everything bound early to it. What it
 * looks for replacements among are the places of `StandingModules`, the kinds
 * registered and the libraries' contexts, joined by what each cannot outlive.
 */
import { acquiresAtInitOf, isModuleKind, needSupplyOf, readSuppliedNeeds } from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";
import type { EarlyBoundEdges, HeldLoad, RunningEdge } from "./early-bound-edges.js";
import type { Holder } from "./holder.js";
import { roleOfInstance } from "./instance-entry-point.js";
import { kindsWritten, modulesRunIn, type KindReach } from "./kind-reach.js";
import type { LibraryAnalysis, ModuleDeclarations } from "./library-loads.js";
import type { ModuleContext } from "./module-context.js";
import { rootDeclarationId, runningIdOf } from "./running-declaration.js";
import { impactClosure } from "./resource-edges.js";
import { restartedInPlace, type PlaceEdge, type ReplacementPlan } from "./replacement-parts.js";
import { policyFingerprint } from "./runtime-registry.js";
import { instancesOf, standsAlone } from "./standing-instances.js";
import { kindNode, kindOfNode, moduleNode, NodePlaces, StandingModules } from "./standing-modules.js";

/** One load as the search reads it. */
export interface SearchedLoad {
  readonly root: HeldLoad;
  readonly kinds: KindReach;
  /** What it declares in a standing context; what runs there where it says
   *  nothing of its own. */
  declared(context: ModuleContext): ModuleDeclarations;
  analysis(context: ModuleContext): LibraryAnalysis;
}

/** What the search asks of the kernel. */
export interface SearchHost {
  /** The early-bound edges of what the module `context` runs, once `next`
   *  replaces `previous`, named as an analysis of that module names them. */
  boundEdges(context: ModuleContext, previous: HeldLoad, next: HeldLoad): EarlyBoundEdges;
  /** Every holder something of the declarations was read by at run time. */
  readers(): Iterable<Holder>;
  acquiresAtInit(manifest: ResourceManifest): boolean;
}

export interface ReconcileSearch {
  readonly modules: StandingModules;
  readonly previous: SearchedLoad;
  readonly next: SearchedLoad;
  /** The shared library each import of the next load leads to, by its place. */
  readonly targets: ReadonlyMap<string, ModuleContext>;
}

/** A service or task something started, by the place it stands at. */
export interface Started {
  readonly place: string;
  readonly holder: Holder;
}

/** What a restart in place unwinds. */
export interface Restarts {
  readonly places: ReadonlySet<string>;
  /** The kinds registered again, by canonical name. */
  readonly kinds: ReadonlySet<string>;
  /** The libraries that go whole, with the imports reaching them. */
  readonly whole: ReadonlySet<ModuleContext>;
}

export class ReplacementSearch {
  readonly places: NodePlaces;
  readonly started: readonly Started[];
  /** What cannot outlive a target. */
  private readonly dependencies = new Map<string, Set<string>>();
  /** Of those, the ones built with the target as one part. */
  private readonly bound: PlaceEdge[] = [];
  /** The ones that only go when the target does. */
  private readonly follows: PlaceEdge[] = [];
  /** What the next load binds early, and what it refers to. */
  private readonly later: PlaceEdge[] = [];
  private readonly outdated = new Set<string>();
  private readonly read = new Set<ModuleContext>();
  /** Every dependency as {@link impactClosure} takes it. */
  private closed: Map<string, readonly string[]> | undefined;

  constructor(
    private readonly host: SearchHost,
    readonly search: ReconcileSearch,
    /** What was started before anything was unwound, where something was. */
    started?: readonly Started[],
  ) {
    const { modules, previous, next } = search;
    this.places = new NodePlaces(
      modules,
      (context, name) => previous.declared(context).resources.has(name) || next.declared(context).resources.has(name),
      (canonical) => previous.kinds.definition(canonical) !== undefined || next.kinds.definition(canonical) !== undefined,
    );
    for (const holder of host.readers()) this.places.hold(holder);
    this.started = started ?? modules.contexts.flatMap((context) =>
      instancesOf(context).flatMap(({ name, holder }) =>
        holder && holder.reaches.length > 0 ? [{ place: modules.key(context, name), holder }] : [],
      ),
    );
    for (const context of modules.contexts) this.readContext(context);
    // An import reaching a shared library that goes whole waits for the next one.
    for (const [place, context] of search.targets) this.follow(place, moduleNode(context));
  }

  private depend(holder: string, target: string): void {
    if (holder === target) return;
    let targets = this.dependencies.get(holder);
    if (!targets) this.dependencies.set(holder, (targets = new Set()));
    if (targets.has(target)) return;
    targets.add(target);
    this.closed = undefined;
  }

  bind(holder: string, target: string): void {
    this.depend(holder, target);
    this.bound.push([holder, target]);
  }

  private follow(holder: string, target: string): void {
    this.depend(holder, target);
    this.follows.push([holder, target]);
  }

  /** What stands in `context` whatever its declarations read of one another. */
  private readContext(context: ModuleContext): void {
    const { modules, previous, next } = this.search;
    const own = moduleNode(context);
    const module = context.ownModule();
    if (!modules.shared.has(context)) for (const by of modules.importsOf(context)) this.follow(own, by);
    const registered = new Set([...previous.declared(context).kinds.keys(), ...next.declared(context).kinds.keys()]);
    for (const name of registered) this.readKind(`${module}.${name}`);
    const standing = new Map(context.ownDeclarations());
    for (const name of new Set([...standing.keys(), ...next.declared(context).resources.keys()])) {
      if (registered.has(name)) continue;
      const place = modules.key(context, name);
      if (context !== modules.root) this.follow(place, own);
      // What a controller registered comes and goes with the resource it runs for.
      const registrant = context.registeredBy.get(name);
      if (registrant !== undefined) {
        this.bind(place, modules.key(context, registrant));
        this.bind(modules.key(context, registrant), place);
      }
      for (const [load, declaration] of [
        [previous, standing.get(name)],
        [next, next.declared(context).resources.get(name)],
      ] as const) {
        if (!declaration || isModuleKind(declaration.kind)) continue;
        const written = kindsWritten(declaration);
        for (const kind of load.kinds.of(written, module)) {
          this.readKind(kind);
          this.follow(place, kindNode(kind));
        }
        for (const ran of modulesRunIn(context, written, load.kinds)) this.follow(place, moduleNode(ran));
      }
      // An import hands its library the very instances it is given.
      const given = standing.get(name);
      if (given?.kind === "Telo.Import") {
        const fulfilments = Object.values(readSuppliedNeeds(given)).flatMap((value) => {
          const supply = needSupplyOf(value);
          return supply.form === "whole" ? [supply.target.name] : [];
        });
        for (const held of [...this.held(context, name), ...this.placesNamed(context, fulfilments)]) this.bind(place, held);
      }
    }
  }

  private readonly kindsRead = new Set<string>();

  /** A kind is registered with what it inherits. */
  private readKind(canonical: string): void {
    if (this.kindsRead.has(canonical)) return;
    this.kindsRead.add(canonical);
    for (const { kinds } of [this.search.previous, this.search.next]) {
      const parent = kinds.parentOf(canonical);
      if (parent === undefined) continue;
      this.readKind(parent);
      this.bind(kindNode(canonical), kindNode(parent));
    }
  }

  /** The places of what `name` of `context` was created holding; of an import it
   *  holds, everything the library exports besides. */
  private held(context: ModuleContext, name: string): string[] {
    return this.placesNamed(context, context.createdHolding().get(name) ?? []);
  }

  private placesNamed(context: ModuleContext, names: readonly string[]): string[] {
    const { modules } = this.search;
    return names.flatMap((name) => {
      if (context.isBorrowed(name)) return modules.importsOf(context);
      const library = modules.library(context, name);
      return [modules.key(context, name), ...(library ? this.exportsOf(library) : [])];
    });
  }

  private exportsOf(library: ModuleContext): string[] {
    const { modules } = this.search;
    return library.exportedNames().flatMap((name) => {
      const at = modules.exported(library, name);
      return at ? [modules.key(at.context, at.name)] : [];
    });
  }

  /** Read what the declarations of `context` bind early, once. */
  private readEdges(context: ModuleContext): void {
    if (this.read.has(context)) return;
    this.read.add(context);
    const { modules, previous, next } = this.search;
    const isRoot = context === modules.root;
    const before = isRoot ? previous.root : heldLibrary(previous.root, previous.analysis(context));
    const after = isRoot ? next.root : heldLibrary(next.root, next.analysis(context));
    const running = this.host.boundEdges(context, before, after);
    const holding = (place: string) => {
      const at = modules.at(place);
      return this.held(at.context, at.name);
    };
    for (const edge of this.placed(context, running.edges, holding)) this.bind(...edge);
    for (const id of running.outdated()) for (const place of this.places.get(id, context)) this.outdated.add(place);
    this.later.push(
      ...this.placed(context, after.reads.earlyBoundAgainst(after.reads), (place) => this.referred(place)),
    );
  }

  /** What the next load's declaration at `place` refers to, bound early or not. */
  private referred(place: string): string[] {
    if (!this.search.modules.isPlace(place)) return [];
    const { context, name } = this.search.modules.at(place);
    const declaration = this.search.next.declared(context).resources.get(name);
    return declaration ? this.placesNamed(context, context.dependenciesOf(declaration)) : [];
  }

  /** `edges` between node ids as edges between places. Of a holder that was not
   *  read whole no edge is known to be late, so it is bound to all it `refersTo`. */
  private placed(
    context: ModuleContext,
    edges: Iterable<{ readonly holder: string; readonly target?: string; readonly because: RunningEdge["because"] }>,
    refersTo: (place: string) => readonly string[],
  ): PlaceEdge[] {
    const { modules } = this.search;
    const out: PlaceEdge[] = [];
    for (const { holder, target, because } of edges) {
      for (const from of this.places.get(holder, context).flatMap((node) => this.runningThrough(node, context))) {
        const targets =
          target !== undefined
            ? this.places.get(target, context)
            : because.by === "unread" && modules.isPlace(from)
              ? refersTo(from)
              : [];
        for (const to of targets) {
          out.push([from, to]);
          // Nothing says what of an import such a holder keeps.
          if (because.by !== "unrecorded" && because.by !== "undeclared") continue;
          const at = modules.isPlace(to) ? modules.at(to) : undefined;
          const library = at && modules.library(at.context, at.name);
          if (library) for (const exported of this.exportsOf(library)) out.push([from, exported]);
        }
      }
    }
    return out.filter(([from, to]) => from !== to);
  }

  /** The places of what runs the body of the kind `node` is in `context`; `node`
   *  itself where it is a place. */
  private runningThrough(node: string, context: ModuleContext): readonly string[] {
    const kind = kindOfNode(node);
    if (kind === undefined) return [node];
    const { modules } = this.search;
    if (kind.slice(0, kind.lastIndexOf(".")) !== context.ownModule()) return [];
    return this.follows.flatMap(([place, target]) =>
      target === node && (modules.at(place)?.context === context || this.dependencies.get(place)?.has(moduleNode(context))) ? [place] : [],
    );
  }

  /** `names` and what goes with them: everything bound early to one of them, a
   *  shared library with the last import reaching it, and every running service
   *  and task nothing starts that stands once they are replaced and the next load
   *  does not surely start. */
  closure(names: Iterable<string>): Set<string> {
    const { modules } = this.search;
    let going = new Set(names);
    // Nothing changed, so nothing is derived differently: an analysis is not run to say so.
    if (going.size === 0) return going;
    this.readEdges(modules.root);
    for (;;) {
      for (const place of this.outdated) going.add(place);
      this.closed ??= new Map([...this.dependencies].map(([holder, targets]) => [holder, [...targets]]));
      going = impactClosure(going, this.closed);
      let grew = false;
      for (const context of modules.shared) {
        const imports = modules.importsOf(context);
        if (going.has(moduleNode(context)) || imports.length === 0 || !imports.every((by) => going.has(by))) continue;
        going.add(moduleNode(context));
        grew = true;
      }
      for (const context of this.unread(going)) {
        this.readEdges(context);
        grew = true;
      }
      if (grew) continue;
      const unstarted = this.unstarted(going);
      if (unstarted.length === 0) return going;
      for (const place of unstarted) going.add(place);
    }
  }

  /** The contexts not read yet that may hold something of `going`. */
  private unread(going: ReadonlySet<string>): ModuleContext[] {
    const { modules } = this.search;
    const holding = new Set<ModuleContext>();
    for (const place of going) {
      if (!modules.isPlace(place)) continue;
      for (const context of modules.importers(modules.at(place).context)) holding.add(context);
    }
    return [...holding].filter((context) => !this.read.has(context) && !going.has(moduleNode(context)));
  }

  private unstarted(going: ReadonlySet<string>): string[] {
    const { modules, next } = this.search;
    const goes = (holder: Holder): boolean => {
      const place = modules.placeOf(holder);
      return place !== undefined && going.has(place);
    };
    const stands = (holder: Holder): boolean =>
      holder.reaches.some(({ starter }) => starter === undefined || (starter.stands && !goes(starter)));
    const orphans = this.started.filter(({ place, holder }) => !going.has(place) && !stands(holder));
    if (orphans.length === 0) return [];
    // What the application starts for certain, then what each library's own
    // targets do once they are. An id by no import path is of every instance of
    // its library, and the walk through the one meant names it by its path too.
    const onePlace = (id: string, context?: ModuleContext): readonly string[] => {
      const places = this.places.get(id, context);
      return places.length === 1 ? places : [];
    };
    const again = new Set(
      this.started.flatMap(({ holder }) => (stands(holder) ? [holder.id, ...(onePlace(holder.plainId).length > 0 ? [holder.plainId] : [])] : [])),
    );
    const sure = new Set<string>();
    for (const id of next.root.surelyStarted(again)) for (const place of onePlace(id)) sure.add(place);
    for (const { place, holder } of this.started) if (stands(holder)) sure.add(place);
    // One that goes whole is asked by the walk above, and may be of no next load.
    const libraries = new Set(
      orphans.flatMap(({ place }) => [...modules.importers(modules.at(place).context)]).filter((context) => !going.has(moduleNode(context))),
    );
    libraries.delete(modules.root);
    for (const context of [...modules.contexts].reverse()) {
      if (!libraries.has(context)) continue;
      const own = [...sure].flatMap((place) => {
        const at = modules.at(place);
        const declaration = at.context === context ? next.declared(context).resources.get(at.name) : undefined;
        return declaration ? [rootDeclarationId(declaration)] : [];
      });
      for (const id of next.analysis(context).surelyStarted(new Set(own))) for (const place of onePlace(id, context)) sure.add(place);
    }
    return orphans.flatMap(({ place }) => (sure.has(place) ? [] : [place]));
  }

  /**
   * What `changed` replaces, and how, or why nothing here can: the application
   * document holds its targets, sinks and catalogs, and is the one resource
   * nothing here can rebuild — only an install re-applies what it carries.
   */
  plan(changed: Iterable<string>): ReplacementPlan | { readonly halted: string } {
    const { modules, next } = this.search;
    const replaced = this.closure(changed);
    const whole = this.wholeOf(replaced);
    const places = [...replaced].filter((node) => modules.isPlace(node));
    const running = (place: string) => {
      const { context, name } = modules.at(place);
      return context.ownDeclarations().some(([each]) => each === name) ? context.resourceInstances.get(name)?.instance : undefined;
    };
    const declared = (place: string) => {
      const { context, name } = modules.at(place);
      return context.declaredManifestFor(name);
    };
    if (places.some((place) => modules.at(place).context === modules.root && isModuleKind(declared(place)?.kind ?? ""))) {
      return { halted: "the application document is in the impact set" };
    }
    const nextOf = (place: string) => {
      const { context, name } = modules.at(place);
      return next.declared(context).resources.get(name);
    };
    const added = (place: string) => modules.isPlace(place) && declared(place) === undefined;
    const alone = (place: string): boolean => {
      const { context, name } = modules.at(place);
      const instance = running(place);
      return instance !== undefined && (modules.library(context, name) !== undefined || standsAlone(instance));
    };
    // A holder the next load does not declare as it stood is bound to all it holds.
    const gone = places.filter((place) => {
      const { context, name } = modules.at(place);
      const declaration = nextOf(place);
      const id = runningIdOf(context, name);
      return id !== undefined && (!declaration || (context === modules.root && rootDeclarationId(declaration) !== id));
    });
    // One added that acquires has nothing to stand beside, unless this very load
    // takes down what it may be taking over from.
    const takesOver = places.some((place) => {
      const instance = running(place);
      return instance !== undefined && acquiresAtInitOf(roleOfInstance(instance));
    });
    const registrations = this.registrations(replaced, whole);
    const inPlace = restartedInPlace({
      places: replaced,
      bound: [
        ...this.bound,
        ...this.later,
        ...gone.flatMap((place) => {
          const { context, name } = modules.at(place);
          return this.held(context, name).map((target): PlaceEdge => [place, target]);
        }),
      ],
      follows: this.follows,
      refersTo: places.flatMap((place) => this.referred(place).map((target): PlaceEdge => [place, target])),
      added,
      inPlace: (node) => {
        const kind = kindOfNode(node);
        if (kind !== undefined) return registrations.get(kind)?.waits === true;
        if (!modules.isPlace(node)) return true;
        const declaration = nextOf(node);
        return alone(node) || (takesOver && added(node) && declaration !== undefined && this.host.acquiresAtInit(declaration));
      },
    });
    const restarted = this.nodesHeld(inPlace, whole, registrations);
    const built = this.nodesHeld([...replaced].filter((node) => !inPlace.has(node)), whole, registrations);
    return {
      bound: this.bound,
      inPlace: restarted.places,
      beside: built.places,
      whole,
      kinds: { beside: built.kinds, inPlace: restarted.kinds },
    };
  }

  private wholeOf(replaced: ReadonlySet<string>): Set<ModuleContext> {
    return new Set(this.search.modules.contexts.filter((context) => replaced.has(moduleNode(context))));
  }

  /** What restarting `nodes` in place unwinds. */
  restarts(nodes: Iterable<string>): Restarts {
    const going = this.closure(nodes);
    const whole = this.wholeOf(going);
    return { ...this.nodesHeld(going, whole, this.registrations(going, whole)), whole };
  }

  /** The places of `nodes`, less those of a library that goes whole, and its kinds. */
  private nodesHeld(nodes: Iterable<string>, whole: ReadonlySet<ModuleContext>, registrations: Registrations) {
    const { modules } = this.search;
    const places = new Set<string>();
    const kinds = new Set<string>();
    for (const node of nodes) {
      const kind = kindOfNode(node);
      if (kind !== undefined) {
        kinds.add(kind);
        for (const place of registrations.get(kind)?.places ?? []) places.add(place);
      } else if (modules.isPlace(node) && !whole.has(modules.at(node).context)) places.add(node);
    }
    return { places, kinds };
  }

  /**
   * Where each kind of `replaced` is registered again: by whoever registered it,
   * or — where that goes with its import — by the first instance of its library
   * that stands under the same controller selection. One whose every instance
   * goes `waits` for the first of them to be back.
   */
  private registrations(
    replaced: ReadonlySet<string>,
    whole: ReadonlySet<ModuleContext>,
  ): Registrations {
    const { modules, next } = this.search;
    const found = new Map<string, { places: string[]; waits: boolean }>();
    for (const node of replaced) {
      const kind = kindOfNode(node);
      if (kind === undefined) continue;
      const dot = kind.lastIndexOf(".");
      const name = kind.slice(dot + 1);
      const instances = [...modules.contexts].reverse().filter((context) => context.ownModule() === kind.slice(0, dot));
      const standing = instances.filter((context) => !whole.has(context));
      const holds = (context: ModuleContext) => context.declaredManifestFor(name) !== undefined;
      const owners = standing.filter(holds);
      if (next.kinds.definition(kind)) {
        const registered = new Set(owners.map(selectionOf));
        for (const context of standing) {
          if (registered.has(selectionOf(context))) continue;
          registered.add(selectionOf(context));
          owners.push(context);
        }
      }
      found.set(kind, {
        places: owners.map((context) => modules.key(context, name)),
        waits: owners.length === 0 && instances.length > 0,
      });
    }
    return found;
  }
}

type Registrations = ReadonlyMap<string, { readonly places: readonly string[]; readonly waits: boolean }>;

const selectionOf = (context: ModuleContext): string => policyFingerprint(context.getControllerPolicy());

/** `root`, asked what a library's own analysis read. */
function heldLibrary(root: HeldLoad, { reads }: LibraryAnalysis): HeldLoad {
  return { ...root, reads };
}
