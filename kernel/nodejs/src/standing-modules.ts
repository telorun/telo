/**
 * The module contexts of a running application — the root's, one per isolated
 * import, one per shared library — and the places in them a reconcile replaces:
 * a name of a context, told by one key across all of them.
 */
import { isModuleKind } from "@telorun/analyzer";
import type { Holder } from "./holder.js";
import { ModuleContext } from "./module-context.js";
import { libraryInstanceOf } from "./controllers/module/library-instance.js";
import { sharedLibraries } from "./controllers/module/shared-libraries.js";

export interface Place {
  readonly context: ModuleContext;
  readonly name: string;
}

const identityOf = (context: ModuleContext): string => context.ownModule() ?? "";

/** The place `name` of `context` is, whichever load built the context. */
export function placeKey(context: ModuleContext, name: string): string {
  return JSON.stringify([identityOf(context), ...context.needPath, name]);
}

interface StandingModule {
  readonly context: ModuleContext;
  /** The aliases leading to it from the root: the first of the shortest ways, by name. */
  readonly aliases: readonly string[];
  /** The places of the imports reaching it: several for a shared library alone. */
  readonly imports: string[];
}

export class StandingModules {
  private readonly modules = new Map<ModuleContext, StandingModule>();
  private readonly places = new Map<string, Place>();
  /** The library each import led to when this was read, by the place of the import. */
  private readonly libraries = new Map<string, ModuleContext>();
  /** Every context, each instance of a library before every one of a module importing it. */
  readonly contexts: readonly ModuleContext[];
  readonly shared: ReadonlySet<ModuleContext>;

  constructor(readonly root: ModuleContext) {
    this.shared = new Set([...sharedLibraries(root).values()].map(({ context }) => context));
    const found: { context: ModuleContext; aliases: readonly string[] }[] = [{ context: root, aliases: [] }];
    // One only a scope run reached stands under the root by its own name.
    const visit = (context: ModuleContext, aliases: readonly string[], by?: string) => {
      const known = this.modules.get(context);
      if (known) return void (by !== undefined && known.imports.push(by));
      this.modules.set(context, { context, aliases, imports: by === undefined ? [] : [by] });
      if (context !== root) found.push({ context, aliases });
    };
    visit(root, []);
    const follow = () => {
      for (let next = found.shift(); next; next = found.shift()) {
        for (const [name] of next.context.ownDeclarations().sort(([a], [b]) => (a < b ? -1 : 1))) {
          const library = next.context.importedLibrary(name);
          if (!library) continue;
          const by = this.key(next.context, name);
          this.libraries.set(by, library);
          visit(library, [...next.aliases, name], by);
        }
      }
    };
    follow();
    for (const context of this.shared) {
      if (this.modules.has(context)) continue;
      visit(context, [context.ownModuleName() ?? ""]);
      follow();
    }

    const ordered: ModuleContext[] = [];
    const seen = new Set<ModuleContext>();
    const place = (context: ModuleContext) => {
      if (seen.has(context)) return;
      seen.add(context);
      for (const library of this.importedBy(context)) place(library);
      ordered.push(context);
    };
    place(root);
    for (const context of this.shared) place(context);

    // Any instance of a library may hold the registration of a kind another one
    // creates resources of, so no instance of it comes after an importer's.
    const imported = new Map<string, Set<string>>();
    for (const context of ordered) {
      const module = identityOf(context);
      const reached = imported.get(module) ?? new Set();
      imported.set(module, reached);
      for (const library of this.importedBy(context)) reached.add(identityOf(library));
    }
    const depths = new Map<string, number>();
    const depthOf = (module: string): number => {
      const known = depths.get(module);
      if (known !== undefined) return known;
      depths.set(module, 0);
      const depth = Math.max(0, ...[...imported.get(module)!].map((library) => depthOf(library) + 1));
      depths.set(module, depth);
      return depth;
    };
    this.contexts = ordered.sort((a, b) => depthOf(identityOf(a)) - depthOf(identityOf(b)));
  }

  /**
   * The contexts in the order what a reconcile replaces is made again in, one
   * group per module: of its instances those that register a kind of it, as
   * `registers` tells, before those that only create resources of one.
   */
  makingOrder(registers: (context: ModuleContext) => boolean): ModuleContext[][] {
    const groups = new Map<string, ModuleContext[]>();
    for (const context of this.contexts) {
      const module = identityOf(context);
      groups.set(module, [...(groups.get(module) ?? []), context]);
    }
    return [...groups.values()].map((group) => [...group.filter(registers), ...group.filter((each) => !registers(each))]);
  }

  has(context: unknown): context is ModuleContext {
    return this.modules.has(context as ModuleContext);
  }

  /** The instance of the module `context` is of that the root leads to first. */
  firstOf(context: ModuleContext): ModuleContext {
    const module = context.ownModule();
    for (const each of this.modules.keys()) if (each.ownModule() === module) return each;
    return context;
  }

  /** The library the import `alias` of `context` led to. */
  library(context: ModuleContext, alias: string): ModuleContext | undefined {
    return this.libraries.get(placeKey(context, alias));
  }

  /** The imports of `context`, each with the library it led to. */
  importsBy(context: ModuleContext): { readonly alias: string; readonly library: ModuleContext }[] {
    return [...this.libraries].flatMap(([by, library]) => {
      const at = this.at(by);
      return at.context === context ? [{ alias: at.name, library }] : [];
    });
  }

  private importedBy(context: ModuleContext): ModuleContext[] {
    return this.importsBy(context).map(({ library }) => library);
  }

  /** The places of the imports reaching `context`. */
  importsOf(context: ModuleContext): readonly string[] {
    return this.modules.get(context)?.imports ?? [];
  }

  /** `context` and every one whose imports lead to it. */
  importers(context: ModuleContext): Set<ModuleContext> {
    const found = new Set([context]);
    for (const each of found) for (const key of this.importsOf(each)) found.add(this.at(key).context);
    return found;
  }

  /** `context` and every one its imports lead to. */
  beneath(context: ModuleContext): Set<ModuleContext> {
    const found = new Set([context]);
    for (const each of found) for (const library of this.importedBy(each)) found.add(library);
    return found;
  }

  key(context: ModuleContext, name: string): string {
    const key = placeKey(context, name);
    if (!this.places.has(key)) this.places.set(key, { context, name });
    return key;
  }

  at(key: string): Place {
    return this.places.get(key)!;
  }

  /** Whether `key` is a place of one of the contexts, rather than another thing
   *  the edges of a plan join. */
  isPlace(key: string): boolean {
    return this.places.has(key);
  }

  /** `places` by the context each is of. */
  byContext(places: Iterable<string>): Map<ModuleContext, Set<string>> {
    const found = new Map<ModuleContext, Set<string>>();
    for (const place of places) {
      const { context, name } = this.at(place);
      found.set(context, (found.get(context) ?? new Set()).add(name));
    }
    return found;
  }

  /** What `context` calls a function of an import by, of each export at one of `places`. */
  callsInto(context: ModuleContext, places: ReadonlySet<string>): string[] {
    return this.importsBy(context).flatMap(({ alias, library }) =>
      library.exportedNames().flatMap((name) => {
        const at = this.exported(library, name);
        return at && places.has(placeKey(at.context, at.name)) ? [`${alias}.${name}`] : [];
      }),
    );
  }

  /** `name` of `context` as an outcome names it: beneath the aliases leading to it. */
  label(context: ModuleContext, name: string): string {
    return [...(this.modules.get(context)?.aliases ?? []), name].join(".");
  }

  /** Where `holder` is or belongs to: its place, a shared library whole for its
   *  document; none for what stands in no context here. */
  placeOf(holder: Holder): string | undefined {
    for (let at: Holder | undefined = holder; at; at = at.within) {
      if (!this.has(at.module)) continue;
      return at.module !== this.root && at.module.isOwnDocument(at) ? moduleNode(at.module) : this.key(at.module, at.name);
    }
    return undefined;
  }

  /** Where the export `name` of `context`'s library is declared, through every
   *  library re-exporting it. */
  exported(context: ModuleContext, name: string): Place | undefined {
    const seen = new Set<ModuleContext>();
    for (let at: ModuleContext | undefined = context; at && !seen.has(at); ) {
      seen.add(at);
      const { alias } = libraryInstanceOf(at)?.exportEntries.find((entry) => entry.name === name) ?? {};
      if (alias === undefined || alias === "Self") return { context: at, name };
      at = this.library(at, alias);
    }
    return undefined;
  }
}

/**
 * The places each node id leads to: a declaration's own, a library document's
 * its imports, and what a library borrows its imports too, whose owners hand it
 * down. A kind document's is the kind, which one of the instances of its module
 * registered. Only a node of a library no import but a scope run's reaches
 * leads nowhere: each run makes its resources of what runs then, and what one
 * of them read is found by its holder.
 */
export class NodePlaces {
  private readonly holders = new Map<string, string>();

  constructor(
    private readonly modules: StandingModules,
    /** Whether `context` declares `name` in the load that runs or in the next. */
    private readonly declares: (context: ModuleContext, name: string) => boolean,
    private readonly isKind: (canonical: string) => boolean,
  ) {}

  /** Lead the ids of `holder` to its place where nothing declares them. */
  hold(holder: Holder): void {
    const place = this.modules.placeOf(holder);
    if (place !== undefined) this.holders.set(holder.id, place);
  }

  /** The places `id` leads to, as an analysis of the module of `base` names it,
   *  or as what runs is recorded under. */
  get(id: string, base: ModuleContext = this.modules.root): readonly string[] {
    const [instance, kind, name] = id.split("\0") as [string, string, string | undefined];
    if (name === undefined) {
      // A library's own document is named by no module: it is the one `base` is of.
      if (instance === "Telo.Library") return this.modules.importsOf(base);
      return this.isApplication(base, instance) || this.declares(base, kind) ? [this.modules.key(base, kind)] : [];
    }
    const found = new Set<string>();
    for (const context of this.instancesOf(instance, base)) for (const place of this.within(context, instance, kind, name)) found.add(place);
    if (found.size === 0) {
      const held = this.holders.get(id);
      if (held !== undefined) found.add(held);
    }
    return [...found];
  }

  private within(context: ModuleContext, instance: string, kind: string, name: string): readonly string[] {
    const { modules } = this;
    // A module's kinds and resources share its names.
    const canonical = `${moduleOf(instance)}.${name}`;
    if (this.isKind(canonical)) return [kindNode(canonical)];
    if (kind === "Telo.Library") return modules.importsOf(context);
    if (this.isApplication(context, kind)) return [modules.key(context, name)];
    if (this.declares(context, name) && !context.isBorrowed(name)) return [modules.key(context, name)];
    const exported = modules.exported(context, name);
    if (exported && exported.context !== context && this.declares(exported.context, exported.name)) {
      return [modules.key(exported.context, exported.name)];
    }
    return modules.importsOf(context);
  }

  /** The one document standing at a place that no load declares there as a resource. */
  private isApplication(context: ModuleContext, kind: string): boolean {
    return context === this.modules.root && isModuleKind(kind);
  }

  private instancesOf(instance: string, base: ModuleContext): readonly ModuleContext[] {
    const { modules } = this;
    const module = moduleOf(instance);
    const path = instance.slice(module.length + 1);
    // An analysis names by no path the one instance of a module it holds, and by
    // an empty one what a library re-exports of another.
    if (path === "" && base.ownModule() === module) return [base];
    const of = [...modules.contexts].filter((context) => context.ownModule() === module);
    if (path !== "") {
      const at = of.filter(({ needPath }) => {
        const own = needPath.join("/");
        return own === path || own === [...base.needPath, path].join("/");
      });
      if (at.length > 0) return at;
    }
    const beneath = modules.beneath(base);
    const reached = of.filter((context) => beneath.has(context));
    return reached.length > 0 ? reached : of;
  }
}

const moduleOf = (instance: string): string => instance.split("/", 1)[0]!;

/** The registration of the kind `canonical`, among the places of a plan. */
export function kindNode(canonical: string): string {
  return `kind\0${canonical}`;
}

export function kindOfNode(node: string): string | undefined {
  return node.startsWith("kind\0") ? node.slice("kind\0".length) : undefined;
}

/** `context` whole, among the places of a plan: it goes with the last import reaching it. */
export function moduleNode(context: ModuleContext): string {
  return `module\0${placeKey(context, "")}`;
}
