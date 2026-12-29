/**
 * How a builder on the CEL judging path reads OTHER declarations: by request,
 * never by scanning a list.
 *
 * Two request forms, and nothing else:
 *  - **by name** — what a name names, under the scoped rule
 *    (`ScopedNameResolver`): `names`;
 *  - **named enumeration** — one method per set a builder needs whole, named
 *    for what is asked (`kindDocuments()`, `published()`, `referrersOf(m)`, …).
 *
 * The analysis of one configuration, the editor and the kernel answer every
 * request from their full list ({@link listRequests}). A per-key environment
 * answers from what its key covers, and refuses what no class covers — which a
 * builder handed a list could never tell it: a list missing a declaration
 * answers a scan quietly, over a subset.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { EntryCall } from "./entry-call.js";
import type { NamedShapeLookup } from "./eval-paths.js";
import { isKindDocument } from "./kind-declaration.js";
import { isModuleKind } from "./module-kinds.js";
import { manifestNames, type ScopedNameResolver } from "./scoped-name-resolver.js";
import { pathText } from "./template-expansion.js";

/** The by-name form: the scoped rule over the declarations of a set. */
export type NameRequests = Pick<
  ScopedNameResolver<ResourceManifest>,
  "resolve" | "locate" | "scopeMember" | "declarationsOf" | "inModule"
>;

/** One slot referencing a declaration: the declaration holding it and the
 *  slot's concrete path. */
export interface ReferringSlot {
  readonly manifest: ResourceManifest;
  readonly path: string;
}

/** The declaration a body entry belongs to, as a message names it: a
 *  consumer, or a view one template further out. */
export interface EntryHolder {
  readonly manifest: ResourceManifest;
  /** The entry it is a view of. */
  readonly entry?: Pick<ForwardEntry, "entryKind" | "entryName">;
  /** Written inline, under no name its author gave it. */
  readonly inline?: true;
}

/** The body entry a forward view stands for, and the consumer it was built
 *  for, as a message names it. */
export interface ForwardEntry {
  /** The entry's kind as the consumer's file spells it. */
  readonly entryKind: string;
  readonly entryName: string;
  /** The declaration its findings are reported at. */
  readonly consumer: ResourceManifest;
  /** The declaration whose body holds the entry. */
  readonly holder: EntryHolder;
  /** The call handing it what its holder was called with; absent for an entry
   *  its holder is not called through. */
  readonly call?: EntryCall;
  /** Whether anything ever calls it ({@link reachesCall}). */
  called(): boolean;
  /** Whether a dependency's body wrote what the view holds at `path`. */
  dependencyWrote(path: string): boolean;
  /** Whether the entry stands in the body, or the `base:` mapping, of `definition`. */
  standsIn(definition: ResourceManifest): boolean;
}

export interface DeclarationRequests {
  /** By name. */
  readonly names: NameRequests;
  /** The kind documents (`Telo.Definition`, `Telo.Abstract`, need types). */
  kindDocuments(): readonly ResourceManifest[];
  /** The module documents (`Telo.Application`, `Telo.Library`). */
  moduleDocuments(): readonly ResourceManifest[];
  /** Every declaration a `resources` record and the observed-state index may
   *  list — each builder keeps those its own rule admits. */
  published(): readonly ResourceManifest[];
  /** Every declaration a module call may reach, and the imports a call reaches
   *  an exported function through. */
  callables(): readonly ResourceManifest[];
  /** Every declaration a catch ladder reads: a catch list, what it encloses,
   *  and what that throws. */
  catchScope(): readonly ResourceManifest[];
  /** The slots referencing `m`. */
  referrersOf(m: ResourceManifest): readonly ReferringSlot[];
  /** Every declaration of `module` — top-level, extracted inline and scope
   *  members alike — never a kind document, a module document, an import or
   *  an analysis-only view. */
  declaredInModule(module: string): readonly ResourceManifest[];
  /** The declaration `m` was drawn out of, at the slot holding it — for one
   *  written inline; absent, none is answered. */
  writtenIn?(m: ResourceManifest): ReferringSlot | undefined;
  /** The body entry `m` is a forward view of; absent, none is answered. */
  forwardEntryOf?(m: ResourceManifest): ForwardEntry | undefined;
  /** Where the declaration a forward view was built from writes the value at
   *  `path` of `m` — the view, or a declaration drawn out of it — at the
   *  reference for one read across it; none for a value the body wrote, or one
   *  forwarded with `m` whole. Absent, none is answered. */
  forwardedFrom?(m: ResourceManifest, path: string): ReferringSlot | undefined;
  /** Whether the content of a declaration `published()` lists is answered —
   *  absent, every one's is. A `resources` record lists one whose content is
   *  not under a type that holds no member. */
  holdsContentOf?(m: ResourceManifest): boolean;
  /** A named shape's folded schema by its canonical `telo:<module>/<Type>` id,
   *  for a shape no declaration of the set carries — a host holding the shapes
   *  an analysis registered (the kernel, past load). Absent, none. */
  readonly shapes?: NamedShapeLookup;
  /** The shape a declaration of the set writing no `schema` stands for — a
   *  derived named shape, its kind's schema root synthesizing — by its
   *  canonical id: the shapes an analysis registered as derived. Absent, none. */
  readonly derivedShapes?: NamedShapeLookup;
  /** The shape a declaration of the set writing no `schema` stands for, read
   *  off the declaration itself where {@link derivedShapes} registered none —
   *  one a template body places, which only the environment judging its view
   *  holds. Absent, none. */
  readonly derivedShapeOf?: (declaration: Record<string, any>) => Record<string, any> | undefined;
}

/** What the full-list requests need beside the list. */
export interface ListRequestOptions {
  /** The slots referencing a declaration; absent, none. */
  readonly referrersOf?: (m: ResourceManifest) => readonly ReferringSlot[];
  /** The shapes answered beside the list; absent, none. */
  readonly shapes?: NamedShapeLookup;
  /** The derived shapes answered beside the list; absent, none. */
  readonly derivedShapes?: NamedShapeLookup;
  /** What reads a derived shape off a declaration of the list, given these
   *  requests (`DeclarationRequests.derivedShapeOf`); absent, none. */
  readonly derivedShapeReader?: (requests: DeclarationRequests) => (declaration: Record<string, any>) => Record<string, any> | undefined;
  /** Whether a declaration of the list is an analysis-only view, which
   *  `declaredInModule` leaves out; absent, none is. */
  readonly analysisOnly?: (m: ResourceManifest) => boolean;
  /** The body entry a declaration of the list is a forward view of; absent,
   *  none is. */
  readonly forwardEntryOf?: (m: ResourceManifest) => ForwardEntry | undefined;
  /** Where a consumer wrote a value a forward view of the list holds; absent,
   *  none is answered. */
  readonly forwardedFrom?: DeclarationRequests["forwardedFrom"];
}

/** Whether `m` is a declaration of its module `declaredInModule` lists, as
 *  opposed to a document that declares no instance. */
export function isModuleInstanceDeclaration(m: ResourceManifest): boolean {
  if (typeof m.kind !== "string" || typeof m.metadata?.name !== "string") return false;
  return !isKindDocument(m) && !isModuleKind(m.kind) && m.kind !== "Telo.Import";
}

const NO_REFERRERS = (): readonly ReferringSlot[] => [];

/** The declaration of a list `m` was drawn out of, by the origin extraction
 *  stamps — never a step's dispatch target, identified by its name. */
function writtenInList(names: NameRequests, m: ResourceManifest): ReferringSlot | undefined {
  const origin = (m.metadata as { xTeloOrigin?: { parentKind?: string; parentName?: string; keysFromParent?: readonly (string | number)[]; stepTarget?: true } } | undefined)
    ?.xTeloOrigin;
  if (!origin?.parentName || !origin.keysFromParent || origin.stepTarget) return undefined;
  const module = (m.metadata as { module?: string } | undefined)?.module;
  const parent = names.resolve(origin.parentName, module, undefined, (d) => d.kind === origin.parentKind);
  return parent ? { manifest: parent, path: pathText(origin.keysFromParent) } : undefined;
}

const memo = new WeakMap<readonly ResourceManifest[], DeclarationRequests>();
const derivedMemo = new WeakMap<readonly ResourceManifest[], WeakMap<NamedShapeLookup, DeclarationRequests>>();

/**
 * Every request answered from `manifests`, read as it stands when asked — a
 * list a pass grows (scope members, forward views) answers with what it holds
 * then. One object per list, so whatever is memoized per request object holds
 * for every reader of the list.
 */
export function listRequests(
  manifests: readonly ResourceManifest[],
  options: ListRequestOptions = {},
): DeclarationRequests {
  const memoized = !options.referrersOf && !options.shapes && !options.analysisOnly && !options.derivedShapeReader;
  if (memoized) {
    const known = options.derivedShapes
      ? derivedMemo.get(manifests)?.get(options.derivedShapes)
      : memo.get(manifests);
    if (known) return known;
  }
  const filtered = (keep: (m: ResourceManifest) => boolean) => {
    let size = -1;
    let out: ResourceManifest[] = [];
    return (): readonly ResourceManifest[] => {
      if (size !== manifests.length) {
        size = manifests.length;
        out = manifests.filter(keep);
      }
      return out;
    };
  };
  let byModuleSize = -1;
  let byModule = new Map<string, ResourceManifest[]>();
  const { derivedShapeReader } = options;
  let derivedOf: ((declaration: Record<string, any>) => Record<string, any> | undefined) | undefined;
  const requests: DeclarationRequests = {
    get names() {
      return manifestNames(manifests);
    },
    kindDocuments: filtered((m) => isKindDocument(m)),
    moduleDocuments: filtered((m) => isModuleKind(m.kind as string | undefined)),
    published: () => manifests,
    callables: () => manifests,
    catchScope: () => manifests,
    referrersOf: options.referrersOf ?? NO_REFERRERS,
    writtenIn: (m) => writtenInList(manifestNames(manifests), m),
    ...(options.forwardEntryOf ? { forwardEntryOf: options.forwardEntryOf } : {}),
    ...(options.forwardedFrom ? { forwardedFrom: options.forwardedFrom } : {}),
    declaredInModule: (module) => {
      if (byModuleSize !== manifests.length) {
        byModuleSize = manifests.length;
        byModule = new Map();
        for (const m of manifests) {
          if (!isModuleInstanceDeclaration(m) || options.analysisOnly?.(m)) continue;
          const owner = (m.metadata as { module?: unknown }).module;
          if (typeof owner !== "string") continue;
          const list = byModule.get(owner);
          if (list) list.push(m);
          else byModule.set(owner, [m]);
        }
      }
      return byModule.get(module) ?? [];
    },
    ...(options.shapes ? { shapes: options.shapes } : {}),
    ...(options.derivedShapes ? { derivedShapes: options.derivedShapes } : {}),
    ...(derivedShapeReader ? { derivedShapeOf: (declaration) => (derivedOf ??= derivedShapeReader(requests))(declaration) } : {}),
  };
  if (memoized && options.derivedShapes) {
    let byLookup = derivedMemo.get(manifests);
    if (!byLookup) derivedMemo.set(manifests, (byLookup = new WeakMap()));
    byLookup.set(options.derivedShapes, requests);
  } else if (memoized) memo.set(manifests, requests);
  return requests;
}
