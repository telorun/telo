/**
 * CEL typing and a declaration's own schema checks judged once per site and
 * key, over every configuration at once.
 *
 * A SITE is one expression as written. Its FOOTPRINT is its branch path (the
 * option of every choice on the way to it, fixed per site) plus every READ it
 * makes: the member chains of its parsed tree, its module calls, and what the
 * annotations covering it read (`annotation-reads.ts`). A KEY is one class per
 * read — what the read yields:
 *  - an input: its decided value (and presence), the condition of the class the
 *    cube of the dimensions deciding it;
 *  - a step result: the type the producing expression's key yields, the
 *    condition the OR of the producer keys yielding it; any other step, its
 *    content;
 *  - a declaration, region or reference: its projected content and presence,
 *    the condition the options taken inside it — a declaration read by name (a
 *    `resources.<name>` read, a module call) only as its identity and the
 *    places its reading is typed from, never whole;
 *  - whether any declaration reports observed state (a site typed through the
 *    observed-state context, or reading observed state): the condition every
 *    declaration that may report holding as it does at the witness.
 * A key's condition is the site's own condition AND each class's.
 *
 * The WITNESS LOOP judges each site once per distinct key: the remaining
 * condition R starts as the site's; its first assignment w is a witness; the
 * key and its condition are read at w; the unchanged check runs in the key's
 * own environment (the DOOR, `judgeKey`), built from what the key's classes
 * cover at w; and R loses the key's condition, until nothing remains. Sites are
 * solved in the order of their step reads, so a producer's keys are known
 * before a reader's classes are read; a group reading each other's steps reads
 * them by content. Every key some configuration holds is judged for the
 * configurations kept (`universe`, the care set): its condition holds only
 * there, and its door holds fixed what none of them varies. A site inside a
 * branch no configuration takes has one key, witnessed at the configuration
 * reaching its choice with the branch forced, under the condition FALSE; a
 * site outside the branch's reach its keys read gets a WHOLE-CARE key there,
 * judged for the whole space, read for its facts alone and shared by key text
 * among whole-care keys alone — never a key judged for the kept configurations,
 * whose door holds fixed what the witness may vary.
 *
 * Every class says what it COVERS (`KeyCoverage`): the door answers a request
 * only from what the key covers, and refuses the rest.
 *
 * A key judges its site on its REGION (`CelRegion`), never its declaration
 * whole: the site, the places its annotations and contracts read beyond it,
 * the step objects it reads, `inputType` and the names declared in the scopes
 * on the way — each member its identity, its content only as the places a
 * class reads in it. A read
 * step whose tagged value another group's key types — a forward included — is
 * carved, its stand-in carrying that key's fact (the recorded type and the
 * forwarded schema, which a reader's key takes as one class); a held value
 * reaches no further steps. The `steps` record is closed over the names the
 * key covers. A kind document's sites, a template body's and those of a
 * declaration holding an inline declaration or scope member that forwards are
 * judged on the declaration whole.
 *
 * A forward view's expression is a site of the view, keyed and judged on the
 * view's regions as any declaration's, its id the place the consumer wrote it
 * at; the consumer's own site there holds only where no view built from it
 * holds the expression. One written place may so be several sites, their
 * keys merged per place where several hold together.
 *
 * A declaration's own schema checks are solved the same way, per SITE of
 * `own-check-sites.ts` — a declaration, or a region a choice in it is cut out
 * by: a key is the region's content as the witness projects it (its cut
 * regions aside), the named shapes its kinds' schemas reach, the inputs its
 * expressions read, and what every annotation in it reads; a template
 * definition whose body is lifted is a root and one site per body unit, a
 * unit's key adding what it holds as the witness decides the body, and a run
 * reports none of a unit's findings, which its keys report. Every key's
 * findings are emitted once, where the key holds (`emissions`), into the
 * analysis's one finishing step.
 *
 * Nothing here type-checks: the door judges a site with the checks as they are.
 *
 * Browser-safe.
 */
import { readSourcesOf } from "./cel-access-chains.js";
import { delegatedEnvironmentOf, evalAnnotationOf } from "./eval-paths.js";
import { resolveSchemaReference, schemaReferenceParts } from "./schema-reference.js";
import { childNodes, type CelNode, type CelType } from "@telorun/cel";
import type { ResourceManifest } from "@telorun/sdk";
import { canonicalTypeSchemaId, parseCanonicalTypeSchemaId, schemaPattern } from "@telorun/sdk";
import {
    expansionTagLabel,
  extractAccessChains,
  INDEX_SEGMENT,
  isRefSentinel,
  isTaggedSentinel,
  moduleCallOf,
} from "@telorun/templating";
import { readReporterOf } from "./annotation-reads.js";
import { celSiteName } from "./cel-site-name.js";
import { observingKeyCosts, reportKeyCost, startAnalysisStage } from "./cel-site-judgements.js";
import { countNodes, regionExtent } from "./key-parts.js";
import { STEP_GUARD_FIELDS, STEP_GUARDED_BRANCHES } from "./step-guards.js";
import { parseCelSource } from "./cel-environment.js";
import { narrowedChainOf } from "./narrowed-literals.js";
import { stepNamesReadBy, stepRecordBodies, stepRecordNames } from "./cel-scope.js";
import { entryCallClass } from "./entry-call.js";
import { contractReads } from "./invocation-contract.js";
import { doorCare, invariantDeclarations, narrowingAt, type CutPointHolder } from "./key-door.js";
import type { ChoiceReading } from "./choice-reading.js";
import type { ReadBlock } from "./decision-reads.js";
import {
  isAlternatives,
  takenAt,
  type AlternativeOption,
  type Alternatives,
  type ChoiceStep,
  type ConditionedDeclaration,
  type ConditionedExpansion,
  type ConditionedView,
  type ViewPlace,
  witnessDecider,
  type Forcing,
  World,
  worldText,
  type DeadBranchWorld,
  viewChainOf,
} from "./conditioned-expansion.js";
import { assignmentKey, type Assignment } from "./configuration-dimensions.js";
import type { ConditionedNameIndex } from "./conditioned-name-index.js";
import { isKindDocument } from "./kind-declaration.js";
import { isKindExample } from "./kind-example.js";
import { isModuleKind } from "./module-kinds.js";
import { isModuleInstanceDeclaration } from "./declaration-requests.js";
import { isOptionalResourceInput } from "./resource-input.js";
import { observedStateRead } from "./validate-observed-state.js";
import { carvedWhere, isExtractedWhere, ownSitesOf, siteIdAt, type OwnSite, type OwnSiteSchemas } from "./own-check-sites.js";
import type { CarveSummary } from "./schema-findings-judge.js";
import {
  carveDecisionText,
  fillText,
  isLiteralCarveText,
  withFill,
  type BoundaryFill,
  type CarveFindingText,
  type CarveTextReading,
  type CarveTextResolver,
  type SchemaCarveSummary,
} from "./schema-carve.js";
import { splitByReads } from "./world-reader.js";
import type { UnionOutcome } from "./union-outcome.js";
import { valueDerivedSlot } from "./value-derived-contract.js";
import { callableInstanceFields } from "./callable-signature.js";
import { CARVED_PLACE } from "./carved-place.js";
import { keysText, placeByProjectedKeys, placeByUnionKeys, regionSkeleton, scopePlacesOf } from "./region-part.js";
import { isAtOrAbove, relationSiteId, type RelationReads, type RelationTarget } from "./relation-sites.js";
import { referredIdentity } from "./referred-identity.js";
import { formatPath, linksWhere, upstreamPathOf } from "./template-forward.js";
import { forwardsDeclaration, type CarryingView, type ReferringPlace, type UnionReferrers } from "./forward-view-referrers.js";
import { FALSE, TRUE, type Condition } from "./presence-condition.js";
import type { NamedShapeReader, ShapeClass, ShapeInstance } from "./named-shape-reader.js";
import type { WorldReader } from "./world-reader.js";
import { schemaBoundaries, type SchemaBoundary } from "./schema-boundaries.js";
import {
  deferredPairsOf,
  resolvedConflicts,
  type BoundaryFills,
  type BoundaryLeaf,
  type BoundaryPreparation,
  type LeafResolution,
  type MetBoundary,
  type PairReading,
  type SubVerdictEntry,
} from "./comparison-boundaries.js";
import { mergedFill, placeSegments, projectedFill, readsNothing, relocatedFill, relocatedReading, type FillReading } from "./fill-reading.js";
import type { CompatJudgement, DeferredPair, PairSide } from "./schema-compat.js";
import { READS_IDENTITY, readsThroughShapes, type ReadKeys, type ReadPlace, type Referent, type ReferentPlace, type ReferentReads, type ReferrerReads } from "./read-place.js";
import type { ScopeSite } from "./scope-address.js";
import { FactIdentities, producerFact, type StepFact } from "./step-result-inference.js";
import { parseKeys, pathText, TEMPLATE_BODY_FIELDS } from "./template-expansion.js";
import { templateBodyReference, type TemplateBodyTarget } from "./template-body-lookup.js";
import type { BodyDeadBranch, BodyUnitDeadBranch, TemplateBodySite, TemplateBodyUnit } from "./template-body-sites.js";
import { namedDependencies, refNamesIn, unitsDeclaring } from "./lifted-body-findings.js";
import type { AnalysisDiagnostic, DiagnosticData } from "./types.js";

type Keys = readonly (string | number)[];

/** The roots a template body reads alike wherever in it a site stands: every
 *  other one may be given, or withheld, by what holds the entry it is in. */
const GIVEN_BY_THE_DEFINITION: ReadonlySet<string> = new Set(["self", "variables", "secrets", "needs", "resources", "ports", "module", "clock"]);

/** What a key's verdict holds fixed: boundary shapes, input dimensions, and
 *  the declarations it read beyond its classes. */
interface KeyCellSplit {
  readonly shapes: readonly string[];
  readonly inputs: readonly string[];
  readonly beyond: readonly ConditionedDeclaration[];
}

/** What one judgement of a site found: its findings at their written place,
 *  and the CEL facts of each occurrence, in walk order. */
export interface CelSiteVerdict {
  readonly diagnostics: readonly AnalysisDiagnostic[];
  /** Those made where nothing at the witness places the resource: faults of it
   *  only where no configuration places it. */
  readonly unplaced?: readonly AnalysisDiagnostic[];
  readonly facts: readonly CelOccurrenceFacts[];
  /** The boundary shapes whose classes differ at a node the verdict read, in
   *  the order first read: the key holds the verdict only where each takes the
   *  class the witness does. */
  readonly split?: readonly string[];
  /** The configuration dimensions deciding a module input the verdict read
   *  differently between their values, in the order first read: the key holds
   *  the verdict only where each takes the witness's value. */
  readonly splitInputs?: readonly string[];
  /** The declarations and forward views the judgement read that no class of
   *  its key covers (`holdingBeyond`): the key holds the verdict only where
   *  each is what it is at the witness. */
  readonly beyond?: readonly ConditionedDeclaration[];
}

/** What one occurrence of a site was typed as. */
export interface CelOccurrenceFacts {
  /** Where a run meets the occurrence: its position in the layout of forward
   *  views the door judging it built (`[0, view]` for a view's own, `[1, view,
   *  drawn]` for one its slots drew out), empty outside every view. */
  readonly layout: readonly number[];
  readonly source: string;
  readonly type?: string;
  /** The type itself, beside its text `type`. */
  readonly checkedType?: CelType;
  readonly literal?: string;
  readonly produced?: Record<string, any>;
  readonly origins?: unknown;
  /** Whether the expression reads a value that varies with time (`clock-root.ts`). */
  readonly timeVarying?: true;
  /** Per referrer typing, when the site was judged under several. */
  readonly variants?: ReadonlyArray<{
    readonly type?: string;
    readonly checkedType?: CelType;
    readonly literal?: string;
    readonly produced?: Record<string, any>;
    readonly origins?: unknown;
    readonly label?: string;
  }>;
}

/** Why a class holds the declarations of a name whole: a named shape, whose
 *  whole is the schema read (`shape`) — the one whole hold by name that holds
 *  no more than its reader reads, given only when every declaration of the
 *  name is one, whatever reached it. */
export type WholeNameReader = "shape";

/** What a key's classes cover: everything its door may answer beyond the
 *  site's own declaration and the declarations no configuration varies. */
export interface KeyCoverage {
  /** Every declaration of each name, present or absent, with its content. */
  readonly names: ReadonlySet<string>;
  /** Of {@link names}, the readers holding each name whole. */
  readonly wholeReads: ReadonlyMap<string, ReadonlySet<WholeNameReader>>;
  /** Every declaration of each name, present or absent, held as the places
   *  its reader reads in it ({@link parts}) — a CEL `resources.<name>` read's,
   *  a module call's, an annotation's reference or referrers read's — never
   *  whole. */
  readonly named: ReadonlySet<string>;
  /** What a reference to each name resolves to. */
  readonly outcomes: ReadonlySet<string>;
  /** Each declaration a reference resolves to whose regions the key reads,
   *  by the union paths of those regions at the key's witness: all the key
   *  holds of it — never the declaration whole. */
  readonly parts: ReadonlyMap<ConditionedDeclaration, readonly Keys[]>;
  /** The declarations referencing each name. */
  readonly referrers: ReadonlySet<string>;
  /** Which declarations there are. */
  readonly presence: boolean;
  /** Whether any declaration reports observed state, when the key holds it. */
  readonly observed?: boolean;
  /** The named shapes a walk passes only on the way to the key's anchor, each
   *  read as the class the key holds of it and never held as a declaration:
   *  no request by name answers one. */
  readonly ways?: ReadonlySet<string>;
}

/** One key to judge: the site, where the key is read, and what it covers. */
export interface KeyRequest {
  readonly site: string;
  readonly key: string;
  readonly declaration: ConditionedDeclaration;
  readonly witness: World;
  readonly coverage: KeyCoverage;
  /** The region of its declaration the key judges the site on, read at the
   *  witness judging it; absent, the declaration whole (a kind document's
   *  site, or one of a declaration holding nested forwards). */
  readonly region?: (witness: World) => CelRegion;
}

/** The site an empty key's environment names: it judges no one site. */
export const EMPTY_KEY_SITE = "(the empty key)";

/** The CEL sites the empty key judges: every one some configuration takes, of
 *  a declaration rather than a forward view, in a space where nothing varies. */
export interface EmptyKeyRequest {
  readonly sites: readonly { readonly id: string; readonly declaration: ConditionedDeclaration }[];
  readonly witness: World;
  /** Whether any declaration reports observed state at the witness. */
  readonly observed: boolean;
}

/** Sites of one declaration, of one template body or of the forward
 *  views one declaration consumes, whose keys hold in the same configurations: judged in one environment
 *  over what those keys cover together. */
export interface SharedKeyRequest {
  readonly sites: readonly string[];
  readonly key: string;
  readonly declaration: ConditionedDeclaration;
  /** The views holding the sites, where they are a consumer's. */
  readonly views?: ReadonlySet<ConditionedDeclaration>;
  readonly witness: World;
  readonly coverage: KeyCoverage;
}

/** Relation sites of one declaration, of one template body or of one consumer's
 *  forward views, whose keys hold in the same configurations: each judged in
 *  its declaration whole, over what those keys cover together. */
export interface SharedRelationKeyRequest {
  readonly sites: readonly { readonly site: RelationSite; readonly reads: RelationReads }[];
  readonly witness: World;
  readonly coverage: KeyCoverage;
  /** What the CEL site `site` of `declaration` was typed as, occurrence by occurrence. */
  readonly celFactsAt: (site: string, declaration: ConditionedDeclaration) => readonly CelOccurrenceFacts[] | undefined;
}

/** The relation sites the empty key judges, each in its declaration whole. */
export interface EmptyRelationKeyRequest {
  readonly sites: readonly RelationSite[];
  readonly witness: World;
  /** What the CEL site `site` of `declaration` was typed as, occurrence by occurrence. */
  readonly celFactsAt: (site: string, declaration: ConditionedDeclaration) => readonly CelOccurrenceFacts[] | undefined;
}

/** The declarations whose own checks the empty key judges, each whole with
 *  every site its findings are attributed among. */
export interface EmptyOwnKeyRequest {
  readonly declarations: readonly { readonly declaration: ConditionedDeclaration; readonly sites: readonly OwnSite[] }[];
  readonly witness: World;
}

/** One key of a declaration's own-check site to judge. */
export interface OwnKeyRequest {
  readonly site: OwnSite;
  readonly key: string;
  readonly witness: World;
  readonly coverage: KeyCoverage;
  /** Every site of the declaration: what a finding is attributed among. */
  readonly sites: readonly OwnSite[];
  /** The places of the declaration a schema key reads beyond its site's
   *  region, by their projected keys: what its region is judged with. */
  readonly reads: readonly Keys[];
  /** A site at or beneath a union: how its unions are decided. */
  readonly union?: OwnUnionRequest;
  /** The schema carves the judgement reads, each with the summary it answers
   *  at its data position (`schema-carve.ts`). */
  readonly carves?: readonly OwnCarveRead[];
  /** Each boundary's fill, written where the walk filling the site's
   *  declaration's defaults reaches its stand-in. */
  readonly fills?: BoundaryFills;
  /** The site's declaration judged whole, as the plain driver judges it:
   *  every site's findings kept, each carrying the site holding it
   *  (`ownSite`). */
  readonly whole?: true;
  /** A sub-verdict: the value at `at` judged against class `index` of the
   *  named shape `shape`, through the reference `ref`, every other shape some
   *  configuration varies read as its stand-in; only what is found at or
   *  beneath `at` is kept. */
  readonly focus?: {
    readonly shape: string;
    readonly ref: string;
    readonly index: number;
    readonly at: Keys;
    /** The shapes held with it — itself — as the witness holds it. */
    readonly held: readonly string[];
    /** The carves its key holds by their text: none, since a carve's class is
     *  its decision alone. */
    readonly textParts?: number;
    /** What its holder filled at `at` before reaching the boundary: written
     *  first, so the value is as the validator holds it there. */
    readonly prefill?: BoundaryFill;
    /** Only the boundaries its filled value reaches are asked for. */
    readonly discover?: boolean;
    /** Its read-set's door, by union keys: the value at `at` — absent where
     *  the declaration writes nothing there — the way to it an address only,
     *  each place `carved` standing as its marker; with the places `reads`
     *  names beside it. Without it, its site's region. */
    readonly door?: { readonly root?: Keys; readonly carved: readonly Keys[] };
  };
}

/** A boundary the walk filling a declaration's defaults reached: its carve,
 *  its data position, what the walk filled there before, and what the schema
 *  holding it reads of its fill. */
export interface OwnReached {
  readonly carve: string;
  readonly at: string;
  readonly prefill: BoundaryFill;
  readonly reading: FillReading;
}

/** A schema carve a judgement reads: the shape and pointer its reference
 *  names, the data position it applies at, and its summary there. */
export interface OwnCarveRead {
  readonly id: string;
  readonly pointer: string;
  readonly at: Keys;
  readonly summary: SchemaCarveSummary;
}

/** What one judgement of an own-check site found: its findings at their
 *  written place, each carrying `data.ownOrigin`, the written place of the
 *  declaration it was judged on. */
export interface OwnVerdict {
  readonly diagnostics: readonly AnalysisDiagnostic[];
  /** The written place of every declaration judged, found or not. */
  readonly origins: readonly string[];
  /** A site at or beneath a union: the outcome of each union at its root, by
   *  signature (a final key), or what it gives each branch of the unions
   *  above it, by slot (a contribution key). */
  readonly unions?: {
    readonly outcomes: Readonly<Record<string, UnionOutcome>>;
    readonly contributions: Readonly<Record<string, CarveSummary>>;
  };
  /** The schema carves it read: each whose findings an enclosing keyword
   *  reported (`JSON.stringify([carve, place])`), and a sub-verdict's summary
   *  at its position. */
  readonly carves?: {
    readonly passed: readonly string[];
    readonly summary?: SchemaCarveSummary;
    /** Each finding it reports phrased over carves' texts. */
    readonly textReads: readonly CarveTextReading[];
  };
  /** Each boundary the site's declaration's filling walk reached. */
  readonly reached?: readonly OwnReached[];
  /** A sub-verdict's: what its class fills on the value at its position, the
   *  fills written beneath it included. */
  readonly fill?: BoundaryFill;
  /** The declarations and forward views the judgement read that no class of
   *  its key covers ({@link CelSiteVerdict.beyond}). */
  readonly beyond?: readonly ConditionedDeclaration[];
  /** What the site's declaration's filling walk filled, each place from its
   *  root: where it meets boundaries its value as written does not. */
  readonly filled?: BoundaryFill;
}

/**
 * How a schema key of a site at or beneath a union is judged. A CONTRIBUTION
 * key finds what the site gives each branch of the unions above it; a FINAL
 * key, its findings, every union above decided as that union's site selected.
 * A union at the site's root reads each carved site by its contribution.
 */
export interface OwnUnionRequest {
  readonly mode: "contribution" | "final";
  /** The union sites above, nearest first, with — in a final key — the
   *  outcome each union at their root selected, by signature. */
  readonly ancestors: readonly {
    readonly site: string;
    readonly unionKeys: Keys;
    readonly outcomes?: Readonly<Record<string, UnionOutcome>>;
  }[];
  /** A union at the site's root: what each carved site gives each branch,
   *  by its union path's text and slot. */
  readonly root?: ReadonlyMap<string, Readonly<Record<string, CarveSummary>>>;
}

export interface CelSiteSolveInput {
  readonly union: ConditionedExpansion;
  /** Name resolution over the union, built once per analysis. */
  readonly names: ConditionedNameIndex;
  /** The configurations analysed, as one condition. */
  readonly universe: Condition;
  readonly choices: ChoiceReading;
  /** The names a CEL call's receiver may be in `manifest`'s module. */
  readonly moduleNamesOf: (manifest: ResourceManifest) => ReadonlySet<string>;
  /** What a call `qualified`, written in `caller`, reads of its callee beyond
   *  its signature at `wit` — the resolution's class, the decision of its
   *  flags and, where it is non-deterministic, the chain a message names — as
   *  a text and the condition it holds in. */
  readonly callClass: (caller: ResourceManifest, qualified: string, wit: World) => { readonly text: string; readonly condition: Condition };
  /** The fields a declaration of `holder`'s kind declares a scope at. */
  readonly scopeFieldsOf: (holder: { readonly kind: unknown; readonly metadata: unknown }) => readonly string[];
  /** The effective author schema of `declaration`'s kind, read in the module
   *  `within` was written in. */
  readonly schemaOf: (declaration: Record<string, any>, within: ResourceManifest) => Record<string, any> | undefined;
  /** The definition `declaration`'s kind resolves to, read in the module
   *  `within` was written in. */
  readonly definitionOf: (declaration: Record<string, any>, within: ResourceManifest) => Record<string, any> | undefined;
  /** The document declaring the projection of a kind `definitionOf` answered,
   *  nearest along `extends` (the registry's effective-kind answer). */
  readonly projectionDeclarerOf: (definition: Record<string, any> | undefined) => Record<string, any> | undefined;
  /** What the evaluation environment of a canonical name puts in scope. */
  readonly environmentContextOf: (environment: string) => Readonly<Record<string, unknown>> | undefined;
  /** A named shape, by its `$ref`, as `witness` holds it. */
  readonly shapeOf: (ref: string, witness: World) => Record<string, any> | undefined;
  /** The name of the declaration a named shape's `$ref` names, when one does. */
  readonly shapeNameOf: (ref: string) => string | undefined;
  /** The one reader of the named shapes, where any is declared. */
  readonly namedShapes?: NamedShapeReader;
  /** The module instance a shape at canonical `id` is read in from `within`. */
  readonly shapeInstanceOf: (id: string, within: ResourceManifest) => ShapeInstance;
  /** Whether `declaration` is a named shape: its whole is the schema a read of
   *  it reads. */
  readonly isNamedShape: (declaration: ResourceManifest) => boolean;
  /** The module an import alias names, read in `within`'s module. */
  readonly moduleForAlias: (alias: string, within: ResourceManifest) => string | undefined;
  /** The `direction` contract the kind of `declaration` declares, resolved
   *  along `extends`, read in the module `within` was written in. */
  readonly kindContractOf: (
    declaration: Record<string, any>,
    within: ResourceManifest,
    direction: "inputType" | "outputType",
  ) => unknown;
  /** The scope a name written at `unionKeys` of `declaration` reads in at
   *  `witness` — a `with:` region's, or the module's (undefined). */
  readonly scopeAt: (
    declaration: ConditionedDeclaration,
    unionKeys: readonly (string | number)[],
    witness: World,
  ) => ScopeSite | undefined;
  /** Whether a declaration of `kind`, read in the module `within` was written
   *  in, may report observed state — a kind with a `status:` or a need type,
   *  or one whose template body may stand one up. */
  readonly mayReportObservedState: (kind: string, within: ResourceManifest) => boolean;
  /** Whether a forward view's place, at union keys, holds a value its upstream
   *  evaluated before forwarding it — so the view holds no expression there. */
  readonly evaluatedBeforeForward: (view: ConditionedView, place: ViewPlace) => boolean;
  /** Whether any of `declarations`, projected at `witness` and normalized as
   *  an analysis normalizes them, reports observed state. */
  readonly reportsObservedState: (declarations: readonly ConditionedDeclaration[], witness: World) => boolean;
  /** Every template body's CEL sites, read once off its lifted reading. */
  readonly bodySites: readonly TemplateBodySite[];
  /** Every lifted template body's units, by its definition as written: the
   *  own-check sites it is cut into. */
  readonly bodyUnits: ReadonlyMap<ResourceManifest, readonly TemplateBodyUnit[]>;
  /** Judge one key in its own environment. */
  readonly judgeKey: (request: KeyRequest) => CelSiteVerdict;
  /** Judge the empty key: every site of `request` in one environment, each
   *  verdict by its site's id. */
  readonly judgeEmptyKey?: (request: EmptyKeyRequest) => ReadonlyMap<string, CelSiteVerdict>;
  /** Judge sites sharing one environment, each verdict by its site's id; none
   *  where one of them is to be judged alone. */
  readonly judgeSharedKey?: (request: SharedKeyRequest) => ReadonlyMap<string, CelSiteVerdict> | undefined;
  /** Lets go of what was normalized of `declaration` for keys now judged: each
   *  holds the way to its place, so together they outgrow the declaration. */
  readonly releaseRegions?: (declaration: ConditionedDeclaration) => void;
  /** The schemas a declaration's own checks are cut into sites by. */
  readonly ownSchemas: OwnSiteSchemas;
  /** What references a declaration through what is written inline and what is
   *  forwarded: the reader a key's door answers by too. */
  readonly referrers: UnionReferrers;
  /** Judge one key of a declaration's own-check site in its own environment. */
  readonly judgeOwnKey: (request: OwnKeyRequest) => OwnVerdict;
  /** Judge the empty key of every declaration of `request` whole, each one's
   *  findings carrying the site holding them (`ownSite`). */
  readonly judgeEmptyOwnKey?: (request: EmptyOwnKeyRequest) => ReadonlyMap<ConditionedDeclaration, OwnVerdict>;
  /** Whether a sub-verdict's class, judged through the schema focused on its
   *  position, reads anything at the inner boundary at `at` (projected keys,
   *  standing as `carve`) beyond its presence (`fill-reading.ts`). */
  readonly readsBeyondPresence: (request: {
    readonly site: OwnSite;
    readonly witness: World;
    readonly focus: { readonly shape: string; readonly ref: string; readonly index: number; readonly at: Keys; readonly held: readonly string[] };
    readonly at: Keys;
    readonly carve: string;
  }) => boolean;
  /** The relational groups judged per instance, at relation sites. */
  readonly relationGroups: readonly string[];
  /** The groups whose instances read the instances of their own group beneath
   *  the places they read: nothing is carved out of what they read. */
  readonly uncarvedGroups: ReadonlySet<string>;
  /** The anchors of `group`'s instances at or beneath the region of
   *  `declaration` rooted at `unionKeys`, normalized at the witness: each by
   *  its projected keys in the declaration. */
  readonly relationAnchors: (
    group: string,
    declaration: ConditionedDeclaration,
    unionKeys: Keys,
    witness: World,
  ) => readonly Keys[];
  /** The CUT POINTS of `declaration` at the witness: each reference site
   *  varying named shapes read differently, by its projected keys, with
   *  where each of its sides holds. An anchor at or beneath one holds on the
   *  side the witness takes. */
  readonly slotCutsAt: (declaration: ConditionedDeclaration, witness: World) => readonly { readonly keys: Keys; readonly sides: readonly Condition[] }[];
  /** Whether a declaration written with no choice holds a cut point: one some
   *  configuration varies, as the door's care reads it. */
  readonly holdsCutPoint: CutPointHolder;
  /** What the instance of `group` anchored at `unionKeys` reads, read off its
   *  anchor region normalized at the witness with the places at `carved` (union
   *  keys) carved out — or, `whole`, off the declaration whole — an internal
   *  error where the reader no longer reports the instance there. */
  readonly relationReads: (
    group: string,
    declaration: ConditionedDeclaration,
    unionKeys: Keys,
    witness: World,
    carved: readonly Keys[],
    whole?: true,
  ) => RelationReads;
  /** Judge one key of a relation site in its own environment. */
  readonly judgeRelationKey: (request: RelationKeyRequest) => RelationVerdict;
  /** Judge the empty key of every relation site of `request`, each verdict by
   *  its site's id. */
  readonly judgeEmptyRelationKey?: (request: EmptyRelationKeyRequest) => ReadonlyMap<string, readonly AnalysisDiagnostic[]>;
  /** Judge relation sites sharing one environment, each verdict by its site's
   *  id; one to be judged alone has none. */
  readonly judgeSharedRelationKey?: (request: SharedRelationKeyRequest) => ReadonlyMap<string, readonly AnalysisDiagnostic[]>;
  /** Judge one sub-verdict beneath a relation key's boundary in its own layer. */
  readonly judgeRelationSubVerdict: (request: RelationSubVerdictRequest) => RelationSubVerdict;
  /** Judge one deferred pair of a relation key's schema comparison in its own
   *  layer: none where a named side is absent. */
  readonly judgeRelationPairSubVerdict: (request: RelationPairSubVerdictRequest) => CompatJudgement | undefined;
  /** Where each anchor of `group` a lifted template body holds at the witness
   *  is written in its definition. */
  readonly bodyAnchorsAt: (group: string, declaration: ConditionedDeclaration, witness: World) => readonly Keys[];
  /** Where the place at `keys` of a lifted template definition, its body as
   *  the witness decides it, is written. */
  readonly writtenBodyKeysAt: (declaration: ConditionedDeclaration, keys: Keys, witness: World) => Keys;
}

/** One finding a key judged and where it holds: under its key's condition, or
 *  — inside a branch no configuration takes — in that branch alone. */
export interface KeyEmission {
  readonly diagnostic: AnalysisDiagnostic;
  readonly condition: Condition;
  readonly dead?: DeadBranch;
  readonly family: "cel" | "own" | "relation";
  /** For an own-check finding: the written place of the declaration judged. */
  readonly origin?: string;
  /** For a relation finding of a forward view's instance set. */
  readonly moved?: true;
}

/** The choices a relation site's anchor lies behind: its declaration's, and
 *  every option on the way — a view's nodes hold the choices of their own
 *  holding alone. */
export function relationSitePath(site: Pick<RelationSite, "declaration" | "options">): readonly ChoiceStep[] {
  return [...site.declaration.path, ...site.options.flatMap((option) => option.path)];
}

/** A relation site: one instance of a relational group, by its anchor. */
export interface RelationSite {
  readonly id: string;
  readonly group: string;
  readonly declaration: ConditionedDeclaration;
  /** The union path of its anchor, a choice node transparent. */
  readonly unionKeys: Keys;
  /** Where its anchor is written in the holder document. */
  readonly written: Keys;
  /** The options taken on the way to its anchor. */
  readonly options: readonly AlternativeOption[];
  /** Where its anchor exists: the declaration's condition and those options'. */
  readonly condition: Condition;
}

/** One key of a relation site to judge. */
export interface RelationKeyRequest {
  readonly site: RelationSite;
  readonly key: string;
  readonly witness: World;
  readonly coverage: KeyCoverage;
  /** What the instance reads, as read at the witness. */
  readonly reads: RelationReads;
  /** The union paths of what its door holds beside its anchor and declared
   *  read places: the step objects and input contract its step reads type their
   *  results from, and the scopes its names resolve in. */
  readonly roots: readonly Keys[];
  /** The union paths carved out of its anchor, read places and step objects:
   *  the census anchors of its own group nested beneath them, each holding the
   *  carved stand-in. */
  readonly carved: readonly Keys[];
  /** What the CEL site `site` was typed as, occurrence by occurrence, by its
   *  key holding at the witness. */
  readonly celFactsAt: (site: string) => readonly CelOccurrenceFacts[] | undefined;
  /** The schema carves each comparison reads, by its ordinal in judged order. */
  readonly carves?: ReadonlyMap<number, readonly OwnCarveRead[]>;
  /** The boundary fills each comparison writes, by its ordinal. */
  readonly fills?: ReadonlyMap<number, BoundaryFills>;
  /** The sub-verdicts resolved into each comparison's verdict — none where
   *  its verdict is its holder's. */
  readonly resolved?: (leaf: BoundaryLeaf) => LeafResolution | undefined;
}

/** One sub-verdict of a relation key's schema comparison: a pair it deferred,
 *  each named side as the class `indices` names of the shape `held` names. */
export interface RelationPairSubVerdictRequest {
  readonly site: RelationSite;
  readonly key: string;
  readonly witness: World;
  readonly coverage: KeyCoverage;
  readonly pair: DeferredPair;
  readonly reading: PairReading;
  readonly held: readonly string[];
  readonly indices: readonly number[];
}

/** What one judgement of a relation key found, and each value comparison it
 *  judged up to its boundaries. */
export interface RelationVerdict {
  readonly diagnostics: readonly AnalysisDiagnostic[];
  readonly leaves: readonly BoundaryLeaf[];
  /** What it read beyond its key's classes ({@link CelSiteVerdict.beyond}). */
  readonly beyond?: readonly ConditionedDeclaration[];
}

/** One sub-verdict beneath a relation key's boundary: the value at `at`, as
 *  its holder prepared everything above, against class `index` of `shape`
 *  through `ref`. Discovering, only the boundaries beneath are found. */
export interface RelationSubVerdictRequest {
  readonly site: RelationSite;
  readonly key: string;
  readonly witness: World;
  readonly coverage: KeyCoverage;
  readonly shape: string;
  readonly index: number;
  readonly ref: string;
  readonly at: Keys;
  readonly value: unknown;
  readonly preparation: BoundaryPreparation;
  /** The schema carves it reads beneath, each with its summary there. */
  readonly carves: readonly OwnCarveRead[];
  /** The carves its key holds by their text: none, as an own sub-verdict's. */
  readonly textParts: number;
  /** The fills of the boundaries beneath it its judgement writes. */
  readonly fills?: BoundaryFills;
  readonly discover?: true;
}

/** What one sub-verdict beneath a relation key's boundary found. */
export interface RelationSubVerdict {
  /** The value as it prepared it, and the boundaries that value meets. */
  readonly prepared: unknown;
  readonly boundaries: readonly MetBoundary[];
  /** What its class fills on the value at its position. */
  readonly fill: BoundaryFill;
  /** What joins its holder's verdict; none where it was only discovered. */
  readonly entry?: SubVerdictEntry;
  readonly unfinished: boolean;
  /** Each carve whose findings it reported: its pass-through. */
  readonly passed: readonly string[];
  readonly summary?: SchemaCarveSummary;
  readonly textReads: readonly CarveTextReading[];
}

/** The region of its declaration a CEL key reads at a witness, by union keys:
 *  the site first, then the places beyond it the key reads; and the
 *  expressions of read steps another site's key types, carved. */
export interface CelRegion {
  readonly roots: readonly Keys[];
  /** Each carved step value, and its producer's fact: what its stand-in
   *  carries (`carvedResult`). */
  readonly carved: readonly { readonly keys: Keys; readonly fact: StepFact }[];
  /** Where the key takes the step-names class: every name the `steps` record
   *  lists at the witness, in order — the names it covers beyond the steps the
   *  region holds, each read as `{ result: dyn }`. */
  readonly stepNames?: readonly string[];
}

/** One key of a site, judged once. */
export interface SolvedKey {
  readonly text: string;
  condition: Condition;
  readonly verdict: CelSiteVerdict;
  /** For a key inside a branch no configuration takes: that branch. */
  readonly dead?: DeadBranch;
  /** For a template body's key inside a branch no value its definition can be
   *  given takes: that branch, the body read with it forced. Its condition is
   *  over the configurations alone. */
  readonly bodyDead?: BodyDeadBranch;
  /** For a key read only where a branch no configuration takes reads a site
   *  outside its reach: judged there for the whole space, its facts alone
   *  read, shared by text with the site's other whole-care keys alone. */
  readonly wholeCare?: true;
}

/** A branch no configuration takes — or an option inside one its baseline
 *  does not take — the configuration reaching its choice, and the choices
 *  forced to take it there, its own included. */
export interface DeadBranch {
  readonly sentinel: object;
  readonly branch: string;
  readonly baseline: Assignment;
  readonly forcing: Forcing;
  readonly world: DeadBranchWorld;
}

/** How many times each forward-view instance set's verdicts were emitted, and
 *  by how many keys, while counted. */
export type ViewSetEmissions = Map<string, { emissions: number; keys: Set<object> }>;

let viewSetCounts: ViewSetEmissions | undefined;

/** Count every emission of a forward view's relation verdict, by instance set,
 *  until {@link stopCountingViewSetEmissions}. */
export function countViewSetEmissions(): ViewSetEmissions {
  return (viewSetCounts = new Map());
}

export function stopCountingViewSetEmissions(): void {
  viewSetCounts = undefined;
}

/** Whether `path` (a finding's) is at or beneath `prefix`. */
function underPath(path: unknown, prefix: string): boolean {
  return typeof path === "string" && (path === prefix || path.startsWith(`${prefix}.`) || path.startsWith(`${prefix}[`));
}

/** Whether two forcings force the same choices to the same branches. */
function sameForcing(a: Forcing, b: Forcing): boolean {
  if (a.size !== b.size) return false;
  for (const [sentinel, branch] of a) if (b.get(sentinel) !== branch) return false;
  return true;
}

/** Every site's keys. */
export interface CelSiteSolution {
  /** What the expressions of `declaration` at `unionKeys` were typed as at
   *  `witness`, occurrence by occurrence — a template body's site `body`, by its
   *  id — and where every key of theirs gives the same. */
  factsAt(
    at: { readonly declaration: ConditionedDeclaration; readonly unionKeys: Keys } | { readonly body: string },
    witness: World,
  ): { readonly facts: readonly CelOccurrenceFacts[]; readonly condition: Condition } | undefined;
  /** Every key of every site. */
  readonly keys: ReadonlyMap<string, readonly SolvedKey[]>;
  /** Whether `site` is a template body's. */
  isBodySite(site: string): boolean;
  /** Every template body site's keys judged, in site order: what each finds,
   *  under its condition over the definition's own dimensions and the
   *  configurations — a dead branch's over the configurations alone. */
  readonly bodyKeys: readonly { readonly site: TemplateBodySite; readonly keys: readonly SolvedKey[] }[];
  /** Every lifted template body unit's own-check keys judged, in site order:
   *  what each finds, under its condition over the definition's own
   *  dimensions and the configurations — a dead branch's over the
   *  configurations alone. */
  readonly bodyOwnKeys: readonly { readonly site: OwnSite; readonly unit: TemplateBodyUnit; readonly keys: readonly OwnSolvedKey[] }[];
  /** Every own-check site and its keys, relation sites included. */
  readonly ownKeys: ReadonlyMap<string, readonly OwnSolvedKey[]>;
  /** Every relation site the census found, by id. */
  readonly relationSites: ReadonlyMap<string, RelationSite>;
  /** Every lifted template body's relation sites and their keys judged, in
   *  site order: what each finds, under its condition over the definition's
   *  own dimensions and the configurations — a dead branch's over the
   *  configurations alone. */
  readonly bodyRelationKeys: readonly { readonly site: RelationSite; readonly definition: ResourceManifest; readonly keys: readonly OwnSolvedKey[] }[];
  /** Every finding a CEL, own-check or relation key judged, each once, where it
   *  holds — the template bodies' keys aside. */
  emissions(): readonly KeyEmission[];
  /** The one world of a space where nothing varies, which every judgement of
   *  the empty key reads; undefined where something does. */
  readonly emptyWitness: World | undefined;
}

/** One key of an own-check site, judged once. */
export interface OwnSolvedKey {
  readonly text: string;
  condition: Condition;
  verdict: OwnVerdict;
  readonly dead?: DeadBranch;
  /** For a template body unit's key inside a branch no value its definition
   *  can be given takes: that branch, the body read with it forced. Its
   *  condition is over the configurations alone, and it keeps what is found
   *  beneath the branch. */
  readonly bodyDead?: BodyUnitDeadBranch;
  /** Its findings, each split by the carves' texts its phrasing reads. */
  textSplit?: (diagnostic: AnalysisDiagnostic, held: Condition) => readonly { diagnostic: AnalysisDiagnostic; condition: Condition }[];
  /** A relation key's findings, each where it holds within the key's
   *  condition, where its sub-verdicts or carves' texts split them. */
  parts?: readonly { readonly diagnostic: AnalysisDiagnostic; readonly condition: Condition }[];
}

/** Which keys of a schema site are solved: what it contributes to the unions
 *  above it, or its findings. */
type OwnPhase = "contribution" | "final";

/** One expression of the union, as written. */
interface UnionSite {
  readonly id: string;
  readonly declaration: ConditionedDeclaration;
  /** The path to it through the union (an {@link Alternatives} node transparent). */
  readonly unionKeys: Keys;
  /** The options taken on the way, and their conjunction with the
   *  declaration's condition. */
  readonly options: readonly AlternativeOption[];
  readonly condition: Condition;
  readonly engine: string;
  readonly source: string;
  /** Set for a kind's example, which reads nothing. */
  readonly example?: true;
  /** Set for a site inside a branch no configuration takes. */
  readonly dead?: { readonly branch: DeadBranch };
}

/** The verdicts of the keys holding at one written place as one, in the
 *  order a run meets their expressions — each occurrence by its own position
 *  in the door's layout, the consumer's own site's first: each finding once,
 *  each key's in the order its first occurrence is met, and every occurrence's
 *  facts in turn. */
function mergedVerdict(verdicts: readonly CelSiteVerdict[]): CelSiteVerdict {
  if (verdicts.length === 1) return verdicts[0]!;
  const met = (verdict: CelSiteVerdict): readonly number[] => verdict.facts[0]?.layout ?? [];
  const seen = new Set<string>();
  const ordered = [...verdicts].sort((a, b) => layoutOrder(met(a), met(b)));
  const once = (found: readonly AnalysisDiagnostic[]): AnalysisDiagnostic[] =>
    found.filter((d) => {
      const text = textOf([d.code, d.data, d.message]);
      return !seen.has(text) && seen.add(text);
    });
  const diagnostics = once(ordered.flatMap((verdict) => verdict.diagnostics));
  const unplaced = once(ordered.flatMap((verdict) => verdict.unplaced ?? []));
  const facts = verdicts.flatMap((verdict) => verdict.facts).sort((a, b) => layoutOrder(a.layout, b.layout));
  return { diagnostics, ...(unplaced.length > 0 ? { unplaced } : {}), facts };
}

/** Positions in a door's layout, compared: a shorter prefix first. */
function layoutOrder(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

const readsIds = new WeakMap<object, number>();
let nextReadsId = 0;

/** A reader's identity, as a number. */
const moduleOf = (m: ResourceManifest): unknown => (m.metadata as { module?: unknown } | undefined)?.module;

/** The names of each module's instance declarations some configuration varies
 *  — a cut point `cuts` reads among what varies — by module, once per union. */
const varyingModuleNamesOf = new WeakMap<ConditionedExpansion, ReadonlyMap<unknown, ReadonlySet<string>>>();
function varyingModuleNames(union: ConditionedExpansion, cuts: CutPointHolder): ReadonlyMap<unknown, ReadonlySet<string>> {
  let known = varyingModuleNamesOf.get(union);
  if (!known) {
    const invariant = invariantDeclarations(union, cuts);
    const out = new Map<unknown, Set<string>>();
    for (const d of union.declarations) {
      const name = d.manifest.metadata?.name;
      if (typeof name !== "string" || invariant.has(d) || !isModuleInstanceDeclaration(d.manifest)) continue;
      const names = out.get(moduleOf(d.manifest));
      if (!names) out.set(moduleOf(d.manifest), new Set([name]));
      else names.add(name);
    }
    varyingModuleNamesOf.set(union, (known = out));
  }
  return known;
}

function readsIdOf(reads: object): number {
  let id = readsIds.get(reads);
  if (id === undefined) readsIds.set(reads, (id = nextReadsId++));
  return id;
}

/** A place's text: where it is, and — past a reference — which reader reads
 *  on, so two readers of one place are kept apart. */
function placeText(place: ReadPlace): string {
  if (place.kind !== "reference" && place.kind !== "referrers") return textOf(place);
  return textOf([place, readsIdOf(place.reads)]);
}

/** The places a referrers read among `places`, read for the scope at `site`,
 *  types: the site, and each place its own is typed through. */
function scopedPlaces(site: readonly (string | number)[], places: readonly ReadPlace[]): (readonly (string | number)[])[] {
  return [site, ...places.flatMap((place) => (place.kind === "referrers" ? [] : [place.keys]))];
}

/** `place`, read in the declaration standing at `root` of the one holding it,
 *  as a place of the holder. */
function placedAt<P extends ReadPlace | ReferentPlace>(place: P, root: readonly (string | number)[]): P {
  return (place.kind === "referrers"
    ? { ...place, at: [...root, ...(place.at ?? [])] }
    : { ...place, keys: [...root, ...place.keys] }) as P;
}

/** A value's text, every value a manifest may hold. */
function textOf(value: unknown): string {
  return JSON.stringify(value, (key, field: unknown) => {
    if (typeof field === "bigint") return { $bigint: field.toString() };
    if (isAlternatives(field)) return { $alternatives: field.options.length };
    return field;
  });
}

/** Every expression of the union outside a template body — a dead branch's
 *  included, each such site carrying the branch and the choices forced to
 *  reach it — and of its forward views, each named by its union place
 *  (`celSiteName`): a view's expression at a place a forward moves to where
 *  its consumer wrote it is named by that place, one at a place no forward
 *  moves by its consumer's own; neither is a site where the view's no-place
 *  set holds the place or its upstream evaluated it before forwarding it. One
 *  written place may be several sites: the expression's own declaration, where
 *  no view built from it holds it, and each view holding it, where that view
 *  holds. */
function unionSites(
  union: ConditionedExpansion,
  dead: readonly DeadBranch[],
  evaluatedBefore: (view: ConditionedView, place: ViewPlace) => boolean,
): UnionSite[] {
  const { space } = union;
  const out: UnionSite[] = [];
  const deadOf = (step: ChoiceStep): DeadBranch | undefined =>
    dead.find((entry) => entry.sentinel === step.sentinel && entry.branch === step.branch);
  /** The dead branch a path takes, read where its run reads it — its baseline,
   *  its choices forced: the innermost one on the path whose run takes it;
   *  undefined for a path some configuration takes, or one no such run takes. */
  const deadPath = (path: readonly ChoiceStep[]): UnionSite["dead"] => {
    const branch = path
      .map(deadOf)
      .filter((entry) => entry !== undefined && takenAt(space, FALSE, path, entry.baseline, entry.forcing))
      .at(-1);
    return branch ? { branch } : undefined;
  };
  const views = new Set<ConditionedDeclaration>(union.views);
  const walk = (declaration: ConditionedDeclaration, view: ConditionedView | undefined): void => {
    const holder = declaration.holder;
    // One written with no name is refused for that alone, as `visitManifest` reads it.
    if (!declaration.manifest.metadata?.name) return;
    const meta = holder.metadata as { name?: unknown; source?: unknown } | undefined;
    const kind = holder.kind ?? expansionTagLabel(holder);
    const definition = declaration.manifest.kind === "Telo.Definition";
    /** `written` is where the place is written in the holder — undefined for a
     *  view's own place, which no forward moves and which is named by its
     *  consumer's; `exact`, that every place beneath is reported there. */
    const visit = (
      value: unknown,
      unionKeys: Keys,
      written: Keys | undefined,
      exact: boolean,
      options: readonly AlternativeOption[],
      condition: Condition,
    ): void => {
      if (isAlternatives(value)) {
        for (const option of value.options) {
          if (!option.present) continue;
          const at = exact ? written : option.moved || !view ? option.at : written;
          visit(option.value, unionKeys, at, exact || !!option.exact, [...options, option], space.and(condition, option.condition));
        }
        return;
      }
      if (isTaggedSentinel(value)) {
        if (isRefSentinel(value)) return;
        const place = { unionKeys, moved: written !== undefined, condition };
        if (view && evaluatedBefore(view, place)) return;
        // Every option on the way: one a view reads across a reference carries
        // only the steps of the declaration it names.
        const path = [...declaration.path, ...options.flatMap((option) => option.path)];
        let deadAt = condition === FALSE ? deadPath(path) : undefined;
        // A view is in a dead branch's run only where it holds at the branch's
        // baseline, that branch forced.
        if (
          deadAt &&
          view &&
          !takenAt(space, view.condition, view.path, deadAt.branch.baseline, deadAt.branch.forcing)
        ) {
          deadAt = undefined;
        }
        // A dead branch no reading names, or one its run does not take there,
        // has nowhere to be judged.
        if (condition === FALSE && !deadAt) return;
        out.push({
          id: celSiteName({ kind, name: meta?.name, source: meta?.source }, written && pathText(written), pathText(declaration.at)),
          declaration,
          unionKeys,
          options,
          condition,
          engine: value.engine,
          source: value.source,
          ...(isKindExample(declaration.manifest, unionKeys) ? { example: true as const } : {}),
          ...(deadAt ? { dead: deadAt } : {}),
        });
        return;
      }
      // A construct left as written (refused, or not decided) is walked as the
      // mapping it is.
      if (value === null || typeof value !== "object" || (value as { __compiled?: unknown }).__compiled) return;
      const at = (key: string | number): Keys | undefined => (written === undefined || exact ? written : [...written, key]);
      if (Array.isArray(value)) {
        value.forEach((item, i) => visit(item, [...unionKeys, i], at(i), exact, options, condition));
        return;
      }
      for (const [key, field] of Object.entries(value)) {
        // A template body's expressions are judged in each of its variants.
        if (definition && unionKeys.length === 0 && TEMPLATE_BODY_FIELDS.includes(key)) continue;
        visit(field, [...unionKeys, key], at(key), exact, options, condition);
      }
    };
    visit(declaration.manifest, [], view ? undefined : declaration.at, false, [], declaration.condition);
  };
  for (const declaration of union.declarations) walk(declaration, undefined);
  for (const view of union.views) walk(view, view);
  // A place a view built from a declaration holds is the view's where it holds
  // it: the declaration's site there holds only elsewhere, and is no site where
  // that leaves nothing.
  const upstreams = new Map<ConditionedDeclaration, readonly ConditionedDeclaration[]>();
  const upstreamOf = (declaration: ConditionedDeclaration): readonly ConditionedDeclaration[] => {
    let known = upstreams.get(declaration);
    if (!known) upstreams.set(declaration, (known = readUpstreamOf(declaration)));
    return known;
  };
  const readUpstreamOf = (declaration: ConditionedDeclaration): ConditionedDeclaration[] => {
    const chain: ConditionedDeclaration[] = [];
    for (let at = declaration; views.has(at); ) {
      at = (at as ConditionedView).upstream;
      chain.push(at);
    }
    // A consumer written inside a declaration forwards that declaration's own
    // values.
    const consumer = chain.at(-1);
    const within = consumer?.declaredIn;
    if (!consumer || !within) return chain;
    // One another body holds too is forwarded there as much.
    return [...chain, within, ...union.views.filter((view) => forwardsDeclaration(view, consumer))];
  };
  /** Whether the view of `other` holds what `site`'s declaration holds there: a
   *  view further out may hold one written value at several places, each handed
   *  on or not by itself. */
  const handedOn = (site: UnionSite, other: UnionSite): boolean => {
    if (other === site || !upstreamOf(other.declaration).includes(site.declaration)) return false;
    if (!views.has(site.declaration)) return true;
    let at = other.declaration;
    let path = formatPath(other.unionKeys);
    while (views.has(at)) {
      const { links, upstream } = at as ConditionedView;
      const held = linksWhere(links, (holding) => other.condition === FALSE || space.and(holding.condition, other.condition) !== FALSE);
      const from = upstreamPathOf(held, path, "");
      if (from === undefined) return false;
      if (upstream === site.declaration) return from === formatPath(site.unionKeys);
      at = upstream;
      path = from;
    }
    return true;
  };
  const byId = new Map<string, UnionSite[]>();
  for (const site of out) byId.set(site.id, [...(byId.get(site.id) ?? []), site]);
  const kept: UnionSite[] = [];
  for (const site of out) {
    const downstream = (byId.get(site.id) ?? []).filter((other) => handedOn(site, other));
    if (downstream.length === 0) {
      kept.push(site);
      continue;
    }
    if (site.dead) {
      if (!downstream.some((other) => other.dead?.branch === site.dead!.branch)) kept.push(site);
      continue;
    }
    const condition = space.and(site.condition, space.not(space.some(downstream.filter((o) => !o.dead).map((o) => o.condition))));
    if (condition !== FALSE) kept.push({ ...site, condition });
  }
  return kept;
}

/** The expressions of a CEL-bearing tag, each parsed; a `!path`'s chain. */
function parsedExpressions(engine: string, source: string, moduleNames: ReadonlySet<string>): CelNode[] {
  const out: CelNode[] = [];
  for (const expression of readSourcesOf(engine, source)) {
    const parsed = parseCelSource(expression, moduleNames);
    if (parsed) out.push(parsed.root);
  }
  return out;
}

function moduleCallNames(node: CelNode, into: Set<string>): void {
  const call = moduleCallOf(node);
  if (call) into.add(call.qualified);
  for (const child of childNodes(node)) moduleCallNames(child, into);
}

/** What a site reads, as its expression's tree says. */
interface TreeReads {
  readonly chains: readonly string[][];
  readonly calls: ReadonlySet<string>;
}

const NO_READS: TreeReads = { chains: [], calls: new Set() };

function treeReads(engine: string, source: string, moduleNames: ReadonlySet<string>): TreeReads {
  const chains: string[][] = [];
  const calls = new Set<string>();
  for (const root of parsedExpressions(engine, source, moduleNames)) {
    chains.push(...extractAccessChains(root));
    moduleCallNames(root, calls);
  }
  return { chains, calls };
}

export function solveCelSites(input: CelSiteSolveInput): CelSiteSolution {
  const { union, universe, choices } = input;
  const { space } = union;
  const deadBranches: DeadBranch[] = choices.unreachable.map((entry) => ({
    sentinel: entry.site.sentinel as object,
    branch: entry.branch,
    baseline: entry.baseline,
    forcing: entry.forcing as Forcing,
    world: entry.world,
  }));
  const sites = unionSites(union, deadBranches, input.evaluatedBeforeForward);
  const viewSites = new Set<ConditionedDeclaration>(union.views);
  const declarations = liveDeclarations(union);
  const nameIndex = input.names;

  // --- Projection at one witness -------------------------------------------
  const taken = (condition: Condition, path: readonly ChoiceStep[], wit: World): boolean =>
    takenAt(space, condition, path, wit.assignment, wit.forcing);
  const optionAt = (value: unknown, wit: World): AlternativeOption | undefined =>
    isAlternatives(value) ? value.options.find((option) => taken(option.condition, option.path, wit)) : undefined;
  const declared = (declaration: ConditionedDeclaration, wit: World): boolean =>
    taken(declaration.condition, declaration.path, wit);
  const project = (value: unknown, wit: World) => union.project(value, wit.assignment, wit.forcing);

  /** The union node at expanded `keys` from `root`, and the condition of every
   *  option deciding what is there (an earlier list item's presence included). */
  const navigate = (root: unknown, keys: Keys, wit: World): { node: unknown; present: boolean; taken: Condition } => {
    let node = root;
    let held = TRUE;
    const settle = (): boolean => {
      while (isAlternatives(node)) {
        const option = optionAt(node, wit);
        if (!option) return false;
        held = space.and(held, option.condition);
        if (!option.present) return false;
        node = option.value;
      }
      return true;
    };
    for (const key of keys) {
      if (!settle()) return { node: undefined, present: false, taken: held };
      if (Array.isArray(node) && typeof key === "number") {
        let count = -1;
        let found: unknown;
        for (const item of node) {
          let present = true;
          let probe = item;
          while (isAlternatives(probe)) {
            const option = optionAt(probe, wit);
            if (!option) {
              present = false;
              break;
            }
            held = space.and(held, option.condition);
            present = option.present;
            if (!present) break;
            probe = option.value;
          }
          if (!present) continue;
          if (++count === key) {
            found = item;
            break;
          }
        }
        if (found === undefined) return { node: undefined, present: false, taken: held };
        node = found;
        continue;
      }
      if (node === null || typeof node !== "object" || Array.isArray(node)) return { node: undefined, present: false, taken: held };
      node = (node as Record<string, unknown>)[key as string];
      if (node === undefined) return { node: undefined, present: false, taken: held };
    }
    return { node, present: true, taken: held };
  };

  /** The union node at union `keys` from `root` — a list item by where it is
   *  written, whatever is present before it — and the condition of every
   *  option on the way. */
  const navigateUnion = (root: unknown, keys: Keys, wit: World): { node: unknown; present: boolean; taken: Condition } => {
    let node = root;
    let held = TRUE;
    for (const key of keys) {
      while (isAlternatives(node)) {
        const option = optionAt(node, wit);
        if (!option) return { node: undefined, present: false, taken: held };
        held = space.and(held, option.condition);
        if (!option.present) return { node: undefined, present: false, taken: held };
        node = option.value;
      }
      if (node === null || typeof node !== "object") return { node: undefined, present: false, taken: held };
      node = (node as Record<string | number, unknown>)[key as string];
      if (node === undefined) return { node: undefined, present: false, taken: held };
    }
    return { node, present: true, taken: held };
  };

  /**
   * A place of `declaration` read at projected `keys`, keyed by its UNION
   * position — never by the index a configuration projects it at, which the
   * presence of earlier list items decides: its union keys and the options on
   * the way to it. A place absent at the witness is keyed by the union keys
   * reached and the projected keys left; its condition then also holds the
   * earlier items deciding where the walk stopped.
   */
  const placeAt = (
    declaration: ConditionedDeclaration,
    keys: Keys,
    wit: World,
  ): { present: boolean; node: unknown; keys: unknown; taken: Condition } => {
    const at = placeByProjectedKeys(union, declaration, keys, wit);
    if (at.present) return { present: true, node: at.node, keys: at.unionKeys, taken: at.path };
    if ([...at.positions.values()].some((step) => step !== TRUE)) absentIn?.add(declaration);
    // A list step on the way to the read key's own anchor maps its projected
    // index to the anchor's item wherever the anchor is: no earlier item decides it.
    let position = TRUE;
    for (const [depth, step] of at.positions) {
      const anchored =
        keyAnchor?.declaration === declaration &&
        depth < keyAnchor.unionKeys.length &&
        depth < at.unionKeys.length &&
        at.unionKeys.slice(0, depth + 1).every((key, i) => key === keyAnchor!.unionKeys[i]);
      if (!anchored) position = space.and(position, step);
    }
    return {
      present: false,
      node: undefined,
      keys: ["absent", at.unionKeys, keys.slice(at.at.length)],
      taken: space.and(at.path, position),
    };
  };

  /** What was read of the union at one world, for every key reading it there. */
  interface WorldReads {
    readonly identified: Map<string, { readonly found: ReadClass; readonly present: readonly ConditionedDeclaration[] }>;
    readonly whole: Map<ConditionedDeclaration, unknown>;
    /** By what each hop reads first: a reader made for one key goes with it. */
    readonly referrers: Map<ConditionedDeclaration, Map<ConditionedDeclaration | undefined, WeakMap<ReferrerReads, Map<string, ReferrersRead>>>>;
    /** What each referrer holds for a reader, by where it stands and its slots —
     *  apart where it is the key's own declaration. */
    readonly callers: WeakMap<ReferrerReads, Map<ConditionedDeclaration, Map<string, CallerRead>>>;
  }
  const readsOfWorld = new WeakMap<World, WorldReads>();
  const readsOfText = new Map<string, WorldReads>();
  const worldReads = (wit: World): WorldReads => {
    let known = readsOfWorld.get(wit);
    if (known) return known;
    const text = worldText(wit);
    known = readsOfText.get(text);
    if (!known) readsOfText.set(text, (known = { identified: new Map(), whole: new Map(), referrers: new Map(), callers: new WeakMap() }));
    readsOfWorld.set(wit, known);
    return known;
  };
  /** Each declaration projected whole at a world, once. */
  const projectedWhole = (declaration: ConditionedDeclaration, wit: World): unknown => {
    const { whole } = worldReads(wit);
    if (!whole.has(declaration)) whole.set(declaration, project(declaration.manifest, wit).value);
    return whole.get(declaration);
  };
  /** Collects each declaration a place of which is read and is not there, a
   *  choice moving some list step on the way to it, while a referrers hop is
   *  read: its condition depends on the anchor of the key. */
  let absentIn: Set<ConditionedDeclaration> | undefined;

  /** What a class covers, merged into a key's {@link KeyCoverage}. */
  interface Cover {
    readonly names?: Iterable<string>;
    /** Why each of {@link names} is held whole. */
    readonly readers?: ReadonlyMap<string, WholeNameReader>;
    readonly named?: Iterable<string>;
    readonly outcomes?: Iterable<string>;
    readonly parts?: Iterable<{ readonly declaration: ConditionedDeclaration; readonly roots: readonly Keys[] }>;
    readonly referrers?: Iterable<string>;
    readonly presence?: true;
    readonly observed?: boolean;
    readonly ways?: Iterable<string>;
  }

  /** The places of the key's own declaration, `own`, a read reaches: read as
   *  its places by whoever asks — but those a hop shared between keys reads,
   *  taken with their classes where `held` is given. */
  interface OwnReads {
    readonly own: ConditionedDeclaration;
    readonly reads: Keys[];
    readonly held?: { readonly reads: Keys[]; readonly classes: ReadClass[] };
  }

  /** One class: its text, the configurations holding it, and what it covers. */
  interface ReadClass {
    readonly text: string;
    readonly condition: Condition;
    readonly covers?: Cover;
  }

  const classTextIds = new Map<string, number>();
  /** What names a class's text in the keys reading it. */
  const classTextId = (text: string): number => {
    let id = classTextIds.get(text);
    if (id === undefined) classTextIds.set(text, (id = classTextIds.size));
    return id;
  };

  /** The names a value's references and module calls reach. */
  const namesIn = (
    value: unknown,
    into: Set<string>,
    calls: boolean,
    moduleNames: ReadonlySet<string> = new Set(),
    skipped?: ReadonlySet<object>,
  ): void => {
    if (skipped && value !== null && typeof value === "object" && skipped.has(value)) return;
    if (isRefSentinel(value)) {
      const parsed = (value as { parsed?: { name?: unknown } }).parsed;
      const name = typeof parsed?.name === "string" ? parsed.name : value.source.split(".").pop()!;
      into.add(name);
      into.add(value.source);
      return;
    }
    if (isTaggedSentinel(value)) {
      if (!calls) return;
      const found = new Set<string>();
      for (const root of parsedExpressions(value.engine, value.source, moduleNames)) moduleCallNames(root, found);
      for (const qualified of found) into.add(qualified.slice(qualified.indexOf(".") + 1));
      return;
    }
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) namesIn(item, into, calls, moduleNames, skipped);
      return;
    }
    for (const [key, field] of Object.entries(value)) {
      // A `$ref` to a named shape names its declaration.
      if (key === "$ref" && typeof field === "string") {
        const shape = input.shapeNameOf(field);
        if (shape !== undefined) into.add(shape);
        continue;
      }
      namesIn(field, into, calls, moduleNames, skipped);
    }
  };

  /** {@link namesIn} of a value held in `holder`, read once per value. */
  const valueNames = new WeakMap<object, { names?: ReadonlySet<string>; reached?: ReadonlySet<string> }>();
  const namesOfValue = (value: unknown, holder: ConditionedDeclaration, calls: boolean): ReadonlySet<string> => {
    const read = (): ReadonlySet<string> => {
      const into = new Set<string>();
      namesIn(value, into, calls, calls ? input.moduleNamesOf(holder.manifest) : undefined);
      return into;
    };
    if (value === null || typeof value !== "object") return read();
    let known = valueNames.get(value);
    if (!known) valueNames.set(value, (known = {}));
    return calls ? (known.reached ??= read()) : (known.names ??= read());
  };

  /** Whether every declaration of `name` is a named shape: what alone makes a
   *  whole hold of it the schema read. */
  const allNamedShapes = (name: string): boolean => {
    const found = nameIndex.declarationsNamed(name);
    return found.length > 0 && found.every((declaration) => input.isNamedShape(declaration.manifest));
  };

  /** The declaration whose key is being read, while one is: every named shape
   *  the key reads is held as its own class in the instance it reads it in,
   *  never with the shapes its content names — those are boundaries, answered
   *  beneath the key by sub-verdict — but where a read follows a schema
   *  through them ({@link shapesThrough}). */
  let keyWithin: ResourceManifest | undefined;

  /** Whether the key being read is a CEL site's: a named shape a callable's
   *  declared result names is then a boundary of it. */
  let celKey = false;

  /** The place whose key is being read, while a relation or own-check key is. */
  let keyAnchor: { readonly declaration: ConditionedDeclaration; readonly unionKeys: Keys } | undefined;
  /** `read` with the key anchored at `anchor` being read. */
  const anchoredAt = <T>(anchor: { readonly declaration: ConditionedDeclaration; readonly unionKeys: Keys }, read: () => T): T => {
    const before = keyAnchor;
    keyAnchor = anchor;
    try {
      return read();
    } finally {
      keyAnchor = before;
    }
  };

  /** `read` with `within`'s key being read. */
  const readingKeyOf = <T>(within: ResourceManifest, cel: boolean, read: () => T): T => {
    const before = keyWithin;
    const beforeCel = celKey;
    keyWithin = within;
    celKey = cel;
    try {
      return read();
    } finally {
      keyWithin = before;
      celKey = beforeCel;
    }
  };

  /** The named shapes `names` name, each as its own class. */
  const shapeClasses = (names: Iterable<string>, wit: World): ReadClass[] => {
    if (!keyWithin) throw new Error("internal: a named shape is read outside every key.");
    return directShapeClasses(names, keyWithin, wit);
  };

  /** Whether the named shape at `id` differs between configurations. */
  const shapeVaries = (id: string): boolean => input.namedShapes?.varies(id) ?? false;

  /** What tells the class of a named shape `wit` holds: its condition alone. */
  const witnessClassReader = (wit: World): WorldReader<Condition> => ({
    holds: (held) => space.holds(held, wit.assignment),
    taken: () => {
      throw new Error("internal: a named shape's class is read by its condition alone.");
    },
  });

  /** The id of each named shape some declaration of `name` declares, in order. */
  const shapeIdsNamed = (name: string): string[] => {
    const ids = new Set<string>();
    for (const declaration of nameIndex.declarationsNamed(name)) {
      const module = (declaration.manifest.metadata as { module?: unknown } | undefined)?.module;
      if (typeof module === "string") ids.add(canonicalTypeSchemaId(module, name));
    }
    return [...ids].sort();
  };

  /** The named shapes `names` name directly, each held as its own class
   *  through the named-shape reader, read in the instance `within` reads it
   *  in — never the shapes their content names; a name some declaration of
   *  which is no named shape is held as its identity alone. */
  const directShapeClasses = (names: Iterable<string>, within: ResourceManifest, wit: World): ReadClass[] => {
    const shapes: string[] = [];
    const others = new Set<string>();
    for (const name of new Set(names)) {
      if (allNamedShapes(name)) shapes.push(name);
      else others.add(name);
    }
    const out: ReadClass[] = [];
    if (shapes.length > 0) {
      const reader = input.namedShapes;
      const read = witnessClassReader(wit);
      const parts: unknown[] = [];
      let condition = TRUE;
      for (const name of shapes) {
        for (const id of shapeIdsNamed(name)) {
          if (!reader || !shapeVaries(id)) {
            parts.push([id, 0]);
            continue;
          }
          const instance = input.shapeInstanceOf(id, within);
          const found = reader.classIn(instance, id, read);
          if (found) {
            parts.push([instance, id, found.index]);
            condition = space.and(condition, found.condition);
          } else {
            parts.push([instance, id, null]);
            condition = space.and(condition, space.not(space.some(reader.classesIn(instance, id).map((each) => each.condition))));
          }
        }
      }
      out.push({
        text: textOf(["shapes", parts]),
        condition,
        covers: { names: new Set(shapes), readers: new Map(shapes.map((name): [string, WholeNameReader] => [name, "shape"])) },
      });
    }
    if (others.size > 0) out.push(...nameReadClasses(others, wit, () => [], false).classes);
    return out;
  };

  /** `names`, named shapes, and those the content each holds at `wit` names,
   *  onward: a cycle ends at a name already met. */
  const shapesThrough = (names: Iterable<string>, wit: World): ReadonlySet<string> => {
    const out = new Set(names);
    const reader = input.namedShapes;
    if (out.size === 0 || !reader) return out;
    const read = witnessClassReader(wit);
    for (const name of out) {
      for (const id of shapeIdsNamed(name)) {
        const held = reader.classIn(input.shapeInstanceOf(id, keyWithin!), id, read);
        for (const { target } of held ? reader.edges(held.schema) : []) out.add(parseCanonicalTypeSchemaId(target)!.typeName);
      }
    }
    return out;
  };

  /** Which declarations there are: what a read of a name none answers to is
   *  refused with — each present one held as its identity alone. */
  const presenceClass = (wit: World): ReadClass => {
    const parts: unknown[] = [];
    const held: { declaration: ConditionedDeclaration; roots: Keys[] }[] = [];
    let condition = TRUE;
    for (const declaration of declarations) {
      const present = declared(declaration, wit);
      condition = space.and(condition, present ? declaration.condition : space.not(declaration.condition));
      if (!present) {
        parts.push([declaration.manifest.metadata?.name, false]);
        continue;
      }
      const identity = identityAt(declaration, wit);
      condition = space.and(condition, identity.taken);
      parts.push([declaration.manifest.metadata?.name, identity.value]);
      held.push({ declaration, roots: [] });
    }
    return { text: textOf(parts), condition, covers: { presence: true, parts: held } };
  };

  /** A present declaration's identity — its `kind` and `metadata` — at the
   *  witness. */
  const identityAt = (declaration: ConditionedDeclaration, wit: World): { value: unknown; taken: Condition } => {
    const projected = project({ kind: declaration.manifest.kind, metadata: declaration.manifest.metadata }, wit);
    return { value: projected.value, taken: projected.taken };
  };

  /** Every reference `value` holds, as written. */
  const refsIn = (value: unknown, into: unknown[] = []): unknown[] => {
    if (isRefSentinel(value)) into.push(value);
    else if (value !== null && typeof value === "object" && !isTaggedSentinel(value)) {
      for (const field of Array.isArray(value) ? value : Object.values(value)) refsIn(field, into);
    }
    return into;
  };

  /**
   * What the reference `ref`, written in the kind document `holder`, names by
   * the one template-body lookup — siblings first, then the defining module,
   * then an alias through its imports — at the witness; a sibling entry with
   * its projected keys. Undefined where `holder` declares no body or `ref` is
   * no reference by name.
   */
  const bodyTargetOf = (
    holder: ConditionedDeclaration,
    ref: unknown,
    wit: World,
  ): { readonly target: TemplateBodyTarget; readonly name: string; readonly keys?: Keys; readonly found: ReadClass } | undefined => {
    if (!isRefSentinel(ref) || !isKindDocument(holder.manifest)) return undefined;
    const parsed = (ref as { parsed?: { name?: unknown; alias?: unknown } }).parsed;
    if (typeof parsed?.name !== "string") return undefined;
    // Which entries there are, and what each is named, at the witness.
    let condition = TRUE;
    const settle = (value: unknown): unknown => {
      while (isAlternatives(value)) {
        const option = optionAt(value, wit);
        condition = space.and(condition, option?.condition ?? FALSE);
        value = option?.present ? option.value : undefined;
      }
      return value;
    };
    const entries = settle((holder.manifest as Record<string, unknown>).resources);
    if (!Array.isArray(entries)) return undefined;
    const siblings = new Map<string, number>();
    let dynamicSiblings = false;
    let index = 0;
    for (const item of entries) {
      const entry = settle(item);
      if (entry === undefined) continue;
      const metadata = settle((entry as { metadata?: unknown } | null)?.metadata) as { name?: unknown } | undefined;
      const name = settle(metadata?.name);
      if (typeof name === "string") siblings.set(name, index);
      else if (isTaggedSentinel(name)) dynamicSiblings = true;
      index++;
    }
    const target = templateBodyReference(
      { name: parsed.name, ...(typeof parsed.alias === "string" ? { alias: parsed.alias } : {}) },
      { siblings: new Set(siblings.keys()), dynamicSiblings, moduleDeclares: (name) => nameIndex.declarationsNamed(name).length > 0 },
    );
    const keys: Keys | undefined =
      target.kind === "sibling" ? ["resources", siblings.get(target.name)!] : target.kind === "undecided" ? ["resources"] : undefined;
    const found: ReadClass = { text: textOf(["body", ref.source, target.kind, keys ?? null]), condition };
    return { target, name: parsed.name, ...(keys ? { keys } : {}), found };
  };

  /**
   * A read by name — a CEL `resources.<name>` read, a module call: every
   * declaration of each name, present or absent, a present one held as its
   * identity and the places `placesOf` names in it, never whole; the named
   * shapes those places name, each as its own class; and, `onward`, the module calls its places
   * make read the same way in turn. Where a name is `own`'s, the site's own
   * declaration, its places are returned as reads of the site's region (by
   * projected keys) instead.
   */
  const nameReadClasses = (
    names: Iterable<string>,
    wit: World,
    placesOf: (declaration: ConditionedDeclaration, wit: World) => readonly Keys[],
    onward: boolean,
    own?: ConditionedDeclaration,
  ): { classes: ReadClass[]; reads: Keys[] } => {
    const texts: unknown[] = [];
    const classes: ReadClass[] = [];
    const reads: Keys[] = [];
    const named = new Set<string>();
    const shapes = new Set<string>();
    let condition = TRUE;
    const queue = [...names];
    while (queue.length > 0) {
      const name = queue.shift()!;
      if (named.has(name)) continue;
      named.add(name);
      for (const declaration of nameIndex.declarationsNamed(name)) {
        if (!declared(declaration, wit)) {
          condition = space.and(condition, space.not(declaration.condition));
          texts.push([name, null]);
          continue;
        }
        const identity = identityAt(declaration, wit);
        condition = space.and(condition, space.and(declaration.condition, identity.taken));
        texts.push([name, identity.value]);
        const places = placesOf(declaration, wit);
        if (declaration === own) reads.push(...places);
        else classes.push(...regionClasses(declaration, places, wit));
        const moduleNames = input.moduleNamesOf(declaration.manifest);
        for (const keys of places) {
          const at = placeAt(declaration, keys, wit);
          if (!at.present) continue;
          const value = project(at.node, wit).value;
          if (declaration === own) namesIn(value, shapes, false);
          if (!onward) continue;
          const reached = new Set<string>();
          const referenced = new Set<string>();
          namesIn(value, reached, true, moduleNames);
          namesIn(value, referenced, false);
          for (const callee of reached) if (!referenced.has(callee)) queue.push(callee);
        }
      }
    }
    classes.unshift({ text: textOf(["named", texts]), condition, covers: { named } });
    classes.push(...shapeClasses(shapes, wit));
    return { classes, reads };
  };

  /** The places a module call reads in a callable it names: its signature and
   *  its body, where its kind lets an instance declare them. */
  const callablePlaces = (declaration: ConditionedDeclaration, wit: World): Keys[] =>
    callableInstanceFields(input.schemaOf(project(declaration.manifest, wit).value as Record<string, any>, declaration.manifest)).map(
      (field) => [field],
    );
  /** The signature places among them: what typing a call reads. */
  const signaturePlaces = (declaration: ConditionedDeclaration, wit: World): Keys[] =>
    callablePlaces(declaration, wit).filter((keys) => keys[0] === "params" || keys[0] === "returns");
  /** What the calls `caller` writes read of their callees: each callee's
   *  signature, and the class the function index decides its flags in — never
   *  a callee's body, whose reach the index has already decided. */
  const callReadClasses = (
    caller: ResourceManifest,
    calls: Iterable<string>,
    wit: World,
    own?: ConditionedDeclaration,
  ): { classes: ReadClass[]; reads: Keys[] } => {
    const qualified = [...calls];
    const found = nameReadClasses(
      qualified.map((q) => q.slice(q.indexOf(".") + 1)),
      wit,
      signaturePlaces,
      false,
      own,
    );
    for (const q of qualified) found.classes.push(input.callClass(caller, q, wit));
    return found;
  };

  /** The declarations and views whose content may report observed state: a
   *  kind, at any depth and in any option, that may, and an optional resource
   *  input, which reads nullable whatever its kind. */
  const mayReport: ConditionedDeclaration[] = [];
  for (const declaration of [...union.declarations, ...union.views]) {
    const visit = (value: unknown): boolean => {
      if (isAlternatives(value)) return value.options.some((option) => option.present && visit(option.value));
      if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return false;
      if (Array.isArray(value)) return value.some(visit);
      const kind = (value as { kind?: unknown }).kind;
      if (typeof kind === "string" && input.mayReportObservedState(kind, declaration.manifest)) return true;
      return Object.values(value).some(visit);
    };
    if (isOptionalResourceInput(declaration.manifest) || visit(declaration.manifest)) mayReport.push(declaration);
  }

  /** Whether any declaration reports observed state, decided by every
   *  declaration and view that may report, held as it is at the witness — present with
   *  the same content, or absent — where it cannot differ. */
  const observedFlags = new Map<string, boolean>();
  const observedClasses = new Map<string, ReadClass>();
  const observedClass = (wit: World): ReadClass => {
    const text = worldText(wit);
    let known = observedClasses.get(text);
    if (!known) observedClasses.set(text, (known = observedClassAt(wit)));
    return known;
  };
  const observedClassAt = (wit: World): ReadClass => {
    let condition = TRUE;
    const present: ConditionedDeclaration[] = [];
    const contents: unknown[] = [];
    for (const declaration of mayReport) {
      if (!declared(declaration, wit)) {
        condition = space.and(condition, space.not(declaration.condition));
        contents.push(null);
        continue;
      }
      const projected = project(declaration.manifest, wit);
      condition = space.and(condition, space.and(declaration.condition, projected.taken));
      present.push(declaration);
      contents.push(projected.value);
    }
    const memo = textOf(contents);
    let flag = observedFlags.get(memo);
    if (flag === undefined) observedFlags.set(memo, (flag = input.reportsObservedState(present, wit)));
    return { text: textOf(["observed", flag]), condition, covers: { observed: flag } };
  };

  /** The names of the declarations referencing `declaration`, in any option. */
  const referrerNamesOf = new Map<ConditionedDeclaration, string[]>();
  const referrerNames = (declaration: ConditionedDeclaration): string[] => {
    let found = referrerNamesOf.get(declaration);
    if (found) return found;
    found = [];
    const name = declaration.manifest.metadata?.name;
    for (const other of declarations) {
      if (other === declaration || typeof name !== "string") continue;
      const reached = new Set<string>();
      namesIn(other.manifest, reached, false);
      const otherName = other.manifest.metadata?.name;
      if (typeof otherName === "string" && reached.has(name)) found.push(otherName);
    }
    referrerNamesOf.set(declaration, found);
    return found;
  };

  const { referrers } = input;
  /** What a referrers read holds of the slot at `keys` of a referrer: the
   *  reference there, as `place` reads it, or the identity of the declaration
   *  written inline there — never what that one holds. */
  const slotPlaces = (
    referrer: ConditionedDeclaration,
    keys: Keys,
    wit: World,
    place: ReadPlace = { kind: "value", keys },
  ): ReadPlace[] =>
    referrers.isDrawnOut(referrer, keys, wit)
      ? ["kind", "metadata"].map((member) => ({ kind: "value", keys: [...keys, member] }))
      : [place];

  /** Each of `views` as a referrer where it holds a reference, pushing on
   *  `classes` its identity, or its absence where the witness does not declare
   *  it. */
  const referringViews = (views: readonly CarryingView[], classes: ReadClass[], wit: World): ReferringPlace[] => {
    const out: ReferringPlace[] = [];
    for (const carrying of views) {
      const { view } = carrying;
      const name = view.manifest.metadata?.name;
      if ("undeclared" in carrying) {
        classes.push({ text: textOf(["view", name, null]), condition: space.not(view.condition) });
        continue;
      }
      const identity = identityAt(view, wit);
      classes.push({ text: textOf(["view", name, identity.value]), condition: space.and(view.condition, identity.taken) });
      for (const { unionKeys, place } of carrying.absent) {
        classes.push({ text: textOf(["slot", name, unionKeys, null]), condition: space.and(place.path, place.position) });
      }
      out.push(...carrying.referring);
    }
    return out;
  };

  const valuesAt = new WeakMap<object, { readonly value: unknown; readonly found: ReadClass }>();
  /** What the place at projected `keys` of `declaration`, there at `wit`,
   *  holds, read once per world. */
  const valueAtPlace = (declaration: ConditionedDeclaration, keys: Keys, wit: World): { readonly value: unknown; readonly found: ReadClass } => {
    const at = placeByProjectedKeys(union, declaration, keys, wit);
    let known = valuesAt.get(at);
    if (!known) {
      const projected = project(at.node, wit);
      const found: ReadClass = { text: textOf([at.unionKeys, projected.value]), condition: space.and(at.path, projected.taken) };
      valuesAt.set(at, (known = { value: projected.value, found }));
    }
    return known;
  };

  /** A place of `declaration`: its projected value, and — for a reference read
   *  — what it reads in the declarations the references there name, or — for a
   *  referrers read — in the declarations referencing `declaration`: the places
   *  its reader names in each. A place of `own`, the key's own
   *  declaration, a read reaches is pushed onto `ownReads` (projected keys)
   *  instead. */
  const placeClasses = (
    declaration: ConditionedDeclaration,
    place: ReadPlace,
    wit: World,
    ownReads?: OwnReads,
    /** The places of `declaration` whose scope a referrers read types. */
    scoped?: readonly Keys[],
  ): ReadClass[] => {
    if (place.kind === "tagged") return taggedClasses(declaration, place.keys, wit, ownReads);
    if (place.kind === "referrers") {
      const at = referrers.holding(declaration, place.at ?? [], wit);
      return namedReadClasses([{ referred: declaration, at, reads: place.reads, ...(scoped ? { scoped } : {}) }], wit, ownReads);
    }
    const at = placeAt(declaration, place.keys, wit);
    if (!at.present) return [{ text: textOf([at.keys, null]), condition: at.taken }];
    const { value, found: own } = valueAtPlace(declaration, place.keys, wit);
    if (place.kind === "value") return [own];
    const hop = { value, reads: place.reads, transitive: place.transitive, holder: declaration, at: place.keys };
    return [own, ...namedReadClasses([hop], wit, ownReads)];
  };

  /** What `read` reads for a key over `declaration`: its classes, and each
   *  place of `declaration` itself it reaches by name, pushed onto `reads` and
   *  classed as a place the key reads there. */
  const withOwnPlaces = (
    declaration: ConditionedDeclaration,
    reads: Keys[],
    wit: World,
    read: (ownReads: OwnReads) => ReadClass[],
  ): ReadClass[] => {
    const reached: Keys[] = [];
    const held = { reads: [] as Keys[], classes: [] as ReadClass[] };
    const classes = read({ own: declaration, reads: reached, held });
    reads.push(...reached, ...held.reads);
    return [...classes, ...held.classes, ...reached.flatMap((keys) => placeClasses(declaration, { kind: "value", keys }, wit))];
  };

  /** Which members of the object at projected `keys` of `declaration` hold a
   *  tagged value, and each such value: one class over what every member is —
   *  a tagged value itself, else a scalar, a reference, an object or a list
   *  alike — holding wherever each member is what it is at the witness, and
   *  the tagged members as places read; `ownReads` takes them for the key's
   *  own declaration. */
  const taggedClasses = (
    declaration: ConditionedDeclaration,
    keys: Keys,
    wit: World,
    ownReads?: OwnReads,
  ): ReadClass[] => {
    const at = placeAt(declaration, keys, wit);
    if (!at.present) return [{ text: textOf(["tagged", at.keys, null]), condition: at.taken }];
    /** What a member is, as this class tells members apart. */
    const what = (value: unknown): unknown =>
      value === undefined
        ? null
        : isTaggedSentinel(value) && !isRefSentinel(value)
          ? value
          : value !== null && typeof value === "object" && !isTaggedSentinel(value)
            ? "{}"
            : "-";
    /** Every value a union node may be, with the condition it is that. */
    const leaves = (value: unknown, held: Condition): { value: unknown; condition: Condition }[] =>
      isAlternatives(value)
        ? value.options.flatMap((option) =>
            leaves(option.present ? option.value : undefined, space.and(held, option.condition)),
          )
        : [{ value, condition: held }];
    /** What `value` is at the witness, and where it is that. */
    const alike = (value: unknown): { value: unknown; condition: Condition } => {
      let taken = value;
      while (isAlternatives(taken)) {
        const option = optionAt(taken, wit);
        taken = option?.present ? option.value : undefined;
      }
      if (!isAlternatives(value)) return { value: taken, condition: TRUE };
      const shown = textOf(what(taken));
      return {
        value: taken,
        condition: space.some(leaves(value, TRUE).filter((leaf) => textOf(what(leaf.value)) === shown).map((leaf) => leaf.condition)),
      };
    };
    const object = alike(at.node);
    let condition = space.and(at.taken, object.condition);
    const node = object.value;
    if (node === null || typeof node !== "object" || Array.isArray(node) || isTaggedSentinel(node)) {
      return [{ text: textOf(["tagged", at.keys, what(node)]), condition }];
    }
    const members: unknown[] = [];
    const tagged: Keys[] = [];
    for (const [member, field] of Object.entries(node as Record<string, unknown>)) {
      const found = alike(field);
      condition = space.and(condition, found.condition);
      members.push([member, what(found.value)]);
      if (isTaggedSentinel(found.value) && !isRefSentinel(found.value)) tagged.push([...keys, member]);
    }
    const shown: ReadClass = { text: textOf(["tagged", at.keys, members]), condition };
    if (ownReads?.own === declaration) {
      ownReads.reads.push(...tagged);
      return [shown];
    }
    return [shown, ...(tagged.length > 0 ? regionClasses(declaration, tagged, wit, true) : [])];
  };

  /** Where references naming `name` stand in `declaration`, in any option, by
   *  union keys. */
  const slotsNaming = new Map<ConditionedDeclaration, Map<string, Keys[]>>();
  const slotsOf = (declaration: ConditionedDeclaration, name: string): Keys[] => {
    let byName = slotsNaming.get(declaration);
    if (!byName) slotsNaming.set(declaration, (byName = new Map()));
    let found = byName.get(name);
    if (found) return found;
    found = [];
    const visit = (value: unknown, keys: Keys): void => {
      if (isAlternatives(value)) {
        for (const option of value.options) if (option.present) visit(option.value, keys);
        return;
      }
      if (isRefSentinel(value)) {
        const named = new Set<string>();
        namesIn(value, named, false);
        if (named.has(name)) found!.push(keys);
        return;
      }
      if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return;
      if (Array.isArray(value)) value.forEach((item, i) => visit(item, [...keys, i]));
      else for (const [key, field] of Object.entries(value)) visit(field, [...keys, key]);
    };
    visit(declaration.manifest, []);
    byName.set(name, found);
    return found;
  };

  /** A declaration as a reporter reads it, at the witness. */
  const referentAt = (target: ConditionedDeclaration, wit: World): Referent => {
    const value = project(target.manifest, wit).value as Record<string, any>;
    return {
      value,
      schema: input.schemaOf(value, target.manifest),
      shapeOf: (ref) => input.shapeOf(ref, wit),
      ...kindOfReferent(input, value, target.manifest),
    };
  };

  /**
   * What a read reads beyond the place it stands at, from each of `start`'s
   * hops: a reference hop's `value`, the projected value at its place, names
   * declarations by its references; a referrers hop names every declaration
   * referencing `referred`; a resolved hop reads the one declaration a
   * reference resolved to, whose outcome its caller holds. Every declaration of
   * each name, present or absent,
   * a present one held as its identity and the places the hop's `reads` names
   * in it — a referrer also as each place holding a reference to `referred` —
   * a named shape as its own class; a scope place read as
   * the annotations on the way to it read; and the places of each declaration
   * a reference at those places names in turn, as a reference place there
   * reads, or, `transitive`, by the same `reads`; and, `transitive`, the module
   * calls written there, read as a module call reads its callee. Never a
   * declaration whole but a reader's whole place. A place of
   * the key's own declaration goes to `ownReads` instead.
   */
  type ReadHop =
    | {
        readonly value: unknown;
        readonly reads: ReferentReads;
        readonly transitive: boolean;
        readonly holder: ConditionedDeclaration;
        /** Where `value` stands in `holder`, by projected keys: a template
         *  body's reference there names by the body's lookup. */
        readonly at?: Keys;
      }
    /** The declarations referencing `referred` — or, `at` its projected keys,
     *  the declaration written inline there — and their forward views; and,
     *  for a forward view, where its upstream writes what it holds at the
     *  places `scoped`, whose scope the read types. */
    | { readonly referred: ConditionedDeclaration; readonly at?: Keys; readonly reads: ReferrerReads; readonly scoped?: readonly Keys[] }
    /** Every declaration of the module declaring `coDeclaredOf` some
     *  configuration varies, identified; in each other one, the places `reads`
     *  names. One no configuration varies is the same in every key. */
    | { readonly coDeclaredOf: ConditionedDeclaration; readonly reads: ReferrerReads }
    | { readonly resolved: ConditionedDeclaration; readonly reads: ReferentReads; readonly transitive: boolean }
    /** A scope member a reference resolved to, as the union holds it, near
     *  the declaration holding the reference: read as places of the
     *  declaration holding the member. */
    | { readonly member: object; readonly near: ConditionedDeclaration; readonly reads: ReferentReads; readonly transitive: boolean };
  /** What a read by name gathers as its hops are read. */
  interface ReadSink {
    readonly classes: ReadClass[];
    /** Every name read by, each once. */
    readonly names: Set<string>;
    readonly shapes: Set<string>;
    readonly calls: Set<string>;
    /** The declarations whose referrers a hop read: each one's referrers are
     *  covered, wherever along the reads it was reached. */
    readonly referred: Set<string>;
    readonly queue: ReadHop[];
    readonly seen: Map<ConditionedDeclaration, Set<unknown>>;
    readonly ownReads?: OwnReads;
  }
  const readSink = (ownReads: ReadSink["ownReads"]): ReadSink => ({
    classes: [],
    names: new Set(),
    shapes: new Set(),
    calls: new Set(),
    referred: new Set(),
    queue: [],
    seen: new Map(),
    ...(ownReads ? { ownReads } : {}),
  });
  /** Each present declaration of `name`, and what they are. */
  const identifiedName = (name: string, wit: World): { readonly found: ReadClass; readonly present: readonly ConditionedDeclaration[] } => {
    const { identified } = worldReads(wit);
    let known = identified.get(name);
    if (known) return known;
    const values: unknown[] = [];
    const present: ConditionedDeclaration[] = [];
    let condition = TRUE;
    for (const target of nameIndex.declarationsNamed(name)) {
      if (!declared(target, wit)) {
        condition = space.and(condition, space.not(target.condition));
        values.push(null);
        continue;
      }
      const identity = identityAt(target, wit);
      condition = space.and(condition, space.and(target.condition, identity.taken));
      values.push(identity.value);
      present.push(target);
    }
    known = { found: { text: textOf(["named", name, values]), condition, covers: { named: [name] } }, present };
    identified.set(name, known);
    return known;
  };
  const identify = (sink: ReadSink, name: string, wit: World): readonly ConditionedDeclaration[] => {
    sink.names.add(name);
    return identifiedName(name, wit).present;
  };
  /** Whether `target` is read by `token` for the first time. */
  const once = (sink: ReadSink, target: ConditionedDeclaration, token: unknown): boolean => {
    const done = sink.seen.get(target) ?? new Set<unknown>();
    if (done.has(token)) return false;
    sink.seen.set(target, done.add(token));
    return true;
  };
  /** The places `places` of `target` read: held as its regions, a tagged
   *  one's members, a reference's and — `onward` — a value's references read
   *  on, a scope's annotations read, a referrers read queued. */
  const readIn = (
    sink: ReadSink,
    wit: World,
    target: ConditionedDeclaration,
    places: readonly (ReadPlace | ReferentPlace)[],
    onward?: { readonly reads: ReferentReads; readonly transitive: true },
    /** The places whose scope a referrers read among them types. */
    scoped?: readonly Keys[],
  ): void => {
    const { classes, queue, shapes, ownReads } = sink;
    const held: Keys[] = [];
    for (const p of places) {
      if (p.kind === "tagged") {
        classes.push(...taggedClasses(target, p.keys, wit, ownReads));
        continue;
      }
      if (p.kind === "referrers") {
        queue.push({ referred: target, at: referrers.holding(target, p.at ?? [], wit), reads: p.reads, ...(scoped ? { scoped } : {}) });
        continue;
      }
      if (p.kind === "scope") {
        if (!once(sink, target, `scope ${textOf(p.keys)}`)) continue;
        const projected = projectedWhole(target, wit);
        const along = nodesAlong(projected, p.keys, target.manifest, shapes, wit);
        for (const { node } of along) {
          for (const [keyword, value] of Object.entries(node)) if (keyword.startsWith("x-telo-")) namesIn(value, shapes, false);
        }
        const at = textOf(p.keys);
        const annotated = annotationPlaces(along, p.keys, projected, target.manifest);
        readIn(
          sink,
          wit,
          target,
          annotated.flatMap((place) =>
            (place.kind === "value" || place.kind === "reference") && textOf(place.keys) === at ? slotPlaces(target, p.keys, wit, place) : [place],
          ),
          undefined,
          scopedPlaces(p.keys, annotated),
        );
        continue;
      }
      held.push(p.keys);
      const next = p.kind === "reference" ? { reads: p.reads, transitive: p.transitive } : onward;
      if (!next) continue;
      const at = placeAt(target, p.keys, wit);
      if (at.present) queue.push({ value: valueAtPlace(target, p.keys, wit).value, ...next, holder: target, at: p.keys });
    }
    if (ownReads?.own === target) ownReads.reads.push(...held);
    else classes.push(...regionClasses(target, held, wit, true));
  };
  /** One hop over the declarations referencing another, read alone. */
  interface ReferrersRead {
    readonly sink: ReadSink;
    /** What the places it read of the key's own declaration hold. */
    readonly own: readonly ReadClass[];
    /** The declarations a place of which was read and is not there, a choice
     *  moving a list step on the way to it. */
    readonly absentIn: ReadonlySet<ConditionedDeclaration>;
  }
  type ReferrersHop = Extract<ReadHop, { readonly referred: ConditionedDeclaration }>;
  const hopTexts = new WeakMap<ReferrersHop, string>();
  /** {@link readReferrers} of `hop`, read once per world for every key over
   *  `own` whose chain of holders passes it. */
  const referrersRead = (hop: ReferrersHop, wit: World, own: ConditionedDeclaration | undefined): ReferrersRead => {
    const { referrers: known } = worldReads(wit);
    let byOwn = known.get(hop.referred);
    if (!byOwn) known.set(hop.referred, (byOwn = new Map()));
    let byReads = byOwn.get(own);
    if (!byReads) byOwn.set(own, (byReads = new WeakMap()));
    let byHop = byReads.get(hop.reads);
    if (!byHop) byReads.set(hop.reads, (byHop = new Map()));
    // Only a forward view's hop reads where its upstream writes them.
    const scoped = viewSites.has(hop.referred) ? hop.scoped : undefined;
    let text = hopTexts.get(hop);
    if (text === undefined) hopTexts.set(hop, (text = `${keysText(hop.at ?? [])}${scoped ? ` ${textOf(scoped)}` : ""}`));
    const held = byHop.get(text);
    // An absent place of the declaration the key's anchor stands in is
    // conditioned by that anchor.
    if (held && !(keyAnchor && held.absentIn.has(keyAnchor.declaration))) return held;
    const before = absentIn;
    absentIn = new Set();
    try {
      const sink = readSink(own ? { own, reads: [] } : undefined);
      readReferrers(sink, scoped ? hop : { referred: hop.referred, reads: hop.reads, ...(hop.at ? { at: hop.at } : {}) }, wit);
      const places = own && sink.ownReads ? sink.ownReads.reads.flatMap((keys) => placeClasses(own, { kind: "value", keys }, wit)) : [];
      const read: ReferrersRead = { sink, own: places, absentIn };
      if (!(keyAnchor && absentIn.has(keyAnchor.declaration))) byHop.set(text, read);
      return read;
    } finally {
      for (const each of absentIn) before?.add(each);
      absentIn = before;
    }
  };
  /** What one referrer holds for a reader. */
  interface CallerRead extends Pick<ReadSink, "shapes" | "queue" | "ownReads"> {
    readonly classes: readonly ReadClass[];
    /** {@link ReferrersRead.absentIn}. */
    readonly absentIn: ReadonlySet<ConditionedDeclaration>;
  }
  /** What `reads` reads of `caller`, once per world for every hop reaching it. */
  const callerRead = (caller: ReferringPlace, reads: ReferrerReads, wit: World, own: boolean): CallerRead => {
    const { callers } = worldReads(wit);
    let byTarget = callers.get(reads);
    if (!byTarget) callers.set(reads, (byTarget = new Map()));
    let byPlace = byTarget.get(caller.target);
    if (!byPlace) byTarget.set(caller.target, (byPlace = new Map()));
    const text = `${own ? "own " : ""}${keysText(caller.within)} ${caller.slots.map(keysText).join(" ")}`;
    const forKey = (read: CallerRead) => keyAnchor !== undefined && read.absentIn.has(keyAnchor.declaration);
    let read = byPlace.get(text);
    const before = absentIn;
    if (!read || forKey(read)) {
      absentIn = new Set();
      try {
        const sink = readSink(own ? { own: caller.target, reads: [] } : undefined);
        const value = valueAt(projectedWhole(caller.target, wit), caller.within) as Record<string, any>;
        const places = reads({
          value,
          schema: input.schemaOf(value, caller.target.manifest),
          shapeOf: (shape) => input.shapeOf(shape, wit),
          ...kindOfReferent(input, value, caller.target.manifest),
          slots: caller.slots.map((keys) => keys.slice(caller.within.length)),
        });
        const held: ReadPlace[] = caller.slots.flatMap((keys) => slotPlaces(caller.target, keys, wit));
        for (const place of places) {
          if (place.kind === "referrers") sink.queue.push({ referred: caller.target, at: caller.within, reads: place.reads });
          else held.push({ ...place, keys: [...caller.within, ...place.keys] } as ReadPlace);
        }
        readIn(sink, wit, caller.target, held);
        read = { classes: gathered(sink.classes), shapes: sink.shapes, queue: sink.queue, absentIn, ...(sink.ownReads ? { ownReads: sink.ownReads } : {}) };
        if (!forKey(read)) byPlace.set(text, read);
      } finally {
        absentIn = before;
      }
    }
    for (const each of read.absentIn) absentIn?.add(each);
    return read;
  };
  /** Whether anything calls the view `declaration` is, where that varies. */
  const calledClass = (declaration: ConditionedDeclaration, wit: World): ReadClass[] => {
    if (!viewSites.has(declaration)) return [];
    const { called, condition } = referrers.isCalled(declaration as ConditionedView, wit);
    return condition === TRUE ? [] : [{ text: textOf(["called", declaration.manifest.metadata?.name, called]), condition }];
  };
  /** The hop `next` over the declarations referencing one, into `sink`. */
  const readReferrers = (sink: ReadSink, next: ReferrersHop, wit: World): void => {
    const name = next.referred.manifest.metadata?.name;
    if (typeof name !== "string") return;
    const { classes } = sink;
    const inline = next.at ?? [];
    const identity = referredIdentity(name, inline);
    sink.referred.add(identity);
    /** Each declaration referencing it: a declaration of the union, where
     *  in it the referrer stands — a declaration written inline there —
     *  and the places of its references, by projected keys. */
    const callers: (ReferringPlace & { readonly upstream?: true })[] = [];
    classes.push(...calledClass(next.referred, wit));
    if (inline.length > 0) {
      // Written inline: referenced by the declaration it is written in.
      const within = referrers.enclosing(next.referred, inline, wit);
      callers.push({ target: next.referred, within, slots: [inline] });
      // And, for what a view holds of its consumer, by the consumer's own slot.
      const slot = referrers.consumerSlot(next.referred, within, inline, wit);
      if (slot) callers.push(slot);
    } else {
      if (viewSites.has(next.referred)) {
        const call = entryCallClass((next.referred as ConditionedView).call, witnessDecider(space, wit), space);
        if (call) classes.push({ text: textOf(["call", name, call.given === undefined ? null : [call.given]]), condition: call.condition });
      }
      callers.push(...referringViews(referrers.viewsAimedAt(next.referred, wit), classes, wit));
      for (const referrer of referrerNames(next.referred)) {
        for (const target of identify(sink, referrer, wit)) {
          const slots: Keys[] = [];
          for (const unionKeys of slotsOf(target, name)) {
            const at = placeByUnionKeys(union, target, unionKeys, wit);
            if (at.present) slots.push(at.at);
            else classes.push({ text: textOf(["slot", target.manifest.metadata?.name, unionKeys, null]), condition: space.and(at.path, at.position) });
          }
          callers.push(...referrers.referringAt(target, slots, wit));
        }
      }
    }
    for (const keys of next.scoped ?? []) {
      const place = referrers.upstreamPlace(next.referred, inline, keys, wit);
      if (place) callers.push({ ...place, upstream: true });
    }
    // And every forward view of each carrying the reference forward.
    for (let i = 0; i < callers.length; i++) {
      const caller = callers[i]!;
      if (!once(sink, caller.target, textOf([caller.within, caller.slots]))) continue;
      classes.push(...calledClass(caller.target, wit));
      const held = callerRead(caller, next.reads, wit, sink.ownReads?.own === caller.target);
      classes.push(...held.classes);
      for (const shape of held.shapes) sink.shapes.add(shape);
      sink.queue.push(...held.queue);
      sink.ownReads?.reads.push(...(held.ownReads?.reads ?? []));
      if (!caller.upstream) callers.push(...referringViews(referrers.viewsCarrying(caller.target, caller.within, caller.slots, wit), classes, wit));
    }
  };
  /** `classes` as one reading, for every key taking all of them: one text and
   *  condition, the places they cover joined, any other cover as its own. */
  const gathered = (classes: readonly ReadClass[]): readonly ReadClass[] => {
    if (classes.length < 2) return classes;
    const texts = new Set<number>();
    const covers = new Set<Cover>();
    const parts = new Map<ConditionedDeclaration, Map<string, Keys>>();
    let condition = TRUE;
    for (const each of new Set(classes)) {
      texts.add(classTextId(each.text));
      condition = space.and(condition, each.condition);
      if (!each.covers) continue;
      const { parts: held, ...others } = each.covers;
      if (Object.keys(others).length > 0) covers.add(others);
      for (const { declaration, roots } of held ?? []) {
        let known = parts.get(declaration);
        if (!known) parts.set(declaration, (known = new Map()));
        for (const keys of roots) known.set(keysText(keys), keys);
      }
    }
    return [
      { text: textOf(["gathered", ...texts]), condition, covers: { parts: [...parts].map(([declaration, held]) => ({ declaration, roots: [...held.values()] })) } },
      ...[...covers].map((each): ReadClass => ({ text: "", condition: TRUE, covers: each })),
    ];
  };
  /** What a hop over the declarations referencing one reaches by hops of its
   *  own kind alone, itself included. */
  interface ReferrersReach {
    readonly reads: ReadonlySet<ReferrersRead>;
    readonly classes: readonly ReadClass[];
    readonly names: ReadonlySet<string>;
    readonly shapes: ReadonlySet<string>;
    readonly referred: ReadonlySet<string>;
    /** Of the key's own declaration: the places read, and what they hold. */
    readonly ownReads: readonly Keys[];
    readonly own: readonly ReadClass[];
    /** The hops of any other kind. */
    readonly rest: readonly ReadHop[];
  }
  const isReferrersHop = (hop: ReadHop): hop is ReferrersHop => "referred" in hop;
  /** The hops each read hands on to, each once. */
  const handedTo = new WeakMap<ReferrersRead, readonly ReferrersRead[]>();
  /** Every hop reached from a read, itself first. */
  const reached = new WeakMap<ReferrersRead, ReadonlySet<ReferrersRead>>();
  const reaches = new WeakMap<ReferrersRead, ReferrersReach>();
  /**
   * What `start` reaches, joined once for every key reading it — a chain of
   * holders is met once per way through it, and each holder's hop reaches all of
   * its own. Undefined where a read on the way holds only for the key being read.
   */
  const reachOf = (start: ReferrersRead, wit: World, own: ConditionedDeclaration | undefined): ReferrersReach | undefined => {
    const anchored = (read: ReferrersRead): boolean => keyAnchor !== undefined && read.absentIn.has(keyAnchor.declaration);
    const known = reaches.get(start);
    if (known) return keyAnchor && [...known.reads].some(anchored) ? undefined : known;
    const nextOf = (read: ReferrersRead): readonly ReferrersRead[] | undefined => {
      const found = handedTo.get(read);
      if (found) return found.some(anchored) ? undefined : found;
      const next = [...new Set(read.sink.queue.filter(isReferrersHop).map((hop) => referrersRead(hop, wit, own)))];
      if (next.some(anchored)) return undefined;
      handedTo.set(read, next);
      return next;
    };
    /** Every read `from` reaches, one already followed taken whole. */
    const follow = (from: ReferrersRead): Set<ReferrersRead> | undefined => {
      const found = new Set([from]);
      for (const read of found) {
        const whole = reached.get(read);
        if (whole) {
          for (const each of whole) found.add(each);
          continue;
        }
        const next = nextOf(read);
        if (!next) return undefined;
        for (const each of next) found.add(each);
      }
      return found;
    };
    const found = follow(start);
    if (!found) return undefined;
    // The furthest first, so each takes whole what it hands on to.
    for (const read of [...found].reverse()) {
      if (reached.has(read)) continue;
      const each = follow(read);
      if (!each) return undefined;
      reached.set(read, each);
    }
    const reads = reached.get(start)!;
    if (keyAnchor && [...reads].some(anchored)) return undefined;
    const names = new Set<string>();
    const shapes = new Set<string>();
    const referred = new Set<string>();
    const ownReads = new Map<string, Keys>();
    const rest: ReadHop[] = [];
    for (const { sink } of reads) {
      for (const each of sink.names) names.add(each);
      for (const each of sink.shapes) shapes.add(each);
      for (const each of sink.referred) referred.add(each);
      for (const keys of sink.ownReads?.reads ?? []) ownReads.set(keysText(keys), keys);
      rest.push(...sink.queue.filter((hop) => !isReferrersHop(hop)));
    }
    const all = [...reads];
    const reach: ReferrersReach = {
      reads,
      classes: gathered(all.flatMap(({ sink }) => sink.classes)),
      names,
      shapes,
      referred,
      ownReads: [...ownReads.values()],
      own: gathered(all.flatMap((read) => read.own)),
      rest,
    };
    reaches.set(start, reach);
    return reach;
  };
  const namedReadClasses = (
    start: readonly ReadHop[],
    wit: World,
    ownReads?: OwnReads,
  ): ReadClass[] => {
    const sink = readSink(ownReads);
    const { classes, queue, shapes, calls } = sink;
    // The shapes read with every shape their content names.
    const followed = new Set<string>();
    queue.push(...start);
    const read = new Set<ReferrersRead>();
    while (queue.length > 0) {
      const next = queue.shift()!;
      if ("member" in next) {
        const found = memberAt(next.member, next.near, wit);
        if (!once(sink, found.holder, `member ${textOf(found.at)} ${readsIdOf(next.reads)}`)) continue;
        const value = project(placeByProjectedKeys(union, found.holder, found.at, wit).node, wit).value as Record<string, any>;
        const places = next.reads({
          value,
          schema: input.schemaOf(value, found.holder.manifest),
          shapeOf: (shape) => input.shapeOf(shape, wit),
          ...kindOfReferent(input, value, found.holder.manifest),
        });
        readIn(
          sink,
          wit,
          found.holder,
          [
            { kind: "value", keys: [...found.at, "metadata"] },
            ...places.map((place) => placedAt(place, found.at)),
          ],
          next.transitive ? { reads: next.reads, transitive: true } : undefined,
        );
        continue;
      }
      if ("resolved" in next) {
        const target = next.resolved;
        const name = target.manifest.metadata?.name;
        if (input.isNamedShape(target.manifest)) {
          if (typeof name === "string") (readsThroughShapes(next.reads) ? followed : shapes).add(name);
          continue;
        }
        if (!once(sink, target, next.reads)) continue;
        readIn(sink, wit, target, next.reads(referentAt(target, wit)), next.transitive ? { reads: next.reads, transitive: true } : undefined);
        continue;
      }
      if ("coDeclaredOf" in next) {
        const module = moduleOf(next.coDeclaredOf.manifest);
        for (const name of varyingModuleNames(union, input.holdsCutPoint).get(module) ?? []) {
          for (const target of identify(sink, name, wit)) {
            if (target === next.coDeclaredOf || !once(sink, target, `coDeclared ${readsIdOf(next.reads)}`)) continue;
            readIn(sink, wit, target, next.reads({ ...referentAt(target, wit), slots: [] }));
          }
        }
        continue;
      }
      if ("referred" in next) {
        const found = referrersRead(next, wit, ownReads?.own);
        if (read.has(found)) continue;
        const { sink: hop } = found;
        const whole = reachOf(found, wit, ownReads?.own);
        for (const each of whole?.reads ?? [found]) read.add(each);
        classes.push(...(whole ?? hop).classes);
        for (const name of (whole ?? hop).names) sink.names.add(name);
        for (const shape of (whole ?? hop).shapes) shapes.add(shape);
        for (const each of (whole ?? hop).referred) sink.referred.add(each);
        queue.push(...(whole?.rest ?? hop.queue));
        const own = whole?.ownReads ?? hop.ownReads?.reads ?? [];
        if (ownReads?.held) {
          ownReads.held.reads.push(...own);
          ownReads.held.classes.push(...(whole ?? found).own);
        } else ownReads?.reads.push(...own);
        continue;
      }
      const names = new Set(namesOfValue(next.value, next.holder, false));
      if (next.transitive) {
        for (const callee of namesOfValue(next.value, next.holder, true)) if (!names.has(callee)) calls.add(callee);
      }
      // A reference a template body holds names a sibling entry first: read
      // as a place of the definition holding it, never by name.
      if (next.at !== undefined && TEMPLATE_BODY_FIELDS.includes(String(next.at[0]))) {
        for (const ref of refsIn(next.value)) {
          const body = bodyTargetOf(next.holder, ref, wit);
          if (!body) continue;
          classes.push(body.found);
          if (!body.keys) continue;
          if (body.target.kind === "sibling") names.delete(body.name);
          const holder = next.holder;
          if (!once(sink, holder, `body ${readsIdOf(next.reads)} ${textOf(body.keys)}`)) continue;
          const entry = placeAt(holder, body.keys, wit);
          if (!entry.present) continue;
          const value = project(entry.node, wit).value as Record<string, any>;
          if (body.target.kind !== "sibling") {
            readIn(sink, wit, holder, [{ kind: "value", keys: body.keys }]);
            continue;
          }
          const places = next.reads({
            value,
            schema: input.schemaOf(value, holder.manifest),
            shapeOf: (shape) => input.shapeOf(shape, wit),
            ...kindOfReferent(input, value, holder.manifest),
          });
          readIn(
            sink,
            wit,
            holder,
            [
              { kind: "value", keys: [...body.keys, "kind"] },
              { kind: "value", keys: [...body.keys, "metadata"] },
              ...places.map((place) => placedAt(place, body.keys!)),
            ],
            next.transitive ? { reads: next.reads, transitive: true } : undefined,
          );
        }
      }
      // A CEL site reads a callable's declared result through the engine: a
      // named shape it names is a boundary of the site's key.
      const result = celKey && next.at?.length === 1 && next.at[0] === "returns" && callablePlaces(next.holder, wit).some((keys) => keys[0] === "returns");
      for (const name of names) {
        for (const target of identify(sink, name, wit)) {
          if (input.isNamedShape(target.manifest)) {
            if (readsThroughShapes(next.reads)) followed.add(name);
            else if (!result) shapes.add(name);
            continue;
          }
          if (!once(sink, target, next.reads)) continue;
          readIn(sink, wit, target, next.reads(referentAt(target, wit)), next.transitive ? { reads: next.reads, transitive: true } : undefined);
        }
      }
    }
    if (sink.referred.size > 0) classes.unshift({ text: "", condition: TRUE, covers: { referrers: sink.referred } });
    classes.unshift(...[...sink.names].map((name) => identifiedName(name, wit).found));
    if (calls.size > 0) {
      const found = nameReadClasses(calls, wit, callablePlaces, true, ownReads?.own);
      classes.push(...found.classes);
      ownReads?.reads.push(...found.reads);
    }
    for (const name of shapesThrough(followed, wit)) shapes.add(name);
    classes.push(...shapeClasses(shapes, wit));
    return classes;
  };

  // --- Steps --------------------------------------------------------------
  /** An object of the union at the witness, but one member. */
  const projectExcept = (object: Record<string, unknown>, except: string, wit: World): { value: unknown; taken: Condition } => {
    const value: Record<string, unknown> = {};
    let held = TRUE;
    for (const [key, field] of Object.entries(object)) {
      if (key === except) continue;
      const projected = project(field, wit);
      held = space.and(held, projected.taken);
      if (projected.present) value[key] = projected.value;
    }
    return { value, taken: held };
  };

  /** The names of the objects written beneath each union node. */
  const namesBeneath = new WeakMap<object, ReadonlySet<string>>();
  const namedWithin = (value: unknown): ReadonlySet<string> => {
    if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return new Set();
    const known = namesBeneath.get(value);
    if (known) return known;
    const out = new Set<string>();
    if (isAlternatives(value)) {
      for (const option of value.options) for (const name of namedWithin(option.value)) out.add(name);
    } else {
      if (!Array.isArray(value) && typeof (value as { name?: unknown }).name === "string") {
        out.add((value as { name: string }).name);
      }
      for (const field of Array.isArray(value) ? value : Object.values(value)) {
        for (const name of namedWithin(field)) out.add(name);
      }
    }
    namesBeneath.set(value, out);
    return out;
  };

  /** The ordered names of the objects written beneath a union node, each
   *  choice's options in turn: what tells whether a choice decides the names. */
  const nameOrders = new WeakMap<object, string>();
  const nameOrderWithin = (value: unknown): string => {
    if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return "";
    const known = nameOrders.get(value);
    if (known !== undefined) return known;
    let out: string;
    if (isAlternatives(value)) out = `(${value.options.map((option) => (option.present ? nameOrderWithin(option.value) : "-")).join("|")})`;
    else {
      const parts: string[] = [];
      const name = Array.isArray(value) ? undefined : (value as { name?: unknown }).name;
      if (typeof name === "string") parts.push(JSON.stringify(name));
      else if (isAlternatives(name)) parts.push(textOf(name.options.map((option) => (option.present ? option.value : null))));
      for (const field of Array.isArray(value) ? value : Object.values(value)) {
        const inner = nameOrderWithin(field);
        if (inner !== "") parts.push(inner);
      }
      out = parts.length === 0 ? "" : `[${parts.join(",")}]`;
    }
    nameOrders.set(value, out);
    return out;
  };

  /** The names the `steps` record of `declaration` at `root` lists at the
   *  witness — read off its projection by the one step-name reader — and the
   *  options deciding them: the names only, never a step's content. */
  const stepRecordAt = (
    declaration: ConditionedDeclaration,
    projected: Record<string, unknown>,
    root: Keys,
    wit: World,
  ): {
    names: readonly string[] | undefined;
    namesClass: () => ReadClass;
    /** Each step the record lists: its name, its projected keys in the
     *  declaration and the field holding its value, where it has one. */
    steps: readonly { name: string; keys: Keys; valueField?: string }[];
  } => {
    const holder = valueAt(projected, root) as Record<string, any> | undefined;
    const schema = holder && typeof holder === "object" ? input.schemaOf(holder, declaration.manifest) : undefined;
    const names = schema ? stepRecordNames(holder!, schema) : undefined;
    const body = schema ? stepRecordBodies(holder!, schema).find((each) => each.entries.some((e) => e.form !== "none")) : undefined;
    const steps = (body?.entries ?? [])
      .filter((entry) => entry.form !== "none")
      .map((entry) => ({
        name: entry.name,
        keys: [...root, ...parseKeys(entry.stepPath)],
        ...(entry.form === "pure" && body!.slot.value ? { valueField: body!.slot.value } : {}),
      }));
    const namesClass = (): ReadClass => {
      const at = placeByProjectedKeys(union, declaration, root, wit);
      let condition = TRUE;
      const visit = (value: unknown): void => {
        if (isAlternatives(value)) {
          const option = optionAt(value, wit);
          if (!option) return;
          const orders = new Set(value.options.map((each) => (each.present ? nameOrderWithin(each.value) : "-")));
          if (orders.size > 1) condition = space.and(condition, option.condition);
          if (option.present) visit(option.value);
          return;
        }
        if (value === null || typeof value !== "object" || isTaggedSentinel(value) || nameOrderWithin(value) === "") return;
        for (const field of Array.isArray(value) ? value : Object.values(value)) visit(field);
      };
      if (at.present) visit(at.node);
      return { text: textOf(["step names", names ?? null]), condition };
    };
    return { names, namesClass, steps };
  };

  /** The site at `unionKeys` of `declaration` whose options are taken at the
   *  witness. */
  const siteAt = (declaration: ConditionedDeclaration, unionKeys: Keys, wit: World): UnionSite | undefined => {
    const text = textOf(unionKeys);
    return sites.find(
      (site) =>
        site.declaration === declaration &&
        textOf(site.unionKeys) === text &&
        site.options.every((option) => taken(option.condition, option.path, wit)),
    );
  };

  /** Every step object named `name` in `declaration` at the witness, and the
   *  condition of every option deciding whether one is there. */
  const stepObjects = (
    declaration: ConditionedDeclaration,
    name: string,
    wit: World,
  ): { objects: { object: Record<string, unknown>; unionKeys: Keys }[]; taken: Condition } => {
    const objects: { object: Record<string, unknown>; unionKeys: Keys }[] = [];
    let held = TRUE;
    const visit = (value: unknown, unionKeys: Keys): void => {
      if (!namedWithin(value).has(name)) return;
      if (isAlternatives(value)) {
        const option = optionAt(value, wit);
        if (!option) return;
        held = space.and(held, option.condition);
        if (option.present) visit(option.value, unionKeys);
        return;
      }
      if (value === null || typeof value !== "object") return;
      if (Array.isArray(value)) {
        value.forEach((item, i) => visit(item, [...unionKeys, i]));
        return;
      }
      const record = value as Record<string, unknown>;
      if (record.name === name) objects.push({ object: record, unionKeys });
      for (const [key, field] of Object.entries(record)) visit(field, [...unionKeys, key]);
    };
    visit(declaration.manifest, []);
    return { objects, taken: held };
  };

  // --- Reads ----------------------------------------------------------------
  const stepReaders = new Map<UnionSite, Set<UnionSite>>();
  const treeOf = new Map<UnionSite, TreeReads>();
  for (const site of sites) {
    treeOf.set(site, site.example ? NO_READS : treeReads(site.engine, site.source, input.moduleNamesOf(site.declaration.manifest)));
  }

  /** The names of the objects at each union path of a declaration, in any of
   *  its options. */
  const objectNames = new Map<ConditionedDeclaration, Map<string, Set<string>>>();
  const objectNamesOf = (declaration: ConditionedDeclaration): Map<string, Set<string>> => {
    const known = objectNames.get(declaration);
    if (known) return known;
    const out = new Map<string, Set<string>>();
    const visit = (value: unknown, unionKeys: Keys): void => {
      if (isAlternatives(value)) {
        for (const option of value.options) if (option.present) visit(option.value, unionKeys);
        return;
      }
      if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return;
      if (Array.isArray(value)) {
        value.forEach((item, i) => visit(item, [...unionKeys, i]));
        return;
      }
      const name = (value as { name?: unknown }).name;
      if (typeof name === "string") {
        const text = textOf(unionKeys);
        out.set(text, (out.get(text) ?? new Set()).add(name));
      }
      for (const [key, field] of Object.entries(value)) visit(field, [...unionKeys, key]);
    };
    visit(declaration.manifest, []);
    objectNames.set(declaration, out);
    return out;
  };

  /** The producers a site's step reads may name, whatever the configuration. */
  const producersOf = (site: UnionSite): Set<UnionSite> => {
    const known = stepReaders.get(site);
    if (known) return known;
    const out = new Set<UnionSite>();
    stepReaders.set(site, out);
    const names = new Set<string>();
    let whole = false;
    for (const chain of treeOf.get(site)!.chains) {
      if (chain[0] !== "steps") continue;
      if (chain.length < 2 || chain[1] === INDEX_SEGMENT) whole = true;
      else names.add(chain[1]!);
    }
    if (!whole && names.size === 0) return out;
    const named = objectNamesOf(site.declaration);
    for (const other of sites) {
      if (other === site || other.declaration !== site.declaration) continue;
      if (other.unionKeys[other.unionKeys.length - 1] !== "value") continue;
      const holders = named.get(textOf(other.unionKeys.slice(0, -1)));
      if (holders && (whole || [...holders].some((n) => names.has(n)))) out.add(other);
    }
    return out;
  };

  // Strongly connected groups of step reads read each other by content.
  const group = new Map<UnionSite, number>();
  {
    let counter = 0;
    const index = new Map<UnionSite, number>();
    const low = new Map<UnionSite, number>();
    const stack: UnionSite[] = [];
    const onStack = new Set<UnionSite>();
    let groups = 0;
    const strong = (v: UnionSite): void => {
      index.set(v, counter);
      low.set(v, counter);
      counter++;
      stack.push(v);
      onStack.add(v);
      for (const w of producersOf(v)) {
        if (!index.has(w)) {
          strong(w);
          low.set(v, Math.min(low.get(v)!, low.get(w)!));
        } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
      if (low.get(v) === index.get(v)) {
        let member: UnionSite;
        const id = groups++;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          group.set(member, id);
        } while (member !== v);
      }
    };
    for (const site of sites) if (!index.has(site)) strong(site);
  }

  const solved = new Map<string, SolvedKey[]>();
  /** The output type each judged key of a producer yields. */
  /** Each judged key's producer fact, and the facts as comparable identities. */
  const factOf = new WeakMap<SolvedKey, StepFact>();
  const factIdentities = new FactIdentities();
  /** The fact `producer`'s judged key `key` gives its readers. */
  const keyFact = (producer: UnionSite, key: SolvedKey): StepFact => {
    const known = factOf.get(key);
    if (known) return known;
    if (!judgedKeys.has(key)) throw new Error(`internal: the producer ${producer.id} was read before its key was judged.`);
    const facts = key.verdict.facts[0];
    const fact = producerFact(producer.engine, facts?.checkedType, facts?.produced);
    factOf.set(key, fact);
    return fact;
  };

  /** Each union site's own keys: one written place may be several sites. */
  const siteKeys = new Map<UnionSite, SolvedKey[]>();
  const sitesOfId = new Map<string, UnionSite[]>();
  for (const site of sites) sitesOfId.set(site.id, [...(sitesOfId.get(site.id) ?? []), site]);
  // A branch no configuration takes is read where its run reads it: its
  // baseline — fixed by the whole space, whatever `within` keeps — with the
  // branch forced. Its REACH is the sites of the declarations holding its
  // choice, or lying in it, whose region holds the forced branch there: each
  // judged once there, and nothing else asked for in its run.
  const deadWitnesses = new Map<DeadBranch, World>();
  const deadWitness = (branch: DeadBranch): World => {
    let witness = deadWitnesses.get(branch);
    if (!witness) {
      witness = branch.world;
      deadWitnesses.set(branch, witness);
    }
    return witness;
  };
  const throughBranch = (path: readonly ChoiceStep[], branch: DeadBranch): boolean =>
    path.some((step) => step.sentinel === branch.sentinel && step.branch === branch.branch);
  /** The key of a site some configuration takes, read where the run of a
   *  branch no configuration takes reads it outside its reach: a WHOLE-CARE
   *  key, judged at that witness for the whole space and read there lazily for
   *  its facts alone — never a marker's answer, no branch its own. A key judged
   *  for the configurations kept never answers there, by text or by condition:
   *  its door held fixed what the kept configurations do not vary, which the
   *  witness may vary. Whole-care keys of the site with the same text are one:
   *  each is judged once, whichever witness reaches it first. */
  const wholeCare = new Map<UnionSite, Map<World, SolvedKey | null>>();
  const wholeCareKeyOf = (site: UnionSite, wit: World): SolvedKey | undefined => {
    let byWitness = wholeCare.get(site);
    if (!byWitness) wholeCare.set(site, (byWitness = new Map()));
    const known = byWitness.get(wit);
    if (known !== undefined) return known ?? undefined;
    if (!taken(site.condition, [...site.declaration.path, ...site.options.flatMap((option) => option.path)], wit)) {
      byWitness.set(wit, null);
      return undefined;
    }
    const found = keyAt(site, wit);
    const keys = siteKeys.get(site) ?? [];
    const within = site.declaration.manifest;
    const shared = keys.find((key) => key.wholeCare && answersAt(key, found.text, within, wit));
    if (shared) {
      byWitness.set(wit, shared);
      return shared;
    }
    const key: SolvedKey = { text: found.text, condition: FALSE, verdict: { diagnostics: [], facts: [] }, wholeCare: true };
    const { region } = regionOfKey(site, wit, found.region);
    judge(site, site.declaration, key, wit, found.coverage, region, site.unionKeys);
    settleCell(key, found.text, within, wit);
    byWitness.set(wit, key);
    siteKeys.set(site, [...keys, key]);
    solved.set(site.id, [...(solved.get(site.id) ?? []), key]);
    return key;
  };
  /** The key of `site` a run of the branch `dead` reads at its witness: the
   *  site's own key there when it lies in the branch, else its whole-care key —
   *  the one lookup every family's read at a forced witness goes through. */
  const forcedKeyOf = (site: UnionSite, dead: DeadBranch, wit: World): SolvedKey | undefined => {
    const key = site.dead
      ? siteKeys.get(site)?.find((k) => k.dead === site.dead!.branch)
      : (siteKeys.get(site)?.find((k) => k.dead === dead) ?? wholeCareKeyOf(site, wit));
    if (key) reportForcedRead(site, key);
    return key;
  };
  const reportForcedRead = (site: UnionSite, key: SolvedKey): void => {
    if (observingKeyCosts()) reportKeyCost({ kind: "forced-read", site: site.id, text: key.text, role: key.dead ? "dead" : key.wholeCare ? "whole-care" : "live" });
  };
  /** The key of `site` at a configuration a narrowed analysis leaves out. */
  const leftOutKeyOf = (site: UnionSite, wit: World): SolvedKey | undefined => {
    const key = wholeCareKeyOf(site, wit);
    if (key) reportForcedRead(site, key);
    return key;
  };
  /** The dead branch whose run reads a witness forcing choices. */
  const forcingBranchOf = (wit: World): DeadBranch | undefined =>
    wit.forcing ? deadBranches.find((entry) => sameForcing(entry.forcing, wit.forcing!)) : undefined;
  /** The dead branch a witness forces. */
  const forcedBranchOf = (wit: World): DeadBranch => {
    const found = forcingBranchOf(wit);
    if (!found) throw new Error("internal: a witness forces a branch the choice reading names as none no configuration takes.");
    return found;
  };
  /** A key a kept configuration holds at `assignment`. */
  const liveKey = (keys: readonly SolvedKey[], assignment: Assignment): SolvedKey | undefined =>
    keys.find((k) => !k.dead && !k.wholeCare && space.holds(k.condition, assignment));
  /** The key of `site` read at `wit`: at a witness forcing a branch, what a run
   *  of that branch reads; at one left out, a key judged there; otherwise the
   *  key a kept configuration holds. */
  const keyAtWitness = (site: UnionSite, wit: World): SolvedKey | undefined =>
    wit.forcing
      ? wit.forcing.size === 0
        ? leftOutKeyOf(site, wit)
        : forcedKeyOf(site, forcedBranchOf(wit), wit)
      : site.dead
        ? siteKeys.get(site)?.find((key) => key.dead === site.dead!.branch)
        : liveKey(siteKeys.get(site) ?? [], wit.assignment);
  /** The keys of the written place `id` holding at `assignment` — inside the
   *  dead branch `dead`, what its run reads of each site there — one per site
   *  holding. */
  /** The key of the template body site `id` holding at `wit`, its body as the
   *  witness decides it: a dead branch's where the witness forces it. */
  const bodyKeyAtWitness = (id: string, wit: World): SolvedKey | undefined => {
    for (const site of bodySitesById.get(id) ?? []) {
      if (site.dead && wit.bodyForcing?.get(site.dead.sentinel as never) !== site.dead.branch) continue;
      const key = bodyKeysOf.get(site)!.find((k) => space.holds(k.condition, wit.assignment));
      if (key) return key;
    }
    return undefined;
  };
  const keysAt = (id: string, assignment: Assignment, dead?: DeadBranch): SolvedKey[] => {
    const own = sitesOfId.get(id);
    if (!own) {
      // A template body's site is read by a run only in a branch no
      // configuration takes, by a site outside the body.
      const key = dead ? wholeCareBodyKeyOf(id, deadWitness(dead)) : undefined;
      return key ? [key] : [];
    }
    const out: SolvedKey[] = [];
    for (const site of own) {
      const key = dead
        ? site.dead && site.dead.branch !== dead
          ? undefined
          : forcedKeyOf(site, dead, deadWitness(dead))
        : liveKey(siteKeys.get(site) ?? [], assignment);
      if (key) out.push(key);
    }
    return out;
  };
  /** What the keys holding at one written place found together: each
   *  finding once, and every occurrence's facts in turn. */
  const verdictOfKeys = (keys: readonly SolvedKey[]): CelSiteVerdict | undefined =>
    keys.length === 0 ? undefined : mergedVerdict(keys.map((key) => key.verdict));

  /** What the reference a step invokes resolves to, and the contract region
   *  of the declaration it resolves to — the reads typing that step's result. */
  const stepTargetClasses = (
    declaration: ConditionedDeclaration,
    invoke: unknown,
    stepKeys: Keys,
    wit: World,
    ownReads?: OwnReads,
  ): ReadClass[] =>
    targetClasses(declaration, invoke, [...stepKeys, "invoke"], wit, (target) => dispatchPlaces(target, wit), ownReads);

  /** The places a dispatch to `target` is typed by: its contracts and, where
   *  neither it nor its kind declares an output contract, the value slot its
   *  kind derives one from. */
  const dispatchPlaces = (target: ConditionedDeclaration, wit: World): Keys[] =>
    dispatchPlacesOf(project(target.manifest, wit).value as Record<string, any>, target.manifest);
  /** {@link dispatchPlaces} of a declaration as projected, written in
   *  `within`'s module. */
  const dispatchPlacesOf = (projected: Record<string, any>, within: ResourceManifest): Keys[] => {
    const places: Keys[] = [["outputType"], ["inputType"]];
    if (projected.outputType !== undefined || input.kindContractOf(projected, within, "outputType") !== undefined) {
      return places;
    }
    const slot = valueDerivedSlot(input.schemaOf(projected, within), "outputType");
    return slot ? [...places, slot] : places;
  };
  /** What the reference `invoke`, written at `refKeys` of `declaration`,
   *  resolves to at the witness — its outcome class, covering the name's
   *  outcome alone — and the declaration of the union it names. */
  const resolutionAt = (
    declaration: ConditionedDeclaration,
    invoke: unknown,
    refKeys: Keys,
    wit: World,
  ):
    | {
        outcomeClass: ReadClass;
        resolved?: NonNullable<ReturnType<ConditionedNameIndex["locateAt"]>>["outcome"];
        target?: ConditionedDeclaration;
        name: string;
      }
    | undefined => {
    if (!isRefSentinel(invoke)) return undefined;
    const parsed = (invoke as { parsed?: { name?: unknown; alias?: unknown } }).parsed;
    const name = typeof parsed?.name === "string" ? parsed.name : undefined;
    if (name === undefined) return undefined;
    const alias = typeof parsed?.alias === "string" ? parsed.alias : undefined;
    const holder = declaration.manifest;
    const fromModule = (holder.metadata as { module?: string } | undefined)?.module;
    const targetModule = alias === undefined || alias === "Self" ? undefined : input.moduleForAlias(alias, holder);
    // A bare name reads the step's own scope first: a `with:` member it names
    // is the target there.
    const within = alias === undefined ? input.scopeAt(declaration, refKeys, wit) : undefined;
    const outcome =
      alias === undefined || alias === "Self"
        ? nameIndex.locateAt("local", name, fromModule, within, wit)
        : targetModule === undefined
          ? undefined
          : nameIndex.inModuleAt(
              "exported",
              name,
              targetModule,
              (holder.metadata as { importPath?: string[] } | undefined)?.importPath,
              wit,
            );
    if (!outcome) return { outcomeClass: { text: textOf(["target", invoke.source, null]), condition: TRUE }, name };
    const resolved = outcome.outcome;
    const target =
      resolved.status === "unresolved"
        ? undefined
        : union.declarations.find((d) => d.manifest === resolved.declaration);
    const outcomeClass: ReadClass = {
      text: textOf([
        "target",
        invoke.source,
        resolved.status,
        resolved.status === "unresolved" ? null : [resolved.declaration.kind, resolved.address.key],
      ]),
      condition: outcome.condition,
      covers: { outcomes: [name] },
    };
    return { outcomeClass, resolved, target, name };
  };

  /** What the reference `invoke`, written at `refKeys` of `declaration`,
   *  resolves to, and the places `places` of the declaration it resolves to —
   *  the first a region read — with the named shapes its kind's contracts name. */
  const targetClasses = (
    declaration: ConditionedDeclaration,
    invoke: unknown,
    refKeys: Keys,
    wit: World,
    places: readonly Keys[] | ((target: ConditionedDeclaration) => readonly Keys[]),
    ownReads?: OwnReads,
  ): ReadClass[] => {
    const resolution = resolutionAt(declaration, invoke, refKeys, wit);
    if (!resolution) return [];
    const { outcomeClass, resolved, target } = resolution;
    if (!resolved) return [outcomeClass];
    if (!target && resolved.status === "resolved" && resolved.address.scope) {
      // A scope member, written inside a declaration: the places a dispatch to
      // it is typed by, read as places of the declaration holding it, and the
      // named shapes its contracts and its kind's name.
      const member = resolved.declaration as unknown as object;
      const kindShapes = new Set<string>();
      const projectedMember = project(member, wit).value as Record<string, any>;
      for (const direction of ["outputType", "inputType"] as const) {
        namesIn(projectedMember[direction], kindShapes, false);
        namesIn(input.kindContractOf(projectedMember, declaration.manifest, direction), kindShapes, false);
      }
      return [outcomeClass, ...memberClasses(member, declaration, wit, ownReads), ...shapeClasses(kindShapes, wit)];
    }
    if (!target) return [outcomeClass];
    const kindShapes = new Set<string>();
    const projectedTarget = project(target.manifest, wit).value as Record<string, any>;
    for (const direction of ["outputType", "inputType"] as const) {
      // The kind's contract is the same everywhere; a named shape it names is not.
      namesIn(input.kindContractOf(projectedTarget, target.manifest, direction), kindShapes, false);
    }
    const shapes = shapeClasses(kindShapes, wit);
    return [outcomeClass, ...regionClasses(target, typeof places === "function" ? places(target) : places, wit), ...shapes];
  };

  /** What the reference `ref`, written at `refKeys` of `declaration`, resolves
   *  to at the witness, and what `reads` names in the declaration it resolves
   *  to — onward by name, and, `transitive`, again at its references — with
   *  the named shapes its kind's contracts name. A scope member it resolves to
   *  is written in a declaration: read as that member's own value. A place of
   *  `ownReads.own` a read reaches goes to its reads. */
  const resolvedTargetClasses = (
    declaration: ConditionedDeclaration,
    ref: unknown,
    refKeys: Keys,
    wit: World,
    reads: ReferentReads,
    transitive: boolean,
    ownReads?: OwnReads,
  ): ReadClass[] => {
    const resolution = resolutionAt(declaration, ref, refKeys, wit);
    if (!resolution) return [];
    const { outcomeClass, resolved, target } = resolution;
    if (!resolved) return [outcomeClass];
    const kindShapes = new Set<string>();
    const shapesOf = (projected: Record<string, any>, within: ResourceManifest): ReadClass[] => {
      for (const direction of ["outputType", "inputType"] as const) {
        // The kind's contract is the same everywhere; a named shape it names is not.
        namesIn(input.kindContractOf(projected, within, direction), kindShapes, false);
      }
      return shapeClasses(kindShapes, wit);
    };
    if (!target && resolved.status === "resolved" && resolved.address.scope) {
      // A scope member: the places `reads` names in it, read as places of the
      // declaration holding it.
      const member = resolved.declaration as unknown as object;
      return [
        outcomeClass,
        ...namedReadClasses([{ member, near: declaration, reads, transitive }], wit, ownReads),
        ...shapesOf(project(member, wit).value as Record<string, any>, declaration.manifest),
      ];
    }
    if (!target) return [outcomeClass];
    return [
      outcomeClass,
      ...namedReadClasses([{ resolved: target, reads, transitive }], wit, ownReads),
      ...shapesOf(project(target.manifest, wit).value as Record<string, any>, target.manifest),
    ];
  };

  /** The places `places` (projected keys) of `target`, a declaration a
   *  reference resolves to: each place's classes, the first covering the
   *  places present at the witness — the regions the key holds of the
   *  declaration, which it never holds whole. */
  const regionClasses = (
    target: ConditionedDeclaration,
    places: readonly Keys[],
    wit: World,
    asValues = false,
  ): ReadClass[] => {
    const regions: ReadClass[] = [];
    const roots: Keys[] = [];
    for (const keys of places) {
      regions.push(
        ...(asValues
          ? placeClasses(target, { kind: "value", keys }, wit)
          : placeClasses(target, { kind: "reference", keys, transitive: false, reads: READS_IDENTITY }, wit)),
      );
      const at = placeByProjectedKeys(union, target, keys, wit);
      if (at.present) roots.push(at.unionKeys);
    }
    const [first = { text: textOf(["places", null]), condition: TRUE }, ...rest] = regions;
    return [{ ...first, covers: { parts: [{ declaration: target, roots }] } }, ...rest];
  };

  /** The views built from each root consumer. */
  const viewsOf = new Map<ConditionedDeclaration, ConditionedView[]>();
  for (const view of union.views) {
    const owner = view.consumer.declaredIn ?? view.consumer;
    viewsOf.set(owner, [...(viewsOf.get(owner) ?? []), view]);
  }
  /** Where `member` — an object written in `declaration`, a scope member a
   *  reference resolves to — stands in it, by union keys: a value a body hands
   *  to several places stands at each. */
  const writtenKeys = new Map<ConditionedDeclaration, WeakMap<object, Keys[]>>();
  const unionKeysIn = (declaration: ConditionedDeclaration, member: object): readonly Keys[] => {
    let known = writtenKeys.get(declaration);
    if (!known) {
      const found = new WeakMap<object, Keys[]>();
      const visit = (value: unknown, keys: Keys): void => {
        if (isAlternatives(value)) {
          for (const option of value.options) if (option.present) visit(option.value, keys);
          return;
        }
        if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return;
        const places = found.get(value);
        if (places) places.push(keys);
        else found.set(value, [keys]);
        if (Array.isArray(value)) value.forEach((item, i) => visit(item, [...keys, i]));
        else for (const [key, field] of Object.entries(value)) visit(field, [...keys, key]);
      };
      visit(declaration.manifest, []);
      writtenKeys.set(declaration, (known = found));
    }
    return known.get(member) ?? [];
  };
  /** Where the scope member `member` — as the union holds it, resolved from a
   *  reference written in `near` — is written: the declaration of the union
   *  holding it, and its projected keys there at the witness. */
  const memberAt = (member: object, near: ConditionedDeclaration, wit: World): { holder: ConditionedDeclaration; at: Keys } => {
    const isView = viewSites.has(near);
    const within = isView ? (near as ConditionedView).consumer : near;
    // A view holds the scope members its body entry declares.
    for (const holder of [...(isView ? [near] : []), within, within.declaredIn, ...union.declarations]) {
      const places = holder ? unionKeysIn(holder, member) : [];
      for (const keys of places) {
        const place = placeByUnionKeys(union, holder!, keys, wit);
        if (place.present) return { holder: holder!, at: place.at };
      }
      if (places.length > 0) {
        throw new Error(`internal: the scope member at '${pathText(places[0]!)}' of ${holder!.manifest.kind}/${holder!.manifest.metadata?.name} is absent where a reference resolves to it.`);
      }
    }
    throw new Error(`internal: a scope member a reference in ${near.manifest.kind}/${near.manifest.metadata?.name} resolves to is written in no declaration of the union.`);
  };
  /** A scope member a read names, read as places of the declaration holding
   *  it: its `metadata` and the places a dispatch to it is typed by — a place
   *  of `ownReads.own` going to its reads. */
  const memberClasses = (
    member: object,
    near: ConditionedDeclaration,
    wit: World,
    ownReads?: OwnReads,
  ): ReadClass[] => {
    const found = memberAt(member, near, wit);
    const value = project(placeByProjectedKeys(union, found.holder, found.at, wit).node, wit).value as Record<string, any>;
    const places: Keys[] = [
      [...found.at, "metadata"],
      ...dispatchPlacesOf(value, found.holder.manifest).map((keys) => [...found.at, ...keys]),
    ];
    if (ownReads?.own === found.holder) {
      ownReads.reads.push(...places);
      return places.flatMap((keys) => placeClasses(found.holder, { kind: "value", keys }, wit));
    }
    return regionClasses(found.holder, places, wit, true);
  };

  /**
   * What a key over `declaration` reads across the references its forward
   * views cross, at the witness: for
   * each crossing whose holder the witness reaches (the declaration,
   * a consumer written in it, a view of it holding there, or a declaration an
   * earlier crossing names), the reference as the witness holds it, what it
   * resolves to, and the places read on in the declaration it names — never
   * that declaration whole. A scope member it resolves to is written in
   * `declaration` itself: the places read on in it are places of the
   * declaration the key reads (`reads`, projected keys), held in its region.
   */
  const crossedReads = (declaration: ConditionedDeclaration, wit: World): { classes: ReadClass[]; reads: Keys[] } => {
    const views = (viewsOf.get(declaration) ?? []).filter((view) => declared(view, wit));
    const reached = new Set<ConditionedDeclaration>([declaration, ...views.map((view) => view.consumer), ...views]);
    const read = new Set<object>();
    const out: ReadClass[] = [];
    const reads: Keys[] = [];
    for (let grew = true; grew; ) {
      grew = false;
      for (const crossing of views.flatMap((view) => view.crossed)) {
        if (read.has(crossing) || !reached.has(crossing.holder)) continue;
        read.add(crossing);
        grew = true;
        const at = navigateUnion(crossing.holder.manifest, crossing.at, wit);
        const reference = at.present ? project(at.node, wit) : undefined;
        out.push({
          text: textOf(["crossed", crossing.at, reference?.present ? reference.value : null]),
          condition: reference ? space.and(at.taken, reference.taken) : at.taken,
        });
        if (!reference?.present) continue;
        const resolution = resolutionAt(crossing.holder, reference.value, crossing.at, wit);
        if (!resolution) continue;
        out.push(resolution.outcomeClass);
        const { target, resolved } = resolution;
        if (!target) {
          const member = resolved && resolved.status !== "unresolved" && resolved.address.scope ? resolved.declaration : undefined;
          if (!member) continue;
          const found = memberAt(member, crossing.holder, wit);
          const keys = [...found.at, ...crossing.rest];
          if (found.holder !== declaration) {
            out.push(...regionClasses(found.holder, [keys], wit));
            continue;
          }
          const at = placeByProjectedKeys(union, declaration, keys, wit);
          if (!at.present) {
            out.push(...placeClasses(declaration, { kind: "value", keys }, wit));
            continue;
          }
          reads.push(at.at);
          out.push(...placeClasses(declaration, { kind: "reference", keys: at.at, transitive: false, reads: READS_IDENTITY }, wit));
          continue;
        }
        reached.add(target);
        out.push(...regionClasses(target, [crossing.rest], wit));
      }
    }
    return { classes: out, reads };
  };

  /** The classes of `steps.<name>` read in `declaration` — by the expression
   *  `site`, when one reads it; a place of `ownReads.own` a step target's
   *  contracts are read at goes to its reads. */
  const stepClasses = (
    declaration: ConditionedDeclaration,
    name: string,
    wit: World,
    site?: UnionSite,
    ownReads?: OwnReads,
  ): ReadClass[] => {
    const parts: unknown[] = [];
    const found = stepObjects(declaration, name, wit);
    let condition = found.taken;
    const targets: ReadClass[] = [];
    for (const { object, unionKeys } of found.objects) {
      const producer =
        isTaggedSentinel(object.value) || isAlternatives(object.value)
          ? siteAt(declaration, [...unionKeys, "value"], wit)
          : undefined;
      // An expression step reads its own name as what the other steps of that
      // name produce.
      if (site && producer === site) continue;
      const restProjected = projectExcept(object, "value", wit);
      condition = space.and(condition, restProjected.taken);
      targets.push(...stepTargetClasses(declaration, (restProjected.value as { invoke?: unknown }).invoke, unionKeys, wit, ownReads));
      if (producer && (!site || group.get(producer) !== group.get(site))) {
        const key = keyAtWitness(producer, wit);
        if (!key) throw new Error(`internal: the producer ${producer.id} holds no key in ${assignmentKey(wit.assignment)}.`);
        // Keyed on the whole fact: two keys of the producer typing it alike
        // but forwarding different schemas are two classes.
        const fact = factIdentities.identity(keyFact(producer, key));
        let yielding = FALSE;
        if (key.dead) yielding = key.condition;
        else {
          for (const other of siteKeys.get(producer) ?? []) {
            if (!other.dead && factIdentities.identity(keyFact(producer, other)) === fact) {
              yielding = space.or(yielding, other.condition);
            }
          }
        }
        condition = space.and(condition, yielding);
        parts.push([restProjected.value, { fact }]);
        continue;
      }
      const projected = project(object.value, wit);
      condition = space.and(condition, projected.taken);
      parts.push([restProjected.value, projected.present ? projected.value : null]);
    }
    return [{ text: textOf(parts), condition }, ...targets];
  };

  /** The class of an input read: what the configuration decides of it — the
   *  witness's baseline, since forcing a branch decides no input. */
  const inputClass = (
    module: string | undefined,
    importPath: readonly string[] | undefined,
    block: ReadBlock,
    name: string | undefined,
    wit: World,
  ): ReadClass => {
    const w = wit.assignment;
    const decided = narrowingAt(choices, wit)(module, importPath);
    const prefix = name === undefined ? `${block}.` : `${block}.${name}`;
    const holds = (chain: string) => chain === prefix || chain.startsWith(name === undefined ? prefix : `${prefix}.`);
    const parts: unknown[] = [];
    for (const [chain, value] of decided?.chains ?? []) if (holds(chain)) parts.push([chain, value]);
    for (const chain of decided?.present ?? []) if (holds(chain)) parts.push([chain, true]);
    let condition = TRUE;
    for (const dimension of choices.inputDimensions(module, importPath, block, name)) {
      condition = space.and(condition, space.literal(dimension.key, [w[dimension.key]]));
    }
    return { text: textOf(parts.sort((a, b) => textOf(a).localeCompare(textOf(b)))), condition };
  };

  /** The named shapes the declaration of a module input names (`$ref`), each
   *  as its own class: an input's declaration is the same everywhere, a named
   *  shape it names is not. Read off the module document of `within`'s module,
   *  or the globals a forwarded declaration carries; a need and a resource
   *  input name none. */
  const inputShapeClasses = (
    within: ResourceManifest,
    module: string | undefined,
    block: ReadBlock,
    name: string | undefined,
    wit: World,
  ): ReadClass[] => {
    if (block === "resources" || block === "needs") return [];
    const forwarded = (within.metadata as { moduleGlobals?: Record<string, unknown> } | undefined)?.moduleGlobals?.[block];
    const blocks =
      forwarded !== undefined
        ? [forwarded]
        : module === undefined
          ? []
          : nameIndex
              .declarationsNamed(module)
              .filter((declaration) => isModuleKind(declaration.manifest.kind))
              .map((declaration) => (declaration.manifest as Record<string, unknown>)[block]);
    const shapes = new Set<string>();
    for (const entries of blocks) {
      if (entries === null || typeof entries !== "object") continue;
      namesIn(name === undefined ? entries : (entries as Record<string, unknown>)[name], shapes, false);
    }
    return shapes.size > 0 ? shapeClasses(shapes, wit) : [];
  };

  /** The schema nodes on the way to `keys` of a projected declaration, each
   *  with its data path, and where the innermost declaration begins — and the
   *  named shapes the walk follows. */
  const nodesAlong = (
    data: unknown,
    keys: Keys,
    within: ResourceManifest,
    shapes: Set<string>,
    wit: World,
  ): { node: Record<string, any>; at: Keys; root: Keys }[] => {
    const out: { node: Record<string, any>; at: Keys; root: Keys }[] = [];
    const visit = (
      node: unknown,
      depth: number,
      root: Keys,
      document: Record<string, any>,
      seen: Set<object>,
      // Off on the holder's schema past an inline declaration: its nodes are
      // not the site's, while the named shapes they reach are read all the
      // same wherever the field is no reference slot.
      record = true,
    ): void => {
      if (!node || typeof node !== "object" || Array.isArray(node)) return;
      let schema = node as Record<string, any>;
      if (seen.has(schema)) return;
      const guard = new Set(seen).add(schema);
      if (typeof schema.$ref === "string") {
        const ref = schema.$ref as string;
        const { shape: id } = schemaReferenceParts(ref);
        if (id !== undefined) {
          const shape = input.shapeNameOf(id);
          if (shape !== undefined) shapes.add(shape);
        }
        const target = resolveSchemaReference(ref, document, (shape) => input.shapeOf(shape, wit));
        if (target) {
          document = target.document;
          visit(target.node, depth, root, document, guard, record);
        }
      }
      if (record) out.push({ node: schema, at: keys.slice(0, depth), root });
      for (const branch of ["allOf", "anyOf", "oneOf"] as const) {
        if (Array.isArray(schema[branch])) for (const member of schema[branch]) visit(member, depth, root, document, guard, record);
      }
      if (depth >= keys.length) return;
      const key = keys[depth]!;
      const value = valueAt(data, keys.slice(0, depth + 1));
      // An inline declaration beneath a field is judged by its own kind.
      if (
        record &&
        depth + 1 < keys.length &&
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        typeof (value as { kind?: unknown }).kind === "string" &&
        (value as { kind: string }).kind !== "Telo.Definition"
      ) {
        const nested = input.schemaOf(value as Record<string, any>, within);
        if (nested) {
          visit(nested, depth + 1, keys.slice(0, depth + 1), nested, new Set());
          record = false;
        }
      }
      if (typeof key === "number") {
        if (Array.isArray(schema.items)) visit(schema.items[key], depth + 1, root, document, guard, record);
        else if (schema.items) visit(schema.items, depth + 1, root, document, guard, record);
        if (Array.isArray(schema.prefixItems)) visit(schema.prefixItems[key], depth + 1, root, document, guard, record);
        return;
      }
      const properties = schema.properties as Record<string, unknown> | undefined;
      if (properties && Object.hasOwn(properties, key)) {
        visit(properties[key], depth + 1, root, document, guard, record);
        return;
      }
      let matched = false;
      for (const [pattern, child] of Object.entries((schema.patternProperties ?? {}) as Record<string, unknown>)) {
        try {
          if (schemaPattern(pattern, "u").test(key)) {
            matched = true;
            visit(child, depth + 1, root, document, guard, record);
          }
        } catch {
          // A pattern RE2 cannot read is the schema check's to report.
        }
      }
      if (!matched && schema.additionalProperties && typeof schema.additionalProperties === "object") {
        visit(schema.additionalProperties, depth + 1, root, document, guard, record);
      }
    };
    const rootSchema = input.schemaOf(data as Record<string, any>, within);
    if (rootSchema) visit(rootSchema, 0, [], rootSchema, new Set());
    return out;
  };

  /** The definition the kind of the declaration at `root` of `data`, written
   *  in `within`'s module, resolves to. */
  const definitionAt = (data: unknown, root: Keys, within: ResourceManifest): Record<string, any> | undefined => {
    const value = valueAt(data, root);
    return value && typeof value === "object" && !Array.isArray(value)
      ? input.definitionOf(value as Record<string, any>, within)
      : undefined;
  };

  /** The author schema of the kind {@link definitionAt} answers. */
  const schemaAt = (data: unknown, root: Keys, within: ResourceManifest): Record<string, any> | undefined => {
    const value = valueAt(data, root);
    return value && typeof value === "object" && !Array.isArray(value) ? input.schemaOf(value as Record<string, any>, within) : undefined;
  };

  /** The places every annotation on the way to a site at `keys` of `data`, a
   *  declaration written in `within`'s module, reads. */
  const annotationPlaces = (
    along: readonly { node: Record<string, any>; at: Keys; root: Keys }[],
    keys: Keys,
    data: unknown,
    within: ResourceManifest,
  ): ReadPlace[] => {
    const out: ReadPlace[] = [];
    for (const { node, at, root } of along) {
      const definition = definitionAt(data, root, within);
      const schema = schemaAt(data, root, within);
      const local = at.slice(root.length);
      const rest = keys.slice(root.length);
      let item: Keys = [];
      for (let i = Math.min(local.length, rest.length - 1); i >= 0; i--) {
        if (typeof rest[i] === "number") {
          item = rest.slice(0, i + 1);
          break;
        }
      }
      const annotated = (target: Record<string, any>): ReadPlace[] => {
        const places: ReadPlace[] = [];
        for (const [keyword, value] of Object.entries(target)) {
          if (!keyword.startsWith("x-telo-")) continue;
          const reporter = readReporterOf(keyword);
          if (!reporter) continue;
          places.push(...reporter({ value, node: target, at: local, item, delegate: annotated, definition, schema, projectionDeclarer: input.projectionDeclarerOf(definition) }));
        }
        return places;
      };
      for (const place of annotated(node)) {
        out.push(placedAt(place, root));
      }
    }
    return out;
  };

  /** Expanded keys of a site at the witness, from its union path. */
  const expandedKeys = (site: UnionSite, wit: World): Keys => expandedKeysOf(site.declaration.manifest, site.unionKeys, wit);
  /** Expanded keys of union path `unionKeys` from `root` at the witness. */
  const expandedKeysOf = (root: unknown, unionKeys: Keys, wit: World): Keys => {
    const out: (string | number)[] = [];
    let node: unknown = root;
    for (const key of unionKeys) {
      while (isAlternatives(node)) node = optionAt(node, wit)?.value;
      if (Array.isArray(node) && typeof key === "number") {
        let count = 0;
        for (let i = 0; i < key; i++) {
          let item: unknown = node[i];
          let present = true;
          while (isAlternatives(item)) {
            const option = optionAt(item, wit);
            present = !!option?.present;
            if (!present) break;
            item = option!.value;
          }
          if (present) count++;
        }
        out.push(count);
        node = node[key];
        continue;
      }
      out.push(key);
      node = node && typeof node === "object" ? (node as Record<string, unknown>)[key as string] : undefined;
    }
    return out;
  };

  /** What the objects enclosing a site hold beside the way to it — what a
   *  union branch is selected by. */
  const shallowClass = (site: UnionSite, wit: World): ReadClass => enclosingClass(site.declaration, site.unionKeys, wit);
  /** What the objects on the union path `unionKeys` of `declaration` hold
   *  beside it, and the object there. */
  const enclosingClass = (declaration: ConditionedDeclaration, unionKeys: Keys, wit: World): ReadClass => {
    const parts: unknown[] = [];
    let condition = TRUE;
    let node: unknown = declaration.manifest;
    for (const key of [...unionKeys, undefined]) {
      while (isAlternatives(node)) node = optionAt(node, wit)?.value;
      if (node && typeof node === "object" && !Array.isArray(node) && !isTaggedSentinel(node)) {
        for (const [member, field] of Object.entries(node as Record<string, unknown>)) {
          if (member === key) continue;
          let value = field;
          while (isAlternatives(value)) {
            const option = optionAt(value, wit);
            condition = space.and(condition, option?.condition ?? FALSE);
            value = option?.present ? option.value : undefined;
          }
          parts.push([member, value && typeof value === "object" && !isTaggedSentinel(value) ? (Array.isArray(value) ? "[]" : "{}") : value]);
        }
      }
      if (key === undefined) break;
      node = node && typeof node === "object" ? (node as Record<string | number, unknown>)[key as string] : undefined;
    }
    return { text: textOf(parts), condition };
  };

  /** A key from its classes: its text, its condition and what it covers. */
  const keyOf = (prefix: unknown[], condition: Condition, classes: readonly ReadClass[]) => {
    const names = new Set<string>();
    const wholeReads = new Map<string, Set<WholeNameReader>>();
    const named = new Set<string>();
    const outcomes = new Set<string>();
    const parts = new Map<ConditionedDeclaration, Map<string, Keys>>();
    const referrers = new Set<string>();
    const ways = new Set<string>();
    let presence = false;
    let observed: boolean | undefined;
    for (const read of classes) {
      condition = space.and(condition, read.condition);
      const covers = read.covers;
      if (!covers) continue;
      for (const n of covers.names ?? []) {
        names.add(n);
        let readers = wholeReads.get(n);
        if (!readers) wholeReads.set(n, (readers = new Set()));
        const reader = covers.readers?.get(n);
        if (reader) readers.add(reader);
      }
      for (const n of covers.named ?? []) named.add(n);
      for (const n of covers.outcomes ?? []) outcomes.add(n);
      for (const { declaration, roots } of covers.parts ?? []) {
        let held = parts.get(declaration);
        if (!held) parts.set(declaration, (held = new Map()));
        for (const keys of roots) held.set(keysText(keys), keys);
      }
      for (const n of covers.referrers ?? []) referrers.add(n);
      for (const n of covers.ways ?? []) ways.add(n);
      if (covers.presence) presence = true;
      if (covers.observed !== undefined) observed = covers.observed;
    }
    const coverage: KeyCoverage = {
      names,
      wholeReads,
      named,
      outcomes,
      parts: new Map([...parts].map(([declaration, held]) => [declaration, [...held.values()]])),
      referrers,
      presence,
      ...(observed !== undefined ? { observed } : {}),
      ...(ways.size > 0 ? { ways } : {}),
    };
    // A text a chain of holders shares is named, never spelled again per key.
    const text = textOf([...prefix, ...classes.map((c) => classTextId(c.text))]);
    if (observingKeyCosts()) reportKeyCost({ kind: "key-text", text });
    return { text, condition, coverage };
  };

  /** The keys of the outermost step object enclosing `keys` that carries a guard
   *  over the branch `keys` runs through, read off the step grammar's own fields. */
  const guardingStepKeys = (projected: Record<string, unknown>, keys: Keys): Keys | undefined => {
    let value: unknown = projected;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const next = value !== null && typeof value === "object" ? (value as Record<string | number, unknown>)[key] : undefined;
      if (
        typeof key === "string" &&
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        STEP_GUARD_FIELDS.some((field) => field in (value as object)) &&
        STEP_GUARDED_BRANCHES.has(key)
      ) {
        return keys.slice(0, i);
      }
      value = next;
    }
    return undefined;
  };

  /** A site's key at the witness. */
  const keyAt = (
    site: UnionSite,
    wit: World,
  ): { text: string; condition: Condition; coverage: KeyCoverage; region: () => CelRegion } =>
    readingKeyOf(site.declaration.manifest, true, () => keyOfSite(site, wit));
  const keyOfSite = (
    site: UnionSite,
    wit: World,
  ): { text: string; condition: Condition; coverage: KeyCoverage; region: () => CelRegion } => {
    const module = (site.declaration.manifest.metadata as { module?: string } | undefined)?.module;
    const importPath = (site.declaration.manifest.metadata as { importPath?: string[] } | undefined)?.importPath;
    const classes: ReadClass[] = [shallowClass(site, wit)];
    const { chains, calls } = treeOf.get(site)!;
    const keys = expandedKeys(site, wit);
    const projected = projectedWhole(site.declaration, wit) as Record<string, unknown>;
    const shapes = new Set<string>();
    const along = nodesAlong(projected, keys, site.declaration.manifest, shapes, wit);
    // A schema an annotation on the way holds (a context's) names shapes too.
    for (const { node } of along) {
      for (const [keyword, value] of Object.entries(node)) {
        if (keyword.startsWith("x-telo-")) namesIn(value, shapes, false);
      }
      // So does what the environment a field is delegated to puts in scope.
      const environment = delegatedEnvironmentOf(evalAnnotationOf(node));
      if (environment !== undefined) namesIn(input.environmentContextOf(environment), shapes, false);
    }
    const root = along.reduce<Keys>((deepest, n) => (n.root.length > deepest.length ? n.root : deepest), []);
    let record: ReturnType<typeof stepRecordAt> | undefined;
    let namesTaken = false;
    /** The places beyond the site it reads, by projected keys, and the steps
     *  whose objects it reads. */
    const reads: Keys[] = [];
    const ownReads = { own: site.declaration, reads };
    const stepsHeld = new Set<string>();
    /** The step-names class, once: what a read naming no step, or of `steps`
     *  whole, is judged against. */
    const takeNames = (): void => {
      if (namesTaken || record!.names === undefined) return;
      namesTaken = true;
      classes.push(record!.namesClass());
    };
    for (const chain of chains) {
      const [head, second, third] = chain;
      const name = second === undefined || second === INDEX_SEGMENT ? undefined : second;
      if (head === "variables" || head === "secrets") {
        // An input is read as its declared type: the verdict is split on the
        // dimensions deciding it only where its reading differs between their
        // values (`splitInputs`).
        // A module document's own expression reads the block it declares.
        if (isModuleKind(site.declaration.manifest.kind)) reads.push([head]);
      } else if (head === "needs") {
        classes.push(inputClass(module, importPath, "needs", name, wit));
        if (isModuleKind(site.declaration.manifest.kind)) reads.push([head]);
        // A name that is a resource's is refused naming `resources`.
        if (name !== undefined) {
          const found = nameReadClasses([name], wit, dispatchPlaces, false, site.declaration);
          classes.push(...found.classes);
          reads.push(...found.reads);
        }
      } else if (head === "resources") {
        classes.push(inputClass(module, importPath, "resources", name, wit));
        const named = [name, third].filter((n): n is string => typeof n === "string" && n !== INDEX_SEGMENT);
        const declaredName = named.some((n) => nameIndex.declarationsNamed(n).length > 0);
        // A reading is typed from its declaration's identity and the places a
        // dispatch to it is typed by; everything else from its kind.
        const readNames = (names: Iterable<string>): void => {
          const found = nameReadClasses(names, wit, dispatchPlaces, false, site.declaration);
          classes.push(...found.classes);
          reads.push(...found.reads);
        };
        if (name === undefined) readNames(nameIndex.names());
        else if (declaredName) readNames(named);
        // A name no declaration answers to is refused with every declared name.
        else classes.push(presenceClass(wit));
        classes.push(...scopeMemberReads(site.declaration, keys, name, name !== undefined && !declaredName, wit, ownReads));
      } else if (head === "steps") {
        record ??= stepRecordAt(site.declaration, projected, root, wit);
        if (name === undefined) {
          takeNames();
          for (const n of [...(record.names ?? [])].sort()) {
            stepsHeld.add(n);
            classes.push(...stepClasses(site.declaration, n, wit, site, ownReads));
          }
        } else if (record.names?.includes(name)) {
          stepsHeld.add(name);
          classes.push(...stepClasses(site.declaration, name, wit, site, ownReads));
        } else {
          takeNames();
        }
      } else if (head === "inputs") {
        const holder = (valueAt(projected, root) ?? {}) as Record<string, any>;
        const kindContract = input.kindContractOf(holder, site.declaration.manifest, "inputType");
        for (const place of contractReads("inputType", holder, kindContract, ...contractKindArgs(input, holder, site.declaration.manifest))) {
          if (place.kind !== "referrers") reads.push([...root, ...place.keys]);
          classes.push(
            ...withOwnPlaces(site.declaration, reads, wit, (ownReads) =>
              placeClasses(site.declaration, placedAt(place, root), wit, ownReads),
            ),
          );
        }
        // The kind's contract is the same everywhere; a named shape it names is not.
        const kindShapes = new Set<string>();
        namesIn(kindContract, kindShapes, false);
        classes.push(...shapeClasses(kindShapes, wit));
      }
    }
    if (!site.example && readsObservedStateGate(site.declaration.manifest, site.unionKeys, chains)) classes.push(observedClass(wit));
    // A guard enclosing the site is an assumption it is judged under: the
    // outermost step carrying one is part of its region.
    const guarding = guardingStepKeys(projected, keys);
    if (guarding) {
      reads.push(guarding);
      classes.push(...placeClasses(site.declaration, { kind: "value", keys: guarding }, wit));
    }
    if (calls.size > 0) {
      const found = callReadClasses(site.declaration.manifest, calls, wit, site.declaration);
      classes.push(...found.classes);
      reads.push(...found.reads);
    }
    const annotated = annotationPlaces(along, keys, projected, site.declaration.manifest);
    const scoped = scopedPlaces(keys, annotated);
    for (const place of annotated) {
      if (place.kind !== "referrers") reads.push(place.keys);
      classes.push(...withOwnPlaces(site.declaration, reads, wit, (ownReads) => placeClasses(site.declaration, place, wit, ownReads, scoped)));
    }
    // The named shapes the site's schema path follows.
    classes.push(...shapeClasses(shapes, wit));
    const crossed = crossedReads(site.declaration, wit);
    classes.push(...crossed.classes);
    reads.push(...crossed.reads);
    if (!isKindDocument(site.declaration.manifest)) {
      classes.push(...scopeMembersClass(site.declaration, celRootsOf(site, wit, root, reads, stepsHeld.size > 0 ? record : undefined, stepsHeld).roots, wit));
    }
    const region = () =>
      celRegionOf(site, wit, root, reads, stepsHeld.size > 0 ? record : undefined, stepsHeld, namesTaken ? record!.names : undefined);
    const prefix = viewSites.has(site.declaration) ? [site.id, site.declaration.manifest.metadata?.name] : [site.id];
    return { ...keyOf(prefix, site.condition, classes), region };
  };

  /** The fact a carved producer's stand-in carries at the witness: the one
   *  the producer's key holding there gives. */
  const carvedFact = (producer: UnionSite, wit: World): StepFact => {
    const key = keyAtWitness(producer, wit);
    if (!key) throw new Error(`internal: the producer ${producer.id} holds no key in ${assignmentKey(wit.assignment)}.`);
    return keyFact(producer, key);
  };

  /** The roots of the region a CEL key judges its site on at the witness, by
   *  union keys — the site, the places its annotations and contracts read
   *  beyond it, the step objects it reads and the input contract they read —
   *  and each step object's place. */
  const celRootsOf = (
    site: UnionSite,
    wit: World,
    root: Keys,
    reads: readonly Keys[],
    record: ReturnType<typeof stepRecordAt> | undefined,
    stepsHeld: ReadonlySet<string>,
  ): { roots: Keys[]; steps: { step: { valueField?: string }; at: ReturnType<typeof placeByProjectedKeys> }[] } => {
    const declaration = site.declaration;
    const roots = new Map<string, Keys>([[keysText(site.unionKeys), site.unionKeys]]);
    const byProjected = (keys: Keys) => {
      const at = placeByProjectedKeys(union, declaration, keys, wit);
      if (at.present) roots.set(keysText(at.unionKeys), at.unionKeys);
      return at;
    };
    for (const keys of reads) byProjected(keys);
    const steps: { step: { valueField?: string }; at: ReturnType<typeof placeByProjectedKeys> }[] = [];
    if (record) {
      byProjected([...root, "inputType"]);
      for (const step of record.steps) {
        if (stepsHeld.has(step.name)) steps.push({ step, at: byProjected(step.keys) });
      }
    }
    return { roots: [...roots.values()], steps };
  };

  /** The scopes declared on the way to the regions of `declaration` at
   *  `roots` (union keys) no root holds, by projected keys. */
  const scopesOnTheWay = (declaration: ConditionedDeclaration, roots: readonly Keys[], wit: World): Keys[] => {
    const places = roots.map((keys) => placeByUnionKeys(union, declaration, keys, wit)).filter((place) => place.present);
    const out = new Map<string, Keys>();
    for (const place of places) {
      for (const keys of scopePlacesOf(place, input.scopeFieldsOf)) {
        if (!places.some((other) => isAtOrAbove(other.at, keys))) out.set(textOf(keys), keys);
      }
    }
    return [...out.values()];
  };

  /** The members of the scopes declared on the way to the regions of
   *  `declaration` at `roots` (union keys), which a key's region holds as
   *  their identities: which there are, where, and each one's `kind` and
   *  `metadata` — never a member's content. */
  const scopeMembersClass = (declaration: ConditionedDeclaration, roots: readonly Keys[], wit: World): ReadClass[] => {
    const scopes = scopesOnTheWay(declaration, roots, wit);
    if (scopes.length === 0) return [];
    const parts: unknown[] = [];
    let condition = TRUE;
    for (const keys of scopes) {
      const scope = placeAt(declaration, keys, wit);
      condition = space.and(condition, scope.taken);
      if (!scope.present || !Array.isArray(scope.node)) {
        parts.push([scope.keys, null]);
        continue;
      }
      const items: unknown[] = [];
      scope.node.forEach((item: unknown, i: number) => {
        let value = item;
        while (isAlternatives(value)) {
          const option = optionAt(value, wit);
          condition = space.and(condition, option?.condition ?? FALSE);
          value = option?.present ? option.value : undefined;
        }
        if (value === null || typeof value !== "object" || Array.isArray(value)) {
          items.push([i, null]);
          return;
        }
        const member = value as Record<string, unknown>;
        const identity = project({ kind: member.kind, metadata: member.metadata }, wit);
        condition = space.and(condition, identity.taken);
        items.push([i, identity.value]);
      });
      parts.push([scope.keys, items]);
    }
    return [{ text: textOf(["scope members", parts]), condition }];
  };

  /** Each scope member a `resources.<name>` read written at projected `keys`
   *  of `declaration` may name, read as a member is read: in a scope declared
   *  on the way, where it shadows a declaration of the module, or in the
   *  declaration's own scopes — all of them for a bare `resources` read — and,
   *  `anywhere` (a name no declaration answers to, refused naming the scope
   *  declaring it), in every declaration's own scopes. */
  const scopeMemberReads = (
    declaration: ConditionedDeclaration,
    keys: Keys,
    name: string | undefined,
    anywhere: boolean,
    wit: World,
    ownReads: OwnReads,
  ): ReadClass[] => {
    const own = new Map<string, Keys>();
    const site = placeByProjectedKeys(union, declaration, keys, wit);
    if (site.present) for (const scope of scopePlacesOf(site, input.scopeFieldsOf)) own.set(textOf(scope), scope);
    for (const field of input.scopeFieldsOf(declaration.manifest)) own.set(textOf([field]), [field]);
    const holders: [ConditionedDeclaration, Keys[]][] = [[declaration, [...own.values()]]];
    if (anywhere) {
      for (const holder of declarations) {
        if (holder === declaration || !declared(holder, wit) || !namedWithin(holder.manifest).has(name!)) continue;
        holders.push([holder, input.scopeFieldsOf(holder.manifest).map((field): Keys => [field])]);
      }
    }
    const out: ReadClass[] = [];
    for (const [holder, scopes] of holders) {
      for (const scopeKeys of scopes) {
        const scope = placeByProjectedKeys(union, holder, scopeKeys, wit);
        if (!scope.present || !Array.isArray(scope.node)) continue;
        for (const item of scope.node) {
          let value: unknown = item;
          while (isAlternatives(value)) {
            const option = optionAt(value, wit);
            value = option?.present ? option.value : undefined;
          }
          if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
          const metadata = (value as { metadata?: unknown }).metadata;
          const named = metadata === undefined ? undefined : (project(metadata, wit).value as { name?: unknown } | undefined)?.name;
          if (name !== undefined && named !== name) continue;
          out.push(...memberClasses(value, holder, wit, ownReads));
        }
      }
    }
    return out;
  };

  /** The region a CEL key judges its site on at the witness, by union keys:
   *  the site, the places its annotations and contracts read beyond it, the
   *  step objects it reads, and the members of the scopes on the way as their
   *  identities. A read step's tagged
   *  value another group's key types — a forward included — is carved, its
   *  stand-in carrying that key's fact; a value held (a literal, or a member
   *  of the site's own read group) reaches no further steps, since its tagged
   *  members are open in its shape and a group member is read as `dyn`. */
  const celRegionOf = (
    site: UnionSite,
    wit: World,
    root: Keys,
    reads: readonly Keys[],
    record: ReturnType<typeof stepRecordAt> | undefined,
    stepsHeld: ReadonlySet<string>,
    stepNames: readonly string[] | undefined,
  ): CelRegion => {
    const declaration = site.declaration;
    const { roots, steps } = celRootsOf(site, wit, root, reads, record, stepsHeld);
    const carved = new Map<string, { keys: Keys; fact: StepFact }>();
    for (const { step, at } of steps) {
      if (!at.present || step.valueField === undefined) continue;
      const valueKeys = [...at.unionKeys, step.valueField];
      if (!navigate(declaration.manifest, valueKeys, wit).present) continue;
      const producer = siteAt(declaration, valueKeys, wit);
      if (producer && producer !== site && group.get(producer) !== group.get(site)) {
        carved.set(textOf(valueKeys), { keys: valueKeys, fact: carvedFact(producer, wit) });
      }
    }
    return { roots, carved: [...carved.values()], ...(stepNames ? { stepNames } : {}) };
  };

  /** A CEL key's own extent at the witness, counted from the union as written
   *  (`regionExtent`): its regions, each carved place one node. */
  const celExtentOf = (declaration: ConditionedDeclaration, region: CelRegion, wit: World): number =>
    regionExtent(union, declaration, region.roots, region.carved.map((carve) => carve.keys), wit, input.scopeFieldsOf);

  /** A key's region, read at the witness judging it, for a site judged on
   *  region parts: any but a kind document's. */
  const regionOfKey = (
    site: UnionSite,
    witness: World,
    region: () => CelRegion,
  ): { region?: (at: World) => CelRegion } =>
    isKindDocument(site.declaration.manifest)
      ? {}
      : { region: (at) => (at === witness ? region() : keyAt(site, at).region()) };

  /** What a key covers beyond its site's own region. */
  const coveredBy = (coverage: KeyCoverage): number =>
    coverage.names.size +
    coverage.named.size +
    coverage.outcomes.size +
    coverage.parts.size +
    coverage.referrers.size +
    (coverage.ways?.size ?? 0);

  /** Report whether the site of a key about to be judged is absent at its
   *  witness — a template body's site never is — and which key it is. */
  const reportPresence = (
    family: "cel" | "schema" | "relation",
    site: string,
    declaration: ConditionedDeclaration,
    unionKeys: Keys | undefined,
    witness: World,
    reads: number,
    coverage: KeyCoverage,
    key: { readonly dead?: DeadBranch; readonly wholeCare?: true },
    lifted = unionKeys === undefined && body.has(site),
  ): void => {
    if (!observingKeyCosts()) return;
    const absent = unionKeys !== undefined && !placeByUnionKeys(union, declaration, unionKeys, witness).present;
    const role = key.dead ? "dead" : key.wholeCare ? "whole-care" : "live";
    reportKeyCost({
      kind: "key-presence",
      family,
      site,
      declaration,
      unionKeys,
      // A template body's key: the way of deciding the body it is read at.
      variant:
        lifted
          ? textOf([
              Object.entries(witness.assignment).filter(([dimension]) => space.definitionOf(dimension) !== undefined),
              witness.bodyForcing ? [...witness.bodyForcing.values()] : [],
            ])
          : 0,
      role,
      absent,
      reads,
      covered: coveredBy(coverage),
    });
  };

  // --- Boundary cells ------------------------------------------------------
  // A key's verdict reads each boundary shape it does not hold as its witness
  // takes it, and names those whose classes differ where it read them: it
  // holds in the cell where each of those takes the witness's class.
  const cellReader = (witness: World): WorldReader<Condition> => ({
    holds: (held) => space.holds(held, witness.assignment),
    taken: () => {
      throw new Error("internal: a named shape's class is read by its condition alone.");
    },
  });
  /** What `declarations` are at the witness, each whole or absent, and where
   *  every one is that. */
  const wholeClass = (declarations: readonly ConditionedDeclaration[], wit: World): ReadClass => {
    const parts: unknown[] = [];
    let condition = TRUE;
    for (const declaration of declarations) {
      const name = declaration.manifest.metadata?.name;
      if (!declared(declaration, wit)) {
        condition = space.and(condition, space.not(declaration.condition));
        parts.push([name, null]);
        continue;
      }
      const projected = project(declaration.manifest, wit);
      condition = space.and(condition, space.and(declaration.condition, projected.taken));
      parts.push([name, projected.value]);
    }
    return { text: textOf(["whole", parts]), condition };
  };
  /** The class each shape of `split` takes at `witness`, the value each
   *  dimension of `splitInputs` does and what each declaration read beyond the
   *  key's classes is, and where all of them take it. */
  const cellAt = (split: KeyCellSplit, within: ResourceManifest, witness: World): { text: string; condition: Condition } => {
    const parts: unknown[] = [];
    let condition = TRUE;
    for (const key of split.inputs) {
      const value = witness.assignment[key];
      parts.push(["input", key, value]);
      condition = space.and(condition, space.literal(key, [value]));
    }
    if (split.beyond.length > 0) {
      const whole = wholeClass(split.beyond, witness);
      parts.push(whole.text);
      condition = space.and(condition, whole.condition);
    }
    if (split.shapes.length === 0) return { text: textOf(parts), condition };
    const reader = input.namedShapes;
    if (!reader) throw new Error("internal: a verdict is split on named shapes no reader answers.");
    const read = cellReader(witness);
    for (const id of split.shapes) {
      const instance = input.shapeInstanceOf(id, within);
      const found = reader.classIn(instance, id, read);
      if (found) {
        parts.push([instance, id, found.index]);
        condition = space.and(condition, found.condition);
      } else {
        parts.push([instance, id, null]);
        condition = space.and(condition, space.not(space.some(reader.classesIn(instance, id).map((each) => each.condition))));
      }
    }
    return { text: textOf(parts), condition };
  };
  /** The key text a split key was found by, its split and its cell's text. */
  const keyCells = new WeakMap<SolvedKey, { base: string; split: KeyCellSplit; cell: string }>();
  /** Whether `key`, found by `base`, holds the verdict at `witness`. */
  const answersAt = (key: SolvedKey, base: string, within: ResourceManifest, witness: World): boolean => {
    const cell = keyCells.get(key);
    if (!cell) return key.text === base;
    return cell.base === base && cellAt(cell.split, within, witness).text === cell.cell;
  };
  /** Where `key`'s cell holds, read at `witness`. */
  const cellConditionOf = (key: SolvedKey, within: ResourceManifest, witness: World): Condition => {
    const cell = keyCells.get(key);
    return cell ? cellAt(cell.split, within, witness).condition : TRUE;
  };
  /** Name `key`, judged at `witness` and found by `base`, by the cell its
   *  verdict holds in; where that cell holds. */
  const settleCell = (key: SolvedKey, base: string, within: ResourceManifest, witness: World): Condition => {
    const split: KeyCellSplit = { shapes: key.verdict.split ?? [], inputs: key.verdict.splitInputs ?? [], beyond: key.verdict.beyond ?? [] };
    if (split.shapes.length === 0 && split.inputs.length === 0 && split.beyond.length === 0) return TRUE;
    const cell = cellAt(split, within, witness);
    keyCells.set(key, { base, split, cell: cell.text });
    (key as { text: string }).text = textOf([base, cell.text]);
    return cell.condition;
  };

  // --- The witness loop ----------------------------------------------------
  /** Judge one key in its own environment, and record what it yields. */
  const judge = (
    census: UnionSite | TemplateBodySite,
    declaration: ConditionedDeclaration,
    key: SolvedKey,
    witness: World,
    coverage: KeyCoverage,
    region?: (witness: World) => CelRegion,
    unionKeys?: Keys,
  ): void => {
    const site = census.id;
    if (region && observingKeyCosts()) {
      reportKeyCost({ kind: "cel-extent", site, nodes: celExtentOf(declaration, region(witness), witness) });
    }
    reportPresence("cel", site, declaration, unionKeys, witness, region ? region(witness).roots.length - 1 : 0, coverage, key);
    const verdict = input.judgeKey({
      site,
      key: key.text,
      declaration,
      witness,
      coverage,
      ...(region ? { region } : {}),
    });
    heldVerdict(key, verdict);
  };
  const heldVerdict = (key: SolvedKey, verdict: CelSiteVerdict): void => {
    (key as { verdict: CelSiteVerdict }).verdict = verdict;
    judgedKeys.add(key);
  };
  /** Every key judged. */
  const judgedKeys = new WeakSet<SolvedKey>();

  /** The witness of the empty key: the one configuration of a space where
   *  nothing varies — no dimension, and no named shape between the instances
   *  reading it. */
  const emptyWitness = ((): World | undefined => {
    if (space.varies || input.namedShapes?.declaredIds().some((id) => input.namedShapes!.varies(id))) return undefined;
    const first = space.firstAssignment(universe);
    return first ? World.key(first) : undefined;
  })();
  /** How many declarations share each written identity. */
  let writtenIdentities: Map<string, number> | undefined;
  const identityOfDeclaration = (declaration: ConditionedDeclaration): string => {
    const meta = declaration.holder.metadata as { name?: unknown; source?: unknown } | undefined;
    return textOf([declaration.holder.kind ?? expansionTagLabel(declaration.holder), meta?.name, meta?.source]);
  };
  /** Whether the empty key judges a site of `declaration` holding under
   *  `condition`: one some configuration takes, of a declaration rather than a
   *  forward view, alone in its written identity — a place is told by it, so
   *  declarations sharing one (a library's instances) keep keys of their own. */
  const emptyKeyHolds = (declaration: ConditionedDeclaration, condition: Condition): boolean => {
    if (!emptyWitness || viewSites.has(declaration) || space.and(condition, universe) === FALSE) return false;
    if (!writtenIdentities) {
      writtenIdentities = new Map();
      for (const each of union.declarations) {
        const identity = identityOfDeclaration(each);
        writtenIdentities.set(identity, (writtenIdentities.get(identity) ?? 0) + 1);
      }
    }
    return writtenIdentities.get(identityOfDeclaration(declaration)) === 1;
  };

  /** The empty key's verdict of each site it judges: in a space where nothing
   *  varies, every site some configuration takes outside a forward view —
   *  one written place held by one such site. */
  const emptyKeyVerdicts = (): ReadonlyMap<UnionSite, CelSiteVerdict> | undefined => {
    if (!emptyWitness || !input.judgeEmptyKey) return undefined;
    const witness = emptyWitness;
    const byId = new Map<string, UnionSite[]>();
    for (const site of sites) {
      if (site.dead || !emptyKeyHolds(site.declaration, site.condition)) continue;
      byId.set(site.id, [...(byId.get(site.id) ?? []), site]);
    }
    const held = [...byId.values()].filter((list) => list.length === 1).map((list) => list[0]!);
    if (held.length === 0) return undefined;
    if (observingKeyCosts()) reportKeyCost({ kind: "key-text", text: EMPTY_KEY_SITE });
    const verdicts = input.judgeEmptyKey({
      sites: held.map((site) => ({ id: site.id, declaration: site.declaration })),
      witness,
      observed: observedClass(witness).covers!.observed!,
    });
    return new Map(held.map((site) => [site, verdicts.get(site.id)!]));
  };

  /** Every site of a declaration no configuration varies — or of the forward
   *  views of one consumer, those no configuration varies — whose key holds in
   *  every one of them, with its key and its verdict, judged together at the
   *  first such site asked for. */
  const sharedVerdicts = new Map<UnionSite, { readonly text: string; readonly verdict: CelSiteVerdict }>();
  const sharedAsked = new Set<object>();
  let invariantHere: ReadonlySet<ConditionedDeclaration> | undefined;
  /** Whether `declaration`, no kind document, is the same in every configuration
   *  kept. */
  const heldThroughout = (declaration: ConditionedDeclaration): boolean => {
    if (isKindDocument(declaration.manifest)) return false;
    invariantHere ??= doorCare(union, universe, input.holdsCutPoint).invariant;
    return invariantHere.has(declaration);
  };
  /** Whether `condition` holds in every configuration kept. */
  const everywhere = (condition: Condition): boolean => space.and(universe, space.not(condition)) === FALSE;
  /** Whether `chains`, read in `module`, read what a site's own environment
   *  alone tells apart: a step, or an input some configuration decides. */
  const readsAlone = (chains: ReturnType<typeof treeReads>["chains"], module: string | undefined, importPath: readonly string[] | undefined): boolean =>
    chains.some(([head, name]) => {
      if (head === "steps") return true;
      if (head !== "variables" && head !== "secrets") return false;
      return choices.inputDimensions(module, importPath, head, name === INDEX_SEGMENT ? undefined : name).length > 0;
    });
  const sharedVerdictOf = (site: UnionSite) => {
    const { judgeSharedKey } = input;
    const together = sharedWith(site.declaration);
    if (!judgeSharedKey || sharedAsked.has(together)) return sharedVerdicts.get(site);
    sharedAsked.add(together);
    const first = space.firstAssignment(universe);
    if (!first) return undefined;
    const witness = World.key(first);
    // An environment's inputs and named shapes are read in one module's import.
    const byModule = new Map<string, { site: UnionSite; text: string; coverage: KeyCoverage }[]>();
    for (const each of celSitesTogether(together)) {
      if (!heldThroughout(each.declaration)) continue;
      const { module, importPath } = (each.declaration.manifest.metadata ?? {}) as { module?: string; importPath?: string[] };
      if (each.dead || each.example || sitesOfId.get(each.id)!.length > 1 || !everywhere(each.condition) || readsAlone(treeOf.get(each)!.chains, module, importPath)) continue;
      const found = keyAt(each, witness);
      if (found.coverage.presence || !everywhere(found.condition)) continue;
      const instance = textOf([module ?? null, importPath ?? null]);
      const list = byModule.get(instance);
      if (list) list.push({ site: each, text: found.text, coverage: found.coverage });
      else byModule.set(instance, [{ site: each, text: found.text, coverage: found.coverage }]);
    }
    for (const held of byModule.values()) {
      const verdicts = judgedTogether(
        held.map(({ site: each, text, coverage }) => ({ id: each.id, text, coverage, declaration: each.declaration })),
        witness,
      );
      for (const { site: each, text } of held) {
        const verdict = verdicts.get(each.id);
        if (verdict) sharedVerdicts.set(each, { text, verdict });
      }
    }
    return sharedVerdicts.get(site);
  };
  /** The verdicts of `held`, keys of one module's sites read at `witness` and
   *  holding in the same configurations, judged in one environment. One reading
   *  what no class covers keeps its own key, never the rest theirs. */
  const judgedTogether = (
    held: readonly { readonly id: string; readonly text: string; readonly coverage: KeyCoverage; readonly declaration: ConditionedDeclaration }[],
    witness: World,
  ): ReadonlyMap<string, CelSiteVerdict> => {
    if (!input.judgeSharedKey || held.length < 2) return new Map();
    const { declaration, text } = held[0]!;
    const verdicts = input.judgeSharedKey({
      sites: held.map((each) => each.id),
      key: text,
      declaration,
      ...(viewSites.has(declaration) ? { views: new Set(held.map((each) => each.declaration)) } : {}),
      witness,
      coverage: joinedCoverage(held.map((each) => each.coverage)),
    });
    if (verdicts) return verdicts;
    const half = held.length >> 1;
    return new Map([...judgedTogether(held.slice(0, half), witness), ...judgedTogether(held.slice(half), witness)]);
  };
  /** What tells the sites judged together: their declaration, or the one writing
   *  the consumers the views holding them stand for. */
  const sharedWith = (declaration: ConditionedDeclaration): object => {
    if (!viewSites.has(declaration)) return declaration;
    const { consumer } = declaration as ConditionedView;
    return (consumer.declaredIn ?? consumer).manifest;
  };
  const sitesTogether = new Map<object, UnionSite[]>();
  const celSitesTogether = (together: object): readonly UnionSite[] => {
    if (sitesTogether.size === 0) {
      for (const site of sites) {
        const list = sitesTogether.get(sharedWith(site.declaration));
        if (list) list.push(site);
        else sitesTogether.set(sharedWith(site.declaration), [site]);
      }
    }
    return sitesTogether.get(together) ?? [];
  };

  // Sites in the order their step reads go: a producer before its readers.
  const levelOf = new Map<UnionSite, number>();
  const level = (site: UnionSite, trail: Set<UnionSite>): number => {
    const known = levelOf.get(site);
    if (known !== undefined) return known;
    trail.add(site);
    let out = 0;
    for (const producer of producersOf(site)) {
      if (group.get(producer) === group.get(site) || trail.has(producer)) continue;
      out = Math.max(out, level(producer, trail) + 1);
    }
    trail.delete(site);
    levelOf.set(site, out);
    return out;
  };
  const levels: UnionSite[][] = [];
  for (const site of sites) (levels[level(site, new Set())] ??= []).push(site);

  const endCelSiteKeys = startAnalysisStage("celSiteKeys");
  // Where nothing varies every key is empty: the sites of declarations,
  // judged once in one environment, each holding wherever it is taken.
  const empty = emptyKeyVerdicts();
  for (const wave of levels) {
    if (!wave) continue;
    const pending: {
      site: UnionSite;
      key: SolvedKey;
      witness: World;
      coverage: KeyCoverage;
      region?: (witness: World) => CelRegion;
    }[] = [];
    for (const site of wave) {
      const keys: SolvedKey[] = siteKeys.get(site) ?? [];
      siteKeys.set(site, keys);
      const all = solved.get(site.id) ?? [];
      solved.set(site.id, all);
      if (site.dead) {
        // One key, read where its choice is reached with the branch forced: it
        // holds in no configuration.
        const witness = deadWitness(site.dead.branch);
        const found = keyAt(site, witness);
        const key: SolvedKey = {
          text: found.text,
          condition: FALSE,
          verdict: { diagnostics: [], facts: [] },
          dead: site.dead.branch,
        };
        keys.push(key);
        all.push(key);
        pending.push({ site, key, witness, coverage: found.coverage, ...regionOfKey(site, witness, found.region) });
        continue;
      }
      const emptyVerdict = empty?.get(site);
      if (emptyVerdict) {
        const key: SolvedKey = { text: EMPTY_KEY_SITE, condition: space.and(site.condition, universe), verdict: emptyVerdict };
        judgedKeys.add(key);
        keys.push(key);
        all.push(key);
        continue;
      }
      const shared = sharedVerdictOf(site);
      if (shared) {
        const key: SolvedKey = { text: shared.text, condition: universe, verdict: shared.verdict };
        judgedKeys.add(key);
        keys.push(key);
        all.push(key);
        continue;
      }
      let remaining = space.and(site.condition, universe);
      while (remaining !== FALSE) {
        const w = space.firstAssignment(remaining)!;
        const witness: World = World.key(w);
        const found = keyAt(site, witness);
        // A key some configuration holds is judged for the kept ones alone.
        const condition = space.and(found.condition, universe);
        if (!space.holds(condition, w)) {
          throw new Error(`internal: the key of ${site.id} does not hold where it was read.`);
        }
        const within = site.declaration.manifest;
        const known = keys.find((key) => !key.dead && answersAt(key, found.text, within, witness));
        let held: Condition;
        if (known) {
          held = space.and(condition, cellConditionOf(known, within, witness));
          known.condition = space.or(known.condition, held);
        } else {
          // Judged here: where its verdict holds is what it read.
          const key: SolvedKey = { text: found.text, condition, verdict: { diagnostics: [], facts: [] } };
          const { region } = regionOfKey(site, witness, found.region);
          judge(site, site.declaration, key, witness, found.coverage, region, site.unionKeys);
          held = space.and(condition, settleCell(key, found.text, within, witness));
          const same = keyCells.has(key) ? keys.find((each) => !each.dead && each.text === key.text) : undefined;
          if (same) same.condition = space.or(same.condition, held);
          else {
            key.condition = held;
            keys.push(key);
            all.push(key);
          }
        }
        remaining = space.and(remaining, space.not(held));
      }
    }
    for (const { site, key, witness, coverage, region } of pending) judge(site, site.declaration, key, witness, coverage, region, site.unionKeys);
  }
  for (const declaration of new Set(sites.map((site) => site.declaration))) input.releaseRegions?.(declaration);
  endCelSiteKeys();

  // A template body's expressions, read once off its lifted reading
  // (`template-body-sites.ts`): each keyed over its definition's own
  // dimensions and the configurations kept, what it reads of the body read
  // unit by unit as each key's witness decides it.
  const body = new Set<string>();
  const holderOf = new Map<ResourceManifest, ConditionedDeclaration>();
  for (const declaration of union.declarations) holderOf.set(declaration.manifest, declaration);
  /** Each template body site's declaration and reads. */
  const bodyEntries = new Map<
    TemplateBodySite,
    { declaration: ConditionedDeclaration; module?: string; importPath?: readonly string[]; reads: ReturnType<typeof treeReads>[] }
  >();
  const bodySitesById = new Map<string, TemplateBodySite[]>();
  const bodyKeysOf = new Map<TemplateBodySite, SolvedKey[]>();
  /** A template body site's key at the witness. */
  const bodyKeyAt = (site: TemplateBodySite, witness: World) => readingKeyOf(site.holder, true, () => bodyKeyOf(site, witness));
  const bodyKeyOf = (site: TemplateBodySite, witness: World) => {
    const { module, importPath, reads } = bodyEntries.get(site)!;
    const classes: ReadClass[] = [];
    const names = new Set<string>();
    let all = false;
    let held = false;
    for (const { chains, calls } of reads) {
      for (const chain of chains) {
        const [head, second] = chain;
        const name = second === undefined || second === INDEX_SEGMENT ? undefined : second;
        if (!GIVEN_BY_THE_DEFINITION.has(String(head))) held = true;
        // An input is read as its declared type, the verdict split on what it
        // read differently — but in a branch no configuration takes, whose key
        // holds no cell.
        if (head === "needs" || head === "resources" || ((head === "variables" || head === "secrets") && site.dead)) {
          classes.push(inputClass(module, importPath, head, name, witness));
        }
        // A name that is a resource's or an entry's, read as a need, is refused
        // naming `resources`.
        if (head === "resources" || (head === "needs" && name !== undefined)) {
          classes.push(...nameReadClasses(name ? [name] : nameIndex.names(), witness, dispatchPlaces, false).classes);
          if (name) names.add(name);
          else all = true;
        }
      }
      if (calls.size > 0) {
        classes.push(...callReadClasses(bodyEntries.get(site)!.declaration.manifest, calls, witness).classes);
      }
    }
    // A body's site is a kind document's: typed through the observed-state
    // context where no region of its own applies.
    classes.push(observedClass(witness));
    classes.push(...site.unitClasses(witness, all ? "all" : [...names], held));
    return keyOf([site.id, site.dead ? "dead" : "live"], site.dead ? universe : space.and(site.condition, universe), classes);
  };
  type BodyKeyRead = { readonly site: TemplateBodySite; readonly witness: World; readonly found: ReturnType<typeof bodyKeyAt> };
  /** The verdicts of the keys among `reads` — sites of one body, each read at
   *  the first witness it is open at — that another of them holds with: read at
   *  one witness and holding in the same configurations, so what any of their
   *  classes covers is there what it is throughout each. Judged together. */
  const bodyVerdictsTogether = (declaration: ConditionedDeclaration, reads: readonly BodyKeyRead[]): ReadonlyMap<TemplateBodySite, CelSiteVerdict> => {
    const out = new Map<TemplateBodySite, CelSiteVerdict>();
    const alike = new Map<string, BodyKeyRead[]>();
    for (const read of reads) {
      const { module, importPath, reads: trees } = bodyEntries.get(read.site)!;
      if (read.found.coverage.presence || trees.some(({ chains }) => readsAlone(chains, module, importPath))) continue;
      const text = `${worldText(read.witness)}\0${read.found.condition}`;
      const list = alike.get(text);
      if (list) list.push(read);
      else alike.set(text, [read]);
    }
    for (const held of alike.values()) {
      const verdicts = judgedTogether(held.map(({ site, found }) => ({ id: site.id, text: found.text, coverage: found.coverage, declaration })), held[0]!.witness);
      for (const { site } of held) {
        const verdict = verdicts.get(site.id);
        if (verdict) out.set(site, verdict);
      }
    }
    return out;
  };
  const endBodySiteKeys = startAnalysisStage("bodySiteKeys");
  {
    const byBody = new Map<ConditionedDeclaration, TemplateBodySite[]>();
    for (const site of input.bodySites) {
      const declaration = holderOf.get(site.holder);
      if (!declaration) throw new Error(`internal: the template body site ${site.id} has no declaration in the union.`);
      body.add(site.id);
      bodySitesById.set(site.id, [...(bodySitesById.get(site.id) ?? []), site]);
      const meta = site.holder.metadata as { module?: string; importPath?: string[] } | undefined;
      bodyEntries.set(site, {
        declaration,
        ...(meta?.module !== undefined ? { module: meta.module } : {}),
        ...(meta?.importPath ? { importPath: meta.importPath } : {}),
        reads: site.expressions.map(({ engine, source }) => treeReads(engine, source, input.moduleNamesOf(site.holder))),
      });
      bodyKeysOf.set(site, []);
      const held = byBody.get(declaration);
      if (held) held.push(site);
      else byBody.set(declaration, [site]);
    }
    for (const [declaration, bodySites] of byBody) {
      // Two sites read at one configuration are read at one world.
      const worlds = new Map<string, World>();
      const worldAt = (site: TemplateBodySite, first: Assignment): World => {
        const world = site.dead ? site.dead.world.asBody(first) : World.key(first);
        const text = worldText(world);
        const known = worlds.get(text);
        if (!known) worlds.set(text, world);
        return known ?? world;
      };
      // Where each site is still to be read. A dead branch's is read with its
      // body decided at the branch's baseline, the branch forced, in every
      // configuration kept.
      let open = bodySites
        .map((site) => ({ site, remaining: space.and(site.dead ? site.reach! : site.condition, universe) }))
        .filter(({ remaining }) => remaining !== FALSE);
      while (open.length > 0) {
        const reads = open.map(({ site, remaining }) => {
          const witness = worldAt(site, space.firstAssignment(remaining)!);
          const found = bodyKeyAt(site, witness);
          if (!space.holds(found.condition, witness.assignment)) {
            throw new Error(`internal: the key of template body site ${site.id} does not hold where it was read.`);
          }
          return { site, remaining, witness, found };
        });
        const within = declaration.manifest;
        const asked = reads.filter(({ site, found, witness }) => !bodyKeysOf.get(site)!.some((key) => answersAt(key, found.text, within, witness)));
        const together = bodyVerdictsTogether(declaration, asked);
        open = [];
        for (const { site, remaining, witness, found } of reads) {
          const keys = bodyKeysOf.get(site)!;
          const known = keys.find((key) => answersAt(key, found.text, within, witness));
          let held: Condition;
          if (known) {
            held = space.and(found.condition, cellConditionOf(known, within, witness));
            known.condition = space.or(known.condition, held);
          } else {
            const key: SolvedKey = {
              text: found.text,
              condition: found.condition,
              verdict: { diagnostics: [], facts: [] },
              ...(site.dead ? { bodyDead: site.dead } : {}),
            };
            const verdict = together.get(site);
            if (verdict) heldVerdict(key, verdict);
            else judge(site, declaration, key, witness, found.coverage);
            // A branch no configuration takes is judged at its own witness alone.
            held = site.dead ? found.condition : space.and(found.condition, settleCell(key, found.text, within, witness));
            const same = keyCells.has(key) ? keys.find((each) => each.text === key.text) : undefined;
            if (same) same.condition = space.or(same.condition, held);
            else {
              key.condition = held;
              keys.push(key);
            }
          }
          const rest = space.and(remaining, space.not(held));
          if (rest !== FALSE) open.push({ site, remaining: rest });
        }
      }
    }
    for (const site of input.bodySites) solved.set(site.id, [...(solved.get(site.id) ?? []), ...bodyKeysOf.get(site)!]);
  }
  endBodySiteKeys();
  /** A template body site read where a branch no configuration takes reads it:
   *  its whole-care key at that witness, shared by text with the site's other
   *  whole-care keys — the body decided at its definition's first values. */
  const wholeCareBody = new Map<TemplateBodySite, Map<World, Map<string, SolvedKey | null>>>();
  const wholeCareBodyKeyOf = (id: string, wit: World): SolvedKey | undefined => {
    const site = (bodySitesById.get(id) ?? []).find((s) => !s.dead);
    if (!site) return undefined;
    const at = { assignment: site.firstAssignment };
    if (!space.holds(site.condition, { ...wit.assignment, ...at.assignment })) return undefined;
    let byWitness = wholeCareBody.get(site);
    if (!byWitness) wholeCareBody.set(site, (byWitness = new Map()));
    let byAssignment = byWitness.get(wit);
    if (!byAssignment) byWitness.set(wit, (byAssignment = new Map()));
    const memo = assignmentKey(at.assignment);
    const known = byAssignment.get(memo);
    let key = known ?? undefined;
    if (known === undefined) {
      const witness: World = wit.withAssignment({ ...wit.assignment, ...at.assignment });
      const found = bodyKeyAt(site, witness);
      const keys = solved.get(id)!;
      const declaration = bodyEntries.get(site)!.declaration;
      key = keys.find((k) => k.wholeCare && answersAt(k, found.text, declaration.manifest, witness));
      if (!key) {
        key = { text: found.text, condition: FALSE, verdict: { diagnostics: [], facts: [] }, wholeCare: true };
        judge(site, declaration, key, witness, found.coverage);
        settleCell(key, found.text, declaration.manifest, witness);
        keys.push(key);
      }
      byAssignment.set(memo, key);
    }
    if (key && observingKeyCosts()) reportKeyCost({ kind: "forced-read", site: id, text: key.text, role: "whole-care" });
    return key;
  };

  // --- A declaration's own checks ----------------------------------------
  // Each site of a declaration's own checks (`own-check-sites.ts`) is judged
  // once per key: the region's content as the witness projects it, its cut
  // regions aside, and what checking it reads beyond it — the named shapes its
  // kind's schema reaches, the inputs a whole-value chain in it is held to
  // as their decided value, and every annotation read in it.
  /** Whether a site rooted at `path`, its region holding the branches `held`
   *  no configuration takes at the branch's witness, is in its reach. */
  const inReach = (path: readonly ChoiceStep[], held: readonly AlternativeOption[], branch: DeadBranch): boolean =>
    throughBranch(path, branch) || held.some((option) => throughBranch(option.path, branch));
  /** The branches no configuration takes whose choice `declaration` holds, or
   *  which it lies in, in the choice reading's order. */
  const deadBranchesIn = new Map<ConditionedDeclaration, readonly DeadBranch[]>();
  const deadBranchesOf = (declaration: ConditionedDeclaration): readonly DeadBranch[] => {
    const known = deadBranchesIn.get(declaration);
    if (known) return known;
    const found = new Set<DeadBranch>();
    const take = (path: readonly ChoiceStep[]) => {
      for (const branch of deadBranches) if (throughBranch(path, branch)) found.add(branch);
    };
    take(declaration.path);
    const walk = (value: unknown): void => {
      if (isAlternatives(value)) {
        for (const option of value.options) {
          take(option.path);
          if (option.present) walk(option.value);
        }
        return;
      }
      if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return;
      for (const field of Array.isArray(value) ? value : Object.values(value)) walk(field);
    };
    if (deadBranches.length > 0) walk(declaration.manifest);
    const out = deadBranches.filter((branch) => found.has(branch));
    deadBranchesIn.set(declaration, out);
    return out;
  };
  /** The own-check and relation sites in each branch's reach, in site order. */
  const ownReach = new Map<DeadBranch, string[]>();
  const relationReach = new Map<DeadBranch, Set<string>>();

  /** The regions carved out of a site at the witness: one cut beneath a
   *  varying slot only where the slot holds. */
  const carvedIn = (site: OwnSite, wit: World): string[] => carvedWhere(site, (condition) => space.holds(condition, wit.assignment));

  /** The union node at `unionKeys` of `root`, every choice on the way settled
   *  at the witness; the last, the region's own root, left as it is. */
  const unionNodeAt = (root: unknown, unionKeys: Keys, wit: World): unknown => {
    let node = root;
    for (const key of unionKeys) {
      while (isAlternatives(node)) {
        const option = optionAt(node, wit);
        node = option?.present ? option.value : undefined;
      }
      if (node === null || typeof node !== "object") return undefined;
      node = (node as Record<string | number, unknown>)[key as string];
    }
    return node;
  };

  /** A site's region at the witness, its cut regions standing as markers: its
   *  content, the options taken in it, its expressions and its inline
   *  declarations. */
  const regionOf = (site: OwnSite, wit: World) => regionWalk(site.declaration, site.unionKeys, new Set(carvedIn(site, wit)), wit);
  /** The region of `declaration` rooted at `unionKeys` at the witness, each
   *  place at `carved` (union keys' text) beneath its root standing as a
   *  marker: its content, where the options taken in it hold, its expressions,
   *  its references and its inline declarations. */
  const regionWalk = (declaration: ConditionedDeclaration, unionKeys: Keys, carved: ReadonlySet<string>, wit: World) => {
    const expressions: { engine: string; source: string }[] = [];
    const refs: { value: unknown; unionKeys: Keys }[] = [];
    const inlines: Record<string, any>[] = [];
    const dead: AlternativeOption[] = [];
    const walk = (value: unknown, keys: Keys): { value: unknown; taken: Condition } => {
      if (keys.length > unionKeys.length && carved.has(JSON.stringify(keys))) return { value: CARVED_PLACE, taken: TRUE };
      if (isAlternatives(value)) {
        for (const option of value.options) if (option.unreachable && option.present) dead.push(option);
        const option = optionAt(value, wit);
        if (!option) return { value: "$none", taken: FALSE };
        if (!option.present) return { value: "$absent", taken: option.condition };
        const inner = walk(option.value, keys);
        return { value: inner.value, taken: space.and(option.condition, inner.taken) };
      }
      if (isTaggedSentinel(value)) {
        if (isRefSentinel(value)) refs.push({ value, unionKeys: keys });
        else if (!isKindExample(declaration.manifest, keys)) expressions.push({ engine: value.engine, source: value.source });
        return { value, taken: TRUE };
      }
      if (value === null || typeof value !== "object" || (value as { __compiled?: unknown }).__compiled) return { value, taken: TRUE };
      let taken = TRUE;
      if (Array.isArray(value)) {
        const items = value.map((item, i) => {
          const inner = walk(item, [...keys, i]);
          taken = space.and(taken, inner.taken);
          return inner.value;
        });
        return { value: items, taken };
      }
      const out: Record<string, unknown> = {};
      for (const [key, field] of Object.entries(value)) {
        const inner = walk(field, [...keys, key]);
        taken = space.and(taken, inner.taken);
        out[key] = inner.value;
      }
      if (keys.length > 0 && typeof out.kind === "string") inlines.push(out);
      return { value: out, taken };
    };
    const projected = walk(unionNodeAt(declaration.manifest, unionKeys, wit), unionKeys);
    return { ...projected, expressions, refs, inlines, dead };
  };

  /** Every schema node a declaration's data at `keys`, on the way to it and
   *  beneath it is judged against, each with its data path, where its
   *  declaration begins and the named shape whose document holds it; the
   *  named shapes followed join `shapes`. `boundaries.stops` names the
   *  references written inside a named shape that are boundaries — beneath
   *  `keys` alone when `beneath` — and `boundaries.lookup` answers a shape in
   *  place of the witness. */
  const nodesUnder = (
    data: unknown,
    keys: Keys,
    within: ResourceManifest,
    shapes: Set<string>,
    wit: World,
    carved: readonly Keys[] = [],
    boundaries?: {
      readonly stops?: (id: string) => boolean;
      readonly beneath?: boolean;
      readonly lookup?: (id: string) => Record<string, any> | undefined;
      /** Walked from `keys` alone, at `node` of the named shape `shape`'s
       *  `document`, in the declaration beginning at `root`; no inline
       *  declaration beneath a boundary is walked — its sub-verdict's. */
      readonly start?: { readonly node: Record<string, any>; readonly document: Record<string, any>; readonly shape: string; readonly root: Keys };
    },
  ): { node: Record<string, any>; at: Keys; root: Keys; shape?: string }[] => {
    const out: { node: Record<string, any>; at: Keys; root: Keys; shape?: string }[] = [];
    const carvedTexts = new Set(carved.map((keys) => textOf(keys)));
    // A named shape's own documents, by identity, each with its shape's id: a
    // reference written inside one that `boundaries` stops at is a boundary,
    // never followed.
    const shapeDocuments = new WeakMap<object, string>();
    const lookup = (id: string) => boundaries?.lookup?.(id) ?? input.shapeOf(id, wit);
    /** The data places a boundary stands at, where nothing beneath is walked. */
    const closed = new Set<string>();
    const visit = (node: unknown, at: Keys, root: Keys, document: Record<string, any>, seen: Set<object>): void => {
      if (!node || typeof node !== "object" || Array.isArray(node)) return;
      // A carved place is its own site's: nothing at or beneath it is read here.
      if (carvedTexts.size > 0 && carvedTexts.has(textOf(at))) return;
      const schema = node as Record<string, any>;
      if (seen.has(schema)) return;
      const guard = new Set(seen).add(schema);
      if (typeof schema.$ref === "string") {
        const ref = schema.$ref as string;
        const { shape: id } = schemaReferenceParts(ref);
        const boundary =
          id !== undefined &&
          boundaries?.stops !== undefined &&
          (!boundaries.beneath || at.length >= keys.length) &&
          shapeDocuments.has(document) &&
          boundaries.stops(id);
        if (boundary && boundaries?.start) closed.add(textOf(at));
        if (!boundary) {
          if (id !== undefined) {
            const shape = input.shapeNameOf(id);
            if (shape !== undefined) shapes.add(shape);
          }
          const target = resolveSchemaReference(ref, document, lookup);
          if (target) {
            if (id !== undefined) shapeDocuments.set(target.document, id);
            visit(target.node, at, root, target.document, guard);
          }
        }
      }
      const shape = shapeDocuments.get(document);
      out.push(shape === undefined ? { node: schema, at, root } : { node: schema, at, root, shape });
      for (const branch of ["allOf", "anyOf", "oneOf"] as const) {
        if (Array.isArray(schema[branch])) for (const member of schema[branch]) visit(member, at, root, document, guard);
      }
      const value = valueAt(data, at);
      if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return;
      // On the way to the region its one key; beneath it, every child.
      const children: [string | number, unknown][] =
        at.length < keys.length
          ? [[keys[at.length]!, valueAt(value, [keys[at.length]!])]]
          : Array.isArray(value)
            ? value.map((item, i) => [i, item])
            : Object.entries(value as Record<string, unknown>);
      for (const [key, child] of children) {
        const next = [...at, key];
        // An inline declaration beneath a field is judged by its own kind.
        if (
          at.length > 0 &&
          !closed.has(textOf(at)) &&
          child &&
          typeof child === "object" &&
          !Array.isArray(child) &&
          typeof (child as { kind?: unknown }).kind === "string" &&
          (child as { kind: string }).kind !== "Telo.Definition"
        ) {
          const nested = input.schemaOf(child as Record<string, any>, within);
          if (nested) {
            visit(nested, next, next, nested, new Set());
            continue;
          }
        }
        if (typeof key === "number") {
          if (schema.items && !Array.isArray(schema.items)) visit(schema.items, next, root, document, guard);
          if (Array.isArray(schema.items)) visit(schema.items[key], next, root, document, guard);
          if (Array.isArray(schema.prefixItems)) visit(schema.prefixItems[key], next, root, document, guard);
          continue;
        }
        const properties = schema.properties as Record<string, unknown> | undefined;
        if (properties && Object.hasOwn(properties, key)) {
          visit(properties[key], next, root, document, guard);
          continue;
        }
        let matched = false;
        for (const [pattern, member] of Object.entries((schema.patternProperties ?? {}) as Record<string, unknown>)) {
          try {
            if (schemaPattern(pattern, "u").test(key)) {
              matched = true;
              visit(member, next, root, document, guard);
            }
          } catch {
            // A pattern RE2 cannot read is the schema check's to report.
          }
        }
        if (!matched && schema.additionalProperties && typeof schema.additionalProperties === "object") {
          visit(schema.additionalProperties, next, root, document, guard);
        }
      }
    };
    const start = boundaries?.start;
    if (start) {
      shapeDocuments.set(start.document, start.shape);
      visit(start.node, keys, start.root, start.document, new Set());
      return out;
    }
    const rootSchema = input.schemaOf(data as Record<string, any>, within);
    if (rootSchema) visit(rootSchema, [], [], rootSchema, new Set());
    return out;
  };

  /** The keywords holding the schemas a walk meets beneath a node. */
  const SCHEMA_CHILDREN = new Set([
    "properties", "patternProperties", "additionalProperties", "propertyNames", "items", "prefixItems",
    "additionalItems", "contains", "allOf", "anyOf", "oneOf", "not", "if", "then", "else",
    "dependentSchemas", "dependencies", "$defs", "definitions", "unevaluatedProperties", "unevaluatedItems",
  ]);

  /**
   * A varying named shape a relation key's walk to `keys` passes only on the
   * way, held as what the way reads in it — the nodes of its document met on
   * the way, each without the schemas beneath it — under every class of the
   * shape meeting the same ones: a reach edge through the shape, never its
   * content. Covers the shape's name as a way, so the door reads the class it
   * holds without holding its declaration.
   */
  const wayClass = (
    id: string,
    data: unknown,
    keys: Keys,
    within: ResourceManifest,
    wit: World,
  ): ReadClass => {
    const reader = input.namedShapes!;
    const instance = input.shapeInstanceOf(id, within);
    const wayText = (schema: Record<string, any>): string =>
      textOf(
        nodesUnder(data, keys, within, new Set(), wit, [], { stops: shapeVaries, beneath: true, lookup: (shape) => (shape === id ? schema : undefined) })
          .filter((found) => found.shape === id && found.at.length < keys.length)
          .map((found) => [found.at, Object.fromEntries(Object.entries(found.node).filter(([keyword]) => !SCHEMA_CHILDREN.has(keyword)))]),
      );
    const held = reader.classIn(instance, id, readAt(wit));
    const name = input.shapeNameOf(id);
    const covers: Cover | undefined = name === undefined ? undefined : { ways: [name] };
    if (!held) {
      return {
        text: textOf(["way", id, null]),
        condition: space.not(space.some(reader.classesIn(instance, id).map((each) => each.condition))),
        ...(covers ? { covers } : {}),
      };
    }
    const text = wayText(held.schema);
    let condition = held.condition;
    for (const each of reader.classesIn(instance, id)) {
      if (each !== held && wayText(each.schema) === text) condition = space.or(condition, each.condition);
    }
    return { text: textOf(["way", id, text]), condition, ...(covers ? { covers } : {}) };
  };

  /** The places every annotation in a region of `data`, a declaration
   *  written in `within`'s module, reads: each annotated node read for every
   *  list item it may cover. */
  const regionAnnotationPlaces = (
    nodes: readonly { node: Record<string, any>; at: Keys; root: Keys }[],
    data: unknown,
    within: ResourceManifest,
  ): ReadPlace[] => {
    const out = new Map<string, ReadPlace>();
    for (const { node, at, root } of nodes) {
      const definition = definitionAt(data, root, within);
      const schema = schemaAt(data, root, within);
      const local = at.slice(root.length);
      let deepest: Keys = [];
      for (let i = local.length - 1; i >= 0; i--) {
        if (typeof local[i] === "number") {
          deepest = local.slice(0, i + 1);
          break;
        }
      }
      const items: Keys[] = [deepest];
      const value = valueAt(data, at);
      if (Array.isArray(value)) value.forEach((_, i) => items.push([...local, i]));
      for (const item of items) {
        const annotated = (target: Record<string, any>): ReadPlace[] => {
          const places: ReadPlace[] = [];
          for (const [keyword, annotation] of Object.entries(target)) {
            if (!keyword.startsWith("x-telo-")) continue;
            const reporter = readReporterOf(keyword);
            if (!reporter) continue;
            places.push(...reporter({ value: annotation, node: target, at: local, item, delegate: annotated, definition, schema, projectionDeclarer: input.projectionDeclarerOf(definition) }));
          }
          return places;
        };
        for (const place of annotated(node)) {
          const rooted = placedAt(place, root);
          out.set(placeText(rooted), rooted);
        }
      }
    }
    return [...out.values()];
  };

  // What every CEL site of a declaration was typed as is read by the checks
  // joining a value to its slot: each site's facts at the witness, a class
  // holding wherever the site's keys give the same facts.
  const unionSitesOf = new Map<ConditionedDeclaration, UnionSite[]>();
  for (const u of sites) unionSitesOf.set(u.declaration, [...(unionSitesOf.get(u.declaration) ?? []), u]);
  // A template body's sites, by the definition holding them: what a relation
  // site of its body reads the facts of.
  const bodySitesOf = new Map<string, string[]>();
  for (const id of body) {
    const identity = JSON.stringify((JSON.parse(id) as unknown[]).slice(0, 3));
    bodySitesOf.set(identity, [...(bodySitesOf.get(identity) ?? []), id]);
  }
  const factsTexts = new WeakMap<SolvedKey, string>();
  const factsTextOf = (key: SolvedKey): string => {
    let text = factsTexts.get(key);
    if (text === undefined) factsTexts.set(key, (text = textOf(key.verdict.facts)));
    return text;
  };
  /** What the expressions written at `id` were typed as at `wit`, occurrence
   *  by occurrence: a dead branch's own keys where the witness forces it. A
   *  relation key reads those of its own declaration's sites alone — another
   *  declaration's at the same written place (a view's beside its consumer's,
   *  two declarations of one holder) are not its occurrences. */
  const celFactsAt = (id: string, wit: World, dead: DeadBranch | undefined, only: ConditionedDeclaration) => {
    const all = sitesOfId.get(id);
    if (!all && !dead) {
      const key = bodyKeyAtWitness(id, wit);
      return key ? key.verdict.facts : undefined;
    }
    if (!all) return verdictOfKeys(keysAt(id, wit.assignment, dead))?.facts;
    const keys: SolvedKey[] = [];
    for (const site of all) {
      const key = dead
        ? site.dead && site.dead.branch !== dead
          ? undefined
          : forcedKeyOf(site, dead, deadWitness(dead))
        : liveKey(siteKeys.get(site) ?? [], wit.assignment);
      if (!key) continue;
      if (site.declaration === only) keys.push(key);
    }
    return verdictOfKeys(keys)?.facts;
  };
  /** The class of what the expressions written at `id` were typed as at `wit`:
   *  holding wherever each site there holds a key giving the same facts, and
   *  every other site there holds none. */
  const factsClassAt = (id: string, wit: World, dead: DeadBranch | undefined): ReadClass | undefined => {
    const own = sitesOfId.get(id);
    // A template body site read as the witness decides the body: holding
    // wherever its keys give the same facts.
    if (!own && !dead) {
      const key = bodyKeyAtWitness(id, wit);
      if (!key) return undefined;
      const site = (bodySitesById.get(id) ?? []).find((s) => bodyKeysOf.get(s)!.includes(key))!;
      let held = FALSE;
      for (const other of bodyKeysOf.get(site)!) if (factsTextOf(other) === factsTextOf(key)) held = space.or(held, other.condition);
      return { text: textOf(["facts", id, [factsTextOf(key)]]), condition: held };
    }
    const keys = keysAt(id, wit.assignment, dead);
    if (keys.length === 0) return undefined;
    let condition = TRUE;
    const texts: string[] = [];
    const sameFacts = (list: readonly SolvedKey[], key: SolvedKey): Condition => {
      if (key.dead) return key.condition;
      let held = FALSE;
      for (const other of list) {
        if (!other.dead && factsTextOf(other) === factsTextOf(key)) held = space.or(held, other.condition);
      }
      return held;
    };
    if (!own) {
      // A whole-care key's facts are read alone.
      condition = TRUE;
      texts.push(factsTextOf(keys[0]!));
    } else {
      for (const site of own) {
        const list = siteKeys.get(site) ?? [];
        if (!keys.some((k) => list.includes(k))) {
          condition = space.and(condition, space.not(space.some(list.filter((k) => !k.dead).map((k) => k.condition))));
        }
      }
      for (const key of keys) {
        const list = own.map((site) => siteKeys.get(site) ?? []).find((l) => l.includes(key))!;
        condition = space.and(condition, sameFacts(list, key));
        texts.push(factsTextOf(key));
      }
    }
    return { text: textOf(["facts", id, texts]), condition };
  };

  /** An own-check site's key at the witness — a template body unit's in the
   *  branch `bodyDead` no value its definition can be given takes, where given. */
  const ownKeyAt = (site: OwnSite, wit: World, dead?: DeadBranch, phase: OwnPhase = "final", bodyDead?: BodyUnitDeadBranch) =>
    readingKeyOf(site.declaration.manifest, false, () => anchoredAt(site, () => ownKeyIn(site, wit, dead, phase, bodyDead)));
  /** What a reference written at `ref.unionKeys` of `declaration` resolves to:
   *  its outcome, never the content of the declaration it names. */
  const refOutcomeClasses = (declaration: ConditionedDeclaration, ref: { value: unknown; unionKeys: Keys }, wit: World): ReadClass[] => {
    const resolution = resolutionAt(declaration, ref.value, ref.unionKeys, wit);
    return resolution ? [resolution.outcomeClass] : [];
  };
  // The reads of a region: what a key's or a sub-verdict's region of a
  // declaration reads beyond its own content.
  /** The inputs `expressions`, written in `declaration`, read: the named
   *  shapes each input's declaration names, and — for a whole-value chain the
   *  narrowed-literal substitution replaces, which holds the input to its slot
   *  as its decided value — what the configuration decides of it. */
  const inputReads = (declaration: ConditionedDeclaration, expressions: readonly { engine: string; source: string }[], wit: World): ReadClass[] => {
    const module = (declaration.manifest.metadata as { module?: string } | undefined)?.module;
    const importPath = (declaration.manifest.metadata as { importPath?: string[] } | undefined)?.importPath;
    const classes: ReadClass[] = [];
    for (const { engine, source } of expressions) {
      const chain = narrowedChainOf(engine, source);
      const narrowed = chain === undefined ? undefined : choices.narrowableChains(module, importPath).get(chain);
      if (narrowed) classes.push(inputClass(module, importPath, narrowed.input, narrowed.name, wit));
      for (const [head, second] of treeReads(engine, source, input.moduleNamesOf(declaration.manifest)).chains) {
        if (head !== "variables" && head !== "secrets" && head !== "resources") continue;
        const name = second === undefined || second === INDEX_SEGMENT ? undefined : second;
        classes.push(...inputShapeClasses(declaration.manifest, module, head, name, wit));
      }
    }
    return classes;
  };
  /** The places each annotation on `nodes`, met in `data` of `declaration`,
   *  reads — each onto `readKeys` but a referrers read — and what each
   *  resolves to: a reference one hop by its value, the outcome of every
   *  reference there and the places its reader names in what each names, a
   *  template body's reference to a sibling entry by the body's lookup; a
   *  reference followed on, by the places its reader names. */
  const annotationReads = (
    declaration: ConditionedDeclaration,
    data: unknown,
    nodes: readonly { node: Record<string, any>; at: Keys; root: Keys }[],
    wit: World,
    readKeys: Keys[],
  ): ReadClass[] => {
    const classes: ReadClass[] = [];
    for (const place of regionAnnotationPlaces(nodes, data, declaration.manifest)) {
      if (place.kind !== "referrers") readKeys.push(place.keys);
      if (place.kind !== "reference" || place.transitive) {
        classes.push(...withOwnPlaces(declaration, readKeys, wit, (ownReads) => placeClasses(declaration, place, wit, ownReads)));
        continue;
      }
      classes.push(...placeClasses(declaration, { kind: "value", keys: place.keys }, wit));
      const at = placeByProjectedKeys(union, declaration, place.keys, wit);
      if (!at.present) continue;
      const read = regionWalk(declaration, at.unionKeys, new Set(), wit);
      for (const ref of read.refs) {
        // A template body's reference to a sibling entry reads that entry,
        // a place of the definition.
        const body = TEMPLATE_BODY_FIELDS.includes(String(place.keys[0])) ? bodyTargetOf(declaration, ref.value, wit) : undefined;
        if (body) classes.push(body.found);
        if (body?.keys) readKeys.push(body.keys);
        if (body?.target.kind === "sibling") continue;
        classes.push(
          ...(place.reads === READS_IDENTITY
            ? refOutcomeClasses(declaration, ref, wit)
            : withOwnPlaces(declaration, readKeys, wit, (ownReads) =>
                resolvedTargetClasses(declaration, ref.value, ref.unionKeys, wit, place.reads, false, ownReads),
              )),
        );
      }
    }
    return classes;
  };
  const ownKeyIn = (site: OwnSite, wit: World, dead: DeadBranch | undefined, phase: OwnPhase, bodyDead: BodyUnitDeadBranch | undefined) => {
    const outcomeClasses = (declaration: ConditionedDeclaration, ref: { value: unknown; unionKeys: Keys }): ReadClass[] =>
      refOutcomeClasses(declaration, ref, wit);
    const declaration = site.declaration;
    const region = regionOf(site, wit);
    const classes: ReadClass[] = [{ text: textOf(region.value), condition: region.taken }];
    // A varying slot's site: the reference where the slot holds, the value as
    // its holder's content where it does not.
    if (site.slot) {
      const drawn = space.holds(site.slot.condition, wit.assignment);
      classes.push({ text: textOf(["slot", drawn]), condition: drawn ? site.slot.condition : space.not(site.slot.condition) });
    }
    const keyText = [site.id, phase, bodyDead?.path ?? null];
    // A template body unit: what it holds as the witness decides the body, and
    // the definition beside every unit as written.
    if (site.unit) {
      classes.push(site.unit.classAt(wit, bodyDead !== undefined));
      const units = input.bodyUnits.get(declaration.manifest) ?? [];
      const beside = regionOf(
        { declaration, unionKeys: [], carved: new Set(units.map((unit) => JSON.stringify(unit.keys))) } as unknown as OwnSite,
        wit,
      );
      classes.push({ text: textOf(["beside", beside.value]), condition: beside.taken });
    }
    // A site whose root is absent at the witness judges nothing, and reads nothing.
    const place = placeByUnionKeys(union, declaration, site.unionKeys, wit);
    if (!place.present) {
      return {
        ...keyOf(keyText, site.condition, classes),
        dead: region.dead,
        reads: [] as Keys[],
        boundaries: [] as SchemaBoundary[],
        carves: [] as OwnCarveRead[],
        region: textOf(region.value),
        domain: region.taken,
      };
    }
    classes.push(...unionClasses(site, wit, dead, phase));
    // The named shapes the schemas checking it reach — none in force only at
    // another site's varying slot, which that site alone reads.
    const shapes = new Set<string>();
    const slotNodes = new Set<object>();
    for (const other of siblingSites.get(site) ?? []) {
      if (other.slot && other !== site && !isAtOrAbove(other.unionKeys, site.unionKeys)) for (const node of other.slot.nodes) slotNodes.add(node);
    }
    for (const value of [declaration.manifest as Record<string, any>, ...region.inlines]) {
      namesIn(input.schemaOf(value, declaration.manifest), shapes, false, undefined, slotNodes);
    }
    // A slot's site reads the shape in force there, whoever's schema declares it.
    for (const node of site.slot?.nodes ?? []) namesIn(node, shapes, false);
    // An input a whole-value chain reads is held to its slot as its decided value.
    classes.push(...inputReads(declaration, region.expressions, wit));
    // What every annotation in the region reads.
    const projected = project(declaration.manifest, wit).value as Record<string, unknown>;
    const keys = place.at;
    const carvedAt = carvedIn(site, wit)
      .map((text) => placeByUnionKeys(union, declaration, JSON.parse(text) as Keys, wit))
      .filter((at) => at.present)
      .map((at) => at.at);
    // The boundary references the region meets: each member-wise one a
    // sub-verdict's, each beneath a keyword relating members a schema carve.
    const boundaries = boundariesAt(projected, [], declaration.manifest, keys, carvedAt, wit);
    /** The places of the declaration the key reads beyond its region. */
    const readKeys: Keys[] = [];
    if (valueAt(projected, keys) !== undefined) {
      const nodes = nodesUnder(projected, keys, declaration.manifest, shapes, wit, carvedAt, { stops: shapeVaries });
      for (const { node } of nodes) {
        for (const [keyword, value] of Object.entries(node)) if (keyword.startsWith("x-telo-")) namesIn(value, shapes, false);
      }
      classes.push(...annotationReads(declaration, projected, nodes, wit, readKeys));
    }
    // A kind document or a named shape is checked against what it names: the
    // shapes it references, whole, and — a kind document's — what every
    // reference in it resolves to, in its body by the template body's lookup,
    // a sibling entry read as a place of its own.
    if (isKindDocument(declaration.manifest)) {
      const named = new Set<string>();
      namesIn(region.value, named, false);
      for (const name of named) if (allNamedShapes(name)) shapes.add(name);
      for (const ref of region.refs) {
        const body = TEMPLATE_BODY_FIELDS.includes(String(ref.unionKeys[0])) ? bodyTargetOf(declaration, ref.value, wit) : undefined;
        if (body) classes.push(body.found);
        if (body?.keys) readKeys.push(body.keys);
        if (body?.target.kind !== "sibling") classes.push(...outcomeClasses(declaration, ref));
      }
    } else if (declaration.manifest.kind === "Telo.JsonSchema") {
      namesIn(region.value, shapes, false);
    } else {
      // What every reference in it resolves to: its outcome, never the content
      // of the declaration it names.
      for (const ref of region.refs) classes.push(...outcomeClasses(declaration, ref));
    }
    // Its contracts, resolved with the kind's: what a projection in either
    // reads, and the shapes the kind's contract names.
    for (const direction of ["inputType", "outputType"] as const) {
      const kindContract = input.kindContractOf(projected, declaration.manifest, direction);
      if (kindContract === undefined && projected[direction] === undefined) continue;
      for (const place of contractReads(direction, projected, kindContract, ...contractKindArgs(input, projected, declaration.manifest))) {
        if (place.kind !== "referrers") readKeys.push(place.keys);
        classes.push(...withOwnPlaces(declaration, readKeys, wit, (ownReads) => placeClasses(declaration, place, wit, ownReads)));
      }
      namesIn(kindContract, shapes, false);
    }
    classes.push(...directShapeClasses(shapes, declaration.manifest, wit));
    const reads = new Map<string, Keys>();
    for (const keys of readKeys) reads.set(textOf(keys), keys);
    // The members of the scopes on the way to the region and its reads.
    const roots: Keys[] = [site.unionKeys];
    for (const keys of reads.values()) {
      const at = placeByProjectedKeys(union, declaration, keys, wit);
      if (at.present) roots.push(at.unionKeys);
    }
    classes.push(...scopeMembersClass(declaration, roots, wit));
    // Each schema carve the region meets, read by its decision summary.
    const domain = { region: textOf(region.value), domain: region.taken };
    const carves = carveReadsAt(ownHost(site), boundaries, (boundary) => ownNode(site, boundary, domain, undefined), wit, keyOf(keyText, site.condition, classes).coverage);
    classes.push(...carves.classes);
    return {
      ...keyOf(keyText, site.condition, classes),
      dead: region.dead,
      reads: [...reads.values()],
      boundaries,
      carves: carves.reads,
      region: domain.region,
      domain: domain.domain,
    };
  };

  /** The boundary references the region at `region` of `data`, a declaration
   *  written in `within`, meets from `at` — validated against `schema` there,
   *  a node of `document`, or the declaration's kind schema — none beneath a
   *  carved place, which is its own site's. */
  const boundariesAt = (
    data: unknown,
    at: Keys,
    within: ResourceManifest,
    region: Keys,
    carved: readonly Keys[],
    wit: World,
    schema?: { readonly node: Record<string, any>; readonly document: Record<string, any> },
    own?: string,
  ): SchemaBoundary[] => {
    if (!input.namedShapes) return [];
    const root = schema ?? (() => {
      const kind = input.schemaOf(data as Record<string, any>, within);
      return kind ? { node: kind, document: kind } : undefined;
    })();
    if (!root) return [];
    // A reference to the shape a sub-verdict holds is followed: it is held.
    return schemaBoundaries(data, at, root.node, root.document, schema !== undefined, {
      lookup: (shape) => input.shapeOf(shape, wit),
      stops: (id) => id !== own && shapeVaries(id),
      declaration: (value) => input.schemaOf(value as Record<string, any>, within) !== undefined,
      region,
    }).filter((boundary) => !carved.some((place) => isAtOrAbove(place, boundary.at)));
  };

  /**
   * A schema site's own extent at the witness, counted from the union as
   * written — never from what a key normalizes: the declaration's `kind` and
   * `metadata`, each object on the way to the region's root with what it holds
   * beside the way (one node each) and the `kind` and `metadata` of an inline
   * declaration on it, each member of the scopes on the way as its identity,
   * and the region, each carved place one node; nothing where the region is
   * absent.
   */
  const ownExtentOf = (site: OwnSite, wit: World): number => {
    const content = regionOf(site, wit).value;
    if (site.unionKeys.length === 0) return countNodes(content);
    const place = placeByUnionKeys(union, site.declaration, site.unionKeys, wit);
    if (!place.present) return 0;
    // What holding the members of the scopes on the way, each its identity,
    // adds to the region's extent.
    const scoped =
      regionExtent(union, site.declaration, [site.unionKeys], [], wit, input.scopeFieldsOf) -
      regionExtent(union, site.declaration, [site.unionKeys], [], wit, () => []);
    const identity = (value: { kind: unknown; metadata: unknown }) =>
      countNodes(value.kind) + (value.metadata === undefined ? 0 : countNodes(value.metadata));
    let n = 1 + identity({ kind: site.declaration.manifest.kind, metadata: site.declaration.manifest.metadata });
    for (let depth = 0; depth < place.at.length; depth++) {
      const declared = depth === 0 || place.identities.has(depth);
      for (const member of Object.keys(place.enclosing.get(depth) ?? {})) {
        if (declared && (member === "kind" || member === "metadata")) continue;
        n++;
      }
      if (depth + 1 === place.at.length) continue;
      n++;
      const inner = place.identities.get(depth + 1);
      if (inner && typeof place.at[depth + 1] !== "number") n += identity(inner);
    }
    return n + countNodes(content) + scoped;
  };

  /** What an own-check key read at its witness. */
  type OwnFound = {
    coverage: KeyCoverage;
    reads: readonly Keys[];
    /** The boundary references its region meets. */
    boundaries: readonly SchemaBoundary[];
    /** The schema carves it reads, each with its summary at the witness. */
    carves: readonly OwnCarveRead[];
    /** Its region's content, which a sub-verdict beneath it judges, and where
     *  the region holds that content. */
    region: string;
    domain: Condition;
    /** The fills its judgement writes where its filling walk reaches each
     *  boundary, and that judgement, where it was judged to read them. */
    fills?: BoundaryFills;
    judged?: OwnVerdict;
  };
  const ownSolved = new Map<string, OwnSolvedKey[]>();
  /** Every lifted template body unit's site and keys, in site order. */
  const bodyOwn: { site: OwnSite; unit: TemplateBodyUnit; keys: OwnSolvedKey[] }[] = [];
  /** A contribution key judged: what the site gives each branch of the unions
   *  above it; its findings are its final keys'. */
  const judgeContribution = (
    site: OwnSite,
    sites: readonly OwnSite[],
    key: OwnSolvedKey,
    witness: World,
    found: OwnFound,
  ): void => {
    key.verdict =
      found.judged ??
      input.judgeOwnKey({
        site,
        key: key.text,
        witness,
        coverage: found.coverage,
        sites,
        reads: found.reads,
        carves: found.carves,
        union: unionRequestOf(site, witness, key.dead, "contribution")!,
      });
  };
  /** The sites each declaration's findings were found at, by the written
   *  place of the declaration they were judged on. */
  const ownByOrigin = new Map<string, OwnSite[]>();
  const judgedOrigins = new Set<string>();
  const judgeOwn = (
    site: OwnSite,
    sites: readonly OwnSite[],
    key: OwnSolvedKey,
    witness: World,
    found: OwnFound,
  ): void => {
    const { coverage, reads, carves } = found;
    reportPresence("schema", site.id, site.declaration, site.unionKeys, witness, reads.length, coverage, key, site.unit !== undefined);
    if (observingKeyCosts()) {
      reportKeyCost({ kind: "schema-extent", site: site.id, nodes: ownExtentOf(site, witness) });
      // A read beyond the region lands in an enclosing site's region; one
      // landing in a sibling's or a carved sub-site's is another site's.
      for (const keys of reads) {
        const at = placeByProjectedKeys(union, site.declaration, keys, witness);
        if (!at.present) continue;
        let holder: OwnSite | undefined;
        for (const other of sites) {
          if (!isAtOrAbove(other.unionKeys, at.unionKeys)) continue;
          if (other.drawn !== undefined && !space.holds(other.drawn, witness.assignment)) continue;
          if (!holder || other.unionKeys.length > holder.unionKeys.length) holder = other;
        }
        const carvedBeneath = carvedIn(site, witness).some((text) => isAtOrAbove(at.unionKeys, JSON.parse(text) as Keys));
        if ((holder && holder !== site && !isAtOrAbove(holder.unionKeys, site.unionKeys)) || carvedBeneath) {
          reportKeyCost({ kind: "carve-read", site: site.id, keys: at.unionKeys });
        }
      }
    }
    const unionRequest = unionRequestOf(site, witness, key.dead, "final");
    const judged =
      found.judged ??
      input.judgeOwnKey({
        site,
        key: key.text,
        witness,
        coverage,
        sites,
        reads,
        carves,
        ...(unionRequest ? { union: unionRequest } : {}),
      });
    // A body unit's key in a dead branch keeps what is found beneath it.
    const branch = key.bodyDead;
    const verdict = branch
      ? {
          ...judged,
          diagnostics: judged.diagnostics.filter((d) => underPath((d.data as { path?: unknown } | undefined)?.path, branch.path)),
        }
      : judged;
    key.verdict = verdict;
    for (const origin of verdict.origins) judgedOrigins.add(origin);
    for (const d of verdict.diagnostics) {
      const origin = (d.data as { ownOrigin?: string } | undefined)?.ownOrigin;
      if (origin === undefined) throw new Error(`internal: a finding of own-check site ${site.id} names no declaration it was judged on.`);
      const list = ownByOrigin.get(origin) ?? [];
      if (!list.includes(site)) ownByOrigin.set(origin, [...list, site]);
    }
  };
  const viewSiteName = (view: ConditionedView): string => viewSiteNameOf(union, view);

  // --- Sub-verdicts beneath boundary references ------------------------------
  // A key reads only the named shapes its site names directly; a reference
  // met inside one to a shape some configuration varies is a boundary — in an
  // own check's schema or in a relation's comparison alike. What the shape
  // finds there is a sub-verdict: the value at the reference's data position
  // judged against one class of the shape, its own boundaries read the same
  // way. A member-wise boundary stands in as its fill beside its own sub-verdict; a
  // schema carve — a boundary beneath a keyword relating members, and every
  // boundary inside a carve's class — stands as the `schemaCarve` keyword
  // answering its sub-verdict's decision summary, which the judgement reading
  // it splits on. One memo entry per (host, node, class, decision of each carve
  // the judgement reads, fill cells, and — an own check's — its read-set), one
  // validation each.
  // The sub-verdicts are joined to the keys by one reach fixpoint over
  // (reference, position) nodes, an edge labelled by the class holding it and
  // — beneath a carve — by the holder's judgement reporting what the carve
  // raises (pass-through), so a finding holds where its class is, its node is
  // reached and every keyword above passes it through.
  /** Every sub-verdict's findings, each with where it holds. */
  const ownSubEmissions: { diagnostic: AnalysisDiagnostic; condition: Condition; origin: string }[] = [];
  type SubNode = {
    /** A carve is read by its summary; a member-wise boundary stands in as its fill. */
    readonly kind: "carve" | "member";
    readonly ref: string;
    readonly id: string;
    readonly at: Keys;
    /** What it lies beneath, and where that holds: an own check's prefill
     *  under its site (a template body's site's under its key's region too),
     *  or a relation comparison's ordinal and the value at its position. */
    readonly region: string;
    readonly domain: Condition;
    /** A relation comparison's: the value as its holder prepared everything
     *  above the position, the position as written, and how it is prepared. */
    readonly value?: { readonly ordinal: number; readonly data: unknown; readonly preparation: BoundaryPreparation };
    /** A relation schema comparison's: a pair it deferred, compared per class
     *  pair of its named sides. */
    readonly pair?: { readonly ordinal: number; readonly pair: DeferredPair; readonly reading: PairReading };
    /** An own check's: what its holder filled at the position before reaching
     *  it, part of its region. */
    readonly prefill?: BoundaryFill;
  };
  type SubResult = {
    readonly condition: Condition;
    /** An own check's findings. */
    readonly diagnostics: readonly AnalysisDiagnostic[];
    /** A relation comparison's: what joins its holder's verdict. */
    readonly entry?: SubVerdictEntry;
    /** A deferred pair's comparison; none where it compares as compatible. */
    readonly compat?: CompatJudgement;
    /** Its boundaries, each with whether its findings pass through and — where
     *  its preparation reached the boundary's stand-in — what it reads of the
     *  boundary's fill. */
    readonly inner: readonly { readonly node: SubNode; readonly passed: boolean; readonly reading?: FillReading }[];
    /** What its class fills on the value at its position. */
    readonly fill?: BoundaryFill;
    /** A carve's summary at its position; none where the shape is absent. */
    readonly summary?: SchemaCarveSummary;
    /** Each finding it reports phrased over its carves' texts. */
    readonly textReads: readonly CarveTextReading[];
    /** What judging it read beyond its classes ({@link CelSiteVerdict.beyond}). */
    readonly beyond: readonly ConditionedDeclaration[];
  };
  /** What one sub-verdict reads: its classes as one text, where they hold, the
   *  coverage its door holds, and its door — the root at its position and the
   *  places carved beneath it, by union keys — with the places beyond it its
   *  reads hold (projected keys). */
  type SubReadSet = {
    readonly text: string;
    readonly condition: Condition;
    readonly coverage: KeyCoverage;
    readonly door: { readonly root?: Keys; readonly carved: readonly Keys[] };
    readonly reads: readonly Keys[];
  };
  /** The boundaries a sub-verdict meets beneath it, and what finding them read
   *  beyond its classes. */
  type FoundBoundaries = {
    readonly inner: readonly { readonly node: SubNode; readonly reading?: FillReading }[];
    readonly beyond: readonly ConditionedDeclaration[];
  };
  /** What a sub-verdict is judged for: an own-check site's schema or a
   *  relation site's comparisons. */
  type SubHost = {
    /** Its memo identity. */
    readonly id: string;
    /** How an internal error names it. */
    readonly what: string;
    readonly within: ResourceManifest;
    /** What a sub-verdict of `node` is judged on at `witness`, its shape's
     *  class `own` held, where it is judged on a read-set of its own. */
    readonly readSet?: (node: SubNode, witness: World, own: ShapeClass) => SubReadSet | undefined;
    /** The boundaries a sub-verdict of `node` meets beneath it, at `witness`,
     *  its shape's class `own` held and `fills` written beneath it, each with
     *  what it reads of the boundary's fill where it reaches its stand-in —
     *  and what finding them read beyond their classes, `held` the text of
     *  what is held of that. */
    readonly inner: (
      node: SubNode,
      witness: World,
      own: ShapeClass,
      coverage: KeyCoverage,
      fills: BoundaryFills,
      set: SubReadSet | undefined,
      held: string | undefined,
    ) => FoundBoundaries;
    /** One sub-verdict judged, `reads` the carves it reads beneath and `fills`
     *  the fills written beneath it. */
    readonly judge: (
      node: SubNode,
      witness: World,
      own: ShapeClass,
      coverage: KeyCoverage,
      reads: readonly OwnCarveRead[],
      key: string,
      textParts: number,
      fills: BoundaryFills,
      set: SubReadSet | undefined,
    ) => Omit<SubResult, "condition" | "inner" | "summary" | "beyond"> & {
      readonly beyond?: readonly ConditionedDeclaration[];
      readonly passed: readonly string[];
      readonly summary?: SchemaCarveSummary;
    };
    /** A deferred pair's comparison, its named sides as the classes `indices`
     *  names of the shapes `held` names. */
    readonly comparePair?: (node: SubNode, witness: World, coverage: KeyCoverage, held: readonly string[], indices: readonly number[], key: string) => CompatJudgement | undefined;
    /** The nodes a deferred pair's comparison defers in turn. */
    readonly pairsBeneath?: (node: SubNode, compat: CompatJudgement) => readonly SubNode[];
  };
  const nodeText = (node: SubNode) => JSON.stringify([node.kind, node.region, node.ref, node.at]);
  const pointerOfKeys = (keys: Keys): string => keys.map((key) => `/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
  const carveIdOf = (node: { readonly id: string; readonly ref: string }): string => `${node.id}${schemaReferenceParts(node.ref).pointer}`;
  const carvePlaceText = (node: SubNode): string => JSON.stringify([carveIdOf(node), pointerOfKeys(node.at)]);
  const CLEAN_CARVE: SchemaCarveSummary = { clean: true, candidate: true, constrained: [], required: [], reports: false, findings: [], text: [] };
  const subVerdictMemo = new Map<string, SubResult>();
  /** Each site's sibling sites, which a finding is attributed among. */
  const siblingSites = new WeakMap<OwnSite, readonly OwnSite[]>();
  /** Each carve's decision classes over its domain: per decision, where it
   *  holds, and the sub-verdicts holding it, each where it holds. */
  const carveProfiles = new Map<string, Map<string, { condition: Condition; results: SubResult[] }> | "reading">();
  const readAt = (wit: World): WorldReader<Condition> => ({
    holds: (held) => space.holds(held, wit.assignment),
    taken: () => {
      throw new Error("internal: a named shape's class is read by its condition alone.");
    },
  });
  const decisionOf = (result: SubResult): string => (result.summary ? carveDecisionText(result.summary) : "absent");
  const carveProfile = (host: SubHost, node: SubNode, coverage: KeyCoverage) => {
    const memo = `${host.id}\0${nodeText(node)}`;
    const known = carveProfiles.get(memo);
    if (known === "reading") throw new Error(`internal: the schema carve '${carveIdOf(node)}' beneath ${host.what} reaches itself.`);
    if (known) return known;
    carveProfiles.set(memo, "reading");
    const profile = new Map<string, { condition: Condition; results: SubResult[] }>();
    let remaining = space.and(node.domain, universe);
    while (remaining !== FALSE) {
      const witness = World.key(space.firstAssignment(remaining)!);
      const result = subVerdictAt(host, node, witness, coverage);
      if (!space.holds(result.condition, witness.assignment)) {
        throw new Error(`internal: a sub-verdict beneath ${host.what} does not hold where it was judged.`);
      }
      const decision = decisionOf(result);
      let entry = profile.get(decision);
      if (!entry) profile.set(decision, (entry = { condition: FALSE, results: [] }));
      entry.condition = space.or(entry.condition, result.condition);
      if (!entry.results.includes(result)) entry.results.push(result);
      remaining = space.and(remaining, space.not(result.condition));
    }
    carveProfiles.set(memo, profile);
    return profile;
  };
  /** A carve at the witness: the class a judgement reading it splits on — its
   *  decision alone — and what it answers there, its text resolved there. */
  const carveClassAt = (
    host: SubHost,
    node: SubNode,
    wit: World,
    coverage: KeyCoverage,
  ): { readonly class: ReadClass; readonly textPart: boolean; readonly read?: OwnCarveRead } => {
    const result = subVerdictAt(host, node, wit, coverage);
    const condition = carveProfile(host, node, coverage).get(decisionOf(result))?.condition ?? FALSE;
    const read = result.summary
      ? { id: node.id, pointer: schemaReferenceParts(node.ref).pointer, at: node.at, summary: resolvedSummary(host, result, readAt(wit), coverage, wit) }
      : undefined;
    return {
      class: { text: textOf(["carve", nodeText(node), decisionOf(result)]), condition },
      textPart: false,
      ...(read ? { read } : {}),
    };
  };
  /** The sub-verdict of the carve `node` the reader holds. */
  const carveResultRead = (host: SubHost, node: SubNode, read: WorldReader<Condition>, coverage: KeyCoverage, wit?: World): SubResult => {
    for (const entry of carveProfile(host, node, coverage).values()) {
      for (const result of entry.results) if (read.holds(result.condition)) return result;
    }
    // A witness no configuration takes reads the sub-verdict judged there.
    if (wit) return subVerdictAt(host, node, wit, coverage);
    throw new Error(`internal: no sub-verdict of the schema carve '${carveIdOf(node)}' beneath ${host.what} holds where its text is read.`);
  };
  /** What resolves, against `read`, the texts of the carves `inner` holds. */
  const carveResolver = (
    host: SubHost,
    inner: readonly { readonly node: SubNode }[],
    read: WorldReader<Condition>,
    coverage: KeyCoverage,
    wit?: World,
    resolved: Map<SubResult, SchemaCarveSummary> = new Map(),
  ): CarveTextResolver => (carve, place) => {
    const found = inner.find(({ node }) => node.kind === "carve" && carvePlaceText(node) === JSON.stringify([carve, place]));
    if (!found) throw new Error(`internal: a text read names the schema carve '${carve}' at '${place}', which its judgement does not read.`);
    return resolvedSummary(host, carveResultRead(host, found.node, read, coverage, wit), read, coverage, wit, resolved);
  };
  /** A carve's summary with its text resolved: each reference to an inner
   *  carve's finding and each phrasing over inner carves' texts read through
   *  `read`. */
  const resolvedSummary = (
    host: SubHost,
    result: SubResult,
    read: WorldReader<Condition>,
    coverage: KeyCoverage,
    wit?: World,
    /** Each sub-verdict already resolved against `read`. */
    resolved: Map<SubResult, SchemaCarveSummary> = new Map(),
  ): SchemaCarveSummary => {
    const summary = result.summary!;
    if (summary.text.every(isLiteralCarveText)) return summary;
    const known = resolved.get(result);
    if (known) return known;
    const resolve = carveResolver(host, result.inner, read, coverage, wit, resolved);
    const text = summary.text.map((each: CarveFindingText) => {
      if (isLiteralCarveText(each)) return each;
      if ("ref" in each) {
        const inner = resolve(each.ref.carve, each.ref.place).text[each.ref.index];
        if (!inner || !isLiteralCarveText(inner)) throw new Error(`internal: the schema carve '${each.ref.carve}' resolved with its text unresolved.`);
        return inner;
      }
      return each.rebuild.render(resolve);
    });
    const out = { ...summary, text };
    resolved.set(result, out);
    return out;
  };
  /** `message` with each phrasing among `reads` it holds resolved through
   *  `resolve`. */
  const resolvedText = (message: string, reads: readonly CarveTextReading[], resolve: CarveTextResolver): string => {
    let out = message;
    for (const each of reads) if (out.includes(each.old)) out = out.replace(each.old, each.render(resolve));
    return out;
  };
  /** `diagnostic`, held where `held` is, split by the carves' texts the
   *  phrasings among `reads` read. */
  const splitByCarveTexts = (
    host: SubHost,
    inner: readonly { readonly node: SubNode }[],
    reads: readonly CarveTextReading[],
    coverage: KeyCoverage,
    diagnostic: AnalysisDiagnostic,
    held: Condition,
  ): { diagnostic: AnalysisDiagnostic; condition: Condition }[] => {
    const own = reads.filter((read) => diagnostic.message.includes(read.old));
    if (own.length === 0) return [{ diagnostic, condition: held }];
    const parts = new Map<string, { diagnostic: AnalysisDiagnostic; condition: Condition }>();
    for (const { condition, value } of splitByReads(space, held, (read) => resolvedText(diagnostic.message, own, carveResolver(host, inner, read, coverage)))) {
      const known = parts.get(value);
      if (known) known.condition = space.or(known.condition, condition);
      else parts.set(value, { diagnostic: value === diagnostic.message ? diagnostic : { ...diagnostic, message: value }, condition });
    }
    return [...parts.values()];
  };
  /** The carves among `boundaries` a key reads, each by its class. */
  const carveReadsAt = (
    host: SubHost,
    boundaries: readonly SchemaBoundary[],
    nodeOf: (boundary: SchemaBoundary) => SubNode,
    wit: World,
    coverage: KeyCoverage,
  ): { classes: ReadClass[]; reads: OwnCarveRead[] } => {
    const classes: ReadClass[] = [];
    const reads: OwnCarveRead[] = [];
    if (!input.namedShapes) return { classes, reads };
    for (const boundary of boundaries) {
      if (!boundary.carve) continue;
      const read = carveClassAt(host, nodeOf(boundary), wit, coverage);
      classes.push(read.class);
      if (read.read) reads.push(read.read);
    }
    return { classes, reads };
  };
  // A boundary's fill, as a holder reads it: what its class fills there,
  // projected onto what the holder reads (`fill-reading.ts`), with the fills of
  // the boundaries beneath it the holder reads there too. A holder splits on
  // the cells of that projection, never on the classes giving one.
  /** Each boundary's fill cells as one reading reads them: per projection's
   *  text, where it holds and the projection. */
  const fillProfiles = new Map<string, Map<string, { condition: Condition; fill: BoundaryFill }> | "reading">();
  /** The fill `node` gives a holder reading it through `reading`, at `wit`,
   *  and where it holds as it is there. */
  const fillOfAt = (host: SubHost, node: SubNode, reading: FillReading, wit: World, coverage: KeyCoverage) => {
    const result = subVerdictAt(host, node, wit, coverage);
    let fill: BoundaryFill = projectedFill(result.fill ?? [], reading);
    let condition = result.condition;
    for (const each of result.inner) {
      // A boundary its preparation never reached fills nothing there.
      if (!each.reading) continue;
      const beneath = each.node.at.slice(node.at.length);
      const read = relocatedReading(reading, beneath);
      if (readsNothing(read)) continue;
      const cell = fillCellAt(host, each.node, read, wit, coverage);
      fill = mergedFill(fill, relocatedFill(cell.fill, beneath));
      condition = space.and(condition, cell.condition);
    }
    return { fill, condition };
  };
  const fillProfile = (host: SubHost, node: SubNode, reading: FillReading, coverage: KeyCoverage) => {
    const memo = `${host.id}\0${nodeText(node)}\0${reading.text}`;
    const known = fillProfiles.get(memo);
    if (known === "reading") throw new Error(`internal: the fill of '${carveIdOf(node)}' beneath ${host.what} reaches itself.`);
    if (known) return known;
    fillProfiles.set(memo, "reading");
    const profile = new Map<string, { condition: Condition; fill: BoundaryFill }>();
    let remaining = space.and(node.domain, universe);
    while (remaining !== FALSE) {
      const witness = World.key(space.firstAssignment(remaining)!);
      const at = fillOfAt(host, node, reading, witness, coverage);
      if (!space.holds(at.condition, witness.assignment)) {
        throw new Error(`internal: a fill beneath ${host.what} does not hold where it was read.`);
      }
      const text = fillText(at.fill);
      const cell = profile.get(text);
      if (cell) cell.condition = space.or(cell.condition, at.condition);
      else profile.set(text, { condition: at.condition, fill: at.fill });
      remaining = space.and(remaining, space.not(at.condition));
    }
    fillProfiles.set(memo, profile);
    return profile;
  };
  /** The cell of `node`'s fill `reading` reads at `wit`, and how many cells
   *  the reading splits its fill into. */
  const fillCellAt = (host: SubHost, node: SubNode, reading: FillReading, wit: World, coverage: KeyCoverage) => {
    const profile = fillProfile(host, node, reading, coverage);
    for (const [text, cell] of profile) if (space.holds(cell.condition, wit.assignment)) return { text, ...cell, cells: profile.size };
    // A witness no configuration takes reads the fill there.
    const at = fillOfAt(host, node, reading, wit, coverage);
    return { text: fillText(at.fill), fill: at.fill, condition: at.condition, cells: profile.size };
  };
  /** A boundary's fill a holder reads at `wit`: the class its key splits on —
   *  none where every cell is one that fills nothing — and the fill there. */
  const fillClassAt = (host: SubHost, node: SubNode, reading: FillReading, wit: World, coverage: KeyCoverage) => {
    const cell = fillCellAt(host, node, reading, wit, coverage);
    if (cell.cells <= 1 && cell.fill.length === 0) return { fill: cell.fill };
    return { class: { text: textOf(["fill", nodeText(node), cell.text]), condition: cell.condition } as ReadClass, fill: cell.fill };
  };
  /** The fills `inner` gives a holder at `wit`, each class it splits on, and
   *  the fills to write beneath it. */
  const fillsAt = (
    host: SubHost,
    inner: readonly { readonly node: SubNode; readonly reading?: FillReading }[],
    wit: World,
    coverage: KeyCoverage,
  ): { classes: ReadClass[]; fills: Map<string, Map<string, BoundaryFill>> } => {
    const classes: ReadClass[] = [];
    const fills = new Map<string, Map<string, BoundaryFill>>();
    for (const { node, reading } of inner) {
      if (!reading) continue;
      const read = fillClassAt(host, node, reading, wit, coverage);
      if (read.class) classes.push(read.class);
      if (read.fill.length === 0) continue;
      let places = fills.get(carveIdOf(node));
      if (!places) fills.set(carveIdOf(node), (places = new Map()));
      places.set(pointerOfKeys(node.at), read.fill);
    }
    return { classes, fills };
  };
  /** One sub-verdict of `node`, judged at `witness`: its shape's class there,
   *  each carve it reads by its class, each fill beneath it by its cell, and
   *  where those classes hold. */
  const subVerdictAt = (host: SubHost, node: SubNode, witness: World, coverage: KeyCoverage): SubResult => {
    if (node.pair) return pairVerdictAt(host, node, witness, coverage);
    // Judged again until what it reads beyond its classes is what it holds.
    let beyond: readonly ConditionedDeclaration[] = [];
    for (;;) {
      const result = subVerdictHolding(host, node, witness, coverage, beyond);
      const more = result.beyond.filter((each) => !beyond.includes(each));
      if (more.length === 0) return result;
      beyond = [...beyond, ...more];
    }
  };
  /** A sub-verdict holding each of `beyond` as it is at `witness`. */
  const subVerdictHolding = (
    host: SubHost,
    node: SubNode,
    witness: World,
    coverage: KeyCoverage,
    beyond: readonly ConditionedDeclaration[],
  ): SubResult => {
    const held = beyond.length > 0 ? wholeClass(beyond, witness) : undefined;
    const reader = input.namedShapes!;
    const read = readAt(witness);
    const own = reader.classIn(input.shapeInstanceOf(node.id, host.within), node.id, read);
    if (!own) {
      // Absent there: the reference names nothing, which its own check reports.
      const absent = space.not(space.some(reader.classesIn(input.shapeInstanceOf(node.id, host.within), node.id).map((each) => each.condition)));
      return { condition: absent, diagnostics: [], inner: [], textReads: [], beyond: [] };
    }
    // The boundaries beneath, found again with the fills of those it meets
    // written until the fills it meets are those it was given.
    // What it reads, where it is judged on a read-set of its own: its door
    // holds what that set covers.
    const set = host.readSet?.(node, witness, own);
    const door = set?.coverage ?? coverage;
    let fills: BoundaryFills = new Map();
    let fillClasses: ReadClass[] = [];
    let found = host.inner(node, witness, own, door, fills, set, held?.text);
    for (let round = 0; ; round++) {
      const met = fillsAt(host, found.inner, witness, coverage);
      if (textOf(met.classes.map((each) => each.text)) === textOf(fillClasses.map((each) => each.text))) break;
      if (round > found.inner.length) throw new Error(`internal: the fills beneath ${host.what} do not settle.`);
      fills = met.fills;
      fillClasses = met.classes;
      found = host.inner(node, witness, own, door, fills, set, held?.text);
    }
    // Inside a carve's class every boundary is read by its summary.
    const inner = found.inner.map(({ node: each }): SubNode => (node.kind === "carve" ? { ...each, kind: "carve" } : each));
    let condition = fillClasses.reduce((held, each) => space.and(held, each.condition), space.and(own.condition, set?.condition ?? TRUE));
    if (held) condition = space.and(condition, held.condition);
    const classes: string[] = [...(held ? [held.text] : []), ...(set ? [set.text] : []), ...fillClasses.map((each) => each.text)];
    const reads: OwnCarveRead[] = [];
    let textParts = 0;
    for (const each of inner) {
      if (each.kind !== "carve") continue;
      const carve = carveClassAt(host, each, witness, coverage);
      condition = space.and(condition, carve.class.condition);
      classes.push(carve.class.text);
      if (carve.textPart) textParts++;
      if (carve.read) reads.push(carve.read);
    }
    const memo = JSON.stringify([host.id, nodeText(node), own.index, classes]);
    const known = subVerdictMemo.get(memo);
    if (known) return known;
    const verdict = host.judge(node, witness, own, door, reads, memo, textParts, fills, set);
    const passed = new Set(verdict.passed);
    const result: SubResult = {
      condition,
      diagnostics: verdict.diagnostics,
      ...(verdict.entry ? { entry: verdict.entry } : {}),
      ...(verdict.fill ? { fill: verdict.fill } : {}),
      inner: inner.map((each, i) => {
        const reading = found.inner[i]!.reading;
        return { node: each, passed: each.kind === "member" || passed.has(carvePlaceText(each)), ...(reading ? { reading } : {}) };
      }),
      ...(node.kind === "carve" ? { summary: verdict.summary ?? CLEAN_CARVE } : {}),
      textReads: verdict.textReads,
      beyond: [...new Set([...found.beyond, ...(verdict.beyond ?? [])])],
    };
    subVerdictMemo.set(memo, result);
    return result;
  };
  /** One sub-verdict of the deferred pair `node`, judged at `witness`: each
   *  named side's class there, and where those classes hold. */
  const pairVerdictAt = (host: SubHost, node: SubNode, witness: World, coverage: KeyCoverage): SubResult => {
    const reader = input.namedShapes!;
    const read = readAt(witness);
    const { pair } = node.pair!;
    const held: string[] = [];
    const indices: number[] = [];
    let condition = TRUE;
    for (const side of [pair.source, pair.target]) {
      if (!side.named || held.includes(side.target)) continue;
      const instance = input.shapeInstanceOf(side.target, host.within);
      const own = reader.classIn(instance, side.target, read);
      if (!own) {
        // Absent there: the pair compares as compatible; its reference is reported elsewhere.
        const absent = space.not(space.some(reader.classesIn(instance, side.target).map((each) => each.condition)));
        return { condition: space.and(condition, absent), diagnostics: [], inner: [], textReads: [], beyond: [] };
      }
      held.push(side.target);
      indices.push(own.index);
      condition = space.and(condition, own.condition);
    }
    const memo = JSON.stringify([host.id, nodeText(node), indices]);
    const known = subVerdictMemo.get(memo);
    if (known) return known;
    const compat = host.comparePair!(node, witness, coverage, held, indices, memo);
    const result: SubResult = {
      condition,
      diagnostics: [],
      ...(compat ? { compat } : {}),
      inner: compat ? host.pairsBeneath!(node, compat).map((each) => ({ node: each, passed: true })) : [],
      textReads: [],
      beyond: [],
    };
    subVerdictMemo.set(memo, result);
    return result;
  };
  /** The reach fixpoint: every node reached from `roots` — each under the
   *  condition of the key it lies beneath — and every class of each judged
   *  once where it is reached, an inner node reached where its holder's class
   *  holds and passes it through. Returns each node reached, by its text. */
  type Reached = Map<string, { node: SubNode; condition: Condition; coverage: KeyCoverage; covered: Condition; results: SubResult[] }>;
  const reachSubVerdicts = (host: SubHost, reached: Reached, roots: readonly { node: SubNode; condition: Condition; coverage: KeyCoverage }[]): void => {
    const pendingNodes: string[] = [];
    const add = (node: SubNode, condition: Condition, coverage: KeyCoverage): void => {
      if (condition === FALSE) return;
      const text = nodeText(node);
      const known = reached.get(text);
      const before = known?.condition ?? FALSE;
      const after = space.or(before, condition);
      if (after === before) return;
      if (known) known.condition = after;
      else reached.set(text, { node, condition: after, coverage, covered: FALSE, results: [] });
      pendingNodes.push(text);
    };
    for (const { node, condition, coverage } of roots) add(node, condition, coverage);
    while (pendingNodes.length > 0) {
      const entry = reached.get(pendingNodes.pop()!)!;
      // Every class reached anew, judged once each.
      let remaining = space.and(space.and(entry.condition, universe), space.not(entry.covered));
      while (remaining !== FALSE) {
        const witness = World.key(space.firstAssignment(remaining)!);
        const result = subVerdictAt(host, entry.node, witness, entry.coverage);
        if (!space.holds(result.condition, witness.assignment)) {
          throw new Error(`internal: a sub-verdict beneath ${host.what} does not hold where it was judged.`);
        }
        if (!entry.results.includes(result)) entry.results.push(result);
        entry.covered = space.or(entry.covered, result.condition);
        remaining = space.and(remaining, space.not(result.condition));
      }
      for (const result of entry.results) {
        for (const { node, passed } of result.inner) {
          if (passed) add(node, space.and(entry.condition, result.condition), entry.coverage);
        }
      }
    }
  };
  /** Every node reached from `roots` at `witness` alone, with the sub-verdict
   *  judged there: how a key in a branch no configuration takes reads them, as
   *  that branch's run would. */
  const subVerdictsAtWitness = (host: SubHost, roots: readonly SubNode[], witness: World, coverage: KeyCoverage): Map<string, SubResult> => {
    const out = new Map<string, SubResult>();
    const queue = [...roots];
    for (let node = queue.shift(); node; node = queue.shift()) {
      if (out.has(nodeText(node))) continue;
      const result = subVerdictAt(host, node, witness, coverage);
      out.set(nodeText(node), result);
      for (const each of result.inner) if (each.passed) queue.push(each.node);
    }
    return out;
  };

  /** Fills written beneath a sub-verdict, as text. */
  const fillsText = (fills: BoundaryFills): string =>
    textOf([...fills].map(([carve, places]) => [carve, [...places].map(([at, fill]) => [at, fillText(fill)])]));
  // Own checks: a site's region, each boundary its schema meets.
  let shapesVary: boolean | undefined;
  /** Whether some named shape varies: else no key meets a boundary. */
  const anyShapeVaries = (): boolean =>
    (shapesVary ??= input.namedShapes !== undefined && input.namedShapes.declaredIds().some((id) => input.namedShapes!.varies(id)));
  const fillingClasses = new WeakMap<object, boolean>();
  /** Whether a class's content declares a default or names a named shape:
   *  whether its walk may fill a member a boundary lies beneath. */
  const mayFill = (schema: Record<string, any>): boolean => {
    let known = fillingClasses.get(schema);
    if (known === undefined) {
      const text = JSON.stringify(schema);
      fillingClasses.set(schema, (known = text.includes('"default"') || text.includes('"$ref"')));
    }
    return known;
  };
  const boundaryText = (boundary: SchemaBoundary): string => textOf([boundary.id, boundary.ref, boundary.at, boundary.carve]);
  /** The boundaries the region of `site` meets at `wit`, its declaration
   *  holding what `filled` fills from its root. */
  const ownBoundariesFilled = (site: OwnSite, wit: World, filled: BoundaryFill): SchemaBoundary[] => {
    const place = placeByUnionKeys(union, site.declaration, site.unionKeys, wit);
    if (!place.present) return [];
    const carvedAt = carvedIn(site, wit)
      .map((text) => placeByUnionKeys(union, site.declaration, JSON.parse(text) as Keys, wit))
      .filter((at) => at.present)
      .map((at) => at.at);
    const value = withFill(project(site.declaration.manifest, wit).value, filled);
    return boundariesAt(value, [], site.declaration.manifest, place.at, carvedAt, wit);
  };
  /** What the walk filling a judged declaration reached of `boundary`. */
  const reachedOf = (verdict: OwnVerdict | undefined, boundary: { readonly id: string; readonly ref: string; readonly at: Keys }) => {
    const carve = carveIdOf(boundary);
    const at = pointerOfKeys(boundary.at);
    return verdict?.reached?.find((each) => each.carve === carve && each.at === at);
  };
  /** Whether `site`'s sub-verdicts are judged on its key's door whole: a lifted
   *  template body's, whose keys hold the definition whole. */
  const ownDoorWhole = (site: OwnSite): boolean => site.unit !== undefined || site.units !== undefined;
  /** The node an own check's `boundary` is beneath `site`: its kind, reference,
   *  position and what its holder filled there before reaching it, under the
   *  site — beneath a template body's site, under the region of the key
   *  `holder` it lies beneath too, which its door holds whole. */
  const ownNode = (
    site: OwnSite,
    boundary: SchemaBoundary,
    holder: { readonly region: string; readonly domain: Condition },
    reached: OwnReached | undefined,
  ): SubNode => {
    const prefill = reached?.prefill ?? [];
    const whole = ownDoorWhole(site);
    const region = whole ? holder.region : "";
    return {
      kind: boundary.carve ? "carve" : "member",
      ref: boundary.ref,
      id: boundary.id,
      at: boundary.at,
      region: prefill.length > 0 ? textOf([region, fillText(prefill)]) : region,
      domain: whole ? holder.domain : site.drawn === undefined ? site.condition : space.and(site.condition, site.drawn),
      ...(prefill.length > 0 ? { prefill } : {}),
    };
  };
  /** Where the declaration holding the place `at` of `data`, written in
   *  `within`, begins: the deepest inline declaration above it, else the root. */
  const declarationRootOf = (data: unknown, at: Keys, within: ResourceManifest): Keys => {
    for (let depth = at.length - 1; depth >= 2; depth--) {
      const value = valueAt(data, at.slice(0, depth));
      if (
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        typeof (value as { kind?: unknown }).kind === "string" &&
        (value as { kind: string }).kind !== "Telo.Definition" &&
        input.schemaOf(value as Record<string, any>, within) !== undefined
      ) {
        return at.slice(0, depth);
      }
    }
    return [];
  };
  const ownHosts = new WeakMap<OwnSite, SubHost>();
  const ownHost = (site: OwnSite): SubHost => {
    let host = ownHosts.get(site);
    if (host) return host;
    const declaration = site.declaration;
    const within = declaration.manifest;
    /** The boundaries beneath each node, per class, read-set and fills written. */
    const discovered = new Map<string, FoundBoundaries>();
    /** Whether the class a node holds reads anything beyond presence at an
     *  inner boundary, by node, class and boundary. */
    const beyondPresence = new Map<string, boolean>();
    const focusOf = (node: SubNode, own: ShapeClass) => ({ shape: node.id, ref: node.ref, index: own.index, at: node.at, held: [node.id] });
    // A sub-verdict is judged on its read-set: the value at its position — the
    // way to it an address only — beneath each inner member-wise boundary only
    // what its class reads there beyond presence, the places its class's
    // annotations read, and the classes of what those and its references
    // resolve to. A template body's site's is its key's door whole.
    const readSet = (node: SubNode, witness: World, own: ShapeClass): SubReadSet | undefined =>
      ownDoorWhole(site) ? undefined : readingKeyOf(within, false, () => readSetIn(node, witness, own));
    const readSetIn = (node: SubNode, witness: World, own: ShapeClass): SubReadSet => {
      const projected = projectedWhole(declaration, witness);
      // The value as the validator holds it on reaching the boundary.
      const handed = node.prefill ? withFill(projected, relocatedFill(node.prefill, node.at)) : projected;
      const place = placeByProjectedKeys(union, declaration, node.at, witness);
      const sitePlace = placeByUnionKeys(union, declaration, site.unionKeys, witness);
      const target = resolveSchemaReference(node.ref, undefined, (id) => (id === node.id ? own.schema : undefined));
      let condition = space.and(place.path, place.position);
      // The sub-sites cut beneath the position, each where its slot holds — the
      // position's content elsewhere.
      const cut: { unionKeys: Keys; at: Keys }[] = [];
      if (place.present) {
        for (const text of site.carved) {
          const unionKeys = JSON.parse(text) as Keys;
          if (unionKeys.length <= place.unionKeys.length || !isAtOrAbove(place.unionKeys, unionKeys)) continue;
          const when = site.carvedWhen?.get(text);
          const holds = when === undefined || space.holds(when, witness.assignment);
          if (when !== undefined) condition = space.and(condition, holds ? when : space.not(when));
          if (!holds) continue;
          const at = placeByUnionKeys(union, declaration, unionKeys, witness);
          if (at.present) cut.push({ unionKeys, at: at.at });
        }
      }
      const cutAt = cut.map((each) => each.at);
      // What the class's annotations read, from the position down to its inner
      // boundaries.
      const readKeys: Keys[] = [];
      const nodes =
        target && valueAt(handed, node.at) !== undefined
          ? nodesUnder(handed, node.at, within, new Set(), witness, cutAt, {
              stops: (id) => id !== node.id && shapeVaries(id),
              lookup: (id) => (id === node.id ? own.schema : undefined),
              start: { node: target.node, document: target.document, shape: node.id, root: declarationRootOf(handed, node.at, within) },
            })
          : [];
      const annotations = annotationReads(declaration, handed, nodes, witness, readKeys);
      // A place a read reaches is held whole: no carve at, above or beneath it.
      const held = (keys: Keys) => !readKeys.some((read) => isAtOrAbove(read, keys) || isAtOrAbove(keys, read));
      const carved = cut.filter((each) => held(each.at));
      // Beneath an inner member-wise boundary the class reads nothing but its
      // presence, and nothing written there is prefilled or read: carved.
      if (node.kind === "member" && target && place.present && sitePlace.present) {
        for (const boundary of boundariesAt(handed, node.at, within, sitePlace.at, cutAt, witness, target, node.id)) {
          if (boundary.carve || !held(boundary.at)) continue;
          const beneath = boundary.at.slice(node.at.length);
          if ((node.prefill ?? []).some((entry) => isAtOrAbove(beneath, placeSegments(entry.place)))) continue;
          const at = placeByProjectedKeys(union, declaration, boundary.at, witness);
          if (!at.present) continue;
          const memo = textOf([node.id, node.ref, own.index, node.at, boundary.at, boundary.ref]);
          let reads = beyondPresence.get(memo);
          if (reads === undefined) {
            reads = input.readsBeyondPresence({ site, witness, focus: focusOf(node, own), at: boundary.at, carve: carveIdOf(boundary) });
            beyondPresence.set(memo, reads);
          }
          if (!reads) carved.push({ unionKeys: at.unionKeys, at: boundary.at });
        }
      }
      const walk = place.present
        ? regionWalk(declaration, place.unionKeys, new Set(carved.map((each) => JSON.stringify(each.unionKeys))), witness)
        : undefined;
      const classes: ReadClass[] = [
        { text: textOf(["read-set", place.present ? place.unionKeys : null, walk?.value ?? null]), condition: space.and(condition, walk?.taken ?? TRUE) },
        ...inputReads(declaration, walk?.expressions ?? [], witness),
        ...annotations,
      ];
      for (const ref of walk?.refs ?? []) classes.push(...refOutcomeClasses(declaration, ref, witness));
      const roots: Keys[] = place.present ? [place.unionKeys] : [];
      for (const keys of readKeys) {
        const at = placeByProjectedKeys(union, declaration, keys, witness);
        if (at.present) roots.push(at.unionKeys);
      }
      classes.push(...scopeMembersClass(declaration, roots, witness));
      const key = keyOf([], TRUE, classes);
      return {
        text: key.text,
        condition: key.condition,
        coverage: key.coverage,
        door: { ...(place.present ? { root: place.unionKeys } : {}), carved: carved.map((each) => each.unionKeys) },
        reads: readKeys,
      };
    };
    host = {
      id: `own\0${site.id}`,
      what: `own-check site ${site.id}`,
      within,
      readSet,
      inner: (node, witness, own, coverage, fills, set, held) => {
        const memo = JSON.stringify([nodeText(node), own.index, set?.text ?? null, fillsText(fills), held ?? null]);
        const known = discovered.get(memo);
        if (known) return known;
        const place = placeByUnionKeys(union, declaration, site.unionKeys, witness);
        const carvedAt = carvedIn(site, witness)
          .map((text) => placeByUnionKeys(union, declaration, JSON.parse(text) as Keys, witness))
          .filter((at) => at.present)
          .map((at) => at.at);
        const target = resolveSchemaReference(node.ref, undefined, (id) => (id === node.id ? own.schema : undefined));
        if (!target || !place.present) {
          const none = { inner: [], beyond: [] };
          discovered.set(memo, none);
          return none;
        }
        // The value as the validator holds it on reaching the boundary.
        const value = projectedWhole(declaration, witness);
        const handed = node.prefill ? withFill(value, relocatedFill(node.prefill, node.at)) : value;
        const written = boundariesAt(handed, node.at, within, place.at, carvedAt, witness, target, node.id);
        // What the sub-verdict's filling walk fills and reaches, where it can
        // reach a boundary.
        const filled =
          written.length === 0 && fills.size === 0 && !mayFill(own.schema)
            ? undefined
            : input.judgeOwnKey({
                site,
                key: memo,
                witness,
                coverage,
                sites: siblingSites.get(site) ?? [site],
                reads: set?.reads ?? [],
                carves: [],
                ...(fills.size > 0 ? { fills } : {}),
                focus: {
                  ...focusOf(node, own),
                  ...(node.prefill ? { prefill: node.prefill } : {}),
                  ...(set ? { door: set.door } : {}),
                  discover: true,
                },
              });
        const boundaries = filled?.filled
          ? boundariesAt(withFill(handed, filled.filled), node.at, within, place.at, carvedAt, witness, target, node.id)
          : written;
        const inner = boundaries.map((boundary) => {
          const reached = reachedOf(filled, boundary);
          return { node: ownNode(site, boundary, node, reached), ...(reached ? { reading: reached.reading } : {}) };
        });
        const out = { inner, beyond: filled?.beyond ?? [] };
        discovered.set(memo, out);
        return out;
      },
      judge: (node, witness, own, coverage, reads, key, textParts, fills, set) => {
        const verdict = input.judgeOwnKey({
          site,
          key,
          witness,
          coverage,
          sites: siblingSites.get(site) ?? [site],
          reads: set?.reads ?? [],
          carves: reads,
          ...(fills.size > 0 ? { fills } : {}),
          focus: {
            ...focusOf(node, own),
            textParts,
            ...(node.prefill ? { prefill: node.prefill } : {}),
            ...(set ? { door: set.door } : {}),
          },
        });
        return {
          diagnostics: verdict.diagnostics,
          ...(verdict.fill ? { fill: verdict.fill } : {}),
          passed: verdict.carves?.passed ?? [],
          ...(verdict.carves?.summary ? { summary: verdict.carves.summary } : {}),
          textReads: verdict.carves?.textReads ?? [],
          ...(verdict.beyond ? { beyond: verdict.beyond } : {}),
        };
      },
    };
    ownHosts.set(site, host);
    return host;
  };
  const judgeSubVerdicts = (
    site: OwnSite,
    judged: readonly { key: OwnSolvedKey; witness: World; found: OwnFound }[],
  ): void => {
    if (!input.namedShapes) return;
    const host = ownHost(site);
    const reached: Reached = new Map();
    /** The nodes a key's boundaries are, each with whether its findings pass
     *  through the key's judgement. */
    const nodesOf = (key: OwnSolvedKey, found: OwnFound): { node: SubNode; passed: boolean }[] => {
      const passed = new Set(key.verdict.carves?.passed ?? []);
      return found.boundaries.map((boundary) => {
        const node = ownNode(site, boundary, found, reachedOf(key.verdict, boundary));
        return { node, passed: !boundary.carve || passed.has(carvePlaceText(node)) };
      });
    };
    const roots: { node: SubNode; condition: Condition; coverage: KeyCoverage }[] = [];
    for (const { key, found } of judged) {
      if (key.dead || key.bodyDead) continue;
      const nodes = nodesOf(key, found);
      const reads = key.verdict.carves?.textReads ?? [];
      if (reads.length > 0) key.textSplit = (diagnostic, held) => splitByCarveTexts(host, nodes, reads, found.coverage, diagnostic, held);
      for (const { node, passed } of nodes) if (passed) roots.push({ node, condition: key.condition, coverage: found.coverage });
    }
    reachSubVerdicts(host, reached, roots);
    for (const { key, witness, found } of judged) {
      if (!key.dead && !key.bodyDead) continue;
      const nodes = nodesOf(key, found).flatMap(({ node, passed }) => (passed ? [node] : []));
      const branch = key.bodyDead;
      // A body unit's key in a dead branch keeps what is found beneath it.
      const extra = [...subVerdictsAtWitness(host, nodes, witness, found.coverage).values()]
        .flatMap((result) => result.diagnostics)
        .filter((d) => !branch || underPath((d.data as { path?: unknown } | undefined)?.path, branch.path));
      if (extra.length > 0) key.verdict = { ...key.verdict, diagnostics: [...key.verdict.diagnostics, ...extra] };
    }
    for (const { condition, results, coverage } of reached.values()) {
      for (const result of results) {
        const held = space.and(space.and(condition, result.condition), universe);
        if (held === FALSE) continue;
        for (const found of result.diagnostics) {
          const origin = (found.data as { ownOrigin?: string } | undefined)?.ownOrigin;
          if (origin === undefined) throw new Error(`internal: a sub-verdict of own-check site ${site.id} names no declaration it was judged on.`);
          for (const { diagnostic, condition: part } of splitByCarveTexts(host, result.inner, result.textReads, coverage, found, held)) {
            ownSubEmissions.push({ diagnostic, condition: part, origin });
          }
        }
      }
    }
  };

  // --- Unions read in parts --------------------------------------------------
  // A union at a site's root reads each site carved beneath it by what that
  // site CONTRIBUTES to each branch — folded worst-of over the carved sites,
  // never one class per site — and every site beneath a union reads the
  // outcome the union's site SELECTED. A contribution key is keyed on the
  // site's own content alone, so contributions are solved bottom-up, before
  // any final key; final keys top-down, a union's site before those beneath.
  const contributionSolved = new Map<string, OwnSolvedKey[]>();
  const siteTree = new Map<OwnSite, { readonly contributors: readonly OwnSite[]; readonly ancestors: readonly OwnSite[] }>();
  const ownKeyHolding = (keys: readonly OwnSolvedKey[], wit: World, dead: DeadBranch | undefined) =>
    (dead ? keys.find((key) => key.dead === dead) : undefined) ??
    keys.find((key) => !key.dead && space.holds(key.condition, wit.assignment));
  const slotSite = (slot: string): string => (JSON.parse(slot) as unknown[])[0] as string;
  const STATE_RANK = { valid: 0, failing: 1, "tag-refused": 2 } as const;
  /** Where a carved site's contribution to `slot` is each value, over its
   *  contribution keys — valid and clean wherever the site is absent. */
  const profiles = new Map<OwnSite, Map<string, { tags: Map<string, Condition>; valid: Condition; failing: Condition; clean: Condition; unclean: Condition }>>();
  const profileOf = (site: OwnSite, slot: string) => {
    let bySlot = profiles.get(site);
    if (!bySlot) profiles.set(site, (bySlot = new Map()));
    let profile = bySlot.get(slot);
    if (profile) return profile;
    let covered = FALSE;
    profile = { tags: new Map<string, Condition>(), valid: FALSE, failing: FALSE, clean: FALSE, unclean: FALSE };
    for (const key of contributionSolved.get(site.id) ?? []) {
      if (key.dead) continue;
      const summary = key.verdict.unions?.contributions[slot];
      covered = space.or(covered, key.condition);
      const tags = textOf(summary?.tags ?? []);
      profile.tags.set(tags, space.or(profile.tags.get(tags) ?? FALSE, key.condition));
      if ((summary?.state ?? "valid") === "valid") profile.valid = space.or(profile.valid, key.condition);
      if (summary?.state === "failing") profile.failing = space.or(profile.failing, key.condition);
      if (summary?.clean ?? true) profile.clean = space.or(profile.clean, key.condition);
      else profile.unclean = space.or(profile.unclean, key.condition);
    }
    const outside = space.not(covered);
    const none = textOf([]);
    profile.tags.set(none, space.or(profile.tags.get(none) ?? FALSE, outside));
    profile.valid = space.or(profile.valid, outside);
    profile.clean = space.or(profile.clean, outside);
    bySlot.set(slot, profile);
    return profile;
  };
  /** The fold of what `contributors` give the branch `slot` names at the
   *  witness: the worst state, every tag refusal, whether all are clean —
   *  holding wherever each value is the same. */
  const foldClass = (contributors: readonly OwnSite[], slot: string, wit: World, dead: DeadBranch | undefined): ReadClass => {
    let worst: CarveSummary["state"] = "valid";
    let clean = true;
    const refusals: unknown[] = [];
    let tagsHeld = TRUE;
    for (const site of contributors) {
      const summary = ownKeyHolding(contributionSolved.get(site.id) ?? [], wit, dead)?.verdict.unions?.contributions[slot];
      const state = summary?.state ?? "valid";
      if (STATE_RANK[state] > STATE_RANK[worst]) worst = state;
      clean &&= summary?.clean ?? true;
      if (summary && summary.tags.length > 0) refusals.push([site.id, summary.tags]);
      tagsHeld = space.and(tagsHeld, profileOf(site, slot).tags.get(textOf(summary?.tags ?? [])) ?? FALSE);
    }
    const profilesOf = contributors.map((site) => profileOf(site, slot));
    const stateHeld =
      worst === "tag-refused"
        ? TRUE
        : worst === "valid"
          ? profilesOf.reduce((held, p) => space.and(held, p.valid), TRUE)
          : space.some(profilesOf.map((p) => p.failing));
    const cleanHeld = clean
      ? profilesOf.reduce((held, p) => space.and(held, p.clean), TRUE)
      : space.some(profilesOf.map((p) => p.unclean));
    return {
      text: textOf(["union-fold", slot, worst, refusals, clean]),
      condition: dead ? FALSE : space.and(tagsHeld, space.and(stateHeld, cleanHeld)),
    };
  };
  const selections = new Map<OwnSite, Map<string, Condition>>();
  /** What the unions at `ancestor`'s root selected at the witness, holding
   *  wherever its final keys select the same. */
  const selectionClass = (ancestor: OwnSite, wit: World, dead: DeadBranch | undefined): ReadClass => {
    const keys = ownSolved.get(ancestor.id) ?? [];
    const key = ownKeyHolding(keys, wit, dead);
    const text = key ? textOf(key.verdict.unions?.outcomes ?? {}) : "absent";
    if (dead) return { text: textOf(["union-selection", ancestor.id, text]), condition: FALSE };
    let held = selections.get(ancestor);
    if (!held) {
      held = new Map();
      let covered = FALSE;
      for (const each of keys) {
        if (each.dead) continue;
        covered = space.or(covered, each.condition);
        const outcomes = textOf(each.verdict.unions?.outcomes ?? {});
        held.set(outcomes, space.or(held.get(outcomes) ?? FALSE, each.condition));
      }
      held.set("absent", space.not(covered));
      selections.set(ancestor, held);
    }
    return { text: textOf(["union-selection", ancestor.id, text]), condition: held.get(text) ?? FALSE };
  };
  const slotsMemo = new Map<string, readonly string[]>();
  /** Every slot of a union at one of `owners`' roots `contributors` record. */
  const unionSlotsOf = (memo: string, contributors: readonly OwnSite[], owners: ReadonlySet<string>): readonly string[] => {
    const known = slotsMemo.get(memo);
    if (known) return known;
    const out = new Set<string>();
    for (const site of contributors) {
      for (const key of contributionSolved.get(site.id) ?? []) {
        for (const slot of Object.keys(key.verdict.unions?.contributions ?? {})) if (owners.has(slotSite(slot))) out.add(slot);
      }
    }
    const list = [...out].sort();
    slotsMemo.set(memo, list);
    return list;
  };
  /** What a key of `site` reads of the unions around it: in a contribution
   *  key, the fold of its carved sites per branch of every union at its root
   *  or above; in a final key, the fold per branch of a union at its root and
   *  what each union site above selected. */
  function unionClasses(site: OwnSite, wit: World, dead: DeadBranch | undefined, phase: OwnPhase): ReadClass[] {
    const tree = siteTree.get(site);
    if (!tree) return [];
    const out: ReadClass[] = [];
    const owners = new Set(phase === "final" ? [site.id] : [site.id, ...tree.ancestors.map((a) => a.id)]);
    if (tree.contributors.length > 0 && (site.union || phase === "contribution")) {
      for (const slot of unionSlotsOf(`${phase}\0${site.id}`, tree.contributors, owners)) out.push(foldClass(tree.contributors, slot, wit, dead));
    }
    if (phase === "final") for (const ancestor of tree.ancestors) out.push(selectionClass(ancestor, wit, dead));
    return out;
  }
  /** How a key of `site` at the witness is judged where unions are around it. */
  const unionRequestOf = (site: OwnSite, wit: World, dead: DeadBranch | undefined, phase: OwnPhase): OwnUnionRequest | undefined => {
    const tree = siteTree.get(site);
    if (!tree || (!site.union && tree.ancestors.length === 0)) return undefined;
    const root = site.union
      ? new Map(
          tree.contributors.map((carved) => {
            const all = ownKeyHolding(contributionSolved.get(carved.id) ?? [], wit, dead)?.verdict.unions?.contributions ?? {};
            const read = phase === "final" ? Object.fromEntries(Object.entries(all).filter(([slot]) => slotSite(slot) === site.id)) : all;
            return [JSON.stringify(carved.unionKeys), read] as const;
          }),
        )
      : phase === "contribution" && tree.contributors.length > 0
        ? new Map(
            tree.contributors.map((carved) => [
              JSON.stringify(carved.unionKeys),
              ownKeyHolding(contributionSolved.get(carved.id) ?? [], wit, dead)?.verdict.unions?.contributions ?? {},
            ] as const),
          )
        : undefined;
    return {
      mode: phase,
      ancestors: tree.ancestors.map((ancestor) => ({
        site: ancestor.id,
        unionKeys: ancestor.unionKeys,
        ...(phase === "final" ? { outcomes: ownKeyHolding(ownSolved.get(ancestor.id) ?? [], wit, dead)?.verdict.unions?.outcomes ?? {} } : {}),
      })),
      ...(root ? { root } : {}),
    };
  };

  /**
   * An own key read at `witness`, judged until what it reads beyond its
   * classes and of its boundaries is what it was given: each declaration no
   * class of the key covers, by what it is there; each fill its filling walk
   * reaches, by the cell of the projection its schema reads
   * (`fill-reading.ts`), written where the walk reaches the boundary's
   * stand-in; and each carve the walk reaches with a value it filled before,
   * read on that value. The key splits on those, never on the classes giving
   * them; `memo` holds each judgement by its text.
   */
  const settledOwnKey = (
    site: OwnSite,
    phase: OwnPhase,
    witness: World,
    found: ReturnType<typeof ownKeyAt>,
    dead: DeadBranch | undefined,
    memo: Map<string, OwnVerdict>,
  ): ReturnType<typeof ownKeyAt> & OwnFound => {
    // A site absent there is judged on nothing.
    if (!placeByUnionKeys(union, site.declaration, site.unionKeys, witness).present) return found;
    const shaped = anyShapeVaries();
    let classes: ReadClass[] = [];
    let carves = found.carves;
    let fills: BoundaryFills = new Map();
    // What a judgement held in `memo` read beyond its classes at another
    // witness is held here too, so what is given only grows.
    const beyond = new Set<ConditionedDeclaration>();
    for (let round = 0; ; round++) {
      const text = classes.length === 0 ? found.text : textOf([found.text, classes.map((each) => each.text)]);
      let verdict = memo.get(text);
      if (!verdict) {
        const unionRequest = unionRequestOf(site, witness, dead, phase);
        verdict = input.judgeOwnKey({
          site,
          key: text,
          witness,
          coverage: found.coverage,
          sites: siblingSites.get(site) ?? [site],
          reads: found.reads,
          carves,
          ...(fills.size > 0 ? { fills } : {}),
          ...(unionRequest ? { union: unionRequest } : {}),
        });
        memo.set(text, verdict);
      }
      for (const each of verdict.beyond ?? []) beyond.add(each);
      const met: ReadClass[] = beyond.size > 0 ? [wholeClass([...beyond], witness)] : [];
      const reads = [...found.carves];
      let boundaries = found.boundaries;
      let given: BoundaryFills = new Map();
      if (shaped) {
        const host = ownHost(site);
        // The boundaries the value as its walk filled it meets: beneath a member
        // a default filled too.
        if (verdict.filled) boundaries = ownBoundariesFilled(site, witness, verdict.filled);
        const written = new Set(found.boundaries.map(boundaryText));
        const nodes = boundaries.map((boundary) => {
          const reached = reachedOf(verdict, boundary);
          return { node: ownNode(site, boundary, found, reached), ...(reached ? { reading: reached.reading } : {}) };
        });
        nodes.forEach(({ node }, at) => {
          // A carve its key read as written is read again where the walk filled
          // something before reaching it, and one only the filled value meets.
          if (node.kind !== "carve" || (!node.prefill && written.has(boundaryText(boundaries[at]!)))) return;
          const carve = carveClassAt(host, node, witness, found.coverage);
          met.push(carve.class);
          const pointer = schemaReferenceParts(node.ref).pointer;
          const i = reads.findIndex((read) => read.id === node.id && read.pointer === pointer && textOf(read.at) === textOf(node.at));
          if (i >= 0) reads.splice(i, 1, ...(carve.read ? [carve.read] : []));
          else if (carve.read) reads.push(carve.read);
        });
        const filled = fillsAt(host, nodes, witness, found.coverage);
        met.push(...filled.classes);
        given = filled.fills;
      }
      if (textOf(met.map((each) => each.text)) === textOf(classes.map((each) => each.text))) {
        const condition = classes.reduce((held, each) => space.and(held, each.condition), found.condition);
        return { ...found, text, condition, boundaries, carves, ...(fills.size > 0 ? { fills } : {}), judged: verdict };
      }
      if (round > boundaries.length + beyond.size) throw new Error(`internal: the fills own-check site ${site.id} reads do not settle.`);
      classes = met;
      carves = reads;
      fills = given;
    }
  };

  /** Every key of `site` in `phase`, and the branches no configuration takes
   *  whose reach it is in: `reaches` says whether one beyond its own region
   *  puts it there. */
  const solveOwnSite = (
    site: OwnSite,
    phase: OwnPhase,
    reaches: (branch: DeadBranch) => boolean,
  ): { keys: OwnSolvedKey[]; pending: { key: OwnSolvedKey; witness: World; found: OwnFound }[]; reached: DeadBranch[] } => {
    const declaration = site.declaration;
    const keys: OwnSolvedKey[] = [];
    const pending: { key: OwnSolvedKey; witness: World; found: OwnFound }[] = [];
    const reached: DeadBranch[] = [];
    const rootPath = [...declaration.path, ...(site.options[site.options.length - 1]?.path ?? [])];
    // Each judgement a key read to settle, by its text.
    const judgedLive = new Map<string, OwnVerdict>();
    if (space.and(site.condition, universe) !== FALSE) {
      let remaining = space.and(site.condition, universe);
      while (remaining !== FALSE) {
        const w = space.firstAssignment(remaining)!;
        const witness: World = World.key(w);
        const found = settledOwnKey(site, phase, witness, ownKeyAt(site, witness, undefined, phase), undefined, judgedLive);
        const condition = space.and(found.condition, universe);
        if (!space.holds(condition, w)) {
          throw new Error(`internal: the key of own-check site ${site.id} does not hold where it was read.`);
        }
        const known = keys.find((key) => !key.dead && !key.bodyDead && key.text === found.text);
        if (known) known.condition = space.or(known.condition, condition);
        else {
          const key: OwnSolvedKey = { text: found.text, condition, verdict: { diagnostics: [], origins: [] } };
          keys.push(key);
          pending.push({ key, witness, found });
        }
        remaining = space.and(remaining, space.not(condition));
      }
      // A body unit's branch no value its definition can be given takes: read
      // with the body decided at the branch's baseline, the branch forced, in
      // every configuration kept.
      for (const branch of site.unit?.dead ?? []) {
        let rest = space.and(site.condition, universe);
        while (rest !== FALSE) {
          const witness: World = branch.world.asBody(space.firstAssignment(rest)!);
          const found = settledOwnKey(site, phase, witness, ownKeyAt(site, witness, undefined, phase, branch), undefined, judgedLive);
          const condition = space.and(found.condition, universe);
          if (!space.holds(condition, witness.assignment)) {
            throw new Error(`internal: the key of own-check site ${site.id} does not hold where it was read.`);
          }
          const known = keys.find((key) => key.bodyDead === branch && key.text === found.text);
          if (known) known.condition = space.or(known.condition, condition);
          else {
            const key: OwnSolvedKey = { text: found.text, condition, verdict: { diagnostics: [], origins: [] }, bodyDead: branch };
            keys.push(key);
            pending.push({ key, witness, found });
          }
          rest = space.and(rest, space.not(condition));
        }
      }
    }
    // Each branch no configuration takes whose reach the site is in: one key,
    // at the witness its run reads.
    for (const branch of deadBranchesOf(declaration)) {
      const witness = deadWitness(branch);
      if (!taken(site.condition, rootPath, witness)) continue;
      const read = ownKeyAt(site, witness, branch, phase);
      if (!inReach(rootPath, read.dead, branch) && !reaches(branch)) continue;
      const found = settledOwnKey(site, phase, witness, read, branch, new Map());
      const key: OwnSolvedKey = { text: found.text, condition: FALSE, verdict: { diagnostics: [], origins: [] }, dead: branch };
      keys.push(key);
      pending.push({ key, witness, found });
      reached.push(branch);
    }
    return { keys, pending, reached };
  };

  /**
   * A declaration nothing in it varies — present in every configuration, no
   * option, varying slot, template body unit or branch no configuration takes
   * in it, no named shape some configuration varies reached — judged once
   * whole, as the plain driver judges it, each finding its site's: what
   * cutting it into sites decides is the same in every configuration. False
   * for any other, whose sites are judged apart — one whose filled defaults
   * meet a varying shape found so only once judged.
   */
  const judgedWhole = (declaration: ConditionedDeclaration, sites: readonly OwnSite[]): boolean => {
    if (sites.length < 2 || declaration.condition !== TRUE || deadBranchesOf(declaration).length > 0) return false;
    const root = sites.find((site) => site.unionKeys.length === 0);
    if (!root) return false;
    for (const site of sites) {
      if (site.unit || site.units || site.slot || site.drawn !== undefined || (site.carvedWhen?.size ?? 0) > 0 || site.condition !== TRUE) return false;
    }
    const first = space.firstAssignment(universe);
    if (!first) return false;
    const witness = World.key(first);
    const whole: OwnSite = { ...root, carved: new Set(), union: false };
    const found = ownKeyAt(whole, witness);
    if (found.dead.length > 0 || found.boundaries.length > 0 || found.carves.length > 0) return false;
    const condition = space.and(found.condition, universe);
    if (space.and(universe, space.not(condition)) !== FALSE) return false;
    reportPresence("schema", root.id, declaration, root.unionKeys, witness, found.reads.length, found.coverage, {});
    if (observingKeyCosts()) reportKeyCost({ kind: "schema-extent", site: root.id, nodes: ownExtentOf(whole, witness) });
    const judged = input.judgeOwnKey({
      site: whole,
      key: found.text,
      witness,
      coverage: found.coverage,
      sites,
      reads: found.reads,
      carves: [],
      whole: true,
    });
    if (judged.beyond) return false;
    // A default its walk filled can meet a shape some configuration varies.
    if (judged.filled && anyShapeVaries() && ownBoundariesFilled(whole, witness, judged.filled).length > 0) return false;
    heldWhole(sites, judged, (site) => textOf([found.text, site.id]), condition);
    return true;
  };
  /** A declaration's own checks judged whole: each site holding the findings
   *  attributed to it, under `condition`. */
  const heldWhole = (sites: readonly OwnSite[], judged: OwnVerdict, text: (site: OwnSite) => string, condition: Condition): void => {
    const bySite = new Map<string, AnalysisDiagnostic[]>();
    for (const diagnostic of judged.diagnostics) {
      const { ownSite, ...data } = diagnostic.data as Record<string, unknown> & { ownSite: string };
      bySite.set(ownSite, [...(bySite.get(ownSite) ?? []), { ...diagnostic, data: data as DiagnosticData }]);
    }
    for (const origin of judged.origins) judgedOrigins.add(origin);
    for (const site of sites) {
      const diagnostics = bySite.get(site.id) ?? [];
      ownSolved.set(site.id, [{ text: text(site), condition, verdict: { diagnostics, origins: judged.origins } }]);
      for (const d of diagnostics) {
        const origin = (d.data as { ownOrigin?: string } | undefined)?.ownOrigin;
        if (origin === undefined) throw new Error(`internal: a finding of own-check site ${site.id} names no declaration it was judged on.`);
        const list = ownByOrigin.get(origin) ?? [];
        if (!list.includes(site)) ownByOrigin.set(origin, [...list, site]);
      }
    }
  };

  // A forward view's schema checks are its own sites', keyed on its regions;
  // the declaration it is built from holds none of them.
  const endOwnChecks = startAnalysisStage("ownChecks");
  const ownSiteLists = new Map<ConditionedDeclaration, OwnSite[]>();
  for (const declaration of [...union.declarations, ...union.views]) {
    const view = viewSites.has(declaration);
    const cutStarted = observingKeyCosts() ? performance.now() : undefined;
    ownSiteLists.set(
      declaration,
      ownSitesOf(
        declaration,
        space,
        input.ownSchemas,
        view ? viewSiteName(declaration as ConditionedView) : undefined,
        view ? undefined : input.bodyUnits.get(declaration.manifest),
      ),
    );
    if (cutStarted !== undefined) reportKeyCost({ kind: "own-cut", milliseconds: performance.now() - cutStarted });
  }
  // A site written where another is holds an id of its own.
  const ownIds = new Map<string, number>();
  for (const site of [...ownSiteLists.values()].flat() as { id: string }[]) {
    const place = ownIds.get(site.id) ?? 0;
    ownIds.set(site.id, place + 1);
    site.id = siteIdAt(site.id, place);
  }
  // Where nothing varies the empty key judges each declaration whole that no
  // branch no configuration takes, and no lifted body, cuts.
  const emptyOwn =
    emptyWitness && input.judgeEmptyOwnKey
      ? (() => {
          const held = [...ownSiteLists]
            .filter(
              ([declaration, sites]) =>
                sites.length > 0 &&
                emptyKeyHolds(declaration, declaration.condition) &&
                deadBranchesOf(declaration).length === 0 &&
                sites.every((site) => !site.unit && !site.units && !site.slot && site.drawn === undefined && (site.carvedWhen?.size ?? 0) === 0),
            )
            .map(([declaration, sites]) => ({ declaration, sites }));
          if (held.length > 0 && observingKeyCosts()) reportKeyCost({ kind: "key-text", text: EMPTY_KEY_SITE });
          return held.length === 0 ? undefined : input.judgeEmptyOwnKey({ declarations: held, witness: emptyWitness });
        })()
      : undefined;
  for (const [declaration, schemaSites] of ownSiteLists) {
    // Each site's carved sites read under the same validation, and the union
    // sites above it, nearest first.
    for (const site of schemaSites) siblingSites.set(site, schemaSites);
    const byKeys = new Map(schemaSites.map((site) => [JSON.stringify(site.unionKeys), site]));
    const parentOf = new Map<OwnSite, OwnSite>();
    for (const site of schemaSites) for (const text of site.carved) parentOf.set(byKeys.get(text)!, site);
    const sameValidation = (a: OwnSite, b: OwnSite) => textOf(a.validatedAt) === textOf(b.validatedAt);
    // A site no schema node constrains neither contributes to a union nor
    // holds a finding one reports.
    for (const site of schemaSites) {
      const ancestors: OwnSite[] = [];
      if (!site.inert) {
        for (let up = parentOf.get(site); up; up = parentOf.get(up)) if (up.union && sameValidation(up, site)) ancestors.push(up);
      }
      const contributors = [...site.carved].map((text) => byKeys.get(text)!).filter((carved) => !carved.inert && sameValidation(carved, site));
      siteTree.set(site, { contributors, ancestors });
    }
    const emptyVerdict = emptyOwn?.get(declaration);
    if (emptyVerdict) {
      heldWhole(schemaSites, emptyVerdict, () => EMPTY_KEY_SITE, space.and(declaration.condition, universe));
      continue;
    }
    if (judgedWhole(declaration, schemaSites)) continue;
    // Contributions, bottom-up: a site beneath a union is reached by a branch
    // no configuration takes where its own region or a carved site's is.
    const contributionReach = new Map<OwnSite, Set<DeadBranch>>();
    for (const site of [...schemaSites].reverse()) {
      const tree = siteTree.get(site)!;
      if (tree.ancestors.length === 0) continue;
      const beneath = new Set(tree.contributors.flatMap((carved) => [...(contributionReach.get(carved) ?? [])]));
      const { keys, pending, reached } = solveOwnSite(site, "contribution", (branch) => beneath.has(branch));
      contributionSolved.set(site.id, keys);
      contributionReach.set(site, new Set(reached));
      for (const { key, witness, found } of pending) judgeContribution(site, schemaSites, key, witness, found);
    }
    // Final keys, top-down: a union site is reached where a site it reads is,
    // and a site beneath a union where the union's site is.
    const finalReach = new Map<OwnSite, Set<DeadBranch>>();
    for (const site of schemaSites) {
      const tree = siteTree.get(site)!;
      const beyond = new Set<DeadBranch>([
        ...(site.union ? tree.contributors.flatMap((carved) => [...(contributionReach.get(carved) ?? [])]) : []),
        ...tree.ancestors.flatMap((ancestor) => [...(finalReach.get(ancestor) ?? [])]),
      ]);
      const { keys, pending, reached } = solveOwnSite(site, "final", (branch) => beyond.has(branch));
      ownSolved.set(site.id, keys);
      if (site.unit) bodyOwn.push({ site, unit: site.unit, keys });
      finalReach.set(site, new Set(reached));
      for (const branch of reached) ownReach.set(branch, [...(ownReach.get(branch) ?? []), site.id]);
      for (const { key, witness, found } of pending) judgeOwn(site, schemaSites, key, witness, found);
      if (!site.unit && !site.units) judgeSubVerdicts(site, pending);
    }
  }
  endOwnChecks();

  // --- Relation sites ------------------------------------------------------
  // Each relational group's instances are found by a CENSUS by position: one
  // run of a declaration's root region at its first witness, then one run of
  // every option not taken there, at the first assignment of that option's
  // condition — forced at its baseline for a branch no configuration takes —
  // nested options carved out of each run, so every written place is
  // enumerated once. An instance exists exactly where its anchor's written
  // place exists; a site is keyed by its anchor's content and what it reads.
  const relationSites = new Map<string, RelationSite>();
  /** The places holding each site id, in census order: a site is its place's in
   *  the union, so two documents declaring one name (whole-document choices)
   *  each hold sites of their own, as each scope a choice places one written
   *  declaration in does — the later ones' ids ending in their place here. */
  const siteHolders = new Map<string, { declaration: ConditionedDeclaration; at: string }[]>();
  const censusSiteId = (declaration: ConditionedDeclaration, base: string, unionKeys: Keys): string => {
    const at = textOf(unionKeys);
    const holders = siteHolders.get(base) ?? [];
    let place = holders.findIndex((holder) => holder.declaration === declaration && holder.at === at);
    if (place < 0) place = holders.push({ declaration, at }) - 1;
    siteHolders.set(base, holders);
    return siteIdAt(base, place);
  };
  /** A site found again by the census is the one its written declaration
   *  already holds: no two declarations share a site. */
  const knownSite = (id: string, declaration: ConditionedDeclaration): boolean => {
    const known = relationSites.get(id);
    if (!known) return false;
    if (known.declaration.holder !== declaration.holder) {
      throw new Error(`internal: two written declarations hold the relation site ${id}.`);
    }
    return true;
  };
  /** Each relation site of a lifted template body, and the unit holding its
   *  anchor — none where the anchor is an entry inline normalization drew out
   *  of no unit. */
  const bodyRelation = new Map<string, { readonly units: readonly TemplateBodyUnit[]; readonly unit?: TemplateBodyUnit }>();
  const inBody = (keys: Keys) => TEMPLATE_BODY_FIELDS.includes(String(keys[0]));
  /** The census of a lifted template body's anchors: one run of the
   *  definition, its body as the first configuration decides it, then one run
   *  of every option of its reading that run does not take — forced at its
   *  baseline for a branch no value the definition can be given takes. */
  const bodyCensus = (
    declaration: ConditionedDeclaration,
    identity: { kind: unknown; name: unknown; source: unknown },
    units: readonly TemplateBodyUnit[],
  ): void => {
    const base = witnessFor(declaration.condition);
    if (!base) return;
    const runs = new Map<string, World>([[textOf([base.assignment, []]), base]]);
    const visit = (value: unknown): void => {
      if (isAlternatives(value)) {
        for (const option of value.options) {
          if (!option.present) continue;
          const witness: World | undefined =
            option.unreachable && option.baseline && option.forcing
              ? option.world!.asBody(base.assignment)
              : witnessFor(space.and(declaration.condition, option.condition));
          if (witness) runs.set(textOf([witness.assignment, [...(witness.bodyForcing?.values() ?? [])]]), witness);
          visit(option.value);
        }
        return;
      }
      if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return;
      for (const field of Array.isArray(value) ? value : Object.values(value)) visit(field);
    };
    for (const unit of units) visit(unit.node);
    for (const witness of runs.values()) {
      for (const group of input.relationGroups) {
        for (const written of input.bodyAnchorsAt(group, declaration, witness)) {
          const id = censusSiteId(
            declaration,
            relationSiteId(group, identity.kind, identity.name, identity.source, pathText([...declaration.at, ...written])),
            written,
          );
          if (knownSite(id, declaration)) continue;
          relationSites.set(id, {
            id,
            group,
            declaration,
            unionKeys: written,
            written: [...declaration.at, ...written],
            options: [],
            condition: declaration.condition,
          });
          const unit = units.find((u) => isAtOrAbove(u.keys, written));
          bodyRelation.set(id, { units, ...(unit ? { unit } : {}) });
        }
      }
    }
  };
  /** What names a view's relation instances in a run's findings: the group,
   *  the consumer the findings are reported at and the view's place beneath it. */
  const viewRelationSites = new Map<string, RelationSite[]>();
  const viewRelationKey = (view: ConditionedView, group: string): string => {
    const root = view.consumer;
    const reportedAs = (root.declaredIn ?? root).manifest;
    const named = union.placeOf(reportedAs).resource ?? { kind: reportedAs.kind, name: reportedAs.metadata?.name };
    const source = (root.manifest.metadata as { source?: unknown } | undefined)?.source;
    return JSON.stringify([group, viewChainOf(view.manifest, root.manifest), named.kind, named.name, source]);
  };
  /** What names a declaration's relation sites: its holder's identity; a
   *  view's, its own — a view is written nowhere. */
  const holderIdentity = (declaration: ConditionedDeclaration) => {
    if (viewSites.has(declaration)) {
      const meta = declaration.manifest.metadata as { source?: unknown } | undefined;
      return { kind: declaration.manifest.kind, name: viewSiteName(declaration as ConditionedView), source: meta?.source };
    }
    const holder = declaration.holder;
    const meta = holder.metadata as { name?: unknown; source?: unknown } | undefined;
    return { kind: holder.kind ?? expansionTagLabel(holder), name: meta?.name, source: meta?.source };
  };
  /** Where an option is read: the first configuration taking it. */
  const witnessFor = (condition: Condition): World | undefined => {
    const live = space.and(condition, universe);
    return live === FALSE ? undefined : World.key(space.firstAssignment(live)!);
  };
  const endCensus = startAnalysisStage("census");
  if (input.relationGroups.length > 0) {
    for (const declaration of [...union.declarations, ...union.views]) {
      const identity = holderIdentity(declaration);
      // A lifted template body's anchors are found off its reading, below.
      const lifted = !viewSites.has(declaration) && input.bodyUnits.has(declaration.manifest);
      {
        const runs: { unionKeys: Keys; witness: World; dead?: true }[] = [];
        const base = witnessFor(declaration.condition);
        if (base) runs.push({ unionKeys: [], witness: base });
        // Each side of a cut point a root run does not take — one of the
        // declaration or of a declaration drawn out of it, under its
        // enclosing cut points' sides: a run of the cut point's region where
        // some configuration takes it, itself read for the cut points it
        // holds. What a side decides lies beneath its cut point; everything
        // beside it is the run's that takes it.
        const rooted = new Set<string>();
        const siding = (run: { witness: World }): void => {
          for (const cut of input.slotCutsAt(declaration, run.witness)) {
            for (const side of cut.sides) {
              if (space.holds(side, run.witness.assignment)) continue;
              const witness = witnessFor(space.and(declaration.condition, side));
              if (!witness) continue;
              const place = placeByProjectedKeys(union, declaration, cut.keys, witness);
              if (!place.present) continue;
              const id = `${textOf(witness.assignment)}\0${JSON.stringify(place.unionKeys)}`;
              if (rooted.has(id)) continue;
              rooted.add(id);
              const sided = { unionKeys: place.unionKeys, witness };
              runs.push(sided);
              siding(sided);
            }
          }
        };
        if (base) {
          rooted.add(`${textOf(base.assignment)}\0[]`);
          siding({ witness: base });
        }
        // Each branch no configuration takes in the declaration: one run of its
        // root region where the branch's run reads it.
        for (const branch of deadBranchesOf(declaration)) {
          const witness = deadWitness(branch);
          if (taken(declaration.condition, declaration.path, witness)) runs.push({ unionKeys: [], witness, dead: true });
        }
        while (runs.length > 0) {
          const run = runs.shift()!;
          const cuts = input.slotCutsAt(declaration, run.witness);
          /** Where an anchor at `keys` holds on the side of each cut point
           *  over it the run takes. */
          const sideAt = (keys: Keys): Condition =>
            cuts.reduce(
              (held, cut) =>
                isAtOrAbove(cut.keys, keys)
                  ? space.and(held, cut.sides.find((side) => space.holds(side, run.witness.assignment)) ?? FALSE)
                  : held,
              TRUE,
            );
          for (const group of input.relationGroups) {
            for (const anchor of input.relationAnchors(group, declaration, run.unionKeys, run.witness)) {
              if (lifted && inBody(anchor)) continue;
              const place = placeByProjectedKeys(union, declaration, anchor, run.witness);
              if (!place.present) {
                throw new Error(`internal: the ${group} reader reports an anchor at '${pathText(anchor)}' its region does not hold.`);
              }
              const id = censusSiteId(
                declaration,
                relationSiteId(
                  group,
                  identity.kind,
                  identity.name,
                  identity.source,
                  viewSites.has(declaration) ? viewAnchorText(place) : pathText(place.written),
                ),
                place.unionKeys,
              );
              const condition = space.and(place.path, sideAt(anchor));
              if (knownSite(id, declaration)) {
                // Found on another side of a cut point: it holds on both.
                const known = relationSites.get(id)! as { condition: Condition };
                known.condition = space.or(known.condition, condition);
                continue;
              }
              const site: RelationSite = {
                id,
                group,
                declaration,
                unionKeys: place.unionKeys,
                written: place.written,
                options: place.options,
                condition,
              };
              relationSites.set(id, site);
              if (viewSites.has(declaration)) {
                const held = viewRelationKey(declaration as ConditionedView, group);
                viewRelationSites.set(held, [...(viewRelationSites.get(held) ?? []), site]);
              }
            }
          }
          // The options beneath a configuration's run it does not take: each a
          // run of its own where some configuration takes it.
          if (run.dead) continue;
          const root = placeByUnionKeys(union, declaration, run.unionKeys, run.witness);
          if (!root.present) continue;
          const visit = (value: unknown, unionKeys: Keys, condition: Condition): void => {
            if (isAlternatives(value)) {
              for (const option of value.options) {
                if (!option.present) continue;
                if (taken(option.condition, option.path, run.witness)) {
                  visit(option.value, unionKeys, space.and(condition, option.condition));
                  continue;
                }
                const witness = witnessFor(space.and(condition, option.condition));
                if (witness) runs.push({ unionKeys, witness });
              }
              return;
            }
            if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return;
            if (Array.isArray(value)) {
              value.forEach((item, i) => visit(item, [...unionKeys, i], condition));
              return;
            }
            for (const [key, field] of Object.entries(value)) visit(field, [...unionKeys, key], condition);
          };
          visit(root.node, run.unionKeys, root.path);
        }
      }
      if (lifted) bodyCensus(declaration, identity, input.bodyUnits.get(declaration.manifest)!);
    }
  }

  // The census anchors of each declaration, by group: what a relation key
  // carves out of the regions it reads.
  const censusOf = new Map<ConditionedDeclaration, Map<string, RelationSite[]>>();
  for (const site of relationSites.values()) {
    let byGroup = censusOf.get(site.declaration);
    if (!byGroup) censusOf.set(site.declaration, (byGroup = new Map()));
    byGroup.set(site.group, [...(byGroup.get(site.group) ?? []), site]);
  }
  endCensus();
  /** The union paths of `site`'s own group's anchors nested beneath `root`,
   *  the outermost of each nest — never one holding the site's own anchor. */
  const nestedAnchors = (site: RelationSite, root: Keys): Keys[] => {
    if (input.uncarvedGroups.has(site.group)) return [];
    const beneath = (censusOf.get(site.declaration)?.get(site.group) ?? []).filter(
      (other) =>
        other.unionKeys.length > root.length &&
        isAtOrAbove(root, other.unionKeys) &&
        !isAtOrAbove(other.unionKeys, site.unionKeys),
    );
    return beneath
      .filter((other) => !beneath.some((outer) => outer.unionKeys.length < other.unionKeys.length && isAtOrAbove(outer.unionKeys, other.unionKeys)))
      .map((other) => other.unionKeys);
  };

  /** The step objects of `declaration` a read of `names` reaches at the
   *  witness — those named, and those their values read, transitively — each by
   *  its union path; the first class is their content, then what each target
   *  resolves to and its contracts. */
  const stepReadClasses = (
    declaration: ConditionedDeclaration,
    names: readonly string[],
    wit: World,
    carvedUnder: (root: Keys) => readonly Keys[],
  ): { classes: ReadClass[]; roots: Keys[] } => {
    // A compound step is read without the nested items another site judges.
    const projectStep = (object: unknown, unionKeys: Keys) => {
      const within = carvedUnder(unionKeys).map((keys) => keys.slice(unionKeys.length));
      return project(within.length > 0 ? union.carve(object, within, CARVED_PLACE) : object, wit);
    };
    const reached = new Set(names);
    const queue = [...names];
    const parts: unknown[] = [];
    const targets: ReadClass[] = [];
    const roots: Keys[] = [];
    /** Places of the declaration a target's contracts are read at. */
    const ownReads = { own: declaration, reads: [] as Keys[] };
    let condition = TRUE;
    let whole = false;
    while (queue.length > 0) {
      const name = queue.shift()!;
      const found = stepObjects(declaration, name, wit);
      condition = space.and(condition, found.taken);
      for (const { object, unionKeys } of found.objects) {
        const projected = projectStep(object, unionKeys);
        condition = space.and(condition, projected.taken);
        parts.push([name, projected.value]);
        roots.push(unionKeys);
        targets.push(...stepTargetClasses(declaration, (projected.value as { invoke?: unknown }).invoke, unionKeys, wit, ownReads));
        for (const read of stepNamesReadBy(projected.value)) {
          if (read === undefined) whole = true;
          else if (!reached.has(read)) {
            reached.add(read);
            queue.push(read);
          }
        }
      }
    }
    if (whole) {
      // A whole read lists the names the declaration's `steps` record holds.
      const record = stepRecordAt(declaration, project(declaration.manifest, wit).value as Record<string, unknown>, [], wit);
      targets.push(record.namesClass());
      for (const name of [...(record.names ?? [])].sort()) {
        if (reached.has(name)) continue;
        reached.add(name);
        const found = stepObjects(declaration, name, wit);
        condition = space.and(condition, found.taken);
        for (const { object, unionKeys } of found.objects) {
          const projected = projectStep(object, unionKeys);
          condition = space.and(condition, projected.taken);
          parts.push([name, projected.value]);
          roots.push(unionKeys);
          targets.push(...stepTargetClasses(declaration, (projected.value as { invoke?: unknown }).invoke, unionKeys, wit, ownReads));
        }
      }
    }
    // A pure step forwarding the declaration's own inputs is typed by its
    // input contract.
    const inputType = navigate(declaration.manifest, ["inputType"], wit);
    condition = space.and(condition, inputType.taken);
    if (inputType.present) {
      const projected = project(inputType.node, wit);
      condition = space.and(condition, projected.taken);
      parts.push(["inputType", projected.value]);
      roots.push(["inputType"]);
    }
    for (const keys of ownReads.reads) {
      const at = placeByProjectedKeys(union, declaration, keys, wit);
      if (at.present) roots.push(at.unionKeys);
    }
    return { classes: [{ text: textOf(["steps", parts]), condition }, ...targets], roots };
  };

  /** The union paths a relation key carves out of the extracted declarations its
   *  reader follows `targets` into: every member the target does not read. */
  const extractedRestarts = (declaration: ConditionedDeclaration, targets: readonly RelationTarget[], wit: World): Keys[] => {
    const out: Keys[] = [];
    for (const target of targets) {
      if (target.hop !== "resolved" || !referrers.isDrawnOut(declaration, target.at, wit)) continue;
      const at = placeByProjectedKeys(union, declaration, target.at, wit);
      const value = project(at.node, wit).value as Record<string, any>;
      const kept = new Set<string | number>(["kind", "metadata"]);
      const places = target.reads({
        value,
        schema: input.schemaOf(value, declaration.manifest),
        shapeOf: (shape) => input.shapeOf(shape, wit),
        ...kindOfReferent(input, value, declaration.manifest),
      });
      // A referrers read keeps no member of the declaration it reads at.
      const keyed = places.filter((place) => place.kind !== "referrers");
      if (keyed.some((place) => place.keys.length === 0)) continue;
      for (const place of keyed) kept.add(place.keys[0]!);
      for (const member of Object.keys(at.node as Record<string, unknown>)) {
        if (!kept.has(member)) out.push([...at.unionKeys, member]);
      }
    }
    return out;
  };

  /** A relation site's key at the witness, in `variant`: its anchor's content,
   *  the places of its declaration it reads, the inputs its expressions read,
   *  what the annotations in force at its anchor read, the places its targets
   *  read in the declarations they reach (a named shape as its own class), what its
   *  dependent reads add, what its expressions were typed as and the step
   *  results it reads — where its reader asks for them; and the places it
   *  read, every one its reader may ask for. */
  const relationKeyAt = (site: RelationSite, wit: World, dead?: DeadBranch, bodyDead?: BodyUnitDeadBranch, whole?: true) =>
    readingKeyOf(site.declaration.manifest, false, () => anchoredAt(site, () => relationKeyIn(site, wit, dead, bodyDead, whole)));
  /** What each expression of `declaration` at the union keys `at` and the body
   *  places `written` keeps was typed as at `wit`. */
  const factsClassesIn = (
    declaration: ConditionedDeclaration,
    wit: World,
    dead: DeadBranch | undefined,
    at: (unionKeys: Keys) => boolean,
    written: (path: Keys) => boolean,
  ): ReadClass[] => {
    const holder = holderIdentity(declaration);
    const ids = [
      ...(unionSitesOf.get(declaration) ?? []).filter((u) => at(u.unionKeys)).map((u) => u.id),
      ...(bodySitesOf.get(JSON.stringify([holder.kind, holder.name, holder.source])) ?? []).filter((id) =>
        written(parseKeys((JSON.parse(id) as unknown[])[3] as string)),
      ),
    ];
    return ids.flatMap((id) => factsClassAt(id, wit, dead) ?? []);
  };
  const relationKeyIn = (site: RelationSite, wit: World, dead: DeadBranch | undefined, bodyDead: BodyUnitDeadBranch | undefined, whole: true | undefined) => {
    const declaration = site.declaration;
    // A lifted template body's site is judged in its definition whole: what
    // it reads of the body is each unit it touches, as the witness decides it.
    const lifted = viewSites.has(declaration) ? undefined : input.bodyUnits.get(declaration.manifest);
    const body = bodyRelation.get(site.id);
    const carving = !body;
    const touched = new Set<TemplateBodyUnit>(body ? (body.unit ? [body.unit] : body.units) : []);
    const touch = (keys: Keys): Keys => {
      if (!lifted || !inBody(keys)) return keys;
      const written = input.writtenBodyKeysAt(declaration, keys, wit);
      const units = lifted.filter((unit) => isAtOrAbove(unit.keys, written) || isAtOrAbove(written, unit.keys));
      // A body field the definition does not write holds no unit to read.
      if (units.length === 0 && !lifted.some((unit) => unit.keys[0] === written[0])) return written;
      for (const unit of units.length > 0 ? units : lifted) touched.add(unit);
      return written;
    };
    const module = (declaration.manifest.metadata as { module?: string } | undefined)?.module;
    const importPath = (declaration.manifest.metadata as { importPath?: string[] } | undefined)?.importPath;
    // Every region the key reads carves its own group's anchors nested beneath it.
    const carved = new Map<string, Keys>();
    // What an extracted declaration a target is read at holds beside the
    // places the target reads is the extraction's own: carved, restarting there.
    let restarted: Keys[] = [];
    const carvedUnder = (root: Keys): readonly Keys[] => {
      const found = carving
        ? [...nestedAnchors(site, root), ...restarted.filter((keys) => keys.length > root.length && isAtOrAbove(root, keys))]
        : [];
      for (const keys of found) carved.set(textOf(keys), keys);
      return found;
    };
    let anchorCarved = carvedUnder(site.unionKeys);
    const regionAt = () =>
      regionOf(
        { declaration, unionKeys: site.unionKeys, carved: new Set(anchorCarved.map((keys) => JSON.stringify(keys))) } as unknown as OwnSite,
        wit,
      );
    let region = regionAt();
    let declared = input.relationReads(site.group, declaration, site.unionKeys, wit, anchorCarved, whole);
    /** Read whole, set where what an extracted declaration holds beside the
     *  reads varies: the reader's own key leaves it out. */
    const splitsOnUnread =
      carving && whole
        ? extractedRestarts(declaration, declared.targets ?? [], wit).some((keys) => {
            const place = placeByUnionKeys(union, declaration, keys, wit);
            return place.present && project(place.node, wit).taken !== TRUE;
          })
        : false;
    if (carving && !whole) {
      restarted = extractedRestarts(declaration, declared.targets ?? [], wit);
      if (restarted.length > 0) {
        anchorCarved = carvedUnder(site.unionKeys);
        region = regionAt();
        declared = input.relationReads(site.group, declaration, site.unionKeys, wit, anchorCarved);
      }
    }
    // A place of a lifted body holding several of its units, declared beside a
    // dependent read, is a list of entries read by name: classed as the units
    // that may declare an entry the reader's references or the dependent read
    // reach — never as its whole content.
    const listedByName =
      lifted && declared.dependent
        ? (keys: Keys) => inBody(keys) && lifted.filter((unit) => unit.keys.length > keys.length && isAtOrAbove(keys, unit.keys)).length > 1
        : undefined;
    const named = new Set<string>();
    const placeShapes = new Set<string>();
    const classes: ReadClass[] = [{ text: textOf(["anchor", region.value]), condition: region.taken }];
    const expressions = [...region.expressions];
    /** Union paths and written places of the anchor and every read place. */
    const read: { unionKeys: Keys; written: Keys }[] = [{ unionKeys: site.unionKeys, written: site.written }];
    /** Every place of the declaration read: declared, dependent, or reached
     *  by name through a target. */
    const places: Keys[] = [];
    const placeTexts = new Set<string>();
    const ownReads = { own: declaration, reads: [] as Keys[] };
    const readPlace = (asRead: Keys): void => {
      const text = textOf(asRead);
      if (placeTexts.has(text)) return;
      placeTexts.add(text);
      places.push(asRead);
      if (listedByName?.(asRead)) return;
      // A place of a lifted body is read where it is written.
      const keys = touch(asRead);
      const at = placeAt(declaration, keys, wit);
      if (!at.present) {
        classes.push({ text: textOf([at.keys, null]), condition: at.taken });
        return;
      }
      const place = placeByProjectedKeys(union, declaration, keys, wit);
      read.push({ unionKeys: place.unionKeys, written: place.written });
      const within = carvedUnder(place.unionKeys).map((inner) => inner.slice(place.unionKeys.length));
      const readValue = project(within.length > 0 ? union.carve(at.node, within, CARVED_PLACE) : at.node, wit);
      classes.push({ text: textOf([at.keys, readValue.value]), condition: space.and(at.taken, readValue.taken) });
      if (listedByName) for (const name of refNamesIn(readValue.value)) named.add(name);
      namesIn(readValue.value, placeShapes, false);
      const collect = (value: unknown, valueKeys: Keys): void => {
        if (isTaggedSentinel(value)) {
          if (!isRefSentinel(value) && !isKindExample(declaration.manifest, valueKeys)) expressions.push({ engine: value.engine, source: value.source });
          return;
        }
        if (value === null || typeof value !== "object") return;
        if (Array.isArray(value)) value.forEach((item, index) => collect(item, [...valueKeys, index]));
        else for (const [key, field] of Object.entries(value)) collect(field, [...valueKeys, key]);
      };
      collect(readValue.value, place.unionKeys);
    };
    // What each target it follows reaches, and the places it reads there.
    const follow = (asRead: RelationTarget): void => {
      const target = lifted && inBody(asRead.at) ? { ...asRead, at: touch(asRead.at) } : asRead;
      if (target.hop === "resolved" && referrers.isDrawnOut(declaration, target.at, wit)) {
        const found = placeByProjectedKeys(union, declaration, target.at, wit);
        classes.push(...namedReadClasses([{ member: found.node as object, near: declaration, reads: target.reads, transitive: target.transitive }], wit, ownReads));
        return;
      }
      if (target.hop === "named") {
        classes.push(
          ...placeClasses(declaration, { kind: "reference", keys: target.at, transitive: target.transitive, reads: target.reads }, wit, ownReads),
        );
        return;
      }
      const ref = placeByProjectedKeys(union, declaration, target.at, wit);
      if (!ref.present) return;
      classes.push(...resolvedTargetClasses(declaration, project(ref.node, wit).value, ref.unionKeys, wit, target.reads, target.transitive, ownReads));
    };
    for (const keys of declared.places) readPlace(keys);
    for (const target of declared.targets ?? []) follow(target);
    // Every other declaration of its module, which a co-declared rule binds.
    for (const reads of declared.coDeclared ?? []) {
      classes.push(...namedReadClasses([{ coDeclaredOf: declaration, reads }], wit, ownReads));
    }
    // The declarations referencing it, which a forwarded call's inputs are read off.
    for (const { at, reads } of declared.referrers ?? []) {
      classes.push(...namedReadClasses([{ referred: declaration, at, reads }], wit, ownReads));
    }
    // The functions its expressions call, read as a module call reads its callee.
    if (declared.calls && declared.calls.length > 0) {
      classes.push(...nameReadClasses(declared.calls.map((q) => q.slice(q.indexOf(".") + 1)), wit, callablePlaces, true).classes);
    }
    // The named shapes it names, each as which declaration answers its name.
    if (declared.shapes && declared.shapes.length > 0) {
      classes.push(...nameReadClasses(declared.shapes!, wit, () => [], false).classes);
    }
    // The names it reads by presence, each as which declaration answers it.
    if (declared.present && declared.present.length > 0) {
      classes.push(...nameReadClasses(declared.present, wit, () => [], false).classes);
    }
    // What it reads depending on what its declared places hold, asked of
    // those places alone.
    let dependent = declared.dependent;
    while (dependent) {
      const more = dependent((keys) => {
        // A place asked for is a place read, declared or not.
        readPlace(keys);
        const at = placeAt(declaration, keys, wit);
        return at.present ? project(at.node, wit).value : undefined;
      });
      for (const keys of more.places) readPlace(keys);
      for (const target of more.targets ?? []) follow(target);
      dependent = more.dependent;
    }
    // The entries a list read by name may hold under the names its reader
    // reaches, and those sharing a name with them.
    if (listedByName && lifted) {
      const dependsOn = namedDependencies(lifted);
      for (const unit of unitsDeclaring(lifted, named)) {
        touched.add(unit);
        for (const other of dependsOn(unit)) touched.add(other);
      }
      for (const unit of [...touched]) for (const other of dependsOn(unit)) touched.add(other);
    }
    // A place of its own declaration a target reached by name.
    for (const keys of ownReads.reads) readPlace(keys);
    // The named shapes its read places name — a callable's declared result
    // among them — each as its own class.
    const readShapes = [...placeShapes].filter(allNamedShapes);
    if (readShapes.length > 0) classes.push(...directShapeClasses(readShapes, declaration.manifest, wit));
    const reads: RelationReads = { ...declared, places };
    for (const { engine, source } of expressions) {
      // What the configuration decides of an input only where the reader
      // holds a whole-value chain to it as its decided value.
      const chain = declared.narrowed ? narrowedChainOf(engine, source) : undefined;
      const narrowed = chain === undefined ? undefined : choices.narrowableChains(module, importPath).get(chain);
      if (narrowed) classes.push(inputClass(module, importPath, narrowed.input, narrowed.name, wit));
      for (const [head, second] of treeReads(engine, source, input.moduleNamesOf(declaration.manifest)).chains) {
        if (head !== "variables" && head !== "secrets" && head !== "resources") continue;
        const name = second === undefined || second === INDEX_SEGMENT ? undefined : second;
        classes.push(...inputShapeClasses(declaration.manifest, module, head, name, wit));
      }
    }
    // What each expression in the anchor and its read places was typed as.
    if (reads.facts) {
      classes.push(
        ...factsClassesIn(
          declaration,
          wit,
          dead,
          (keys) => read.some((r) => isAtOrAbove(r.unionKeys, keys)) && ![...carved.values()].some((each) => isAtOrAbove(each, keys)),
          (path) => read.some((r) => isAtOrAbove(r.written, path)),
        ),
      );
    }
    // The step results it reads.
    const roots: Keys[] = [];
    if (reads.steps && reads.steps.length > 0) {
      const found = stepReadClasses(declaration, reads.steps, wit, carvedUnder);
      classes.push(...found.classes);
      roots.push(...found.roots);
    }
    // The named shapes in force at the anchor and those its annotations name.
    const shapes = new Set<string>();
    const anchor = placeByUnionKeys(union, declaration, site.unionKeys, wit);
    // The members of the scopes declared on the way to the anchor, its read
    // places and the step objects it reads, as their identities — what a name
    // written there resolves to, and where extraction places what it draws
    // out — and what each object on the way to every region normalized holds
    // beside it.
    const normalizedRoots = new Map<string, Keys>();
    for (const keys of [site.unionKeys, ...read.slice(1).map((r) => r.unionKeys), ...roots]) normalizedRoots.set(textOf(keys), keys);
    const regionRoots = [...normalizedRoots.values()];
    classes.push(...scopeMembersClass(declaration, regionRoots, wit));
    for (const keys of scopesOnTheWay(declaration, regionRoots, wit)) {
      const scope = placeByProjectedKeys(union, declaration, keys, wit);
      if (scope.present) normalizedRoots.set(textOf(scope.unionKeys), scope.unionKeys);
    }
    for (const keys of normalizedRoots.values()) classes.push(enclosingClass(declaration, keys, wit));
    const skeleton = regionSkeleton(
      { kind: declaration.manifest.kind, metadata: declaration.manifest.metadata },
      [{ place: anchor, content: region.value }],
    );
    const walk = { stops: shapeVaries, beneath: true } as const;
    const nodes = nodesUnder(skeleton, anchor.at, declaration.manifest, new Set(), wit, [], walk);
    /** The varying shapes the walk passes on the way to the anchor alone. */
    const way = new Set<string>();
    for (const { node, at, shape } of nodes) {
      for (const [keyword, value] of Object.entries(node)) if (keyword.startsWith("x-telo-")) namesIn(value, shapes, false);
      if (shape === undefined) continue;
      const name = input.shapeNameOf(shape);
      if (at.length < anchor.at.length) {
        if (shapeVaries(shape)) way.add(shape);
        else if (name !== undefined) shapes.add(name);
      } else if (name !== undefined) shapes.add(name);
    }
    for (const id of way) {
      const name = input.shapeNameOf(id);
      if (name === undefined || !shapes.has(name)) classes.push(wayClass(id, skeleton, anchor.at, declaration.manifest, wit));
    }
    // A reference an annotation reads is read for its own content: what it
    // names is a read only where the reader declares it (`targets`), and the
    // door refuses any other.
    for (const place of regionAnnotationPlaces(nodes, skeleton, declaration.manifest)) {
      classes.push(...placeClasses(declaration, place.kind === "reference" || place.kind === "tagged" ? { kind: "value", keys: place.keys } : place, wit));
    }
    classes.push(...directShapeClasses(shapes, declaration.manifest, wit));
    for (const unit of touched) classes.push(unit.classAt(wit, bodyDead !== undefined));
    return { ...keyOf([site.id, bodyDead?.path ?? null], site.condition, classes), dead: region.dead, reads, roots, carved: [...carved.values()], splitsOnUnread };
  };

  // --- Relation sub-verdicts -------------------------------------------------
  // A relation key's value comparisons are judged up to their boundaries
  // (`comparison-boundaries.ts`). Each boundary a comparison's value meets is a
  // node of the reach fixpoint above, its sub-verdict the value there — as the
  // holder prepared everything above it — judged against one class through the
  // focused schema; a carve among them is read by its class, which the key's
  // text and condition gain. A key's findings are its comparisons phrased
  // again over the verdict its sub-verdicts resolve, once per cell of the
  // classes that phrasing reads (`splitByReads`), in written order.
  /** Interned texts of the values sub-verdicts judge at their positions. */
  const valueIds = new Map<string, number>();
  const relationRegion = (ordinal: number, data: unknown, at: Keys, preparation: BoundaryPreparation): string => {
    const text = textOf(valueAt(data, at));
    let id = valueIds.get(text);
    if (id === undefined) valueIds.set(text, (id = valueIds.size));
    return textOf([ordinal, id, preparation]);
  };
  /** `data` with what is at `at` replaced by `value`, where both are. */
  const withValueAt = (data: unknown, at: Keys, value: unknown): unknown => {
    if (value === undefined) return data;
    if (at.length === 0) return value;
    if (data === null || typeof data !== "object") return data;
    const [head, ...rest] = at;
    const copy = (Array.isArray(data) ? [...data] : { ...data }) as Record<string | number, unknown>;
    copy[head!] = withValueAt(copy[head!], rest, value);
    return copy;
  };
  /** The node a boundary `value` meets is, at `at` — its value as `prepared`
   *  holds it above and as `written` holds it there. */
  const relationNode = (boundary: MetBoundary, ordinal: number, prepared: unknown, written: unknown, preparation: BoundaryPreparation, domain: Condition): SubNode => {
    // The value as the validator holds it on reaching the boundary: as written,
    // with what the holder filled there before.
    const here = valueAt(written, boundary.at);
    const data = withValueAt(prepared, boundary.at, boundary.reached ? withFill(here, boundary.reached.prefill) : here);
    return {
      kind: boundary.carve ? "carve" : "member",
      ref: boundary.ref,
      id: boundary.id,
      at: boundary.at,
      region: relationRegion(ordinal, data, boundary.at, preparation),
      domain,
      value: { ordinal, data, preparation },
    };
  };
  /** The nodes a finished comparison's boundaries are, each with whether its
   *  findings pass through the comparison's judgement. */
  const leafNodes = (site: RelationSite, leaf: BoundaryLeaf): { node: SubNode; passed: boolean; reading?: FillReading }[] => {
    if (leaf.kind === "schema") {
      return deferredPairsOf(leaf.judgement).map((pair) => ({ node: pairNode(pair, leaf.ordinal, leaf.reading, site.condition), passed: true }));
    }
    if (leaf.verdict.verdict !== "accepts" && leaf.verdict.verdict !== "refuses") return [];
    const passed = new Set(leaf.passed);
    return leaf.boundaries.map((boundary) => {
      const node = relationNode(boundary, leaf.ordinal, leaf.prepared, leaf.written, leaf.preparation, site.condition);
      return {
        node,
        passed: !boundary.carve || passed.has(carvePlaceText(node)),
        ...(boundary.reached ? { reading: boundary.reached.reading } : {}),
      };
    });
  };
  /** A side of a deferred pair, as text. */
  const pairSideText = (side: PairSide): unknown =>
    side.named ? ["named", side.target, side.pointer] : ["node", side.side.at, internedValue(side.side.node), internedValue(side.side.root)];
  const internedValue = (value: unknown): number => {
    const text = textOf(value);
    let id = valueIds.get(text);
    if (id === undefined) valueIds.set(text, (id = valueIds.size));
    return id;
  };
  /** The node a deferred pair of a schema comparison is. */
  const pairNode = (pair: DeferredPair, ordinal: number, reading: PairReading, domain: Condition): SubNode => ({
    kind: "member",
    ref: "",
    id: "",
    at: [],
    region: textOf(["pair", ordinal, pairSideText(pair.source), pairSideText(pair.target), pair.path, pair.beneathTypeArgument, pair.fillsDefaults]),
    domain,
    pair: { ordinal, pair, reading },
  });
  const relationHosts = new Map<string, SubHost>();
  const relationHost = (site: RelationSite): SubHost => {
    let host = relationHosts.get(site.id);
    if (host) return host;
    /** The boundaries beneath each node, per class and fills written. */
    const discovered = new Map<string, FoundBoundaries>();
    host = {
      id: `relation\0${site.id}`,
      what: `relation site ${site.id}`,
      within: site.declaration.manifest,
      inner: (node, witness, own, coverage, fills) => {
        const memo = JSON.stringify([nodeText(node), own.index, fillsText(fills)]);
        const known = discovered.get(memo);
        if (known) return known;
        const value = node.value!;
        const found = input.judgeRelationSubVerdict({
          site,
          key: memo,
          witness,
          coverage,
          shape: node.id,
          index: own.index,
          ref: node.ref,
          at: node.at,
          value: value.data,
          preparation: value.preparation,
          carves: [],
          textParts: 0,
          ...(fills.size > 0 ? { fills } : {}),
          discover: true,
        });
        const inner = found.boundaries.map((boundary) => ({
          node: relationNode(boundary, value.ordinal, found.prepared, value.data, value.preparation, node.domain),
          ...(boundary.reached ? { reading: boundary.reached.reading } : {}),
        }));
        const out = { inner, beyond: [] };
        discovered.set(memo, out);
        return out;
      },
      judge: (node, witness, own, coverage, reads, key, textParts, fills) => {
        const value = node.value!;
        const found = input.judgeRelationSubVerdict({
          site,
          key,
          witness,
          coverage,
          shape: node.id,
          index: own.index,
          ref: node.ref,
          at: node.at,
          value: value.data,
          preparation: value.preparation,
          carves: reads,
          textParts,
          ...(fills.size > 0 ? { fills } : {}),
        });
        // A sub-verdict validates the value its holder validated finished,
        // its depth whole: what is too deep beneath is too deep there.
        if (found.unfinished) {
          throw new Error(`internal: a sub-verdict beneath relation site ${site.id} did not finish where the comparison holding it did.`);
        }
        return {
          diagnostics: [],
          ...(found.entry ? { entry: found.entry } : {}),
          fill: found.fill,
          passed: found.passed,
          ...(found.summary ? { summary: found.summary } : {}),
          textReads: found.textReads,
        };
      },
      comparePair: (node, witness, coverage, held, indices, key) =>
        input.judgeRelationPairSubVerdict({ site, key, witness, coverage, pair: node.pair!.pair, reading: node.pair!.reading, held, indices }),
      pairsBeneath: (node, compat) => deferredPairsOf(compat).map((pair) => pairNode(pair, node.pair!.ordinal, node.pair!.reading, node.domain)),
    };
    relationHosts.set(site.id, host);
    return host;
  };
  /** A relation key's judgement at `wit`: its comparisons judged up to their
   *  boundaries, each carve they meet read by its class there — what the
   *  key's text and condition gain — and what it was judged with. */
  const relationJudgedAt = (site: RelationSite, wit: World, found: ReturnType<typeof relationKeyAt>, dead: DeadBranch | undefined) => {
    const host = relationHost(site);
    const request: RelationKeyRequest = {
      site,
      key: found.text,
      witness: wit,
      coverage: found.coverage,
      reads: found.reads,
      roots: found.roots,
      carved: found.carved,
      celFactsAt: (id) => celFactsAt(id, wit, dead, site.declaration),
    };
    let classes: ReadClass[] = [];
    let carves = new Map<number, OwnCarveRead[]>();
    let fills = new Map<number, Map<string, Map<string, BoundaryFill>>>();
    // The carves a judgement meets and the fills of the boundaries it reaches
    // decide what it reads; it is judged again until it meets those it was
    // given, each boundary's fill written where the validator reaches it.
    for (let round = 0; ; round++) {
      const text = classes.length === 0 ? found.text : textOf([found.text, classes.map((each) => each.text)]);
      const given = { key: text, ...(carves.size > 0 ? { carves } : {}), ...(fills.size > 0 ? { fills } : {}) };
      const verdict = input.judgeRelationKey({ ...request, ...given });
      const met: ReadClass[] = verdict.beyond ? [wholeClass(verdict.beyond, wit)] : [];
      // Its own declaration held whole answers what any expression of it was typed as.
      if (verdict.beyond?.includes(site.declaration)) met.push(...factsClassesIn(site.declaration, wit, dead, () => true, () => true));
      const reads = new Map<number, OwnCarveRead[]>();
      const written = new Map<number, Map<string, Map<string, BoundaryFill>>>();
      let boundaries = 0;
      if (input.namedShapes) {
        for (const leaf of verdict.leaves) {
          const nodes = leafNodes(site, leaf);
          boundaries += nodes.length;
          for (const { node } of nodes) {
            if (node.kind !== "carve") continue;
            const carve = carveClassAt(host, node, wit, found.coverage);
            met.push(carve.class);
            if (carve.read) reads.set(leaf.ordinal, [...(reads.get(leaf.ordinal) ?? []), carve.read]);
          }
          const filled = fillsAt(host, nodes, wit, found.coverage);
          met.push(...filled.classes);
          if (filled.fills.size > 0) written.set(leaf.ordinal, filled.fills);
        }
      }
      if (textOf(met.map((each) => each.text)) === textOf(classes.map((each) => each.text))) {
        if (observingKeyCosts()) {
          const filled = [...fills.values()].reduce((sum, each) => sum + [...each.values()].reduce((n, places) => n + places.size, 0), 0);
          reportKeyCost({ kind: "relation-passes", site: site.id, passes: round + 1, filled });
        }
        const condition = classes.reduce((held, each) => space.and(held, each.condition), found.condition);
        return { text, condition, verdict, request: { ...request, ...given } };
      }
      if (round > verdict.leaves.length + boundaries + (verdict.beyond ? 1 : 0)) throw new Error(`internal: the schema carves and fills relation site ${site.id} reads do not settle.`);
      classes = met;
      carves = reads;
      fills = written;
    }
  };
  type RelationJudged = { key: OwnSolvedKey; witness: World; coverage: KeyCoverage; judged: ReturnType<typeof relationJudgedAt> };
  /** The sub-verdict among `results` `read` holds, read as finely as the key's
   *  phrasing needs: sub-verdicts phrasing alike and reaching the same nodes
   *  are read as one, so the key splits on what they say, never on the classes
   *  saying it. */
  const renderedResult = (results: readonly SubResult[], read: WorldReader<Condition>): SubResult | undefined => {
    if (results.some((each) => each.textReads.length > 0 || each.compat)) return results.find((each) => read.holds(each.condition));
    const groups = new Map<string, { condition: Condition; result: SubResult }>();
    for (const result of results) {
      const text = textOf([result.entry ?? null, result.inner.map((each) => [nodeText(each.node), each.passed])]);
      const group = groups.get(text);
      if (group) group.condition = space.or(group.condition, result.condition);
      else groups.set(text, { condition: result.condition, result });
    }
    if (groups.size === 1) return results[0];
    for (const group of groups.values()) if (read.holds(group.condition)) return group.result;
    return undefined;
  };
  /** Each key of `site` phrased over the sub-verdicts beneath its boundaries,
   *  every node judged once per class where some key reaches it. */
  const judgeRelationSubVerdicts = (site: RelationSite, judged: readonly RelationJudged[]): void => {
    const host = relationHost(site);
    const reached: Reached = new Map();
    const roots: { node: SubNode; condition: Condition; coverage: KeyCoverage }[] = [];
    for (const { key, coverage, judged: found } of judged) {
      if (key.dead || key.bodyDead) continue;
      for (const leaf of found.verdict.leaves) for (const { node, passed } of leafNodes(site, leaf)) if (passed) roots.push({ node, condition: key.condition, coverage });
    }
    if (input.namedShapes) reachSubVerdicts(host, reached, roots);
    /** Whether a sub-verdict leaves its holder's verdict as it is. */
    const trivial = (result: SubResult) =>
      (!result.entry || (!result.entry.refuses && result.entry.filled.length === 0)) &&
      (!result.compat || (result.compat.conflicts.length === 0 && result.compat.unions.length === 0));
    for (const { key, witness, coverage, judged: found } of judged) {
      const branch = key.bodyDead;
      const kept = (diagnostics: readonly AnalysisDiagnostic[]) =>
        branch ? diagnostics.filter((d) => underPath((d.data as { path?: unknown } | undefined)?.path, branch.path)) : diagnostics;
      // A key in a branch no configuration takes reads its sub-verdicts at its
      // own witness, as that branch's run would.
      const atWitness = key.dead || branch ? new Map<string, SubResult>() : undefined;
      const resultsOf = (node: SubNode): readonly SubResult[] | undefined => {
        const text = nodeText(node);
        if (!atWitness) return reached.get(text)?.results;
        const result = atWitness.get(text);
        return result ? [result] : undefined;
      };
      /** Whether nothing beneath `node` changes a verdict. */
      const quietMemo = new Map<string, boolean>();
      const quiet = (node: SubNode): boolean => {
        const text = nodeText(node);
        const known = quietMemo.get(text);
        if (known !== undefined) return known;
        quietMemo.set(text, true);
        const results = resultsOf(node);
        const out = !!results && results.every((result) => trivial(result) && result.inner.every((each) => !each.passed || quiet(each.node)));
        quietMemo.set(text, out);
        return out;
      };
      if (atWitness) {
        const nodes = found.verdict.leaves.flatMap((leaf) => leafNodes(site, leaf).flatMap(({ node, passed }) => (passed ? [node] : [])));
        for (const [text, result] of subVerdictsAtWitness(host, nodes, witness, coverage)) atWitness.set(text, result);
      }
      const loud = found.verdict.leaves.some(
        (leaf) =>
          (leaf.kind === "value" ? leaf.textReads.length > 0 : leaf.judgement.unions.length > 0) ||
          leafNodes(site, leaf).some(({ node, passed }) => passed && !quiet(node)),
      );
      if (!loud) {
        key.verdict = { diagnostics: kept(found.verdict.diagnostics), origins: [] };
        continue;
      }
      /** The key phrased over what `read` holds of its sub-verdicts, and every
       *  node a comparison it judged anew meets that no key reached. */
      const render = (read: WorldReader<Condition>) => {
        const missing: SubNode[] = [];
        const texts: { reads: readonly CarveTextReading[]; inner: readonly { node: SubNode }[] }[] = [];
        /** The sub-verdict of `node` `read` holds; none where nothing beneath
         *  it changes a verdict, or no key reached it yet. */
        const resultAt = (node: SubNode): SubResult | undefined => {
          const results = resultsOf(node);
          if (!results) {
            missing.push(node);
            return undefined;
          }
          if (quiet(node)) return undefined;
          const result = atWitness ? results[0] : renderedResult(results, read);
          if (!result) throw new Error(`internal: no sub-verdict beneath relation site ${site.id} holds where its holder reads it.`);
          return result;
        };
        const resolved = (leaf: BoundaryLeaf): LeafResolution => {
          if (leaf.kind === "schema") {
            return {
              conflicts: resolvedConflicts(leaf.judgement, (pair) => resultAt(pairNode(pair, leaf.ordinal, leaf.reading, site.condition))?.compat),
            };
          }
          const out: SubVerdictEntry[] = [];
          const visit = (node: SubNode): void => {
            const result = resultAt(node);
            if (!result) return;
            if (!trivial(result)) out.push(result.entry!);
            if (result.textReads.length > 0) texts.push({ reads: result.textReads, inner: result.inner });
            for (const each of result.inner) if (each.passed) visit(each.node);
          };
          const nodes = leafNodes(site, leaf);
          if (leaf.textReads.length > 0) texts.push({ reads: leaf.textReads, inner: nodes });
          for (const { node, passed } of nodes) if (passed) visit(node);
          return { entries: out };
        };
        const verdict = input.judgeRelationKey({ ...found.request, resolved });
        const diagnostics = verdict.diagnostics.map((diagnostic) => {
          let message = diagnostic.message;
          for (const { reads, inner } of texts) message = resolvedText(message, reads, carveResolver(host, inner, read, coverage, atWitness ? witness : undefined));
          return message === diagnostic.message ? diagnostic : { ...diagnostic, message };
        });
        return { diagnostics: kept(diagnostics), missing };
      };
      for (let round = 0; ; round++) {
        if (atWitness) {
          const { diagnostics, missing } = render(readAt(witness));
          if (missing.length === 0) {
            key.verdict = { diagnostics, origins: [] };
            break;
          }
          for (const [text, result] of subVerdictsAtWitness(host, missing, witness, coverage)) atWitness.set(text, result);
        } else {
          const cells = new Map<string, ReturnType<typeof render>>();
          const split = splitByReads(space, key.condition, (read) => {
            const rendered = render(read);
            const value = textOf([rendered.diagnostics, rendered.missing.map(nodeText)]);
            cells.set(value, rendered);
            return value;
          });
          const more = split.flatMap(({ condition, value }) => cells.get(value)!.missing.map((node) => ({ node, condition, coverage })));
          if (more.length === 0) {
            const parts = new Map<string, { diagnostic: AnalysisDiagnostic; condition: Condition }>();
            for (const { condition, value } of split) {
              for (const diagnostic of cells.get(value)!.diagnostics) {
                const text = textOf(diagnostic);
                const known = parts.get(text);
                if (known) known.condition = space.or(known.condition, condition);
                else parts.set(text, { diagnostic, condition });
              }
            }
            key.parts = [...parts.values()];
            key.verdict = { diagnostics: key.parts.map((part) => part.diagnostic), origins: [] };
            break;
          }
          reachSubVerdicts(host, reached, more);
          quietMemo.clear();
        }
        if (round > 64) throw new Error(`internal: the comparisons of relation site ${site.id} do not settle under their sub-verdicts.`);
      }
    }
  };

  /** Every lifted template body's relation sites and their keys, in site order. */
  const bodyRelationKeys: { site: RelationSite; definition: ResourceManifest; keys: OwnSolvedKey[] }[] = [];
  const endRelationKeys = startAnalysisStage("relationKeys");
  // Where nothing varies every relation site outside a lifted body holds the
  // empty key, judged in its declaration whole.
  const emptyRelation =
    emptyWitness && input.judgeEmptyRelationKey
      ? (() => {
          const held = [...relationSites.values()].filter((site) => !bodyRelation.has(site.id) && emptyKeyHolds(site.declaration, site.condition));
          if (held.length > 0 && observingKeyCosts()) reportKeyCost({ kind: "key-text", text: EMPTY_KEY_SITE });
          return held.length === 0
            ? undefined
            : input.judgeEmptyRelationKey({
                sites: held,
                witness: emptyWitness,
                celFactsAt: (id, declaration) => celFactsAt(id, emptyWitness, undefined, declaration),
              });
        })()
      : undefined;
  const bodyAnchorTexts = new WeakMap<readonly Keys[], ReadonlySet<string>>();
  /** Whether a lifted body holds the anchor of `site` at the witness; where it
   *  does not, what its unit holds there says so wherever it is the same. */
  const absentAt = (site: RelationSite, witness: World): Condition | undefined => {
    const body = bodyRelation.get(site.id);
    if (!body) return undefined;
    const anchors = input.bodyAnchorsAt(site.group, site.declaration, witness);
    let texts = bodyAnchorTexts.get(anchors);
    if (!texts) bodyAnchorTexts.set(anchors, (texts = new Set(anchors.map((keys) => pathText(keys)))));
    if (texts.has(pathText(site.unionKeys))) return undefined;
    const units = body.unit ? [body.unit] : body.units;
    const absent = units.reduce((held, unit) => space.and(held, unit.classAt(witness, witness.bodyForcing !== undefined).condition), TRUE);
    if (!space.holds(absent, witness.assignment)) throw new Error(`internal: the absence of relation site ${site.id} does not hold where it was read.`);
    return absent;
  };
  /** Where `declaration` is what it is at the witness — outside a lifted body,
   *  which each site reads unit by unit; none where its normalization differs
   *  between configurations holding it so. */
  const wholeHeld = new Map<ConditionedDeclaration, Map<string, Condition | undefined>>();
  const wholeAt = (declaration: ConditionedDeclaration, witness: World): Condition | undefined => {
    let byWorld = wholeHeld.get(declaration);
    if (!byWorld) wholeHeld.set(declaration, (byWorld = new Map()));
    const text = worldText(witness);
    if (!byWorld.has(text)) {
      const fixed = !input.holdsCutPoint?.(declaration) && (viewSites.has(declaration) || !input.bodyUnits.has(declaration.manifest));
      byWorld.set(text, fixed ? wholeClass([declaration], witness).condition : undefined);
    }
    return byWorld.get(text);
  };
  /** What a relation site's verdicts judged together leave to its own keys. */
  interface SettledTogether {
    readonly keys: OwnSolvedKey[];
    remaining: Condition;
  }
  /**
   * The keys of `sites` — of one declaration, or of one consumer's views —
   * another of them holds with, judged together: read at one witness and
   * holding in the same configurations, their declarations the same throughout
   * them, so what any of their classes covers is there what it is throughout
   * each. A key alone in where it holds is left to its own judgement, as is one
   * reading whole would split on what its reader leaves unread.
   */
  const settledTogether = (sites: readonly RelationSite[]): ReadonlyMap<RelationSite, SettledTogether> => {
    const out = new Map<RelationSite, SettledTogether>();
    const { judgeSharedRelationKey } = input;
    // A named shape some configuration varies is read in a layer of each key's own.
    if (!judgeSharedRelationKey || sites.length < 2 || anyShapeVaries()) return out;
    let open = sites.map((site) => {
      const settled: SettledTogether = { keys: [], remaining: space.and(site.condition, universe) };
      out.set(site, settled);
      return { site, settled };
    });
    while ((open = open.filter(({ settled }) => settled.remaining !== FALSE)).length > 1) {
      const alike = new Map<string, { site: RelationSite; settled: SettledTogether; witness: World; found: ReturnType<typeof relationKeyAt> }[]>();
      const next: typeof open = [];
      for (const each of open) {
        const { site, settled } = each;
        const witness = World.key(space.firstAssignment(settled.remaining)!);
        const absent = absentAt(site, witness);
        if (absent !== undefined) {
          settled.remaining = space.and(settled.remaining, space.not(absent));
          next.push(each);
          continue;
        }
        const found = relationKeyAt(site, witness, undefined, undefined, true);
        if (found.splitsOnUnread) continue;
        const held = space.and(found.condition, universe);
        const known = settled.keys.find((key) => key.text === found.text);
        if (known) {
          known.condition = space.or(known.condition, held);
          settled.remaining = space.and(settled.remaining, space.not(held));
          next.push(each);
          continue;
        }
        const body = bodyRelation.has(site.id);
        const whole = body ? TRUE : wholeAt(site.declaration, witness);
        if (found.coverage.presence || whole === undefined || !space.implies(held, whole)) continue;
        const text = `${body}\0${worldText(witness)}\0${held}`;
        const list = alike.get(text);
        if (list) list.push({ site, settled, witness, found });
        else alike.set(text, [{ site, settled, witness, found }]);
      }
      for (const held of alike.values()) {
        if (held.length < 2) continue;
        const { witness } = held[0]!;
        const verdicts = judgeSharedRelationKey({
          sites: held.map(({ site, found }) => ({ site, reads: found.reads })),
          witness,
          coverage: joinedCoverage(held.map(({ found }) => found.coverage)),
          celFactsAt: (id, declaration) => celFactsAt(id, witness, undefined, declaration),
        });
        for (const { site, settled, found } of held) {
          const diagnostics = verdicts.get(site.id);
          if (!diagnostics) continue;
          const condition = space.and(found.condition, universe);
          settled.keys.push({ text: found.text, condition, verdict: { diagnostics, origins: [] } });
          settled.remaining = space.and(settled.remaining, space.not(condition));
          next.push({ site, settled });
        }
      }
      open = next;
    }
    return out;
  };
  // The sites judged together: a declaration's, or those of the views it consumes.
  const togetherOf = (site: RelationSite): object => sharedWith(site.declaration);
  const togetherSites = new Map<object, RelationSite[]>();
  if (!emptyRelation) {
    for (const site of relationSites.values()) {
      const together = togetherOf(site);
      const list = togetherSites.get(together);
      if (list) list.push(site);
      else togetherSites.set(together, [site]);
    }
  }
  const settled = new Map<RelationSite, SettledTogether>();
  // The census finds a declaration's sites one after another.
  let judging: ConditionedDeclaration | undefined;
  for (const site of relationSites.values()) {
    if (judging !== site.declaration) {
      if (judging) input.releaseRegions?.(judging);
      judging = site.declaration;
    }
    const group = togetherSites.get(togetherOf(site));
    if (group) {
      togetherSites.delete(togetherOf(site));
      for (const [each, held] of settledTogether(group)) settled.set(each, held);
    }
    const together = settled.get(site);
    settled.delete(site);
    const keys: OwnSolvedKey[] = together?.keys ?? [];
    ownSolved.set(site.id, keys);
    const body = bodyRelation.get(site.id);
    if (body) bodyRelationKeys.push({ site, definition: site.declaration.manifest, keys });
    const pending: (RelationJudged & { reads: RelationReads })[] = [];
    /** Each key's judgement up to its carves, by the key's text before them. */
    const holders = new Map<string, ReturnType<typeof relationJudgedAt>>();
    const judgedAt = (witness: World, found: ReturnType<typeof relationKeyAt>, dead?: DeadBranch) => {
      if (dead) return relationJudgedAt(site, witness, found, dead);
      const known = holders.get(found.text);
      // A key with no carve is judged once; one reading carves reads each by
      // its class at the witness.
      if (known && known.text === found.text) return { ...known, condition: found.condition };
      const judged = relationJudgedAt(site, witness, found, undefined);
      holders.set(found.text, judged);
      return judged;
    };
    const rootPath = relationSitePath(site);
    const emptyVerdict = emptyRelation?.get(site.id);
    if (emptyVerdict) {
      keys.push({ text: EMPTY_KEY_SITE, condition: space.and(site.condition, universe), verdict: { diagnostics: emptyVerdict, origins: [] } });
    } else if (space.and(site.condition, universe) !== FALSE) {
      const open = together ? together.remaining : space.and(site.condition, universe);
      let remaining = open;
      while (remaining !== FALSE) {
        const witness: World = World.key(space.firstAssignment(remaining)!);
        const absent = absentAt(site, witness);
        if (absent !== undefined) {
          remaining = space.and(remaining, space.not(absent));
          continue;
        }
        const found = relationKeyAt(site, witness);
        const judged = judgedAt(witness, found);
        // Read narrower than the keys judged together, it may hold where one of them does.
        const condition = space.and(judged.condition, open);
        if (!space.holds(condition, witness.assignment)) {
          throw new Error(`internal: the key of relation site ${site.id} does not hold where it was read.`);
        }
        const known = keys.find((key) => !key.dead && !key.bodyDead && key.text === judged.text);
        if (known) known.condition = space.or(known.condition, condition);
        else {
          const key: OwnSolvedKey = { text: judged.text, condition, verdict: { diagnostics: [], origins: [] } };
          keys.push(key);
          pending.push({ key, witness, coverage: found.coverage, reads: found.reads, judged });
        }
        remaining = space.and(remaining, space.not(condition));
      }
      // A branch of its body no value the definition can be given takes,
      // holding the anchor: read with the body decided at the branch's
      // baseline, the branch forced, in every configuration kept.
      const written = pathText(site.unionKeys);
      const under = (path: string) => written === path || written.startsWith(`${path}.`) || written.startsWith(`${path}[`);
      for (const branch of body?.unit?.dead ?? []) {
        if (!under(branch.path)) continue;
        let rest = space.and(site.condition, universe);
        while (rest !== FALSE) {
          const witness: World = branch.world.asBody(space.firstAssignment(rest)!);
          const absent = absentAt(site, witness);
          if (absent !== undefined) {
            rest = FALSE;
            continue;
          }
          const found = relationKeyAt(site, witness, undefined, branch);
          const judged = judgedAt(witness, found);
          const condition = space.and(judged.condition, universe);
          if (!space.holds(condition, witness.assignment)) {
            throw new Error(`internal: the key of relation site ${site.id} does not hold where it was read.`);
          }
          const known = keys.find((key) => key.bodyDead === branch && key.text === judged.text);
          if (known) known.condition = space.or(known.condition, condition);
          else {
            const key: OwnSolvedKey = { text: judged.text, condition, verdict: { diagnostics: [], origins: [] }, bodyDead: branch };
            keys.push(key);
            pending.push({ key, witness, coverage: found.coverage, reads: found.reads, judged });
          }
          rest = space.and(rest, space.not(condition));
        }
      }
    }
    // Each branch no configuration takes whose reach the site is in: one key,
    // at the witness its run reads.
    for (const branch of body ? [] : deadBranchesOf(site.declaration)) {
      const witness = deadWitness(branch);
      if (!taken(site.condition, rootPath, witness)) continue;
      const found = relationKeyAt(site, witness, branch);
      if (!inReach(rootPath, found.dead, branch)) continue;
      const judged = judgedAt(witness, found, branch);
      const key: OwnSolvedKey = { text: judged.text, condition: FALSE, verdict: { diagnostics: [], origins: [] }, dead: branch };
      keys.push(key);
      pending.push({ key, witness, coverage: found.coverage, reads: found.reads, judged });
      let reach = relationReach.get(branch);
      if (!reach) relationReach.set(branch, (reach = new Set()));
      reach.add(site.id);
    }
    for (const { key, witness, coverage, reads } of pending) {
      reportPresence(
        "relation",
        site.id,
        site.declaration,
        site.unionKeys,
        witness,
        reads.places.length + (reads.steps?.length ?? 0),
        coverage,
        key,
        !viewSites.has(site.declaration) && input.bodyUnits.has(site.declaration.manifest),
      );
    }
    judgeRelationSubVerdicts(site, pending);
  }
  endRelationKeys();
  // A union site by its declaration and place, for what the text checks read.
  const sitesAtPlace = new Map<ConditionedDeclaration, Map<string, UnionSite[]>>();
  for (const site of sites) {
    let byPlace = sitesAtPlace.get(site.declaration);
    if (!byPlace) sitesAtPlace.set(site.declaration, (byPlace = new Map()));
    const place = JSON.stringify(site.unionKeys);
    byPlace.set(place, [...(byPlace.get(place) ?? []), site]);
  }
  /** Where every key of `list` gives what `key` gives. */
  const sameFactsAs = (list: readonly SolvedKey[], key: SolvedKey): Condition => {
    if (key.dead || key.wholeCare) return TRUE;
    let held = FALSE;
    for (const other of list) {
      if (!other.dead && !other.wholeCare && factsTextOf(other) === factsTextOf(key)) {
        held = space.or(held, other.condition);
      }
    }
    return held;
  };
  const factsAt: CelSiteSolution["factsAt"] = (at, wit) => {
    // A template body's site as the witness decides the body: holding wherever
    // its keys give the same facts.
    if ("body" in at && !wit.forcing) {
      const key = bodyKeyAtWitness(at.body, wit);
      if (!key) return undefined;
      const site = (bodySitesById.get(at.body) ?? []).find((s) => bodyKeysOf.get(s)!.includes(key))!;
      let held = FALSE;
      for (const other of bodyKeysOf.get(site)!) if (factsTextOf(other) === factsTextOf(key)) held = space.or(held, other.condition);
      return { facts: key.verdict.facts, condition: held };
    }
    if ("body" in at) {
      // Read where a branch no configuration takes reads it: whole-care keys,
      // whose facts are read alone.
      const keys = keysAt(at.body, wit.assignment, forcedBranchOf(wit));
      if (keys.length === 0) return undefined;
      return { facts: keys.flatMap((key) => key.verdict.facts), condition: TRUE };
    }
    const own = sitesAtPlace.get(at.declaration)?.get(JSON.stringify(at.unionKeys));
    if (!own) return undefined;
    const facts: CelOccurrenceFacts[] = [];
    let condition = TRUE;
    for (const site of own) {
      const key = keyAtWitness(site, wit);
      if (!key) continue;
      facts.push(...key.verdict.facts);
      condition = space.and(condition, sameFactsAs(siteKeys.get(site) ?? [], key));
    }
    return facts.length > 0 ? { facts, condition } : undefined;
  };

  /** Whether some configuration an analysis narrowed to others leaves out
   *  places the resource of `site`. */
  const placedBeyond = (site: UnionSite): boolean => {
    let rest = space.and(site.condition, space.not(universe));
    while (rest !== FALSE) {
      const witness = World.leftOut(space.firstAssignment(rest)!);
      const key = leftOutKeyOf(site, witness);
      if (key && !key.verdict.unplaced) return true;
      rest = space.and(rest, space.not(keyAt(site, witness).condition));
    }
    return false;
  };

  /** Every key's findings, each once, where it holds. */
  let emitted: readonly KeyEmission[] | undefined;
  const emitKeys = (): KeyEmission[] => {
    const out: KeyEmission[] = [];
    // The written places some configuration places the resource of: what a
    // configuration placing it nowhere refuses there is no fault of it.
    const placedSomewhere = new Set<string>();
    const unplaced: UnionSite[] = [];
    for (const site of sites) {
      const live = site.dead ? [] : (siteKeys.get(site) ?? []).filter((key) => !key.dead && !key.wholeCare);
      if (live.some((key) => !key.verdict.unplaced)) placedSomewhere.add(site.id);
      else if (live.length > 0) unplaced.push(site);
    }
    for (const site of unplaced) if (!placedSomewhere.has(site.id) && placedBeyond(site)) placedSomewhere.add(site.id);
    for (const site of sites) {
      const foundBy = ({ verdict }: SolvedKey): readonly AnalysisDiagnostic[] =>
        verdict.unplaced && !placedSomewhere.has(site.id) ? [...verdict.diagnostics, ...verdict.unplaced] : verdict.diagnostics;
      for (const key of siteKeys.get(site) ?? []) {
        if (key.wholeCare) continue;
        if (site.dead) {
          if (key.dead !== site.dead.branch) continue;
          for (const diagnostic of foundBy(key)) out.push({ diagnostic, condition: FALSE, dead: key.dead, family: "cel" });
        } else if (!key.dead) {
          for (const diagnostic of foundBy(key)) out.push({ diagnostic, condition: key.condition, family: "cel" });
        }
      }
    }
    const ownDead = new Map<string, DeadBranch[]>();
    for (const [dead, ids] of ownReach) for (const id of ids) ownDead.set(id, [...(ownDead.get(id) ?? []), dead]);
    for (const [origin, own] of ownByOrigin) {
      for (const site of own) {
        if (site.unit) continue;
        const keys = ownSolved.get(site.id) ?? [];
        for (const key of keys) {
          if (key.dead || key.bodyDead) continue;
          for (const found of key.verdict.diagnostics) {
            if ((found.data as { ownOrigin?: string }).ownOrigin !== origin) continue;
            for (const { diagnostic, condition } of key.textSplit?.(found, key.condition) ?? [{ diagnostic: found, condition: key.condition }]) {
              out.push({ diagnostic, condition, family: "own", origin });
            }
          }
        }
      }
    }
    for (const { diagnostic, condition, origin } of ownSubEmissions) out.push({ diagnostic, condition, family: "own", origin });
    for (const [id, branches] of ownDead) {
      for (const dead of branches) {
        const key = ownSolved.get(id)?.find((k) => k.dead === dead);
        if (!key) throw new Error(`internal: the own-check site ${id} in the reach of a branch no configuration takes holds no key there.`);
        for (const diagnostic of key.verdict.diagnostics) {
          const origin = (diagnostic.data as { ownOrigin?: string }).ownOrigin;
          if (origin !== undefined) out.push({ diagnostic, condition: FALSE, dead, family: "own", origin });
        }
      }
    }
    const inBody = new Set(bodyRelationKeys.map((entry) => entry.site.id));
    const inView = new Set<string>();
    /** The instance set of forward views each view relation site is in. */
    const setOf = new Map<string, string>();
    for (const [set, sites] of viewRelationSites) {
      for (const site of sites) {
        if (inView.has(site.id)) throw new Error(`internal: the relation site ${site.id} belongs to two instance sets of forward views.`);
        inView.add(site.id);
        setOf.set(site.id, set);
      }
    }
    /** Where each instance set's verdicts are emitted, by site. */
    const setEmissions = new Map<string, Map<string, Condition>>();
    const emittedInSet = (site: RelationSite, key: object, condition: Condition): void => {
      const set = setOf.get(site.id);
      if (set === undefined) return;
      if (viewSetCounts) {
        const counted = viewSetCounts.get(set) ?? { emissions: 0, keys: new Set<object>() };
        counted.emissions++;
        counted.keys.add(key);
        viewSetCounts.set(set, counted);
      }
      if (condition === FALSE) return;
      const anchors = setEmissions.get(set) ?? new Map<string, Condition>();
      setEmissions.set(set, anchors);
      const before = anchors.get(site.id) ?? FALSE;
      if (space.and(before, condition) !== FALSE) {
        throw new Error(`internal: two relation verdicts of the site ${site.id}, in the forward-view instance set ${set}, are emitted under overlapping conditions.`);
      }
      anchors.set(site.id, space.or(before, condition));
    };
    const relationDead = new Map<string, DeadBranch[]>();
    for (const [dead, ids] of relationReach) for (const id of ids) relationDead.set(id, [...(relationDead.get(id) ?? []), dead]);
    for (const site of relationSites.values()) {
      if (inBody.has(site.id)) continue;
      const moved = inView.has(site.id) ? ({ moved: true } as const) : {};
      const keys = ownSolved.get(site.id) ?? [];
      for (const key of keys) {
        if (key.dead || key.bodyDead) continue;
        const condition = space.and(key.condition, site.condition);
        if (condition === FALSE) continue;
        emittedInSet(site, key, condition);
        for (const part of key.parts ?? key.verdict.diagnostics.map((diagnostic) => ({ diagnostic, condition: key.condition }))) {
          const held = space.and(part.condition, site.condition);
          if (held !== FALSE) out.push({ diagnostic: part.diagnostic, condition: held, family: "relation", ...moved });
        }
      }
      for (const dead of relationDead.get(site.id) ?? []) {
        const key = keys.find((k) => k.dead === dead);
        if (!key) throw new Error(`internal: the relation site ${site.id} in the reach of a branch no configuration takes holds no key there.`);
        emittedInSet(site, key, FALSE);
        for (const diagnostic of key.verdict.diagnostics) out.push({ diagnostic, condition: FALSE, dead, family: "relation", ...moved });
      }
    }
    return out;
  };

  return {
    factsAt,
    keys: solved,
    isBodySite: (site) => body.has(site),
    bodyKeys: input.bodySites.map((site) => ({ site, keys: bodyKeysOf.get(site)! })),
    emissions: () => (emitted ??= emitKeys()),
    ownKeys: ownSolved,
    relationSites,
    bodyRelationKeys,
    bodyOwnKeys: bodyOwn,
    emptyWitness,
  };
}

/** What tells a view's sites from every other view's: its name, and where two
 *  views of the union share one (under disjoint conditions), its place among
 *  them. */
export function viewSiteNameOf(union: ConditionedExpansion, view: ConditionedView): string {
  const name = String(view.manifest.metadata?.name);
  const shared = union.views.filter((other) => String(other.manifest.metadata?.name) === name).length;
  return shared === 1 ? name : `${name}@${union.views.indexOf(view)}`;
}

/** What tells a view's anchors apart: where each stands in the union, and —
 *  where one place holds different content under different options — the
 *  options it is taken under. */
export function viewAnchorText(place: { readonly unionKeys: Keys; readonly options: readonly AlternativeOption[] }): string {
  return `${pathText(place.unionKeys)}${place.options.length === 0 ? "" : `#${place.options.map((option) => String(option.condition)).join(",")}`}`;
}

/** The declarations some configuration holds. */
function liveDeclarations(union: ConditionedExpansion): readonly ConditionedDeclaration[] {
  return union.declarations.filter((declaration) => !declaration.unreachable);
}


/** Whether a site's verdict may turn on whether any declaration reports
 *  observed state: a site typed through the observed-state context — a kind
 *  document's, or a module document's `imports:` entry's — and one reading
 *  observed state, which a startup field refuses only then. */
function readsObservedStateGate(
  declaration: ResourceManifest,
  keys: Keys,
  chains: readonly (readonly string[])[],
): boolean {
  if (isKindDocument(declaration)) return true;
  if (isModuleKind(declaration.kind as string | undefined) && keys[0] === "imports") return true;
  return chains.some((chain) => observedStateRead(chain) !== undefined);
}

/** What `coverages` cover together. */
function joinedCoverage(coverages: readonly KeyCoverage[]): KeyCoverage {
  const joined = <T>(sets: readonly ReadonlySet<T>[]): Set<T> => new Set(sets.flatMap((each) => [...each]));
  const wholeReads = new Map<string, Set<WholeNameReader>>();
  const parts = new Map<ConditionedDeclaration, Map<string, Keys>>();
  for (const coverage of coverages) {
    for (const [name, readers] of coverage.wholeReads) wholeReads.set(name, new Set([...(wholeReads.get(name) ?? []), ...readers]));
    for (const [declaration, roots] of coverage.parts) {
      let held = parts.get(declaration);
      if (!held) parts.set(declaration, (held = new Map()));
      for (const keys of roots) held.set(keysText(keys), keys);
    }
  }
  const observed = coverages.find((coverage) => coverage.observed !== undefined)?.observed;
  const ways = joined(coverages.map((coverage) => coverage.ways ?? new Set<string>()));
  return {
    names: joined(coverages.map((coverage) => coverage.names)),
    wholeReads,
    named: joined(coverages.map((coverage) => coverage.named)),
    outcomes: joined(coverages.map((coverage) => coverage.outcomes)),
    parts: new Map([...parts].map(([declaration, held]) => [declaration, [...held.values()]])),
    referrers: joined(coverages.map((coverage) => coverage.referrers)),
    presence: coverages.some((coverage) => coverage.presence),
    ...(observed !== undefined ? { observed } : {}),
    ...(ways.size > 0 ? { ways } : {}),
  };
}

function valueAt(root: unknown, keys: ReadKeys): unknown {
  let node = root;
  for (const key of keys) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[key as string];
  }
  return node;
}

/** A referent's kind, as a read reporter reads it: the definition, the document
 *  declaring its projection, and the contracts it declares. */
function kindOfReferent(
  input: Pick<CelSiteSolveInput, "definitionOf" | "projectionDeclarerOf" | "kindContractOf">,
  declaration: Record<string, any>,
  within: ResourceManifest,
): Pick<Referent, "definition" | "projectionDeclarer" | "kindContractOf"> {
  const definition = input.definitionOf(declaration, within);
  return {
    definition,
    projectionDeclarer: input.projectionDeclarerOf(definition),
    kindContractOf: (direction) => input.kindContractOf(declaration, within, direction),
  };
}

/** {@link kindOfReferent} as `contractReads`' trailing arguments. */
function contractKindArgs(
  input: Pick<CelSiteSolveInput, "definitionOf" | "projectionDeclarerOf" | "kindContractOf">,
  declaration: Record<string, any>,
  within: ResourceManifest,
): [Record<string, any> | undefined, Record<string, any> | undefined] {
  const { definition, projectionDeclarer } = kindOfReferent(input, declaration, within);
  return [definition, projectionDeclarer];
}
