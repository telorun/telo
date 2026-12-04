import type { ResourceManifest } from "@telorun/sdk";
import { SCHEMA_NESTING_EXCEEDED, type ValidationUnfinished } from "./schema-validation.js";
import type { DeclarationRequests } from "./declaration-requests.js";
import type { AliasResolver, ModuleScopes } from "./alias-resolver.js";
import { resolveReference, scopeReadAt, type ReferenceName } from "./scoped-name-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import {
  analyzerContractScope,
  resolveContract,
  withContractDefaults,
} from "./invocation-contract.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { gatherPropertySchemas } from "./schema-walk.js";
import { checkSchemaCompatibility, navigateSchemaToExprPath } from "./schema-compat.js";
import { holderInputNames } from "./ref-slot.js";
import { restInputsLiveMember, restInputsLiveMessage } from "./rest-inputs-slot.js";
import { schemaAtTypePath } from "./type-path.js";
import { substituteDecodedCelFields } from "./plain-literal-decoding.js";
import type { StandIns } from "./stand-in-findings.js";
import { valueTypeRefusalCode } from "./schema-error-report.js";
import { plainChainOf } from "@telorun/templating";
import { isLiveSlot } from "@telorun/sdk";
import { manifestFragmentOf } from "./manifest-schemas.js";
import { isGeneratedDeclaration } from "./generated-name.js";
import {
  holderPassedNames,
  slotCallSites,
  stepCallSites,
  type SlotHolderInputs,
  type CallSite,
  type DerivedSlotContext,
} from "./derived-slots.js";
import type { ReachSite } from "./reference-reach.js";

export interface StepInputIssue {
  path: string;
  targetLabel: string;
  message: string;
  /** Set when the issue is not a contract shape violation: a live value retried, a
   *  value type's own refusal (`URL_INVALID`), or a validation that could not
   *  finish (`SCHEMA_NESTING_EXCEEDED`). */
  code?: string;
  /** Why the validation could not finish, with `code` `SCHEMA_NESTING_EXCEEDED`. */
  unfinished?: ValidationUnfinished;
  /** Set when no argument map is written: the default it was judged as, and
   *  where the map would be written. `path` is then the reference. */
  omitted?: { inputsPath: string; default: Record<string, any> };
  /** Set when `message` is the whole sentence after the resource's label — a
   *  finding about what the slot's holder passes beside the map. */
  whole?: true;
}

/**
 * One call site's argument map beside the contract it is written against.
 *
 * What the CEL value/slot join needs to judge the map's `!cel` leaves: AJV sees
 * an expression only as its stand-in, so an expression's TYPE is compared with
 * its slot there, exactly as for a resource's own fields. `schema` is the
 * contract as declared; the join reads its references.
 */
export interface CallSiteArguments {
  path: string;
  values: unknown;
  schema: Record<string, any>;
  targetLabel: string;
}

/** The per-declaring-module alias tables and the entry's own modules. */
export type CallScopes = ModuleScopes & { aliasesByModule: Map<string, AliasResolver> };

/** True when an issue reports a property that is absent — its path points at a
 *  node the manifest does not contain. */
const missingRequired = (issue: { message: string }): boolean =>
  /is missing required property/.test(issue.message);

/** The path minus its last segment: the node that should have contained the
 *  missing property. Empty for a top-level miss, which anchors on the map. */
function containerOf(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot === -1 ? "" : path.slice(0, dot);
}

/** `path`, or — when it lies at or inside a property a default filled — the
 *  container the author wrote that the default was filled into. */
function writtenAncestor(path: string, filled: readonly string[]): string {
  const inside = filled
    .filter((f) => path === f || path.startsWith(`${f}.`) || path.startsWith(`${f}[`))
    .sort((a, b) => a.length - b.length)[0];
  return inside === undefined ? path : containerOf(inside);
}

/** The reader's context for these checks: a call target resolves in the scope of
 *  the module `manifest` belongs to — a bare name same module first, an alias
 *  through that module's import — as the kernel resolves it at dispatch. */
export function callSiteContext(
  manifest: Record<string, any>,
  types: DeclarationRequests,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  scopes: CallScopes,
): DerivedSlotContext {
  const fromModule = (manifest.metadata as { module?: string } | undefined)?.module;
  const scope = moduleAliasScope({ module: fromModule }, aliases, scopes.aliasesByModule);
  return {
    defs,
    aliases,
    aliasesByModule: scopes.aliasesByModule,
    rootModules: scopes.rootModules,
    libraries: scopes.libraries,
    types,
    // An import's alias is no call target.
    resolveTarget: (ref, path) => {
      if (typeof ref.name !== "string") return undefined;
      const target = resolveReference(
        types.names,
        ref as ReferenceName,
        fromModule,
        (alias) => scope.moduleForAlias(alias),
        scopeReadAt(manifest, path),
      );
      return target?.kind === "Telo.Import" ? undefined : (target as Record<string, any> | undefined);
    },
  };
}

/**
 * Validate every step's `inputs:` against the invoked target's declared input
 * contract — the static half of what the kernel enforces at dispatch.
 *
 * Worth doing statically because a call site is where the mistake is made and
 * where the author can see both sides: a misspelled key or a wrong-shaped value
 * would otherwise surface at runtime inside the callee, several steps from its
 * cause, naming a resource the author may not have written.
 *
 * The sites come from the shared reader (`derived-slots.ts`), which the kernel
 * decodes literals through at creation, so both read the same map against the
 * same contract.
 */
export function collectStepInputIssues(
  manifest: Record<string, any>,
  defSchema: Record<string, any>,
  types: DeclarationRequests,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  scopes: CallScopes,
  /** The typed `steps.<name>.result` context for this resource. Supplied by the
   *  caller because building it is analyzer state; without it the contract check
   *  still runs and only the live-value check is skipped. */
  stepContext?: Record<string, any>,
  /** Receives each site's argument map, for the CEL value/slot join. */
  argumentMaps?: CallSiteArguments[],
): StepInputIssue[] {
  const ctx = callSiteContext(manifest, types, defs, aliases, scopes);
  return stepCallSites(manifest, defSchema, ctx).flatMap((site) =>
    checkCallSite(site, manifest, types, defs, aliases, scopes, stepContext, argumentMaps),
  );
}

/**
 * Validate the argument map of every call this resource makes through a
 * REFERENCE SLOT, as opposed to a step.
 *
 * A slot that transfers control names its argument slot on its own `x-telo-ref`
 * (`inputs:`, a JSON Pointer relative to the object enclosing the slot). That
 * annotation is the only thing tying an otherwise-open `inputs:` map to the
 * resource it holds arguments for — an HTTP route's `handler:` + `inputs:` pair
 * is exactly this shape, and nothing about it is a step.
 */
export function collectRefInputIssues(
  manifest: Record<string, any>,
  sites: readonly ReachSite[],
  types: DeclarationRequests,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  scopes: CallScopes,
  /** Receives each site's argument map, for the CEL value/slot join. */
  argumentMaps?: CallSiteArguments[],
): StepInputIssue[] {
  const ctx = callSiteContext(manifest, types, defs, aliases, scopes);
  return slotCallSites(manifest, sites, ctx).flatMap((site) =>
    checkCallSite(site, manifest, types, defs, aliases, scopes, undefined, argumentMaps),
  );
}

/**
 * The check itself, shared by both drivers: the arguments written at a call site
 * against the contract the target declares. `manifest` is the declaration
 * making the call — its module and, for a step, its own input contract.
 */
export function checkCallSite(
  site: CallSite,
  manifest: Record<string, any>,
  types: DeclarationRequests,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  scopes: CallScopes,
  stepContext?: Record<string, any>,
  argumentMaps?: CallSiteArguments[],
): StepInputIssue[] {
  const out: StepInputIssue[] = [];
  const { contract, invoke, invokedManifest, invokedDefinition } = site;
  if (!contract) return out;
  const targetLabel = invokedManifest && isGeneratedDeclaration(invokedManifest)
    ? `the inline ${String(invoke.kind)}`
    : ((invoke.name as string | undefined) ?? (invoke.kind as string | undefined) ?? "the invoked resource");
  // What the slot's holder passes itself is judged on its own, and the author's
  // map against the rest of the contract.
  const holderNames = site.holder ? holderPassedNames(site.holder) : [];
  if (site.holder) out.push(...holderInputIssues(site, site.holder, contract.schema, targetLabel, defs));
  const values = holderNames.length > 0 ? withoutKeys(site.values, holderNames) : site.values;
  // An omitted map is its property's literal default: no expression to join
  // and no live value, and every finding is at the reference.
  const omitted = site.omitted && { inputsPath: site.omitted.inputsPath, default: values };
  if (!omitted) argumentMaps?.push({
    path: site.path,
    values,
    schema: contract.schema,
    targetLabel,
  });
  const contractScope = analyzerContractScope(defs, aliases, scopes, types);
  const readingModule = (manifest.metadata as { module?: string } | undefined)?.module;

  // A stand-in is not what the author wrote, so the validator drops what it
  // cannot judge (`withoutStandInFindings`). A literal written in a value
  // type's plain encoding is decoded by the substitution, as the kernel decodes
  // it when it creates the resource that holds this enumerated call site.
  const standIns: StandIns = new Map();
  const substituted = substituteDecodedCelFields(values, contract.schema, undefined, {
    standIns,
    // A contract may name a shape declared elsewhere. Both halves need the
    // resolver or they disagree about the same slot.
    external: (ref) => defs.schemaForId(ref),
  });
  // A LIVE value is consumed by reading, so it exists exactly once — and
  // re-attempting a dispatch that already read it re-sends nothing. Both facts
  // are already declared: the value's liveness by its value type, and the
  // re-attempt by the retry policy. No kind is named. The roots a plain chain
  // may name here, each paired with the schema it is navigated against: `steps.`
  // is the step map (analyzer state, supplied by the caller), `inputs.` the
  // ENCLOSING kind's own declared inputType — how a value produced outside this
  // resource reaches a step at all.
  const roots: Array<[string, Record<string, any>]> = [];
  if (site.step) {
    if (stepContext) roots.push(["steps.", stepContext]);
    const ownContract = resolveContract(
      "inputType",
      manifest,
      contractScope.resolveIn(manifest.kind as string, readingModule),
      contractScope,
    );
    if (ownContract) roots.push(["inputs.", ownContract.schema]);
  }

  if (roots.length > 0 && site.step && !omitted) {
    for (const [inputName, inputValue] of Object.entries(values)) {
      const chain = plainChainOf(inputValue);
      const root = chain ? roots.find(([prefix]) => chain.startsWith(prefix)) : undefined;
      if (!chain || !root) continue;
      const produced = navigateSchemaToExprPath(root[1], chain.slice(root[0].length));
      const slotSchema = (contract.schema.properties as Record<string, any> | undefined)?.[inputName];
      if (!produced || !slotSchema || !isLiveSlot(produced)) continue;
      const retry = declaredRetry(
        site.step.value,
        site.step.schema,
        invokedManifest,
        defs.effectiveSchemaOf(invokedDefinition) as Record<string, any> | undefined,
      );
      if (retry === undefined) continue;
      out.push({
        path: `${site.path}.${inputName}`,
        targetLabel,
        message:
          `'${inputName}' is a live value, which is consumed by reading and so exists ` +
          `once — but ${retry} re-attempts the dispatch, and a re-attempt would pass ` +
          `nothing. Collect it to a value first, or chunk the work so each attempt ` +
          `carries its own replayable piece.`,
        code: "LIVE_VALUE_RETRIED",
      });
    }
  }

  // The target receives its declared defaults for whatever the call leaves out,
  // so the arguments are judged with them filled, as the kernel's binding does.
  // A fill only adds members, so every recorded stand-in keeps its pointer.
  const filled: string[] = [];
  const effective = withContractDefaults(
    substituted,
    contract.schema,
    (ref) => defs.schemaForId(ref),
    (path) => filled.push(path),
  );
  const outcome = defs.validateResourceConfig(effective, contract.schema, standIns);
  if (!outcome.finished) {
    out.push({ path: site.path, targetLabel, message: "", code: SCHEMA_NESTING_EXCEEDED, unfinished: outcome, ...(omitted ? { omitted } : {}) });
    return out;
  }
  const unsatisfied: string[] = [];
  for (const issue of outcome.issues) {
    // A target that obtains what the map leaves unbound is missing none of it.
    // So does one whose remaining inputs arrive per call as data.
    if ((site.completed || site.restInputs) && missingRequired(issue) && containerOf(issue.path) === "") continue;
    if (site.holder && missingRequired(issue) && containerOf(issue.path) === "") {
      // The holder supplies its own members; any other is owed by the map.
      if (!holderNames.includes(issue.path)) unsatisfied.push(issue.path);
      continue;
    }
    // A missing-required issue names the property that ISN'T there, so anchoring
    // on it finds no node. Anchor on the container that should have held it —
    // and, for a finding inside a filled default, on the map the author wrote.
    const anchor = writtenAncestor(
      missingRequired(issue) ? containerOf(issue.path) : issue.path,
      filled,
    );
    const code = valueTypeRefusalCode(issue);
    out.push({
      path: anchor && !omitted ? `${site.path}.${anchor}` : site.path,
      targetLabel,
      message: issue.message,
      ...(code ? { code } : {}),
      ...(omitted ? { omitted } : {}),
    });
  }
  if (site.restInputs) {
    const passed = [...holderNames, ...Object.keys(values)];
    const live = restInputsLiveMember(contract.schema, passed, (ref) => defs.schemaForId(ref));
    if (live) {
      out.push({
        path: site.restInputs.slotPath,
        targetLabel,
        code: "SCHEMA_NOT_SERIALIZABLE",
        whole: true,
        message: restInputsLiveMessage(targetLabel, site.restInputs.slotPath, live),
      });
    }
  }
  if (site.holder && unsatisfied.length > 0) {
    const passes = holderNames.length > 0 ? holderNames.map((n) => `'${n}'`).join(", ") : "nothing";
    out.push({
      path: site.path,
      targetLabel,
      code: "CONTRACT_SLOT_INPUTS_UNSATISFIABLE",
      whole: true,
      message:
        `${targetLabel} requires ${unsatisfied.map((n) => `'${n}'`).join(", ")}, which neither the ` +
        `slot at '${site.holder.slotPath}' passes itself (it passes ${passes}) nor ` +
        (site.omitted
          ? `a map supplies — none is written. Write them in 'inputs:' at '${site.omitted.inputsPath}'.`
          : `the 'inputs:' map at '${site.path}' supplies. Add them to that map.`),
    });
  }
  return out;
}

function withoutKeys(values: Record<string, any>, keys: readonly string[]): Record<string, any> {
  return Object.fromEntries(Object.entries(values).filter(([key]) => !keys.includes(key)));
}

/**
 * What the holder of a slot passes itself, against the target's input
 * contract: an author map writing one of those members (the kernel refuses a
 * member written twice), and a member whose declared type the contract's
 * member definitely refuses.
 */
function holderInputIssues(
  site: CallSite,
  holder: SlotHolderInputs,
  contract: Record<string, any>,
  targetLabel: string,
  defs: DefinitionRegistry,
): StepInputIssue[] {
  const out: StepInputIssue[] = [];
  const names = holderPassedNames(holder);
  if (!site.omitted) {
    for (const key of Object.keys(site.values)) {
      if (!names.includes(key)) continue;
      const fed = holder.fed.find(({ member }) => member === key);
      const by = fed
        ? `the slot at '${holder.slotPath}', from the output of '${fed.from}'`
        : `the slot at '${holder.slotPath}' itself`;
      out.push({
        path: `${site.path}.${key}`,
        targetLabel,
        whole: true,
        message:
          `'${key}' is passed to ${targetLabel} by ${by}, so the ` +
          `'inputs:' map may not write it — the call would carry it twice. Remove it from the map.`,
      });
    }
  }
  // A fed member's fit is the `outputTo` check's, at the source.
  if (!holder.inputType) return out;
  const lookup = (ref: string) => defs.schemaForId(ref);
  const declared = holder.inputType.properties as Record<string, any>;
  for (const name of holderInputNames(holder)) {
    const passed = declared[name];
    // A member the contract does not declare is the holder's member check's
    // (`CONTRACT_SLOT_INPUTS_UNDECLARED`), wherever the slot pairs a map.
    const accepted = schemaAtTypePath(contract, [name], lookup);
    if (!accepted || !passed || typeof passed !== "object") continue;
    const verdict = checkSchemaCompatibility(passed, accepted, lookup, {
      source: `what the slot passes as '${name}'`,
      target: `${targetLabel}'s inputType member '${name}'`,
    });
    if (verdict.compatible) continue;
    out.push({
      path: holder.slotPath,
      targetLabel,
      whole: true,
      message:
        `the slot at '${holder.slotPath}' passes '${name}' itself, which ${targetLabel}'s declared ` +
        `inputType does not accept: ${verdict.issues.join("; ")}.`,
    });
  }
  return out;
}

/**
 * Where a re-attempt is declared for this dispatch, described for a diagnostic,
 * or undefined when none is.
 *
 * A field declares one when its schema was expanded from a shared retry fragment
 * — the shape the author pointed at, rather than a marker they had to remember to
 * write beside it. Which fragment also says WHERE the budget is, so the two
 * spellings a kind may carry (a policy object, or the deprecated bare count) need
 * no guessing between them and no rule about which one wins.
 *
 * Two sites are consulted because there are two real ones: the STEP's own policy
 * — `retry` on the kernel-owned dispatch site — and the TARGET's, a field on an
 * arbitrary kind, because a request kind re-attempts inside its own `invoke()`
 * where only it can tell a 429 from a 500. A live value is equally doomed by
 * either. EVERY retry-bearing field at a site is checked, not the first, since
 * a request kind carries both spellings and property order must not decide which
 * is seen.
 *
 * Only a STATICALLY KNOWN non-zero budget counts. An `attempts` written as CEL
 * says nothing here, and guessing would report a conflict against a manifest that
 * may never retry — the same posture the `use` case-map selector takes.
 */
function declaredRetry(
  step: Record<string, any>,
  stepItemSchema: Record<string, any> | undefined,
  invokedManifest: Record<string, any> | undefined,
  invokedSchema: Record<string, any> | undefined,
): string | undefined {
  for (const [field, budget] of retryFields(stepItemSchema)) {
    if (budget(step?.[field]) > 0) return `the step's \`${field}\``;
  }
  for (const [field, budget] of retryFields(invokedSchema as Record<string, any>)) {
    if (budget(invokedManifest?.[field]) > 0) return `the target's \`${field}\``;
  }
  return undefined;
}

/** How each shared retry fragment carries its budget. Keyed on fragment name —
 *  the analyzer's own built-ins, never a module's kind — so a kind that adopts a
 *  shape is covered without naming it here. */
const RETRY_BUDGET: Record<string, (value: unknown) => number> = {
  RetryPolicy: (value) => {
    if (!value || typeof value !== "object") return 0;
    const attempts = (value as Record<string, unknown>).attempts;
    return typeof attempts === "number" ? attempts : 0;
  },
  RetryAttempts: (value) => (typeof value === "number" ? value : 0),
};

/** The fields of a kind's `schema` declaring a re-attempt of its dispatch: what
 *  a call to an instance of it reads of the instance beside its contract. */
export function retryFieldsOf(schema: Record<string, any> | undefined): string[] {
  return retryFields(schema).map(([field]) => field);
}

/** Every property of `schema` whose shape came from a retry fragment, paired with
 *  the reader for that fragment's budget. */
function retryFields(
  schema: Record<string, any> | undefined,
): Array<[string, (value: unknown) => number]> {
  if (!schema) return [];
  const out: Array<[string, (value: unknown) => number]> = [];
  for (const [key, sub] of gatherPropertySchemas(schema)) {
    const budget = RETRY_BUDGET[manifestFragmentOf(sub) ?? ""];
    if (budget) out.push([key, budget]);
  }
  return out;
}
