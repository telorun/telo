/**
 * The catch ladder: which `catches:` entry renders a code at one dispatch site.
 *
 * A catch list is one rung of a SCOPE LADDER — a route's, its router's, its
 * server's — and every question over those lists reads this one model: the
 * coverage pass derives `UNCOVERED_THROW_CODE` / `UNBOUNDED_UNION_NEEDS_CATCHALL`
 * from it, and the outline states each rung's answer. Per list and code the
 * answer is the first entry PROVEN to render the code (a coverage-proving
 * `when:` naming it, or a catch-all), or none, and the entries before it whose
 * `when:` the analyzer cannot read — any of them may take the code first. A
 * site is covered when its own list answers, or its resource's scope list
 * does, or EVERY scope enclosing that resource covers it.
 *
 * Browser-safe: no Node built-ins.
 */
import { joinConcretePath } from "@telorun/sdk";
import type { DeclarationRequests } from "./declaration-requests.js";
import type { CelEnvironment, CelNode } from "@telorun/cel";
import { CEL_ENGINE, isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { scopeResolverForModule, type AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { isKindDocument } from "./kind-declaration.js";
import { visitManifest } from "./manifest-visitor.js";
import { manifestNames, scopeReadAt } from "./scoped-name-resolver.js";
import type { ThrowsSites } from "./throws-sites.js";
import {
  contractsNamedBy,
  createResolveCtx,
  declaredCodes,
  namedKind,
  raisedAtCall,
  resolveRefManifest,
  type RefOrigin,
  resolveScopeUnion,
  resolveThrowsUnion,
  throwsBlockOf,
  writtenAt,
  type ResolveCtx,
  type ThrowsCodeMeta,
  type ThrowsUnion,
} from "./resolve-throws-union.js";
import { isResolvedReference } from "./resolved-reference.js";
import { AMBIENT_CONTRACT_ERROR_CODES, builtinErrorCode } from "@telorun/sdk";
import {
  drivenReads,
  intersectDataSchemas,
} from "./caught-member.js";
import { enclosingKeys, fieldPlace, type ReadReporter } from "./read-place.js";
import { argumentPlacesAt } from "./call-arguments.js";
import { readCatchesFor } from "./catches-for-slot.js";
import { raiseSites, withinHolder } from "./raises-slot.js";
import { moduleIdentityOfDocument } from "./module-identity.js";

/** One entry of an outcome list, as written. */
export interface OutcomeEntry {
  /** A `!cel` TaggedSentinel. */
  when?: unknown;
  body?: unknown;
  headers?: Record<string, unknown>;
  status?: number;
  schema?: Record<string, unknown>;
}

/** What one entry proves: a catch-all renders every code; a coverage-proving
 *  `when:` renders exactly `codes`; any other `when:` is undecided. */
export interface CatchEntryReading {
  catchAll: boolean;
  proven: boolean;
  codes: ReadonlySet<string>;
}

/** One list's answer for one code: the first entry proven to render it, and the
 *  entries before it a `when:` the analyzer cannot read decides. */
export interface CatchListAnswer {
  entry?: number;
  undecided: number[];
}

/** One `catches:` list in one manifest. */
export interface CatchList {
  manifest: ResourceManifest;
  definition: ResourceDefinition;
  /** Named in the MESSAGE — the resource whose list this is. */
  resource: { kind: string; name: string };
  /** Named in `data.resource`, which is how position lookup finds a document:
   *  it searches TOP-LEVEL docs by (kind, name), so a scoped resource routes
   *  through its owner while the message still names the scoped one. */
  routing: { kind: string; name: string };
  filePath: string | undefined;
  entries: OutcomeEntry[];
  /** The chains reaching every member the list's context marks
   *  `x-telo-caught-member: code` — what a proving `when:` compares. */
  codeChains: string[][];
  readings: CatchEntryReading[];
  /** Concrete path of the list, prefixed for a scoped declaration with its
   *  position in its owner. */
  arrayPath: string;
  /** Concrete path of the list in its own resource. */
  ownPath: string;
  scopeResolver: AliasResolver | undefined;
  /** The handler value this list renders throws for; undefined for a scope list. */
  handler: unknown;
  /** Concrete path of that handler in the resource (`routes[0].handler`). */
  handlerPath?: string;
  /** `x-telo-catches-for: ""` — the list covers everything its resource drives
   *  and owes coverage of nothing on its own. */
  isScope: boolean;
  /** The codes the kind raises into this list itself (`raises:`), with the
   *  data its `throws.codes` declares for each: nameable, owed by no site. */
  raises: ReadonlyMap<string, ThrowsCodeMeta>;
}

/** What every scope enclosing a resource renders for one code. */
export interface ScopeRung {
  resource: ResourceManifest;
  /** The resource's own scope list, when it declares one. */
  list?: CatchList;
  answer?: CatchListAnswer;
  /** One rung per resource enclosing this one through a `throwsThrough` slot. */
  enclosers: ScopeRung[];
  /** The scope list answers, or every encloser covers the code. */
  covered: boolean;
}

/** One dispatch site's ladder for one code — `null` for any code its union
 *  cannot enumerate. */
export interface SiteLadder {
  code: string | null;
  own?: CatchListAnswer;
  scope: ScopeRung;
  covered: boolean;
}

/** A declaration inside another resource's `x-telo-scope` array, kept with the
 *  resource that encloses it and the path it is written at in that resource's
 *  document. Both are needed: the owner is the only place its kind's alias scope
 *  can be found, and the only document position lookup can reach. */
export interface ScopedManifest {
  manifest: ResourceManifest;
  owner: ResourceManifest;
  /** Concrete owner-relative path of the declaration (`with[0]`). */
  path: string;
}

/** Every `with:`-scoped declaration the set does not already hold, once each.
 *
 *  `telo check`'s set holds every scope member as a declaration of its own; an
 *  editor's projection holds only the top-level documents, so a member is found
 *  through its holder there — standing a server up around a test is exactly
 *  that shape. Discovered through the shared visitor rather than a second scope
 *  walk. */
export function collectScopedManifests(
  declarations: DeclarationRequests,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  rootModules: Set<string>,
): ScopedManifest[] {
  const scoped: ScopedManifest[] = [];
  const manifests = [...declarations.catchScope()];
  const held = new Set<ResourceManifest>(manifests);
  visitManifest(
    manifests,
    defs,
    {
      onScope: (event) => {
        for (const { manifest, path } of event.declarations) {
          if (!manifest?.kind || !manifest.metadata?.name || held.has(manifest)) continue;
          scoped.push({ manifest, owner: event.source, path });
        }
      },
    },
    { aliases, aliasesByModule, rootModules },
  );
  return scoped;
}

/** Parse a `when:` CEL expression and extract the set of code literals it
 *  covers. A proving `when:` is a disjunction (`||`, parenthesised nestings
 *  flattened) of `<chain> == 'FOO'` and `<chain> in ['FOO', 'BAR']`, where
 *  `<chain>` is one of `codeChains` — a member chain reaching a member the
 *  list's context marks `x-telo-caught-member: code`. Any other sub-expression
 *  forfeits coverage for the whole `when:`. */
export function extractCoveredCodes(
  whenExpr: unknown,
  env: CelEnvironment,
  codeChains: readonly (readonly string[])[],
): { proven: boolean; codes: ReadonlySet<string> } {
  const source =
    isTaggedSentinel(whenExpr) && whenExpr.engine === CEL_ENGINE ? whenExpr.source : undefined;
  if (!source || codeChains.length === 0) return { proven: false, codes: new Set() };
  // What an expression proves is a fact of its text and the chains it may
  // compare, read once per environment however many readers ask.
  let byText = proofs.get(env);
  if (!byText) proofs.set(env, (byText = new Map()));
  let chainsKey = chainKeys.get(codeChains);
  if (chainsKey === undefined) chainKeys.set(codeChains, (chainsKey = codeChains.map((chain) => chain.join(".")).join("\0")));
  const key = `${chainsKey}\u0001${source}`;
  let known = byText.get(key);
  if (!known) {
    const parsed = env.parse(source.trim());
    if (parsed.diagnostics.length > 0) known = { proven: false, codes: new Set() };
    else {
      const codes = new Set<string>();
      const chains = new Set(codeChains.map((chain) => chain.join(".")));
      known = { proven: extractFromNode(parsed.root, codes, chains), codes };
    }
    byText.set(key, known);
  }
  return known;
}

const proofs = new WeakMap<CelEnvironment, Map<string, { proven: boolean; codes: ReadonlySet<string> }>>();
const chainKeys = new WeakMap<object, string>();

function extractFromNode(node: CelNode, codes: Set<string>, chains: ReadonlySet<string>): boolean {
  if (node.kind !== "binary") return false;
  if (node.operator === "||") {
    return extractFromNode(node.left, codes, chains) && extractFromNode(node.right, codes, chains);
  }
  if (node.operator === "==") {
    const lit =
      readCodeEq(node.left, node.right, chains) ?? readCodeEq(node.right, node.left, chains);
    if (lit === null) return false;
    codes.add(lit);
    return true;
  }
  if (node.operator === "in") {
    if (!isCodeChain(node.left, chains) || node.right.kind !== "list") return false;
    for (const element of node.right.elements) {
      const text = stringLiteral(element.value);
      if (text === null) return false;
      codes.add(text);
    }
    return true;
  }
  return false;
}

function stringLiteral(node: CelNode): string | null {
  if (node.kind !== "literal" || node.literal.type !== "string") return null;
  return node.literal.value;
}

function readCodeEq(ref: CelNode, lit: CelNode, chains: ReadonlySet<string>): string | null {
  return isCodeChain(ref, chains) ? stringLiteral(lit) : null;
}

/** The member chain a plain `a.b.c` select names, or null for anything else. */
function selectChain(node: CelNode): string[] | null {
  if (node.kind === "ident") return [node.name];
  if (node.kind !== "select" || node.optional) return null;
  const operand = selectChain(node.operand);
  return operand ? [...operand, node.field] : null;
}

function isCodeChain(node: CelNode, chains: ReadonlySet<string>): boolean {
  const chain = selectChain(node);
  return chain !== null && chain.length > 1 && chains.has(chain.join("."));
}

/** What each entry of a list proves. */
export function readCatchEntries(
  entries: OutcomeEntry[],
  env: CelEnvironment,
  codeChains: readonly (readonly string[])[],
): CatchEntryReading[] {
  return entries.map((entry) => {
    if (!entry) return { catchAll: false, proven: true, codes: new Set<string>() };
    if (!entry.when) return { catchAll: true, proven: true, codes: new Set<string>() };
    const { proven, codes } = extractCoveredCodes(entry.when, env, codeChains);
    return { catchAll: false, proven, codes };
  });
}

/** The first entry of a list proven to render `code` — `null` asking for a
 *  code no `when:` can name, which only a catch-all renders — and the entries
 *  before it whose `when:` decides at run time. */
export function answerFor(readings: readonly CatchEntryReading[], code: string | null): CatchListAnswer {
  const undecided: number[] = [];
  for (let i = 0; i < readings.length; i++) {
    const reading = readings[i]!;
    if (reading.catchAll) return { entry: i, undecided };
    if (!reading.proven) {
      undecided.push(i);
      continue;
    }
    if (code !== null && reading.codes.has(code)) return { entry: i, undecided };
  }
  return { undecided };
}

/** Which resources each resource's scope list encloses, along the slots that
 *  declare `throwsThrough` — one fact stated once, since the edge a throws
 *  closure crosses is the edge a catch scope encloses through. */
/** One `throwsThrough` edge: the holder, the concrete path of its slot, and the
 *  resource the slot names. */
interface ThroughEdge {
  holder: ResourceManifest;
  path: string;
  target: ResourceManifest;
}

function buildEnclosers(
  manifests: ResourceManifest[],
  definitionOf: (m: ResourceManifest) => ResourceDefinition | undefined,
  moduleOf: (m: ResourceManifest) => string | undefined,
  ctx: ResolveCtx,
  edges: ThroughEdge[],
): Map<ResourceManifest, ResourceManifest[]> {
  const enclosers = new Map<ResourceManifest, ResourceManifest[]>();
  for (const manifest of manifests) {
    const definition = definitionOf(manifest);
    if (!definition) continue;
    const sites = ctx.sites.of(manifest, definition);
    for (const driven of sites.driven) {
      if (driven.kind !== "ref" || !driven.slots.some(({ slot }) => slot.throwsThrough)) continue;
      const writer = sites.writerOf(driven.data);
      const target = resolveRefManifest(
        driven.data,
        ctx,
        writer !== undefined
          ? { module: writer }
          : { module: moduleOf(manifest), within: scopeReadAt(manifest, driven.path) },
      );
      if (!target || target === manifest) continue;
      edges.push({ holder: manifest, path: driven.path, target });
      const list = enclosers.get(target);
      if (list) list.push(manifest);
      else enclosers.set(target, [manifest]);
    }
  }
  return enclosers;
}

/** Read a handler named by a sibling field as `{kind, name}`: a resolved
 *  reference, or a kind string. */
function handlerRefOf(sibling: unknown): { kind: string; name?: string } | null {
  if (!sibling) return null;
  if (typeof sibling === "string") return { kind: sibling };
  if (typeof sibling === "object") {
    const obj = sibling as { kind?: unknown };
    if (typeof obj.kind === "string") {
      return { kind: obj.kind, name: isResolvedReference(sibling) ? sibling.name : undefined };
    }
  }
  return null;
}

/**
 * Every catch list of a manifest set — `with:`-scoped declarations included —
 * with the ladder each dispatch site climbs.
 */
export class CatchLadder {
  /** Every list, scope lists included, in declaration order. */
  readonly lists: CatchList[] = [];
  /** The manifests the ladder reads: the flat set, then the scoped ones. */
  readonly allManifests: ResourceManifest[];
  readonly resolveCtx: ResolveCtx;
  /** The scoped declarations, by manifest. */
  readonly scopedBy = new Map<ResourceManifest, ScopedManifest>();
  private readonly scopeOf = new Map<ResourceManifest, CatchList>();
  /** Each dispatch site's own list, by manifest and handler path. */
  private readonly sites = new Map<ResourceManifest, Map<string, CatchList>>();
  /** Who encloses each resource through a `throwsThrough` slot, what each
   *  encloses, and the edges — built at the first question needing them. */
  private throughs?: {
    readonly enclosers: Map<ResourceManifest, ResourceManifest[]>;
    readonly enclosed: Map<ResourceManifest, ResourceManifest[]>;
    readonly edges: ThroughEdge[];
  };
  private readonly denominators = new Map<CatchList, ThrowsUnion>();
  private received?: Map<CatchList, Set<string>>;
  private readonly declarations: DeclarationRequests;
  private readonly rungs = new Map<string | null, Map<ResourceManifest, ScopeRung>>();
  private readonly unions = new Map<CatchList, ThrowsUnion>();
  private readonly listsByManifest = new Map<ResourceManifest, CatchList[]>();
  private readonly caughtData = new Map<CatchList, Array<Record<string, any> | null>>();

  constructor(
    declarations: DeclarationRequests,
    private readonly defs: DefinitionRegistry,
    private readonly aliases: AliasResolver,
    env: CelEnvironment,
    private readonly aliasesByModule: Map<string, AliasResolver> = new Map(),
    private readonly rootModules: Set<string> = new Set(),
    /** Each imported library's full document set, so a union follows an
     *  exported entry point into the siblings it invokes. */
    moduleManifests: Map<string, ResourceManifest[]> = new Map(),
    /** The analysis's reading of throws sites, shared with every other throws
     *  reader of the analysis; one of the ladder's own by default. */
    sites?: ThrowsSites,
    /** See {@link ResolveCtx.shapesFor}. */
    shapesFor?: ResolveCtx["shapesFor"],
  ) {
    const scoped = collectScopedManifests(declarations, defs, aliases, aliasesByModule, rootModules);
    for (const s of scoped) this.scopedBy.set(s.manifest, s);
    this.allManifests = [...declarations.catchScope(), ...scoped.map((s) => s.manifest)];
    this.resolveCtx = createResolveCtx(
      this.allManifests,
      defs,
      aliases,
      aliasesByModule,
      rootModules,
      moduleManifests,
      sites,
    );
    if (shapesFor) this.resolveCtx.shapesFor = shapesFor;
    this.declarations = declarations;

    for (const manifest of this.allManifests) {
      if (!manifest.kind || !manifest.metadata?.name) continue;
      if (isKindDocument(manifest)) continue;
      const definition = this.definitionOf(manifest);
      if (!definition) continue;
      const lists = this.resolveCtx.sites.of(manifest, definition).catches;
      if (lists.length === 0) continue;
      const declaredCodes = this.blockOf(definition)?.codes ?? {};
      // A scoped declaration is reported against the document it is WRITTEN
      // in — its owner's — at its own position inside that owner's scope array,
      // because position lookup finds a TOP-LEVEL doc by (kind, name).
      const enclosing = this.scopedBy.get(manifest);
      const anchor = enclosing?.owner ?? manifest;
      const pathPrefix = enclosing ? `${enclosing.path}.` : "";
      const resource = { kind: manifest.kind, name: manifest.metadata.name as string };
      const routing = enclosing ? { kind: anchor.kind, name: anchor.metadata!.name as string } : resource;
      const filePath = (anchor.metadata as { source?: string } | undefined)?.source;
      for (const { entries, path: arrayPath, siblingData, parentPath, catchesFor, listSchema, codeChains } of lists) {
        let readings: CatchEntryReading[] | undefined;
        const isScope = catchesFor === "";
        const raises = new Map<string, ThrowsCodeMeta>();
        for (const code of readCatchesFor(listSchema)?.raises ?? []) {
          const meta = (declaredCodes as Record<string, { data?: Record<string, any> } | undefined>)[code];
          // An undeclared code is `CATCHES_FOR_INVALID` at the kind.
          if (meta) raises.set(code, meta.data ? { data: meta.data } : {});
        }
        const list: CatchList = {
          manifest,
          definition,
          resource,
          routing,
          filePath,
          entries,
          codeChains,
          get readings() {
            return (readings ??= readCatchEntries(entries, env, codeChains));
          },
          arrayPath: `${pathPrefix}${arrayPath}`,
          ownPath: arrayPath,
          scopeResolver: this.scopeResolverOf(anchor),
          handler: isScope ? undefined : siblingData[catchesFor],
          ...(isScope ? {} : { handlerPath: joinConcretePath(parentPath, catchesFor) }),
          isScope,
          raises,
        };
        this.lists.push(list);
        const own = this.listsByManifest.get(manifest);
        if (own) own.push(list);
        else this.listsByManifest.set(manifest, [list]);
        if (isScope) this.scopeOf.set(manifest, list);
        else {
          const byPath = this.siteListsOf(manifest);
          if (!byPath.has(list.handlerPath!)) byPath.set(list.handlerPath!, list);
        }
      }
    }
  }

  private readonly blocks = new Map<ResourceDefinition, ReturnType<typeof throwsBlockOf>>();
  /** The `throws:` block governing `definition`, read once. */
  private blockOf(definition: ResourceDefinition): ReturnType<typeof throwsBlockOf> {
    if (!this.blocks.has(definition)) this.blocks.set(definition, throwsBlockOf(definition, this.resolveCtx));
    return this.blocks.get(definition);
  }

  /** The `throwsThrough` edges among the ladder's manifests, both ways. */
  private throughsOf(): NonNullable<CatchLadder["throughs"]> {
    if (!this.throughs) {
      const edges: ThroughEdge[] = [];
      const enclosers = buildEnclosers(
        this.allManifests,
        (m) => this.definitionOf(m),
        (m) => this.moduleOf(m),
        this.resolveCtx,
        edges,
      );
      const enclosed = new Map<ResourceManifest, ResourceManifest[]>();
      for (const [target, holders] of enclosers) {
        for (const holder of holders) {
          const list = enclosed.get(holder);
          if (list) list.push(target);
          else enclosed.set(holder, [target]);
        }
      }
      this.throughs = { enclosers, enclosed, edges };
    }
    return this.throughs;
  }

  /** The list rendering what the handler at `handlerPath` of `manifest` throws. */
  siteAt(manifest: ResourceManifest, handlerPath: string): CatchList | undefined {
    return this.sites.get(manifest)?.get(handlerPath);
  }

  private siteListsOf(manifest: ResourceManifest): Map<string, CatchList> {
    let byPath = this.sites.get(manifest);
    if (!byPath) this.sites.set(manifest, (byPath = new Map()));
    return byPath;
  }

  /** What the call at the reference slot at `path` of `manifest` raises, its
   *  target's union read against the inputs written there. */
  callUnion(manifest: ResourceManifest, path: string, target: ResourceManifest): ThrowsUnion {
    const definition = this.definitionOf(manifest);
    const union = resolveThrowsUnion(target, this.resolveCtx);
    return definition ? raisedAtCall(union, () => writtenAt(manifest, definition, path, this.resolveCtx)) : union;
  }

  /** A dispatch site's ladder for `code`: its own list's answer (when it has a
   *  list), then every scope enclosing its resource. */
  ladderFor(manifest: ResourceManifest, site: CatchList | undefined, code: string | null): SiteLadder {
    const own = site ? answerFor(site.readings, code) : undefined;
    const scope = this.scopeRung(manifest, code);
    return {
      code,
      ...(own ? { own } : {}),
      scope,
      covered: own?.entry !== undefined || scope.covered,
    };
  }

  /**
   * What every scope enclosing a resource renders for one code.
   *
   * **Across enclosers this INTERSECTS**: coverage claims a throw cannot escape
   * unrendered, so it holds only when EVERY path to the site renders it — a
   * router mounted on a public server with a catch-all and an internal one
   * without is covered on one path and bare on the other. A resource with no
   * encloser contributes nothing rather than everything: treating "no paths" as
   * "all paths agree" would assert coverage no list provides. An encloser met
   * again along a `throwsThrough` cycle is a rung that covers nothing: a cycle
   * never makes the answer larger.
   */
  scopeRung(manifest: ResourceManifest, code: string | null): ScopeRung {
    let byManifest = this.rungs.get(code);
    if (!byManifest) this.rungs.set(code, (byManifest = new Map()));
    return this.rungOf(manifest, code, byManifest, new Set());
  }

  private rungOf(
    manifest: ResourceManifest,
    code: string | null,
    memo: Map<ResourceManifest, ScopeRung>,
    walking: Set<ResourceManifest>,
  ): ScopeRung {
    const cached = memo.get(manifest);
    if (cached) return cached;
    const list = this.scopeOf.get(manifest);
    const answer = list ? answerFor(list.readings, code) : undefined;
    walking.add(manifest);
    const enclosers = (this.throughsOf().enclosers.get(manifest) ?? []).map((e) =>
      walking.has(e)
        ? { resource: e, enclosers: [], covered: false }
        : this.rungOf(e, code, memo, walking),
    );
    walking.delete(manifest);
    const rung: ScopeRung = {
      resource: manifest,
      ...(list ? { list, answer } : {}),
      enclosers,
      covered:
        answer?.entry !== undefined ||
        (enclosers.length > 0 && enclosers.every((e) => e.covered)),
    };
    memo.set(manifest, rung);
    return rung;
  }

  /**
   * The data schema a `data`-marked member carries at `path` of `manifest`, when
   * that path is inside an entry of one of its catch lists: the data of the codes
   * the entry matches — those its proving `when:` names, or the whole
   * denominator for a catch-all or an undecided entry — intersected when they
   * are several. Undefined outside every entry, and where the denominator is
   * unbounded or empty, or no matched code declares data: the member then keeps
   * the schema it declares.
   */
  /** Whether `path` of `manifest` lies inside an entry of one of its catch
   *  lists — where {@link caughtDataAt} may answer. */
  holdsCatchEntryAt(manifest: ResourceManifest, path: string): boolean {
    return insideCatchEntry((this.listsByManifest.get(manifest) ?? []).map((list) => list.ownPath), path);
  }

  caughtDataAt(manifest: ResourceManifest, path: string): Record<string, any> | undefined {
    for (const list of this.listsByManifest.get(manifest) ?? []) {
      const prefix = `${list.ownPath}[`;
      if (!path.startsWith(prefix)) continue;
      const close = path.indexOf("]", prefix.length);
      if (close < 0) continue;
      const after = path[close + 1];
      if (after !== undefined && after !== ".") continue;
      const index = Number(path.slice(prefix.length, close));
      if (!Number.isInteger(index)) continue;
      return this.caughtDataOf(list, index);
    }
    return undefined;
  }

  private caughtDataOf(list: CatchList, index: number): Record<string, any> | undefined {
    let byEntry = this.caughtData.get(list);
    if (!byEntry) this.caughtData.set(list, (byEntry = []));
    const known = byEntry[index];
    if (known !== undefined) return known ?? undefined;
    const reading = list.readings[index];
    // A catch-all or an undecided entry renders what the handler throws and
    // every code raised where this list receives it; an entry naming a code is
    // typed from that code wherever it may arrive.
    const union = reading && (reading.catchAll || !reading.proven) ? this.catchAllUnionOf(list) : this.denominatorOf(list);
    let schema: Record<string, any> | null = null;
    const bounded = !union.unbounded && union.codes.size > 0;
    // An entry proven to name only codes whose data is known: the union's, or an
    // ambient code's, which every dispatch may raise with its built-in data.
    const named = reading && reading.proven && !reading.catchAll ? [...reading.codes] : undefined;
    const ambient = (code: string) => (union.codes.has(code) ? undefined : ambientErrorData(code));
    if (reading && (bounded || (named && named.length > 0 && named.every((code) => ambient(code) !== undefined)))) {
      const codes = named
        ? named.filter((code) => (bounded && union.codes.has(code)) || ambient(code) !== undefined)
        : [...union.codes.keys()];
      const schemas = codes
        .map((code) => union.codes.get(code)?.data ?? ambient(code))
        .filter((data): data is Record<string, any> => !!data && typeof data === "object");
      if (schemas.length > 0) schema = intersectDataSchemas(schemas);
    }
    byEntry[index] = schema;
    return schema ?? undefined;
  }

  /** What a list is checked against: everything its resource drives for a
   *  scope list, the handler's union for a site's. */
  unionOf(list: CatchList): ThrowsUnion {
    let union = this.unions.get(list);
    if (!union) {
      union = list.isScope
        ? resolveScopeUnion(list.manifest, list.definition, this.resolveCtx)
        : raisedAtCall(
            this.handlerUnion(
              list.handler,
              { module: this.moduleOf(list.manifest), within: scopeReadAt(list.manifest, list.handlerPath) },
              list.scopeResolver,
            ),
            () => writtenAt(list.manifest, list.definition, list.handlerPath!, this.resolveCtx),
          );
      this.unions.set(list, union);
    }
    return union;
  }

  /**
   * What a list's entries may name and are typed against: what it is checked
   * against ({@link unionOf}), the codes its calls leave unraised, and the codes
   * raised into it — the list's own
   * and, for a scope list, those raised into every list of its resource and of
   * each resource it encloses through a `throwsThrough` slot. Coverage reads
   * {@link unionOf} alone: a raised code is rendered by default.
   */
  denominatorOf(list: CatchList): ThrowsUnion {
    let denominator = this.denominators.get(list);
    if (!denominator) {
      const union = this.unionOf(list);
      const codes = new Map([...(union.unraised ?? []), ...union.codes]);
      const raise = (from: CatchList) => {
        for (const [code, meta] of from.raises) if (!codes.has(code)) codes.set(code, meta);
      };
      raise(list);
      if (list.isScope) {
        const seen = new Set<ResourceManifest>();
        const walk = (manifest: ResourceManifest) => {
          if (seen.has(manifest)) return;
          seen.add(manifest);
          for (const other of this.listsByManifest.get(manifest) ?? []) raise(other);
          for (const target of this.throughsOf().enclosed.get(manifest) ?? []) walk(target);
        };
        walk(list.manifest);
      }
      denominator = { codes, unbounded: union.unbounded };
      this.denominators.set(list, denominator);
    }
    return denominator;
  }

  /** What a catch-all of `list` renders: the handler's union and the codes
   *  raised where the list receives them. */
  private catchAllUnionOf(list: CatchList): ThrowsUnion {
    const union = this.unionOf(list);
    const received = this.receivedOf(list);
    if (received.size === 0) return union;
    const codes = new Map(union.codes);
    for (const code of received) if (!codes.has(code)) codes.set(code, list.raises.get(code)!);
    return { codes, unbounded: union.unbounded };
  }

  /**
   * The raised codes that reach `list` (`x-telo-raises`): each present raising
   * field's codes reach the lists of the object holding it, every list of each
   * resource that object reaches through a `throwsThrough` slot, and every
   * scope list above those — each list keeping what its own `raises` names. A
   * declaration whose referrers the analysis cannot all see (one an
   * `exports.resources` lists, or one such a declaration reaches) receives
   * every code its lists declare.
   */
  receivedOf(list: CatchList): ReadonlySet<string> {
    if (!this.received) this.received = this.buildReceived();
    return this.received.get(list) ?? NOTHING;
  }

  private buildReceived(): Map<CatchList, Set<string>> {
    const received = new Map<CatchList, Set<string>>();
    const give = (list: CatchList, codes: Iterable<string>) => {
      for (const code of codes) {
        if (!list.raises.has(code)) continue;
        let set = received.get(list);
        if (!set) received.set(list, (set = new Set()));
        set.add(code);
      }
    };
    const scopesAbove = (manifest: ResourceManifest, out: Set<CatchList>, seen = new Set<ResourceManifest>()) => {
      if (seen.has(manifest)) return;
      seen.add(manifest);
      const scope = this.scopeOf.get(manifest);
      if (scope) out.add(scope);
      for (const encloser of this.throughsOf().enclosers.get(manifest) ?? []) scopesAbove(encloser, out, seen);
    };
    for (const manifest of this.allManifests) {
      if (!manifest.kind || isKindDocument(manifest)) continue;
      const definition = this.definitionOf(manifest);
      if (!definition) continue;
      for (const site of raiseSites(this.defs.effectiveSchemaOf(definition), manifest)) {
        const targets = new Set<CatchList>();
        for (const list of this.listsByManifest.get(manifest) ?? []) {
          if (withinHolder(list.ownPath, site.holder)) targets.add(list);
        }
        scopesAbove(manifest, targets);
        for (const edge of this.throughsOf().edges) {
          if (edge.holder !== manifest || !withinHolder(edge.path, site.holder)) continue;
          for (const list of this.listsByManifest.get(edge.target) ?? []) targets.add(list);
          scopesAbove(edge.target, targets);
        }
        for (const list of targets) give(list, site.codes);
      }
    }
    for (const manifest of this.openWorld()) {
      for (const list of this.listsByManifest.get(manifest) ?? []) give(list, list.raises.keys());
    }
    return received;
  }

  /** Every declaration an importer may reach: those an `exports.resources`
   *  lists, and what they enclose through a `throwsThrough` slot. */
  private openWorld(): Set<ResourceManifest> {
    const open = new Set<ResourceManifest>();
    const exported = new Map<string, Set<string>>();
    for (const doc of this.declarations.moduleDocuments()) {
      const names = (doc as { exports?: { resources?: unknown } }).exports?.resources;
      const module = moduleIdentityOfDocument(doc);
      if (!Array.isArray(names) || !module) continue;
      exported.set(module, new Set(names.filter((n): n is string => typeof n === "string" && !n.includes("."))));
    }
    const visit = (manifest: ResourceManifest) => {
      if (open.has(manifest)) return;
      open.add(manifest);
      for (const target of this.throughsOf().enclosed.get(manifest) ?? []) visit(target);
    };
    for (const manifest of this.allManifests) {
      const module = this.moduleOf(manifest);
      const name = manifest.metadata?.name as string | undefined;
      if (module && name && exported.get(module)?.has(name)) visit(manifest);
    }
    return open;
  }

  /** A handler's effective throw union. Prefers the named manifest (so an
   *  `inherit: true` handler exposes its transitive union); falls back to the
   *  kind's own declared codes when no name is given. */
  private handlerUnion(
    handler: unknown,
    origin: RefOrigin,
    scopeResolver: AliasResolver | undefined,
  ): ThrowsUnion {
    const ctx = this.resolveCtx;
    if (isRefSentinel(handler)) {
      const target = resolveRefManifest(handler, ctx, origin);
      return target ? resolveThrowsUnion(target, ctx) : { codes: new Map(), unbounded: false };
    }
    const handlerRef = handlerRefOf(handler);
    if (!handlerRef) return { codes: new Map(), unbounded: false };
    if (handlerRef.name) {
      const resolvedKind = scopeResolver?.resolveKind(handlerRef.kind) ?? ctx.aliases.resolveKind(handlerRef.kind);
      const targetManifest = manifestNames(ctx.allManifests).resolve(
        handlerRef.name,
        origin.module,
        origin.within,
        (m) =>
          m.kind === handlerRef.kind ||
          m.kind === resolvedKind ||
          scopeResolver?.resolveKind(m.kind) === handlerRef.kind ||
          ctx.aliases.resolveKind(m.kind) === handlerRef.kind,
      );
      if (targetManifest) return resolveThrowsUnion(targetManifest, ctx);
    }
    const resolved = scopeResolver?.resolveKind(handlerRef.kind) ?? ctx.aliases.resolveKind(handlerRef.kind);
    const def = ctx.defs.resolve(handlerRef.kind) ?? (resolved ? ctx.defs.resolve(resolved) : undefined);
    const block = def ? throwsBlockOf(def, ctx) : undefined;
    if (!block) return { codes: new Map(), unbounded: false };
    return { codes: declaredCodes(def!, contractsNamedBy(ctx, namedKind(handlerRef.kind, origin))), unbounded: block.passthrough === true || block.inherit === true };
  }

  /** A manifest's definition — a scoped declaration's kind is written in the
   *  alias scope of the module that declared the ENCLOSING resource. */
  definitionOf(manifest: ResourceManifest): ResourceDefinition | undefined {
    return listHolderDefinition(manifest, this.scopedBy.get(manifest)?.owner ?? manifest, this.defs, this.aliases, this.aliasesByModule, this.rootModules);
  }

  private moduleOf(manifest: ResourceManifest): string | undefined {
    return ((this.scopedBy.get(manifest)?.owner ?? manifest).metadata as { module?: string } | undefined)
      ?.module;
  }

  private scopeResolverOf(manifest: ResourceManifest): AliasResolver | undefined {
    return scopeResolverForModule(
      (manifest.metadata as { module?: string } | undefined)?.module,
      this.rootModules,
      this.aliasesByModule,
    );
  }
}

const NOTHING: ReadonlySet<string> = new Set();

/** The definition of a declaration whose catch lists a ladder reads: its kind
 *  read in the alias scope of `anchor`'s module — the enclosing resource's,
 *  for a scoped declaration. */
function listHolderDefinition(
  manifest: ResourceManifest,
  anchor: ResourceManifest,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  rootModules: Set<string>,
): ResourceDefinition | undefined {
  const direct = defs.resolve(manifest.kind);
  if (direct) return direct;
  const scopeResolver = scopeResolverForModule((anchor.metadata as { module?: string } | undefined)?.module, rootModules, aliasesByModule);
  const resolvedKind = scopeResolver?.resolveKind(manifest.kind) ?? aliases.resolveKind(manifest.kind);
  return resolvedKind ? defs.resolve(resolvedKind) : undefined;
}

/** Whether `path` of a resource lies inside an entry of one of its catch
 *  lists, each written at one of `listPaths`. */
function insideCatchEntry(listPaths: readonly string[], path: string): boolean {
  return listPaths.some((listPath) => {
    const prefix = `${listPath}[`;
    if (!path.startsWith(prefix)) return false;
    const close = path.indexOf("]", prefix.length);
    const after = close < 0 ? undefined : path[close + 1];
    return close >= 0 && (after === undefined || after === ".") && Number.isInteger(Number(path.slice(prefix.length, close)));
  });
}

/**
 * Whether `path` of `manifest` — a declaration a ladder would read on its own,
 * not as a member found inside its holder — lies inside an entry of one of its
 * catch lists: what {@link CatchLadder.holdsCatchEntryAt} answers for it, read
 * off the analysis's site reading with no ladder built.
 */
export function holdsOwnCatchEntryAt(
  manifest: ResourceManifest,
  path: string,
  sites: ThrowsSites,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  rootModules: Set<string>,
): boolean {
  if (!manifest.kind || !manifest.metadata?.name || isKindDocument(manifest)) return false;
  const definition = listHolderDefinition(manifest, manifest, defs, aliases, aliasesByModule, rootModules);
  return !!definition && insideCatchEntry(sites.of(manifest, definition).catches.map((list) => list.path), path);
}

/** What `x-telo-catches-for` reads: the sibling naming the handler whose
 *  failures the list renders — what it reaches, and what the call through it
 *  writes — or, for the empty string, everything the resource drives. */
export const catchesForReads: ReadReporter = ({ node, at, schema }) => {
  const slot = readCatchesFor(node)?.slot;
  if (slot === undefined) return [];
  if (slot === "") return [{ kind: "reference", keys: [], transitive: true, reads: drivenReads }];
  const keys = fieldPlace(enclosingKeys(at), slot);
  if (!keys) return [];
  return [
    { kind: "reference", keys, transitive: true, reads: drivenReads },
    ...argumentPlacesAt(schema, keys).map((place) => ({ kind: "value" as const, keys: place })),
  ];
};

/** What `x-telo-outcome-list` reads: a catch list answers for what the
 *  resource drives. */
export const outcomeListReads: ReadReporter = () => [{ kind: "reference", keys: [], transitive: true, reads: drivenReads }];

/** The data an ambient code's built-in entry declares (`sdk/error-codes/`). */
function ambientErrorData(code: string): Record<string, any> | undefined {
  if (!(AMBIENT_CONTRACT_ERROR_CODES as readonly string[]).includes(code)) return undefined;
  return builtinErrorCode(code)?.data as Record<string, any> | undefined;
}
