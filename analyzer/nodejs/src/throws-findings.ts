/**
 * Throws over every configuration at once: the throws pass
 * (`validate-throws-coverage.ts`) — each declaration's throw union, the catch
 * ladder each dispatch site climbs, rules 1, 4 and 7, the unbounded-union rule
 * and the retry-policy checks — run once over the conditioned call graph, every
 * code of a union, rung of a ladder and finding carrying where it holds.
 *
 * A declaration is read once per chain of the options inside it, as the graph
 * reads it: a site (a step list, a reference slot, a catch list) is found in
 * the reading whose chain is the options enclosing it, and its value is read
 * from the union with every choice beneath it flattened into its options, so a
 * choice is read once whatever choices stand beside it. A reference's targets
 * are the graph's edges at its place. A memo is kept per declaration and
 * where it has been computed, so each configuration's union is the one its run
 * computes in the order it computes it, a cycle short-circuiting as there.
 *
 * Each finding is rendered in the raw form a run's own finding takes, read
 * where it holds; a branch no configuration takes is projected once, at its
 * baseline with its forcing. Where nothing varies, a catch list of a
 * declaration holding no choice is judged off the one configuration's catch
 * ladder, as the plain driver judges it.
 *
 * Browser-safe.
 */
import { appendConcreteKey } from "@telorun/sdk";
import type { CelEnvironment } from "@telorun/cel";
import { isAmbientContractErrorCode, type ResourceDefinition, type ResourceManifest } from "@telorun/sdk";
import { isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import { scopeResolverForModule, type AliasResolver } from "./alias-resolver.js";
import type { ResourceGraphNode } from "./call-graph.js";
import { extractCoveredCodes, type CatchEntryReading, type CatchLadder, type CatchList } from "./catch-scope.js";
import { readCatchesFor } from "./catches-for-slot.js";
import { intersectDataSchemas } from "./caught-member.js";
import { observingKeyCosts, reportKeyCost } from "./cel-site-judgements.js";
import {
  choicesOnTheWay,
  compareRanks,
  viewOf,
  type ConditionedCallGraph,
  type GraphWorld,
  type HeldGraphEdge,
  type HeldGraphNode,
} from "./conditioned-call-graph.js";
import {
  isAlternatives,
  takenAt,
  type AlternativeOption,
  type Alternatives,
  type ConditionedExpansion,
  type ConditionedView,
  type World,
} from "./conditioned-expansion.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { TRUE, type Condition } from "./presence-condition.js";
import { transfersControl, type RefSlot } from "./ref-slot.js";
import { enclosingObject, slotArguments, STEP_ARGUMENTS, writtenInputs } from "./call-arguments.js";
import {
  codesFromDefinition,
  codesUnderOwnContract,
  createResolveCtx,
  declaredCodes,
  handsFailureBack,
  injectedUnion,
  readingShapes,
  PLAIN_ERROR_CODE,
  readCodeExpression,
  resolveThrowsUnion,
  throwsBlockOf,
  throwsUses,
  type ResolveCtx,
  type ThrowsCodeMeta,
  type ThrowsUnion,
} from "./resolve-throws-union.js";
import { resolveSlotUseAt } from "./call-graph.js";
import { isInjectedDeclaration } from "./resource-input.js";
import { retryForSites, retryForTargetField } from "./retry-for-slot.js";
import { manifestNames } from "./scoped-name-resolver.js";
import type { StepSlot } from "./step-slot.js";
import { parseKeys } from "./template-expansion.js";
import type { ThrowsSites } from "./throws-sites.js";
import { aboutDeclaration } from "./placement.js";
import { messageLead } from "./declaration-label.js";
import type { AnalysisDiagnostic } from "./types.js";
import { readDeadBranches, type DeadFinding, type PassTable, type ReadFinding } from "./union-passes.js";
import {
  catchAllNotLastDiagnostic,
  checkCelChainAgainstDataSchema,
  collectCelStrings,
  denominatorText,
  handlerText,
  nonRetryableNotThrownDiagnostic,
  unboundedUnionDiagnostic,
  uncoveredCodesDiagnostic,
  undeclaredCodeDiagnostic,
  validateThrowsDeclarations,
  kindDocumentRoleReader,
  type ThrowsPlacement,
} from "./validate-throws-coverage.js";
import { shapesReadIn, type VaryingShapes } from "./varying-shapes.js";
import { splitByReads, type DeadBranchRun, type WorldReader } from "./world-reader.js";

type Key = string | number;
type Keys = readonly Key[];

export interface ThrowsInputs {
  readonly graph: ConditionedCallGraph;
  readonly union: ConditionedExpansion;
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: ReadonlySet<string>;
  readonly env: CelEnvironment;
  /** Each imported library's full documents. */
  readonly libraries: Map<string, ResourceManifest[]>;
  /** The branches no configuration takes, each projected once. */
  readonly deadBranches: readonly DeadBranchRun[];
  /** The analysis's one reading of throws sites, which its catch ladders read
   *  too: a declaration holding no choice takes its sites from it. */
  readonly sites: ThrowsSites;
  /** Where nothing varies, the catch ladder over the one configuration: a
   *  catch list of a declaration holding no choice is judged off its unions,
   *  rungs and entry readings, the work the plain driver judges it by. */
  readonly ladder?: () => CatchLadder;
  /** The named shapes some configuration varies; absent, none. */
  readonly varying?: VaryingShapes;
}

/** A union read off a kind, and where the named shapes its contract names make
 *  it that. */
interface ShapedUnion {
  readonly condition: Condition;
  readonly value: ThrowsUnion;
}

/** The graph and the options of the union, in the connectives `T` computes in. */
interface ThrowsWorld<T> extends GraphWorld<T> {
  option(option: AlternativeOption): T;
}

/** One way a value is written, and where. */
interface Held<T, V = unknown> {
  readonly value: V;
  readonly held: T;
}

/** A code of a union: where it is in it, and its metadata where each
 *  contributor is the first to add it. */
interface Code<T> {
  held: T;
  readonly metas: { readonly meta: ThrowsCodeMeta; held: T }[];
}

interface Union<T> {
  readonly codes: Map<string, Code<T>>;
  /** `ThrowsUnion.unraised`: the codes a list may name where no call raises
   *  them. */
  readonly unraised: Map<string, Code<T>>;
  unbounded: T;
  plain: T;
}

/** A finding, where it holds, and its raw form where `read` reads. */
interface Found<T> {
  readonly held: T;
  render(read: WorldReader<T>): AnalysisDiagnostic[];
}

/** A place a declaration drives another through. */
interface DrivenSite<T> {
  readonly kind: "step" | "ref";
  /** From the declaration's root. */
  readonly keys: Keys;
  readonly held: T;
  readonly stepSlots: readonly StepSlot[];
  readonly refSlots: readonly RefSlot[];
  /** Whether, read at this site, a slot hands a failure back — read only
   *  where a union inherits through it. */
  handsBack(): boolean;
  /** For a mapping-built step list: the list as the mapping builds it. */
  readonly built?: unknown[];
  /** Where the call through a reference slot writes each input. */
  readonly written?: () => Written<T>;
}

/** Where a call writes an input. */
type Written<T> = (input: string) => T;

/** What one entry proves, and whether rule 7 reads it as a catch-all — which
 *  it does for an entry holding nothing too. */
interface EntryReading extends CatchEntryReading {
  readonly unguarded: boolean;
}

/** One way a catch list is written. */
interface ListPart<T> {
  readonly held: T;
  /** Each entry, by where it is written, each way it reads. */
  readonly entries: { readonly index: number; readonly readings: Held<T, EntryReading>[] }[];
}

/** One catch list of a reading, what only a judgement of it or of another
 *  list reads computed at first use. */
class ListSite<T> {
  private read?: ListPart<T>[];
  private absolute?: Keys;
  private handler?: Keys;
  private raised?: ReadonlyMap<string, ThrowsCodeMeta>;
  constructor(
    readonly node: string,
    /** The same list on the catch ladder of the one configuration, which
     *  judges it, and where the list is. */
    readonly ladder: { readonly list: CatchList; readonly held: T } | undefined,
    readonly isScope: boolean,
    readonly codeChains: string[][],
    readonly rank: number[],
    private readonly at: { readonly reading: Keys; readonly keys: Keys; readonly parent: Keys; readonly handler: Keys },
    private readonly readRaises: () => ReadonlyMap<string, ThrowsCodeMeta>,
    private readonly readParts: () => ListPart<T>[],
  ) {}

  /** From the declaration's root. */
  get keys(): Keys {
    return (this.absolute ??= [...this.at.reading, ...this.at.keys]);
  }

  /** Where the handler it renders is, from the declaration's root; none for a
   *  scope list. */
  get handlerKeys(): Keys | undefined {
    if (this.isScope) return undefined;
    return (this.handler ??= [...this.at.reading, ...this.at.parent, ...this.at.handler]);
  }

  /** The codes the kind raises into it, with the data each declares. */
  get raises(): ReadonlyMap<string, ThrowsCodeMeta> {
    return (this.raised ??= this.readRaises());
  }

  /** Each way the list is written. */
  get parts(): ListPart<T>[] {
    return (this.read ??= this.readParts());
  }
}

interface ReturnsSite<T> {
  readonly node: string;
  readonly keys: Keys;
  readonly held: T;
  readonly rank: number[];
}

const moduleOf = (manifest: ResourceManifest | undefined): string | undefined =>
  (manifest?.metadata as { module?: string } | undefined)?.module;

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

const NEVER = (): boolean => false;
const ANYWHERE = (): boolean => true;
const NOTHING_TAKEN: ReadonlyMap<Alternatives, number> = new Map();
const NO_CHOICES: readonly Alternatives[] = [];

const STEP_BRANCHES = ["try", "catch", "finally", "then", "else", "do", "default"] as const;

/** The throws pass, and the unions it read, for a pass asking what a call of
 *  one declaration may raise. */
export interface ThrowsReading {
  readonly table: PassTable;
  /** The codes a call of node `id` may raise within `held`: each — unless every
   *  call may raise it — with the inputs raising it, and where. */
  codesOf(id: string, held: Condition): { readonly code: string; readonly inputs?: readonly string[]; readonly condition: Condition }[];
}

export function throwsReading(inputs: ThrowsInputs): ThrowsReading {
  const { graph, union, defs, aliases, aliasesByModule, rootModules, env, libraries, sites: throwsSites } = inputs;
  const { space } = union;
  const ctx: ResolveCtx = createResolveCtx([], defs, aliases, aliasesByModule, new Set(rootModules), libraries, throwsSites);
  const { varying } = inputs;
  /** What `read` answers of a kind `within` names, as each way the named shapes
   *  of its contract are decided reads it, and where. */
  const overShapes = (within: ResourceManifest, read: (ctx: ResolveCtx) => ThrowsUnion): readonly ShapedUnion[] =>
    varying
      ? splitByReads(space, TRUE, (at) => read(readingShapes(ctx, shapesReadIn(varying, defs, within, at))))
      : [{ condition: TRUE, value: read(ctx) }];
  const plainUnions = new Map<ResourceManifest, readonly ShapedUnion[]>();

  // What every run reports first: the declarations of the kinds, which never vary.
  const declarations = validateThrowsDeclarations(
    union.declarations.map((d) => d.manifest).filter((m) => m.kind === "Telo.Definition" || m.kind === "Telo.Abstract"),
    kindDocumentRoleReader(defs, aliases, aliasesByModule),
  );

  const views = new Set<object>(union.views);
  /** The places of a forward view a consumer's forward moves a value to. */
  const forwarded = new Map<object, Keys[]>();
  const forwardedOf = (view: ConditionedView): Keys[] => {
    let known = forwarded.get(view);
    if (!known) {
      known = [];
      const walk = (value: unknown, keys: Key[], seen: Set<object>): void => {
        if (isAlternatives(value)) {
          if (value.options.some((o) => o.moved)) known!.push([...keys]);
          for (const option of value.options) if (option.present) walk(option.value, keys, seen);
          return;
        }
        if (value === null || typeof value !== "object" || isRefSentinel(value) || isTaggedSentinel(value) || seen.has(value)) return;
        seen.add(value);
        if (Array.isArray(value)) value.forEach((item, i) => walk(item, [...keys, i], seen));
        else for (const [key, member] of Object.entries(value)) walk(member, [...keys, key], seen);
        seen.delete(value);
      };
      walk(view.manifest, [], new Set());
      forwarded.set(view, known);
    }
    return known;
  };
  /** Whether a template body wrote the value a view holds at `keys` whole. */
  const bodyWroteWhole = (node: HeldGraphNode, keys: Keys): boolean => {
    const declaration = node.declaration;
    if (!views.has(declaration) || !(declaration as ConditionedView).body) return false;
    return !forwardedOf(declaration as ConditionedView).some((at) => {
      const shared = Math.min(at.length, keys.length);
      for (let i = 0; i < shared; i++) if (String(at[i]) !== String(keys[i])) return false;
      return true;
    });
  };

  // Every resource, in the order a run's set lists it: module scope, then the
  // scope members by holder and where each is written.
  const scoped = graph.nodes
    .filter((n) => n.node.type === "resource" && n.site)
    .map((n) => {
      let top: HeldGraphNode | undefined = n;
      let depth = 0;
      while (top?.site && top.owner !== undefined) {
        top = graph.node(top.owner);
        depth++;
      }
      const at = top ? graph.resourceNodes().findIndex((r) => r.id === top!.id) : -1;
      return { node: n, order: [at, depth, ...graph.placeOf(n)] };
    })
    .sort((a, b) => compareRanks(a.order, b.order))
    .map((entry) => entry.node);
  const readings = [...graph.resourceNodes().flatMap((n) => graph.readingsOf(n.id).filter((r) => !r.site)), ...scoped];
  const order = new Map<string, number>();
  for (const r of readings) if (!order.has(r.id)) order.set(r.id, order.size);

  /** The edges of each node, and — at the first read of a node's — by the
   *  place they are written at. */
  const edgesOf = new Map<string, HeldGraphEdge[]>();
  for (const edge of graph.edges) {
    const list = edgesOf.get(edge.owner);
    if (list) list.push(edge);
    else edgesOf.set(edge.owner, [edge]);
  }
  const edgesAt = new Map<string, Map<string, HeldGraphEdge[]>>();
  const placeKey = (keys: Keys): string => keys.map((key) => (typeof key === "number" ? `\u0001${key}` : `\u0000${key}`)).join("");
  const edgesByPlace = (owner: string): Map<string, HeldGraphEdge[]> => {
    let byPlace = edgesAt.get(owner);
    if (!byPlace) {
      edgesAt.set(owner, (byPlace = new Map()));
      for (const edge of edgesOf.get(owner) ?? []) {
        const key = placeKey(edge.keys);
        const list = byPlace.get(key);
        if (list) list.push(edge);
        else byPlace.set(key, [edge]);
      }
    }
    return byPlace;
  };
  /** Each definition's effective schema. */
  const schemas = new Map<ResourceDefinition, Record<string, any> | undefined>();
  const schemaOf = (definition: ResourceDefinition): Record<string, any> | undefined => {
    if (!schemas.has(definition)) schemas.set(definition, defs.effectiveSchemaOf(definition));
    return schemas.get(definition);
  };
  /** The `throws:` block governing each definition. */
  const blocks = new Map<ResourceDefinition, ReturnType<typeof throwsBlockOf>>();
  const blockOf = (definition: ResourceDefinition): ReturnType<typeof throwsBlockOf> => {
    if (!blocks.has(definition)) blocks.set(definition, throwsBlockOf(definition, ctx));
    return blocks.get(definition);
  };

  const resourceOf = (id: string): ResourceGraphNode => graph.node(id)!.node as ResourceGraphNode;
  const definitionCache = new Map<string | undefined, Map<string, ResourceDefinition | undefined>>();
  const definitionFor = (kind: string, module: string | undefined): ResourceDefinition | undefined => {
    let byKind = definitionCache.get(module);
    if (!byKind) definitionCache.set(module, (byKind = new Map()));
    if (!byKind.has(kind)) {
      const resolved = scopeResolverForModule(module, new Set(rootModules), aliasesByModule)?.resolveKind(kind) ?? aliases.resolveKind(kind);
      byKind.set(kind, defs.resolve(kind) ?? (resolved ? defs.resolve(resolved) : undefined));
    }
    return byKind.get(kind);
  };
  /** The module a node's names are read in: a scope member's holder's. */
  const nodeModule = (id: string): string | undefined => {
    const held = graph.node(id)!;
    return moduleOf(resourceOf(id).manifest) ?? moduleOf(held.declaration.manifest);
  };
  const definitionsById = new Map<string, ResourceDefinition | undefined>();
  const definitionOf = (id: string): ResourceDefinition | undefined => {
    if (definitionsById.has(id)) return definitionsById.get(id);
    const node = resourceOf(id);
    const definition = typeof node.kind === "string" ? (defs.resolve(node.kind) ?? definitionFor(node.kind, nodeModule(id))) : undefined;
    definitionsById.set(id, definition);
    return definition;
  };

  /** The value at `keys` of a reading's declaration, its own options taken. */
  const contentOf = (reading: HeldGraphNode): unknown => {
    let value: unknown = reading.declaration.manifest;
    const settle = (): boolean => {
      while (isAlternatives(value)) {
        const option = value.options[graph.takenOf(reading).get(value) ?? -1];
        if (!option?.present) return false;
        value = option.value;
      }
      return true;
    };
    for (const key of reading.keys) {
      if (!settle() || value === null || typeof value !== "object") return undefined;
      value = (value as Record<Key, unknown>)[key];
    }
    return settle() ? value : undefined;
  };

  /** A schema-ordered rank of `keys` under `schema`, as the plain walks visit it. */
  const schemaRank = (schema: Record<string, any> | undefined, keys: Keys): number[] => {
    const out: number[] = [];
    let node = schema;
    for (const key of keys) {
      if (typeof key === "number") {
        out.push(key);
        node = node?.items;
      } else {
        const props = node?.properties as Record<string, any> | undefined;
        out.push(props ? Object.keys(props).indexOf(key) : -1);
        node = props?.[key];
      }
    }
    return out;
  };

  /** {@link schemaRank} of the place at `path`, read once per schema. */
  const ranks = new Map<object | undefined, Map<string, number[]>>();
  const rankOf = (schema: Record<string, any> | undefined, keys: Keys, path: string): number[] => {
    let byPath = ranks.get(schema);
    if (!byPath) ranks.set(schema, (byPath = new Map()));
    let known = byPath.get(path);
    if (!known) byPath.set(path, (known = schemaRank(schema, keys)));
    return known;
  };

  /** Where each object of `view` stands, indexed at the first ask. */
  const keysIn = (view: object): ((value: object) => Keys | undefined) => {
    let objectKeys: Map<object, Keys> | undefined;
    const index = (value: unknown, keys: Keys): void => {
      if (value === null || typeof value !== "object" || objectKeys!.has(value)) return;
      objectKeys!.set(value, keys);
      if (Array.isArray(value)) value.forEach((item, i) => index(item, [...keys, i]));
      else for (const [key, member] of Object.entries(value)) index(member, [...keys, key]);
    };
    return (value) => {
      if (!objectKeys) {
        objectKeys = new Map();
        index(view, []);
      }
      return objectKeys.get(value);
    };
  };

  /** What a list's `x-telo-catches-for` names, as keys — read once per text. */
  const slotKeyTexts = new Map<string, Keys>();
  const slotKeys = (slot: string): Keys => {
    let known = slotKeyTexts.get(slot);
    if (!known) slotKeyTexts.set(slot, (known = parseKeys(slot)));
    return known;
  };

  /** A kind's `x-telo-retry-for` fields, read once per schema. */
  const retrySitesBySchema = new Map<unknown, ReturnType<typeof retryForSites>>();
  const retrySitesOf = (schema: unknown): ReturnType<typeof retryForSites> => {
    let known = retrySitesBySchema.get(schema);
    if (!known) retrySitesBySchema.set(schema, (known = retryForSites(schema)));
    return known;
  };

  function project<T>(world: ThrowsWorld<T>, ladder?: () => CatchLadder): { found: Found<T>[]; unionOf(id: string, held: T): Union<T> } {
    const L = world.logic;
    const orOf = (items: readonly { held: T }[]): T => items.reduce((all, i) => L.or(all, i.held), L.FALSE);

    /** The ladder's lists by the declaration as written each is a list of —
     *  `null` for a declaration two of its manifests were made of. */
    let onLadderLists: Map<object, { readonly manifest: object; readonly lists: CatchList[] } | null> | undefined;
    /** The ladder's lists of `content`, a declaration holding no choice, in
     *  the order of `sites` — none unless the ladder holds exactly those. */
    const ladderListsOf = (content: object, sites: readonly { readonly path: string }[]): CatchList[] | undefined => {
      if (!ladder) return undefined;
      if (!onLadderLists) {
        onLadderLists = new Map();
        for (const list of ladder().lists) {
          const written = throwsSites.writtenRead(list.manifest) ?? list.manifest;
          const known = onLadderLists.get(written);
          if (known === undefined) onLadderLists.set(written, { manifest: list.manifest, lists: [list] });
          else if (known !== null && known.manifest === list.manifest) known.lists.push(list);
          else onLadderLists.set(written, null);
        }
      }
      const known = onLadderLists.get(content);
      if (!known || known.lists.length !== sites.length) return undefined;
      const lists: CatchList[] = [];
      for (const { path } of sites) {
        const list = known.lists.find((each) => each.ownPath === path);
        if (!list) return undefined;
        lists.push(list);
      }
      return lists;
    };

    /** Each way `value` reads where `held` holds, its choices' options taken. */
    const flat = (value: unknown, held: T): Held<T>[] => {
      if (L.isFalse(held)) return [];
      if (!isAlternatives(value)) return [{ value, held }];
      return value.options.flatMap((option) => {
        const at = L.and(held, world.option(option));
        if (L.isFalse(at)) return [];
        return option.present ? flat(option.value, at) : [{ value: undefined, held: at }];
      });
    };
    /** Each way the value at `keys` of `root` reads. */
    const readAt = (root: unknown, keys: Keys, held: T): Held<T>[] => {
      let values = flat(root, held);
      for (const key of keys) {
        values = values.flatMap((v) =>
          v.value !== null && typeof v.value === "object" ? flat((v.value as Record<Key, unknown>)[key], v.held) : [{ value: undefined, held: v.held }],
        );
      }
      return values;
    };

    // --- Unions ---------------------------------------------------------------
    const empty = (): Union<T> => ({ codes: new Map(), unraised: new Map(), unbounded: L.FALSE, plain: L.FALSE });
    const unbounded = (held: T): Union<T> => ({ ...empty(), unbounded: held });
    const addTo = (codes: Map<string, Code<T>>, code: string, meta: ThrowsCodeMeta, held: T): void => {
      if (L.isFalse(held)) return;
      let entry = codes.get(code);
      if (!entry) codes.set(code, (entry = { held: L.FALSE, metas: [] }));
      const { metas } = entry;
      const put = (each: ThrowsCodeMeta, at: T): void => {
        if (L.isFalse(at)) return;
        const same = metas.find((m) => m.meta.data === each.data && m.meta.inputs === each.inputs);
        if (same) same.held = L.or(same.held, at);
        else metas.push({ meta: each, held: at });
      };
      put(meta, L.and(held, L.not(entry.held)));
      // Raised by an input alone on one side and unconditionally on the other.
      if (!meta.inputs) {
        for (const known of metas.filter((m) => m.meta.inputs)) {
          const both = L.and(known.held, held);
          known.held = L.and(known.held, L.not(held));
          put({ data: known.meta.data }, both);
        }
      }
      entry.held = L.or(entry.held, held);
    };
    const addCode = (u: Union<T>, code: string, meta: ThrowsCodeMeta, held: T): void => addTo(u.codes, code, meta, held);
    const into = (target: Union<T>, src: Union<T>): void => {
      for (const [code, entry] of src.codes) for (const m of entry.metas) addCode(target, code, m.meta, m.held);
      for (const [code, entry] of src.unraised) for (const m of entry.metas) addTo(target.unraised, code, m.meta, m.held);
      target.unbounded = L.or(target.unbounded, src.unbounded);
      target.plain = L.or(target.plain, src.plain);
    };
    /** `src` where `held` holds, added to `target`. */
    const restrictInto = (target: Union<T>, src: Union<T>, held: T): void => {
      for (const [code, entry] of src.codes) for (const m of entry.metas) addCode(target, code, m.meta, L.and(m.held, held));
      for (const [code, entry] of src.unraised) for (const m of entry.metas) addTo(target.unraised, code, m.meta, L.and(m.held, held));
      target.unbounded = L.or(target.unbounded, L.and(src.unbounded, held));
      target.plain = L.or(target.plain, L.and(src.plain, held));
    };
    const restrict = (u: Union<T>, held: T): Union<T> => {
      const out = empty();
      restrictInto(out, u, held);
      return out;
    };
    const fromPlain = (plain: ThrowsUnion, held: T): Union<T> => {
      const out = empty();
      for (const [code, meta] of plain.codes) addCode(out, code, meta, held);
      for (const [code, meta] of plain.unraised ?? []) addTo(out.unraised, code, meta, held);
      if (plain.unbounded) out.unbounded = held;
      if (plain.canThrowPlain) out.plain = held;
      return out;
    };
    const fromShaped = (shaped: readonly ShapedUnion[], held: T): Union<T> => {
      const out = empty();
      for (const { condition, value } of shaped) {
        into(out, fromPlain(value, condition === TRUE ? held : L.and(held, world.at({ condition, holdings: [{ condition, path: [] }] }))));
      }
      return out;
    };
    /** Where a list may name `code`. */
    const names = (u: Union<T>, code: string): T => L.or(u.codes.get(code)?.held ?? L.FALSE, u.unraised.get(code)?.held ?? L.FALSE);
    /** What a call of targets whose union is `u` raises (`raisedAtCall`). */
    const atCall = (u: Union<T>, written: () => Written<T>): Union<T> => {
      if (![...u.codes.values()].some((entry) => entry.metas.some((m) => m.meta.inputs))) return u;
      const isWritten = written();
      const out: Union<T> = { ...u, codes: new Map(), unraised: new Map() };
      into(out, { ...empty(), unraised: u.unraised });
      for (const [code, { metas }] of u.codes) {
        for (const { meta, held } of metas) {
          const at = meta.inputs ? meta.inputs.reduce((all, input) => L.or(all, isWritten(input)), L.FALSE) : L.TRUE;
          addCode(out, code, { data: meta.data }, L.and(held, at));
          addTo(out.unraised, code, { data: meta.data }, L.and(held, L.not(at)));
        }
      }
      return out;
    };

    const report = (id: string): void => {
      if (observingKeyCosts()) reportKeyCost({ kind: "pass-reading", pass: "throwsCoverage", declaration: graph.node(id)!.declaration });
    };

    // --- What each declaration holds, read once per chain of its options -------
    const drivenOf = new Map<string, DrivenSite<T>[]>();
    const listsOf = new Map<string, ListSite<T>[]>();
    const returnsOf = new Map<string, ReturnsSite<T>[]>();
    /** The contents of each node of a kind holding a retry policy beside a
     *  slot, and where each holds, per reading. */
    const contents = new Map<string, Held<T>[]>();

    for (const reading of readings) {
      const id = reading.id;
      const node = reading.node as ResourceGraphNode;
      if (typeof node.kind !== "string") continue;
      const definition = definitionOf(id);
      if (!definition) continue;
      // A kind holding no throws site is never walked, and one holding no
      // retry policy beside a slot either is not read at all.
      const walked = !throwsSites.holdsNone(definition);
      const retries = !!definition.schema && retrySitesOf(definition.schema).length > 0;
      if (!walked && !retries) continue;
      const content = contentOf(reading);
      if (!isObject(content)) continue;
      const base = world.at(reading);
      if (L.isFalse(base)) continue;
      if (retries) (contents.get(id) ?? contents.set(id, []).get(id)!).push({ value: content, held: base });
      if (!walked) continue;
      const schema = schemaOf(definition);
      // Every chain of options inside the content, the empty one first.
      const chains: { taken: ReadonlyMap<Alternatives, number>; held: T; choices: readonly Alternatives[] }[] = [
        { taken: NOTHING_TAKEN, held: base, choices: NO_CHOICES },
      ];
      let choiceFree = true;
      // A document the union kept as written holds no choice: it is its only
      // chain, read as written.
      const written = reading.declaration.manifest === reading.declaration.holder && !views.has(reading.declaration);
      if (!written) {
        const visit = (value: unknown, chain: (typeof chains)[number], seen: Set<object>): void => {
          if (isAlternatives(value)) {
            choiceFree = false;
            value.options.forEach((option, index) => {
              if (!option.present) return;
              const held = L.and(chain.held, world.option(option));
              const next = { taken: new Map([...chain.taken, [value, index]]), held, choices: [...chain.choices, value] };
              chains.push(next);
              visit(option.value, next, seen);
            });
            return;
          }
          if (value === null || typeof value !== "object" || isRefSentinel(value) || isTaggedSentinel(value) || seen.has(value)) return;
          seen.add(value);
          for (const member of Array.isArray(value) ? value : Object.values(value)) visit(member, chain, seen);
          seen.delete(value);
        };
        visit(content, chains[0]!, new Set());
      }
      const absolute = (keys: Keys): Keys => [...reading.keys, ...keys];
      for (const chain of chains) {
        if (L.isFalse(chain.held)) continue;
        report(id);
        // A place a site of content holding no choice is found at is its own.
        const home = choiceFree
          ? ANYWHERE
          : (keys: Keys): boolean => {
              const on = choicesOnTheWay(content, keys, chain.taken);
              return !!on && on.length === chain.choices.length && on.every((c, i) => c === chain.choices[i]);
            };
        // Content holding no choice is its own view, and its sites are the
        // analysis's reading of it, held where the declaration is.
        const view = (choiceFree ? content : viewOf(content, chain.taken)) as ResourceManifest;
        const found = throwsSites.of(view, definition);
        // Where each object of the view stands: read only through a mapping.
        const keysOf = found.data !== view ? keysIn(view) : undefined;
        const sites = drivenOf.get(id) ?? drivenOf.set(id, []).get(id)!;
        if (found.computedAboveSlot && chain.choices.length === 0) {
          sites.push({ kind: "ref", keys: [], held: chain.held, stepSlots: [], refSlots: [], handsBack: NEVER, built: [] });
        }
        for (const driven of found.driven) {
          const own = keysOf ? (driven.data && typeof driven.data === "object" ? keysOf(driven.data as object) : undefined) : driven.keys;
          if (own === undefined) {
            if (chain.choices.length > 0 || driven.kind !== "step") continue;
            sites.push({ kind: "step", keys: [], held: chain.held, stepSlots: driven.slots, refSlots: [], handsBack: NEVER, built: driven.data });
            continue;
          }
          if (!home(own)) continue;
          if (driven.kind === "step") {
            sites.push({ kind: "step", keys: absolute(own), held: chain.held, stepSlots: driven.slots, refSlots: [], handsBack: NEVER });
            continue;
          }
          let handsFailure: boolean | undefined;
          const data = found.data as ResourceManifest;
          const handsBack = (): boolean =>
            (handsFailure ??= driven.slots.some(({ slot, ref }) => throwsUses(slot, resolveSlotUseAt(slot, data, ref, driven.path).use).some(handsFailureBack)));
          // Read where the slot is written: on the declaration, or — through a
          // mapping — on the configuration it builds.
          const written = (): Written<T> => {
            const mapped = found.data !== view;
            const enclosing = enclosingObject(mapped ? driven.keys : absolute(own));
            return writtenInputs(slotArguments(driven.slots.map((s) => s.ref)), L, (at) =>
              readAt(mapped ? found.data : rootOf(id), [...enclosing, ...at], chain.held),
            );
          };
          sites.push({ kind: "ref", keys: absolute(own), held: chain.held, stepSlots: [], refSlots: driven.slots.map((s) => s.slot), handsBack, written });
        }
        if (found.returns.length === 0 && found.catches.length === 0) continue;
        const declared = blockOf(definition)?.codes as Record<string, { data?: Record<string, any> } | undefined> | undefined;
        // A declaration kept as written where nothing varies is the one
        // configuration's: its lists are judged off that configuration's ladder.
        const judgedOnLadder = written && found.catches.length > 0 ? ladderListsOf(content, found.catches) : undefined;
        for (const list of found.returns) {
          const keys = list.keys;
          if (!home(keys.slice(0, -1))) continue;
          for (const option of readAt(content, keys, chain.held)) {
            if (!Array.isArray(option.value)) continue;
            (returnsOf.get(id) ?? returnsOf.set(id, []).get(id)!).push({
              node: id,
              keys: absolute(keys),
              held: option.held,
              rank: rankOf(schema, keys, list.path),
            });
          }
        }
        found.catches.forEach(({ keys, path, parentKeys, catchesFor, listSchema, codeChains }, at) => {
          if (!home(keys.slice(0, -1))) return;
          const isScope = catchesFor === "";
          const held = chain.held;
          const ladderList = judgedOnLadder?.[at];
          (listsOf.get(id) ?? listsOf.set(id, []).get(id)!).push(
            new ListSite<T>(
              id,
              ladderList ? { list: ladderList, held } : undefined,
              isScope,
              codeChains,
              rankOf(schema, keys, path),
              { reading: reading.keys, keys, parent: parentKeys, handler: isScope ? [] : slotKeys(catchesFor) },
              () => {
                const raises = new Map<string, ThrowsCodeMeta>();
                for (const code of readCatchesFor(listSchema)?.raises ?? []) {
                  const meta = (declared ?? {})[code];
                  if (meta) raises.set(code, meta.data ? { data: meta.data } : {});
                }
                return raises;
              },
              // Read only where the stage judges the list, or another's rung
              // or denominator reads it.
              () =>
                readAt(content, keys, held).map((option) => ({
                  held: option.held,
                  entries: (Array.isArray(option.value) ? option.value : []).map((item, i) => ({
                    index: i,
                    readings: flat(item, option.held).flatMap((entry): Held<T, EntryReading>[] => {
                      if (entry.value === undefined) return [];
                      if (!entry.value) return [{ held: entry.held, value: { catchAll: false, proven: true, codes: new Set(), unguarded: true } }];
                      return flat((entry.value as { when?: unknown }).when, entry.held).map((when) => {
                        if (!when.value) return { held: when.held, value: { catchAll: true, proven: true, codes: new Set<string>(), unguarded: true } };
                        const { proven, codes } = extractCoveredCodes(when.value, env, codeChains);
                        return { held: when.held, value: { catchAll: false, proven, codes, unguarded: false } };
                      });
                    }),
                  })),
                })),
            ),
          );
        });
      }
    }

    /** The node's own content root at the place `keys` is written in. */
    const rootOf = (id: string): unknown => graph.node(id)!.declaration.manifest;

    // --- References -------------------------------------------------------------
    /** What a reference at `keys` of node `owner` reaches, each with where. */
    /** What each edge reaches, read once. */
    const reached = new Map<HeldGraphEdge, ReturnType<typeof world.targets>>();
    const targetsOf = (edge: HeldGraphEdge): ReturnType<typeof world.targets> => {
      let known = reached.get(edge);
      if (!known) reached.set(edge, (known = world.targets(edge)));
      return known;
    };
    const targetsAt = (owner: string, keys: Keys, held: T): { edge: HeldGraphEdge; to: string | undefined; held: T }[] => {
      const out: { edge: HeldGraphEdge; to: string | undefined; held: T }[] = [];
      for (const edge of edgesByPlace(owner).get(placeKey(keys)) ?? []) {
        if (edge.edge.coReferrer) continue;
        for (const target of targetsOf(edge)) {
          const at = L.and(held, target.held);
          if (!L.isFalse(at)) out.push({ edge, to: target.to, held: at });
        }
      }
      return out;
    };
    /** A name no declaration of the set answers: a library's own internal one,
     *  read from its documents, or unknown. */
    const libraryTarget = (edge: HeldGraphEdge): ResourceManifest | undefined => {
      const request = edge.target;
      if (request.form !== "name" || request.module === undefined) return undefined;
      const own = libraries.get(request.module);
      return own ? manifestNames(own).resolve(request.name, request.module) : undefined;
    };
    const plainUnion = (manifest: ResourceManifest, held: T): Union<T> => {
      let known = plainUnions.get(manifest);
      if (!known) plainUnions.set(manifest, (known = overShapes(manifest, (at) => resolveThrowsUnion(manifest, at))));
      return fromShaped(known, held);
    };

    /** What a dispatch through the reference at `keys` of `owner` can throw. */
    const refTargetThrows = (owner: string, keys: Keys, held: T, onPassthrough?: (held: T) => Union<T>): Union<T> => {
      const out = empty();
      const objects = orOf(readAt(rootOf(owner), keys, held).filter((v) => v.value !== null && typeof v.value === "object" && !Array.isArray(v.value)));
      if (L.isFalse(objects)) return out;
      const origin = nodeModule(owner);
      for (const { edge, to, held: at0 } of targetsAt(owner, keys, objects)) {
        if (to === undefined) {
          const internal = libraryTarget(edge);
          into(out, internal ? plainUnion(internal, at0) : unbounded(at0));
          continue;
        }
        const target = resourceOf(to);
        const definition = typeof target.kind === "string" ? definitionFor(target.kind, origin) : undefined;
        if (!definition) {
          into(out, unbounded(at0));
          continue;
        }
        if (blockOf(definition)?.passthrough) {
          into(out, onPassthrough ? onPassthrough(at0) : unbounded(at0));
          continue;
        }
        unionOf(to, at0, out);
      }
      return out;
    };

    /** Where the call through the reference at `keys` of `owner` writes each
     *  input: every input, where no slot holds it. */
    const writtenThrough = (owner: string, keys: Keys) => (): Written<T> => {
      const place = placeKey(keys);
      const holding = (drivenOf.get(owner) ?? []).filter((site) => site.written && placeKey(site.keys) === place).map((site) => ({ held: site.held, written: site.written!() }));
      const nowhere = L.not(orOf(holding));
      return (input) => holding.reduce((all, { held, written }) => L.or(all, L.and(held, written(input))), nowhere);
    };

    // --- A declaration's own union ----------------------------------------------
    const memo = new Map<string, { held: T; u: Union<T> }[]>();
    const computed = new Map<string, T>();
    const inProgress = new Set<string>();

    /** `id`'s union where `held` holds, added to `out`. */
    function unionOf(id: string, held: T, out: Union<T> = empty()): Union<T> {
      for (const entry of memo.get(id) ?? []) restrictInto(out, entry.u, held);
      const fresh = L.and(held, L.not(computed.get(id) ?? L.FALSE));
      if (L.isFalse(fresh) || inProgress.has(id)) return out;
      inProgress.add(id);
      let u: Union<T>;
      try {
        u = computeUnion(id, fresh);
      } finally {
        inProgress.delete(id);
      }
      (memo.get(id) ?? memo.set(id, []).get(id)!).push({ held: fresh, u });
      computed.set(id, L.or(computed.get(id) ?? L.FALSE, fresh));
      into(out, u);
      return out;
    }

    function computeUnion(id: string, held: T): Union<T> {
      report(id);
      const definition = definitionOf(id);
      if (!definition) return unbounded(held);
      const manifest = resourceOf(id).manifest;
      if (isInjectedDeclaration(manifest)) {
        return fromShaped(overShapes(manifest, (at) => injectedUnion(manifest, definition, at)), held);
      }
      const throws = blockOf(definition);
      if (!throws) return empty();
      const own = overShapes(manifest, (at) => ({ codes: codesUnderOwnContract(codesFromDefinition(definition, at), manifest), unbounded: false }));
      const out = fromShaped(own, held);
      if (throws.passthrough) out.unbounded = held;
      if (throws.inherit) {
        for (const site of drivenOf.get(id) ?? []) {
          const at = L.and(held, site.held);
          if (L.isFalse(at)) continue;
          if (site.kind === "step") into(out, stepSiteThrows(id, site, at));
          else if (site.built) out.unbounded = L.or(out.unbounded, at);
          else if (site.handsBack()) into(out, atCall(refTargetThrows(id, site.keys, at), site.written!));
        }
      }
      return out;
    }

    /** What everything a scope list's resource drives can throw. */
    function scopeUnionOf(id: string, held: T, seen: Map<string, T>): Union<T> {
      const out = empty();
      const fresh = L.and(held, L.not(seen.get(id) ?? L.FALSE));
      if (L.isFalse(fresh)) return out;
      seen.set(id, L.or(seen.get(id) ?? L.FALSE, fresh));
      report(id);
      for (const site of drivenOf.get(id) ?? []) {
        const at = L.and(fresh, site.held);
        if (L.isFalse(at)) continue;
        if (site.kind === "step") {
          into(out, stepSiteThrows(id, site, at));
          continue;
        }
        if (site.built) {
          out.unbounded = L.or(out.unbounded, at);
          continue;
        }
        if (site.refSlots.some((slot) => !slot.throwsThrough && throwsUses(slot).some(transfersControl))) {
          into(out, atCall(refTargetThrows(id, site.keys, at), site.written!));
        }
        if (site.refSlots.some((slot) => slot.throwsThrough)) {
          for (const target of throughTargets(id, site, at)) {
            if (target.to !== undefined && definitionOf(target.to)) into(out, scopeUnionOf(target.to, target.held, seen));
            else out.unbounded = L.or(out.unbounded, target.held);
          }
        }
      }
      return out;
    }

    /** The resources a `throwsThrough` site reaches; one it reaches nothing at is
     *  a target of none. */
    const throughTargets = (id: string, site: DrivenSite<T>, held: T): { to: string | undefined; held: T }[] => {
      const objects = orOf(readAt(rootOf(id), site.keys, held).filter((v) => v.value !== null && typeof v.value === "object" && !Array.isArray(v.value)));
      if (L.isFalse(objects)) return [];
      const found = targetsAt(id, site.keys, objects).map(({ to, held: at }) => ({ to: to === id ? undefined : to, held: at, self: to === id }));
      return found.filter((t) => !t.self).map(({ to, held: at }) => ({ to, held: at }));
    };

    // --- Step bodies ------------------------------------------------------------
    interface CaughtFrom {
      readonly codes: ReadonlyMap<string, T>;
      readonly unraised: ReadonlyMap<string, T>;
    }
    type TryCodes = CaughtFrom | undefined;
    const stepWritten = (step: Record<string, unknown>, held: T) => (): Written<T> => writtenInputs(STEP_ARGUMENTS, L, (keys) => readAt(step, keys, held));

    function stepSiteThrows(owner: string, site: DrivenSite<T>, held: T): Union<T> {
      const out = empty();
      for (const invoke of new Set(site.stepSlots.map((slot) => slot.invoke))) {
        if (site.built) {
          into(out, stepArrayThrows(owner, site.built, undefined, invoke, undefined, held));
          continue;
        }
        for (const list of readAt(rootOf(owner), site.keys, held)) {
          if (Array.isArray(list.value)) into(out, stepArrayThrows(owner, list.value, site.keys, invoke, undefined, list.held));
        }
      }
      return out;
    }

    function stepArrayThrows(owner: string, steps: unknown[], keys: Keys | undefined, invoke: string, tryCodes: TryCodes, held: T): Union<T> {
      const out = empty();
      steps.forEach((item, i) => {
        for (const step of flat(item, held)) {
          if (isObject(step.value)) into(out, stepThrows(owner, step.value, keys ? [...keys, i] : undefined, invoke, tryCodes, step.held));
        }
      });
      return out;
    }

    const caughtCodes = (tryCodes: TryCodes, held: T): Union<T> => {
      if (!tryCodes) return unbounded(held);
      const out = empty();
      for (const [code, at] of tryCodes.codes) addCode(out, code, {}, L.and(held, at));
      for (const [code, at] of tryCodes.unraised) addTo(out.unraised, code, {}, L.and(held, at));
      return out;
    };
    const codeExpression = (value: unknown, tryCodes: TryCodes, held: T): Union<T> => {
      const out = empty();
      for (const option of flat(value, held)) {
        const reading = readCodeExpression(option.value);
        if (reading.form === "code") addCode(out, reading.code, {}, option.held);
        else if (reading.form === "caught") into(out, caughtCodes(tryCodes, option.held));
        else out.unbounded = L.or(out.unbounded, option.held);
      }
      return out;
    };
    /** The arrays `value` reads as, and where it reads as none. */
    const arrays = (value: unknown, held: T): { lists: Held<T, unknown[]>[]; none: T } => {
      const lists: Held<T, unknown[]>[] = [];
      let none = L.FALSE;
      for (const option of flat(value, held)) {
        if (Array.isArray(option.value)) lists.push({ value: option.value, held: option.held });
        else none = L.or(none, option.held);
      }
      return { lists, none };
    };
    const under = (keys: Keys | undefined, ...more: Key[]): Keys | undefined => (keys ? [...keys, ...more] : undefined);

    /** One step, by shape, as the plain walk dispatches it. */
    function stepThrows(owner: string, step: Record<string, unknown>, keys: Keys | undefined, invoke: string, tryCodes: TryCodes, held: T): Union<T> {
      const out = empty();
      let rest = held;
      const shape = (value: unknown, test: (v: unknown) => boolean): Held<T>[] => {
        const hits = flat(value, rest).filter((v) => test(v.value));
        rest = L.and(rest, L.not(orOf(hits)));
        return hits;
      };
      const invoked = orOf(shape(step[invoke], (v) => !!v));
      if (!L.isFalse(invoked)) {
        const u = keys
          ? atCall(
              refTargetThrows(owner, [...keys, invoke], invoked, (at) => {
                const inputs = flat(step.inputs, at);
                const outInputs = empty();
                for (const option of inputs) {
                  if (isObject(option.value)) into(outInputs, codeExpression(option.value.code, tryCodes, option.held));
                  else outInputs.unbounded = L.or(outInputs.unbounded, option.held);
                }
                return outInputs;
              }),
              stepWritten(step, invoked),
            )
          : unbounded(invoked);
        u.plain = L.or(u.plain, invoked);
        into(out, u);
      }
      for (const thrown of shape(step.throw, (v) => !!v && typeof v === "object")) {
        into(out, codeExpression((thrown.value as Record<string, unknown>).code, tryCodes, thrown.held));
      }
      for (const rethrown of shape(step.rethrow, (v) => !!v && typeof v === "object")) into(out, caughtCodes(tryCodes, rethrown.held));
      for (const tried of shape(step.try, Array.isArray)) {
        const tryU = stepArrayThrows(owner, tried.value as unknown[], under(keys, "try"), invoke, tryCodes, tried.held);
        const caught = arrays(step.catch, tried.held);
        const propagated = restrict(tryU, caught.none);
        for (const list of caught.lists) {
          const codes = new Map<string, T>();
          for (const [code, entry] of tryU.codes) codes.set(code, entry.held);
          codes.set(PLAIN_ERROR_CODE, L.or(codes.get(PLAIN_ERROR_CODE) ?? L.FALSE, tryU.plain));
          const unraised = new Map([...tryU.unraised].map(([code, entry]) => [code, entry.held]));
          const fromCatch = stepArrayThrows(owner, list.value, under(keys, "catch"), invoke, { codes, unraised }, list.held);
          fromCatch.unbounded = L.or(fromCatch.unbounded, L.and(tryU.unbounded, list.held));
          into(propagated, fromCatch);
        }
        for (const list of arrays(step.finally, tried.held).lists) {
          into(propagated, stepArrayThrows(owner, list.value, under(keys, "finally"), invoke, tryCodes, list.held));
        }
        into(out, propagated);
      }
      for (const branch of shape(step.then, Array.isArray)) {
        into(out, stepArrayThrows(owner, branch.value as unknown[], under(keys, "then"), invoke, tryCodes, branch.held));
        for (const list of arrays(step.else, branch.held).lists) into(out, stepArrayThrows(owner, list.value, under(keys, "else"), invoke, tryCodes, list.held));
        for (const list of arrays(step.elseif, branch.held).lists) {
          list.value.forEach((item, b) => {
            for (const elseif of flat(item, list.held)) {
              if (!isObject(elseif.value)) continue;
              for (const then of arrays(elseif.value.then, elseif.held).lists) {
                into(out, stepArrayThrows(owner, then.value, under(keys, "elseif", b, "then"), invoke, tryCodes, then.held));
              }
            }
          });
        }
      }
      for (const loop of shape(step.do, Array.isArray)) into(out, stepArrayThrows(owner, loop.value as unknown[], under(keys, "do"), invoke, tryCodes, loop.held));
      for (const cases of shape(step.cases, (v) => !!v && typeof v === "object")) {
        for (const [key, arr] of Object.entries(cases.value as Record<string, unknown>)) {
          for (const list of arrays(arr, cases.held).lists) into(out, stepArrayThrows(owner, list.value, under(keys, "cases", key), invoke, tryCodes, list.held));
        }
        for (const list of arrays(step.default, cases.held).lists) into(out, stepArrayThrows(owner, list.value, under(keys, "default"), invoke, tryCodes, list.held));
      }
      return out;
    }

    // --- The catch ladder -------------------------------------------------------
    const scopeLists = new Map<string, ListSite<T> | undefined>();
    const scopeListOf = (id: string): ListSite<T> | undefined => {
      if (!scopeLists.has(id)) {
        const lists = (listsOf.get(id) ?? []).filter((l) => l.isScope);
        scopeLists.set(id, lists[lists.length - 1]);
      }
      return scopeLists.get(id);
    };
    /** Who encloses each resource through a `throwsThrough` slot, and where. */
    const enclosers = new Map<string, { by: string; held: T }[]>();
    const enclosed = new Map<string, { target: string; held: T }[]>();
    for (const id of order.keys()) {
      for (const site of drivenOf.get(id) ?? []) {
        if (site.kind !== "ref" || site.built || !site.refSlots.some((slot) => slot.throwsThrough)) continue;
        for (const target of throughTargets(id, site, site.held)) {
          if (target.to === undefined) continue;
          (enclosers.get(target.to) ?? enclosers.set(target.to, []).get(target.to)!).push({ by: id, held: target.held });
          (enclosed.get(id) ?? enclosed.set(id, []).get(id)!).push({ target: target.to, held: target.held });
        }
      }
    }

    /** Where a list's own entries render `code` — `null` for a code no `when:`
     *  can name. */
    const answers = (part: ListPart<T>, code: string | null): T =>
      part.entries.reduce(
        (all, entry) =>
          L.or(
            all,
            orOf(entry.readings.filter((r) => r.value.catchAll || (code !== null && r.value.proven && r.value.codes.has(code)))),
          ),
        L.FALSE,
      );

    const rungMemo = new Map<string, { held: T; covered: T }[]>();
    const rungDone = new Map<string, T>();
    /** Where, within `held`, every scope enclosing `id` covers `code`. */
    function rungCovers(id: string, code: string | null, held: T, walking: Set<string>): T {
      // A resource with no scope list and nothing enclosing it has no rung.
      if (!scopeListOf(id) && !enclosers.has(id)) return L.FALSE;
      const key = `${code ?? "\0"}\0${id}`;
      let covered = L.FALSE;
      for (const entry of rungMemo.get(key) ?? []) covered = L.or(covered, L.and(entry.covered, held));
      const fresh = L.and(held, L.not(rungDone.get(key) ?? L.FALSE));
      if (L.isFalse(fresh)) return covered;
      const list = scopeListOf(id);
      const own = list ? orOf(list.parts.map((p) => ({ held: L.and(p.held, answers(p, code)) }))) : L.FALSE;
      walking.add(id);
      const around = enclosers.get(id) ?? [];
      let any = L.FALSE;
      let every = L.TRUE;
      for (const { by, held: through } of around) {
        const at = L.and(fresh, through);
        if (L.isFalse(at)) continue;
        any = L.or(any, at);
        const theirs = walking.has(by) ? L.FALSE : rungCovers(by, code, at, walking);
        every = L.and(every, L.or(L.not(at), theirs));
      }
      walking.delete(id);
      const result = L.and(fresh, L.or(own, L.and(any, every)));
      (rungMemo.get(key) ?? rungMemo.set(key, []).get(key)!).push({ held: fresh, covered: result });
      rungDone.set(key, L.or(rungDone.get(key) ?? L.FALSE, fresh));
      return L.or(covered, result);
    }

    /** The scope lists on a resource's ladder, each with where it is on it. */
    const ladderLists = (id: string, held: T): { list: ListSite<T>; held: T }[] => {
      const out: { list: ListSite<T>; held: T }[] = [];
      const seen = new Map<string, T>();
      const walk = (at: string, h: T): void => {
        const fresh = L.and(h, L.not(seen.get(at) ?? L.FALSE));
        if (L.isFalse(fresh)) return;
        seen.set(at, L.or(seen.get(at) ?? L.FALSE, fresh));
        const list = scopeListOf(at);
        if (list) out.push({ list, held: fresh });
        for (const { by, held: through } of enclosers.get(at) ?? []) walk(by, L.and(fresh, through));
      };
      walk(id, held);
      return out;
    };

    const scopeUnions = new Map<ListSite<T>, Union<T>>();
    const handlerUnions = new Map<ListSite<T>, Map<T, Union<T>>>();
    /** What a list is checked against — never to be written to. */
    const checkedAgainst = (list: ListSite<T>, held: T): Union<T> => {
      if (list.isScope) {
        let u = scopeUnions.get(list);
        if (!u) scopeUnions.set(list, (u = scopeUnionOf(list.node, orOf(list.parts), new Map())));
        return restrict(u, held);
      }
      let byHeld = handlerUnions.get(list);
      if (!byHeld) handlerUnions.set(list, (byHeld = new Map()));
      let u = byHeld.get(held);
      if (!u) byHeld.set(held, (u = handlerUnion(list, held)));
      return u;
    };
    /** What a list's entries may name: its union, and the codes raised into it. */
    const denominatorOf = (list: ListSite<T>, held: T): Union<T> => {
      // A site list nothing is raised into names its handler's union alone.
      if (!list.isScope && list.raises.size === 0) return checkedAgainst(list, held);
      const out = empty();
      into(out, checkedAgainst(list, held));
      const raise = (from: ListSite<T>, at: T): void => {
        const present = L.and(at, orOf(from.parts));
        for (const [code, meta] of from.raises) addCode(out, code, meta, present);
      };
      raise(list, held);
      if (list.isScope) {
        const seen = new Map<string, T>();
        const walk = (id: string, at: T): void => {
          const fresh = L.and(at, L.not(seen.get(id) ?? L.FALSE));
          if (L.isFalse(fresh)) return;
          seen.set(id, L.or(seen.get(id) ?? L.FALSE, fresh));
          for (const other of listsOf.get(id) ?? []) raise(other, fresh);
          for (const { target, held: through } of enclosed.get(id) ?? []) walk(target, L.and(fresh, through));
        };
        walk(list.node, held);
      }
      return out;
    };

    /** A handler's union, as a list renders it. */
    function handlerUnion(list: ListSite<T>, held: T): Union<T> {
      const out = empty();
      if (!list.handlerKeys) return out;
      const owner = list.node;
      for (const value of readAt(rootOf(owner), list.handlerKeys, held)) {
        if (typeof value.value === "string") {
          const definition = definitionFor(value.value, nodeModule(owner));
          const block = definition ? blockOf(definition) : undefined;
          if (!block) continue;
          const unbounded = block.passthrough === true || block.inherit === true;
          const caller = { kind: value.value, metadata: resourceOf(owner).manifest.metadata } as ResourceManifest;
          into(out, fromShaped(overShapes(caller, (at) => ({ codes: declaredCodes(definition!, at), unbounded })), value.held));
          continue;
        }
        if (value.value === null || typeof value.value !== "object") continue;
        for (const { edge, to, held: at } of targetsAt(owner, list.handlerKeys, value.held)) {
          if (to !== undefined) unionOf(to, at, out);
          else {
            const internal = libraryTarget(edge);
            if (internal) into(out, plainUnion(internal, at));
          }
        }
      }
      return atCall(out, writtenThrough(owner, list.handlerKeys));
    }

    // --- Findings -----------------------------------------------------------------
    const found: { held: T; render: Found<T>["render"]; rank: number[] }[] = [];
    /** Where a run's own finding about node `id` stands, at `path` of it. */
    const ownPlace = (id: string, path: string, read: WorldReader<T>): ThrowsPlacement & { lead: string } => {
      const { kind, name, manifest } = graph.identityBy(id, read);
      return {
        resource: { kind, name },
        filePath: (manifest.metadata as { source?: string } | undefined)?.source,
        path,
        lead: messageLead(manifest, name),
      };
    };
    const placed = (id: string, keys: Keys, read: WorldReader<T>, suffix = ""): ThrowsPlacement => {
      // A list a run judges absent is named where it would be written.
      const last = keys[keys.length - 1];
      const parent = typeof last === "string" ? graph.relativePathBy(id, keys.slice(0, -1), read) : undefined;
      const relative = parent === undefined ? graph.relativePathBy(id, keys, read) : appendConcreteKey(parent, last as string);
      return ownPlace(id, `${relative}${suffix}`, read);
    };
    /** `found`, about node `id`: placement moves it to where it is written. */
    const about = (id: string, found: AnalysisDiagnostic[]): AnalysisDiagnostic[] => found.map((d) => aboutDeclaration(d, id));
    /** Where an item stands in its list where `holds` reads. */
    const indexAt = (items: readonly { index: number; present: T }[], index: number, holds: (t: T) => boolean): number =>
      items.filter((item) => item.index < index && holds(item.present)).length;

    const sortedIds = [...order.keys()];
    // Returns lists: rule 7.
    for (const id of sortedIds) {
      if (!returnsOf.has(id)) continue;
      const node = graph.node(id)!;
      for (const site of (returnsOf.get(id) ?? []).sort((a, b) => compareRanks(a.rank, b.rank))) {
        if (bodyWroteWhole(node, site.keys.slice(node.keys.length))) continue;
        for (const option of readAt(rootOf(id), site.keys, site.held)) {
          if (!Array.isArray(option.value)) continue;
          const entries = option.value.map((item, i) => ({ index: i, present: orOf(flat(item, option.held).filter((e) => e.value !== undefined)) }));
          option.value.forEach((item, i) => {
            const catchAll = orOf(
              flat(item, option.held).flatMap((e) => (e.value === undefined ? [] : flat(isObject(e.value) ? e.value.when : undefined, e.held).filter((w) => !w.value))),
            );
            const later = orOf(entries.filter((e) => e.index > i).map((e) => ({ held: e.present })));
            const held = L.and(catchAll, later);
            if (L.isFalse(held)) return;
            found.push({
              held,
              rank: [0, order.get(id)!, ...site.rank, i],
              render: (read) =>
                about(id, [catchAllNotLastDiagnostic("returns", indexAt(entries, i, read.holds), placed(id, [...site.keys, i], read))]),
            });
          });
        }
      }
    }

    // Catch lists: rules 7, 4, 1 and the unbounded union.
    for (const id of sortedIds) {
      if (!listsOf.has(id)) continue;
      const node = graph.node(id)!;
      const written = listsOf.get(id)!;
      const lists = written.length === 1 ? written : [...written].sort((a, b) => compareRanks(a.rank, b.rank));
      lists.forEach((list, listIndex) => {
        const rank = (n: number) => [1, order.get(id)!, ...list.rank, listIndex, n];
        if (list.ladder) {
          ladderFindings(id, list, list.ladder.list, list.ladder.held, rank);
          return;
        }
        if (observingKeyCosts()) reportKeyCost({ kind: "conditioned-catch-list", declaration: node.declaration.manifest });
        const present = orOf(list.parts);
        const bodyList = (l: ListSite<T>): boolean => bodyWroteWhole(graph.node(l.node)!, l.keys.slice(graph.node(l.node)!.keys.length));
        let judged = present;
        if (bodyList(list)) {
          if (list.isScope) return;
          const open = orOf(ladderLists(id, present).filter((l) => !bodyList(l.list)));
          judged = L.and(present, open);
        } else {
          list.parts.forEach((part) => {
            const entries = part.entries.map((e) => ({ index: e.index, present: orOf(e.readings) }));
            part.entries.forEach((entry) => {
              const catchAll = orOf(entry.readings.filter((r) => r.value.unguarded));
              const held = L.and(catchAll, orOf(entries.filter((e) => e.index > entry.index).map((e) => ({ held: e.present }))));
              if (L.isFalse(held)) return;
              found.push({
                held,
                rank: rank(0),
                render: (read) =>
                  about(id, [catchAllNotLastDiagnostic("catches", indexAt(entries, entry.index, read.holds), placed(id, [...list.keys, entry.index], read))]),
              });
            });
            const denominator = denominatorOf(list, part.held);
            part.entries.forEach((entry) => {
              for (const r of entry.readings) {
                if (r.value.catchAll || !r.value.proven) continue;
                for (const code of r.value.codes) {
                  if (isAmbientContractErrorCode(code)) continue;
                  const held = L.and(r.held, L.not(names(denominator, code)));
                  if (L.isFalse(held)) continue;
                  found.push({
                    held,
                    rank: rank(1),
                    render: (read) =>
                      about(id, [
                        undeclaredCodeDiagnostic(
                          indexAt(entries, entry.index, read.holds),
                          code,
                          [...new Set([...denominator.codes, ...denominator.unraised].filter(([, c]) => read.holds(c.held)).map(([name]) => name))],
                          read.holds(denominator.unbounded),
                          denominatorText(list.isScope),
                          placed(id, [...list.keys, entry.index], read, ".when"),
                        ),
                      ]),
                  });
                }
              }
            });
          });
          if (list.isScope) return;
        }
        if (L.isFalse(judged)) return;
        const u = checkedAgainst(list, judged);
        // A resource with no scope list and nothing enclosing it has no rung.
        const onLadder = !!scopeListOf(id) || enclosers.has(id);
        for (const part of list.parts) {
          const at = L.and(part.held, judged);
          if (L.isFalse(at)) continue;
          const covered = (code: string | null): T => (onLadder ? L.or(answers(part, code), rungCovers(id, code, at, new Set())) : answers(part, code));
          const open = L.and(at, L.and(u.unbounded, L.not(covered(null))));
          if (!L.isFalse(open)) {
            found.push({ held: open, rank: rank(2), render: (read) => about(id, [unboundedUnionDiagnostic(placed(id, list.keys, read))]) });
          }
          const uncovered = [...u.codes].map(([code, entry]) => ({ code, held: L.and(at, L.and(entry.held, L.not(covered(code)))) }));
          const anyUncovered = orOf(uncovered);
          if (L.isFalse(anyUncovered)) continue;
          found.push({
            held: anyUncovered,
            rank: rank(3),
            render: (read) =>
              about(id, [
                uncoveredCodesDiagnostic(
                  handlerAt(list, read),
                  uncovered.filter((c) => read.holds(c.held)).map((c) => c.code).sort(),
                  list.codeChains[0],
                  placed(id, list.keys, read),
                ),
              ]),
          });
        }
      });
    }

    /**
     * A list the one configuration's ladder judges: rules 7, 4, 1 and the
     * unbounded union as the plain driver reads them, each finding held where
     * the list is. Such a list is written whole by no template body: only a
     * view's is.
     */
    function ladderFindings(id: string, list: ListSite<T>, site: CatchList, held: T, rank: (n: number) => number[]): void {
      const entries = site.entries;
      // Where an entry stands among those written: a hole is none.
      const indexAt = (i: number): number => entries.slice(0, i).filter((entry) => entry !== undefined).length;
      let last = entries.length - 1;
      while (last >= 0 && entries[last] === undefined) last--;
      entries.forEach((entry, i) => {
        if (i >= last || entry === undefined || (entry && entry.when)) return;
        found.push({
          held,
          rank: rank(0),
          render: (read) => about(id, [catchAllNotLastDiagnostic("catches", indexAt(i), placed(id, [...list.keys, i], read))]),
        });
      });
      const reader = ladder!();
      const denominator = reader.denominatorOf(site);
      site.readings.forEach((reading, i) => {
        if (reading.catchAll || !reading.proven) return;
        for (const code of reading.codes) {
          if (isAmbientContractErrorCode(code) || denominator.codes.has(code)) continue;
          found.push({
            held,
            rank: rank(1),
            render: (read) =>
              about(id, [
                undeclaredCodeDiagnostic(
                  indexAt(i),
                  code,
                  [...denominator.codes.keys()],
                  denominator.unbounded,
                  denominatorText(list.isScope),
                  placed(id, [...list.keys, i], read, ".when"),
                ),
              ]),
          });
        }
      });
      if (list.isScope) return;
      const u = reader.unionOf(site);
      if (u.unbounded && !reader.ladderFor(site.manifest, site, null).covered) {
        found.push({ held, rank: rank(2), render: (read) => about(id, [unboundedUnionDiagnostic(placed(id, list.keys, read))]) });
      }
      const uncovered = [...u.codes.keys()].filter((code) => !reader.ladderFor(site.manifest, site, code).covered).sort();
      if (uncovered.length === 0) return;
      found.push({
        held,
        rank: rank(3),
        render: (read) => about(id, [uncoveredCodesDiagnostic(handlerAt(list, read), uncovered, list.codeChains[0], placed(id, list.keys, read))]),
      });
    }

    /** The handler of a list as a run's message names it where `read` reads. */
    function handlerAt(list: ListSite<T>, read: WorldReader<T>): string {
      const value = readAt(rootOf(list.node), list.handlerKeys!, L.TRUE).find((v) => read.holds(v.held))?.value;
      if (typeof value === "string") return handlerText({ kind: value });
      if (isObject(value) && !isRefSentinel(value) && typeof value.kind === "string") {
        const named = (value.metadata as { name?: unknown } | undefined)?.name;
        return typeof named === "string" ? handlerText({ ref: named }) : handlerText({ inline: value.kind });
      }
      if (isRefSentinel(value)) {
        const target = targetsAt(list.node, list.handlerKeys!, L.TRUE).find((t) => read.holds(t.held));
        if (target?.to !== undefined) return handlerText({ ref: graph.identityBy(target.to, read).name });
        return handlerText({ ref: value.source });
      }
      return handlerText({});
    }

    // Retry policies over a dispatch: what each re-attempt can see fail.
    const retried = (id: string, policyKeys: Keys, policy: Held<T>, u: Union<T>, rankBase: number[]): void => {
      const region = L.and(policy.held, L.not(u.unbounded));
      if (L.isFalse(region) || !isObject(policy.value)) return;
      for (const list of arrays(policy.value.nonRetryable, region).lists) {
        const items = list.value.map((item, i) => ({ index: i, present: orOf(flat(item, list.held).filter((v) => v.value !== undefined)) }));
        list.value.forEach((item, i) => {
          for (const code of flat(item, list.held)) {
            if (typeof code.value !== "string" || isAmbientContractErrorCode(code.value)) continue;
            const name = code.value;
            const held = L.and(code.held, L.not(names(u, name)));
            if (L.isFalse(held)) continue;
            found.push({
              held,
              rank: [...rankBase, 0, i],
              render: (read) =>
                about(id, [
                  nonRetryableNotThrownDiagnostic(
                    name,
                    [...u.codes].filter(([, c]) => read.holds(c.held)).map(([c]) => c),
                    ownPlace(id, `${graph.relativePathBy(id, [...policyKeys, "nonRetryable"], read)}[${indexAt(items, i, read.holds)}]`, read),
                  ),
                ]),
            });
          }
        });
      }
      // The data each class of codes the union may hold declares, judged once per class.
      let classes: { held: T; datas: Record<string, any>[] }[] = [{ held: region, datas: [] }];
      for (const [, entry] of u.codes) {
        const withData = entry.metas.filter((m) => m.meta.data);
        if (withData.length === 0) continue;
        classes = classes.flatMap((c) => [
          ...withData.map((m) => ({ held: L.and(c.held, m.held), datas: [...c.datas, m.meta.data!] })),
          { held: L.and(c.held, L.not(orOf(withData))), datas: c.datas },
        ]).filter((c) => !L.isFalse(c.held));
      }
      for (const retryAfter of flat(policy.value.retryAfter, region)) {
        if (retryAfter.value === undefined) continue;
        for (const c of classes) {
          const held = L.and(c.held, retryAfter.held);
          if (L.isFalse(held) || c.datas.length === 0) continue;
          const dataSchema = intersectDataSchemas(c.datas);
          const probe = collectCelStrings(retryAfter.value, "retryAfter").flatMap((entry) =>
            checkCelChainAgainstDataSchema(entry, dataSchema, { kind: "", name: "" }, undefined, env),
          );
          if (probe.length === 0) continue;
          found.push({
            held,
            rank: [...rankBase, 1],
            render: (read) => {
              const place = ownPlace(id, `${graph.relativePathBy(id, policyKeys, read)}.retryAfter`, read);
              return about(
                id,
                collectCelStrings(retryAfter.value, place.path).flatMap((entry) =>
                  checkCelChainAgainstDataSchema(entry, dataSchema, place.resource, place.filePath, env, place.resource, place.lead),
                ),
              );
            },
          });
        }
      }
    };

    for (const id of sortedIds) {
      if (!drivenOf.has(id) && !contents.has(id)) continue;
      const definition = definitionOf(id);
      if (!definition?.schema) continue;
      const steps = (drivenOf.get(id) ?? []).filter((s) => s.kind === "step" && !s.built);
      const retrySites = retrySitesOf(definition.schema);
      if (steps.length === 0 && retrySites.length === 0) continue;
      const module = nodeModule(id);
      if (module && rootModules.size > 0 && !rootModules.has(module)) continue;
      const node = graph.node(id)!;
      const schema = schemaOf(definition);
      steps.sort((a, b) => compareRanks(schemaRank(schema, a.keys.slice(node.keys.length)), schemaRank(schema, b.keys.slice(node.keys.length))));
      let counter = 0;
      const walk = (list: unknown[], keys: Keys, invoke: string, held: T): void => {
        list.forEach((item, i) => {
          for (const step of flat(item, held)) {
            const value = step.value;
            if (!isObject(value)) continue;
            const at = [...keys, i];
            const invoked = orOf(flat(value[invoke], step.held).filter((v) => !!v.value));
            if (!L.isFalse(invoked)) {
              for (const policy of flat(value.retry, invoked)) {
                if (!isObject(policy.value)) continue;
                const dispatched = refTargetThrows(id, [...at, invoke], policy.held, (h) => {
                  const out = empty();
                  for (const inputs of flat(value.inputs, h)) {
                    if (isObject(inputs.value)) into(out, codeExpression(inputs.value.code, undefined, inputs.held));
                    else out.unbounded = L.or(out.unbounded, inputs.held);
                  }
                  return out;
                });
                const u = atCall(dispatched, stepWritten(value, policy.held));
                const timed = orOf(flat(value.timeout, policy.held).filter((v) => v.value !== undefined));
                addCode(u, "ERR_STEP_TIMEOUT", {}, timed);
                retried(id, [...at, "retry"], policy, u, [2, order.get(id)!, counter++]);
              }
            }
            const rest = L.and(step.held, L.not(invoked));
            if (L.isFalse(rest)) continue;
            for (const key of STEP_BRANCHES) for (const branch of arrays(value[key], rest).lists) walk(branch.value, [...at, key], invoke, branch.held);
            for (const branches of arrays(value.elseif, rest).lists) {
              branches.value.forEach((b, j) => {
                for (const elseif of flat(b, branches.held)) {
                  if (!isObject(elseif.value)) continue;
                  for (const then of arrays(elseif.value.then, elseif.held).lists) walk(then.value, [...at, "elseif", j, "then"], invoke, then.held);
                }
              });
            }
            for (const cases of flat(value.cases, rest)) {
              if (!cases.value || typeof cases.value !== "object") continue;
              for (const [key, arr] of Object.entries(cases.value as Record<string, unknown>)) {
                for (const list of arrays(arr, cases.held).lists) walk(list.value, [...at, "cases", key], invoke, list.held);
              }
            }
          }
        });
      };
      for (const site of steps) {
        for (const invoke of new Set(site.stepSlots.map((slot) => slot.invoke))) {
          for (const list of readAt(rootOf(id), site.keys, site.held)) if (Array.isArray(list.value)) walk(list.value, site.keys, invoke, list.held);
        }
      }
      for (const { held: present, value: content } of contents.get(id) ?? []) {
        for (const { field, retryFor } of retrySites) {
          for (const policy of flat((content as Record<string, unknown>)[field], present)) {
            if (!isObject(policy.value)) continue;
            const target = [...node.keys, retryForTargetField(retryFor)];
            const u = atCall(refTargetThrows(id, target, policy.held), writtenThrough(id, target));
            for (const [code, meta] of retryFor.codes) addCode(u, code, meta, policy.held);
            retried(id, [...node.keys, field], policy, u, [2, order.get(id)!, counter++]);
          }
        }
      }
    }

    found.sort((a, b) => compareRanks(a.rank, b.rank));
    return { found, unionOf: (id, held) => unionOf(id, held) };
  }

  const conditions = project<Condition>({ ...graph.conditionWorld(), option: (option) => option.condition }, inputs.ladder);
  const fixed = (diagnostic: AnalysisDiagnostic) => () => [diagnostic];
  const found: ReadFinding[] = [
    ...declarations.map((diagnostic) => ({ held: TRUE, render: fixed(diagnostic) })),
    ...conditions.found.map((entry) => ({ held: entry.held, render: (read: WorldReader<Condition>) => entry.render(read) })),
  ];
  const dead: DeadFinding[] = readDeadBranches("throwsCoverage", inputs.deadBranches, (branch) => {
    const witness: World = branch.world;
    const world: ThrowsWorld<boolean> = {
      ...graph.witnessWorld(witness),
      option: (option) => takenAt(space, option.condition, option.path, witness.assignment, witness.forcing),
    };
    return [
      ...declarations.map((diagnostic) => ({ branch, render: fixed(diagnostic) })),
      ...project(world).found.filter((entry) => entry.held).map((entry) => ({ branch, render: (read: WorldReader<boolean>) => entry.render(read) })),
    ];
  });
  return {
    table: { found, dead },
    codesOf: (id, held) =>
      [...conditions.unionOf(id, held).codes].flatMap(([code, { metas }]) =>
        metas.map(({ meta, held: condition }) => ({ code, ...(meta.inputs ? { inputs: meta.inputs } : {}), condition })),
      ),
  };
}

