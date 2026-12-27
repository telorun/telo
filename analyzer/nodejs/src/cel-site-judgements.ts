/**
 * Every judgement of a CEL site, for whoever counts them: which site, under
 * which key.
 *
 * Browser-safe.
 */
import type { DocumentStage, OwnStage, RelationStage, UnionPassName } from "./analysis-families.js";
import type { Condition, ConditionSpace } from "./presence-condition.js";
import type { AnalysisDiagnostic } from "./types.js";

export interface CelSiteJudgement {
  /** The site judged, at a run judging sites; undefined elsewhere. */
  readonly site: string | undefined;
  readonly key: string | undefined;
}

let observer: ((judgement: CelSiteJudgement) => void) | undefined;

/** Observe every judgement until the returned function is called. */
export function observeCelSiteJudgements(listener: (judgement: CelSiteJudgement) => void): () => void {
  observer = listener;
  return () => {
    if (observer === listener) observer = undefined;
  };
}

export function reportCelSiteJudgement(judgement: CelSiteJudgement): void {
  observer?.(judgement);
}

/**
 * What one analysis pass over a manifest set is for: the whole analysis of a
 * set holding no choice — or the environment one key of a CEL site (`door`)
 * or of a declaration's own checks (`own`) is judged in, which is no analysis
 * of a configuration at all.
 */
export type AnalysisRunPurpose = "whole" | "door" | "own";

let runObserver: ((purpose: AnalysisRunPurpose) => void) | undefined;

/** Observe every analysis pass until the returned function is called. */
export function observeAnalysisRuns(listener: (purpose: AnalysisRunPurpose) => void): () => void {
  runObserver = listener;
  return () => {
    if (runObserver === listener) runObserver = undefined;
  };
}

export function reportAnalysisRun(purpose: AnalysisRunPurpose): void {
  runObserver?.(purpose);
}

/** A finding inside a lifted template body, as the analysis emits it: where
 *  it holds over the analysis's space (`live`), none for one found only in a
 *  branch no assignment takes. */
export interface BodyFindingReport {
  readonly diagnostic: AnalysisDiagnostic;
  readonly definition: object;
  readonly live?: Condition;
  readonly space: ConditionSpace;
}

let bodyFindingObserver: ((report: BodyFindingReport) => void) | undefined;

/** Observe every lifted template body's finding until the returned function
 *  is called. */
export function observeBodyFindings(listener: (report: BodyFindingReport) => void): () => void {
  bodyFindingObserver = listener;
  return () => {
    if (bodyFindingObserver === listener) bodyFindingObserver = undefined;
  };
}

export function reportBodyFinding(report: BodyFindingReport): void {
  bodyFindingObserver?.(report);
}

let bodyReadingObserver: ((definition: object) => void) | undefined;

/** Observe every template body read lifted, once per definition, until the
 *  returned function is called. */
export function observeBodyReadings(listener: (definition: object) => void): () => void {
  bodyReadingObserver = listener;
  return () => {
    if (bodyReadingObserver === listener) bodyReadingObserver = undefined;
  };
}

export function reportBodyReading(definition: object): void {
  bodyReadingObserver?.(definition);
}

/**
 * What building the environments of an analysis's keys costs, for whoever
 * measures it: a declaration normalized (whether no configuration varies it,
 * and the outcome of each reference it stamps), a scope resolved for a site,
 * a typed CEL environment built (by the content it is keyed on), and each
 * key's whole judgement timed.
 */
export type KeyCost =
  /** A declaration normalized: whether no configuration its key is judged for
   *  varies it, whether that key is one a kept configuration holds (no branch
   *  forced at its witness), and the outcome of each reference it stamps. */
  | {
      readonly kind: "normalization";
      readonly declaration: object;
      readonly invariant: boolean;
      readonly live: boolean;
      readonly outcomes: string;
    }
  | { readonly kind: "scope" }
  /** One reach of the boot walk read: an instance's declaration, or none. */
  | { readonly kind: "boot-visit"; readonly declaration: object | undefined }
  | { readonly kind: "typed-environment"; readonly content: string }
  /** A site's context derived: its named shapes inlined, its fragments lifted
   *  and its partial and nullable nodes marked, by the content it is keyed on. */
  | { readonly kind: "context-derivation"; readonly content: string }
  /** One key's environment built: whether its key is one a kept configuration
   *  holds, and how many declarations and forward views present at its
   *  witness the configurations it is judged for vary. */
  | { readonly kind: "varying"; readonly live: boolean; readonly declarations: number }
  /** A key's text derived from its classes — or the empty key's, once per
   *  family judging it — by the text. */
  | { readonly kind: "key-text"; readonly text: string }
  /** A region of a declaration normalized on its own, and the nodes it holds. */
  | { readonly kind: "region"; readonly declaration: object; readonly nodes: number }
  /** One reading of a pass over the union: a region it judged at a witness,
   *  for every configuration reading it alike. */
  | { readonly kind: "pass-reading"; readonly pass: "markReach" | "scopeMembers" | "zoneRequirements" | "zoneRegions" | "throwsCoverage" | "resourceInputs" | "optionalInputReferences" | "templateBody" | "referenceForms" | "needTable" | "texts" | "importHostPaths"; readonly declaration: object }
  /** One walk of a declaration for its throws sites: its driven slots, or its
   *  outcome lists (`throws-sites.ts`). */
  | { readonly kind: "site-walk"; readonly walk: "driven" | "outcomes"; readonly declaration: object }
  /** One catch list the throws stage judged in its own connectives, rather
   *  than off the catch ladder of the one configuration: the declaration
   *  writing it. */
  | { readonly kind: "conditioned-catch-list"; readonly declaration: object }
  /** A union pass's table built: the findings it lists, each held under its
   *  own condition. */
  | { readonly kind: "pass-table"; readonly pass: string; readonly entries: number }
  /** One view of a declaration the call graph over every configuration reads:
   *  one chain of its options. */
  | { readonly kind: "graph-reading"; readonly declaration: object }
  /** One element of a declaration holding a choice or a cut point entered in
   *  the call graph's condition overlay: a node, an edge or a view. */
  | { readonly kind: "graph-record"; readonly declaration: object }
  /** One side of a view's cut points the call graph reads the view on, and
   *  the nodes of the view it reads there. */
  | { readonly kind: "graph-side"; readonly declaration: object; readonly nodes: number }
  /** One graph build of the call graph over every configuration: a view's own,
   *  or one a layer of views shares, and the views it serves. */
  | { readonly kind: "graph-build"; readonly views: number }
  /** One key of a relation site judged, and the nodes of its declaration its
   *  environment holds: the anchor, the places it reads and what encloses
   *  them. */
  | { readonly kind: "relation"; readonly site: string; readonly nodes: number }
  /** One key of a CEL site or of a schema own-check site judged, and the nodes
   *  of declarations its environment normalized for it beside the shared
   *  layer. */
  | { readonly kind: "cel" | "schema"; readonly site: string; readonly nodes: number }
  /** One contribution key of a schema own-check site beneath a union site
   *  judged — what the site gives each branch of the unions above it — and
   *  the nodes its environment normalized. */
  | { readonly kind: "schema-contribution"; readonly site: string; readonly nodes: number }
  /** A schema own-check site's own extent where one of its keys is read,
   *  counted from the union as written: reported just before that key is
   *  judged. */
  | { readonly kind: "schema-extent"; readonly site: string; readonly nodes: number }
  /** A place a schema own-check key reads beyond its region that another
   *  site's region holds — a sibling site's or a carved sub-site's — or that
   *  holds a carved sub-site: reported before the key is judged. */
  | { readonly kind: "carve-read"; readonly site: string; readonly keys: readonly (string | number)[] }
  /** One key about to be judged: its site, the declaration, the union place
   *  (a template body's site has none) and the template variant it is judged
   *  in — for a template body's key, the way of deciding the body it is read
   *  at —
   *  its role — held by a kept configuration (`live`), a branch's no
   *  configuration takes (`dead`), or judged for the whole space where such a
   *  branch reads a site outside its reach (`whole-care`) — whether its site
   *  is absent at its witness, the places it reads beyond the site, and what
   *  its classes cover beyond the site's own region. */
  | {
      readonly kind: "key-presence";
      readonly family: "cel" | "schema" | "relation";
      readonly site: string;
      readonly declaration: object;
      readonly unionKeys: readonly (string | number)[] | undefined;
      readonly variant: number | string;
      readonly role: "live" | "dead" | "whole-care";
      readonly absent: boolean;
      readonly reads: number;
      readonly covered: number;
    }
  /** A CEL key read at a witness forcing a branch no configuration takes — a
   *  step read's producer, a carved step's fact, facts at a written place —
   *  its site, its key text and the role of the key answering. */
  | {
      readonly kind: "forced-read";
      readonly site: string;
      readonly text: string;
      readonly role: "live" | "dead" | "whole-care";
    }
  /** A declaration a key's judgement read that no class of the key covers,
   *  held whole beside it: what its classes should have foreseen. */
  | { readonly kind: "read-beyond"; readonly family: "cel" | "relation" | "own"; readonly site: string; readonly declaration: object }
  /** A CEL key's own extent at its witness, counted from the union as
   *  written: reported just before that key is judged. */
  | { readonly kind: "cel-extent"; readonly site: string; readonly nodes: number }
  /** A computed step's result typed in its own site's environment: `body` the
   *  step context it belongs to, `producer` where its value is written. */
  | { readonly kind: "step-result-probe"; readonly body: object; readonly producer: string }
  /** Which objects beneath one declaration the runs analyse as declarations
   *  of their own, settled for its own-check cut: the enumerations it took,
   *  and how long settling took. */
  | { readonly kind: "nested-places"; readonly enumerations: number; readonly milliseconds: number }
  /** One declaration's own-check sites cut, and how long cutting took. */
  | { readonly kind: "own-cut"; readonly milliseconds: number }
  /** One relation key's judgement settled: how often its holder was judged,
   *  and how many boundaries' fills it writes. */
  | { readonly kind: "relation-passes"; readonly site: string; readonly passes: number; readonly filled: number }
  /** One analysis pass over a manifest set, and how long it took. */
  | { readonly kind: "run"; readonly purpose: AnalysisRunPurpose; readonly milliseconds: number }
  /** One sub-verdict computed beneath a boundary reference — of an own
   *  check's schema or of a relation's comparison: the named shape, its class
   *  and the data position it judges, and how long it took. */
  | {
      readonly kind: "sub-verdict";
      readonly family: "own" | "relation";
      readonly shape: string;
      readonly index: number;
      readonly at: string;
      readonly milliseconds: number;
      /** Its memo key: no two sub-verdicts share one. */
      readonly key: string;
      /** The schema carves its key holds by their text, which a carve's key
         holds only where its text varies under one decision. */
      readonly textParts: number;
    }
  /** One key's environment built — a CEL key's, a schema own-check key's or a
   *  relation key's (an own-check key of the forward-view site included) — and
   *  its site judged, and how long it took. */
  | {
      readonly kind: "door";
      readonly family: "cel" | "schema" | "relation";
      readonly site: string;
      readonly milliseconds: number;
    }
  /** The nodes one key's environment normalized, in any family, reported once
   *  it is built: every declaration it holds whole and every region, a
   *  declaration it reaches by name counted by the regions it holds of it — of
   *  those, the nodes of the declarations reached by name, and their extent
   *  counted from the union as written — and the declarations reached by name
   *  it normalized whole that are no named shape (`wholeByName`), each as
   *  `<reader>:<name>`. */
  | {
      readonly kind: "door-nodes";
      readonly family: "cel" | "schema" | "relation";
      readonly site: string;
      /** A sub-verdict's door: the data position it judges. */
      readonly focus?: string;
      readonly nodes: number;
      readonly byNameNodes: number;
      readonly byNameExtent: number;
      readonly wholeByName: number;
      readonly wholeByNameReads: readonly string[];
    };

let costObserver: ((cost: KeyCost) => void) | undefined;

/** Observe every cost until the returned function is called. */
export function observeKeyCosts(listener: (cost: KeyCost) => void): () => void {
  costObserver = listener;
  return () => {
    if (costObserver === listener) costObserver = undefined;
  };
}

export function reportKeyCost(cost: KeyCost): void {
  costObserver?.(cost);
}

/** Whether anything observes costs: a cost's text is built only then. */
export function observingKeyCosts(): boolean {
  return costObserver !== undefined;
}

let identifierObserver: (() => void) | undefined;

/** Observe every run of the identifier pass — in the plain driver or
 *  judging a key — until the returned function is called. */
export function observeIdentifierPasses(listener: () => void): () => void {
  identifierObserver = listener;
  return () => {
    if (identifierObserver === listener) identifierObserver = undefined;
  };
}

export function reportIdentifierPass(): void {
  identifierObserver?.();
}

/** The whole-application passes that carry presence conditions. */
export type ConditionedPass = UnionPassName | "ruleAbsence" | "references" | "scopedImportCollisions";

let conditionedPassObserver: ((pass: ConditionedPass) => void) | undefined;

/** Observe every run of a condition-carrying pass — over the union, once, or
 *  in the plain driver — until the returned function is called. */
export function observeConditionedPasses(listener: (pass: ConditionedPass) => void): () => void {
  conditionedPassObserver = listener;
  return () => {
    if (conditionedPassObserver === listener) conditionedPassObserver = undefined;
  };
}

export function reportConditionedPass(pass: ConditionedPass): void {
  conditionedPassObserver?.(pass);
}

let passBranchObserver: ((pass: ConditionedPass, branch: object) => void) | undefined;

/** Observe, until the returned function is called, each read of a
 *  conditioned pass in a branch no configuration takes. */
export function observePassBranches(listener: (pass: ConditionedPass, branch: object) => void): () => void {
  passBranchObserver = listener;
  return () => {
    if (passBranchObserver === listener) passBranchObserver = undefined;
  };
}

export function reportPassBranch(pass: ConditionedPass, branch: object): void {
  passBranchObserver?.(pass, branch);
}

let documentStageObserver: ((stage: DocumentStage) => void) | undefined;

/** Observe every evaluation of a document-level stage — over its keys, once
 *  for a kind document, or in a plain analysis — until the returned function
 *  is called. */
export function observeDocumentStages(listener: (stage: DocumentStage) => void): () => void {
  documentStageObserver = listener;
  return () => {
    if (documentStageObserver === listener) documentStageObserver = undefined;
  };
}

export function reportDocumentStage(stage: DocumentStage): void {
  documentStageObserver?.(stage);
}

let ownStageObserver: ((stage: OwnStage) => void) | undefined;

/** Observe every evaluation of a per-declaration own stage — judging a key, or
 *  in a plain analysis — until the returned function is called. */
export function observeOwnStages(listener: (stage: OwnStage) => void): () => void {
  ownStageObserver = listener;
  return () => {
    if (ownStageObserver === listener) ownStageObserver = undefined;
  };
}

export function reportOwnStage(stage: OwnStage): void {
  ownStageObserver?.(stage);
}

let relationStageObserver: ((stage: RelationStage) => void) | undefined;

/** Observe every evaluation of a per-declaration relational stage — judging a
 *  relation key, or in a plain analysis — until the returned function is called. */
export function observeRelationStages(listener: (stage: RelationStage) => void): () => void {
  relationStageObserver = listener;
  return () => {
    if (relationStageObserver === listener) relationStageObserver = undefined;
  };
}

export function reportRelationStage(stage: RelationStage): void {
  relationStageObserver?.(stage);
}

/** The families whose rules are evaluated: a kind's resource rules and its
 *  referrer rules. */
export type RuleFamily = "resourceRules" | "referrerRules";

let ruleObserver: ((family: RuleFamily) => void) | undefined;

/** Observe every evaluation of a rule family — in the plain driver or judging a key — until the returned function is called. */
export function observeRuleEvaluations(listener: (family: RuleFamily) => void): () => void {
  ruleObserver = listener;
  return () => {
    if (ruleObserver === listener) ruleObserver = undefined;
  };
}

export function reportRuleEvaluation(family: RuleFamily): void {
  ruleObserver?.(family);
}

/**
 * The stages of the analysis over all configurations, for whoever times them:
 * each is a span of `analyzeFindings` (or of the CEL-site solve inside it) that
 * runs once per analysis, never per configuration. A stage may nest in another.
 */
export type AnalysisStage =
  | "choices"
  | "definitions"
  | "union"
  | "namedShapes"
  | "keyParts"
  | "templateBodies"
  | "celSiteSolve"
  | "celSiteKeys"
  | "bodySiteKeys"
  | "ownChecks"
  | "census"
  | "relationKeys"
  | "callGraph"
  | "zoneRegions"
  | "kindDocumentsRead"
  | "writtenExpansion"
  | "bootGraph"
  | `pass:${ConditionedPass}`
  | "ruleAbsence"
  | "keyFindings"
  | "passFindings"
  | "scopedImportCollisions"
  | "bodyFindings"
  | "dependencyDefinitions";

let stageObserver: ((stage: AnalysisStage, phase: "start" | "end") => void) | undefined;

/** Observe the start and end of every analysis stage until the returned
 *  function is called. */
export function observeAnalysisStages(listener: (stage: AnalysisStage, phase: "start" | "end") => void): () => void {
  stageObserver = listener;
  return () => {
    if (stageObserver === listener) stageObserver = undefined;
  };
}

const NOT_OBSERVED = (): void => {};

/** Start `stage`; the returned function ends it. */
export function startAnalysisStage(stage: AnalysisStage): () => void {
  const observer = stageObserver;
  if (!observer) return NOT_OBSERVED;
  observer(stage, "start");
  return () => observer(stage, "end");
}

/** `body`, run as `stage`: reported to an observer, and ended however it exits. */
export function inAnalysisStage<T>(stage: AnalysisStage, body: () => T): T {
  const end = startAnalysisStage(stage);
  try {
    return body();
  } finally {
    end();
  }
}

let keysOpen = 0;

/** `body`, run while a key is open: enumerating its census instances,
 *  building its door, answering its door's requests or judging it. */
export function withKeyOpen<T>(body: () => T): T {
  keysOpen++;
  try {
    return body();
  } finally {
    keysOpen--;
  }
}

/** Whether a key is open ({@link withKeyOpen}). */
export function keyIsOpen(): boolean {
  return keysOpen > 0;
}
