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
import { AliasResolver, type ModuleScopes } from "./alias-resolver.js";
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
import { bindingExistsAt, bindingsAbsentAt, CONTEXT_EVAL, unmarkedBindingsAbsentAtCompile } from "./context-eval.js";
import { CLOCK_ROOT, clockInScope, clockRootSchema, createdPerScopeRun } from "./clock-root.js";
import { pathTemplateParams, readFromPathTemplate, valueFromHolder } from "./context-from-path-template.js";
import { fromReferrerOwnKeywords, readFromReferrer } from "./context-from-referrer.js";
import { isPartial, partialObject } from "./context-partial.js";
import {
  nullableWhenHolds,
  readNullableWhen,
  schemaAtData,
  withNull,
  type DataToken,
} from "./context-nullable-when.js";
import { entryPointOf, takesCallInputs } from "./role-roster.js";
import { type ContractDirection } from "./extends-resolution.js";
import {
  analyzerContractScope,
  PERMISSIVE_CONTRACT,
  resolveContract,
  unansweredSchema,
  valueSchemaHostOf,
} from "./invocation-contract.js";
import type { ValueSchemaHost } from "./value-schema-slot.js";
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
import { withheldReason } from "./context-withheld.js";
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
import { bodyForPath, bodyReferrersOf, pathBelowBody, scopeBelowBody, templateBodies, withTemplateSelf } from "./template-body.js";
import { withCaughtData } from "./caught-member.js";
import { readingFor } from "./read-ledger.js";
import { scopeReadAt } from "./scoped-name-resolver.js";
import { scopeMemberNamed, scopeMemberOf } from "./scope-members.js";
import type { DeclarationRequests } from "./declaration-requests.js";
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
import { printedKindOf } from "./kind-spelling.js";

/** Build a closed JSON Schema for the `self` CEL variable available inside a
 *  `Telo.Definition` template body. Mirrors the runtime template controller's
 *  `const self = { ...resource, name: resource.metadata.name };` — every
 *  property the user declared in `schema:` plus synthetic `name` / `kind` and
 *  the metadata sub-object (kept open since metadata legitimately carries
 *  arbitrary user-added fields). */

/** A rule's condition, or a hole of its `!interpolate` message: CEL over the rule's bindings. */
const RULE_EXPRESSION_PATH = /x-telo-(resource|referrer)-rules\[\d+\]\.(condition|message)$/;

export function buildSelfSchema(definition: Record<string, any>, defs?: DefinitionRegistry): Record<string, any> {
  // The author-facing schema resolves inheritance: with `base:` the child's own
  // schema (the parent's config is internal); without it, `merge(parent, own)`.
  const userSchema = ((defs
    ? defs.effectiveSchemaOf(definition as unknown as ResourceDefinition)
    : definition.schema) ?? {}) as Record<string, any>;
  const userProps = (userSchema.properties ?? {}) as Record<string, any>;
  const userRequired = Array.isArray(userSchema.required) ? userSchema.required : [];
  // The view keeps the schema's root, so a `#/$defs/…` reference beneath it
  // resolves where it was written.
  const localDefinitions = Object.fromEntries(
    (["$defs", "definitions"] as const).filter((key) => userSchema[key] !== undefined).map((key) => [key, userSchema[key]]),
  );
  return {
    ...localDefinitions,
    type: "object",
    additionalProperties: false,
    properties: {
      ...userProps,
      name: { type: "string" },
      kind: { type: "string" },
      metadata: {
        type: "object",
        additionalProperties: true,
        properties: { name: { type: "string" } },
      },
    },
    required: [...userRequired, "name", "kind"],
  };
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
 *    - `schema`     → augmented `self` schema (synthetic `name`/`kind`/metadata).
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
}

/**
 * One way the bindings typed from a resource's referrers (`x-telo-context-from-
 * referrer`) are typed at a site: each such binding's type, and the referrers
 * that give it. A site whose referrers all agree has one.
 */
export interface ReferrerVariant {
  /** Each node its referrers type, keyed by its location in the context — the
   *  binding, then each member beneath it, joined by {@link LOCATION_SEPARATOR}. */
  readonly bindings: Readonly<Record<string, Record<string, any>>>;
  /** Who gives this typing: `label` the resource whose scope declares it (the
   *  outermost of a chain), `manifest` / `path` the slot referencing the
   *  resource directly, `via` the referrers typing that slot's scope in turn —
   *  the next link out of the chain, absent where the scope typed it itself. */
  readonly referrers: ReadonlyArray<ReferrerLink>;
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

/** Joins the steps of a context node's location in {@link ReferrerVariant.bindings}. */
export const LOCATION_SEPARATOR = "\u0000";

/** What the referrers of one resource give one node: its type, or nothing
 *  where their scope lacks the node's path. */
interface ReferrerTyping {
  readonly schema?: Record<string, any>;
  readonly referrers: ReferrerVariant["referrers"];
}

/** What the resolvers of one analysis share: the types each resource's
 *  referrers give a node, and which are being computed. */
interface ReferrerTypeIndex {
  readonly types: WeakMap<ResourceManifest, Map<string, ReferrerTyping[]>>;
  readonly inProgress: Set<string>;
  readonly ids: WeakMap<ResourceManifest, number>;
  /** Each template body entry as a referrer names it: its kind canonical and
   *  its module the defining one's. */
  readonly entries: WeakMap<ResourceManifest, ResourceManifest>;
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
  private crossingHost: ValueSchemaHost | undefined;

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
    stepContext: Record<string, any> | undefined;
    inputsSchema: Record<string, any> | undefined;
    argumentSites: CelEvalSites | undefined;
    errorScopes: Map<string, Record<string, any>>;
    contexts: ReadonlyArray<{ scope: string; schema: Record<string, any> }>;
    sites: CelEvalSites;
    /** The entry's kind's author schema, inheritance folded. */
    schema: Record<string, any> | undefined;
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
  /** The resource entered last. */
  private current: ResourceManifest | undefined;
  /** Per step context: its computed producers' facts and read groups. */
  private readonly stepFacts = new WeakMap<object, StepFacts>();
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
      types: new WeakMap(),
      inProgress: new Set(),
      ids: new WeakMap(),
      entries: new WeakMap(),
      next: 0,
    };
    this.typedEnvironments = inputs.typedEnvironments ?? new TypedEnvironments();
    this.siteContexts = inputs.siteContexts ?? new SiteContexts();
  }

  /** How a context annotation's path crosses the reference sites of the
   *  declarations it walks — the host the typing and the declaration resolver
   *  both read through. */
  get referenceHost(): ValueSchemaHost {
    const { defs, aliases, scopes, declarations } = this.inputs;
    return (this.crossingHost ??= valueSchemaHostOf(analyzerContractScope(defs, aliases, scopes, declarations, judgeWithoutShapes)));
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
    const chain: ReadonlyArray<{ schema: Record<string, any> | undefined }> =
      site.contexts && site.contexts.length > 0
        ? site.contexts
        : site.contextSchema
          ? [{ schema: site.contextSchema }]
          : [];
    const owners = new Map<string, unknown>();
    for (const region of chain) {
      const properties = region.schema?.properties;
      if (!properties || typeof properties !== "object") continue;
      for (const [name, binding] of Object.entries(properties as Record<string, unknown>)) owners.set(name, binding);
    }
    // Every node typed from the referrers: a binding, or a member beneath one.
    const typedNodes: Array<{ location: string; from: readonly string[]; own: Record<string, any> }> = [];
    const collect = (node: unknown, location: readonly string[]): void => {
      if (!node || typeof node !== "object" || Array.isArray(node)) return;
      const from = readFromReferrer(node);
      if (from !== undefined) {
        typedNodes.push({ location: location.join(LOCATION_SEPARATOR), from, own: fromReferrerOwnKeywords(node as Record<string, any>) });
        return;
      }
      const properties = (node as { properties?: unknown }).properties;
      if (!properties || typeof properties !== "object") return;
      for (const [key, child] of Object.entries(properties as Record<string, unknown>)) collect(child, [...location, key]);
    };
    for (const [name, binding] of owners) {
      if (bindingExistsAt(binding, site.mode)) collect(binding, [name]);
    }
    // What each referrer — a slot, and the outermost scope of its chain — gives
    // every node it types; a referrer whose scope lacks the path gives the
    // node's own keywords.
    type Referrer = ReferrerVariant["referrers"][number];
    const byReferrer = new Map<string, { referrer: Referrer; bindings: Record<string, Record<string, any>> }>();
    // A site inside a template body belongs to that entry, whose referrers are
    // the body's slots naming it.
    const body =
      typedNodes.length > 0 && this.current === site.source && this.bodyScopes.length > 0
        ? bodyForPath(this.bodyScopes, site.path)
        : undefined;
    const referent: ReferrerSubject = body ? { entry: body.entry, definition: site.source } : { manifest: site.source };
    for (const { location, from, own } of typedNodes) {
      for (const typed of this.typesFromReferrers(referent, from, site.mode)) {
        for (const referrer of typed.referrers) {
          const key = `${this.referrerId(referrer.manifest)}\0${referrer.path}\0${referrer.label}`;
          let entry = byReferrer.get(key);
          if (!entry) byReferrer.set(key, (entry = { referrer, bindings: {} }));
          entry.bindings[location] = typed.schema ?? own;
        }
      }
    }
    if (byReferrer.size === 0) return [{ bindings: {}, referrers: [] }];
    const variants = new Map<string, { bindings: Record<string, Record<string, any>>; referrers: Referrer[] }>();
    for (const { referrer, bindings } of byReferrer.values()) {
      const json = stableJson(bindings);
      let variant = variants.get(json);
      if (!variant) variants.set(json, (variant = { bindings, referrers: [] }));
      variant.referrers.push(referrer);
    }
    return [...variants.values()];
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

  /** The types the resources referencing `subject` give the node `path` names
   *  at their referencing slots, read at `mode`, one per distinct type —
   *  `schema` undefined for the referrers whose scope lacks it. */
  private typesFromReferrers(
    subject: ReferrerSubject,
    path: readonly string[],
    mode: CelEvalMode | undefined,
  ): ReferrerTyping[] {
    const index = this.referrerTypes;
    const m = "entry" in subject ? subject.entry : subject.manifest;
    const name = `${mode ?? ""}\0${path.join("/")}`;
    let byName = index.types.get(m);
    const known = byName?.get(name);
    if (known) return known;
    const key = `${this.referrerId(m)}\0${name}`;
    // A chain leading back to a resource being typed adds nothing.
    if (index.inProgress.has(key)) return [];
    index.inProgress.add(key);
    try {
      const distinct = new Map<string, ReferrerTyping & { referrers: ReferrerVariant["referrers"][number][] }>();
      for (const { referrer, slot, sub, site } of this.referrerSites(subject, mode)) {
        const label = `${printedKindOf(referrer)}/${String(referrer.metadata?.name ?? "")}`;
        for (const variant of sub.siteVariants(site)) {
          let schema: unknown = sub.resolveContextFor({ ...site, variant }, false);
          for (const step of path) {
            const properties = schema && typeof schema === "object" ? (schema as Record<string, any>).properties : undefined;
            schema = properties && typeof properties === "object" ? properties[step] : undefined;
          }
          const typed = schema && typeof schema === "object" && !Array.isArray(schema) ? (schema as Record<string, any>) : undefined;
          const json = typed ? stableJson(typed) : "";
          let entry = distinct.get(json);
          if (!entry) distinct.set(json, (entry = { ...(typed ? { schema: typed } : {}), referrers: [] }));
          if (variant.referrers.length === 0) {
            entry.referrers.push({ manifest: referrer, path: slot, label });
            continue;
          }
          for (const each of new Set(variant.referrers.map((r) => r.label))) {
            const via = variant.referrers.filter((r) => r.label === each);
            entry.referrers.push({ manifest: referrer, path: slot, label: each, via });
          }
        }
      }
      const out = [...distinct.values()];
      if (!byName) index.types.set(m, (byName = new Map()));
      byName.set(name, out);
      return out;
    } finally {
      index.inProgress.delete(key);
    }
  }

  /**
   * Each slot referencing `subject`, with a resolver entered on the resource
   * holding it and the site the slot is, read at `mode`: a declaration's
   * referrers from the call graph; a template body entry's, the slots of its
   * sibling entries naming it, read inside the definition as the body's own
   * sites are.
   */
  private referrerSites(
    subject: ReferrerSubject,
    mode: CelEvalMode | undefined,
  ): Array<{ referrer: ResourceManifest; slot: string; sub: CelScopeResolver; site: CelSiteRef }> {
    const { defs, aliases, scopes } = this.inputs;
    const out: Array<{ referrer: ResourceManifest; slot: string; sub: CelScopeResolver; site: CelSiteRef }> = [];
    const siteAt = (
      source: ResourceManifest,
      path: string,
      regions: MatchedContext[],
    ): CelSiteRef => {
      const innermost = regions[regions.length - 1];
      return {
        source,
        path,
        ...(innermost ? { contextSchema: innermost.schema, matchedScope: innermost.scope } : {}),
        contexts: regions,
        ...(mode !== undefined ? { mode } : {}),
      };
    };
    if ("manifest" in subject) {
      for (const { manifest: referrer, path: slot } of this.inputs.declarations.referrersOf(subject.manifest)) {
        const definition = this.inputs.definitionOf?.(referrer);
        const authorSchema = defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
        if (!authorSchema) continue;
        const sub = new CelScopeResolver(this.inputs, this.referrerTypes);
        readingFor(referrer, "", () => sub.enterResource(referrer, definition));
        const regions = contextChainAt(extractContextsFromSchema(authorSchema, this.inputs.shapes), slot);
        out.push({ referrer, slot, sub, site: siteAt(referrer, slot, regions) });
      }
      return out;
    }
    const name = subject.entry.metadata?.name;
    if (typeof name !== "string") return out;
    const { definition } = subject;
    const referring = bodyReferrersOf(definition, name, defs, aliases, scopes);
    if (referring.length === 0) return out;
    const sub = new CelScopeResolver(this.inputs, this.referrerTypes);
    sub.enterResource(definition, this.inputs.definitionOf?.(definition));
    for (const { body: holder, path } of referring) {
      const scope = sub.bodyScopes.find((b) => b.prefix === holder.prefix);
      if (!scope) continue;
      // The regions the body's own site there is read under: the definition's,
      // then the entry kind's rebased under the entry, `self` merged in.
      const full = joinConcretePath(scope.prefix, path);
      const regions = contextChainAt(
        [
          ...sub.kindContexts,
          ...scope.contexts.map((ctx) => ({
            scope: `${scope.scopePrefix}${ctx.scope.slice(1)}`,
            schema: withTemplateSelf(ctx.schema),
          })),
        ],
        full,
      );
      out.push({ referrer: this.entryAsReferrer(scope.entry, definition), slot: path, sub, site: siteAt(definition, full, regions) });
    }
    return out;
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
      // and drop `resources`/`env`, making a reference to either an error.
      const owner = declarations
        .moduleDocuments()
        .find((mm) => (mm.metadata as { name?: string } | undefined)?.name === metadata?.module) as
        | Record<string, any>
        | undefined;
      const withheld = importInputWithheld(owner);
      typing = {
        typing: "import",
        variables: owner?.variables,
        secrets: owner?.secrets,
        ports: owner?.ports,
        metadata: owner?.metadata,
      };
      build = () => buildImportInputCelEnvironment(celEnv, owner as ResourceManifest | undefined, resolver);
      scopeContext = {
        type: "object",
        properties: { ...(contextSchema?.properties ?? {}), ...withheld.schema.properties },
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
      if (kindDocument && RULE_EXPRESSION_PATH.test(site.path)) {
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
    return {
      env,
      contextSchema: scopeContext,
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
          steps: this.stepsAt(stepContext, localPath, inBody),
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
    const rootManifest = body ? body.manifest : (m as Record<string, any>);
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
          declarations,
          shapes: this.inputs.shapes,
          sitePath: localPath,
          referenceHost: this.referenceHost,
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
      site,
      [...outer, { scope: site.matchedScope, schema: declaredInnermost }],
      resolved,
      body,
    );
    // A node its referrers type takes the type this site's variant gives it.
    const variant = site.variant ?? this.siteVariants(site)[0];
    if (variant) {
      for (const [location, schema] of Object.entries(variant.bindings)) {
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
      return this.siteContexts.derive(
        ["delegated", resolved, partials, nullables, delegation.name, delegation.shape, variables, loops, this.varyingShapeAnswers(resolved, delegation.shape, variables, loops)],
        () => {
          const read = (schema: Record<string, any>) => delegatedContext(marked(schema), delegation, variables, shapes, loops);
          const placed = read(expand(resolved));
          engineContexts.set(placed, read(resolved));
          return placed;
        },
      );
    }
    const globalsMerged = parameterScope ? resolved : mergeKernelGlobalsIntoContext(resolved, kernelGlobals.forResource(m, path));
    const merged = perCall ? withClock(globalsMerged) : globalsMerged;
    return this.siteContexts.derive([merged, partials, nullables, this.varyingShapeAnswers(merged)], () => {
      const placed = marked(expand(merged));
      // The engine reads the context with its references intact, through the
      // environment's resolver.
      engineContexts.set(placed, marked(merged));
      return placed;
    });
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
  ): Record<string, any> {
    const state = this.stepFactsOf(stepContext);
    const view = stepContextAt(stepContext, localPath);
    const producer = state.producers.find((each) => each.at === localPath);
    const key = producer ? producer.at : "";
    let byKey = state.views.get(view);
    if (!byKey) state.views.set(view, (byKey = new Map()));
    const known = byKey.get(key);
    if (known) return known;
    const fact = (other: ComputedProducer) => this.stepFact(stepContext, other, body);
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
  ): StepFact {
    const state = this.stepFactsOf(stepContext);
    const known = state.facts.get(producer.at);
    if (known !== undefined) return known;
    if (state.inProgress.has(producer.at)) {
      throw new Error(`internal: the result of step '${producer.name}' at '${producer.at}' was asked for while it was being typed.`);
    }
    state.inProgress.add(producer.at);
    try {
      reportKeyCost({ kind: "step-result-probe", body: stepContext, producer: producer.at });
      const regions = contextChainAt(body ? body.contexts : this.kindContexts, producer.at).map((ctx) =>
        body ? { ...ctx, scope: `${body.scopePrefix}${ctx.scope.slice(1)}` } : ctx,
      );
      const innermost = regions[regions.length - 1];
      const path = body ? joinConcretePath(body.prefix, producer.at) : producer.at;
      const scope = this.scopeFor({
        source: this.current!,
        path,
        ...(innermost ? { contextSchema: innermost.schema, matchedScope: innermost.scope } : {}),
        contexts: regions,
        mode: celEvalModeAt(body ? body.sites : this.kindSites, producer.at) ?? undefined,
      });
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

  /** The computed producers of a step context, the steps each reads and the
   *  strongly connected group of step reads each belongs to. */
  private stepFactsOf(stepContext: Record<string, any>): StepFacts {
    const known = this.stepFacts.get(stepContext);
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
    this.stepFacts.set(stepContext, state);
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
    const owners = new Map<string, { pointer: unknown; scope: string | undefined }>();
    for (const region of regions) {
      const properties = region.schema?.properties;
      if (!properties || typeof properties !== "object") continue;
      for (const [name, binding] of Object.entries(properties as Record<string, any>)) {
        owners.set(name, { pointer: binding?.[ELEMENT_FROM_ITEM], scope: region.scope });
      }
    }
    let properties: Record<string, any> | undefined;
    for (const [name, { pointer, scope }] of owners) {
      if (pointer === undefined || scope === undefined || !resolved.properties || !(name in resolved.properties)) continue;
      const next: Record<string, any> = properties ?? { ...resolved.properties };
      next[name] = this.itemElementAt(site, scope, pointer, body) ?? {};
      properties = next;
    }
    return properties ? { ...resolved, properties } : resolved;
  }

  /** The element of the collection the chain at the field `pointer` names
   *  holds, typed as at that field's own site — or undefined. */
  private itemElementAt(
    site: CelSiteRef,
    scope: string,
    pointed: unknown,
    body: CelScopeResolver["bodyScopes"][number] | undefined,
  ): Record<string, any> | undefined {
    const pointer = readRelativePointer(pointed);
    if (!pointer) return undefined;
    const m = site.source;
    const localPath = body ? pathBelowBody(site.path, body.prefix) : site.path;
    const localScope = body
      ? scopeBelowBody(scope, body.scopePrefix)
      : scope;
    const root = body ? body.manifest : (m as Record<string, any>);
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
    const full = body ? joinConcretePath(body.prefix, target) : target;
    if (this.itemsInProgress.has(full)) return undefined;
    const regions = contextChainAt(body ? body.contexts : this.kindContexts, target).map((ctx) =>
      body ? { ...ctx, scope: `${body.scopePrefix}${ctx.scope.slice(1)}` } : ctx,
    );
    const innermost = regions[regions.length - 1];
    this.itemsInProgress.add(full);
    try {
      // The chain is read by the engine in the environment of its own site,
      // and its collection is the node the engine read the result from.
      const scope = this.scopeFor({
        source: m,
        path: full,
        ...(innermost ? { contextSchema: innermost.schema, matchedScope: innermost.scope } : {}),
        contexts: regions,
        mode,
      });
      return chain !== undefined ? elementOfCollection(scope.chainSchema(chain)) : computedElementSchema(scope.env, computed!);
    } finally {
      this.itemsInProgress.delete(full);
    }
  }

}

/** The expression a plain `!cel` member chain, or a `!path`, holds, or undefined. */
function plainChainSource(value: unknown): string | undefined {
  if (isPathSentinel(value)) return pathChainOfSource(value.source) ? value.source.trim() : undefined;
  const source = isTaggedSentinel(value) && value.engine === CEL_ENGINE ? value.source.trim() : undefined;
  return source !== undefined && /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(source) ? source : undefined;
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
