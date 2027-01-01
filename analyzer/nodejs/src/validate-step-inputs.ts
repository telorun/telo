import { appendConcreteKey } from "@telorun/sdk";
import type { ResourceManifest } from "@telorun/sdk";
import { SCHEMA_NESTING_EXCEEDED, type ValidationUnfinished } from "./schema-validation.js";
import type { DeclarationRequests } from "./declaration-requests.js";
import type { AliasResolver, ModuleScopes } from "./alias-resolver.js";
import { resolveReference, scopeReadAt, type ReferenceName } from "./scoped-name-resolver.js";
import type { DefinitionLookup } from "./definition-registry.js";
import { analyzerContractScope, resolveContract } from "./invocation-contract.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { holderInputNames } from "./ref-slot.js";
import { restInputsLiveMember, restInputsLiveMessage } from "./rest-inputs-slot.js";
import { schemaAtTypePath } from "./type-path.js";
import {
  asking,
  declared,
  filledOf,
  issuesOf,
  unfinishedOf,
  type Ask,
  type ConditionJudge,
  type Judgement,
  type SchemaRead,
  type ValueComparison,
} from "./schema-comparison.js";
import { valueTypeRefusalCode } from "./schema-error-report.js";
import { askedForSentence, placesAskingFor } from "./value-schema-slot.js";
import { plainChainOf } from "@telorun/templating";
import { isLiveSlot } from "@telorun/sdk";
import { isGeneratedDeclaration } from "./generated-name.js";
import { holderPassedNames, type SlotHolderInputs, type CallSite, type DerivedSlotContext } from "./derived-slots.js";
import { printedKindOf } from "./kind-spelling.js";
import { kindRole } from "./extends-resolution.js";
import { entryPointOf } from "./role-roster.js";
import { isResolvedReference } from "./resolved-reference.js";
import { dependencySitesOf, retriesInForce, type RetryHolder, type RetryInForce } from "./retry-budget.js";
import { knownValueProblems, knownValuesHost, VALUE_UNKNOWN } from "./known-values.js";
import { renderValuePath, type ValuePath } from "./value-schema-walk.js";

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
  /** For a missing member a type the target names asks for, where: a sentence
   *  that follows the finding's. */
  askedFor?: string;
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
  defs: DefinitionLookup,
  aliases: AliasResolver,
  scopes: CallScopes,
  conditions: ConditionJudge,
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
    conditions,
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
 * The check itself, shared by both drivers: the arguments written at a call site
 * against the contract the target declares. `manifest` is the declaration
 * making the call — its module and, for a step, its own input contract.
 */
export function checkCallSite(
  site: CallSite,
  manifest: Record<string, any>,
  types: DeclarationRequests,
  defs: DefinitionLookup,
  aliases: AliasResolver,
  scopes: CallScopes,
  /** How a projected contract's conditional modifier default judges an entry. */
  conditions: ConditionJudge,
  stepContext?: Record<string, any>,
  argumentMaps?: CallSiteArguments[],
): Judgement<StepInputIssue[]> {
  const { contract, invoke, invokedManifest, invokedDefinition } = site;
  const targetLabel = invokedManifest && isGeneratedDeclaration(invokedManifest)
    ? `the inline ${printedKindOf(invokedManifest)}`
    : ((invoke.name as string | undefined) ?? (invoke.kind as string | undefined) ?? "the invoked resource");
  // A task is entered with no arguments, so a call passing some is refused.
  const role = invokedDefinition ? kindRole(invokedDefinition, (kind) => defs.resolve(kind)) : undefined;
  if (
    entryPointOf(role) === "run" &&
    !site.omitted &&
    site.values && typeof site.values === "object" && Object.keys(site.values).length > 0
  ) {
    const at = site.reference ?? site.path;
    return [{
      path: at,
      targetLabel,
      code: "REFERENCE_KIND_MISMATCH",
      whole: true,
      message:
        `reference at '${at}' → '${targetLabel}' extends '${role}', which is entered with no arguments, but the ` +
        `call passes arguments at '${site.path}' — a call passing arguments takes a 'Telo.Operation'.`,
    }];
  }
  if (!contract) return [];
  // What the slot's holder passes itself is judged on its own, and the author's
  // map against the rest of the contract.
  const holderNames = site.holder ? holderPassedNames(site.holder) : [];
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
  const contractScope = analyzerContractScope(defs, aliases, scopes, types, conditions);
  const readingModule = (manifest.metadata as { module?: string } | undefined)?.module;

  // A LIVE value is consumed by reading, so it exists exactly once — and
  // re-attempting a dispatch that already read it re-sends nothing. Both facts
  // are already declared: the value's liveness by its value type, and the
  // re-attempt by the retry policy. No kind is named. The roots a plain chain
  // may name here, each paired with the schema it is navigated against: `steps.`
  // is the step map (analyzer state, supplied by the caller), `inputs.` the
  // ENCLOSING kind's own declared inputType — how a value produced outside this
  // resource reaches a step at all. What each chain names there is a declared
  // read.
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
  const chains: { inputName: string; read: SchemaRead }[] = [];
  if (roots.length > 0 && site.step && !omitted) {
    for (const [inputName, inputValue] of Object.entries(values)) {
      const chain = plainChainOf(inputValue);
      const root = chain ? roots.find(([prefix]) => chain.startsWith(prefix)) : undefined;
      if (!chain || !root) continue;
      chains.push({ inputName, read: { schema: root[1], path: chain.slice(root[0].length) } });
    }
  }

  // A stand-in is not what the author wrote, so the validator drops what it
  // cannot judge (`withoutStandInFindings`). A literal written in a value
  // type's plain encoding is decoded by the substitution, as the kernel decodes
  // it when it creates the resource that holds this enumerated call site; a
  // contract may name a shape declared elsewhere, which both halves resolve.
  // The target receives its declared defaults for whatever the call leaves out,
  // so the arguments are judged with them filled, as the kernel's binding does.
  const comparison: ValueComparison = {
    kind: "value",
    value: values,
    schema: contract.schema,
    substitute: { decode: true },
    defaults: "contract",
  };
  // What the holder passes itself and a live member of the rest of the
  // contract are read across the references naming them.
  return asking((ask) => {
    const holderIssues = site.holder ? holderInputIssues(site, site.holder, contract.schema, targetLabel, ask) : [];
    const live = site.restInputs ? restInputsLiveMember(contract.schema, [...holderNames, ...Object.keys(values)], ask.shape) : undefined;
    // A literal argument against the known values the callee's contract reads
    // off the callee itself; a map no author wrote holds no literal of theirs.
    const unknown = !omitted && invokedManifest
      ? knownValueProblems(
          contract.schema,
          values,
          invokedManifest,
          knownValuesHost(types, defs, aliases, scopes.aliasesByModule, ask.shape),
        )
      : [];
    return declared(
      [comparison],
      ([verdict], answers) => {
        const out: StepInputIssue[] = [...holderIssues];
        for (const problem of unknown) {
          out.push({
            path: joinPath(site.path, problem.path),
            targetLabel,
            code: VALUE_UNKNOWN,
            whole: true,
            message: problem.message,
          });
        }
        chains.forEach(({ inputName }, index) => {
          const produced = answers[index];
          const slotSchema = (contract.schema.properties as Record<string, any> | undefined)?.[inputName];
          if (!produced || !slotSchema || !isLiveSlot(produced)) return;
          const retry = declaredRetry(
            { value: site.step!.value, schema: site.step!.schema },
            { value: invokedManifest, schema: defs.effectiveSchemaOf(invokedDefinition) as Record<string, any> | undefined },
            function* () {
              if (!invokedManifest) return;
              const module = (invokedManifest.metadata as { module?: string } | undefined)?.module;
              const from = callSiteContext(invokedManifest, types, defs, aliases, scopes, conditions);
              for (const { data, path } of dependencySitesOf(
                defs.referenceSites(invokedManifest as ResourceManifest, aliases, scopes.aliasesByModule),
              )) {
                const value = isResolvedReference(data) ? from.resolveTarget(data, path) : undefined;
                if (!value) continue;
                const definition = contractScope.resolveIn(value.kind as string, (value.metadata as { module?: string } | undefined)?.module ?? module);
                yield { value, schema: defs.effectiveSchemaOf(definition) as Record<string, any> | undefined, slot: path };
              }
            },
          );
          if (retry === undefined) return;
          out.push({
            path: `${site.path}.${inputName}`,
            targetLabel,
            message:
              `'${inputName}' is a live value, which is consumed by reading and so exists ` +
              `once — but ${retry.where} re-attempts the dispatch, and a re-attempt would pass ` +
              `nothing. Collect it to a value first, or chunk the work so each attempt ` +
              `carries its own replayable piece${retry.optOut ? `, or write \`${retry.optOut}\` on the target to send it once` : ""}.`,
            code: "LIVE_VALUE_RETRIED",
          });
        });
        const unfinished = unfinishedOf(verdict!);
        if (unfinished) {
          out.push({ path: site.path, targetLabel, message: "", code: SCHEMA_NESTING_EXCEEDED, unfinished, ...(omitted ? { omitted } : {}) });
          return out;
        }
        const filled = filledOf(verdict!);
        const unsatisfied: string[] = [];
        for (const issue of issuesOf(verdict!)) {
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
          const askedFor =
            issue.missingProperty !== undefined && issue.pointer !== undefined
              ? askedForSentence(issue.missingProperty, placesAskingFor(contract.schema, issue.pointer, ask.shape), targetLabel)
              : undefined;
          out.push({
            path: anchor && !omitted ? `${site.path}.${anchor}` : site.path,
            targetLabel,
            message: issue.message,
            ...(askedFor ? { askedFor } : {}),
            ...(code ? { code } : {}),
            ...(omitted ? { omitted } : {}),
          });
        }
        if (site.restInputs && live) {
          out.push({
            path: site.restInputs.slotPath,
            targetLabel,
            code: "SCHEMA_NOT_SERIALIZABLE",
            whole: true,
            message: restInputsLiveMessage(targetLabel, site.restInputs.slotPath, live),
          });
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
      },
      chains.map(({ read }) => read),
    );
  });
}

/** `base` continued by the value path `rest`. */
function joinPath(base: string, rest: ValuePath): string {
  const tail = renderValuePath(rest);
  if (tail === "") return base;
  if (base === "" || tail.startsWith("[")) return `${base}${tail}`;
  return `${base}.${tail}`;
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
  ask: Ask,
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
        path: appendConcreteKey(site.path, key),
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
  const declaredMembers = holder.inputType.properties as Record<string, any>;
  for (const name of holderInputNames(holder)) {
    const passed = declaredMembers[name];
    // A member the contract does not declare is the holder's member check's
    // (`CONTRACT_SLOT_INPUTS_UNDECLARED`), wherever the slot pairs a map.
    const accepted = schemaAtTypePath(contract, [name], ask.shape);
    if (!accepted || !passed || typeof passed !== "object") continue;
    const verdict = ask.compare({
      kind: "schema",
      source: { schema: passed },
      target: { schema: accepted },
      roles: { source: `what the slot passes as '${name}'`, target: `${targetLabel}'s inputType member '${name}'` },
    });
    if (verdict.verdict !== "refuses") continue;
    out.push({
      path: holder.slotPath,
      targetLabel,
      whole: true,
      message:
        `the slot at '${holder.slotPath}' passes '${name}' itself, which ${targetLabel}'s declared ` +
        `inputType does not accept: ${(verdict.conflicts ?? []).map((conflict) => conflict.message).join("; ")}.`,
    });
  }
  return out;
}

/**
 * Where a re-attempt is declared for this dispatch, described for a diagnostic,
 * or undefined when none is.
 *
 * The STEP's own policy — `retry` on the kernel-owned dispatch site — is
 * consulted, and the TARGET's, a field on an arbitrary kind, because a request
 * kind re-attempts inside its own `invoke()` where only it can tell a 429 from a
 * 500 — or, where the target writes none, the same field of what it sends
 * through. A live value is equally doomed by each. Which fields declare one, and
 * which holds, is `retry-budget.ts`'s.
 *
 * Only a STATICALLY KNOWN non-zero budget counts. An `attempts` written as CEL
 * says nothing here, and guessing would report a conflict against a manifest that
 * may never retry — the same posture the `use` case-map selector takes.
 */
function declaredRetry(
  step: RetryHolder,
  target: RetryHolder,
  dependencies: () => Iterable<RetryHolder & { readonly slot: string }>,
): { readonly where: string; readonly optOut?: string } | undefined {
  const retrying = (found: readonly RetryInForce[]) => found.find(({ budget }) => typeof budget === "number" && budget > 0);
  const onStep = retrying(retriesInForce(step));
  if (onStep) return { where: `the step's \`${onStep.field.name}\`` };
  const inside = retrying(retriesInForce(target, dependencies));
  if (!inside) return undefined;
  const { field, slot } = inside;
  if (slot === undefined) return { where: `the target's \`${field.name}\`` };
  const none = field.budgetAt.reduceRight((value, key) => `{ ${key}: ${value} }`, "0");
  return { where: `the ${slot}'s \`${field.name}\``, optOut: `${field.name}: ${none}` };
}
