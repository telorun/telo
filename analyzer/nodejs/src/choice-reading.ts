/**
 * Every `!if` / `!switch` outside a template body, read once per manifest set:
 * what each condition and selector reads (the one decidability rule), the
 * dimensions those reads reach, which branch each choice takes in a
 * configuration and under which configurations, and every refusal a choice is
 * owed — `BRANCH_UNDECIDABLE`, `BRANCH_CONDITION_INVALID`,
 * `BRANCH_CASE_KEY_INVALID`, `BRANCH_NOT_EXHAUSTIVE`, `BRANCH_CASE_UNREACHABLE`,
 * `BRANCH_CASE_INVALID`.
 *
 * One reading serves both halves: the analysis reads each choice's branches as
 * conditions over the dimensions, and the kernel asks it for the branches of the one
 * configuration the process started with. Positions and shapes are the
 * expansion reader's (`expansion-sites.ts`); a tag it refuses is never
 * expanded, and whatever is reported beneath it is dropped with its
 * consequences. A choice nothing decides — refused, undecidable, or matching
 * no case in a configuration — is decided as {@link STAND_IN} there, and what
 * is reported at or beneath it is dropped the same way. A module call a
 * condition makes is judged and evaluated in the {@link ChoiceScope}.
 *
 * A library's documents a consumer's analysis holds (its forwarded exports)
 * read the library's inputs and needs as the import binds them — the import of
 * their own instance, where the library is imported several times — by one rule:
 * a literal is a fact, a bare chain is followed into the importer, an expression
 * is evaluated per configuration, each option of a choice is read where it is
 * taken, and anything else is an open read: a value not known, over which the
 * evaluation goes on (`open-reads.ts`). A choice it decides all the same is
 * decided; one depending on it is `BRANCH_UNDECIDABLE` at that import's binding,
 * in the configurations reaching the choice. A root module's own choice is held
 * to the rule as written: one making an open read is refused where it is
 * written, whatever it would decide. A need the import leaves out is the
 * environment's; one it supplies is there, with every field its type requires,
 * whatever computes them. A library's inputs never add a dimension of their own.
 *
 * A template body's choice over a module input is one of the application's
 * choices too: what it reads is read by the same rule, so one input is one
 * dimension whoever reads it. Which bodies need an open binding is their
 * expansions' to say (`open-body-reads.ts`), its refusal this reading's
 * ({@link ChoiceReading.bindingRefusal}).
 *
 * Browser-safe.
 */
import { appendConcreteKey, parseConcretePath } from "@telorun/sdk";
import { listRequests } from "./declaration-requests.js";
import { BOOL, celUnknown, DOUBLE, formatType, INT, isCelUnknown, STRING, type CelType, type PrimitiveName } from "@telorun/cel";
import type { ResourceManifest } from "@telorun/sdk";
import { isCompiledValue } from "@telorun/sdk";
import {
  CEL_ENGINE,
  celEngine,
  MODULE_CALL_DISPATCH_KEY,
  expansionTagLabel,
  expansionTagOf,
  isExpansionSentinel,
  isTaggedSentinel,
  type ExpansionSentinel,
} from "@telorun/templating";
import {
  ABSENT,
  asDeclared,
  assignmentKey,
  configurationUniverse,
  memberDomain,
  memberOfValue,
  PRESENT,
  wholeDomain,
  projectionName,
  readNeedInput,
  readRootInput,
  resourceInputDimension,
  type Assignment,
  type Dimension,
  type ReachedNeed,
  type RootReading,
} from "./configuration-dimensions.js";
import { moduleNamesEnvironment } from "./cel-environment.js";
import type { ChoiceScope } from "./choice-scope.js";
import {
  readDecisionExpression,
  type DecisionExpression,
  type DecisionRead,
  inputReadThrough,
  type InputBlock,
  type InputRead,
  type ModuleRead,
  type ReadBlock,
} from "./decision-reads.js";
import {
  bindInputReads,
  bindUnknown,
  withReplaced,
  type BindingAnchor,
  type InputFinding,
  type OpenRead,
  type ReadValue,
} from "./open-reads.js";
import {
  buildKernelGlobalsIndex,
  type DecidedInput,
  type DecidedInputs,
  type InputNarrowing,
} from "./kernel-globals.js";
import { membersSlotOf, readWrittenMembers } from "./members-value-slot.js";
import { varyingShapeReach } from "./varying-input-shapes.js";
import { ConditionSpace, FALSE, TRUE, type Condition, type ConditionBlock } from "./presence-condition.js";
import { World, type BranchConditions, type DeadBranchWorld } from "./conditioned-expansion.js";
import { branchesOf } from "./choice-branches.js";
import { authoredModuleMetadata } from "./module-metadata-scope.js";
import { checkName, type NameLevel } from "./identifier-name.js";
import { importPathOf } from "./scoped-name-resolver.js";
import { TEMPLATE_BODY_FIELDS } from "./template-expansion.js";
import { isModuleKind } from "./module-kinds.js";
import { moduleIdentityOfDocument } from "./module-identity.js";
import { needChoiceHint } from "./need-hint.js";
import { writtenFulfilmentOf, writtenSupplyOf, type WrittenSupply } from "./need-supply-options.js";
import { injectedNeedOf, readNeeds } from "./need-type.js";
import { importAnchoredDiagnostic } from "./reaching-import.js";
import { isInjectedDeclaration, readResourceInputs, readSuppliedResources } from "./resource-input.js";
import { scopedImportMembers } from "./scoped-import-identity.js";
import { compileRuleCondition, forbiddenCatalogCall, ruleEnv } from "./rule-condition.js";
import { runtimeHostReason } from "./runtime-host-supply.js";
import { isKindDocumentOrImport } from "./system-kinds.js";
import { isKindDocument } from "./kind-declaration.js";
import { holdsOnlyStamps, isImportBranch } from "./chosen-scoped-import.js";
import { stampedIn } from "./analysis-families.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { printedKindOf } from "./kind-spelling.js";

export { branchesOf };

const SOURCE = "telo-analyzer";

/** One `!if` / `!switch` where it is written. */
export interface ChoiceSite {
  readonly sentinel: ExpansionSentinel;
  readonly tag: "if" | "switch";
  /** The top-level document holding it; a whole-document tag is its own. */
  readonly holder: ResourceManifest;
  readonly keys: readonly (string | number)[];
  /** At a declaration position: each branch declares the resource the
   *  outermost tag names. */
  readonly declaration: boolean;
  /** The branch of an enclosing choice this one sits in. */
  readonly parent?: { readonly site: ChoiceSite; readonly branch: string };
  readonly module: string | undefined;
  /** The instance of its module the holder was forwarded as, where the module
   *  is imported several times. */
  readonly importPath?: readonly string[];
  /** Of the analysed root's own modules — reported where written. */
  readonly own: boolean;
}

/** A diagnostic with the configurations it holds in, as product blocks over
 *  the reading's dimensions (each naming the values it holds of the dimensions
 *  it constrains, every other free); none means every one. */
export interface ConfigurationDiagnostic {
  readonly diagnostic: AnalysisDiagnostic;
  readonly configurations?: readonly ConditionBlock[];
}

/** Which branch every choice takes in one configuration: a branch id
 *  (`then`, `else`, `default`, `case:<key>`), `null` for none, or
 *  {@link STAND_IN}. */
export type Decisions = ReadonlyMap<ExpansionSentinel, string | null>;

/** What a choice nothing decides expands to — one refused or undecidable, or
 *  one no case covers in a configuration: a stand-in claiming nothing, so no
 *  branch is judged until the choice is decided. */
export const STAND_IN = "\0stand-in";

/** A construct a configuration expands to a stand-in, by the document holding
 *  it and its path there. */
export interface StandInConstruct {
  readonly holder: ResourceManifest;
  readonly path: string;
  readonly sentinel: ExpansionSentinel;
  /** Where the choice expands to its stand-in. */
  readonly condition: Condition;
}

export interface ChoiceReading {
  readonly sites: readonly ChoiceSite[];
  readonly dimensions: readonly Dimension[];
  readonly diagnostics: readonly ConfigurationDiagnostic[];
  /** The branch each choice takes under `assignment`. */
  decide(assignment: Assignment): Decisions;
  /** What `assignment` decides of each module's inputs, for typing. */
  narrowing(assignment: Assignment): InputNarrowing;
  /** Every choice some configuration of `space` expands to a stand-in, with
   *  where it does: what the analysis finds at or beneath one holds only where
   *  it does not, its own refusal being the one report. */
  standIns(space: ConditionSpace): readonly StandInConstruct[];
  /** Every branch of the root's own choices no configuration takes — each
   *  still checked, by an expansion taking it in a configuration reaching its
   *  choice — and, after each, every option of a choice inside it that its
   *  baseline does not take, checked with that option forced too. */
  readonly unreachable: readonly UnreachableBranch[];
  /** Every branch refused as `BRANCH_CASE_INVALID`: what the analysis finds
   *  beneath one is its consequence, reported once by the refusal. */
  readonly refusedBranches: readonly { readonly holder: ResourceManifest; readonly path: string }[];
  /** What `source`, written in `holder`, is in `assignment`: its value, or the
   *  open reads it depends on — over the literals, dimensions and import
   *  bindings its names read. */
  valueIn(holder: ResourceManifest, source: string, assignment: Assignment): ReadValue;
  /** {@link valueIn} over `space`, each outcome with the configurations giving
   *  it: evaluated once per assignment of the dimensions it reads, never per
   *  configuration. */
  partialOutcomes(holder: ResourceManifest, source: string, space: ConditionSpace): readonly HeldReadValue[];
  /** Every value `source` takes, where every name it reads is a module input, a
   *  need or the module's own and every configuration decides it. */
  valueOutcomes(
    holder: ResourceManifest,
    source: string,
    space: ConditionSpace,
  ): readonly { readonly value: unknown; readonly condition: Condition }[] | undefined;
  /** What `read`, one a template body written in `holder` makes, finds in
   *  `assignment`: for a presence test `null` or something, for a member of an
   *  absent input or need nothing (an undefined value), and why it is open
   *  where it is. */
  readValueIn(holder: ResourceManifest, read: ModuleRead, assignment: Assignment): ReadValue | undefined;
  /** {@link readValueIn} over `space`, as {@link partialOutcomes} gives an
   *  expression's. */
  readOutcomes(holder: ResourceManifest, read: ModuleRead, space: ConditionSpace): readonly HeldReadValue[] | undefined;
  /** The refusal of the import binding `open` is written at — one per binding,
   *  whoever needs it; undefined for an open read no import binds, one refused
   *  where it is written, or a binding no import of the root reaches. */
  bindingRefusal(open: OpenRead): AnalysisDiagnostic | undefined;
  /** How each choice `documents` — one library instance's own, each stamped with
   *  the instance — write outside a body is decided over `space`: the condition
   *  of each branch, and where it is open, by what. */
  decisionsIn(documents: readonly ResourceManifest[], space: ConditionSpace): InstanceDecisions;
  /** Whether a choice of this reading, a body or consumer expression given to
   *  it, or one of `also`, reads what an import binds openly. */
  readsOpenBinding(also: readonly WrittenExpression[]): boolean;
  /** The condition each choice takes each of its branches under, over
   *  `space` — this reading's dimensions, their domains possibly narrowed —
   *  regardless of the branch enclosing it, as {@link decide} reads it: each
   *  choice decided once per assignment of the dimensions its own condition
   *  reads, never per configuration. */
  branchConditions(space: ConditionSpace): BranchConditions;
  /** The dimensions {@link narrowing} reads to decide `input.<name>` (every
   *  input of the block when `name` is omitted) of one module instance: a root
   *  module's own dimensions of that input; for an imported instance, decided
   *  through its import's bindings, every dimension. */
  inputDimensions(
    module: string | undefined,
    importPath: readonly string[] | undefined,
    input: ReadBlock,
    name?: string,
  ): readonly Dimension[];
  /** Every chain some assignment's {@link narrowing} may decide for one module
   *  instance (`variables.dialect`, `secrets.databaseUrl.scheme`,
   *  `needs.databaseAccess.url.scheme`), with the input it reads. */
  narrowableChains(
    module: string | undefined,
    importPath: readonly string[] | undefined,
  ): ReadonlyMap<string, { readonly input: ReadBlock; readonly name: string }>;
  /** What a read of a module input or a need written in `holder` — a template
   *  body's choice among them — amounts to: a dimension of this reading (a
   *  library's input carried through its import's bare-chain binding is the
   *  importer's, a need the one it reaches), a value every configuration decides alike (a literal binding), or open,
   *  deciding nothing. */
  inputRead(holder: ResourceManifest, read: InputRead): InputReadReading;
  /** The `variables` / `secrets` / `needs` `holder`'s module reads in
   *  `assignment`, as CEL reads them: what an {@link inputRead} decides. */
  inputValuesIn(holder: ResourceManifest, assignment: Assignment): InputValues;
  /** The need an open read names where it is written in `holder` as
   *  `resources.<need>`, as the reason a choice reading it is refused with;
   *  undefined when it names none, or a name `taken` by what `holder` itself
   *  declares. */
  misreadNeed(holder: ResourceManifest, read: DecisionRead, taken?: ReadonlySet<string>): string | undefined;
}

export type { BindingAnchor, OpenRead, ReadValue } from "./open-reads.js";

/** What a read or an expression finds, and the configurations it does in. */
export type HeldReadValue = ReadValue & { readonly condition: Condition };

/** {@link ChoiceReading.decisionsIn}'s answer. */
export interface InstanceDecisions {
  readonly branches: ReadonlyMap<ExpansionSentinel, ReadonlyMap<string | null, Condition>>;
  readonly undecided: ReadonlyMap<ExpansionSentinel, readonly { readonly open: readonly OpenRead[]; readonly condition: Condition }[]>;
}

export interface InputValues {
  readonly variables: Record<string, unknown>;
  readonly secrets: Record<string, unknown>;
  readonly needs: Record<string, unknown>;
}

/** {@link ChoiceReading.inputRead}'s answer. */
export type InputReadReading =
  | { readonly kind: "dimension"; readonly dimension: Dimension }
  | { readonly kind: "constant" }
  | { readonly kind: "open" };

export interface UnreachableBranch {
  readonly site: ChoiceSite;
  readonly branch: string;
  /** Where the branch is written in its holder. */
  readonly keys: readonly (string | number)[];
  /** A configuration in which its choice is reached — for an option inside a
   *  branch no configuration takes, that branch's. */
  readonly baseline: Assignment;
  /** The choices forced to take it at its baseline, its own included: one for
   *  a branch no configuration takes, and for an option inside one every
   *  option on the way that the baseline does not take. */
  readonly forcing: Decisions;
  /** The world the branch is read in. */
  readonly world: DeadBranchWorld;
}

/** What writes a value an import binds: the document its expressions are
 *  written in, and the module — of its instances, the one — it belongs to. */
interface ValueWriter {
  readonly doc: ResourceManifest;
  readonly owner: string;
  readonly ownerPath?: readonly string[];
}

/** An import as written: an `imports:` entry, or a scope member. */
interface WrittenImport {
  readonly doc: ResourceManifest;
  readonly owner: string;
  readonly names: readonly string[];
  readonly holder: ResourceManifest;
  /** Its place in the document writing it. */
  readonly at: readonly (string | number)[];
  /** The declaration a scope member is written in. */
  readonly resource?: { readonly kind: string; readonly name: string };
}

/** An import reaching a library, as its writer holds it. */
interface ReachingBinding extends ValueWriter {
  readonly written: WrittenImport;
  readonly filePath?: string;
}

/** Where an import binds one of its library's inputs. */
interface Binding extends ReachingBinding {
  readonly value: unknown;
  readonly present: boolean;
}

type Resolution =
  | {
      readonly kind: "root";
      readonly module: string;
      readonly read: InputRead;
      /** The importer's binding the read was carried through, nearest the root. */
      readonly via?: BindingAnchor;
    }
  | { readonly kind: "constant"; readonly value: unknown }
  /** A need's presence or a member of one of its fields, read off the need it
   *  reaches — a dimension of the analysed root whoever reads it. */
  | { readonly kind: "need"; readonly read: InputRead; readonly need: ReachedNeed; readonly via?: BindingAnchor }
  /** The presence of an optional resource input of the analysed library. */
  | { readonly kind: "resourceInput"; readonly name: string }
  | ({ readonly kind: "open" } & OpenRead)
  /** A binding the importer computes, from what each of its reads is. */
  | {
      readonly kind: "derived";
      readonly writer: ValueWriter;
      readonly expression: DecisionExpression;
      readonly reads: readonly ResolvedRead[];
      readonly projection: InputRead["projection"];
      readonly via: BindingAnchor;
    }
  /** A collection the importer writes holding values it computes or chooses:
   *  each of those, and what the value built of them is to the input. */
  | {
      readonly kind: "composed";
      readonly value: unknown;
      readonly parts: ReadonlyMap<unknown, Resolution>;
      readonly built: (value: unknown) => unknown;
      readonly via: BindingAnchor;
    }
  /** A binding the importer writes behind a choice: per option — `null` for an
   *  `!if` taking none — what that option's value amounts to, decided as the
   *  importer decides the choice. */
  | {
      readonly kind: "chosen";
      readonly site: ChoiceSite;
      readonly options: ReadonlyMap<string | null, Resolution>;
      readonly via: BindingAnchor;
    };

/** What a presence read finds in every configuration. */
const THERE: Resolution = { kind: "constant", value: {} };
const NOT_THERE: Resolution = { kind: "constant", value: null };

/** A read an expression makes, and what it amounts to. */
interface ResolvedRead {
  readonly read: DecisionRead;
  readonly resolution: Resolution | Neutral;
}

/** A read that neither is a dimension nor is open: a `module.<field>`, or a
 *  module call, judged by its callee. */
type Neutral = { readonly kind: "module" } | { readonly kind: "call"; readonly qualified: string };

/** The value of a site's condition or selector. */
type Decision =
  | { readonly kind: "literal"; readonly value: unknown }
  | { readonly kind: "expression"; readonly expression: DecisionExpression; readonly reads: readonly ResolvedRead[] }
  | { readonly kind: "invalid"; readonly message: string };

/** Read every choice of `manifests` (declarations) and `documents` (whole
 *  documents behind a tag). `scope` resolves the module calls a condition
 *  makes and the kinds its branches declare; without it a call reaches no
 *  function and every name is value-level. */
export function readChoices(
  manifests: readonly ResourceManifest[],
  documents: readonly ResourceManifest[],
  scope?: ChoiceScope,
  /** Expressions a template body's choice reads in a consumer's own values
   *  (`template-consumers.ts`): the dimensions they reach are this reading's. */
  consumerReads: readonly WrittenExpression[] = [],
  /** The choices the expansion reader refuses as written: its refusal is the
   *  one report they are owed, so none is a stand-in whose place is dropped. */
  refused: ReadonlySet<unknown> = new Set(),
  /** The body choices of each imported library in every instance of it
   *  (`bodyChoiceSources`): one instance's inputs and needs are not another's. */
  instanceBodyReads: readonly WrittenExpression[] = [],
): ChoiceReading {
  const roots = new Set(
    manifests.filter((m) => isModuleKind(m.kind)).map((m) => moduleIdentityOfDocument(m)).filter((m): m is string => !!m),
  );
  const firstRoot = roots.values().next().value as string | undefined;
  const moduleOf = (doc: ResourceManifest): string | undefined =>
    ((doc.metadata as { module?: unknown } | undefined)?.module as string | undefined) ?? firstRoot;
  const isOwn = (doc: ResourceManifest): boolean => {
    const module = (doc.metadata as { module?: unknown } | undefined)?.module;
    return typeof module !== "string" || roots.has(module);
  };

  const moduleDocs = new Map<string, Record<string, any>>();
  for (const m of manifests) if (isModuleKind(m.kind)) moduleDocs.set(moduleIdentityOfDocument(m)!, m as Record<string, any>);
  /** The need `name` of `module` reaches. Without a scope: a root module's own
   *  need, whose type's fields are unknown here. */
  const needReachOf = (module: string, path: readonly string[] | undefined, name: string): ReachedNeed | undefined => {
    if (scope) return scope.needOf(module, path, name);
    if (!roots.has(module)) return undefined;
    const need = readNeeds(moduleDocs.get(module)).find((n) => n.name === name);
    return need && { path: [name], optional: need.optional, fields: {}, required: [] };
  };
  /** Why a read of a need under `resources`, written in `module`, decides
   *  nothing: it is read under its own root. */
  const misreadNeed = (
    module: string,
    path: readonly string[] | undefined,
    read: DecisionRead,
    taken?: ReadonlySet<string>,
  ): string | undefined => {
    const named =
      read.class === "open" && read.named?.root === "resources"
        ? read.named
        : read.class === "input" && read.read.input === "resources"
          ? { name: read.read.name, written: read.read.chain }
          : undefined;
    return named && !taken?.has(named.name) && needReachOf(module, path, named.name) ? `'${named.written}', and ${needChoiceHint(named.name)}` : undefined;
  };
  const sites = collectSites(manifests, documents, moduleOf, isOwn);
  const siteOfSentinel = new Map<unknown, ChoiceSite>(sites.map((site) => [site.sentinel, site]));
  const bodyReads = [...bodyChoiceSources(manifests), ...instanceBodyReads];
  if (sites.length === 0 && consumerReads.length === 0 && bodyReads.length === 0) {
    return {
      sites,
      dimensions: [],
      diagnostics: [],
      decide: () => new Map(),
      narrowing: () => () => undefined,
      standIns: () => [],
      unreachable: [],
      refusedBranches: [],
      branchConditions: () => new Map(),
      inputDimensions: () => [],
      narrowableChains: () => new Map(),
      inputRead: () => ({ kind: "open" }),
      inputValuesIn: () => ({ variables: {}, secrets: {}, needs: {} }),
      misreadNeed: (holder, read, taken) => misreadNeed(moduleOf(holder) ?? firstRoot ?? "", importPathOf(holder), read, taken),
      valueIn: (holder, source) => moduleOnlyValue(source) ?? { open: [UNDECIDED] },
      valueOutcomes: (holder, source) => {
        const decided = moduleOnlyValue(source);
        return decided ? [{ value: decided.value, condition: TRUE }] : undefined;
      },
      partialOutcomes: (holder, source) => {
        const decided = moduleOnlyValue(source);
        return [decided ? { value: decided.value, condition: TRUE } : { open: [UNDECIDED], condition: TRUE }];
      },
      readValueIn: (holder, read) => (read.class === "module" ? moduleOnlyValue(read.chain) : undefined),
      readOutcomes: (holder, read) => {
        const decided = read.class === "module" ? moduleOnlyValue(read.chain) : undefined;
        return decided ? [{ value: decided.value, condition: TRUE }] : undefined;
      },
      bindingRefusal: () => undefined,
      decisionsIn: () => ({ branches: new Map(), undecided: new Map() }),
      readsOpenBinding: () => false,
    };
  }

  // What each module declares and how a library's inputs are bound.
  const libraryGlobals = new Map<string, Record<string, any>>();
  for (const m of [...manifests, ...documents]) {
    const meta = m.metadata as { module?: string; moduleGlobals?: Record<string, any> } | undefined;
    if (meta?.module && meta.moduleGlobals && !libraryGlobals.has(meta.module)) {
      libraryGlobals.set(meta.module, meta.moduleGlobals);
    }
  }
  const declarationOf = (module: string, input: "variables" | "secrets", name: string) => {
    const block = (roots.has(module) ? moduleDocs.get(module) : libraryGlobals.get(module))?.[input];
    const entry = block && typeof block === "object" ? block[name] : undefined;
    return entry && typeof entry === "object" ? (entry as Record<string, unknown>) : undefined;
  };
  const moduleMetadata = (module: string | undefined): Record<string, unknown> => {
    if (!module) return {};
    if (roots.has(module)) return authoredModuleMetadata(moduleDocs.get(module)?.metadata);
    return authoredModuleMetadata(libraryGlobals.get(module)?.module as Record<string, unknown> | undefined);
  };
  const importerOf = (m: ResourceManifest) => (m.metadata as { module?: string }).module ?? firstRoot ?? "";
  /** Every import: a module's `imports:` entries, then its scope members, each
   *  with the names leading to its library's instance from the importer's. */
  let written: readonly WrittenImport[] | undefined;
  const imports = (): readonly WrittenImport[] => (written ??= [
    ...manifests
      .filter((m) => m.kind === "Telo.Import")
      .map((doc): WrittenImport => ({ doc, owner: importerOf(doc), names: [doc.metadata?.name as string], at: ["imports", doc.metadata?.name as string], holder: doc })),
    ...scopedImportMembers(manifests).map(({ member, top, path }): WrittenImport => ({
      doc: member,
      owner: importerOf(top),
      names: [...((member.metadata as { scopeHolders?: readonly string[] }).scopeHolders ?? []), member.metadata?.name as string],
      at: parseConcretePath(path)!,
      holder: top,
      resource: placedIn(top),
    })),
  ]);
  const targetOf = (each: WrittenImport) => (each.doc.metadata as { resolvedModule?: string } | undefined)?.resolvedModule;
  const isShared = (each: WrittenImport) => (each.doc.metadata as { sharedLibrary?: unknown }).sharedLibrary === true;
  const reachings = new Map<string, WrittenImport | undefined>();
  /** The import reaching `module`'s instance at `path`: the import those names
   *  lead through, written by the instance above it; for a module imported once
   *  its one import, and for a shared one whichever import — every import of it
   *  must agree. */
  const importReaching = (module: string, path: readonly string[] | undefined): WrittenImport | undefined => {
    const key = instanceKey(module, path);
    if (!reachings.has(key)) reachings.set(key, reachingOf(module, path));
    return reachings.get(key);
  };
  const reachingOf = (module: string, path: readonly string[] | undefined): WrittenImport | undefined => {
    const reaching = imports().filter((each) => targetOf(each) === module);
    if (!path || reaching.some(isShared)) return reaching[0];
    return reaching.find((each) => {
      const above = path.length - each.names.length;
      if (above < 0 || each.names.some((name, i) => path[above + i] !== name)) return false;
      return above === 0 ? roots.has(each.owner) : !roots.has(each.owner) && importReaching(each.owner, path.slice(0, above)) !== undefined;
    });
  };
  /** The import reaching `module`'s instance, as its writer. */
  const reachingBindingOf = (module: string, path: readonly string[] | undefined): ReachingBinding | undefined => {
    const written = importReaching(module, path);
    if (!written) return undefined;
    const above = path && !isShared(written) ? path.slice(0, path.length - written.names.length) : [];
    const filePath = (written.holder.metadata as { source?: string }).source;
    return { written, doc: written.doc, owner: written.owner, ...(above.length > 0 ? { ownerPath: above } : {}), ...(filePath ? { filePath } : {}) };
  };
  /** How the import reaching `module`'s instance binds one of its inputs. */
  const bindingOf = (
    module: string,
    input: "variables" | "secrets",
    name: string,
    path: readonly string[] | undefined,
  ): Binding | undefined => {
    const reaching = reachingBindingOf(module, path);
    if (!reaching) return undefined;
    const block = (reaching.doc as Record<string, any>)[input];
    const present = !!block && typeof block === "object" && Object.hasOwn(block, name);
    return { ...reaching, value: present ? block[name] : undefined, present };
  };
  const anchorOf = (binding: ReachingBinding, keys: readonly (string | number)[], named: string): BindingAnchor => ({
    owner: binding.owner,
    ...(binding.ownerPath ? { ownerPath: binding.ownerPath } : {}),
    alias: binding.written.names.at(-1)!,
    ...(binding.filePath ? { filePath: binding.filePath } : {}),
    path: pathOf([...binding.written.at, ...keys]),
    writer: "the import",
    named,
    ...(binding.written.resource ? { resource: binding.written.resource } : {}),
  });

  /** Why a module call written in `caller` cannot be decided before boot. */
  const callRefusal = (caller: ResourceManifest, qualified: string): string | undefined =>
    scope
      ? scope.callRefusal(caller, qualified)
      : "reaches no function this module can call; a choice is decided before boot, so every call it makes must reach a function written in CEL";
  /** `source` evaluated as written in `caller`'s module: its calls dispatch
   *  through that module's functions. `partial`: `activation` holds values not
   *  known. */
  const evaluateIn = (caller: ResourceManifest, source: string, activation: Record<string, unknown>, partial: boolean): ReadValue => {
    const names = scope?.moduleNames(caller);
    const over = scope ? { ...activation, [MODULE_CALL_DISPATCH_KEY]: scope.dispatch(caller) } : activation;
    return partial ? evaluatePartially(source, over, names) : { value: evaluate(source, over, names) };
  };

  const instanceKey = (module: string, path: readonly string[] | undefined) =>
    path ? `${module}\0${path.join("/")}` : module;
  // What each module instance's choices read of its inputs, needs and
  // `resources`, and what each read amounts to: resolved once, however many
  // expressions make it.
  const inputReads = new Map<string, Map<string, { readonly read: InputRead; resolution?: Resolution }>>();
  /** What a module instance's choices read of each of its inputs, by name. */
  const inputsReadBy = (module: string, path: readonly string[] | undefined) => {
    const out = new Map<string, { input: ReadBlock; name: string; reads: InputRead[] }>();
    for (const { read } of inputReads.get(instanceKey(module, path))?.values() ?? []) {
      const key = `${read.input}.${read.name}`;
      const known = out.get(key) ?? { input: read.input, name: read.name, reads: [] };
      known.reads.push(read);
      out.set(key, known);
    }
    return [...out.values()];
  };
  /** What a `resources.<name>` presence test amounts to: of one of `module`'s
   *  resource inputs, in the module's own reading an optional input's dimension,
   *  in a consumer's whether the import reaching the instance supplies it — a
   *  literal fact; of any other name, nothing a configuration decides. */
  const resolveResourceRead = (module: string, read: InputRead, path: readonly string[] | undefined): Resolution => {
    const open: Resolution = {
      kind: "open",
      reason: `it reads ${misreadNeed(module, path, { class: "input", read }) ?? `'${read.chain}', which is not known before boot`}`,
    };
    let optional: boolean;
    let supplied: boolean | undefined;
    if (roots.has(module)) {
      const input = readResourceInputs(moduleDocs.get(module)).find((i) => i.name === read.name);
      if (!input) return open;
      optional = input.optional;
    } else {
      const reaching = importReaching(module, path)?.doc;
      const meta = reaching?.metadata as
        | { requiredResources?: Record<string, string>; optionalResources?: readonly string[] }
        | undefined;
      if (!reaching || !meta?.requiredResources || !Object.hasOwn(meta.requiredResources, read.name)) return open;
      optional = meta.optionalResources?.includes(read.name) === true;
      supplied = Object.hasOwn(readSuppliedResources(reaching), read.name);
    }
    if (!optional) return THERE;
    if (supplied !== undefined) return supplied ? THERE : NOT_THERE;
    return { kind: "resourceInput", name: read.name };
  };
  /** What a literal bound to an input or a need's field declared `declaration`
   *  amounts to for `read`; `null` is absence, a member of which is nothing. */
  const literalResolution = (value: unknown, declaration: Record<string, unknown> | undefined, read: InputRead, at?: BindingAnchor): Resolution => {
    const absent = value === null || value === undefined;
    if (read.projection === "presence") return absent ? NOT_THERE : THERE;
    if (read.projection === "whole") return { kind: "constant", value: declaredValue(value, declaration ?? {}) };
    if (absent) return { kind: "constant", value: undefined };
    const slot = declaration ? membersSlotOf(declaration) : undefined;
    if (!slot) {
      return { kind: "open", reason: `'${read.chain}' reads a member of a value its declaration does not build`, ...(at ? { binding: at } : {}) };
    }
    const built = readWrittenMembers(slot, value);
    if (built.computed.has(read.member!)) {
      return { kind: "open", reason: `'${read.chain}' reads a member ${at?.writer ?? "its declaration"} computes, which is not decided before boot`, ...(at ? { binding: at } : {}) };
    }
    if (built.refusal !== undefined) {
      return { kind: "open", reason: `'${read.chain}' reads a member of a value its declaration refuses`, refused: true };
    }
    return { kind: "constant", value: (built.value as Record<string, unknown>)[read.member!] ?? null };
  };
  /** The declaration `name` of `owner` an import hands over for a need: a
   *  fulfilment, or a choice declaring one. */
  const fulfilmentOf = (owner: string, name: string): ResourceManifest | undefined => {
    const named = (m: ResourceManifest) =>
      m.metadata?.name === name && moduleOf(m) === owner && !isInjectedDeclaration(m) && !isModuleKind(m.kind) && !isKindDocumentOrImport(m);
    return manifests.find(named) ?? documents.find(named) ?? scope?.declarationsOf(owner).find(named);
  };
  const fulfilmentSites = new Map<string, ReadonlyMap<unknown, ChoiceSite>>();
  /** The choice `sentinel`, written by `writer`: a library's own fulfilment is
   *  read in the instance handing it over, every other as the set holds it. */
  const siteOf = (sentinel: unknown, writer: ValueWriter): ChoiceSite | undefined => {
    if (roots.has(writer.owner) || writer.doc.kind === "Telo.Import") return siteOfSentinel.get(sentinel);
    const key = `${instanceKey(writer.owner, writer.ownerPath)}\0${String(writer.doc.metadata?.name)}`;
    let known = fulfilmentSites.get(key);
    if (!known) {
      const { doc, owner, ownerPath } = writer;
      const held = isExpansionSentinel(doc) ? collectSites([], [doc], () => owner, () => false, ownerPath) : collectSites([doc], [], () => owner, () => false, ownerPath);
      known = new Map(held.map((site) => [site.sentinel, site] as const));
      fulfilmentSites.set(key, known);
    }
    return known.get(sentinel);
  };
  /** What `supply`, written for the need `reach` by `writer`, amounts to for
   *  `read`: an option writing none leaves the need to the environment. `at`
   *  anchors a value it writes. */
  const suppliedNeedResolution = (
    supply: WrittenSupply,
    writer: ValueWriter,
    read: InputRead,
    reach: ReachedNeed,
    at: (keys: readonly (string | number)[]) => BindingAnchor,
    fulfilment: boolean,
  ): Resolution => {
    const refused: Resolution = { kind: "open", reason: `'${read.chain}' reads a need whose supply is refused`, refused: true };
    // A supplied need is there, and so is every field its type requires, however
    // its value is written.
    const present: Resolution | undefined =
      read.projection === "presence" && (read.field === undefined || reach.required.includes(read.field))
        ? THERE
        : undefined;
    switch (supply.form) {
      case "unsupplied":
        return fulfilment ? refused : { kind: "need", read, need: reach };
      case "invalid":
        return present ?? refused;
      case "choice": {
        const options = new Map(
          supply.options.map((option) => [option.branch, suppliedNeedResolution(option.supply, writer, read, reach, at, fulfilment)]),
        );
        const [first, ...others] = options.values();
        if (first?.kind === "constant" && others.every((b) => b.kind === "constant" && b.value === first.value)) return first;
        const site = siteOf(supply.sentinel, writer);
        if (!site) return refused;
        return { kind: "chosen", site, options, via: at(supply.keys) };
      }
      case "whole": {
        if (supply.target.alias !== undefined) return present ?? refused;
        const { name } = supply.target;
        const handed = at(supply.keys);
        if (needReachOf(writer.owner, writer.ownerPath, name)) {
          const chain = [read.input, name, read.field, read.member].filter((part) => part !== undefined).join(".");
          return carriedThrough(handed, resolveRead(writer.owner, { ...read, name, chain }, writer.ownerPath));
        }
        const declaration = fulfilmentOf(writer.owner, name);
        if (!declaration) return present ?? refused;
        if (!isExpansionSentinel(declaration) && scope && !scope.isNeedType(declaration.kind, writer.owner)) {
          return present ?? { kind: "open", reason: `${handed.writer} hands over '${name}', a '${printedKindOf(declaration)}', whose fields its own kind computes`, binding: handed };
        }
        const filePath = (declaration.metadata as { source?: string }).source;
        return suppliedNeedResolution(
          writtenFulfilmentOf(declaration),
          { ...writer, doc: declaration },
          read,
          reach,
          (keys) => ({
            owner: writer.owner,
            ...(writer.ownerPath ? { ownerPath: writer.ownerPath } : {}),
            alias: handed.alias,
            ...(filePath ? { filePath } : {}),
            path: pathOf(keys),
            writer: `'${name}'`,
            named: handed.named,
            resource: placedIn(declaration),
          }),
          true,
        );
      }
      case "fields": {
        if (present) return present;
        const field = read.field;
        const declaration = field === undefined ? undefined : reach.fields[field];
        if (field === undefined) return { kind: "open", reason: `it reads '${read.chain}', which is not known before boot`, binding: at(supply.keys) };
        if (!declaration) return refused;
        const left = reach.required.includes(field) ? refused : literalResolution(null, declaration, read);
        if (!Object.hasOwn(supply.fields, field)) return left;
        const anchor = at([...supply.keys, field]);
        return boundValueResolution(
          writer,
          read,
          supply.fields[field],
          { ...anchor, named: `${anchor.named}.${field}` },
          (value) => literalResolution(value, declaration, read, anchor),
          left,
        );
      }
    }
  };
  const resolveNeedRead = (module: string, read: InputRead, path: readonly string[] | undefined): Resolution => {
    const reach = needReachOf(module, path, read.name);
    if (!reach) return { kind: "open", reason: `'needs.${read.name}' is not declared by this module` };
    const reaching = roots.has(module) ? undefined : reachingBindingOf(module, path);
    if (!reaching) return { kind: "need", read, need: reach };
    return suppliedNeedResolution(
      writtenSupplyOf(reaching.doc, read.name),
      reaching,
      read,
      reach,
      (keys) => anchorOf(reaching, keys, `needs.${read.name}`),
      false,
    );
  };
  const resolveRead = (module: string, read: InputRead, path: readonly string[] | undefined): Resolution => {
    const key = instanceKey(module, path);
    const reads = inputReads.get(key) ?? new Map<string, { readonly read: InputRead; resolution?: Resolution }>();
    inputReads.set(key, reads);
    const at = `${read.input}.${read.name}\0${projectionName(read)}`;
    const known = reads.get(at);
    if (known) {
      return known.resolution ?? { kind: "open", reason: `'${read.chain}' is bound through imports that lead back to it` };
    }
    const entry: { readonly read: InputRead; resolution?: Resolution } = { read };
    reads.set(at, entry);
    entry.resolution =
      read.input === "needs"
        ? resolveNeedRead(module, read, path)
        : read.input === "resources"
          ? resolveResourceRead(module, read, path)
          : roots.has(module)
            ? { kind: "root", module, read }
            : resolveInputRead(module, read.input, read, path);
    return entry.resolution;
  };
  /** A library's input, as the import reaching its instance binds it. */
  const resolveInputRead = (module: string, input: InputBlock, read: InputRead, path: readonly string[] | undefined): Resolution => {
    const binding = bindingOf(module, input, read.name, path);
    const declaration = declarationOf(module, input, read.name);
    const left = literalResolution(declaration && Object.hasOwn(declaration, "default") ? declaration.default : null, declaration, read);
    if (!binding || !binding.present) return left;
    const at = anchorOf(binding, [input, read.name], `${input}.${read.name}`);
    return boundValueResolution(binding, read, binding.value, at, (value) => literalResolution(value, declaration, read, at), left);
  };
  /** What `read`, one an expression of `module`'s instance makes, amounts to:
   *  an open one for the reason `openly` words. */
  const resolutionOf = (read: DecisionRead, module: string, path: readonly string[] | undefined, openly: (named: string) => OpenRead): ResolvedRead => ({
    read,
    resolution:
      read.class === "input"
        ? resolveRead(module, read.read, path)
        : read.class === "module"
          ? { kind: "module" }
          : read.class === "call"
            ? { kind: "call", qualified: read.qualified }
            : { kind: "open", ...openly(misreadNeed(module, path, read) ?? `'${read.chain}', which is not known before boot`) },
  });
  /** What `value`, written by `binding` at `at`, amounts to for `read` — per
   *  option for one written behind a choice, `left` for an option leaving it
   *  out. */
  const boundValueResolution = (
    binding: ValueWriter,
    read: InputRead,
    value: unknown,
    at: BindingAnchor,
    literal: (value: unknown) => Resolution,
    left: Resolution,
  ): Resolution => {
    if (isChoiceValue(value)) {
      const site = siteOf(value, binding);
      // One beneath a construct the expansion reader refuses is no choice.
      if (!site) return { kind: "open", reason: `'${read.chain}' reads a value behind a choice that is refused`, refused: true };
      const options = new Map<string | null, Resolution>(
        branchesOf(site).map(([branch, keys]) => [branch, boundValueResolution(binding, read, valueAt(site.sentinel, keys), at, literal, left)]),
      );
      options.set(null, left);
      return { kind: "chosen", site, options, via: at };
    }
    if (!isTaggedSentinel(value) && !isCompiledValue(value)) {
      if (read.projection !== "whole") return literal(value);
      const parts = new Map<unknown, Resolution>();
      const whole: InputRead = { input: read.input, name: read.name, ...(read.field !== undefined ? { field: read.field } : {}), projection: "whole", chain: read.chain };
      withReplaced(value, (part) => {
        if (!isTaggedSentinel(part) && !isCompiledValue(part) && !isChoiceValue(part)) return undefined;
        parts.set(part, boundValueResolution(binding, whole, part, at, (held) => ({ kind: "constant", value: held }), { kind: "constant", value: undefined }));
        return { value: undefined };
      });
      if (parts.size === 0) return literal(value);
      return {
        kind: "composed",
        value,
        parts,
        built: (settled) => {
          const resolution = literal(settled);
          return resolution.kind === "constant" ? resolution.value : settled;
        },
        via: at,
      };
    }
    const source = expressionSource(value);
    if (source === undefined) {
      return {
        kind: "open",
        reason: `${at.writer} binds '${at.named}' with a tag other than '!cel', which nothing decides before boot`,
        binding: at,
      };
    }
    const expression = readDecisionExpression(source);
    if (expression.parseError !== undefined) {
      return { kind: "open", reason: `${at.writer} binds '${at.named}' to an expression that does not parse: ${expression.parseError}`, binding: at };
    }
    const only = expression.reads.length === 1 ? expression.reads[0]! : undefined;
    if (only?.class === "input" && only.read.projection === "whole" && only.read.chain === source.trim()) {
      // A bare chain carries the projection into the importer.
      return carriedThrough(at, resolveRead(
        binding.owner,
        {
          input: only.read.input,
          name: only.read.name,
          projection: read.projection,
          ...(only.read.field !== undefined ? { field: only.read.field } : {}),
          ...(read.member !== undefined ? { member: read.member } : {}),
          chain:
            read.projection === "member" ? `${only.read.chain}.${read.member}` : only.read.chain,
        },
        binding.ownerPath,
      ));
    }
    if (read.projection === "member") {
      return {
        kind: "open",
        reason: `'${read.chain}' reads a member of a value ${at.writer} computes ('${source.trim()}'), which is not decided before boot`,
        binding: at,
      };
    }
    for (const part of expression.reads) {
      const refusal = part.class === "call" ? callRefusal(binding.doc, part.qualified) : undefined;
      if (part.class !== "call" || !refusal) continue;
      return {
        kind: "open",
        reason: `${at.writer} binds '${at.named}' to an expression calling '${part.qualified}', which ${refusal}`,
        binding: at,
      };
    }
    const reads = expression.reads.map((part) =>
      resolutionOf(part, binding.owner, binding.ownerPath, (named) => ({
        reason: `${at.writer} binds '${at.named}' to an expression reading ${named}`,
        binding: at,
      })),
    );
    return { kind: "derived", writer: binding, expression, reads, projection: read.projection, via: at };
  };

  // Each site's decision: a library's own fulfilment's where something reads it.
  const decisions = new Map<ChoiceSite, Decision>();
  const decisionOf = (site: ChoiceSite): Decision => {
    let decision = decisions.get(site);
    if (!decision) decisions.set(site, (decision = readDecision(site)));
    return decision;
  };
  const readDecision = (site: ChoiceSite): Decision => {
    const body = site.sentinel as Record<string, unknown>;
    const written = site.tag === "if" ? body.if : body.switch;
    if (!isTaggedSentinel(written) && !isCompiledValue(written)) return { kind: "literal", value: written };
    const source = expressionSource(written);
    if (source === undefined) {
      return {
        kind: "invalid",
        message: `is written with a tag other than '!cel'; a ${site.tag === "if" ? "condition" : "selector"} is a '!cel' expression or a literal.`,
      };
    }
    const expression = readDecisionExpression(source);
    if (expression.parseError !== undefined) return { kind: "invalid", message: `does not parse: ${expression.parseError}` };
    const reads = expression.reads.map((read) =>
      resolutionOf(read, site.module ?? firstRoot ?? "", site.importPath, (named) => ({ reason: `it reads ${named}` })),
    );
    return { kind: "expression", expression, reads };
  };
  for (const site of sites) decisionOf(site);

  /** What `resolution` is made of: each read of what computes it, each option of
   *  what chooses it, and each read deciding the choice. */
  const partsOf = (resolution: Resolution | Neutral): readonly (Resolution | Neutral)[] => {
    if (resolution.kind === "derived") return resolution.reads.map((each) => each.resolution);
    if (resolution.kind === "composed") return [...resolution.parts.values()];
    if (resolution.kind !== "chosen") return [];
    const decision = decisionOf(resolution.site);
    return [...(decision.kind === "expression" ? decision.reads.map((each) => each.resolution) : []), ...resolution.options.values()];
  };
  /** Every resolution `from` are made of, themselves included, each once. */
  const everyPartOf = (from: Iterable<Resolution | Neutral>): ReadonlySet<Resolution | Neutral> => {
    const out = new Set<Resolution | Neutral>();
    const visit = (resolution: Resolution | Neutral): void => {
      if (out.has(resolution)) return;
      out.add(resolution);
      for (const part of partsOf(resolution)) visit(part);
    };
    for (const resolution of from) visit(resolution);
    return out;
  };

  // Every projection a root input — or a need — is read through, so one input's
  // presence and its value share one key.
  const projections = new Map<string, Set<string>>();
  const rootReads: { module: string; read: InputRead }[] = [];
  const needResolutions: Extract<Resolution, { kind: "need" }>[] = [];
  const resourceInputsRead = new Set<string>();
  const needProjectionKey = (need: ReachedNeed) => `\0need\0${need.path.join(".")}`;
  /** Every read some choice, template body or consumer of one makes. */
  const made: (Resolution | Neutral)[] = [];
  for (const site of sites) {
    const decision = decisionOf(site);
    if (decision.kind === "expression") made.push(...decision.reads.map((each) => each.resolution));
  }
  // A body choice's module input or need is a configuration dimension, or is
  // computed from some by a library's binding; an open one is left to the body.
  for (const { holder, source, body } of [...consumerReads, ...bodyReads.map((each) => ({ ...each, body: true }))] as readonly (WrittenExpression & { body?: true })[]) {
    for (const read of readDecisionExpression(source).reads) {
      const input = read.class === "input" ? read.read : read.class === "open" ? inputReadThrough(read) : undefined;
      if (input && !(body && input.input === "resources")) made.push(resolveRead(moduleOf(holder) ?? firstRoot ?? "", input, importPathOf(holder)));
    }
  }
  for (const resolution of everyPartOf(made)) {
    if (resolution.kind === "root") {
      rootReads.push({ module: resolution.module, read: resolution.read });
      const key = `${resolution.module}\0${resolution.read.input}.${resolution.read.name}`;
      projections.set(key, (projections.get(key) ?? new Set()).add(projectionName(resolution.read)));
    } else if (resolution.kind === "need") {
      needResolutions.push(resolution);
      const key = needProjectionKey(resolution.need);
      projections.set(key, (projections.get(key) ?? new Set()).add(projectionName(resolution.read)));
    } else if (resolution.kind === "resourceInput") resourceInputsRead.add(resolution.name);
  }
  // One reading per distinct read: every site reading an input shares it.
  const readKey = (module: string, read: InputRead) =>
    `${module}\0${read.input}\0${read.name}\0${read.projection}\0${read.member ?? ""}`;
  const rootReadings = new Map<string, RootReading>();
  // An input is settled against its declaration before the documents are
  // expanded, so one typed through a shape a configuration varies decides nothing.
  let varyingReach: ReturnType<typeof varyingShapeReach> | undefined;
  const varyingShapeOf = (module: string, entry: unknown) =>
    (varyingReach ??= varyingShapeReach(
      sites
        .filter((site) => site.own && decisions.get(site)?.kind !== "literal")
        .map((site) => ({ holder: site.holder, module: site.module })),
      manifests,
      moduleOf,
      (kind, at) => kind !== "Telo.Import" && (kind === "Telo.JsonSchema" || scope?.nameLevel(kind, at) === "type"),
    ))(module, entry);
  const rootReadingOf = (module: string, read: InputRead): RootReading => {
    const key = readKey(module, read);
    let reading = rootReadings.get(key);
    if (!reading) {
      const entry = declarationOf(module, read.input as InputBlock, read.name);
      reading = readRootInput(read, entry, projections.get(`${module}\0${read.input}.${read.name}`) ?? new Set());
      const varying = reading.kind === "dimension" ? varyingShapeOf(module, entry) : undefined;
      if (varying) {
        reading = {
          kind: "open",
          reason:
            `'${read.input}.${read.name}' is typed by '${varying.ref}', ` +
            (varying.ref.endsWith(`/${varying.shape}`) || varying.ref === `!ref ${varying.shape}`
              ? `a named shape that differs between configurations`
              : `which reaches the named shape '${varying.shape}' that differs between configurations`) +
            `, so its value is not settled before boot`,
        };
      }
      rootReadings.set(key, reading);
    }
    return reading;
  };
  const needReadingOf = (resolution: Extract<Resolution, { kind: "need" }>): RootReading =>
    readNeedInput(resolution.read, resolution.need, projections.get(needProjectionKey(resolution.need)) ?? new Set());
  const dimensions: Dimension[] = [];
  const dimensionModule = new Map<string, string>();
  for (const { module, read } of rootReads) {
    const reading = rootReadingOf(module, read);
    if (reading.kind !== "dimension" || dimensionModule.has(reading.dimension.key)) continue;
    dimensions.push(reading.dimension);
    dimensionModule.set(reading.dimension.key, module);
  }
  const needDimensions = new Set<string>();
  for (const resolution of needResolutions) {
    const reading = needReadingOf(resolution);
    if (reading.kind !== "dimension" || needDimensions.has(reading.dimension.key)) continue;
    dimensions.push(reading.dimension);
    needDimensions.add(reading.dimension.key);
  }
  for (const name of resourceInputsRead) dimensions.push(resourceInputDimension(name));
  // The configurations, as a condition: no choice is decided once per
  // configuration, only once per assignment of what its own condition reads.
  const space = new ConditionSpace(dimensions);
  const universe = configurationUniverse(space, dimensions);

  /** The dimension of this reading a resolution is, when it is one. */
  const dimensionOf = (resolution: Resolution | Neutral): Dimension | undefined => {
    if (resolution.kind === "resourceInput") return resourceInputDimension(resolution.name);
    const reading =
      resolution.kind === "root"
        ? rootReadingOf(resolution.module, resolution.read)
        : resolution.kind === "need"
          ? needReadingOf(resolution)
          : undefined;
    return reading?.kind === "dimension" ? reading.dimension : undefined;
  };

  /** One assignment's values, each read and each choice settled once. */
  interface Settling {
    readonly assignment: Assignment;
    readonly found: Map<Resolution, ReadValue>;
    readonly outcomes: Map<ChoiceSite, Outcome>;
  }
  const settlingOf = (assignment: Assignment): Settling => ({ assignment, found: new Map(), outcomes: new Map() });
  /** What a dimension's `value` is to a read of `projection`. */
  const dimensionValue = (dimension: Dimension, value: unknown, projection: InputRead["projection"]): ReadValue => {
    const absent = value === ABSENT || value === null;
    if (projection === "presence") return { value: absent ? null : {} };
    if (projection === "member") return absent ? { value: undefined, ...(dimension.input === "needs" ? { absentNeed: true as const } : {}) } : { value };
    return { value: asDeclared(value, dimension.declaration) };
  };
  /** The open reads of what the importer binds at `at`, each charged to the
   *  binding it is written at: this one, when none nearer the root is. */
  const openAt = (open: readonly OpenRead[], at: BindingAnchor): ReadValue => ({
    open: open.map((each) => (each.binding || each.refused ? each : { ...each, binding: at })),
  });
  /** What `resolution` finds in one assignment. */
  const valueOf = (resolution: Resolution, settling: Settling): ReadValue => {
    let found = settling.found.get(resolution);
    if (!found) settling.found.set(resolution, (found = settle(resolution, settling)));
    return found;
  };
  const settle = (resolution: Resolution, settling: Settling): ReadValue => {
    switch (resolution.kind) {
      case "constant":
        return { value: resolution.value };
      case "open":
        return { open: [resolution] };
      case "resourceInput":
      case "root":
      case "need": {
        const reading = resolution.kind === "root" ? rootReadingOf(resolution.module, resolution.read) : resolution.kind === "need" ? needReadingOf(resolution) : undefined;
        const via = resolution.kind === "resourceInput" ? undefined : resolution.via;
        if (reading?.kind === "open") {
          const open: OpenRead = { reason: reading.reason };
          return via ? openAt([open], via) : { open: [open] };
        }
        const dimension = dimensionOf(resolution);
        if (!dimension) return { value: {} };
        const value = settling.assignment[dimension.key];
        return value === undefined ? { open: [UNDECIDED] } : dimensionValue(dimension, value, resolution.kind === "resourceInput" ? "presence" : resolution.read.projection);
      }
      case "composed": {
        let partial = false;
        const { value } = withReplaced(resolution.value, (part) => {
          const held = resolution.parts.get(part);
          if (!held) return undefined;
          const found = valueOf(held, settling);
          if (!found.open) {
            if (found.partial) partial = true;
            return { value: found.value };
          }
          partial = true;
          return { value: celUnknown(openAt(found.open, resolution.via).open!) };
        });
        return partial ? { value, partial: true } : { value: resolution.built(value) };
      }
      case "chosen": {
        const { site, options, via } = resolution;
        const { branch, open } = outcomeIn(site, settling);
        const option = branch === STAND_IN ? undefined : options.get(branch);
        if (option) return valueOf(option, settling);
        // What the root's choice finds wrong is reported where it is written.
        if (site.own && decidable(site)) return { open: [{ reason: `'${via.named}' is bound behind a choice that is refused`, refused: true }] };
        const behind = `${via.writer} binds it behind a '!${site.tag}' nothing decides before boot`;
        return openAt(open?.map((each) => (each.binding || each.refused ? each : { reason: behind })) ?? [{ reason: behind }], via);
      }
      case "derived": {
        const { writer, expression, reads, projection, via } = resolution;
        const found = evaluateOver(writer.doc, expression.source, reads, writer.owner, settling);
        if ("error" in found) {
          return { open: [{ reason: `${via.writer} binds '${via.named}' to an expression that does not evaluate: ${found.error}`, binding: via }] };
        }
        if (found.open) return openAt(found.open, via);
        if (projection === "presence") return { value: found.value === null || found.value === undefined ? null : {} };
        return found;
      }
    }
  };
  /** `source` evaluated in one assignment over what each of its reads finds, as
   *  written in `doc` of `module`: its value, the open reads it depends on, or
   *  why it does not evaluate. */
  const evaluateOver = (
    doc: ResourceManifest,
    source: string,
    reads: readonly ResolvedRead[],
    module: string,
    settling: Settling,
  ): ReadValue | { readonly error: string } => {
    const activation: Record<string, unknown> = { module: moduleMetadata(module), variables: {}, secrets: {}, needs: {}, resources: {} };
    const findings: InputFinding[] = [];
    let partial = false;
    for (const { read, resolution } of reads) {
      if (resolution.kind === "module" || resolution.kind === "call" || read.class !== "input") continue;
      const found = valueOf(resolution, settling);
      if (found.open || found.partial) partial = true;
      findings.push({ read: read.read, found });
    }
    bindInputReads(activation, findings);
    for (const { read, resolution } of reads) {
      if (read.class !== "open" || resolution.kind !== "open") continue;
      partial = true;
      bindUnknown(activation, read.through, celUnknown([resolution]));
    }
    try {
      return evaluateIn(doc, source, activation, partial);
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  };
  /** What `module`'s inputs and needs hold in one assignment, for what its
   *  choices read of them: one not known is left out. */
  const moduleValuesIn = (module: string, path: readonly string[] | undefined, settling: Settling): InputValues => {
    const values: Record<string, Record<string, unknown>> = { variables: {}, secrets: {}, needs: {}, resources: {} };
    for (const { input, name, reads } of inputsReadBy(module, path)) {
      const held: Record<string, Record<string, unknown>> = {};
      bindInputReads(held, reads.map((read) => ({ read, found: valueOf(resolveRead(module, read, path), settling) })));
      const value = held[input]![name];
      if (!isCelUnknown(value)) values[input]![name] = value;
    }
    return { variables: values.variables!, secrets: values.secrets!, needs: values.needs! };
  };

  /** Why a read a root module's own choice makes is open as written, if it is. */
  const openAsWritten = (resolution: Resolution | Neutral): OpenRead | undefined => {
    if (resolution.kind === "open") return resolution;
    const reading = resolution.kind === "root" ? rootReadingOf(resolution.module, resolution.read) : resolution.kind === "need" ? needReadingOf(resolution) : undefined;
    return reading?.kind === "open" ? { reason: reading.reason } : undefined;
  };
  // A choice refused as written expands to a stand-in in every configuration:
  // an own one making an open read, whatever it would decide.
  const staticallyRefused = new Set<ChoiceSite>();
  const decidable = (site: ChoiceSite): boolean => {
    if (staticallyRefused.has(site)) return false;
    const decision = decisionOf(site);
    if (decision.kind === "invalid") return false;
    return decision.kind === "literal" || !site.own || decision.reads.every(({ resolution }) => openAsWritten(resolution) === undefined);
  };

  // The outcome of every site in every configuration.
  /** `unmatched`: a selector no case takes and no `default:` covers, refused
   *  as not exhaustive and expanded to a stand-in. */
  type Outcome = { value?: unknown; branch: string | null; error?: string; unmatched?: true; open?: readonly OpenRead[] };
  const outcomeIn = (site: ChoiceSite, settling: Settling): Outcome => {
    let outcome = settling.outcomes.get(site);
    if (!outcome) settling.outcomes.set(site, (outcome = decideIn(site, settling)));
    return outcome;
  };
  const decideIn = (site: ChoiceSite, settling: Settling): Outcome => {
    const decision = decisionOf(site);
    if (!decidable(site) || decision.kind === "invalid") return { branch: STAND_IN };
    const found =
      decision.kind === "literal"
        ? { value: decision.value }
        : evaluateOver(site.holder, decision.expression.source, decision.reads, site.module ?? firstRoot ?? "", settling);
    if ("error" in found) return { branch: STAND_IN, error: found.error };
    if (found.open) return { branch: STAND_IN, open: found.open };
    const { value } = found;
    if (valueTypeProblem(site.tag, value) !== undefined) return { value, branch: STAND_IN };
    const branch = branchFor(site, value);
    if (branch === null && site.tag === "switch") return { value, branch: STAND_IN, unmatched: true };
    return { value, branch };
  };

  const diagnostics: ConfigurationDiagnostic[] = [];
  /** Where each site-anchored diagnostic is written, for the stand-in filter. */
  const placed = new Map<ConfigurationDiagnostic, { site: ChoiceSite; keys: readonly (string | number)[] }>();
  /** The refusals that make a choice a stand-in — the one report it is owed. */
  const standInRefusals = new Set<ConfigurationDiagnostic>();
  const reportAt = (
    site: ChoiceSite,
    keys: readonly (string | number)[],
    code: string,
    message: string,
    severity: DiagnosticSeverity = DiagnosticSeverity.Error,
    configurations?: readonly ConditionBlock[],
  ): ConfigurationDiagnostic => {
    const found: ConfigurationDiagnostic = {
      diagnostic: diagnosticAt(site.holder, keys, code, message, severity),
      ...(configurations ? { configurations } : {}),
    };
    diagnostics.push(found);
    placed.set(found, { site, keys });
    return found;
  };
  const refusalAt = (site: ChoiceSite, keys: readonly (string | number)[], code: string, message: string) => {
    standInRefusals.add(reportAt(site, keys, code, message));
  };

  // Structural and static refusals: once, for the root's own choices.
  const refusedBranches: { holder: ResourceManifest; path: string }[] = [];
  const bindingRefusals = new Map<string, AnalysisDiagnostic | undefined>();
  /** An input or a need of a library its importer binds to an open value a
   *  choice needs: refused at the binding, and one a library writes at the
   *  root's import reaching that library, whose own check reports it where it is
   *  written. */
  const bindingRefusal = ({ binding, refused: elsewhere, reason }: OpenRead): AnalysisDiagnostic | undefined => {
    if (!binding || elsewhere) return undefined;
    const key = `${binding.filePath}\0${binding.resource?.name ?? ""}\0${binding.path}`;
    if (!bindingRefusals.has(key)) bindingRefusals.set(key, refusalOfBinding(binding, reason));
    return bindingRefusals.get(key);
  };
  const refusalOfBinding = ({ owner, ownerPath, alias, writer, resource, filePath, path }: BindingAnchor, reason: string): AnalysisDiagnostic | undefined => {
    const message =
      `${writer === "the import" ? `Import '${alias}' binds` : `${writer}, handed to import '${alias}', holds`} ` +
      `a value a choice of the library decides on before boot, ` +
      `but ${reason}. Bind it to a literal, or to an expression reading only inputs whose ` +
      `values are decided before boot (an 'enum', 'const' or boolean variable, a member an ` +
      `'enum' argument binds, a presence test).`;
    const written = { ...(resource ? { resource } : {}), ...(filePath ? { filePath } : {}), path };
    if (roots.has(owner)) return { severity: DiagnosticSeverity.Error, code: "BRANCH_UNDECIDABLE", source: SOURCE, message, data: written };
    let via = importReaching(owner, ownerPath);
    const passed = new Set<WrittenImport>();
    for (let at = ownerPath; via && !roots.has(via.owner) && !passed.has(via); via = importReaching(via.owner, at)) {
      passed.add(via);
      at = at?.slice(0, at.length - via.names.length);
      if (at?.length === 0) at = undefined;
    }
    if (!via || !roots.has(via.owner)) return undefined;
    const source = (via.holder.metadata as { source?: string }).source;
    return importAnchoredDiagnostic(
      "BRANCH_UNDECIDABLE",
      owner,
      { alias: via.names.at(-1)!, ...(source ? { filePath: source } : {}), path: pathOf(via.at), ...(via.resource ? { resource: via.resource } : {}) },
      message,
      written,
    );
  };
  const staticTypes = new Map<ChoiceSite, CelType | undefined>();
  const globals = buildKernelGlobalsIndex(listRequests(manifests as ResourceManifest[]));
  for (const site of sites) {
    const decision = decisions.get(site)!;
    const conditionKeys = [...site.keys, site.tag];
    const label = `'!${site.tag}'`;
    const what = site.tag === "if" ? "condition" : "selector";
    if (site.declaration) {
      const scopeMember = !atDocumentPosition(site);
      for (const [branch, keys] of branchesOf(site)) {
        const problem = declarationBranchProblem(valueAt(site.sentinel, keys), scopeMember);
        if (problem && site.own) {
          refusedBranches.push({ holder: site.holder, path: pathOf([...site.keys, ...keys]) });
          reportAt(site, [...site.keys, ...keys], "BRANCH_CASE_INVALID",
            `The ${describeBranch(branch)} of ${label} at a declaration position ${problem}. Each branch is one ` +
              `unnamed resource declaration — '{ kind, …fields }' — or a nested '!if' / '!switch' whose ` +
              `branches are; the tag's own 'metadata' names it once for every branch.`);
        }
      }
    }
    if (decision.kind === "invalid") {
      if (site.own) refusalAt(site, conditionKeys, "BRANCH_CONDITION_INVALID", `The ${what} of ${label} ${decision.message}`);
      continue;
    }
    if (decision.kind === "literal") {
      const problem = valueTypeProblem(site.tag, decision.value);
      if (problem) staticallyRefused.add(site);
      if (problem && site.own) refusalAt(site, conditionKeys, "BRANCH_CONDITION_INVALID", `The ${what} of ${label} ${problem}`);
      staticTypes.set(site, celTypeOfValue(decision.value));
      continue;
    }
    // The engine's verdict on the expression, typed against the module's inputs
    // and read against the module's own names, so a module call is one.
    const names = scope?.moduleNames(site.holder);
    const contextSchema = globals.forResource(site.holder, pathOf(site.keys));
    const analysis = celEngine.analyze(decision.expression.source, {
      celEnv: loadTimeRootsEnvironment(names ? moduleNamesEnvironment(ruleEnv(), names) : ruleEnv(), contextSchema, site.holder),
      contextSchema,
      // The roots that exist before boot are declared, so any other name is the
      // engine's unknown identifier rather than an undecidable read.
      rootsDeclared: true,
      ...(names ? { moduleNames: names } : {}),
    } as never);
    staticTypes.set(site, analysis.checkedType);
    let refused = false;
    const refuse = (message: string) => {
      refused = true;
      if (site.own) refusalAt(site, conditionKeys, "BRANCH_CONDITION_INVALID", message);
    };
    // The engine's verdict keeps its own code and fix.
    for (const diagnostic of analysis.diagnostics) {
      if (diagnostic.severity === "warning") continue;
      refused = true;
      if (!site.own) continue;
      const found = reportAt(site, conditionKeys, diagnostic.code ?? "ENGINE_DIAGNOSTIC", `The ${what} of ${label}: ${diagnostic.message}`);
      if (diagnostic.fix) (found.diagnostic.data as Record<string, unknown>).fix = diagnostic.fix;
      standInRefusals.add(found);
    }
    for (const call of analysis.calls) {
      const forbidden = forbiddenCatalogCall(call);
      if (!forbidden) continue;
      refuse(
        forbidden === "runtime-host"
          ? `The ${what} of ${label}: ${runtimeHostReason(call.name)}, so it cannot be decided before boot.`
          : `The ${what} of ${label} calls '${call.name}()', which re-evaluates per call; a choice ` +
              `decided before boot must read the same value in every check.`,
      );
    }
    // A module call is decided by its callee: one the analyzer can run is
    // evaluated, any other refused, naming the chain to the leaf.
    const calledNames = new Set<string>();
    for (const read of decision.expression.reads) {
      if (read.class !== "call" || calledNames.has(read.qualified)) continue;
      calledNames.add(read.qualified);
      const refusal = callRefusal(site.holder, read.qualified);
      if (refusal) refuse(`The ${what} of ${label} calls '${read.qualified}', which ${refusal}.`);
    }
    const typeProblem = analysis.checkedType ? staticTypeProblem(site.tag, analysis.checkedType) : undefined;
    if (typeProblem && !refused) refuse(`The ${what} of ${label} ${typeProblem}`);
    if (refused) staticallyRefused.add(site);
    // Every open read the condition makes, named in one report.
    const openReasons: string[] = [];
    for (const { resolution } of site.own ? decision.reads : []) {
      const open = openAsWritten(resolution);
      if (open && !openReasons.includes(open.reason)) openReasons.push(open.reason);
    }
    if (openReasons.length === 0 || refused) continue;
    refusalAt(site, conditionKeys, "BRANCH_UNDECIDABLE",
      `The ${what} of ${label} is decided before boot, but ${joinClauses(openReasons)}. A choice reads only ` +
        `literals, 'module.<field>', a call to a module function written in CEL, the whole value of a ` +
        `'variables:' entry declared 'enum', 'const' or 'type: boolean', a member its declaration binds ` +
        `to an 'enum' or 'const' argument, an input's presence ('… != null', for an entry declaring ` +
        `'default: null'), the presence of an optional need ('needs.<name> != null') or resource input ` +
        `('resources.<name> != null'), or a member its need type's field binds to an 'enum' or 'const' argument.`);
  }

  // The name a declaration-position choice declares is one entry of its
  // namespace in every configuration, judged here once.
  const names = nameTableDiagnostics(sites, manifests, documents, moduleOf, isOwn, scope);
  for (const diagnostic of names.diagnostics) diagnostics.push({ diagnostic });
  refusedBranches.push(...names.refusedBranches);

  // The dimensions a site's condition reads: through a binding, the
  // importer's it is evaluated over.
  const footprintOf = (site: ChoiceSite): ReadonlySet<string> => {
    const decision = decisionOf(site);
    return decision.kind === "expression" ? dimensionsRead(decision.reads.map((each) => each.resolution)) : new Set();
  };
  /** The dimensions what `resolutions` find is decided over. */
  const dimensionsRead = (resolutions: Iterable<Resolution | Neutral>): ReadonlySet<string> => {
    const out = new Set<string>();
    for (const resolution of everyPartOf(resolutions)) {
      const dimension = dimensionOf(resolution);
      if (dimension) out.add(dimension.key);
    }
    return out;
  };
  // The domains of each space a footprint is assigned over, by key.
  const domainsOf = new WeakMap<ConditionSpace, ReadonlyMap<string, readonly unknown[]>>();
  /** Every assignment of the dimensions `footprint` names over `over`'s
   *  domains, in dimension order: one per combination of what is read, never
   *  per configuration. */
  const partialsOf = (footprint: ReadonlySet<string>, over: ConditionSpace): Record<string, unknown>[] => {
    let domains = domainsOf.get(over);
    if (!domains) domainsOf.set(over, (domains = new Map(over.dimensions.map((d) => [d.key, d.values]))));
    let partials: Record<string, unknown>[] = [{}];
    for (const dimension of dimensions) {
      const values = footprint.has(dimension.key) ? domains.get(dimension.key) : undefined;
      if (!values) continue;
      partials = partials.flatMap((partial) => values.map((value) => ({ ...partial, [dimension.key]: value })));
    }
    return partials;
  };
  // Each choice's outcomes, decided once per assignment of the dimensions its
  // own condition reads, each under the configurations reaching the choice
  // that give it — in the order of the first configuration each holds in.
  /** A configuration's place in enumeration order. */
  const rankOf = (a: Assignment): number[] => dimensions.map((d) => d.values.indexOf(a[d.key]));
  const earlier = (x: readonly number[], y: readonly number[]): number => {
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
    return 0;
  };
  type Reached = { readonly outcome: Outcome; readonly condition: Condition; readonly first: readonly number[] };
  const reached = new Map<ChoiceSite, readonly Reached[]>();
  const reachOf = new Map<ChoiceSite, Condition>();
  for (const site of sites) {
    let within = universe;
    if (site.parent) {
      within = FALSE;
      for (const entry of reached.get(site.parent.site) ?? []) {
        if (entry.outcome.branch === site.parent.branch) within = space.or(within, entry.condition);
      }
    }
    reachOf.set(site, within);
    const entries: Reached[] = [];
    if (within !== FALSE) {
      for (const partial of partialsOf(footprintOf(site), space)) {
        const condition = space.and(within, space.assignment(partial));
        if (condition === FALSE) continue;
        entries.push({
          outcome: outcomeIn(site, settlingOf(partial)),
          condition,
          first: rankOf(space.firstAssignment(condition) as Assignment),
        });
      }
      entries.sort((a, b) => earlier(a.first, b.first));
    }
    reached.set(site, entries);
  }
  /** Where a condition holds, as a finding's configurations; none for all. */
  const scoped = (condition: Condition) => (condition === universe ? undefined : space.cover(condition, universe));
  // What an import binds openly is refused where a choice of the library's
  // exported declarations it is reached at needs it.
  const needed = new Map<AnalysisDiagnostic, Condition>();
  for (const site of sites) {
    if (site.own) continue;
    for (const { outcome, condition } of reached.get(site)!) {
      for (const open of outcome.open ?? []) {
        const refusal = bindingRefusal(open);
        if (refusal) needed.set(refusal, space.or(needed.get(refusal) ?? FALSE, condition));
      }
    }
  }
  for (const [diagnostic, condition] of needed) {
    const configurations = scoped(condition);
    diagnostics.push({ diagnostic, ...(configurations ? { configurations } : {}) });
  }
  const unreachable: UnreachableBranch[] = [];
  for (const site of sites) {
    if (!site.own || !decidable(site)) continue;
    const outcomes = reached.get(site)!;
    if (outcomes.length === 0) continue;
    const label = `'!${site.tag}'`;
    const what = site.tag === "if" ? "condition" : "selector";
    const errors = new Map<string, Condition>();
    const invalid = new Map<string, Condition>();
    const unmatched = new Map<string, Condition>();
    const taken = new Set<string>();
    const held = (into: Map<string, Condition>, at: string, condition: Condition) =>
      into.set(at, space.or(into.get(at) ?? FALSE, condition));
    for (const { outcome, condition } of outcomes) {
      if (outcome.error !== undefined) {
        held(errors, outcome.error, condition);
        continue;
      }
      const problem = valueTypeProblem(site.tag, outcome.value);
      if (problem) {
        held(invalid, problem, condition);
        continue;
      }
      if (outcome.unmatched) held(unmatched, describeSelectorValue(outcome.value), condition);
      else if (outcome.branch !== null) taken.add(outcome.branch);
    }
    for (const [message, condition] of errors) {
      reportAt(site, [...site.keys, site.tag], "BRANCH_CONDITION_INVALID", `The ${what} of ${label} throws: ${message}`, DiagnosticSeverity.Error, scoped(condition));
    }
    for (const [message, condition] of invalid) {
      reportAt(site, [...site.keys, site.tag], "BRANCH_CONDITION_INVALID", `The ${what} of ${label} ${message}`, DiagnosticSeverity.Error, scoped(condition));
    }
    for (const [shown, condition] of unmatched) {
      reportAt(site, site.keys, "BRANCH_NOT_EXHAUSTIVE",
        `${label} selects no case for ${shown} and has no 'default:'. Add a case for it, or a ` +
          `'default:'; absence decided by a selector is written as an enclosing '!if'.`,
        DiagnosticSeverity.Error, scoped(condition));
    }
    if (errors.size > 0 || invalid.size > 0) continue;
    // Case keys read as the selector's type.
    const invalidCases = new Set<string>();
    if (site.tag === "switch") {
      const type = staticTypes.get(site);
      const valueType =
        type && type.kind !== "dyn" ? type : outcomes.map(({ outcome }) => celTypeOfValue(outcome.value)).find(Boolean);
      const cases = (site.sentinel as Record<string, unknown>).cases;
      if (cases && typeof cases === "object" && !Array.isArray(cases)) {
        for (const caseKey of Object.keys(cases)) {
          if (caseKeyValue(caseKey, valueType) !== undefined) continue;
          invalidCases.add(`case:${caseKey}`);
          reportAt(site, [...site.keys, "cases", caseKey], "BRANCH_CASE_KEY_INVALID",
            `Case '${caseKey}' of ${label} is not a value of the selector's type '${valueType === undefined ? "undefined" : formatType(valueType, true)}'` +
              (isPrimitive(valueType, "int")
                ? ` — an integer case is its decimal literal ('1', never '01').`
                : isPrimitive(valueType, "bool")
                  ? ` — a boolean case is 'true' or 'false'.`
                  : `.`));
        }
      }
    }
    const baseline = space.firstAssignment(reachOf.get(site)!) as Assignment;
    for (const [branch, keys] of branchesOf(site)) {
      if (taken.has(branch) || invalidCases.has(branch)) continue;
      const forcing: Decisions = new Map([[site.sentinel, branch]]);
      unreachable.push({ site, branch, keys: [...site.keys, ...keys], baseline, forcing, world: World.deadBranch(baseline, forcing) });
      reportAt(site, [...site.keys, ...keys], "BRANCH_CASE_UNREACHABLE",
        `The ${describeBranch(branch)} of ${label} is taken in no configuration` +
          (site.tag === "if"
            ? ` — its condition is the same in every one.`
            : ` — no value the selector can hold selects it.`) +
          ` It is still checked.`,
        DiagnosticSeverity.Warning);
    }
  }

  // A choice nothing decides is judged only by its own refusal: what is
  // reported at or beneath it is dropped until its condition is fixed.
  const staticStandIns = sites.filter((site) => !decidable(site));
  const reported =
    staticStandIns.length === 0
      ? diagnostics
      : diagnostics.filter((found) => {
          if (standInRefusals.has(found)) return true;
          const at = placed.get(found);
          if (!at) return true;
          const path = pathOf(at.keys);
          return !staticStandIns.some(
            (site) => site.holder === at.site.holder && isAtOrUnder(path, pathOf(site.keys)),
          );
        });

  const decide = (assignment: Assignment): Decisions => {
    const settling = settlingOf(assignment);
    const out = new Map<ExpansionSentinel, string | null>();
    for (const site of sites) out.set(site.sentinel, outcomeIn(site, settling).branch);
    return out;
  };

  // Inside a branch no configuration takes, a choice's options its baseline
  // does not take are checked too: each at that baseline with it forced beside
  // the options on the way, the options beneath it in turn.
  const childrenOf = new Map<ChoiceSite, ChoiceSite[]>();
  for (const site of sites) {
    if (site.parent) childrenOf.set(site.parent.site, [...(childrenOf.get(site.parent.site) ?? []), site]);
  }
  const checkedDead: UnreachableBranch[] = [];
  for (const entry of unreachable) {
    checkedDead.push(entry);
    const decided = decide(entry.baseline);
    const visit = (site: ChoiceSite, branch: string, forcing: Decisions): void => {
      for (const child of childrenOf.get(site) ?? []) {
        if (child.parent!.branch !== branch) continue;
        const taken = decided.get(child.sentinel);
        // A choice standing in there claims nothing beneath it.
        if (taken === STAND_IN) continue;
        for (const [option, keys] of branchesOf(child)) {
          if (option === taken) {
            visit(child, option, forcing);
            continue;
          }
          const forced = new Map(forcing).set(child.sentinel, option);
          checkedDead.push({ site: child, branch: option, keys: [...child.keys, ...keys], baseline: entry.baseline, forcing: forced, world: World.deadBranch(entry.baseline, forced) });
          visit(child, option, forced);
        }
      }
    };
    visit(entry.site, entry.branch, entry.forcing);
  }

  const standIns = (space: ConditionSpace): StandInConstruct[] => {
    const conditions = branchConditions(space);
    return sites
      .filter((site) => !refused.has(site.sentinel))
      .flatMap((site) => {
        const condition = conditions.get(site.sentinel)?.get(STAND_IN) ?? FALSE;
        return condition === FALSE ? [] : [{ holder: site.holder, path: pathOf(site.keys), sentinel: site.sentinel, condition }];
      });
  };

  const decidedInputsOf = (
    module: string,
    path: readonly string[] | undefined,
    settling: Settling,
  ): DecidedInputs | undefined => {
    const { assignment } = settling;
    const variables = new Map<string, DecidedInput>();
    const secrets = new Map<string, DecidedInput>();
    const chains = new Map<string, unknown>();
    const present = new Set<string>();
    const needs = new Map<string, Map<string, Map<string, unknown>>>();
    const blockOf = (input: InputBlock) => (input === "variables" ? variables : secrets);
    const addMember = (input: InputBlock, name: string, parameter: string, member: string, value: unknown) => {
      const block = blockOf(input);
      const known = block.get(name);
      const members = new Map(known && "members" in known ? known.members : []);
      members.set(parameter, value);
      block.set(name, { members });
      chains.set(`${input}.${name}.${member}`, value);
      present.add(`${input}.${name}`);
    };
    const addWhole = (input: InputBlock, name: string, value: unknown) => {
      blockOf(input).set(name, { whole: value });
      chains.set(`${input}.${name}`, value);
      present.add(`${input}.${name}`);
    };
    const addNeedMember = (name: string, field: string, declaration: Record<string, unknown>, member: string, value: unknown) => {
      const parameter = parameterFor(declaration, member);
      if (!parameter) return;
      const byField = needs.get(name) ?? new Map<string, Map<string, unknown>>();
      needs.set(name, byField);
      byField.set(field, new Map(byField.get(field) ?? []).set(parameter, value));
      chains.set(`needs.${name}.${field}.${member}`, value);
    };
    if (roots.has(module)) {
      for (const dimension of dimensions) {
        const value = assignment[dimension.key];
        if (dimension.input === "resources") {
          if (value === PRESENT) present.add(dimension.key);
          continue;
        }
        if (dimension.input === "needs") {
          // The module's own need: one its analysis is the root of.
          if (dimension.needPath?.length !== 1 || value === null || value === undefined || value === ABSENT) continue;
          const name = dimension.needPath[0]!;
          present.add(`needs.${name}`);
          if (dimension.projection !== "member") continue;
          addNeedMember(name, dimension.field!, dimension.declaration, dimension.member!, value);
          continue;
        }
        if (dimensionModule.get(dimension.key) !== module || value === null || value === undefined) continue;
        if (dimension.projection === "presence") {
          if (value === PRESENT) present.add(`${dimension.input}.${dimension.name}`);
        } else if (dimension.projection === "whole") addWhole(dimension.input, dimension.name, value);
        else {
          const parameter = parameterFor(dimension.declaration, dimension.member!);
          if (parameter) addMember(dimension.input, dimension.name, parameter, dimension.member!, value);
        }
      }
    } else {
      const values = moduleValuesIn(module, path, settling);
      for (const { input, name, reads } of inputsReadBy(module, path)) {
        if (input === "resources") continue;
        const held = values[input][name];
        if (held === null || held === undefined) continue;
        present.add(`${input}.${name}`);
        if (input === "needs") {
          const fields = needReachOf(module, path, name)?.fields ?? {};
          for (const { projection, field, member } of reads) {
            const declaration = projection === "member" ? fields[field!] : undefined;
            const value = (held as Record<string, unknown>)[field!];
            if (!declaration || value === null || value === undefined || isCelUnknown(value) || !memberDomain(declaration, member!)) continue;
            const read = memberIn(declaration, value, member!);
            if (read !== null && read !== undefined && !isCelUnknown(read)) addNeedMember(name, field!, declaration, member!, read);
          }
          continue;
        }
        const declaration = declarationOf(module, input, name);
        if (!declaration) continue;
        for (const { projection, member } of reads) {
          if (projection === "whole" && wholeDomain(input, declaration)) addWhole(input, name, typeof held === "bigint" ? Number(held) : held);
          if (projection !== "member") continue;
          const parameter = parameterFor(declaration, member!);
          if (!parameter || !memberDomain(declaration, member!)) continue;
          const read = memberIn(declaration, held, member!);
          if (read !== null && read !== undefined && !isCelUnknown(read)) addMember(input, name, parameter, member!, read);
        }
      }
    }
    return variables.size > 0 || secrets.size > 0 || present.size > 0
      ? { variables, secrets, chains, present, needs }
      : undefined;
  };

  const narrowing = (assignment: Assignment): InputNarrowing => {
    const settling = settlingOf(assignment);
    const cache = new Map<string, DecidedInputs | undefined>();
    return (module, path) => {
      const owner = module ?? firstRoot;
      if (!owner) return undefined;
      const key = instanceKey(owner, path);
      if (!cache.has(key)) cache.set(key, decidedInputsOf(owner, path, settling));
      return cache.get(key);
    };
  };

  const dimensionKeys = new Set(dimensions.map((d) => d.key));
  /** The reads `source`, written in `holder`, makes: resolved there, one past an
   *  optional member or an index as the whole of what it takes. */
  const readsOf = (holder: ResourceManifest, source: string): readonly ResolvedRead[] => {
    const module = moduleOf(holder) ?? firstRoot ?? "";
    const path = importPathOf(holder);
    return readDecisionExpression(source).reads.map((read) => {
      const through = read.class === "open" ? inputReadThrough(read) : undefined;
      return through
        ? { read: { class: "input", read: through }, resolution: resolveRead(module, through, path) }
        : resolutionOf(read, module, path, (named) => ({ reason: `it reads ${named}` }));
    });
  };
  /** `source`'s value over one assignment, its reads resolved once for all. */
  const evaluatorOf = (holder: ResourceManifest, source: string): { readonly footprint: ReadonlySet<string>; valueIn(assignment: Assignment): ReadValue } => {
    const written = readDecisionExpression(source);
    // What a function answers is read nowhere.
    if (written.parseError !== undefined || written.reads.some((read) => read.class === "call")) {
      return { footprint: new Set(), valueIn: () => ({ open: [UNDECIDED] }) };
    }
    const reads = readsOf(holder, source);
    const module = moduleOf(holder) ?? firstRoot ?? "";
    return {
      footprint: dimensionsRead(reads.map((each) => each.resolution)),
      valueIn: (assignment) => {
        const found = evaluateOver(holder, source, reads, module, settlingOf(assignment));
        return "error" in found ? { open: [{ reason: `it does not evaluate: ${found.error}` }] } : found;
      },
    };
  };
  const valueIn = (holder: ResourceManifest, source: string, assignment: Assignment) => evaluatorOf(holder, source).valueIn(assignment);
  const partialOutcomes = (holder: ResourceManifest, source: string, space: ConditionSpace): readonly HeldReadValue[] => {
    const { footprint, valueIn } = evaluatorOf(holder, source);
    return outcomesOver(footprint, space, valueIn)!;
  };

  const readValueIn = (holder: ResourceManifest, read: ModuleRead, assignment: Assignment): ReadValue | undefined =>
    read.class === "module"
      ? valueIn(holder, read.chain, assignment)
      : valueOf(resolveRead(moduleOf(holder) ?? firstRoot ?? "", read.read, importPathOf(holder)), settlingOf(assignment));
  const readOutcomes = (holder: ResourceManifest, read: ModuleRead, space: ConditionSpace) =>
    outcomesOver(
      read.class === "module" ? new Set() : dimensionsRead([resolveRead(moduleOf(holder) ?? firstRoot ?? "", read.read, importPathOf(holder))]),
      space,
      (assignment) => readValueIn(holder, read, assignment),
    );
  const valueOutcomes = (holder: ResourceManifest, source: string, space: ConditionSpace) => {
    if (readDecisionExpression(source).reads.some((read) => read.class !== "input" && read.class !== "module")) return undefined;
    const outcomes = partialOutcomes(holder, source, space);
    return outcomes.some((each) => each.open) ? undefined : outcomes.map(({ value, condition }) => ({ value, condition }));
  };
  /** Everything `foundAt` gives over `space`, each where it does: once per
   *  assignment of the dimensions `footprint` names; undefined where it gives
   *  nothing for one. */
  const outcomesOver = (
    footprint: ReadonlySet<string>,
    space: ConditionSpace,
    foundAt: (assignment: Assignment) => ReadValue | undefined,
  ): readonly HeldReadValue[] | undefined => {
    const out = new Map<string, HeldReadValue>();
    for (const partial of partialsOf(footprint, space)) {
      const found = foundAt(partial);
      if (!found) return undefined;
      const text = JSON.stringify([stableText(found.value), found.open ?? null]);
      const condition = space.assignment(partial);
      const known = out.get(text);
      out.set(text, known ? { ...known, condition: space.or(known.condition, condition) } : { ...found, condition });
    }
    return [...out.values()];
  };

  const inputRead = (holder: ResourceManifest, read: InputRead): InputReadReading => {
    if (read.input === "resources") return { kind: "open" };
    const resolution = resolveRead(moduleOf(holder) ?? firstRoot ?? "", read, importPathOf(holder));
    if (resolution.kind !== "constant" && resolution.kind !== "root" && resolution.kind !== "need") return { kind: "open" };
    const dimension = dimensionOf(resolution);
    if (!dimension) return openAsWritten(resolution) ? { kind: "open" } : { kind: "constant" };
    return dimensionKeys.has(dimension.key) ? { kind: "dimension", dimension } : { kind: "open" };
  };
  const inputValuesIn = (holder: ResourceManifest, assignment: Assignment) => {
    return moduleValuesIn(moduleOf(holder) ?? firstRoot ?? "", importPathOf(holder), settlingOf(assignment));
  };

  const branchConditions = (space: ConditionSpace): BranchConditions => {
    const out = new Map<ExpansionSentinel, Map<string | null, Condition>>();
    for (const site of sites) {
      const branches = new Map<string | null, Condition>();
      out.set(site.sentinel, branches);
      if (!decidable(site)) {
        branches.set(STAND_IN, TRUE);
        continue;
      }
      const footprint = footprintOf(site);
      for (const partial of partialsOf(footprint, space)) {
        const branch = outcomeIn(site, settlingOf(partial)).branch;
        branches.set(branch, space.or(branches.get(branch) ?? FALSE, space.assignment(partial)));
      }
    }
    return out;
  };

  const decisionsIn = (documents: readonly ResourceManifest[], space: ConditionSpace): InstanceDecisions => {
    const branches = new Map<ExpansionSentinel, Map<string | null, Condition>>();
    const undecided = new Map<ExpansionSentinel, { open: readonly OpenRead[]; condition: Condition }[]>();
    for (const site of ownChoicesOf(documents)) {
      const taken = new Map<string | null, Condition>();
      const open: { open: readonly OpenRead[]; condition: Condition }[] = [];
      for (const partial of partialsOf(footprintOf(site), space)) {
        const outcome = outcomeIn(site, settlingOf(partial));
        const condition = space.assignment(partial);
        if (outcome.branch === STAND_IN) open.push({ open: outcome.open ?? [UNDECIDED], condition });
        else taken.set(outcome.branch, space.or(taken.get(outcome.branch) ?? FALSE, condition));
      }
      branches.set(site.sentinel, taken);
      if (open.length > 0) undecided.set(site.sentinel, open);
    }
    return { branches, undecided };
  };
  const readsOpenBinding = (also: readonly WrittenExpression[]): boolean => {
    const read = new Set<Resolution | Neutral>(made);
    for (const { holder, source } of also) for (const each of readsOf(holder, source)) read.add(each.resolution);
    for (const resolution of read) {
      if (resolution.kind === "module" || resolution.kind === "call" || resolution.kind === "constant") continue;
      for (const partial of partialsOf(dimensionsRead([resolution]), space)) {
        const found = valueOf(resolution, settlingOf(partial));
        if (found.open ? found.open.some((open) => open.binding && !open.refused) : found.partial) return true;
      }
    }
    return false;
  };

  const inputDimensions = (
    module: string | undefined,
    importPath: readonly string[] | undefined,
    input: ReadBlock,
    name?: string,
  ): readonly Dimension[] => {
    const owner = module ?? firstRoot;
    if (!owner) return [];
    if (!roots.has(owner)) {
      // Decided through the import's bindings, when the reading decides it at all.
      const decided = inputsReadBy(owner, importPath).filter((r) => r.input === input).map((r) => r.name);
      return decided.some((n) => name === undefined || n === name) ? dimensions : [];
    }
    return dimensions.filter((dimension) => {
      if (dimension.input !== input) return false;
      if (input === "needs") return name === undefined || dimension.needPath?.[0] === name;
      if (input === "resources") return name === undefined || dimension.name === name;
      return dimensionModule.get(dimension.key) === owner && (name === undefined || dimension.name === name);
    });
  };

  const narrowable = new Map<string, Map<string, { input: ReadBlock; name: string }>>();
  const narrowableChains = (module: string | undefined, importPath: readonly string[] | undefined) => {
    const owner = module ?? firstRoot;
    if (!owner) return new Map();
    const key = instanceKey(owner, importPath);
    const known = narrowable.get(key);
    if (known) return known;
    const out = new Map<string, { input: ReadBlock; name: string }>();
    if (roots.has(owner)) {
      for (const dimension of dimensions) {
        if (dimension.projection === "presence") continue;
        if (dimension.input === "needs") {
          if (dimension.needPath?.length !== 1 || dimension.projection !== "member") continue;
          const name = dimension.needPath[0]!;
          out.set(`needs.${name}.${dimension.field}.${dimension.member}`, { input: "needs", name });
          continue;
        }
        if (dimensionModule.get(dimension.key) !== owner) continue;
        const chain = dimension.projection === "whole" ? `${dimension.input}.${dimension.name}` : `${dimension.input}.${dimension.name}.${dimension.member}`;
        out.set(chain, { input: dimension.input, name: dimension.name });
      }
    } else {
      for (const { input, name, reads } of inputsReadBy(owner, importPath)) {
        if (input === "resources") continue;
        for (const { projection, field, member } of reads) {
          if (projection === "whole" && input !== "needs") out.set(`${input}.${name}`, { input, name });
          if (projection === "member") out.set([input, name, ...(field !== undefined ? [field] : []), member].join("."), { input, name });
        }
      }
    }
    narrowable.set(key, out);
    return out;
  };

  return {
    sites,
    dimensions,
    branchConditions,
    inputDimensions,
    narrowableChains,
    diagnostics: reported,
    decide,
    narrowing,
    standIns,
    unreachable: checkedDead,
    refusedBranches,
    valueIn,
    valueOutcomes,
    partialOutcomes,
    readValueIn,
    readOutcomes,
    bindingRefusal,
    decisionsIn,
    readsOpenBinding,
    inputRead,
    inputValuesIn,
    misreadNeed: (holder, read, taken) => misreadNeed(moduleOf(holder) ?? firstRoot ?? "", importPathOf(holder), read, taken),
  };
}

/** Why an expression no configuration was asked about decides nothing. */
const UNDECIDED: OpenRead = { reason: "no configuration decides it" };

/** A literal as an entry or a field declared `declaration` holds it. */
function declaredValue(value: unknown, declaration: Record<string, unknown>): unknown {
  const slot = typeof value === "string" || (value && typeof value === "object") ? membersSlotOf(declaration) : undefined;
  const built = slot && readWrittenMembers(slot, value);
  return built && "value" in built ? built.value : asDeclared(value, declaration);
}

/** An expression and the declaration holding it. */
export interface WrittenExpression {
  readonly holder: ResourceManifest;
  readonly source: string;
}

/** The condition or selector of every `!if` / `!switch` a template
 *  definition's body holds, as written in it. */
export function bodyChoiceSources(manifests: readonly ResourceManifest[]): WrittenExpression[] {
  const out: WrittenExpression[] = [];
  for (const definition of manifests) {
    if (definition.kind !== "Telo.Definition") continue;
    const visit = (value: unknown): void => {
      if (value === null || typeof value !== "object" || isTaggedSentinel(value) || isCompiledValue(value)) return;
      const tag = isExpansionSentinel(value) ? expansionTagOf(value) : undefined;
      if (tag === "if" || tag === "switch") {
        const source = expressionSource((value as Record<string, unknown>)[tag]);
        if (source !== undefined) out.push({ holder: definition, source });
      }
      for (const field of Array.isArray(value) ? value : Object.values(value)) visit(field);
    };
    for (const field of TEMPLATE_BODY_FIELDS) visit((definition as Record<string, unknown>)[field]);
  }
  return out;
}

/** Every `!if` / `!switch` `documents` write outside a template body, each
 *  read in the instance its document is stamped with. */
export function ownChoicesOf(documents: readonly ResourceManifest[]): ChoiceSite[] {
  return collectSites(
    documents.filter((m) => !isExpansionSentinel(m)),
    documents.filter((m) => isExpansionSentinel(m)),
    (m) => (m.metadata as { module?: string } | undefined)?.module,
    () => false,
  );
}

/** The condition or selector each of `choices` is decided by, a literal's left out. */
export function ownChoiceSources(choices: readonly Pick<ChoiceSite, "sentinel" | "tag" | "holder">[]): WrittenExpression[] {
  return choices.flatMap(({ sentinel, tag, holder }) => {
    const source = expressionSource((sentinel as Record<string, unknown>)[tag]);
    return source === undefined ? [] : [{ holder, source }];
  });
}

/** The value of `source` when it reads nothing but the module's own names. */
function moduleOnlyValue(source: string): { value: unknown } | undefined {
  const expression = readDecisionExpression(source);
  if (expression.parseError !== undefined || expression.reads.some((r) => r.class !== "module")) return undefined;
  try {
    return { value: evaluate(source, { module: {} }) };
  } catch {
    return undefined;
  }
}

/** A value as text, its map keys in order: equal values, equal texts; none for
 *  no value. */
function stableText(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, v) =>
    typeof v === "bigint"
      ? `${v}n`
      : v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
        : v,
  );
}

/** `a`, `a and b`, `a; b; and c` — clauses joined into one sentence. */
function joinClauses(clauses: readonly string[]): string {
  if (clauses.length <= 1) return clauses[0] ?? "";
  if (clauses.length === 2) return `${clauses[0]}, and ${clauses[1]}`;
  return `${clauses.slice(0, -1).join("; ")}; and ${clauses[clauses.length - 1]}`;
}

function isAtOrUnder(path: string, prefix: string): boolean {
  if (prefix === "") return true;
  return path === prefix || path.startsWith(`${prefix}.`) || path.startsWith(`${prefix}[`);
}

/** The value type parameter a members declaration binds to `member`. */
function parameterFor(declaration: Record<string, unknown>, member: string): string | undefined {
  return membersSlotOf(declaration)?.entry.parameters.find((p) => (p as { member?: string }).member === member)
    ?.name;
}

/** The declaration a place is in, as a finding's `data.resource` names it. */
function placedIn(declaration: ResourceManifest): { kind: string; name: string } {
  return { kind: declaration.kind ?? (expansionTagLabel(declaration) as string), name: declaration.metadata?.name as string };
}

/** The value of `member` in one an activation holds: a value built, or the plain
 *  map standing in for one. */
function memberIn(declaration: Record<string, unknown>, value: unknown, member: string): unknown {
  return value && typeof value === "object" && !isUrlLike(value)
    ? (value as Record<string, unknown>)[member]
    : memberOfValue(declaration, value, member);
}

/** A built value of a members type, as opposed to the plain map standing in
 *  for one in an activation. */
function isUrlLike(value: object): boolean {
  return Object.getOwnPropertySymbols(value).length > 0;
}

/** `resolution` as read through the importer binding `at`, unless a binding
 *  nearer the root already carries it. */
function carriedThrough(at: BindingAnchor, resolution: Resolution): Resolution {
  if (resolution.kind === "root" || resolution.kind === "need") return resolution.via ? resolution : { ...resolution, via: at };
  if (resolution.kind === "open") return resolution.binding || resolution.refused ? resolution : { ...resolution, binding: at };
  return resolution;
}

/** The `!cel` source a value holds, or undefined when it holds another tag. */
function expressionSource(value: unknown): string | undefined {
  if (isTaggedSentinel(value)) return value.engine === CEL_ENGINE ? value.source : undefined;
  if (isCompiledValue(value)) return typeof value.source === "string" ? value.source : undefined;
  return undefined;
}

export function evaluate(source: string, activation: Record<string, unknown>, moduleNames?: ReadonlySet<string>): unknown {
  const compiled = compileRuleCondition(source, moduleNames);
  if ("reason" in compiled) throw new Error(compiled.reason);
  return compiled.parsed(activation);
}

/** {@link evaluate} where `activation` holds values not known: the value, or
 *  every open read it depends on. */
export function evaluatePartially(source: string, activation: Record<string, unknown>, moduleNames?: ReadonlySet<string>): { readonly value: unknown } | { readonly open: readonly OpenRead[] } {
  const compiled = compileRuleCondition(source, moduleNames);
  if ("reason" in compiled) throw new Error(compiled.reason);
  const answer = compiled.partially(activation);
  return "unknown" in answer ? { open: answer.unknown as readonly OpenRead[] } : { value: answer.value };
}

/** The value a branch id names inside a tag, and whether it is written. */
export function branchValue(sentinel: ExpansionSentinel, branch: string): { written: boolean; value: unknown } {
  const body = sentinel as Record<string, unknown>;
  if (branch.startsWith("case:")) {
    const cases = body.cases as Record<string, unknown> | undefined;
    const key = branch.slice("case:".length);
    return cases && Object.hasOwn(cases, key) ? { written: true, value: cases[key] } : { written: false, value: undefined };
  }
  return Object.hasOwn(body, branch) ? { written: true, value: body[branch] } : { written: false, value: undefined };
}

/** The keys a branch id's value sits at inside its tag. */
export function branchKeys(branch: string): (string | number)[] {
  return branch.startsWith("case:") ? ["cases", branch.slice("case:".length)] : [branch];
}

function valueAt(root: unknown, keys: readonly (string | number)[]): unknown {
  let at: unknown = root;
  for (const key of keys) at = (at as Record<string | number, unknown> | undefined)?.[key];
  return at;
}

function branchFor(site: ChoiceSite, value: unknown): string | null {
  return branchForValue(site.sentinel, site.tag, value);
}

/** The branch a choice takes for its condition's or selector's value: a branch
 *  id, or `null` when none is written for it. */
export function branchForValue(sentinel: ExpansionSentinel, tag: "if" | "switch", value: unknown): string | null {
  const body = sentinel as Record<string, unknown>;
  if (tag === "if") {
    if (value === true) return "then" in body ? "then" : null;
    if (value === false) return "else" in body ? "else" : null;
    return null;
  }
  const cases = body.cases;
  const type = celTypeOfValue(value);
  if (cases && typeof cases === "object" && !Array.isArray(cases)) {
    for (const key of Object.keys(cases)) {
      const read = caseKeyValue(key, type);
      if (read !== undefined && read === value) return `case:${key}`;
    }
  }
  return "default" in body ? "default" : null;
}

/** A case key read as a value of `type`, read from its kind, or undefined when it is none. */
export function caseKeyValue(key: string, type: CelType | undefined): unknown {
  if (type === undefined || type.kind === "dyn") return key;
  if (type.kind !== "primitive") return undefined;
  switch (type.name) {
    case "int":
      return /^-?(0|[1-9][0-9]*)$/.test(key) ? BigInt(key) : undefined;
    case "bool":
      return key === "true" ? true : key === "false" ? false : undefined;
    case "string":
      return key;
    default:
      return undefined;
  }
}

/** The CEL type of a scalar value a choice may be decided by. */
export function celTypeOfValue(value: unknown): CelType | undefined {
  if (typeof value === "string") return STRING;
  if (typeof value === "boolean") return BOOL;
  if (typeof value === "bigint") return INT;
  if (typeof value === "number") return Number.isInteger(value) ? INT : DOUBLE;
  return undefined;
}

/** Whether a type is one of the primitives named. */
function isPrimitive(type: CelType | undefined, ...names: readonly PrimitiveName[]): boolean {
  return type?.kind === "primitive" && names.includes(type.name);
}

/** Why a value cannot decide a tag, or undefined. */
export function valueTypeProblem(tag: "if" | "switch", value: unknown): string | undefined {
  if (tag === "if") {
    return typeof value === "boolean" ? undefined : `yields ${describeKind(value)}, where a condition is a boolean.`;
  }
  return isPrimitive(celTypeOfValue(value), "string", "int", "bool")
    ? undefined
    : `yields ${describeKind(value)}, where a selector is a string, an integer or a boolean.`;
}

/** Why an expression of `type` cannot decide a tag, read from the type, or undefined. */
export function staticTypeProblem(tag: "if" | "switch", type: CelType): string | undefined {
  if (type.kind === "dyn") return undefined;
  const written = formatType(type, true);
  if (tag === "if") return isPrimitive(type, "bool") ? undefined : `is a '${written}', where a condition is a boolean.`;
  return isPrimitive(type, "string", "int", "bool")
    ? undefined
    : `is a '${written}', where a selector is a string, an integer or a boolean.`;
}

function describeKind(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return "a list";
  if (typeof value === "object") return "a map";
  if (typeof value === "number" && !Number.isInteger(value)) return `the double ${value}`;
  return `the ${typeof value === "bigint" ? "integer" : typeof value} ${describeSelectorValue(value)}`;
}

function describeSelectorValue(value: unknown): string {
  return typeof value === "string" ? `'${value}'` : String(value);
}

export function describeBranch(branch: string): string {
  if (branch.startsWith("case:")) return `case '${branch.slice("case:".length)}'`;
  return `'${branch}:' branch`;
}

/** Whether a branch at a declaration position is a document that declares no
 *  resource — a module document, a kind document or an import: refused where
 *  it is written, and expanded to nothing, so no configuration varies it. */
export function declaresNoResource(value: unknown, scopeMember = false): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (scopeMember && isImportBranch(record)) return false;
  return typeof record.kind === "string" && (isModuleKind(record.kind) || isKindDocumentOrImport(record));
}

/** Whether a declaration-position choice declares a whole document — rather
 *  than a scope member: its outermost declaration tag is the document. */
export function atDocumentPosition(site: ChoiceSite): boolean {
  let outermost = site;
  while (!("metadata" in outermost.sentinel) && outermost.parent?.site.declaration) outermost = outermost.parent.site;
  return outermost.keys.length === 0;
}

/** Why a value cannot be a branch at a declaration position, or undefined. A
 *  `Telo.Import` is a branch at a scope-member position only. */
export function declarationBranchProblem(value: unknown, scopeMember = false): string | undefined {
  const tag = expansionTagOf(value);
  if (tag === "if" || tag === "switch") return undefined;
  if (tag === "for-each") return "is a '!for-each', which declares a family only inside a template body";
  if (Array.isArray(value)) return "is a list";
  if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return "is not a declaration";
  const record = value as Record<string, unknown>;
  if (typeof record.kind !== "string") return "declares no 'kind'";
  if (isModuleKind(record.kind)) return `is a ${record.kind} document, which is never chosen`;
  if (scopeMember && isImportBranch(record)) return holdsOnlyStamps(record) ? undefined : "carries 'metadata'";
  if (isKindDocumentOrImport(record)) return `is a ${record.kind}, which declares no resource and is never chosen`;
  if ("metadata" in record) return "carries 'metadata'";
  return undefined;
}

function diagnosticAt(
  holder: ResourceManifest,
  keys: readonly (string | number)[],
  code: string,
  message: string,
  severity: DiagnosticSeverity,
): AnalysisDiagnostic {
  const metadata = holder.metadata as { name?: unknown; source?: unknown } | undefined;
  const name = typeof metadata?.name === "string" ? metadata.name : undefined;
  const kind = holder.kind ?? expansionTagLabel(holder);
  const shown = typeof holder.kind === "string" ? printedKindOf(holder) : kind;
  return {
    severity,
    code,
    source: SOURCE,
    message: kind && name ? `${shown}/${name}: ${message}` : message,
    data: {
      ...(kind && name ? { resource: { kind, name } } : {}),
      ...(typeof metadata?.source === "string" ? { filePath: metadata.source } : {}),
      path: pathOf(keys),
    },
  };
}

/** `["steps", 0, "if"]` → `steps[0].if`. */
export function pathOf(keys: readonly (string | number)[]): string {
  let out = "";
  for (const key of keys) {
    if (typeof key === "number") out += `[${key}]`;
    else out = appendConcreteKey(out, key);
  }
  return out;
}

/**
 * The namespace entries declaration-position choices make, judged once: the
 * tag's name against the identifier rule at the level its branches' kinds
 * declare, and against every other name of its namespace — the module's for a
 * whole document, the scope's for a member — as `DUPLICATE_RESOURCE_NAME` at
 * whichever is written later. One name cannot denote a type in one
 * configuration and a value in another, so branches of mixed levels are
 * `BRANCH_CASE_INVALID` at the first that differs.
 */
function nameTableDiagnostics(
  sites: readonly ChoiceSite[],
  manifests: readonly ResourceManifest[],
  documents: readonly ResourceManifest[],
  moduleOf: (doc: ResourceManifest) => string | undefined,
  isOwn: (doc: ResourceManifest) => boolean,
  scope: ChoiceScope | undefined,
): { diagnostics: AnalysisDiagnostic[]; refusedBranches: { holder: ResourceManifest; path: string }[] } {
  const out: AnalysisDiagnostic[] = [];
  const refusedBranches: { holder: ResourceManifest; path: string }[] = [];
  /** The level `sentinel`'s name carries: its leaf branches' kinds', resolved
   *  in the holder's module; value-level when none resolves. */
  const levelOf = (
    holder: ResourceManifest,
    sentinel: ExpansionSentinel,
    keys: readonly (string | number)[],
  ): NameLevel => {
    const leaves: { keys: (string | number)[]; branch: string; tag: string; level: NameLevel }[] = [];
    const collect = (value: unknown, at: (string | number)[]) => {
      const tag = expansionTagOf(value);
      if (tag === "if" || tag === "switch") {
        for (const [branch, branchKeys] of branchesOf({ sentinel: value as ExpansionSentinel, tag })) {
          const inner = valueAt(value, branchKeys);
          if (isChoiceValue(inner)) collect(inner, [...at, ...branchKeys]);
          else {
            const kind = (inner as { kind?: unknown } | null)?.kind;
            const level = typeof kind === "string" ? scope?.nameLevel(kind, moduleOf(holder)) : undefined;
            if (level) leaves.push({ keys: [...at, ...branchKeys], branch, tag, level });
          }
        }
      }
    };
    collect(sentinel, [...keys]);
    const first = leaves[0];
    if (!first) return "value";
    const differing = leaves.find((leaf) => leaf.level !== first.level);
    if (differing && isOwn(holder)) {
      refusedBranches.push({ holder, path: pathOf(differing.keys) });
      out.push(
        diagnosticAt(
          holder,
          differing.keys,
          "BRANCH_CASE_INVALID",
          `The ${describeBranch(differing.branch)} of '!${differing.tag}' declares a ${describeLevel(differing.level)}, ` +
            `where the ${describeBranch(first.branch)} of '!${first.tag}' declares a ${describeLevel(first.level)}: ` +
            `one name cannot denote a type in one configuration and a value in another. Declare the two ` +
            `under names of their own.`,
          DiagnosticSeverity.Error,
        ),
      );
    }
    return first.level;
  };
  const nameOf = (value: unknown): string | undefined => {
    const name = (value as { metadata?: { name?: unknown } } | undefined)?.metadata?.name;
    return typeof name === "string" ? name : undefined;
  };
  const lineOf = (doc: ResourceManifest) => (doc.metadata as { sourceLine?: number } | undefined)?.sourceLine ?? 0;
  const describe = (value: unknown, name: string): string => {
    const tag = expansionTagOf(value);
    if (tag) return `the declaration '!${tag}' '${name}' chooses`;
    const kind = (value as { kind?: unknown }).kind;
    if (kind === "Telo.Import") return `import alias '${name}'`;
    if (isModuleKind(kind as string)) return `this module's own name (${kind as string} '${name}')`;
    return `resource ${printedKindOf(value as ResourceManifest)}/${name}`;
  };
  const collision = (name: string, later: unknown, earlier: unknown, scope?: string) =>
    `${describe(later, name)} collides with ${describe(earlier, name)} declared earlier — ` +
    (scope
      ? `the kernel registers both under '${name}' in the '${scope}' scope, so opening that scope fails. `
      : `the kernel registers both under '${name}' in one namespace, so boot fails with ERR_DUPLICATE_RESOURCE. `) +
    `Rename one of them.`;

  // Whole documents, per module.
  const choiceDocuments = documents.filter((d) => {
    const tag = expansionTagOf(d);
    return (tag === "if" || tag === "switch") && isOwn(d) && nameOf(d) !== undefined;
  });
  for (const choice of choiceDocuments) {
    const name = nameOf(choice)!;
    const level = levelOf(choice, choice as unknown as ExpansionSentinel, []);
    const violation = checkName(name, level, "resource name");
    if (violation) out.push(diagnosticAt(choice, ["metadata", "name"], violation.code, violation.message, violation.severity));
  }
  // A need's collision is the need table's, at its `needs:` key.
  const peers = [
    ...manifests.filter((m) => isOwn(m) && nameOf(m) !== undefined && !isExpansionSentinel(m) && !injectedNeedOf(m)),
    ...choiceDocuments,
  ].sort((a, b) => lineOf(a) - lineOf(b));
  const byName = new Map<string, ResourceManifest[]>();
  for (const doc of peers) {
    const key = `${isModuleKind(doc.kind) ? moduleIdentityOfDocument(doc) : moduleOf(doc)}\0${nameOf(doc)}`;
    byName.set(key, [...(byName.get(key) ?? []), doc]);
  }
  for (const list of byName.values()) {
    if (list.length < 2 || !list.some((d) => isExpansionSentinel(d))) continue;
    const [first, ...rest] = list;
    for (const later of rest) {
      if (!isExpansionSentinel(later) && !isExpansionSentinel(first!)) continue;
      const name = nameOf(later)!;
      const kind = later.kind ?? expansionTagLabel(later);
      const shown = typeof later.kind === "string" ? printedKindOf(later) : kind;
      const line = lineOf(later);
      out.push(stampedIn("choiceNames", {
        severity: DiagnosticSeverity.Error,
        code: "DUPLICATE_RESOURCE_NAME",
        source: SOURCE,
        message: `${shown}/${name}: ${collision(name, later, first)}`,
        ...(isExpansionSentinel(later)
          ? {}
          : { range: { start: { line, character: 0 }, end: { line, character: Number.MAX_SAFE_INTEGER } } }),
        data: {
          resource: { kind, name },
          filePath: (later.metadata as { source?: string } | undefined)?.source,
          path: "metadata.name",
        },
      }));
    }
  }

  // Scope members: a choice beside the other members of its scope.
  const seenScopes = new Set<unknown>();
  for (const site of sites) {
    if (!site.own || site.parent || !site.declaration || site.keys.length !== 2 || nameOf(site.sentinel) === undefined) {
      continue;
    }
    const [field] = site.keys;
    const members = (site.holder as Record<string, unknown>)[field as string];
    if (!Array.isArray(members)) continue;
    const name = nameOf(site.sentinel)!;
    const level = levelOf(site.holder, site.sentinel, site.keys);
    const violation = checkName(name, level, "resource name");
    if (violation) out.push(diagnosticAt(site.holder, [...site.keys, "metadata", "name"], violation.code, violation.message, violation.severity));
    if (seenScopes.has(members)) continue;
    seenScopes.add(members);
    const seen = new Map<string, unknown>();
    members.forEach((member, i) => {
      const memberName = nameOf(member);
      if (memberName === undefined) return;
      const earlier = seen.get(memberName);
      if (earlier === undefined) {
        seen.set(memberName, member);
        return;
      }
      if (!isExpansionSentinel(member) && !isExpansionSentinel(earlier)) return;
      out.push(
        stampedIn(
          "choiceNames",
          diagnosticAt(
            site.holder,
            [field!, i, "metadata", "name"],
            "DUPLICATE_RESOURCE_NAME",
            collision(memberName, member, earlier, String(field)),
            DiagnosticSeverity.Error,
          ),
        ),
      );
    });
  }
  return { diagnostics: out, refusedBranches };
}

function isChoiceValue(value: unknown): boolean {
  const tag = expansionTagOf(value);
  return tag === "if" || tag === "switch";
}

function describeLevel(level: NameLevel): string {
  return level === "type" ? "type (a kind extending Telo.Type)" : "resource instance";
}

/** Every `!if` / `!switch` outside template bodies, outermost first. */
function collectSites(
  manifests: readonly ResourceManifest[],
  documents: readonly ResourceManifest[],
  moduleOf: (doc: ResourceManifest) => string | undefined,
  isOwn: (doc: ResourceManifest) => boolean,
  /** The instance of their module every document is read in, when one is given. */
  instance?: readonly string[],
): ChoiceSite[] {
  const sites: ChoiceSite[] = [];
  const walk = (
    holder: ResourceManifest,
    value: unknown,
    keys: (string | number)[],
    parent: ChoiceSite["parent"],
    declaration: boolean,
  ): void => {
    if (isExpansionSentinel(value)) {
      const tag = expansionTagOf(value);
      if (tag !== "if" && tag !== "switch") return;
      const site: ChoiceSite = {
        sentinel: value,
        tag,
        holder,
        keys: [...keys],
        declaration: declaration || "metadata" in value,
        ...(parent ? { parent } : {}),
        module: moduleOf(holder),
        ...(instance ?? importPathOf(holder) ? { importPath: instance ?? importPathOf(holder) } : {}),
        own: isOwn(holder),
      };
      sites.push(site);
      for (const [branch, branchKeys] of branchesOf(site)) {
        walk(holder, valueAt(value, branchKeys), [...keys, ...branchKeys], { site, branch }, site.declaration);
      }
      return;
    }
    if (value === null || typeof value !== "object" || isTaggedSentinel(value) || isCompiledValue(value)) return;
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(holder, item, [...keys, i], parent, false));
      return;
    }
    for (const [key, field] of Object.entries(value)) walk(holder, field, [...keys, key], parent, false);
  };
  for (const doc of manifests) {
    if (isKindDocument(doc) || isExpansionSentinel(doc)) continue;
    if (isModuleKind(doc.kind)) {
      const targets = (doc as Record<string, unknown>).targets;
      if (Array.isArray(targets)) targets.forEach((item, i) => walk(doc, item, ["targets", i], undefined, false));
      continue;
    }
    for (const [key, field] of Object.entries(doc)) {
      if (key === "kind" || key === "metadata") continue;
      walk(doc, field, [key], undefined, false);
    }
  }
  for (const doc of documents) walk(doc, doc, [], undefined, true);
  return sites;
}

/**
 * The environment a choice is checked in: every root that exists before boot — the
 * holder's kernel globals as its context lists them, and `self` on a kind document —
 * declared `dyn`, the typing a choice's condition already had; per-call bindings
 * (`request`, `inputs`, `steps`, `error`, `clock`) are not among them.
 */
function loadTimeRootsEnvironment(
  base: ReturnType<typeof ruleEnv>,
  context: Record<string, any> | undefined,
  holder: ResourceManifest,
): ReturnType<typeof ruleEnv> {
  const env = base.clone();
  for (const name of Object.keys((context?.properties ?? {}) as Record<string, unknown>)) {
    if (!env.hasVariable(name)) env.registerVariable(name, "dyn");
  }
  if (isKindDocument(holder) && !env.hasVariable("self")) env.registerVariable("self", "dyn");
  return env;
}
