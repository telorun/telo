/**
 * **What is in scope for CEL at one expression site.**
 *
 * A CEL expression is typed against an environment and a resolved context
 * schema that depend on WHERE it sits: the kind's step body contributes
 * `steps.<name>.result`, an error-bearing branch contributes `error`, a
 * `x-telo-bindings-from` field contributes its named bindings, an
 * `x-telo-context` region contributes its own scope resolved against the
 * enclosing array item, and the kernel globals are merged in per declaring
 * module. That assembly used to live inline in the analysis pass, built for one
 * `engine.analyze` call and discarded — so nothing outside the pass could ask
 * what a cursor sees.
 *
 * It is a QUERY here, and the pass is one of its callers. The other is the IDE:
 * completion, hover and signature help must offer exactly the names
 * `telo check` accepts, and two implementations of an open, growing scope rule
 * cannot be held in agreement by tests.
 *
 * Nothing here reports a diagnostic. The pass keeps every check it ever had;
 * what moved is the answer both halves need first.
 */
import { appendConcreteKey } from "@telorun/sdk";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { emittedStepIdentity, joinConcretePath } from "@telorun/sdk";
import { rootReferences, type CelEnvironment, type CelNode, type CheckAssumption } from "@telorun/cel";
import { STEP_GUARD_KEPT_ROOTS, stepGuardsAt } from "./step-guards.js";
import { unrunStepReads, type UnrunStepRead } from "./step-run-order.js";
import { AliasResolver, moduleScopedDefResolver, type ModuleScopes } from "./alias-resolver.js";
import { bindingContextProperties, BINDINGS_ANNOTATION } from "./cel-bindings.js";
import {
  buildImportInputCelEnvironment,
  importInputWithheld,
  buildParameterCelEnvironment,
  buildTypedCelEnvironment,
  celNamespaceNames,
  parseCelSource,
  registerModuleNamespaces,
} from "./cel-environment.js";
import { celSchemaResolver } from "./cel-schema-resolver.js";
import { chainForwardIn, chainSchemaIn } from "./cel-schema-node.js";
import { canonicalShapeSchema, NO_SHAPE_SCOPE } from "./resolve-schema-type-refs.js";
import { parseCanonicalTypeSchemaId } from "@telorun/sdk";
import { schemaReferenceParts } from "./schema-reference.js";
import type { ModuleGlobals } from "./flatten-for-analyzer.js";
import { type KindResolver, moduleAliasScope } from "./module-alias-scope.js";
import { importPathThrough } from "./scoped-name-resolver.js";
import { isScopedImport, scopedImportReach } from "./scoped-import-identity.js";
import { reportKeyCost } from "./cel-site-judgements.js";
import { TypedEnvironments } from "./typed-environments.js";
import { SiteContexts } from "./site-contexts.js";
import { DefinitionRegistry } from "./definition-registry.js";
import { isRuleExpression, ruleBindingsAt, type RuleBinding } from "./rule-bindings.js";
import { registerSatisfies } from "./rule-condition.js";
import { isKindDocument } from "./kind-declaration.js";
import { isModuleKind } from "./module-kinds.js";
import {
  celEvalModeAt,
  celEvalSites,
  delegatedSiteAt,
  type CelEvalMode,
  type CelEvalSites,
  kindCelEvalSites,
  type NamedShapeLookup,
} from "./eval-paths.js";
import { unsuppliedFunctionReason, type CelEnvironmentShape } from "./cel-environment-document.js";
import { computedElementSchema, delegatedContext, DELEGATED_WITHHELD_NAMES } from "./delegated-scope.js";
import { plainFormSchema } from "./plain-form-schema.js";
import { ELEMENT_FROM_ITEM, itemTargetPath, readRelativePointer } from "./element-from-item.js";
import {
  CEL_ENGINE,
  celExpressionsOf,
  defaultRegistry,
  extractAccessChains,
  INDEX_SEGMENT,
  isPathSentinel,
  isTaggedSentinel,
  makeTaggedSentinel,
  pathChainOfSource,
  plainChainOf,
} from "@telorun/templating";
import { droppedInputReason, droppedInputsOf, omittedInputReason, takesInput, withheldPerCall, type DroppedInput, type InputContractScope } from "./dropped-inputs.js";
import { entryCallOf, reachesCall, rootContextSays } from "./entry-call.js";
import { ROOT_CONTEXT_ANNOTATION } from "./root-context-inheritance.js";
import { bindingExistsAt, bindingsAbsentAt, CONTEXT_EVAL, unmarkedBindingsAbsentAtCompile } from "./context-eval.js";
import { inheritsRoot, undeclaredRootsAt, undeclaredRootWithheld } from "./context-undeclared-roots.js";
import { canonicalKindOf } from "./co-referrer-slot.js";
import { DeclarationLabels, entryLabel } from "./declaration-label.js";
import { isGeneratedDeclaration } from "./generated-name.js";
import { isTypeLevelName } from "./identifier-name.js";
import { CLOCK_ROOT, clockInScope, clockRootSchema, createdPerScopeRun } from "./clock-root.js";
import { pathTemplateParams, readFromPathTemplate, valueFromHolder } from "./context-from-path-template.js";
import { fromReferrerOwnKeywords, readFromReferrer } from "./context-from-referrer.js";
import { isPartial, partialObject } from "./context-partial.js";
import {
  nullableWhenHolds,
  readNullableWhen,
  withNull,
} from "./context-nullable-when.js";
import { schemaAtData, type DataToken } from "./schema-at-data.js";
import { entryPointOf, takesCallInputs } from "./role-roster.js";
import { MAPPING_ROOT, mappingPlaceOf, type ContractDirection } from "./extends-resolution.js";
import {
  analyzerContractScope,
  PERMISSIVE_CONTRACT,
  resolveContract,
  unansweredSchema,
  valueSchemaHostOf,
  type ContractHost,
} from "./invocation-contract.js";
import { judgeWithoutShapes } from "./schema-validation.js";
import {
  KERNEL_GLOBAL_NAMES,
  mergeKernelGlobalsIntoContext,
  UNTRUSTED_WITHHELD_NAMES,
  type KernelGlobalsIndex,
} from "./kernel-globals.js";
import { isUntrustedJudgement } from "./judged-declaration.js";
import { moduleCallNamesOf } from "./module-call-names.js";
import { inlineNamedShapes, type ExternalSchemaResolver } from "./schema-compat.js";
import type { FunctionReader, ResolvedFunction } from "./module-function-index.js";
import { auditFlagsOf, type CallableFlags, type CallableFlagsIndex } from "./callable-flags.js";
import { declaredDocument } from "./referenced-shape.js";
import { gatherPropertySchemas, resolveLocalRef, walkStepArray } from "./schema-walk.js";
import { readStepSlot, type StepSlot } from "./step-slot.js";
import { withCanonicalBodySchemaIds, withCanonicalRefSentinels } from "./resolve-schema-type-refs.js";
import { CONTEXT_WITHHELD, WITHHELD_BY, withheldBy, withheldReason } from "./context-withheld.js";
import { isEntryOwned } from "./entry-ownership.js";
import { placesThroughBody, type BodyAs } from "./placed-through-body.js";
import { parseKeys, pathText } from "./template-expansion.js";
import { valueDerivedContract } from "./value-derived-contract.js";
import {
  computedProducers,
  inferredResultSchema,
  OPEN_FACT,
  producerFact,
  sameNamedResult,
  stepContextAt,
  stepContextOf,
  stepContextOver,
  stepContextWithFacts,
  type ComputedProducer,
  type StepFact,
  type StepResultAlternative,
} from "./step-result-inference.js";
import { kindPlacementsOf } from "./kind-placements.js";
import { bodyDeclarationRequests, bodyEntryDeclarations } from "./template-body-lookup.js";
import { bodyForPath, bodyReferrersOf, pathBelowBody, scopeBelowBody, templateBodies, withTemplateSelf, type TemplateBody } from "./template-body.js";
import { dispatchedEntries } from "./template-dispatches.js";
import { selfViewOf } from "./template-self-view.js";
import { withCaughtData } from "./caught-member.js";
import { readingFor } from "./read-ledger.js";
import { scopeReadAt } from "./scoped-name-resolver.js";
import { scopeMemberNamed, scopeMemberOf } from "./scope-members.js";
import type { DeclarationRequests, ForwardEntry } from "./declaration-requests.js";
import {
  contextChainAt,
  elementOfCollection,
  extractContextsFromSchema,
  getContextHolder,
  getContextHolderPath,
  getManifestItem,
  navigateConcretePath,
  isParameterScope,
  resolveContextAnnotations,
  type MatchedContext,
} from "./validate-cel-context.js";
import { printedKindOf, printKindFor } from "./kind-spelling.js";

/** The schema typing `self` in a `Telo.Definition`'s own CEL. The author-facing
 *  schema resolves inheritance: with `base:` the child's own schema (the
 *  parent's config is internal); without it, `merge(parent, own)`. */
export function buildSelfSchema(definition: Record<string, any>, defs: DefinitionRegistry): Record<string, any> {
  return selfViewOf(
    defs.effectiveSchemaOf(definition as unknown as ResourceDefinition) as Record<string, any> | undefined,
    // A shape some configuration varies is read in that configuration alone.
    (id) => (defs.shapeLayerIdentity === undefined && defs.isWithheldShape(id) ? undefined : defs.shapeLookup(id)),
  );
}

/** Build the JSON Schema for the `inputs` CEL variable available inside an
 *  invocable template body — the shared contract resolver applied to the
 *  definition itself, so a body is typed against the exact signature callers are
 *  checked against and dispatch enforces. Walks the whole `extends` chain rather
 *  than one hop, so a definition two levels below the declaration still gets
 *  typed inputs. Undefined when nothing in the chain declares a contract —
 *  the caller signals opaque `map<string, dyn>` upstream. */
function lookupTemplateInputsSchema(
  definition: Record<string, any>,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  declarations: DeclarationRequests,
  scopes: ModuleScopes,
): Record<string, any> | undefined {
  return resolveContract(
    "inputType",
    undefined,
    definition as unknown as ResourceDefinition,
    analyzerContractScope(defs, aliases, scopes, declarations, judgeWithoutShapes),
  )?.schema;
}

/** Returns a "resolver-facing" view of the manifest where the fields used as
 *  navigation roots by Telo.Definition's `x-telo-context-from-root` annotations
 *  have been pre-augmented:
 *    - `schema`     → the `self` view (the declared fields, `kind` and `metadata`).
 *    - `inputType`  → resolved through the shared contract resolver, so
 *                     `x-telo-context-from-root: inputType` substitutes the
 *                     real signature. Without it the annotation would replace
 *                     the node verbatim with the inline `{kind, schema}` wrapper
 *                     the standard library writes everywhere, typing `inputs` as
 *                     `{kind, schema}` instead of the declared properties.
 *
 *  For non-definition manifests the original object is returned. */
export function manifestRootForResolver(
  m: Record<string, any>,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  declarations: DeclarationRequests,
  scopes: ModuleScopes,
): Record<string, any> {
  if (m.kind !== "Telo.Definition") return m;
  const inputs = lookupTemplateInputsSchema(m, defs, aliases, declarations, scopes);
  return {
    ...m,
    schema: buildSelfSchema(m, defs),
    ...(inputs ? { inputType: inputs } : {}),
  };
}

/**
 * Build a `steps` context schema for a kind's step body.
 * Walks each step in the manifest array, resolves the invoked resource's output
 * contract, and builds `steps.<name>.result` context entries.
 *
 * Resolution is the shared {@link resolveContract} — the invoked resource
 * manifest's own declaration, then the kind's, resolved to the nearest
 * declaration along `extends`, then permissive. Sharing it with the kernel is
 * what stops `telo check` from typing `steps.X.result` against one contract
 * while dispatch validates against another.
 *
 * The kind layer is what makes `x-telo-stream` properties on definitions
 * actually govern step-result chain validation — without it, the validator falls
 * back to permissive and the stream-opacity rule never fires.
 *
 * Recursion into nested step arrays is annotation-driven via
 * `x-telo-topology-role`. The analyzer recognises three role values:
 *   - `branch`     — value is an array of steps (e.g. then / else / do / catch).
 *   - `branch-list`— value is an array of objects each carrying further roled
 *                    sub-properties (e.g. elseif: [{ if, then }]).
 *   - `case-map`   — value is an object whose values are step arrays (e.g. cases).
 * No specific Telo.Sequence field name is hardcoded; any kind that uses
 * a step body and tags its branch fields with these roles works.
 *
 * The context exists whenever the manifest holds a step body, and is an empty
 * closed map when no step in it produces a result; undefined only when there
 * is no step body at all.
 */
export function buildStepContextSchema(
  manifest: Record<string, any>,
  defSchema: Record<string, any>,
  declarations: DeclarationRequests,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  scopes: ModuleScopes,
  /** The steps the judged expression reads; absent, every step. A step outside
   *  them and the pure steps they read is typed open, its target unread. */
  stepsRead?: ReadonlySet<string>,
): Record<string, any> | undefined {
  const bodies = stepRecordBodies(manifest, defSchema);
  if (bodies.length === 0) return undefined;
  const body = bodies.find((each) => each.entries.some(producesResult));
  if (!body) return stepContextOf({});

  const contractScope = analyzerContractScope(defs, aliases, scopes, declarations, judgeWithoutShapes);
  const readingModule = (manifest.metadata as { module?: string } | undefined)?.module;
  const { invoke: invokeField, outputType: outputTypeField, value: valueField } = body.slot;

  // Every step producing a result, by name: a name may be carried by several
  // (a branch pair, a loop's seed and the step advancing it), and it is typed
  // only by what all of them produce.
  const producers = new Map<string, StepProducer[]>();
  /** The names a named template repeat publishes, with its key's type. */
  const repeats = new Map<string, string>();
  const produce = (name: string, producer: StepProducer): void => {
    const named = producers.get(name);
    if (named) named.push(producer);
    else producers.set(name, [producer]);
  };

  const alternativeOf = (producer: StepProducer): StepResultAlternative => ({
    result: resultOf(producer),
    ...(producer.at === undefined ? {} : { at: producer.at }),
  });

  // A pure step dispatches nothing, so there is no contract to resolve: a
  // tagged value is its producer's fact, settled where it is read (a forward
  // included — its producer navigates what it names), and a literal is typed by
  // its own shape (`step-result-inference.ts`).
  const resultOf = (producer: StepProducer): Record<string, any> =>
    (producer.result ??= inferredResultSchema(producer.value, producer.at!) ?? PERMISSIVE_CONTRACT);

  for (const entry of body.entries) {
    const { name, step: s, stepPath } = entry;
    if (entry.repeatKey !== undefined) repeats.set(name, entry.repeatKey);
    if (entry.form === "none") continue;
    if (entry.form === "dispatch") {
      const invoke = s[invokeField] as Record<string, any>;
      produce(name, { dispatch: () => dispatchResult(invoke, stepPath) });
      continue;
    }
    produce(name, { value: s[valueField!], at: appendConcreteKey(stepPath, valueField!) });
  }

  /** What a dispatching step's result is: its target's contract. */
  function dispatchResult(invoke: Record<string, any>, stepPath: string): Record<string, any> {
    // A non-text `kind` is no declaration; the slot's schema check reports it.
    const invokedKind = typeof invoke.kind === "string" ? invoke.kind : undefined;
    const invokedName = invoke.name as string | undefined;
    // A named `!ref` carries the target's own manifest (which may narrow the
    // contract for this one instance); an inline `{ kind, ... }` step IS the
    // manifest. Either way the kind layer resolves through `extends`. A step
    // in a scope's region names the scope's members first.
    const invokedAlias = invoke.alias as string | undefined;
    const within = scopeReadAt(manifest, `${stepPath}.${invokeField}`);
    // An alias-qualified `!ref` names what the import exports (a scope's
    // `Telo.Import` first, then the module's own), never a same-named local.
    const qualified = invokedAlias !== undefined && invokedAlias !== "Self";
    const scoped = qualified ? scopeMemberNamed(invokedAlias, manifest as ResourceManifest, within) : undefined;
    const reach = scoped && isScopedImport(scoped) ? scopedImportReach(scoped, manifest) : undefined;
    const exportedModule =
      reach?.module ??
      (qualified ? moduleAliasScope<AliasResolver, KindResolver>(manifest.metadata, aliases, scopes.aliasesByModule).moduleForAlias?.(invokedAlias) : undefined);
    const invokedManifest = invokedName
      ? ((qualified
          ? exportedModule === undefined
            ? undefined
            : declarations.names.inModule(invokedName, exportedModule, reach?.importPath ?? importPathThrough(manifest, invokedAlias))
          : declarations.names.resolve(invokedName, readingModule, within, (m) => !invokedKind || m.kind === invokedKind)) as
          | Record<string, any>
          | undefined)
      : (invoke as Record<string, any>);
    const invokedDef = invokedKind
      ? contractScope.resolveIn(invokedKind, readingModule)
      : undefined;
    // Without an output-type field the composer allows no per-instance
    // narrowing, so only the invoked kind's contract types the result.
    const outputSchema =
      unansweredSchema(invokedDef, contractScope.resolveDefinition) ??
      resolveContract(
        (outputTypeField ?? "outputType") as ContractDirection,
        outputTypeField ? invokedManifest : undefined,
        invokedDef,
        contractScope,
      )?.schema;
    const derived =
      outputSchema || !outputTypeField
        ? undefined
        : valueDerivedContract(
            invokedManifest,
            defs.effectiveSchemaOf(invokedDef) as Record<string, any> | undefined,
            outputTypeField,
          );
    // The target's contract is embedded whole: a document of its own.
    const contract = outputSchema && declaredDocument(outputSchema);
    return contract ?? derived ?? PERMISSIVE_CONTRACT;
  }

  // The steps whose results the judged expression can reach: those it reads,
  // and those the pure steps among them read, transitively.
  const reached = stepsRead && new Set(stepsRead);
  if (reached) {
    const queue = [...reached];
    while (queue.length > 0) {
      for (const producer of producers.get(queue.shift()!) ?? []) {
        for (const read of stepNamesReadBy(producer.value)) {
          if (read === undefined) return buildStepContextSchema(manifest, defSchema, declarations, defs, aliases, scopes);
          if (!reached.has(read)) {
            reached.add(read);
            queue.push(read);
          }
        }
      }
    }
  }
  for (const [name, named] of producers) {
    for (const producer of named) {
      if (!producer.dispatch) continue;
      producer.result = reached && !reached.has(name) ? PERMISSIVE_CONTRACT : producer.dispatch();
    }
  }

  const stepProperties: Record<string, any> = {};
  for (const [name, named] of producers) {
    const entry = {
      type: "object",
      properties: { result: sameNamedResult(named.map(alternativeOf)) },
    };
    const keyed = repeats.get(name);
    // A named repeat's results are a map by element key: a map source's
    // string keys type it; a list source's int keys have no JSON Schema
    // spelling, so its entries stay open.
    stepProperties[name] =
      keyed === undefined
        ? entry
        : keyed === "string"
          ? { type: "object", additionalProperties: entry }
          : {};
  }
  return stepContextOf(stepProperties);
}

/** One step a step body registers in `steps`. */
export interface StepRecordEntry {
  readonly name: string;
  readonly step: Record<string, any>;
  /** Where the step is written in the manifest (`steps[0].try[1]`). */
  readonly stepPath: string;
  /** For a step a named template repeat emitted: the type of the repeat's
   *  element key. */
  readonly repeatKey?: string;
  /** Whether it dispatches, produces its result without dispatching, or —
   *  a control-flow wrapper a named repeat emitted — produces none. */
  readonly form: "dispatch" | "pure" | "none";
}

/** Whether a step registers a `steps.<name>.result` entry. */
function producesResult(entry: StepRecordEntry): boolean {
  return entry.form !== "none";
}

/** A field of a manifest holding a step body, and the steps it registers. */
export interface StepRecordBody {
  readonly field: string;
  readonly slot: StepSlot;
  readonly entries: readonly StepRecordEntry[];
}

/**
 * Every step body `manifest` writes where its kind's schema `defSchema`
 * declares one, in property order, each with the steps it registers in
 * `steps`, in walk order: a step a named template repeat emitted under the
 * repeat's name, an unnamed repeat's steps and a step producing no result (a
 * control-flow wrapper) not at all. The one reader of step names — the
 * `steps` record, the step-names class and a whole read of `steps` all list
 * names through it.
 */
export function stepRecordBodies(manifest: Record<string, any>, defSchema: Record<string, any>): StepRecordBody[] {
  const props = defSchema.properties as Record<string, any> | undefined;
  if (!props) return [];
  const out: StepRecordBody[] = [];
  for (const [field, fieldSchema] of Object.entries(props)) {
    const slot = readStepSlot(fieldSchema);
    if (!slot) continue;
    const steps = manifest[field];
    if (!Array.isArray(steps)) continue;
    const itemSchema = resolveLocalRef(fieldSchema.items as Record<string, any> | undefined, defSchema);
    const entries: StepRecordEntry[] = [];
    walkStepArray(steps, itemSchema, defSchema, field, (s, stepPath) => {
      const emitted = emittedStepIdentity(s);
      if (emitted && !("repeat" in emitted)) return;
      const name = emitted && "repeat" in emitted ? emitted.repeat : s.name;
      if (typeof name !== "string") return;
      const repeatKey = emitted && "repeat" in emitted ? typeof emitted.key : undefined;
      const invoke = s[slot.invoke];
      // Only invoke and value steps register a `steps.<name>.result` entry —
      // control-flow wrappers (try/if/while/switch/throw) don't produce a
      // result and must not shadow real entries with a permissive
      // `additionalProperties: true`, or unknown step references slip through
      // chain validation.
      const form =
        invoke && typeof invoke === "object" ? "dispatch" : slot.value && slot.value in s ? "pure" : "none";
      if (form === "none" && repeatKey === undefined) return;
      entries.push({ name, step: s, stepPath, ...(repeatKey !== undefined ? { repeatKey } : {}), form });
    });
    out.push({ field, slot, entries });
  }
  return out;
}

/** The names the `steps` record of `manifest` lists, in order: the first step
 *  body registering any; empty where its bodies register none, undefined where
 *  it writes no step body. */
export function stepRecordNames(manifest: Record<string, any>, defSchema: Record<string, any>): string[] | undefined {
  const bodies = stepRecordBodies(manifest, defSchema);
  if (bodies.length === 0) return undefined;
  const body = bodies.find((each) => each.entries.some(producesResult));
  return [...new Set((body?.entries ?? []).filter(producesResult).map((entry) => entry.name))];
}

/** One step producing `steps.<name>.result`: a dispatch's contract, or a pure
 *  step's value, resolved when first read. */
interface StepProducer {
  result?: Record<string, any>;
  /** A dispatching step's result, read from its target. */
  dispatch?: () => Record<string, any>;
  value?: unknown;
  /** Where a pure step's value is written. */
  at?: string;
}

/** Where a resource of this kind receives call arguments: undefined unless its
 *  role's entry point takes them (`invoke`, `run`); otherwise its eval sites,
 *  since a compile-eval field is resolved before any call exists. */
function callArgumentSites(
  definition: ResourceDefinition | undefined,
  defs: DefinitionRegistry,
  shapes: NamedShapeLookup,
): CelEvalSites | undefined {
  if (!definition) return undefined;
  if (!takesCallInputs(entryPointOf(defs.effectiveKindOf(definition)?.role))) return undefined;
  return kindCelEvalSites(definition, defs, shapes);
}

export function collectErrorContextScopes(
  defSchema: Record<string, any> | undefined,
): Map<string, Record<string, any>> {
  const out = new Map<string, Record<string, any>>();
  if (!defSchema || typeof defSchema !== "object") return out;
  const seen = new Set<Record<string, any>>();

  const walk = (schema: Record<string, any> | undefined): void => {
    if (!schema || typeof schema !== "object" || seen.has(schema)) return;
    seen.add(schema);

    const props = schema.properties as Record<string, any> | undefined;
    if (props) {
      for (const [fieldName, fieldSchema] of Object.entries(props)) {
        if (fieldSchema && typeof fieldSchema === "object") {
          const errCtx = (fieldSchema as Record<string, any>)["x-telo-error-context"];
          if (errCtx && typeof errCtx === "object" && !out.has(fieldName)) {
            out.set(fieldName, errCtx as Record<string, any>);
          }
        }
        walk(resolveLocalRef(fieldSchema as Record<string, any>, defSchema));
      }
    }
    if (schema.items) walk(resolveLocalRef(schema.items as Record<string, any>, defSchema));
    for (const key of ["oneOf", "anyOf", "allOf"] as const) {
      const arr = schema[key];
      if (Array.isArray(arr)) for (const sub of arr) walk(resolveLocalRef(sub, defSchema));
    }
    if (schema.$defs && typeof schema.$defs === "object") {
      for (const sub of Object.values(schema.$defs as Record<string, any>)) {
        walk(sub as Record<string, any>);
      }
    }
  };

  walk(defSchema);
  return out;
}

/**
 * Return the error-context schema for a CEL `path` when the path lies within
 * (any depth under) one of the error-bearing fields, else undefined. A path is
 * "within" field `f` when it contains a segment `f[<index>]`. When multiple
 * error-bearing fields match (e.g. a `finally` nested inside a `catch`), the
 * deepest — the one whose segment appears latest in the path — wins, so the
 * innermost branch's schema governs.
 */
export function errorContextForPath(
  path: string,
  scopes: Map<string, Record<string, any>>,
): Record<string, any> | undefined {
  let best: { index: number; schema: Record<string, any> } | undefined;
  for (const [fieldName, schema] of scopes) {
    const escaped = fieldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const match of path.matchAll(new RegExp(`(^|\\.)${escaped}\\[\\d+\\]`, "g"))) {
      if (best === undefined || match.index > best.index) {
        best = { index: match.index, schema };
      }
    }
  }
  return best?.schema;
}

/** Add a kind's named bindings to a resolved context, when the context declares
 *  a bindings region. They go UNDER the context's own properties: a scope
 *  variable wins over a same-named binding at runtime, so static typing has to
 *  agree (the collision itself is `BINDING_NAME_RESERVED`). */
export function withBindingNames(
  contextSchema: Record<string, any>,
  resource: Record<string, any>,
): Record<string, any> {
  const field = contextSchema[BINDINGS_ANNOTATION];
  if (typeof field !== "string") return contextSchema;
  const bindings = resource[field];
  if (bindings === null || typeof bindings !== "object" || Array.isArray(bindings)) {
    return contextSchema;
  }
  return {
    ...contextSchema,
    properties: {
      ...bindingContextProperties(bindings as Record<string, unknown>, contextSchema),
      ...(contextSchema.properties ?? {}),
    },
  };
}

/**
 * What one CEL expression is typed against.
 *
 * Both halves, never a flattened name list: the environment answers "what
 * names exist and what type does this expression have", the context schema
 * answers "what shape does that name carry" — which is what a hover tooltip and
 * a member completion are made of, and what a name list throws away.
 */
export interface CelScope {
  /** The environment typed for this expression's path. */
  env: CelEnvironment;
  /** The resolved `x-telo-context` schema merged with the kernel globals, or
   *  null when no context applied (the environment alone types the site). */
  contextSchema: Record<string, any> | null;
  /** The names a call's receiver may be for the call to resolve as a MODULE
   *  call, in the scope of the module that DECLARED this expression.
   *
   *  Part of the scope rather than of the environment because it is not a name
   *  a value can be read under: a module name types nothing, is in no context
   *  schema, and answers only "is this call the catalog's or another module's".
   *  It belongs here for the reason everything else does — the editor and the
   *  checker must read one expression the same way. */
  moduleNames: ReadonlySet<string>;
  /** The CEL type a module call at this site yields — its callee's declared
   *  `returns` — or undefined where the callee is not known. */
  moduleCallType: (qualified: string) => string | undefined;
  /** The schema a module call's result carries, for what a value built from
   *  it forwards. */
  moduleCallResult: (qualified: string) => Record<string, any> | undefined;
  /** The derived flags of the function a module call reaches. */
  moduleCallFlags: (qualified: string) => CallableFlags | undefined;
  /** What a module call at this site resolves to — the callable resource, its
   *  parameters and result — or undefined where it resolves to no callable. */
  moduleFunction: (qualified: string) => ResolvedFunction | undefined;
  /** The functions a call through `receiver` (`Self`, the module's own name, an
   *  import alias) may name here, in declaration order: what `<receiver>.` offers
   *  and every one of them resolves. */
  moduleFunctionsOf: (receiver: string) => ReadonlyArray<{ name: string; function: ResolvedFunction }>;
  /** The schema node the plain chain `chain` is read from where the site's
   *  environment types it — the node the engine names for its result — or
   *  undefined where it names none or one saying nothing. */
  chainSchema: (chain: string) => Record<string, any> | undefined;
  /** {@link chainSchema} as a step forwarding the chain carries it: read where
   *  the node sits in its document, so a `#…` reference in it still resolves. */
  chainForward: (chain: string) => Record<string, any> | undefined;
  /** Set where the site is an accessor field's value: the names a chain there
   *  may start at. Such a value is named and never evaluated, so nothing else
   *  the scope types — a function, a kernel global, a module call — may be
   *  written there (`ACCESSOR_NOT_PLAIN_CHAIN`). */
  accessorBindings?: readonly string[];
  /** Bindings named at the site that hold no value there, beside the ones its
   *  regions withhold: what the withheld-read check refuses every read of. */
  withheldBindings?: ReadonlySet<string>;
  /** The roots read from the placements of the resource (`"*"`), each with the
   *  kinds binding it, as the file spells them; absent where there is none. */
  inheritedRoots?: ReadonlyMap<string, readonly string[]>;
  /** What a rule's expression reads beside the environment's names, for a
   *  listing: the rule's own check judges reads of them, not the site's. */
  ruleBindings?: readonly RuleBinding[];
  /** The environment the site's expression is delegated to, by name; absent at
   *  a site the kernel evaluates. */
  delegatedTo?: string;
  /** Whether the evaluator the site is delegated to supplies a catalog function;
   *  absent where nothing decides it. */
  suppliesFunction?: (name: string) => boolean;
  /** The step guards enclosing the site, outermost first, as the checker's
   *  assumptions; absent where none does. */
  assumptions?: readonly CheckAssumption[];
  /** Whether `env` declares every root the site may read. False only at a kind
   *  document's site no context of the definition covers — a rule condition or
   *  an example in its `schema:`, written for a scope of its own. */
  rootsDeclared: boolean;
}

/** The analyzer state a scope is resolved against — everything a manifest set
 *  contributes, gathered once per analysis. */
export interface CelScopeInputs {
  /** The base (untyped) CEL environment. */
  celEnv: CelEnvironment;
  defs: DefinitionRegistry;
  aliases: AliasResolver;
  scopes: ModuleScopes;
  /** A named shape by its id — what every `$ref: telo:<Module>/<Type>` a
   *  context, a contract or an eval site reaches resolves to. */
  shapes: NamedShapeLookup;
  /** Every other declaration a scope reads, by request — the slots
   *  referencing a resource among them: with none, a binding typed from its
   *  referrer is what it declares itself. */
  declarations: DeclarationRequests;
  kernelGlobals: KernelGlobalsIndex;
  /** The module doc carrying the Application-only `ports` namespace. */
  moduleManifest?: ResourceManifest;
  /** CEL call names per declaring module (`moduleCallNamesByModule`). Optional
   *  so a caller that never analyzes a module call (a scope query over a single
   *  detached manifest) need not build one; absent leaves every call the
   *  catalog's. */
  moduleCallNames?: ReadonlyMap<string, ReadonlySet<string>>;
  /** What a module call resolves to (`module-function-index.ts`). Optional for
   *  the same reason; absent leaves every module call `dyn`. */
  moduleFunctions?: FunctionReader;
  /** Each function's derived determinism and host-backedness
   *  (`callable-flags.ts`). Optional for the same reason; absent leaves a module
   *  call carrying no flag. */
  callableFlags?: CallableFlagsIndex;
  /** The observed-state-only context, used where no `x-telo-context` matched. */
  observedStateContext: Record<string, any> | null;
  /** A referrer's kind, resolved in the scope of the module declaring it. */
  definitionOf?: (m: ResourceManifest) => ResourceDefinition | undefined;
  /** The data of the codes the catch entry holding `path` matches — the catch
   *  ladder's answer — which every `x-telo-caught-member: data` member of the
   *  site's context takes. Absent, or undefined for a path, a marked member keeps
   *  the schema it declares. */
  caughtDataAt?: (m: ResourceManifest, path: string) => Record<string, any> | undefined;
  /** The loop bindings a template body's `!for-each` puts in scope at `path`
   *  of an expanded definition, as context properties. */
  loopBindingsAt?: (m: ResourceManifest, path: string) => Record<string, Record<string, any>> | undefined;
  /** The steps the expressions judged read; absent, every step. */
  stepsRead?: ReadonlySet<string>;
  /** Every name the `steps` record of a resource lists, in order, where the
   *  resource holds only the steps read ({@link stepContextOver}); absent, the
   *  names its steps carry. */
  stepNamesAt?: (m: ResourceManifest) => readonly string[] | undefined;
  /** The typed environments built so far, shared by every resolver of one
   *  analysis; absent, the resolver keeps its own. */
  typedEnvironments?: TypedEnvironments;
  /** The sites' contexts derived so far, shared by every resolver of one
   *  analysis; absent, the resolver keeps its own. */
  siteContexts?: SiteContexts;
  /** A named shape some configuration varies, as this resolver's key answers
   *  it — undefined for one no configuration varies. Absent, every shape is
   *  the same wherever the resolver reads it. */
  varyingShapeAnswer?: (id: string) => Record<string, any> | undefined;
  /** The body a declaration another body writes runs, as this resolver's key
   *  decides it. Absent, every such body is read as written. */
  bodyAs?: BodyAs;
}

/**
 * One way the bindings typed from a resource's referrers (`x-telo-context-from-
 * referrer`) are typed at a site: each such binding's type, and the referrers
 * that give it. A site whose referrers all agree has one.
 */
export interface ReferrerVariant extends SiteTyping {
  /** Who gives this typing: `label` the resource whose scope declares it (the
   *  outermost of a chain), `manifest` / `path` the slot referencing the
   *  resource directly, `via` the referrers typing that slot's scope in turn —
   *  the next link out of the chain, absent where the scope typed it itself. */
  readonly referrers: ReadonlyArray<ReferrerLink>;
  /** What the same referrers give each site of the resource this one is typed
   *  through — the collection a `row` is an element of, a step whose result it
   *  reads — by {@link siteKey}, where such a site inherits a root. */
  readonly through?: ReadonlyMap<string, SiteTyping>;
  /** The roots read through `"*"` whose chain of placements ends at a resource
   *  nothing references. */
  readonly unplaced?: ReadonlySet<string>;
  /** The chain of what types it ended at a resource nothing references: the
   *  resource is part of nothing that is drawn. */
  readonly drawnNowhere?: true;
  /** Set where only the body of the kind holding the resource, or a field of
   *  it, gives this typing: what that body hands on, read where it places it. */
  readonly handedOn?: true;
}

/** What the placements of a resource make of one site's context. */
export interface SiteTyping {
  /** Each node its referrers type, keyed by its location in the context — the
   *  binding, then each member beneath it, joined by {@link LOCATION_SEPARATOR}. */
  readonly bindings: Readonly<Record<string, Record<string, any>>>;
  /** Who gives each root read through `"*"` its reading in `bindings`: the
   *  resource whose region binds it, or the one no root travels past. */
  readonly inherited?: Readonly<Record<string, readonly RootSource[]>>;
  /** The same for each node typed by name, and for a node beneath one whose
   *  reading came from further out, by location. */
  readonly named?: Readonly<Record<string, readonly RootSource[]>>;
  /** The roots read at the site that nothing binds and no placement was asked
   *  for, or none references the resource, each as it is withheld. */
  readonly unbound?: Readonly<Record<string, Record<string, any>>>;
  /** The site's own resource, for each node its kind is called without, by
   *  location: nothing referencing it gives that reading. */
  readonly dropped?: Readonly<Record<string, readonly RootSource[]>>;
}

/** A resource giving an inherited root its reading, as a message names it. */
export interface RootSource {
  readonly label: string;
  readonly kind: string;
  /** The entry's own modules wrote a slot on the way from the resource to it. */
  readonly application?: true;
}

/** One slot referencing a resource, and the referrers its own typing came from. */
export interface ReferrerLink {
  readonly manifest: ResourceManifest;
  readonly path: string;
  readonly label: string;
  readonly via?: ReadonlyArray<ReferrerLink>;
}

/** Whose referrers type a node: a declaration, or an entry of a template body
 *  of `definition`, which only the body's own slots reference. */
type ReferrerSubject =
  | { readonly manifest: ResourceManifest }
  | { readonly entry: ResourceManifest; readonly definition: ResourceManifest };

/** One slot referencing a resource: the resource holding it, a resolver entered
 *  on that resource, and the site the slot is. */
interface ReferrerSite {
  readonly referrer: ResourceManifest;
  readonly slot: string;
  readonly sub: CelScopeResolver;
  readonly siteAt: (mode: CelEvalMode | undefined, reads: SiteReads | undefined) => CelSiteRef;
  /** Where the kind holding the slot places what it is given: read for what the
   *  calls on the way withhold alone. */
  readonly through?: true;
  /** The kind whose body or mapping holds the slot, read for what it binds alone. */
  readonly placedBy?: ResourceManifest;
}

/** Whether a place giving `demand` the reading `schema` leaves its root out,
 *  whatever stands further out: a binding read by name keeps its own keywords
 *  where a place on the way only lacks it. */
const leavesOut = (demand: Pick<Demand, "inherited" | "from">, schema: Record<string, any> | undefined): boolean => {
  if (schema === undefined) return demand.inherited && !isTypeLevelName(demand.from[0]!);
  const by = withheldBy(schema);
  return withheldReason(schema) !== undefined && by !== "placement" && (by !== "lacking" || demand.inherited);
};

/** What a place says nothing of. */
const SAYS_NOTHING: Reading = { schema: {}, sources: [] };

/** What a chain leaves open: its end, where nothing binds or withholds it. */
const OPEN: Reading = { sources: [], unplaced: true };

/** Joins the steps of a context node's location in {@link SiteTyping.bindings}. */
export const LOCATION_SEPARATOR = "\u0000";

/** The names an expression reads: its roots, and the steps read through
 *  `steps` — every one, for a read of it whole. */
export interface SiteReads {
  readonly roots: ReadonlySet<string>;
  readonly steps: ReadonlySet<string> | "all";
}

/** What the expressions `sources` of one site read. */
export function siteReadsOf(sources: readonly string[], moduleNames?: ReadonlySet<string>): SiteReads {
  const roots = new Set<string>();
  const steps = new Set<string>();
  let whole = false;
  for (const source of sources) {
    const parsed = parseCelSource(source, moduleNames);
    if (!parsed) continue;
    for (const root of rootReferences(parsed.root)) roots.add(root);
    if (!roots.has("steps")) continue;
    for (const chain of extractAccessChains(parsed.root)) {
      if (chain[0] !== "steps") continue;
      if (chain.length < 2 || chain[1] === INDEX_SEGMENT) whole = true;
      else steps.add(chain[1]!);
    }
  }
  return { roots, steps: whole ? "all" : steps };
}

const NO_STEPS: ReadonlySet<string> = new Set();

/** One node typed from the slots referencing the resource, at one site. */
interface TypedNode {
  /** Its location in the site's context, joined by {@link LOCATION_SEPARATOR}. */
  readonly location: string;
  /** The path through the referrer's scope. */
  readonly from: readonly string[];
  readonly mode: CelEvalMode | undefined;
  /** What it is where no referrer types it. */
  readonly own: Record<string, any>;
  /** Read through `"*"`: only a root a region binds types it. */
  readonly inherited: boolean;
  /** An inherited node some of whose members its placement binds. */
  readonly partial: boolean;
  /** Read each time the resource is called: what no call binds is withheld. */
  readonly perCall: boolean;
}

/** One site with the nodes its placements type. */
interface TypedSite {
  readonly site: CelSiteRef;
  readonly nodes: readonly TypedNode[];
  readonly unbound: Readonly<Record<string, Record<string, any>>>;
  /** The nodes the resource's own contract leaves without a value, by
   *  location, whatever references it. */
  readonly dropped: Readonly<Record<string, Record<string, any>>>;
  /** Each node or root its kind is called without, by the resource itself. */
  readonly droppedBy: Readonly<Record<string, readonly RootSource[]>>;
}

/** What one referrer gives one path of its scope. */
interface Reading {
  /** Absent where its scope lacks the path. */
  readonly schema?: Record<string, any>;
  readonly sources: readonly RootSource[];
  /** Who gives a member beneath the path its reading, by its location beneath
   *  it, where another resource does. */
  readonly beneath?: Readonly<Record<string, readonly RootSource[]>>;
  /** The chain ended at a resource nothing references. */
  readonly unplaced?: true;
}

/** One distinct set of readings, and the referrers that give it. */
interface Placement {
  readonly readings: ReadonlyMap<string, Reading>;
  readonly referrers: ReferrerLink[];
  /** {@link ReferrerVariant.handedOn}. */
  readonly handedOn?: true;
}

/** What a site's typed nodes ask a referrer for. */
type Demand = Pick<TypedNode, "from" | "mode" | "inherited" | "perCall">;

const demandKey = ({ from, mode, inherited, perCall }: Demand): string =>
  `${inherited ? "*" : ""}${perCall ? "" : "."}${mode ?? ""}\0${from.join("/")}`;

/** A site of one resource: its eval mode and where it is. */
const siteKey = (site: Pick<CelSiteRef, "path" | "mode">): string => `${site.mode ?? ""}\0${site.path}`;

/** The typings of several sites of one resource that one placement gives. */
interface JointTyping {
  readonly typings: ReadonlyMap<string, SiteTyping>;
  readonly referrers: readonly ReferrerLink[];
  /** The nodes, by {@link siteKey} and location, whose chain ended at a resource
   *  nothing references. */
  readonly unplaced: ReadonlySet<string>;
  /** Those whose chain ended so in the body a forward view stands in, before
   *  the consumer that wrote the site was read. */
  readonly forwarded: ReadonlySet<string>;
  /** {@link ReferrerVariant.handedOn}. */
  readonly handedOn?: true;
}

/** What the consumer that wrote sites of a forward view gives them, by
 *  {@link siteKey} and {@link demandKey}, under one placement of it. */
interface ConsumerPlacement {
  readonly readings: ReadonlyMap<string, ReadonlyMap<string, Reading>>;
  readonly referrers: readonly ReferrerLink[];
  /** {@link ReferrerVariant.handedOn}. */
  readonly handedOn?: true;
}

/** Whether `site` is evaluated each time the resource is called. */
const isPerCall = ({ mode, createdOnce }: Pick<CelSiteRef, "mode" | "createdOnce">): boolean => !createdOnce && (mode === undefined || mode === "runtime");

/** The site the slot at `path` of `source` is at a mode, under `regions`. */
function slotSite(source: ResourceManifest, path: string, regions: MatchedContext[]): ReferrerSite["siteAt"] {
  const innermost = regions[regions.length - 1];
  return (mode, reads) => ({
    source,
    path,
    ...(innermost ? { contextSchema: innermost.schema, matchedScope: innermost.scope } : {}),
    contexts: regions,
    ...(mode !== undefined ? { mode } : {}),
    ...(reads ? { reads } : {}),
  });
}

/** What the resolvers of one analysis share: what each resource's referrers
 *  give the nodes asked of them, and which are being computed. */
interface ReferrerTypeIndex {
  readonly placements: WeakMap<ResourceManifest, Map<string, readonly Placement[]>>;
  /** Results computed while a chain led back to a resource being typed, kept
   *  until the outermost computation ends. */
  readonly partial: Map<string, readonly Placement[]>;
  readonly inProgress: Set<string>;
  /** How often a chain led back to a resource being typed. */
  loops: number;
  readonly ids: WeakMap<ResourceManifest, number>;
  /** Each template body entry as a referrer names it: its kind canonical and
   *  its module the defining one's. */
  readonly entries: WeakMap<ResourceManifest, ResourceManifest>;
  /** What each kind's contract drops ({@link droppedInputsOf}). */
  readonly dropped: Map<ResourceDefinition, ReadonlyMap<string, DroppedInput>>;
  /** A resolver entered on each referrer and each body a value is read through. */
  readonly entered: WeakMap<ResourceManifest, CelScopeResolver>;
  /** What references each entry of a body, by the entry's name. */
  readonly bodyReferrers: WeakMap<ResourceManifest, ReturnType<typeof bodyReferrersOf>>;
  /** The context each kind declares at its schema root. */
  readonly rootContexts: Map<ResourceDefinition, Record<string, any> | undefined>;
  next: number;
}

const stableJson = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
      : v,
  );

/** `schema` with the node at `location` — the binding, then each member
 *  through `properties` — replaced by `replace`, copied on the way; `schema`
 *  itself where it holds nothing there. */
function replacedAt(
  schema: Record<string, any>,
  location: readonly string[],
  replace: (node: Record<string, any>) => Record<string, any>,
): Record<string, any> {
  const [step, ...rest] = location;
  if (step === undefined) return replace(schema);
  const properties = schema.properties;
  if (!properties || typeof properties !== "object") return schema;
  const node = (properties as Record<string, any>)[step];
  if (!node || typeof node !== "object" || Array.isArray(node)) return schema;
  const next = replacedAt(node, rest, replace);
  return next === node ? schema : { ...schema, properties: { ...properties, [step]: next } };
}

/** The locations, in the context, of every node the regions mark
 *  `x-telo-context-partial` — each binding as the innermost region declaring
 *  its name declares it — outermost first. */
function partialLocations(
  regions: ReadonlyArray<{ schema: Record<string, any> | undefined }>,
): string[][] {
  const owners = new Map<string, unknown>();
  for (const region of regions) {
    const properties = region.schema?.properties;
    if (!properties || typeof properties !== "object") continue;
    for (const [name, binding] of Object.entries(properties as Record<string, unknown>)) owners.set(name, binding);
  }
  const out: string[][] = [];
  const visit = (node: unknown, location: string[]): void => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    if (isPartial(node)) out.push(location);
    const properties = (node as { properties?: unknown }).properties;
    if (!properties || typeof properties !== "object") return;
    for (const [key, child] of Object.entries(properties as Record<string, unknown>)) visit(child, [...location, key]);
  };
  for (const [name, binding] of owners) visit(binding, [name]);
  return out;
}

/** A concrete path (`mounts[0].auth`) as its steps. */
function tokensOfPath(path: string): DataToken[] {
  const tokens: DataToken[] = [];
  for (const match of path.matchAll(/\[(\d+)\]|([^.[\]]+)/g)) {
    tokens.push(match[1] !== undefined ? Number(match[1]) : match[2]!);
  }
  return tokens;
}

/** One CEL site, as the manifest visitor reports it. Structural on purpose —
 *  the resolver takes the fields it reads, not the visitor's event type, so a
 *  caller that located a site some other way (a cursor in an editor buffer) can
 *  ask the same question. */
export interface CelSiteRef {
  source: ResourceManifest;
  path: string;
  contextSchema?: Record<string, any>;
  matchedScope?: string;
  /** Every region in force at the path, outermost first, ending with the one
   *  `contextSchema` names. Each adds to those enclosing it. */
  contexts?: readonly MatchedContext[];
  /** The site's eval mode: a binding whose `x-telo-context-eval` does not list
   *  it is out of scope there. Unknown, a binding listing `compile` or
   *  `runtime` stays. At a `delegated` one nothing the kernel binds is in scope
   *  but `variables`, and the environment's own bindings are. */
  mode?: CelEvalMode;
  /** The site is evaluated when its resource is created — a template body
   *  entry's included, whose `mode` is unknown: `"*"` is read at `compile`. */
  createdOnce?: true;
  /** What the expression at the site reads, which says which roots `"*"` is
   *  asked for; absent, every root a placement binds. */
  reads?: SiteReads;
  /** How the bindings typed from the resource's referrers are typed here —
   *  one of {@link CelScopeResolver.siteVariants}. Absent, the first. */
  variant?: ReferrerVariant;
}

/**
 * The CEL scope rule, applied per resource and then per expression.
 *
 * Stateful across a resource because the per-resource half — the step context,
 * the error-bearing regions, the invocation context — is derived from the kind's
 * schema once and read by every expression in that resource. `enterResource`
 * establishes it; `scopeFor` answers for one path.
 */
const NO_MODULE_CALL_NAMES: ReadonlyMap<string, ReadonlySet<string>> = new Map();

/** The globals `buildTypedCelEnvironment` types from the module doc, never
 *  from a context property of the same name. */
const GLOBALS_TYPED_FROM_MODULE: ReadonlySet<string> = new Set(["ports", "module"]);

/** The context a site's environment is built from, references intact, by the
 *  context {@link CelScopeResolver.resolveContextFor} returns with named shapes
 *  inlined for the readers placing the site. */
const engineContexts = new WeakMap<Record<string, any>, Record<string, any>>();

/** The roots a derived context holds that no region declares and nothing else
 *  binds at its site. */
const undeclaredRootsOfContext = new WeakMap<Record<string, any>, ReadonlySet<string>>();

/** The roots a context reads from the placements, each with the kinds binding it. */
const inheritedRootsOf = new WeakMap<Record<string, any>, ReadonlyMap<string, readonly string[]>>();

/** The one resolver of each analysis's named-shape lookup, and the one reading
 *  every shape in its plain form. */
const resolvers = new WeakMap<object, import("@telorun/cel").SchemaTypeResolver>();
const plainResolvers = new WeakMap<object, import("@telorun/cel").SchemaTypeResolver>();

export class CelScopeResolver {
  /** The context standing in where no `x-telo-context` matched, one per
   *  module's globals. */
  private readonly fallbackContexts = new WeakMap<Record<string, any>, Record<string, any>>();
  /** Each fallback context with the clock beside its globals, for a per-call site. */
  private readonly clockedFallbacks = new WeakMap<Record<string, any>, Record<string, any>>();
  private readonly typedEnvironments: TypedEnvironments;
  private readonly siteContexts: SiteContexts;
  /** How a context annotation's subpath crosses reference slots, built on first use. */
  private crossingHost: ContractHost | undefined;
  private contractScope: InputContractScope | undefined;
  private readonly bodyReadings = new WeakMap<ResourceManifest, { readonly declarations: DeclarationRequests; readonly referenceHost: ContractHost }>();

  /** Per-resource state, replaced at each `enterResource`. */
  private stepContext: Record<string, any> | undefined;
  private invocationContext: Record<string, any> | undefined;
  private errorScopes: Map<string, Record<string, any>> = new Map();
  /** The same two facts per `resources:` entry of a `Telo.Definition` — a
   *  template body is a declaration of ANOTHER kind, so its step body and its
   *  error branches are that kind's, not the enclosing definition's. */
  private bodyScopes: Array<{
    prefix: string;
    scopePrefix: string;
    /** The entry as the body writes it — its identity among the referrers. */
    entry: ResourceManifest;
    manifest: Record<string, any>;
    /** The entry as the template declares it: of the defining module, whose
     *  names and imports its references are written in. */
    declared: Record<string, any>;
    stepContext: Record<string, any> | undefined;
    inputsSchema: Record<string, any> | undefined;
    argumentSites: CelEvalSites | undefined;
    errorScopes: Map<string, Record<string, any>>;
    contexts: ReadonlyArray<{ scope: string; schema: Record<string, any> }>;
    sites: CelEvalSites;
    /** The entry's kind's author schema, inheritance folded. */
    schema: Record<string, any> | undefined;
    definition: ResourceDefinition | undefined;
  }> = [];
  /** The current resource's kind's author schema, inheritance folded — what a
   *  `x-telo-context-nullable-when` rule reads defaults from. */
  private authorSchema: Record<string, any> | undefined;
  /** The regions and eval sites of the current resource's kind — what types a
   *  chain an `x-telo-context-element-from-item` pointer names, at its own site. */
  private kindContexts: ReadonlyArray<{ scope: string; schema: Record<string, any> }> = [];
  private kindSites: CelEvalSites = celEvalSites(undefined);
  /** Element-from-item targets being typed, so a pointer leading back is untyped. */
  private readonly itemsInProgress = new Set<string>();
  /** The resource entered last, and its kind. */
  private current: ResourceManifest | undefined;
  private currentDefinition: ResourceDefinition | undefined;
  /** Per step context: its computed producers' facts and read groups. */
  private readonly stepFacts = new WeakMap<object, StepFacts>();
  /** The same, by the placement typing the producers' own sites. */
  private readonly placedStepFacts = new WeakMap<object, WeakMap<object, StepFacts>>();
  /** The input contract a step body's `inputs` is typed from, when the
   *  resource or its kind declares one. */
  private inputsSchema: Record<string, any> | undefined;
  /** Set only when the resource's kind receives call arguments. */
  private argumentSites: CelEvalSites | undefined;
  /** The `inputs` a scope member's creation-time fields read: the input contract
   *  of the holder opening its scope, when that scope is opened by dispatch. */
  private openingInputs: Record<string, any> | undefined;
  /** The enclosing definition's `self` schema, resolved once per resource. A
   *  template body's contexts resolve against the BODY, so `self` — the one
   *  binding anchored on the definition — is substituted before they do. */
  private selfSchema: Record<string, any> | undefined;

  private readonly referrerTypes: ReferrerTypeIndex;

  constructor(
    private readonly inputs: CelScopeInputs,
    shared?: ReferrerTypeIndex,
  ) {
    this.referrerTypes = shared ?? {
      placements: new WeakMap(),
      partial: new Map(),
      inProgress: new Set(),
      loops: 0,
      ids: new WeakMap(),
      entries: new WeakMap(),
      dropped: new Map(),
      entered: new WeakMap(), bodyReferrers: new WeakMap(), rootContexts: new Map(),
      next: 0,
    };
    this.typedEnvironments = inputs.typedEnvironments ?? new TypedEnvironments();
    this.siteContexts = inputs.siteContexts ?? new SiteContexts();
  }

  /** How a context annotation's path crosses the reference sites of the
   *  declarations it walks — the host the typing and the declaration resolver
   *  both read through. */
  get referenceHost(): ContractHost {
    const { defs, aliases, scopes, declarations } = this.inputs;
    return (this.crossingHost ??= valueSchemaHostOf(analyzerContractScope(defs, aliases, scopes, declarations, judgeWithoutShapes)));
  }

  /** How a reference an entry of `definition`'s body holds is followed: to a
   *  sibling entry first, then as the defining module reads the name. */
  private readingInBody(definition: ResourceManifest): { readonly declarations: DeclarationRequests; readonly referenceHost: ContractHost } {
    const known = this.bodyReadings.get(definition);
    if (known) return known;
    const { defs, aliases, scopes, declarations: outer } = this.inputs;
    const module = (definition.metadata as { module?: string } | undefined)?.module;
    const declarations: DeclarationRequests = {
      ...bodyDeclarationRequests(outer, bodyEntryDeclarations(definition, module), module),
      ...(outer.derivedShapes ? { derivedShapes: outer.derivedShapes } : {}),
      ...(outer.derivedShapeOf ? { derivedShapeOf: outer.derivedShapeOf } : {}),
    };
    const referenceHost = valueSchemaHostOf(analyzerContractScope(defs, aliases, scopes, declarations, judgeWithoutShapes));
    const reading = { declarations, referenceHost };
    this.bodyReadings.set(definition, reading);
    return reading;
  }

  /**
   * Every way the bindings this site's regions type from the resource's
   * referrers are typed: one variant per distinct combination of the types ONE
   * referrer gives them — never a binding typed by one referrer beside another
   * typed by a second, which no referrer gives. Referrers giving the same types
   * (a consumer and the forward view built from it) are one variant. A site
   * with no such binding, or whose referrers all agree, has exactly one; a
   * binding nothing references keeps the keywords it declares.
   */
  siteVariants(site: CelSiteRef): ReferrerVariant[] {
    const own = siteKey(site);
    return this.jointTypings([site], false).map(({ typings, referrers, unplaced, handedOn }) => {
      const typing = typings.get(own)!;
      const through = [...typings].filter(([key]) => key !== own);
      const ended = Object.keys({ ...typing.inherited, ...typing.unbound }).filter((root) => unplaced.has(`${own}\0${root}`));
      return {
        ...typing,
        referrers,
        ...(through.length > 0 ? { through: new Map(through) } : {}),
        ...(ended.length > 0 ? { unplaced: new Set(ended) } : {}),
        ...([...unplaced].some((each) => each.startsWith(`${own}\0`)) ? { drawnNowhere: true as const } : {}),
        ...(handedOn ? { handedOn } : {}),
      };
    });
  }

  /**
   * The typings of `requested` — sites of one resource, and of one body entry
   * inside a template body — under each placement of it, one per distinct
   * combination. `nested` says a referrer's own typing is asked for: one whose
   * every chain leads back to a resource being typed gives nothing.
   */
  private jointTypings(requested: readonly CelSiteRef[], nested: boolean): JointTyping[] {
    const sites = this.typedSitesOf(requested);
    // Nothing outside its body ever places a body entry, so its chain has no
    // open end.
    const inBody = this.bodyAt(requested[0]!) !== undefined;
    const demands = new Map<string, Demand>();
    for (const { nodes } of sites.values()) for (const node of nodes) demands.set(demandKey(node), node);
    /** The typings where `placement` gives the readings, or nothing does —
     *  `consumer` those it leaves open. */
    const typedBy = (placement: Placement | undefined, consumer?: ConsumerPlacement): JointTyping => {
      const unplaced = new Set<string>();
      const forwarded = new Set<string>();
      const typings = new Map<string, SiteTyping>();
      for (const [key, { nodes, unbound, dropped, droppedBy }] of sites) {
        const bindings: Record<string, Record<string, any>> = { ...dropped };
        const inherited: Record<string, readonly RootSource[]> = {};
        const named: Record<string, readonly RootSource[]> = {};
        const absent = { ...unbound };
        for (const node of nodes) {
          const own = placement?.readings.get(demandKey(node));
          const given = consumer?.readings.get(key)?.get(demandKey(node));
          const reading = given ?? own;
          if (given) forwarded.add(`${key}\0${node.location}`);
          if (!inBody && ((!placement && !given) || reading?.unplaced)) unplaced.add(`${key}\0${node.location}`);
          if (!node.inherited) {
            if (!placement && !given) continue;
            // Where the chain ends with nothing binding or withholding it, it
            // keeps its own keywords, as where nothing references the resource.
            const typed = ["placement", "lacking"].includes(withheldBy(reading?.schema) ?? "") ? undefined : reading?.schema;
            bindings[node.location] = typed ?? node.own;
            named[node.location] = reading?.sources ?? [];
            for (const [member, sources] of Object.entries(reading?.beneath ?? {})) {
              named[`${node.location}${LOCATION_SEPARATOR}${member}`] = sources;
            }
            continue;
          }
          // A type-level name nothing binds is a module's or a kind's, which
          // the expression's own verdict words.
          if (reading?.schema === undefined && isTypeLevelName(node.location)) continue;
          if (!placement && !given) {
            absent[node.location] = node.own;
            continue;
          }
          const typed = reading?.schema;
          bindings[node.location] = typed === undefined ? (reading?.unplaced ? node.own : { ...node.own, [WITHHELD_BY]: "lacking" }) : node.partial ? partialObject(typed, withNull) : typed;
          inherited[node.location] = reading?.sources ?? [];
        }
        typings.set(key, {
          bindings,
          ...(Object.keys(inherited).length > 0 ? { inherited } : {}),
          ...(Object.keys(named).length > 0 ? { named } : {}),
          ...(Object.keys(absent).length > 0 ? { unbound: absent } : {}),
          ...(Object.keys(droppedBy).length > 0 ? { dropped: droppedBy } : {}),
        });
      }
      const referrers = consumer && consumer.referrers.length > 0 ? consumer.referrers : (placement?.referrers ?? []);
      return { typings, referrers, unplaced, forwarded, ...(placement?.handedOn || consumer?.handedOn ? { handedOn: true as const } : {}) };
    };
    if (demands.size === 0) return [typedBy(undefined)];
    const { placements, looped } = this.placementsOf(this.referentOf(requested[0]!), [...demands.values()]);
    if (placements.length === 0 && looped && nested) return [];
    /** Every typing `placement` gives, the sites a consumer wrote reading what
     *  it leaves open where the consumer places them. */
    const typingsBy = (placement: Placement | undefined): JointTyping[] => {
      const consumers = inBody ? [] : this.consumerPlacements(sites, placement);
      return consumers.length === 0 ? [typedBy(placement)] : consumers.map((consumer) => typedBy(placement, consumer));
    };
    const every = placements.length === 0 ? typingsBy(undefined) : placements.flatMap(typingsBy);
    // Read once per site: a slot asked for its scope answers for what it is given.
    if (inBody && !nested) every.push(...this.placedThroughBody(requested[0]!, sites, every).map((each) => typedBy(undefined, each)));
    if (every.length === 1) return every;
    const distinct = new Map<string, Omit<JointTyping, "typings" | "referrers"> & { typing: JointTyping; referrers: ReferrerLink[]; sources: Map<string, NodeSources> }>();
    for (const typing of every) {
      const json = stableJson([...typing.typings].map(([key, each]) => [key, each.bindings, each.unbound ?? null]));
      const known = distinct.get(json);
      if (!known) {
        const sources = new Map([...typing.typings].map(([key, { inherited, named }]) => [key, { inherited, named }] as const));
        const { unplaced, forwarded, handedOn } = typing;
        distinct.set(json, { typing, referrers: [...typing.referrers], unplaced, forwarded, sources, ...(handedOn ? { handedOn } : {}) });
        continue;
      }
      known.referrers.push(...typing.referrers);
      distinct.set(json, {
        ...known,
        unplaced: new Set([...known.unplaced].filter((each) => typing.unplaced.has(each))),
        forwarded: new Set([...known.forwarded].filter((each) => typing.forwarded.has(each))),
        handedOn: known.handedOn && typing.handedOn,
      });
      for (const [key, each] of typing.typings) {
        const held = known.sources.get(key)!;
        known.sources.set(key, { inherited: joinedSources(held.inherited, each.inherited), named: joinedSources(held.named, each.named) });
      }
    }
    return [...distinct.values()].map(({ typing, referrers, unplaced, forwarded, handedOn, sources }) => ({
      referrers,
      unplaced,
      forwarded,
      ...(handedOn ? { handedOn } : {}),
      typings: new Map(
        [...typing.typings].map(([key, each]) => {
          const { inherited, named } = sources.get(key)!;
          return [key, { ...each, ...(inherited ? { inherited } : {}), ...(named ? { named } : {}) }] as const;
        }),
      ),
    }));
  }

  /**
   * What the consumer that wrote sites of a forward view gives each of their
   * nodes `placement` leaves open — its chain ended in the view's body — read
   * as at the slots where the consumer wrote them, one per placement of the
   * consumer; none where nothing is open.
   */
  private consumerPlacements(sites: ReadonlyMap<string, TypedSite>, placement: Placement | undefined): ConsumerPlacement[] {
    const { declarations, definitionOf, defs, shapes } = this.inputs;
    if (!declarations.forwardedFrom) return [];
    let consumer: { manifest: ResourceManifest; regions: ReturnType<typeof extractContextsFromSchema>; sub: CelScopeResolver } | undefined;
    const asked: { key: string; asked: Demand[]; site: CelSiteRef }[] = [];
    for (const [key, { site, nodes }] of sites) {
      const open = nodes.filter((node) => !placement || placement.readings.get(demandKey(node))?.unplaced);
      if (open.length === 0) continue;
      const slot = declarations.forwardedFrom(site.source, site.path);
      if (!slot) continue;
      if (consumer?.manifest !== slot.manifest) {
        const definition = definitionOf?.(slot.manifest);
        const authorSchema = defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
        if (!authorSchema) continue;
        const sub = readingFor(slot.manifest, "", () => this.enteredOn(slot.manifest));
        consumer = { manifest: slot.manifest, regions: extractContextsFromSchema(authorSchema, shapes), sub };
      }
      const siteAt = slotSite(slot.manifest, slot.path, contextChainAt(consumer.regions, slot.path));
      asked.push({ key, asked: open, site: siteAt(site.mode, { roots: new Set(open.map(({ from }) => from[0]!)), steps: NO_STEPS }) });
    }
    if (!consumer) return [];
    const { manifest, sub } = consumer;
    const source = this.sourceOf(manifest);
    return sub.jointTypings(asked.map(({ site }) => site), true).map((joint) => ({
      readings: new Map(
        asked.map((each) => {
          const readings = sub.readingsOf(joint, each.site, each.asked, source);
          return [each.key, this.applicationWrote(manifest, each.site.path) ? new Map([...readings].map(([key, reading]) => [key, placedByApplication(reading)])) : readings];
        }),
      ),
      referrers: joint.referrers,
    }));
  }

  /**
   * What the kind of the body entry `site` belongs to leaves out of the
   * expression there, read at every place its own body, or one nested in it,
   * hands that field to: once per place and typing leaving out a node none of
   * `typed` already refuses. Nothing else a place says travels back.
   */
  private placedThroughBody(site: CelSiteRef, sites: ReadonlyMap<string, TypedSite>, typed: readonly JointTyping[]): ConsumerPlacement[] {
    const body = this.bodyAt(site);
    if (!body?.definition || site.createdOnce) return [];
    const key = siteKey(site);
    const nodes = sites.get(key)!.nodes.filter(
      ({ location }) => !typed.some(({ typings }) => withheldReason(typings.get(key)!.bindings[location] ?? typings.get(key)!.unbound?.[location]) !== undefined),
    );
    if (nodes.length === 0) return [];
    const out: ConsumerPlacement[] = [];
    for (const place of this.placesIn(body.definition, this.entryAsReferrer(body.entry, site.source), site.path.slice(body.prefix.length + 1))) {
      const { site: at, mode } = place;
      if (mode === null) continue;
      const asked = nodes.map((node) => ({ node, demand: { from: node.from, inherited: node.inherited, mode, perCall: isPerCall({ mode }) } }));
      const slot = at.siteAt(mode, { roots: new Set(nodes.map(({ from }) => from[0]!)), steps: NO_STEPS });
      for (const joint of at.sub.jointTypings([slot], true)) {
        const given = at.sub.readingsOf(joint, slot, asked.map(({ demand }) => demand), this.sourceOf(at.referrer));
        const readings = new Map<string, Reading>();
        for (const { node, demand } of asked) {
          const { schema, sources } = given.get(demandKey(demand))!;
          if (schema !== undefined && !leavesOut({ ...demand, inherited: true }, schema)) continue;
          if (schema === undefined && isTypeLevelName(node.location)) continue;
          const reason =
            mode === "compile"
              ? `'${at.slot}' is evaluated once, when the resource is created, and a root bound where it is placed has no value then.`
              : (withheldReason(schema) ?? withheldReason(node.own) ?? `nothing at '${at.slot}' binds it.`);
          readings.set(demandKey(node), { schema: { [CONTEXT_WITHHELD]: reason, [WITHHELD_BY]: withheldBy(schema) ?? "call" }, sources });
        }
        if (readings.size === 0) continue;
        const silent = ({ nodes: each }: TypedSite) => each.map((node) => [demandKey(node), SAYS_NOTHING] as const);
        out.push({
          readings: new Map([...sites].map(([each, held]) => [each, new Map([...silent(held), ...(each === key ? readings : [])])])),
          referrers: linkedTo(at, this.referrerLabel(at.referrer), joint),
          handedOn: true,
        });
      }
    }
    return out;
  }

  /** Every place the body of `definition`, the kind of `entry`, or one nested in
   *  it, hands the value at `path` of it to, with when it is evaluated there. */
  private placesIn(definition: ResourceDefinition, entry: ResourceManifest, path: string): { readonly site: ReferrerSite; readonly mode: CelEvalMode | null }[] {
    const { defs, aliases, scopes } = this.inputs;
    const scope = { defs, aliases, aliasesByModule: scopes.aliasesByModule as Map<string, AliasResolver> };
    return placesThroughBody(definition, entry, parseKeys(path), scope, scopes, this.inputs.bodyAs).flatMap((place) => {
      const body = place.body as unknown as ResourceManifest;
      const sub = this.enteredOn(body);
      const site = sub.bodySiteAt(body, place.prefix, place.path);
      const sites = sub.bodyScopes.find(({ prefix }) => prefix === place.prefix)?.sites;
      return site && sites ? [{ site, mode: celEvalModeAt(sites, place.path) }] : [];
    });
  }

  /** The declaration `site` stands in — a template body's entry, inside its
   *  definition: its kind as a message names it, and how many leading keys of
   *  the site's path lead to it. */
  siteHolderOf(site: CelSiteRef): { readonly kind: string; readonly keys: number } {
    const body = this.bodyAt(site);
    return body
      ? { kind: printedKindOf(this.entryAsReferrer(body.entry, site.source)), keys: tokensOfPath(body.prefix).length }
      : { kind: printedKindOf(site.source), keys: 0 };
  }

  /** Whether `site` stands in a declaration a `base:` mapping writes inline. */
  isMappedInline(site: CelSiteRef): boolean {
    const place = mappingPlaceOf(this.bodyAt(site)?.entry);
    return place !== undefined && place !== MAPPING_ROOT;
  }

  /** The resource `site` belongs to: the body entry inside a template body,
   *  whose referrers are the body's slots naming it. */
  private referentOf(site: CelSiteRef): ReferrerSubject {
    const body = this.bodyAt(site);
    return body ? { entry: body.entry, definition: site.source } : { manifest: site.source };
  }

  private bodyAt(site: CelSiteRef): CelScopeResolver["bodyScopes"][number] | undefined {
    return this.current === site.source && this.bodyScopes.length > 0 ? bodyForPath(this.bodyScopes, site.path) : undefined;
  }

  /** `requested` and every site their contexts are typed through that inherits
   *  a root, each with the nodes its placements type. */
  private typedSitesOf(requested: readonly CelSiteRef[]): Map<string, TypedSite> {
    const out = new Map<string, TypedSite>();
    const queue = [...requested];
    for (let site = queue.shift(); site; site = queue.shift()) {
      const key = siteKey(site);
      if (out.has(key)) continue;
      const regions = regionsOf(site);
      const owners = new Map<string, unknown>();
      for (const region of regions) {
        const properties = region.schema?.properties;
        if (!properties || typeof properties !== "object") continue;
        for (const [name, binding] of Object.entries(properties as Record<string, unknown>)) owners.set(name, binding);
      }
      // Every node typed from the referrers: a binding, or a member beneath one.
      const nodes: TypedNode[] = [];
      const { mode } = site;
      const perCall = isPerCall(site);
      const droppedAt = perCall ? this.droppedReader(site) : undefined;
      const dropped: Record<string, Record<string, any>> = {};
      const droppedBy: Record<string, readonly RootSource[]> = {};
      const own = () => {
        const body = this.bodyAt(site);
        return [this.sourceOf(body ? this.entryAsReferrer(body.entry, site.source) : site.source)];
      };
      /** `location` without a value, its kind called with none. */
      const drop = (into: Record<string, Record<string, any>>, location: string, reason: string): void => {
        into[location] = withheldPerCall(reason);
        droppedBy[location] = own();
      };
      const collect = (node: unknown, location: readonly string[]): void => {
        if (!node || typeof node !== "object" || Array.isArray(node)) return;
        const from = readFromReferrer(node);
        if (from !== undefined) {
          const reason = droppedAt?.(from[0]!);
          if (reason !== undefined) {
            drop(dropped, location.join(LOCATION_SEPARATOR), reason);
            return;
          }
          const own = fromReferrerOwnKeywords(node as Record<string, any>);
          nodes.push({ location: location.join(LOCATION_SEPARATOR), from, mode, own, inherited: false, partial: false, perCall });
          return;
        }
        const properties = (node as { properties?: unknown }).properties;
        if (!properties || typeof properties !== "object") return;
        for (const [key, child] of Object.entries(properties as Record<string, unknown>)) collect(child, [...location, key]);
      };
      for (const [name, binding] of owners) {
        if (!bindingExistsAt(binding, mode)) continue;
        // One the regions withhold says why itself.
        const reason = withheldReason(binding) === undefined ? droppedAt?.(name, binding) : undefined;
        if (reason === undefined) collect(binding, [name]);
        else drop(dropped, name, reason);
      }
      // And every root it reads that no region declares.
      const unbound: Record<string, Record<string, any>> = {};
      const undeclared = isParameterScope(site.contextSchema) ? undefined : undeclaredRootsAt(regions);
      if (undeclared) {
        const asked = site.createdOnce ? "compile" : mode;
        const names = site.reads?.roots ?? (undeclared.inherits ? this.rootsOfPlacements(this.referentOf(site), asked, new Set()) : []);
        for (const name of names) {
          if (owners.has(name) || (KERNEL_GLOBAL_NAMES as readonly string[]).includes(name) || this.inputs.celEnv.hasVariable(name)) continue;
          if (undeclared.inherits && inheritsRoot(name, asked) && bindingExistsAt(undeclared.node, asked)) {
            const reason = droppedAt?.(name);
            if (reason !== undefined) drop(unbound, name, reason);
            else nodes.push({ location: name, from: [name], mode, own: undeclaredRootWithheld(undeclared, true), inherited: true, partial: isPartial(undeclared.node), perCall });
          } else unbound[name] = undeclaredRootWithheld(undeclared, false);
        }
      }
      out.set(key, { site, nodes, unbound, dropped, droppedBy });
      for (const through of this.sitesTyping(site, regions)) {
        if (undeclaredRootsAt(regionsOf(through))?.inherits) queue.push(through);
      }
    }
    return out;
  }

  /** What the contracts of the kinds here are read through. */
  private get inputContracts(): InputContractScope {
    const { defs, aliases, scopes, declarations, shapes } = this.inputs;
    return (this.contractScope ??= { defs, contracts: analyzerContractScope(defs, aliases, scopes, declarations, judgeWithoutShapes), shapes });
  }

  /** The inputs the contract of `definition` leaves out of an ancestor's. */
  private droppedOf(definition: ResourceDefinition | undefined): ReadonlyMap<string, DroppedInput> | undefined {
    if (!definition) return undefined;
    const known = this.referrerTypes.dropped;
    let found = known.get(definition);
    if (!found) known.set(definition, (found = droppedInputsOf(definition, this.inputContracts)));
    return found.size > 0 ? found : undefined;
  }

  /** Why a call of `site`'s kind binds no root of a name — `binding` what a
   *  region there declares under it, which the kind leaving the input out, or
   *  one below it, may bind itself — or undefined; absent where its contract
   *  leaves nothing out. */
  private droppedReader(site: CelSiteRef): ((name: string, binding?: unknown) => string | undefined) | undefined {
    const body = this.bodyAt(site);
    const dropped = this.droppedOf(body ? body.definition : this.current === site.source ? this.currentDefinition : undefined);
    if (!dropped || (!body && !this.isCalled(site.source))) return undefined;
    return (name, binding) => {
      const input = dropped.get(name);
      if (!input || (binding !== undefined && this.bindsItself(input, name, binding))) return undefined;
      return droppedInputReason(name, input, printKindFor(site.source, canonicalKind(input.namedBy)));
    };
  }

  /** Whether a definition at or below the one leaving `name` out writes `binding`. */
  private bindsItself(input: DroppedInput, name: string, binding: unknown): boolean {
    const text = stableJson(binding);
    return input.below.some(({ schema }) =>
      schema !== undefined &&
      extractContextsFromSchema(schema as Record<string, any>, this.inputs.shapes).some(({ schema: region }) => {
        const own = region.properties?.[name];
        return own !== undefined && stableJson(own) === text;
      }),
    );
  }

  /** The sites of the same resource whose expressions type what `site` reads:
   *  the collection each element binding names, and each computed step result. */
  private sitesTyping(
    site: CelSiteRef,
    regions: ReadonlyArray<{ scope?: string; schema: Record<string, any> | undefined }>,
  ): CelSiteRef[] {
    if (this.current !== site.source) return [];
    const body = this.bodyAt(site);
    const out: CelSiteRef[] = [];
    for (const [name, { pointer, scope }] of itemBindings(regions)) {
      if (scope === undefined || (site.reads && !site.reads.roots.has(name))) continue;
      const target = this.itemSite(site, scope, pointer, body);
      if (target) out.push(target.site);
    }
    const stepContext = body ? body.stepContext : this.stepContext;
    if (!stepContext || site.mode === "delegated" || (site.reads && !site.reads.roots.has("steps"))) return out;
    const state = this.stepFactsOf(stepContext, undefined);
    const read = site.reads?.steps ?? "all";
    for (const producer of state.producers) {
      if (read === "all" || read.has(producer.name)) out.push(this.producerSite(producer, body));
    }
    return out;
  }

  /** Every root the placements of `subject` bind at a site of `mode`, through
   *  each holder reading its own through `"*"`. */
  private rootsOfPlacements(subject: ReferrerSubject, mode: CelEvalMode | undefined, seen: Set<ResourceManifest>): Set<string> {
    const out = new Set<string>();
    const m = "entry" in subject ? subject.entry : subject.manifest;
    if (seen.has(m)) return out;
    seen.add(m);
    for (const { sub, siteAt, through } of this.referrerSites(subject)) {
      if (through) continue;
      const slot = siteAt(mode, undefined);
      const dropped = isPerCall(slot) ? sub.droppedReader(slot) : undefined;
      const regions = regionsOf(slot);
      const declared = new Map<string, unknown>();
      for (const region of regions) for (const [name, binding] of Object.entries(region.schema?.properties ?? {})) declared.set(name, binding);
      for (const [name, binding] of declared) {
        if (inheritsRoot(name, mode) && bindingExistsAt(binding, mode) && dropped?.(name, binding) === undefined) out.add(name);
      }
      const undeclared = undeclaredRootsAt(regions);
      if (!undeclared?.inherits || !bindingExistsAt(undeclared.node, mode)) continue;
      for (const name of sub.rootsOfPlacements(sub.referentOf(slot), mode, seen)) if (!declared.has(name) && dropped?.(name) === undefined) out.add(name);
    }
    return out;
  }

  /** A body entry of `definition` as a referrer: declared in the defining
   *  module, under its kind's canonical name. One object per entry. */
  private entryAsReferrer(entry: ResourceManifest, definition: ResourceManifest): ResourceManifest {
    const known = this.referrerTypes.entries.get(entry);
    if (known) return known;
    const module = (definition.metadata as { module?: string } | undefined)?.module;
    const scope = moduleAliasScope(definition.metadata, this.inputs.aliases, this.inputs.scopes.aliasesByModule);
    const view = {
      ...entry,
      kind: scope?.resolveKind(entry.kind) ?? entry.kind,
      metadata: { ...(entry.metadata ?? {}), ...(module !== undefined ? { module } : {}) },
    } as ResourceManifest;
    this.referrerTypes.entries.set(entry, view);
    return view;
  }

  /** A resource's identity among the referrers this analysis types from. */
  private referrerId(m: ResourceManifest): number {
    const index = this.referrerTypes;
    let id = index.ids.get(m);
    if (id === undefined) index.ids.set(m, (id = index.next++));
    return id;
  }

  /**
   * What the resources referencing `subject` give the nodes `demands` ask for,
   * read at their referencing slots, one per distinct set of readings.
   * `looped` says some chain led back to a resource being typed, which adds
   * nothing.
   */
  private placementsOf(
    subject: ReferrerSubject,
    demands: readonly Demand[],
  ): { readonly placements: readonly Placement[]; readonly looped: boolean } {
    const index = this.referrerTypes;
    const m = "entry" in subject ? subject.entry : subject.manifest;
    const name = demands.map(demandKey).sort().join("\u0001");
    const key = `${this.referrerId(m)}\0${name}`;
    let byName = index.placements.get(m);
    const known = byName?.get(name) ?? index.partial.get(key);
    if (known) return { placements: known, looped: index.partial.has(key) };
    if (index.inProgress.has(key)) {
      index.loops++;
      return { placements: [], looped: true };
    }
    const loops = index.loops;
    index.inProgress.add(key);
    try {
      const distinct = new Map<string, Placement>();
      /** What one slot, or the kind holding it, withholds already: said once,
       *  by the outermost that does. */
      let withheld = new Set<string>();
      const sites = this.referrerSites(subject);
      // A holder nothing calls says nothing beside one something does, and alone
      // only what it binds.
      const calling = "manifest" in subject ? sites.filter(({ referrer }) => this.isCalled(referrer)) : sites;
      const uncalled = calling.length === 0;
      for (const site of uncalled ? sites : calling) {
        if (!site.through) withheld = new Set();
        for (const { readings: given, referrers } of this.readingsAt(subject, demands, site, withheld)) {
          const readings = uncalled
            ? new Map(demands.map((demand) => {
                const reading = given.get(demandKey(demand))!;
                return [demandKey(demand), leavesOut(demand, reading.schema) ? OPEN : reading] as const;
              }))
            : given;
          for (const demand of demands) {
            const reading = readings.get(demandKey(demand))!;
            if (!reading.unplaced && leavesOut(demand, reading.schema)) withheld.add(demandKey(demand));
          }
          const json = stableJson([...readings].map(([each, { schema, unplaced }]) => [each, schema ?? null, unplaced ?? false]));
          const held = distinct.get(json);
          if (!held) {
            distinct.set(json, { readings, referrers: [...referrers], ...(site.through ? { handedOn: true as const } : {}) });
            continue;
          }
          held.referrers.push(...referrers);
          distinct.set(json, {
            ...(held.handedOn && site.through ? { handedOn: true as const } : {}),
            referrers: held.referrers,
            readings: new Map([...held.readings].map(([each, reading]) => [each, { ...reading, sources: mergedSources(reading.sources, readings.get(each)!.sources) }])),
          });
        }
      }
      const call = this.placedByCall(subject, demands);
      if (call) distinct.set("call", call);
      const out = [...distinct.values()];
      const looped = index.loops !== loops;
      // A result cut short by a loop is exact only for the resource the
      // computation started at.
      if (looped && index.inProgress.size > 1) index.partial.set(key, out);
      else {
        if (!byName) index.placements.set(m, (byName = new Map()));
        byName.set(name, out);
      }
      return { placements: out, looped };
    } finally {
      index.inProgress.delete(key);
      if (index.inProgress.size === 0) index.partial.clear();
    }
  }

  /** Whether `m` places anything: false for what stands in a body entry nothing
   *  ever calls, whatever it writes. */
  private isCalled(m: ResourceManifest): boolean {
    const { declarations } = this.inputs;
    for (let holder: ResourceManifest | undefined = m; holder; holder = declarations.writtenIn?.(holder)?.manifest) {
      const entry = declarations.forwardEntryOf?.(holder);
      if (entry) return entry.called();
    }
    return true;
  }

  /**
   * What the call `subject` is an entry for ({@link EntryCall}) withholds of
   * `demands`, or undefined where it is no such entry or withholds none of them.
   * Every other demand stays open: its chain ends in the body.
   */
  private placedByCall(subject: ReferrerSubject, demands: readonly Demand[]): Placement | undefined {
    const { declarations } = this.inputs;
    const view = "manifest" in subject ? declarations.forwardEntryOf?.(subject.manifest) : undefined;
    const call = "manifest" in subject ? view?.call : entryCallOf(subject.definition, subject.entry);
    if (!call || ("manifest" in subject && !this.isCalled(subject.manifest))) return undefined;
    const holder = "manifest" in subject ? view!.holder.manifest : subject.definition;
    const entry = "manifest" in subject ? subject.manifest : subject.entry;
    const root = this.rootContextOf(call.definition);
    const reasonFor = ({ from, mode, perCall }: Demand): string | undefined => {
      const name = from[0]!;
      const says = rootContextSays(root, name, mode);
      if (typeof says === "object") return says.withheld;
      if (perCall) {
        // A member the template computes and hands on itself is there.
        const input = call.given?.has(name) ? undefined : this.droppedOf(call.definition)?.get(name);
        if (input && !(says === "bound" && this.bindsItself(input, name, root!.properties[name]))) {
          return droppedInputReason(name, input, printKindFor(holder, canonicalKind(input.namedBy)));
        }
        const definition = call.given && !call.given.has(name) ? this.definitionOfEntry(subject) : undefined;
        if (definition && takesInput(definition, name, this.inputContracts)) {
          return omittedInputReason(name, view?.entryName ?? String(entry.metadata?.name), printKindFor(holder, canonicalKind(definition)));
        }
      }
      // A barrier hides every root the kind does not bind; what a consumer
      // forwards into the entry is read where the consumer writes it.
      if (says !== undefined || view) return undefined;
      const undeclared = undeclaredRootsAt([{ schema: root }]);
      return undeclared && !undeclared.inherits && bindingExistsAt(undeclared.node, mode) ? withheldReason(undeclared.node) : undefined;
    };
    const source: RootSource =
      "manifest" in subject
        ? { label: new DeclarationLabels(declarations).entryHolderLabel(view!.holder), kind: printedKindOf(holder) }
        : { label: printKindFor(holder, canonicalKind(call.definition)), kind: printKindFor(holder, canonicalKind(call.definition)) };
    const readings = new Map<string, Reading>();
    let withholds = false;
    for (const demand of demands) {
      const reason = reasonFor(demand);
      withholds ||= reason !== undefined;
      readings.set(
        demandKey(demand),
        reason === undefined ? OPEN : { schema: { [CONTEXT_WITHHELD]: reason, [WITHHELD_BY]: "call" }, sources: [source] },
      );
    }
    return withholds ? { readings, referrers: [{ manifest: holder, path: "invoke", label: source.label }] } : undefined;
  }

  /** The context `definition` declares at its schema root, inheritance folded. */
  private rootContextOf(definition: ResourceDefinition): Record<string, any> | undefined {
    const known = this.referrerTypes.rootContexts;
    if (!known.has(definition)) {
      const schema = this.inputs.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
      const holds = schema?.[ROOT_CONTEXT_ANNOTATION] !== undefined;
      known.set(definition, holds ? extractContextsFromSchema(schema!, this.inputs.shapes).find(({ scope }) => scope === "$")?.schema : undefined);
    }
    return known.get(definition);
  }

  /** The kind of `subject`. */
  private definitionOfEntry(subject: ReferrerSubject): ResourceDefinition | undefined {
    if ("manifest" in subject) return this.inputs.definitionOf?.(subject.manifest);
    const { defs, aliases, scopes } = this.inputs;
    const { entry, definition } = subject;
    return templateBodies(definition, defs, aliases, scopes).find((body) => body.manifest === entry || body.manifest.metadata?.name === entry.metadata?.name)?.definition;
  }

  /** What one slot of `referrer` gives `demands`, once per way its own
   *  placements type its scope. */
  private *readingsAt(
    subject: ReferrerSubject,
    demands: readonly Demand[],
    { referrer, slot, sub, siteAt, through, placedBy }: ReferrerSite,
    withheld: ReadonlySet<string>,
  ): Generator<{ readings: Map<string, Reading>; referrers: ReferrerLink[] }> {
    const byMode = new Map<CelEvalMode | undefined, Demand[]>();
    for (const demand of demands) byMode.set(demand.mode, [...(byMode.get(demand.mode) ?? []), demand]);
    const sites = [...byMode].map(([mode, asked]) => ({
      asked,
      site: siteAt(mode, { roots: new Set(asked.map(({ from }) => from[0]!)), steps: NO_STEPS }),
    }));
    const source = placedBy && "manifest" in subject
      ? { ...this.sourceOf(referrer), label: this.placementLabel(referrer, placedBy, subject.manifest) }
      : this.sourceOf(referrer);
    const { label } = source;
    const consumerPlaced = "manifest" in subject && this.placedByConsumer(subject.manifest, referrer, slot);
    const byApplication = placedBy
      ? this.ownsModuleOf(placedBy)
      : "manifest" in subject
        ? this.applicationWrote(referrer, slot)
        : this.ownsModuleOf(subject.definition);
    for (const joint of sub.jointTypings(sites.map(({ site }) => site), true)) {
      const readings = new Map<string, Reading>();
      for (const { asked, site } of sites) {
        const given = sub.readingsOf(joint, site, asked, source, consumerPlaced);
        for (const demand of asked) {
          const key = demandKey(demand);
          const reading = given.get(key)!;
          const silent = placedBy
            ? reading.unplaced || leavesOut(demand, reading.schema)
            : through && (withheld.has(key) || !leavesOut(demand, reading.schema));
          if (silent) readings.set(key, SAYS_NOTHING);
          else readings.set(key, byApplication ? placedByApplication(reading) : reading);
        }
      }
      // One saying nothing of any node is no placement of its own.
      if ([...readings.values()].every((reading) => reading.sources.length === 0)) continue;
      yield { readings, referrers: linkedTo({ referrer, slot }, label, joint) };
    }
  }

  /** What the scope at `site` — a site of the resource entered — gives
   *  `asked`, typed as `joint` does. `consumerPlaced`, a node read from the
   *  consumer that wrote the site says nothing. */
  private readingsOf(
    joint: JointTyping,
    site: CelSiteRef,
    asked: readonly Demand[],
    source: RootSource,
    consumerPlaced = false,
  ): Map<string, Reading> {
    const readings = new Map<string, Reading>();
    const key = siteKey(site);
    const typing = joint.typings.get(key)!;
    const declared = new Set(regionsOf(site).flatMap((region) => Object.keys(region.schema?.properties ?? {})));
    const context = this.resolveContextFor({ ...site, variant: { ...typing, referrers: joint.referrers, through: joint.typings } }, false);
    for (const demand of asked) {
      const root = demand.from[0]!;
      // The typed node the path runs through, at or above the one asked for.
      const typedIn = (nodes: ReadonlySet<string>) =>
        demand.from.some((_, i) => nodes.has(`${key}\0${demand.from.slice(0, i + 1).join(LOCATION_SEPARATOR)}`));
      if (consumerPlaced && typedIn(joint.forwarded)) {
        readings.set(demandKey(demand), SAYS_NOTHING);
        continue;
      }
      const unplaced = typedIn(joint.unplaced) ? { unplaced: true as const } : {};
      if (!demand.inherited || declared.has(root)) {
        let schema: unknown = context;
        for (const step of demand.from) {
          const properties = schema && typeof schema === "object" ? (schema as Record<string, any>).properties : undefined;
          schema = properties && typeof properties === "object" ? properties[step] : undefined;
        }
        const typed = schema && typeof schema === "object" && !Array.isArray(schema) ? { schema: schema as Record<string, any> } : {};
        readings.set(demandKey(demand), { ...typed, ...readingSources(typing, demand.from, source), ...unplaced });
        continue;
      }
      // Only what the regions bind travels: read as the site's own placements
      // type it, or withheld where it says so.
      const passed = typing.bindings[root] ?? typing.unbound?.[root];
      readings.set(demandKey(demand), {
        ...(passed ? { schema: passed } : {}),
        sources: typing.inherited?.[root] ?? [source],
        ...unplaced,
      });
    }
    return readings;
  }

  /** Whether the consumer that wrote `slot` of the forward view `referrer`
   *  references `m` itself: its own slot says what `m` reads. */
  private placedByConsumer(m: ResourceManifest, referrer: ResourceManifest, slot: string): boolean {
    const { declarations } = this.inputs;
    const from = declarations.forwardedFrom?.(referrer, slot);
    return !!from && declarations.referrersOf(m).some((each) => each.manifest === from.manifest && each.path === from.path);
  }

  /** Whether `m` is declared in the entry's own modules. */
  private ownsModuleOf(m: ResourceManifest): boolean {
    return isEntryOwned(m, this.inputs.scopes.rootModules);
  }

  /** Whether the entry's own modules wrote what `m` holds at `path`: a view
   *  stands in its consumer's module, and holds what its body wrote too. */
  private applicationWrote(m: ResourceManifest, path: string): boolean {
    const { declarations } = this.inputs;
    if (!this.ownsModuleOf(m)) return false;
    const { holder, keys } = new DeclarationLabels(declarations).writtenAt(m);
    return declarations.forwardEntryOf?.(holder)?.dependencyWrote(joinConcretePath(pathText(keys), path)) !== true;
  }

  /** `referrer` as what gives a root its reading. */
  private sourceOf(referrer: ResourceManifest): RootSource {
    return { label: this.referrerLabel(referrer), kind: new DeclarationLabels(this.inputs.declarations).kindOf(referrer) };
  }

  /** How a message names a referrer: never by a name the analysis generated. */
  private referrerLabel(referrer: ResourceManifest): string {
    const labels = new DeclarationLabels(this.inputs.declarations);
    return isGeneratedDeclaration(referrer) ? `the inline ${labels.kindOf(referrer)}` : labels.holderLabel(referrer);
  }

  /** How a message about `m` names the entry `placed` of `definition` that
   *  references it: by the kind whose document writes the reference. */
  private placementLabel(placed: ResourceManifest, definition: ResourceManifest, m: ResourceManifest): string {
    const kind = printKindFor(m, canonicalKindOf(definition as unknown as ResourceDefinition));
    if (mappingPlaceOf(placed) !== undefined) return `the \`base:\` of ${kind}`;
    return `${isGeneratedDeclaration(placed) ? this.referrerLabel(placed) : entryLabel(new DeclarationLabels(this.inputs.declarations).kindOf(placed), String(placed.metadata?.name))} of ${kind}`;
  }

  /** How a message reported at `reportedAt` names `m`: an inline declaration by
   *  where it is written, never by a name the analysis generated. */
  labelOf(m: ResourceManifest, reportedAt: ResourceManifest): string {
    return new DeclarationLabels(this.inputs.declarations).label(m, reportedAt).text;
  }

  /**
   * Each slot referencing `subject`, with a resolver entered on the resource
   * holding it and the site the slot is at a mode: a declaration's
   * referrers from the call graph; a template body entry's, the slots of its
   * sibling entries naming it, read inside the definition as the body's own
   * sites are.
   */
  private referrerSites(subject: ReferrerSubject): ReferrerSite[] {
    const { defs, aliases, scopes } = this.inputs;
    const out: ReferrerSite[] = [];
    if ("manifest" in subject) {
      for (const { manifest: referrer, path: slot } of this.inputs.declarations.referrersOf(subject.manifest)) {
        const definition = this.inputs.definitionOf?.(referrer);
        const authorSchema = defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
        if (!authorSchema) continue;
        const sub = readingFor(referrer, "", () => this.enteredOn(referrer));
        const regions = contextChainAt(extractContextsFromSchema(authorSchema, this.inputs.shapes), slot);
        out.push({ referrer, slot, sub, siteAt: slotSite(referrer, slot, regions) });
      }
      return [...out, ...this.kindPlacementsOf(subject.manifest, this.viewsHolding(out))];
    }
    const name = subject.entry.metadata?.name;
    if (typeof name !== "string") return out;
    const { definition } = subject;
    const index = this.referrerTypes.bodyReferrers;
    let byName = index.get(definition);
    if (!byName) index.set(definition, (byName = bodyReferrersOf(definition, defs, aliases, scopes)));
    const every = byName.get(name) ?? [];
    if (every.length === 0) return out;
    // One the body never calls places nothing, beside one it does.
    const called = every.length > 1 ? every.filter(({ body }) => this.callsBodyEntry(definition, body, byName!)) : every;
    const referring = called.length > 0 ? called : every;
    const sub = this.enteredOn(definition);
    for (const { body: holder, path } of referring) {
      const site = sub.bodySiteAt(definition, holder.prefix, path);
      if (!site) continue;
      out.push(site);
      if (!holder.definition) continue;
      for (const place of this.placesIn(holder.definition, this.entryAsReferrer(holder.manifest, definition), path)) out.push({ ...place.site, through: true });
    }
    return out;
  }

  /** The body entries whose forward views hold one of `sites`, in themselves
   *  or in a declaration drawn out of them. */
  private viewsHolding(sites: readonly ReferrerSite[]): ForwardEntry[] {
    const { declarations } = this.inputs;
    return sites.flatMap(({ referrer }) => {
      for (let each: ResourceManifest | undefined = referrer; each; each = declarations.writtenIn?.(each)?.manifest) {
        const entry = declarations.forwardEntryOf?.(each);
        if (entry) return [entry];
      }
      return [];
    });
  }

  /** Each slot the body or `base:` mapping of a kind names the declaration `m`
   *  at, read inside the kind's document as an entry's own sites are. Left out
   *  for a kind one of `views` stands for: the view, held by the set for a
   *  resource of that kind, places `m` with what the resource gives. */
  private kindPlacementsOf(m: ResourceManifest, views: readonly ForwardEntry[]): ReferrerSite[] {
    const name = m.metadata?.name;
    if (typeof name !== "string") return [];
    const { defs, aliases, scopes, declarations } = this.inputs;
    const scope = { defs, aliases, aliasesByModule: scopes.aliasesByModule as Map<string, AliasResolver> };
    const resolveDef = moduleScopedDefResolver<ResourceDefinition>(defs, aliases, scopes);
    return kindPlacementsOf(name, declarations.kindDocuments(), resolveDef, scope, scopes).flatMap(({ definition, body, path, reference }) => {
      if (views.some((view) => view.standsIn(definition))) return [];
      const sub = this.enteredOn(definition);
      const site = sub.bodySiteAt(definition, body.prefix, path);
      if (!site) return [];
      const named = sub.readingInBody(definition).referenceHost.scope.resolveManifest(reference, site.referrer);
      return named && "manifest" in named && named.manifest === m ? [{ ...site, placedBy: definition }] : [];
    });
  }

  /** Whether the body of `definition` ever calls the entry `body` ({@link reachesCall}). */
  private callsBodyEntry(definition: ResourceManifest, body: TemplateBody, referrers: ReturnType<typeof bodyReferrersOf>): boolean {
    const dispatches = dispatchedEntries(definition as unknown as Record<string, unknown>);
    return reachesCall(body, ({ manifest, definition: kind }) => {
      const name = manifest.metadata?.name;
      if (typeof name !== "string" || mappingPlaceOf(manifest) !== undefined || dispatches.has(name) || entryPointOf(this.inputs.defs.effectiveKindOf(kind)?.role) !== "invoke") return "called";
      return (referrers.get(name) ?? []).map((each) => each.body);
    });
  }

  /** A resolver entered on `manifest`: a referrer, or a definition a value is
   *  read through. */
  private enteredOn(manifest: ResourceManifest): CelScopeResolver {
    const known = this.referrerTypes.entered;
    let sub = known.get(manifest);
    if (!sub) {
      known.set(manifest, (sub = new CelScopeResolver(this.inputs, this.referrerTypes)));
      sub.enterResource(manifest, this.inputs.definitionOf?.(manifest));
    }
    return sub;
  }

  /** The slot at `path` of the entry at `prefix` of `definition`, the definition
   *  this resolver is entered on. */
  private bodySiteAt(definition: ResourceManifest, prefix: string, path: string): ReferrerSite | undefined {
    const scope = this.bodyScopes.find((b) => b.prefix === prefix);
    if (!scope) return undefined;
    // The regions the body's own site there is read under: the definition's,
    // then the entry kind's rebased under the entry, `self` merged in.
    const full = joinConcretePath(scope.prefix, path);
    const regions = contextChainAt(
      [
        ...this.kindContexts,
        ...scope.contexts.map((ctx) => ({
          scope: `${scope.scopePrefix}${ctx.scope.slice(1)}`,
          schema: withTemplateSelf(ctx.schema),
        })),
      ],
      full,
    );
    return { referrer: this.entryAsReferrer(scope.entry, definition), slot: path, sub: this, siteAt: slotSite(definition, full, regions) };
  }

  /** The `steps` context schema for the current resource, or undefined when it
   *  holds no step body. Exposed because the step-inputs check needs the
   *  same schema this resource's expressions are typed against — recomputing it
   *  there is how the two would come to disagree. */
  get stepContextSchema(): Record<string, any> | undefined {
    return this.stepContext;
  }

  /** The error-bearing regions the current resource's kind declares. */
  get errorContextScopes(): ReadonlyMap<string, Record<string, any>> {
    return this.errorScopes;
  }

  /** The resource-wide invocation context, when this resource is an inline
   *  declaration that carries one. Read by the "CEL in a non-eval field" check:
   *  such a resource's CEL is evaluated by the enclosing kind, not by an
   *  `x-telo-eval` annotation of its own. */
  get invocationContextSchema(): Record<string, any> | undefined {
    return this.invocationContext;
  }

  /** Establish the per-resource half of the scope. */
  enterResource(m: ResourceManifest, definition: ResourceDefinition | undefined): void {
    const { declarations, defs, aliases, scopes, shapes } = this.inputs;
    this.current = m;
    this.currentDefinition = definition;
    this.invocationContext = (m.metadata as any)?.xTeloInvocationContext as
      | Record<string, any>
      | undefined;
    // The INHERITANCE-RESOLVED schema at both sites, for the reason the CEL
    // context regions use it: an `extends` child is authored against
    // merge(parent, own), so a step body or a `catch:` region the parent
    // declares is in force on the child. All three consumers share one memo so
    // they cannot come to disagree about which schema a kind means.
    const authorSchema = defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
    this.authorSchema = authorSchema;
    this.stepContext = authorSchema
      ? buildStepContextSchema(
          m as Record<string, any>,
          authorSchema,
          declarations,
          defs,
          aliases,
          scopes,
          this.inputs.stepsRead,
        )
      : undefined;
    const stepNames = this.inputs.stepNamesAt?.(m);
    if (stepNames) this.stepContext = stepContextOver(this.stepContext ?? stepContextOf({}), stepNames);
    this.errorScopes = collectErrorContextScopes(authorSchema);
    this.kindContexts = authorSchema ? extractContextsFromSchema(authorSchema, shapes) : [];
    this.kindSites = celEvalSites(authorSchema, shapes);
    const contractScope = analyzerContractScope(defs, aliases, scopes, declarations, judgeWithoutShapes);
    this.argumentSites = this.stepContext
      ? callArgumentSites(definition, defs, shapes)
      : undefined;
    this.inputsSchema = this.argumentSites
      ? resolveContract("inputType", m as Record<string, any>, definition, contractScope)?.schema
      : undefined;
    // The holder's step body reads `inputs` by this same contract, so the two
    // cannot disagree; open where the holder declares none.
    const member = scopeMemberOf(m);
    this.openingInputs = member?.scope.openedByDispatch
      ? (resolveContract(
          "inputType",
          member.holder as Record<string, any>,
          this.inputs.definitionOf?.(member.holder),
          contractScope,
        )?.schema ?? { type: "object", additionalProperties: true })
      : undefined;
    this.selfSchema =
      m.kind === "Telo.Definition" ? buildSelfSchema(m as Record<string, any>, defs) : undefined;
    const declaringModule = (m.metadata as { module?: string } | undefined)?.module;
    const declaringScope = moduleAliasScope(m.metadata, aliases, scopes.aliasesByModule);
    const schemaOfKind = (kind: string) => {
      const definition = defs.resolve(declaringScope?.resolveKind(kind) ?? kind) ?? defs.resolve(kind);
      return definition ? (defs.effectiveSchemaOf(definition) as Record<string, any> | undefined) : undefined;
    };
    this.bodyScopes = templateBodies(m, defs, aliases, scopes).map((written) => {
      // A body entry is authoring data, so a named contract is still a `!ref`;
      // it is read in the canonical form a registered resource carries.
      const manifest = withCanonicalBodySchemaIds(
        written.manifest,
        declaringModule,
        declaringScope && "declaringModule" in declaringScope ? (declaringScope as AliasResolver) : undefined,
      );
      const template = manifest === written.manifest ? written : { ...written, manifest };
      const inputType = (template.manifest as Record<string, any>).inputType;
      const body =
        inputType === undefined
          ? template
          : {
              ...template,
              manifest: {
                ...template.manifest,
                inputType: withCanonicalRefSentinels(inputType, declaringModule, (alias, name) =>
                  contractScope.projectionModules?.declaringModule(declaringModule, alias, name),
                ),
              } as ResourceManifest,
            };
      const bodySchema = defs.effectiveSchemaOf(body.definition) as Record<string, any> | undefined;
      const stepContext = bodySchema
        ? buildStepContextSchema(
            body.manifest as Record<string, any>,
            bodySchema,
            declarations,
            defs,
            aliases,
            scopes,
            this.inputs.stepsRead,
          )
        : undefined;
      const argumentSites = stepContext
        ? callArgumentSites(body.definition, defs, shapes)
        : undefined;
      return {
        prefix: body.prefix,
        scopePrefix: body.scopePrefix,
        entry: template.manifest,
        manifest: body.manifest as Record<string, any>,
        declared: { ...body.manifest, metadata: { ...body.manifest.metadata, module: declaringModule } },
        stepContext,
        argumentSites,
        inputsSchema: argumentSites
          ? resolveContract(
              "inputType",
              body.manifest as Record<string, any>,
              body.definition,
              contractScope,
            )?.schema
          : undefined,
        errorScopes: collectErrorContextScopes(bodySchema),
        contexts: bodySchema ? extractContextsFromSchema(bodySchema, shapes) : [],
        sites: celEvalSites(bodySchema, shapes),
        schema: bodySchema,
        definition: body.definition,
      };
    });
  }

  /**
   * What the expression at `site` is typed against.
   *
   * The environment is taken from the analysis's typed environments, keyed by
   * the content it is built from — the typing (a parameter scope, an import's
   * inputs, or the kernel globals), the declaring module's blocks, the context
   * schema and the module namespaces with their callables — so a site whose
   * inputs equal another's, in any key, reads the environment already built.
   */
  scopeFor(site: CelSiteRef): CelScope {
    reportKeyCost({ kind: "scope" });
    const m = site.source;
    const parameterScope = isParameterScope(site.contextSchema ?? this.invocationContext);
    const contextSchema = this.resolveContextFor(site, parameterScope);
    const {
      celEnv,
      declarations,
      moduleManifest,
    } = this.inputs;

    const functions = this.inputs.moduleFunctions;
    const resolved = (qualified: string) => {
      const resolution = functions?.resolve(m, qualified);
      return resolution?.status === "resolved" ? resolution : undefined;
    };
    const moduleNames = moduleCallNamesOf(this.inputs.moduleCallNames ?? NO_MODULE_CALL_NAMES, m);
    // The module's own names are NAMESPACES on the environment the site is
    // read against, which is what turns `Billing.total(x)` into a qualified
    // call as it is READ — the engine resolves it there, never afterwards.
    const namespaces = [...celNamespaceNames(moduleNames)].map((receiver) => ({
      receiver,
      // A declared result is read by the engine; a CEL type only where none is.
      callables: (functions?.callablesThrough(m, receiver) ?? []).map((entry) =>
        entry.function.declaredReturns
          ? { name: entry.name, returns: entry.function.declaredReturns }
          : { name: entry.name, celType: entry.function.celType },
      ),
    }));

    // An import's `needs:` supply is evaluated in the importer's scope like any
    // startup field — `resources` included — unlike its config-only
    // `variables:` / `secrets:`, so the two never share an environment.
    const importNeeds = m.kind === "Telo.Import" && site.path.startsWith("needs.");
    const metadata = m.metadata as { module?: string; moduleGlobals?: unknown } | undefined;
    let typing: Record<string, unknown>;
    let build: () => CelEnvironment;
    let scopeContext = contextSchema;
    let withheldBindings: ReadonlySet<string> | undefined;
    const delegatedTo = site.mode === "delegated" && !parameterScope ? this.delegationAt(site.path) : undefined;
    const resolver = this.schemaResolver(delegatedTo !== undefined);
    const engineContext = contextSchema ? (engineContexts.get(contextSchema) ?? contextSchema) : null;
    if (delegatedTo) {
      typing = { typing: "delegated", environment: delegatedTo.name, context: engineContext };
      build = () => buildParameterCelEnvironment(celEnv, engineContext, resolver);
      withheldBindings = DELEGATED_WITHHELD_NAMES;
    } else if (isUntrustedJudgement(m) && !parameterScope) {
      // A stored document reads its kind's own bindings and `clock`; every
      // root the kernel binds is named and withheld.
      typing = { typing: "untrusted", context: engineContext };
      build = () => buildParameterCelEnvironment(celEnv, engineContext, resolver);
      withheldBindings = UNTRUSTED_WITHHELD_NAMES;
    } else if (parameterScope) {
      typing = { typing: "parameter", context: engineContext };
      build = () => buildParameterCelEnvironment(celEnv, engineContext, resolver);
    } else if (m.kind === "Telo.Import" && !importNeeds) {
      // A `Telo.Import`'s variables/secrets are a config-only contract evaluated
      // in the IMPORTING module's scope, so they type from the owning module doc
      // — its needs as the site's configuration reads them — and drop
      // `resources`/`env`, making a reference to either an error.
      const owner = declarations
        .moduleDocuments()
        .find((mm) => (mm.metadata as { name?: string } | undefined)?.name === metadata?.module) as
        | Record<string, any>
        | undefined;
      const withheld = importInputWithheld(owner);
      const needs = owner && (contextSchema?.properties?.needs as Record<string, any> | undefined);
      typing = {
        typing: "import",
        variables: owner?.variables,
        secrets: owner?.secrets,
        needs,
        ports: owner?.ports,
        metadata: owner?.metadata,
      };
      build = () => buildImportInputCelEnvironment(celEnv, owner as ResourceManifest | undefined, needs, resolver);
      scopeContext = {
        type: "object",
        properties: { ...(contextSchema?.properties ?? {}), needs: needs ?? {}, ...withheld.schema.properties },
      };
      withheldBindings = withheld.names;
    } else {
      const kindDocument = isKindDocument(m);
      const own = m as Record<string, any>;
      const root = moduleManifest as Record<string, any> | undefined;
      typing = {
        typing: "globals",
        kindDocument,
        declaring: isModuleKind(m.kind) ? { variables: own.variables, secrets: own.secrets } : undefined,
        moduleGlobals: metadata?.moduleGlobals,
        // A module's shared globals base is one identity for the analysis.
        root:
          root && this.typedEnvironments.identifies(root)
            ? root
            : root && { variables: root.variables, secrets: root.secrets, ports: root.ports, metadata: root.metadata },
        ports: root ? undefined : own.ports,
        // `ports` and `module` are typed from the module doc above; every
        // other name the context binds — the kernel globals it reads among
        // them — is typed from the context.
        context: engineContext?.properties
          ? Object.fromEntries(
              Object.entries(engineContext.properties as Record<string, unknown>).filter(
                ([name]) => !GLOBALS_TYPED_FROM_MODULE.has(name),
              ),
            )
          : undefined,
      };
      // A rule's expressions call `satisfies`, the rules' own function.
      if (kindDocument && isRuleExpression(site.path)) {
        typing = { ...typing, ruleCondition: true };
        build = () => {
          const built = buildTypedCelEnvironment(celEnv, m, engineContext ?? undefined, moduleManifest, resolver);
          registerSatisfies(built);
          return built;
        };
      } else {
        build = () => buildTypedCelEnvironment(celEnv, m, engineContext ?? undefined, moduleManifest, resolver);
      }
    }
    const shapes = this.varyingShapeAnswers(typing, namespaces);
    const env = this.typedEnvironments.environmentFor({ ...typing, namespaces, ...(shapes ? { shapes } : {}) }, () => {
      const built = build();
      registerModuleNamespaces(built, moduleNames, (receiver) =>
        namespaces.find((namespace) => namespace.receiver === receiver)?.callables ?? [],
      );
      return built;
    });

    const assumptions = parameterScope || delegatedTo ? undefined : this.assumptionsAt(site, env);
    const inheritedRoots = contextSchema ? inheritedRootsOf.get(contextSchema) : undefined;
    const ruleBindings = isKindDocument(m) ? ruleBindingsAt(m, site.path) : [];
    return {
      env,
      contextSchema: scopeContext,
      ...(inheritedRoots ? { inheritedRoots } : {}),
      ...(ruleBindings.length > 0 ? { ruleBindings } : {}),
      // A kind document's site with no declared context reads the observed-state
      // fallback, which declares nothing the site's own scope binds.
      rootsDeclared: !isKindDocument(m) || (contextSchema !== null && contextSchema !== this.inputs.observedStateContext),
      ...(withheldBindings ? { withheldBindings } : {}),
      ...(delegatedTo?.name !== undefined ? { delegatedTo: delegatedTo.name } : {}),
      ...(delegatedTo?.shape
        ? { suppliesFunction: (name: string) => unsuppliedFunctionReason(name, delegatedTo.shape!) === undefined }
        : {}),
      ...(assumptions ? { assumptions } : {}),
      moduleNames,
      moduleCallType: (qualified) => resolved(qualified)?.celType,
      moduleCallResult: (qualified) => resolved(qualified)?.returns,
      moduleCallFlags: (qualified) => this.inputs.callableFlags?.ofCall(m, qualified),
      moduleFunction: resolved,
      moduleFunctionsOf: (receiver) => (delegatedTo ? [] : (functions?.callablesThrough(m, receiver) ?? [])),
      chainSchema: (chain) => chainSchemaIn(env, chain),
      chainForward: (chain) => chainForwardIn(env, chain),
    };
  }

  /**
   * The named shapes some configuration varies that `blocks` reach — through
   * every shape they reference, transitively — as this resolver's key answers
   * each: an environment over them is one per answer, since a reference alone
   * does not say what it reads as.
   */
  private varyingShapeAnswers(...blocks: unknown[]): Record<string, unknown> | undefined {
    const answer = this.inputs.varyingShapeAnswer;
    if (!answer) return undefined;
    const ids = new Set<string>();
    const visit = (value: unknown): void => {
      for (const shape of shapesReferencedBeneath(value)) {
        if (ids.has(shape)) continue;
        ids.add(shape);
        visit(answer(shape) ?? this.inputs.shapes(shape));
      }
    };
    for (const block of blocks) visit(block);
    let out: Record<string, unknown> | undefined;
    for (const id of [...ids].sort()) {
      const found = answer(id);
      if (found !== undefined) (out ??= {})[id] = found;
    }
    return out;
  }

  /** The reads of `steps` in `expressions`, written at `path`, that no execution
   *  order of the step body holding it satisfies. */
  unrunStepReadsAt(source: CelSiteRef["source"], path: string, expressions: readonly CelNode[]): UnrunStepRead[] {
    const inBody = this.bodyScopes.length > 0 ? bodyForPath(this.bodyScopes, path) : undefined;
    return unrunStepReads(
      inBody ? inBody.manifest : (source as Record<string, any>),
      inBody ? inBody.schema : this.authorSchema,
      inBody ? pathBelowBody(path, inBody.prefix) : path,
      expressions,
    );
  }

  /**
   * The step guards enclosing `site` as assumptions: each condition with whether
   * it held, and the chains that may denote another value at the site — what
   * the guard itself names as rebound, every loop binding the site holds that
   * the guard did not, and every root the condition reads but `steps` and
   * `inputs`, which a resumed run restores. A `switch:` case stands only where its subject checks as
   * `string`, typed under the guards before it.
   */
  private assumptionsAt(site: CelSiteRef, env: CelEnvironment): CheckAssumption[] | undefined {
    const m = site.source;
    const inBody = this.bodyScopes.length > 0 ? bodyForPath(this.bodyScopes, site.path) : undefined;
    const walk = stepGuardsAt(
      inBody ? inBody.manifest : (m as Record<string, any>),
      inBody ? inBody.schema : this.authorSchema,
      inBody ? pathBelowBody(site.path, inBody.prefix) : site.path,
      new Set((inBody ? inBody.errorScopes : this.errorScopes).keys()),
    );
    if (!walk || walk.guards.length === 0) return undefined;
    const loopsAtSite = this.inputs.loopBindingsAt?.(m, site.path);
    const out: CheckAssumption[] = [];
    for (const guard of walk.guards) {
      if (guard.switchSubject !== undefined) {
        const subject = env.check(guard.switchSubject, out.length > 0 ? { assumptions: out } : {});
        if (!subject.valid || !(subject.type.kind === "primitive" && subject.type.name === "string")) continue;
      }
      const rebound = [...guard.rebound];
      if (loopsAtSite) {
        const atGuard = this.inputs.loopBindingsAt?.(m, inBody ? joinConcretePath(inBody.prefix, guard.at) : guard.at);
        for (const [name, binding] of Object.entries(loopsAtSite)) {
          if (atGuard?.[name] !== binding) rebound.push(name);
        }
      }
      const condition = env.parse(guard.condition);
      for (const root of rootReferences(condition.root)) if (!STEP_GUARD_KEPT_ROOTS.has(root)) rebound.push(root);
      out.push({ condition, holds: guard.holds, rebound });
    }
    return out.length > 0 ? out : undefined;
  }

  /** The declaration publishing `resources.<name>`, read at `path` of `m`. */
  publishedAs(m: ResourceManifest, path: string, name: string): ResourceManifest | undefined {
    const module = (m.metadata as { module?: string } | undefined)?.module;
    return this.inputs.declarations.names.resolve(name, module, scopeReadAt(m, path));
  }

  /** Every typed environment this resolver's sites were read against. */
  environments(): Iterable<CelEnvironment> {
    return this.typedEnvironments.environments();
  }

  /** The environment the site at `path` is delegated to: its name, and what it
   *  supplies where one is registered under that name. */
  private delegationAt(path: string): { name: string | undefined; shape: CelEnvironmentShape | undefined } {
    const body = this.bodyScopes.length > 0 ? bodyForPath(this.bodyScopes, path) : undefined;
    const name = body
      ? delegatedSiteAt(body.sites, pathBelowBody(path, body.prefix))?.environment
      : delegatedSiteAt(this.kindSites, path)?.environment;
    return { name, shape: name === undefined ? undefined : this.inputs.defs.environment(name) };
  }

  /** The resolver every environment of this analysis reads its bindings
   *  through: the analysis's named-shape lookup, each shape made canonical in
   *  the module declaring it. */
  private schemaResolver(plain = false): import("@telorun/cel").SchemaTypeResolver {
    const shapes = this.inputs.shapes;
    const known = plain ? plainResolvers : resolvers;
    let resolver = known.get(shapes);
    if (!resolver) {
      const { aliases, scopes } = this.inputs;
      resolver = celSchemaResolver(this.inputs.celEnv, shapes, (id, schema) => {
        const module = parseCanonicalTypeSchemaId(id)?.moduleName;
        if (module === undefined) return plain ? plainFormSchema(schema) : schema;
        // The shape's own module's import aliases: the root's table for an
        // entry module, a library's own otherwise.
        const scope = scopes.rootModules.has(module) ? aliases : scopes.aliasesByModule.get(module);
        const shapeScope = scope && "declaringModule" in scope ? (scope as AliasResolver) : NO_SHAPE_SCOPE;
        const canonical = canonicalShapeSchema(schema, module, shapeScope);
        return plain ? plainFormSchema(canonical) : canonical;
      });
      known.set(shapes, resolver);
    }
    return resolver;
  }

  /** The context schema in force at `site`: the matched `x-telo-context` (or the
   *  resource-wide invocation context), plus the step and error regions this
   *  path falls in, resolved and merged with the kernel globals. A parameter
   *  scope is resolved alone: it replaces all of those. A delegated site reads
   *  its regions and its environment's bindings ({@link delegatedContext}). */
  resolveContextFor(
    site: CelSiteRef,
    parameterScope: boolean,
  ): Record<string, any> | null {
    const { path } = site;
    const m = site.source;
    const delegated = site.mode === "delegated" && !parameterScope;
    const variant = site.variant ?? this.siteVariants(site)[0];
    let matched: Record<string, any> | undefined = delegated
      ? (site.contextSchema ?? { type: "object", properties: {}, additionalProperties: true })
      : (site.contextSchema ?? this.invocationContext);
    const declaredInnermost = matched;

    // Inside a template body the step and error regions are the NESTED kind's.
    // Its `steps` accumulator and its `catch:` branches are declared there, and
    // the enclosing definition's (there are none) would say nothing about them.
    const inBody = this.bodyScopes.length > 0 ? bodyForPath(this.bodyScopes, path) : undefined;
    // The clock is read where the kernel evaluates per call — a body entry's own field
    // as the entry's kind evaluates it — and never in a parameter scope.
    const perCall =
      !parameterScope &&
      !delegated &&
      (inBody
        ? clockInScope(celEvalModeAt(inBody.sites, pathBelowBody(path, inBody.prefix)))
        : clockInScope(site.mode, this.kindSites, path) || (site.mode === "compile" && createdPerScopeRun(m)));
    const stepContext = parameterScope || delegated ? undefined : inBody ? inBody.stepContext : this.stepContext;
    const errorScopes = parameterScope || delegated
      ? new Map<string, Record<string, any>>()
      : inBody
        ? inBody.errorScopes
        : this.errorScopes;

    if (stepContext) {
      const base = matched ?? { type: "object", properties: {}, additionalProperties: true };
      const declaredInputs = inBody ? inBody.inputsSchema : this.inputsSchema;
      const argumentSites = inBody ? inBody.argumentSites : this.argumentSites;
      const localPath = inBody ? pathBelowBody(path, inBody.prefix) : path;
      const argumentsBound =
        argumentSites !== undefined && celEvalModeAt(argumentSites, localPath) !== "compile";
      matched = {
        ...base,
        properties: {
          // `inputs` is in scope beside `steps` only where a call's arguments
          // exist: a kind whose role's entry point takes them, at a site evaluated
          // per call rather than at compile time. Typed from the resolved input
          // contract the kernel binds and validates every call against, so a
          // misspelled argument is `CEL_UNKNOWN_FIELD`; it wins over a caller's
          // view of the slot (a route's open `inputs`). Open only where no
          // contract is declared.
          ...(argumentsBound ? { inputs: { type: "object", additionalProperties: true } } : {}),
          ...(base.properties ?? {}),
          ...(argumentsBound && declaredInputs ? { inputs: declaredInputs } : {}),
          steps: this.stepsAt(stepContext, localPath, inBody, variant),
        },
      };
    }

    // A member of a scope its holder opens from a call reads that call's
    // `inputs` in its creation-time fields — never in a per-call field, where
    // `inputs` keeps the member's own call's meaning.
    if (this.openingInputs && !parameterScope && !inBody && site.mode === "compile") {
      const base = matched ?? { type: "object", properties: {}, additionalProperties: true };
      matched = { ...base, properties: { ...(base.properties ?? {}), inputs: { ...this.openingInputs, [CONTEXT_EVAL]: "compile" } } };
    }

    // `error` is only in scope inside an error-bearing branch (e.g. a
    // `catch:` / `finally:`), so it's merged per-path, not resource-wide.
    const errorSchema =
      errorScopes.size > 0 ? errorContextForPath(path, errorScopes) : undefined;
    if (errorSchema) {
      const base = matched ?? { type: "object", properties: {}, additionalProperties: true };
      matched = {
        ...base,
        properties: { ...(base.properties ?? {}), error: errorSchema },
      };
    }

    if (!matched) {
      // No `x-telo-context` matched: the kernel globals alone, as every other
      // context merges them, so `resources` is checked against the names the
      // module declares — a read of one it does not declare fails at run time.
      // A kind document's CEL is written for a consumer or a template body,
      // whose resources these names do not describe, so it keeps the
      // observed-state segment alone.
      if (isKindDocument(m)) return this.inputs.observedStateContext;
      // An `imports:` entry's expressions are its desugared `Telo.Import`'s,
      // judged there in the import's own config-only scope.
      if (isModuleKind(m.kind) && path.startsWith("imports.")) {
        return this.inputs.observedStateContext;
      }
      const globals = this.inputs.kernelGlobals.forResource(m, path);
      let fallback = this.fallbackContexts.get(globals);
      if (!fallback) {
        fallback = mergeKernelGlobalsIntoContext(
          { type: "object", additionalProperties: true, properties: {} },
          globals,
        );
        this.fallbackContexts.set(globals, fallback);
      }
      if (!perCall) return fallback;
      let clocked = this.clockedFallbacks.get(fallback);
      if (!clocked) this.clockedFallbacks.set(fallback, (clocked = withClock(fallback)));
      return clocked;
    }

    const { defs, aliases, scopes, declarations, kernelGlobals } = this.inputs;

    // A template body's context annotations are the NESTED kind's, and every one
    // that anchors at a root — `x-telo-context-element-from`,
    // `-collection-from`, `-from-root`, `x-telo-bindings-from` — means the root
    // of the DECLARATION they were written for. Resolving them against the
    // enclosing `Telo.Definition` looked `collection:` up on a document that has
    // no such field, so `item` typed open and a typo below it went unreported —
    // the one place a nested declaration did not answer as the same declaration
    // written at the top level.
    //
    // So the path and the scope are rebased into the body and the body becomes
    // the resolution root. `self` is the single binding that genuinely belongs to
    // the enclosing definition, and it is substituted below rather than left as
    // an annotation the rebased root would misread.
    const body = inBody;
    const localPath = body ? pathBelowBody(path, body.prefix) : path;
    const rootManifest = body ? body.declared : (m as Record<string, any>);
    const { declarations: named, referenceHost } = body ? this.readingInBody(m) : { declarations, referenceHost: this.referenceHost };
    const rootForResolver = body
      ? rootManifest
      : manifestRootForResolver(
          m as Record<string, any>,
          defs,
          aliases,
          declarations,
          scopes,
        );

    // Each region resolves against the item its own scope names.
    const localScopeOf = (scope: string | undefined) =>
      body ? (scope === undefined ? undefined : scopeBelowBody(scope, body.scopePrefix)) : scope;
    const resolveRegion = (schema: Record<string, any>, scope: string | undefined) => {
      const localScope = localScopeOf(scope);
      const own =
        body && this.selfSchema && schema.properties?.self
          ? { ...schema, properties: { ...schema.properties, self: this.selfSchema } }
          : schema;
      const manifestItem = localScope
        ? getManifestItem(localPath, localScope, rootManifest)
        : rootManifest;
      return withBindingNames(
        resolveContextAnnotations(own, manifestItem, {
          manifestRoot: rootForResolver,
          contextHolder: localScope
            ? getContextHolder(localPath, localScope, rootManifest)
            : rootManifest,
          contextHolderAt: {
            root: rootManifest,
            path: (localScope ? getContextHolderPath(localPath, localScope) : undefined) ?? "",
          },
          defs,
          aliases,
          aliasesByModule: scopes?.aliasesByModule,
          declarations: named,
          shapes: this.inputs.shapes,
          sitePath: localPath,
          referenceHost,
          ...(body ? { writtenIn: (m.metadata as { module?: string } | undefined)?.module } : {}),
        }),
        rootManifest,
      );
    };

    // A nested region ADDS to every region enclosing it, a name it declares
    // shadowing theirs. A parameter scope replaces everything, so nothing
    // above one is read.
    const chain = site.contexts ?? [];
    const enclosing =
      site.contextSchema !== undefined && chain[chain.length - 1]?.schema === site.contextSchema
        ? chain.slice(0, -1)
        : [];
    let from = 0;
    enclosing.forEach((ctx, i) => {
      if (isParameterScope(ctx.schema)) from = i;
    });
    const outer = isParameterScope(site.contextSchema) ? [] : enclosing.slice(from);
    let resolved = resolveRegion(matched, site.matchedScope);
    if (outer.length > 0) {
      const inherited = Object.assign(
        {},
        ...outer.map((ctx) => resolveRegion(ctx.schema, ctx.scope).properties ?? {}),
      );
      resolved = { ...resolved, properties: { ...inherited, ...(resolved.properties ?? {}) } };
    }
    resolved = this.withItemElements(
      { ...site, ...(variant ? { variant } : {}) },
      [...outer, { scope: site.matchedScope, schema: declaredInnermost }],
      resolved,
      body,
    );
    // A node its referrers type takes the type this site's variant gives it.
    if (variant) {
      for (const [location, schema] of Object.entries(variant.bindings)) {
        if (variant.inherited?.[location]) continue;
        resolved = replacedAt(resolved, location.split(LOCATION_SEPARATOR), () => schema);
      }
    }
    // A node typed from a path template is the variables of the template its
    // holder holds.
    for (const { location, schema } of this.pathTemplateTypings(
      [...outer, { scope: site.matchedScope, schema: declaredInnermost }],
      localPath,
      rootManifest,
      localScopeOf,
    )) {
      resolved = replacedAt(resolved, location, () => schema);
    }
    const bindingRegions = [...outer.map((ctx) => ctx.schema), matched];
    // An unmarked binding named like a kernel root keeps that root's meaning at
    // a compile site, narrowed to what the region declares of it.
    const keptRoots = new Set(unmarkedBindingsAbsentAtCompile(bindingRegions, site.mode).filter((name) => (KERNEL_GLOBAL_NAMES as readonly string[]).includes(name)));
    const absent = bindingsAbsentAt(bindingRegions, site.mode).filter((name) => !keptRoots.has(name));
    if (absent.length > 0 && resolved.properties) {
      const properties = { ...resolved.properties };
      // A withheld binding stays named, so a read of it is refused with its reason.
      for (const name of absent) if (withheldReason(properties[name]) === undefined) delete properties[name];
      resolved = { ...resolved, properties };
    }
    // Inside a catch entry, a member marked as the caught failure's data is the
    // data of the codes that entry matches.
    const caught = this.inputs.caughtDataAt?.(m, path);
    if (caught) resolved = withCaughtData(resolved, caught);
    // A loop's binding is in scope throughout what the loop emits; a delegated
    // site reads it written in as a literal.
    const loops = this.inputs.loopBindingsAt?.(m, path);
    if (loops && !delegated) resolved = { ...resolved, properties: { ...(resolved.properties ?? {}), ...loops } };
    // A named shape nested anywhere in the context — a contract's
    // `outputType: { properties: { x: !ref Money } }`, an input declared as
    // `!ref Shape` — is a `$ref` the member walk cannot see through, so it is
    // expanded here for every binding the site reads. Contract resolution keeps
    // the reference: the kernel shares it and keys its validators on the
    // schema's identity.
    const shapes = this.inputs.shapes;
    const expand = (schema: Record<string, any>) => inlineNamedShapes(schema, shapes);
    const regions = [...outer, { scope: site.matchedScope, schema: declaredInnermost }];
    // A node marked `x-telo-context-partial` is some members of the object type
    // that typed it, read once its named shapes are expanded.
    const partials = partialLocations(regions);
    // A node marked `x-telo-context-nullable-when` admits null wherever its
    // rule holds, on top of whatever typed it.
    const nullables = this.nullableLocations(regions, localPath, rootManifest, body?.schema ?? this.authorSchema, localScopeOf);
    const marked = (schema: Record<string, any>) => {
      let out = schema;
      for (const location of partials) out = replacedAt(out, location, (node) => partialObject(node, withNull));
      for (const location of nullables) out = replacedAt(out, location, withNull);
      return out;
    };
    // A root the regions do not declare is what the placements make of it,
    // wherever nothing else binds the name at the site.
    const undeclared = parameterScope || !variant ? undefined : undeclaredReadings(variant);
    const withUndeclared = (schema: Record<string, any>) => {
      const properties = (schema.properties ?? {}) as Record<string, any>;
      const added = Object.entries(undeclared ?? {}).filter(([name]) => !Object.hasOwn(properties, name));
      if (added.length === 0) return schema;
      const out = { ...schema, properties: { ...properties, ...Object.fromEntries(added) } };
      undeclaredRootsOfContext.set(out, new Set(added.map(([name]) => name)));
      return out;
    };
    /** `placed`, remembered with who binds the roots it inherits there. */
    const remembered = (placed: Record<string, any>) => {
      const held = undeclaredRootsOfContext.get(placed);
      const roots = Object.entries(variant?.inherited ?? {}).filter(
        ([name]) => held?.has(name) && withheldReason(placed.properties?.[name]) === undefined,
      );
      if (roots.length === 0) return placed;
      const out = { ...placed };
      const engine = engineContexts.get(placed);
      if (engine) engineContexts.set(out, engine);
      inheritedRootsOf.set(out, new Map(roots.map(([name, sources]) => [name, [...new Set(sources.map((each) => each.kind))]])));
      return out;
    };
    // Each form is derived once per distinct context, never per site: the
    // kernel globals it holds list every resource of the set. A named shape
    // reads alike in every key but one some configuration varies, which the
    // key names as this key answers it.
    // Typed in the module that DECLARED this resource — for a manifest
    // forwarded from an imported library, that is its `moduleGlobals` stamp,
    // not the consuming application's block.
    if (delegated) {
      const variables = kernelGlobals.forResource(m, path).properties?.variables as Record<string, any> | undefined;
      const delegation = this.delegationAt(path);
      const read = (schema: Record<string, any>) => delegatedContext(marked(schema), delegation, variables, shapes, loops);
      const placed = this.siteContexts.derive(
        ["delegated", resolved, partials, nullables, delegation.name, delegation.shape, variables, loops, undeclared, this.varyingShapeAnswers(resolved, delegation.shape, variables, loops, undeclared)],
        () => {
          const placed = withUndeclared(read(expand(resolved)));
          engineContexts.set(placed, withUndeclared(read(resolved)));
          return placed;
        },
      );
      return remembered(placed);
    }
    const globalsMerged = parameterScope ? resolved : mergeKernelGlobalsIntoContext(resolved, kernelGlobals.forResource(m, path));
    const merged = perCall ? withClock(globalsMerged) : globalsMerged;
    const placed = this.siteContexts.derive([merged, partials, nullables, undeclared, this.varyingShapeAnswers(merged, undeclared)], () => {
      const placed = withUndeclared(marked(expand(merged)));
      // The engine reads the context with its references intact, through the
      // environment's resolver.
      engineContexts.set(placed, withUndeclared(marked(merged)));
      return placed;
    });
    return remembered(placed);
  }

  /**
   * The type of every node the regions mark `x-telo-context-from-path-template`,
   * at its location in the context — each binding as the innermost region
   * declaring its name declares it, the template read from that region's holder.
   */
  private pathTemplateTypings(
    regions: ReadonlyArray<{ scope: string | undefined; schema: Record<string, any> | undefined }>,
    localPath: string,
    root: Record<string, any>,
    localScopeOf: (scope: string | undefined) => string | undefined,
  ): Array<{ location: string[]; schema: Record<string, any> }> {
    const owners = new Map<string, { binding: unknown; scope: string | undefined }>();
    for (const region of regions) {
      const properties = region.schema?.properties;
      if (!properties || typeof properties !== "object") continue;
      for (const [name, binding] of Object.entries(properties as Record<string, unknown>)) {
        owners.set(name, { binding, scope: region.scope });
      }
    }
    const out: Array<{ location: string[]; schema: Record<string, any> }> = [];
    for (const [name, { binding, scope }] of owners) {
      const local = localScopeOf(scope);
      const holderPath = local === undefined ? "" : getContextHolderPath(localPath, local);
      if (holderPath === undefined) continue;
      const holder = tokensOfPath(holderPath);
      const visit = (node: unknown, location: string[]): void => {
        if (!node || typeof node !== "object" || Array.isArray(node)) return;
        const pointer = readFromPathTemplate(node);
        if (pointer) {
          out.push({ location, schema: pathTemplateParams(node as Record<string, any>, valueFromHolder(root, holder, pointer)) });
          return;
        }
        const properties = (node as { properties?: unknown }).properties;
        if (!properties || typeof properties !== "object") return;
        for (const [key, child] of Object.entries(properties as Record<string, unknown>)) visit(child, [...location, key]);
      };
      visit(binding, [name]);
    }
    return out;
  }

  /**
   * The locations, in the context, of every node the regions mark
   * `x-telo-context-nullable-when` whose rule holds at `localPath` — each
   * binding as the innermost region declaring its name declares it, the rule
   * read from that region's holder.
   */
  private nullableLocations(
    regions: ReadonlyArray<{ scope: string | undefined; schema: Record<string, any> | undefined }>,
    localPath: string,
    root: Record<string, any>,
    schema: Record<string, any> | undefined,
    localScopeOf: (scope: string | undefined) => string | undefined,
  ): string[][] {
    const owners = new Map<string, { binding: unknown; scope: string | undefined }>();
    for (const region of regions) {
      const properties = region.schema?.properties;
      if (!properties || typeof properties !== "object") continue;
      for (const [name, binding] of Object.entries(properties as Record<string, unknown>)) {
        owners.set(name, { binding, scope: region.scope });
      }
    }
    const out: string[][] = [];
    const schemaAt = (tokens: readonly DataToken[]) => schemaAtData(schema, tokens, this.inputs.shapes);
    for (const [name, { binding, scope }] of owners) {
      const local = localScopeOf(scope);
      const holderPath = local === undefined ? "" : getContextHolderPath(localPath, local);
      if (holderPath === undefined) continue;
      const holder = tokensOfPath(holderPath);
      const visit = (node: unknown, location: string[]): void => {
        if (!node || typeof node !== "object" || Array.isArray(node)) return;
        const rule = readNullableWhen(node);
        if (rule && nullableWhenHolds(rule, root, holder, schemaAt)) out.push(location);
        const properties = (node as { properties?: unknown }).properties;
        if (!properties || typeof properties !== "object") return;
        for (const [key, child] of Object.entries(properties as Record<string, unknown>)) visit(child, [...location, key]);
      };
      visit(binding, [name]);
    }
    return out;
  }

  /**
   * The `steps` context the expression at `localPath` reads, each computed
   * result its producer's fact. A producer's own value reads only the steps it
   * names, and the members of its read group as `dyn`; any other site reads the
   * steps the judged expressions read (every step when that is not known).
   */
  private stepsAt(
    stepContext: Record<string, any>,
    localPath: string,
    body: CelScopeResolver["bodyScopes"][number] | undefined,
    variant?: ReferrerVariant,
  ): Record<string, any> {
    const state = this.stepFactsOf(stepContext, variant);
    const view = stepContextAt(stepContext, localPath);
    const producer = state.producers.find((each) => each.at === localPath);
    const key = producer ? producer.at : "";
    let byKey = state.views.get(view);
    if (!byKey) state.views.set(view, (byKey = new Map()));
    const known = byKey.get(key);
    if (known) return known;
    const fact = (other: ComputedProducer) => this.stepFact(stepContext, other, body, variant);
    const group = producer ? state.groupOf.get(producer.at)! : undefined;
    const settled = producer
      ? stepContextWithFacts(view, state.readsOf.get(producer.at), (other) => (group!.has(other.at) ? OPEN_FACT : fact(other)))
      : stepContextWithFacts(view, this.inputs.stepsRead, fact);
    byKey.set(key, settled);
    return settled;
  }

  /** The `steps` record the expression at `path` reads, each computed result
   *  its producer's fact; undefined outside a step body. */
  stepsReadAt(path: string): Record<string, any> | undefined {
    const inBody = this.bodyScopes.length > 0 ? bodyForPath(this.bodyScopes, path) : undefined;
    const stepContext = inBody ? inBody.stepContext : this.stepContext;
    if (!stepContext) return undefined;
    return this.stepsAt(stepContext, inBody ? pathBelowBody(path, inBody.prefix) : path, inBody);
  }

  /** A computed producer's fact, judged once in the environment of its own
   *  site: what its tag's engine types it as, and what its plain chain
   *  forwards as that site navigates it ({@link producerFact}). */
  private stepFact(
    stepContext: Record<string, any>,
    producer: ComputedProducer,
    body: CelScopeResolver["bodyScopes"][number] | undefined,
    variant: ReferrerVariant | undefined,
  ): StepFact {
    const state = this.stepFactsOf(stepContext, variant);
    const known = state.facts.get(producer.at);
    if (known !== undefined) return known;
    if (state.inProgress.has(producer.at)) {
      throw new Error(`internal: the result of step '${producer.name}' at '${producer.at}' was asked for while it was being typed.`);
    }
    state.inProgress.add(producer.at);
    try {
      reportKeyCost({ kind: "step-result-probe", body: stepContext, producer: producer.at });
      const scope = this.scopeFor(typedThrough(this.producerSite(producer, body), variant));
      const analyzed = defaultRegistry().get(producer.engine)?.analyze(producer.source, {
        celEnv: scope.env,
        moduleNames: scope.moduleNames,
        moduleCallType: scope.moduleCallType,
        moduleCallFlags: auditFlagsOf(scope.moduleCallFlags),
        ...(scope.assumptions ? { assumptions: scope.assumptions } : {}),
      });
      const chain = plainChainOf(makeTaggedSentinel(producer.engine, producer.source));
      const produced = chain ? scope.chainForward(chain) : undefined;
      const fact = producerFact(producer.engine, analyzed?.checkedType, produced);
      state.facts.set(producer.at, fact);
      return fact;
    } finally {
      state.inProgress.delete(producer.at);
    }
  }

  /** The site a computed step result is written at, reading what it reads. */
  private producerSite(producer: ComputedProducer, body: CelScopeResolver["bodyScopes"][number] | undefined): CelSiteRef {
    return this.ownSite(producer.at, body, siteReadsOf(celExpressionsOf(producer.engine, producer.source)));
  }

  /** The site at `at` of the current resource — of `body`, inside one — whose
   *  expression reads `reads`. */
  private ownSite(
    at: string,
    body: CelScopeResolver["bodyScopes"][number] | undefined,
    reads: SiteReads,
  ): CelSiteRef {
    const regions = contextChainAt(body ? body.contexts : this.kindContexts, at).map((ctx) =>
      body ? { ...ctx, scope: `${body.scopePrefix}${ctx.scope.slice(1)}` } : ctx,
    );
    const innermost = regions[regions.length - 1];
    return {
      source: this.current!,
      path: body ? joinConcretePath(body.prefix, at) : at,
      ...(innermost ? { contextSchema: innermost.schema, matchedScope: innermost.scope } : {}),
      contexts: regions,
      mode: celEvalModeAt(body ? body.sites : this.kindSites, at) ?? undefined,
      reads,
    };
  }

  /** The computed producers of a step context, the steps each reads and the
   *  strongly connected group of step reads each belongs to — apart for each
   *  placement typing a producer's own site. */
  private stepFactsOf(stepContext: Record<string, any>, variant: ReferrerVariant | undefined): StepFacts {
    let store = this.stepFacts;
    if (variant?.through) {
      const placed = this.placedStepFacts.get(variant.through);
      if (placed) store = placed;
      else this.placedStepFacts.set(variant.through, (store = new WeakMap()));
    }
    const known = store.get(stepContext);
    if (known) return known;
    const producers = computedProducers(stepContext);
    const readsOf = new Map<string, ReadonlySet<string> | undefined>();
    for (const producer of producers) {
      const reads = stepNamesReadIn(producer.engine, producer.source);
      readsOf.set(producer.at, reads.includes(undefined) ? undefined : new Set(reads as string[]));
    }
    // A producer reads every OTHER producer of a name it reads.
    const edges = (from: ComputedProducer) =>
      producers.filter((to) => {
        if (to === from) return false;
        const reads = readsOf.get(from.at);
        return reads === undefined || reads.has(to.name);
      });
    const state: StepFacts = {
      producers,
      readsOf,
      groupOf: stronglyConnectedGroups(producers, edges),
      facts: new Map(),
      inProgress: new Set(),
      views: new WeakMap(),
    };
    store.set(stepContext, state);
    return state;
  }

  /** `resolved` with every binding an `x-telo-context-element-from-item`
   *  pointer types — by the innermost region declaring its name — replaced by
   *  the element of the collection the chain at the pointed field names, or a
   *  delegated expression there computes. */
  private withItemElements(
    site: CelSiteRef,
    regions: ReadonlyArray<{ scope: string | undefined; schema: Record<string, any> | undefined }>,
    resolved: Record<string, any>,
    body: CelScopeResolver["bodyScopes"][number] | undefined,
  ): Record<string, any> {
    let properties: Record<string, any> | undefined;
    for (const [name, { pointer, scope }] of itemBindings(regions)) {
      if (scope === undefined || !resolved.properties || !(name in resolved.properties)) continue;
      const next: Record<string, any> = properties ?? { ...resolved.properties };
      next[name] = this.itemElementAt(site, scope, pointer, body) ?? {};
      properties = next;
    }
    return properties ? { ...resolved, properties } : resolved;
  }

  /** The site of the field `pointed` names from the region at `scope`, with the
   *  chain written there or the expression computing its collection. */
  private itemSite(
    site: CelSiteRef,
    scope: string,
    pointed: unknown,
    body: CelScopeResolver["bodyScopes"][number] | undefined,
  ): { readonly site: CelSiteRef; readonly chain?: string; readonly computed?: string } | undefined {
    const pointer = readRelativePointer(pointed);
    if (!pointer) return undefined;
    const localPath = body ? pathBelowBody(site.path, body.prefix) : site.path;
    const localScope = body
      ? scopeBelowBody(scope, body.scopePrefix)
      : scope;
    const root = body ? body.manifest : (site.source as Record<string, any>);
    if (!localScope) return undefined;
    const target = itemTargetPath(localPath, localScope, root, pointer);
    if (target === undefined) return undefined;
    const written = navigateConcretePath(root, target);
    const chain = plainChainSource(written);
    const mode = celEvalModeAt(body ? body.sites : this.kindSites, target) ?? undefined;
    // An expression a delegated field computes its collection by names an
    // element too; anything else that is no chain leaves the binding untyped.
    const computed =
      chain === undefined && mode === "delegated" && isTaggedSentinel(written) && written.engine === CEL_ENGINE
        ? written.source.trim()
        : undefined;
    if (chain === undefined && computed === undefined) return undefined;
    return {
      site: this.ownSite(target, body, siteReadsOf([(chain ?? computed)!])),
      ...(chain !== undefined ? { chain } : { computed: computed! }),
    };
  }

  /** The element of the collection the chain at the field `pointer` names
   *  holds, typed as at that field's own site — or undefined. */
  private itemElementAt(
    site: CelSiteRef,
    scope: string,
    pointed: unknown,
    body: CelScopeResolver["bodyScopes"][number] | undefined,
  ): Record<string, any> | undefined {
    const target = this.itemSite(site, scope, pointed, body);
    if (!target || this.itemsInProgress.has(target.site.path)) return undefined;
    this.itemsInProgress.add(target.site.path);
    try {
      // The chain is read by the engine in the environment of its own site,
      // and its collection is the node the engine read the result from.
      const scope = this.scopeFor(typedThrough(target.site, site.variant));
      return target.chain !== undefined
        ? elementOfCollection(scope.chainSchema(target.chain))
        : computedElementSchema(scope.env, target.computed!);
    } finally {
      this.itemsInProgress.delete(target.site.path);
    }
  }

}

function canonicalKind({ metadata: { name, module } }: ResourceDefinition): string {
  return module ? `${module}.${name}` : name;
}

/** The regions in force at `site`, outermost first. */
function regionsOf(site: CelSiteRef): ReadonlyArray<{ scope?: string; schema: Record<string, any> | undefined }> {
  if (site.contexts && site.contexts.length > 0) return site.contexts;
  return site.contextSchema ? [{ ...(site.matchedScope !== undefined ? { scope: site.matchedScope } : {}), schema: site.contextSchema }] : [];
}

/** Every binding the innermost region declaring it types as the element of the
 *  collection an `x-telo-context-element-from-item` pointer names. */
function itemBindings(
  regions: ReadonlyArray<{ scope?: string | undefined; schema: Record<string, any> | undefined }>,
): Map<string, { pointer: unknown; scope: string | undefined }> {
  const owners = new Map<string, { pointer: unknown; scope: string | undefined }>();
  for (const region of regions) {
    const properties = region.schema?.properties;
    if (!properties || typeof properties !== "object") continue;
    for (const [name, binding] of Object.entries(properties as Record<string, any>)) {
      owners.set(name, { pointer: binding?.[ELEMENT_FROM_ITEM], scope: region.scope });
    }
  }
  for (const [name, { pointer }] of owners) if (pointer === undefined) owners.delete(name);
  return owners;
}

/** `site` typed as the placement `variant` types the sites it is read through. */
function typedThrough(site: CelSiteRef, variant: ReferrerVariant | undefined): CelSiteRef {
  const typing = variant?.through?.get(siteKey(site));
  return typing ? { ...site, variant: { ...typing, referrers: variant!.referrers, through: variant!.through! } } : site;
}

/** Every root of `typing` the regions do not declare, as the site reads it. */
function undeclaredReadings(typing: SiteTyping): Record<string, Record<string, any>> | undefined {
  if (!typing.inherited && !typing.unbound) return undefined;
  const out: Record<string, Record<string, any>> = { ...typing.unbound };
  for (const name of Object.keys(typing.inherited ?? {})) out[name] = typing.bindings[name]!;
  return out;
}

function mergedSources(a: readonly RootSource[], b: readonly RootSource[]): readonly RootSource[] {
  const extra = b.filter((each) => !a.some((held) => held.label === each.label && held.kind === each.kind && held.application === each.application));
  return extra.length === 0 ? a : [...a, ...extra];
}

/** The links from the slot `slot` of `referrer`, named `label`, out through what
 *  types its own scope in `joint`: one per resource named there. */
function linkedTo({ referrer, slot }: Pick<ReferrerSite, "referrer" | "slot">, label: string, joint: JointTyping): ReferrerLink[] {
  if (joint.referrers.length === 0) return [{ manifest: referrer, path: slot, label }];
  return [...new Set(joint.referrers.map((r) => r.label))].map((each) => ({
    manifest: referrer,
    path: slot,
    label: each,
    via: joint.referrers.filter((r) => r.label === each),
  }));
}

/** `reading` through a slot the entry's own modules wrote. */
function placedByApplication({ sources, beneath, ...reading }: Reading): Reading {
  const placed = (each: readonly RootSource[]) => each.map((source): RootSource => ({ ...source, application: true }));
  return {
    ...reading,
    sources: placed(sources),
    ...(beneath ? { beneath: Object.fromEntries(Object.entries(beneath).map(([location, each]) => [location, placed(each)])) } : {}),
  };
}

/** The expression a plain `!cel` member chain, or a `!path`, holds, or undefined. */
function plainChainSource(value: unknown): string | undefined {
  if (isPathSentinel(value)) return pathChainOfSource(value.source) ? value.source.trim() : undefined;
  const source = isTaggedSentinel(value) && value.engine === CEL_ENGINE ? value.source.trim() : undefined;
  return source !== undefined && /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(source) ? source : undefined;
}

type NodeSources = Pick<SiteTyping, "inherited" | "named">;

/** {@link mergedSources} of two typings alike but for who gives them, by
 *  location: a location only one of them names is its alone. */
function joinedSources(
  a: Readonly<Record<string, readonly RootSource[]>> | undefined,
  b: Readonly<Record<string, readonly RootSource[]>> | undefined,
): Readonly<Record<string, readonly RootSource[]>> | undefined {
  if (!a || !b) return a ?? b;
  const out = { ...a };
  for (const [location, sources] of Object.entries(b)) out[location] = out[location] ? mergedSources(out[location]!, sources) : sources;
  return out;
}

/** Who gives the node at `path` of a scope typed as `typing` its reading, and
 *  each member beneath it another resource does: the resource typing the node
 *  or the one it stands beneath, else `holder`, whose own scope declares it. */
function readingSources(
  typing: SiteTyping,
  path: readonly string[],
  holder: RootSource,
): Pick<Reading, "sources" | "beneath"> {
  const at = path.join(LOCATION_SEPARATOR);
  const beneath = Object.entries(typing.named ?? {}).flatMap(([location, sources]) =>
    location.startsWith(`${at}${LOCATION_SEPARATOR}`) ? [[location.slice(at.length + 1), sources] as const] : [],
  );
  const sources = sourcesAt(typing, path) ?? [];
  return {
    sources: sources.length > 0 ? sources : [holder],
    ...(beneath.length > 0 ? { beneath: Object.fromEntries(beneath) } : {}),
  };
}

/** Who gives the node at `path` of a site typed as `typing` its reading: the
 *  sources of the deepest typed node on the way to it, the resource itself where
 *  its kind is called without it, or undefined where the site's own region
 *  declares it. */
export function sourcesAt(typing: SiteTyping, path: readonly string[]): readonly RootSource[] | undefined {
  for (let length = path.length; length > 0; length--) {
    const at = path.slice(0, length).join(LOCATION_SEPARATOR);
    const found = typing.dropped?.[at] ?? typing.named?.[at];
    if (found) return found;
  }
  return typing.inherited?.[path[0]!];
}

/** What one step context's computed producers are, read and typed as. */
interface StepFacts {
  readonly producers: readonly ComputedProducer[];
  /** The step names each producer's expression reads; undefined for `steps` whole. */
  readonly readsOf: ReadonlyMap<string, ReadonlySet<string> | undefined>;
  /** Each producer's strongly connected group of step reads, itself included. */
  readonly groupOf: ReadonlyMap<string, ReadonlySet<string>>;
  readonly facts: Map<string, StepFact>;
  readonly inProgress: Set<string>;
  /** The settled `steps` context per view and reading producer. */
  readonly views: WeakMap<object, Map<string, Record<string, any>>>;
}

/** Each producer's strongly connected group under `edges`, by its site. */
function stronglyConnectedGroups(
  producers: readonly ComputedProducer[],
  edges: (from: ComputedProducer) => readonly ComputedProducer[],
): Map<string, ReadonlySet<string>> {
  const groupOf = new Map<string, ReadonlySet<string>>();
  const index = new Map<ComputedProducer, number>();
  const low = new Map<ComputedProducer, number>();
  const stack: ComputedProducer[] = [];
  const onStack = new Set<ComputedProducer>();
  let counter = 0;
  const strong = (v: ComputedProducer): void => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const w of edges(v)) {
      if (!index.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) !== index.get(v)) return;
    const members = new Set<string>();
    let member: ComputedProducer;
    do {
      member = stack.pop()!;
      onStack.delete(member);
      members.add(member.at);
    } while (member !== v);
    for (const at of members) groupOf.set(at, members);
  };
  for (const producer of producers) if (!index.has(producer)) strong(producer);
  return groupOf;
}

/** The step names an expression of `engine` written as `source` reads —
 *  `undefined` among them for a read of `steps` whole or by a computed name. */
export function stepNamesReadIn(engine: string, source: string): Array<string | undefined> {
  const out: Array<string | undefined> = [];
  for (const expression of celExpressionsOf(engine, source)) {
    const parsed = parseCelSource(expression);
    if (!parsed) continue;
    for (const chain of extractAccessChains(parsed.root)) {
      if (chain[0] !== "steps") continue;
      out.push(chain.length < 2 || chain[1] === INDEX_SEGMENT ? undefined : chain[1]);
    }
  }
  return out;
}

/** The step names the expressions inside `value` read — `undefined` among
 *  them for a read of `steps` whole or by a computed name. */
export function stepNamesReadBy(value: unknown): Array<string | undefined> {
  const out: Array<string | undefined> = [];
  const visit = (node: unknown): void => {
    if (isTaggedSentinel(node)) {
      out.push(...stepNamesReadIn(node.engine, node.source));
      return;
    }
    if (node === null || typeof node !== "object") return;
    for (const field of Array.isArray(node) ? node : Object.values(node)) visit(field);
  };
  visit(value);
  return out;
}

const NO_SHAPES: ReadonlySet<string> = new Set();
const shapesBeneath = new WeakMap<object, ReadonlySet<string>>();

/** Every named shape `value` references at any depth, without following one:
 *  read once per node, so a node many contexts share is read once. */
function shapesReferencedBeneath(value: unknown): ReadonlySet<string> {
  if (value === null || typeof value !== "object") return NO_SHAPES;
  const known = shapesBeneath.get(value);
  if (known) return known;
  let out: Set<string> | undefined;
  for (const [key, field] of Object.entries(value)) {
    if (key === "$ref" && typeof field === "string") {
      const { shape } = schemaReferenceParts(field);
      if (shape !== undefined && parseCanonicalTypeSchemaId(shape)) (out ??= new Set()).add(shape);
    } else {
      const beneath = shapesReferencedBeneath(field);
      if (beneath.size > 0) for (const shape of beneath) (out ??= new Set()).add(shape);
    }
  }
  const found = out ?? NO_SHAPES;
  shapesBeneath.set(value, found);
  return found;
}

/** `context` with the clock root beside its bindings, unless a region already binds the name. */
function withClock(context: Record<string, any>): Record<string, any> {
  const properties = (context.properties ?? {}) as Record<string, any>;
  if (Object.hasOwn(properties, CLOCK_ROOT)) return context;
  return { ...context, properties: { ...properties, [CLOCK_ROOT]: clockRootSchema() } };
}
