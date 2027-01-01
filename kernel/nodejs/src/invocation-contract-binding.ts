import {
  type ContractDirection,
  type ProjectionScope,
  declaredScalarPaths,
  type DeclaredScalarPath,
  defaultBearingPaths,
  idempotentContractOf,
  type IdempotentContract,
  normalizeDeclaredScalars,
  sensitivePaths,
  describeSpanAttributeProblem,
  spanAttributePaths,
  type SpanAttributePath,
  effectiveContractField,
  describeProjectionFailure,
  resolveSchemaProjections,
  resolveContractValueSchemas,
  askedForSentence,
  placesAskingFor,
  type ProjectionFailure,
  type DefResolver,
  isValidationOverflow,
  reachesMembersSlot,
  withLiveValuesSkipped,
  isResolvedReference,
} from "@telorun/analyzer";
import type { InvokeContext, ResourceDefinition, ResourceInstance, ResourceManifest } from "@telorun/sdk";
import {
  ERR_CONTRACT_UNRESOLVABLE,
  ERR_INPUT_INVALID,
  ERR_OUTPUT_INVALID,
  ERR_SCHEMA_PROJECTION_UNRESOLVED,
  InvokeError,
} from "@telorun/sdk";

/** A contract whose `x-telo-span-attribute` marks cannot be read — the kernel
 *  twin of `SPAN_ATTRIBUTE_INVALID` / `SPAN_ATTRIBUTE_MISPLACED`. */
export const ERR_SPAN_ATTRIBUTE_INVALID = "ERR_SPAN_ATTRIBUTE_INVALID";
import { invokeUnderAttempt, runUnderAttempt, type AttemptedCall } from "./attempt-dispatch.js";
import { orNestingExceeded } from "./schema-validator.js";
import { schemaRefusalData } from "./schema-value-issues.js";
import { typeReferenceKey } from "./type-field-schema.js";
import type { WalkGuide } from "./held-streams.js";
import {
  buildMembersValues,
  copyPlainContainers,
  membersEntryText,
  membersIssues,
  type MembersBuild,
  type MembersRefusalEntry,
} from "./members-values.js";

/**
 * Binds a resource's resolved invocation contract to its dispatch entry points,
 * at the moment the kernel produces the instance.
 *
 * A contract is only a guarantee if it cannot be dispatched around, and most
 * consumers never reach the kernel's dispatch chokepoint: Phase-5 injection puts
 * the live instance straight into a consumer's config object, so an agent kind
 * reads `this.resource.model` and calls `model.invoke(...)` in hand. Enforcing at
 * a handoff would mean enforcing at every handoff — Phase-5 injection,
 * `ctx.resolveRef`, scope-handle resolution, the template controller's direct
 * dispatch, `ctx.invoke`'s target lookup — and one forgotten site silently
 * reopens the hole.
 *
 * So the kernel binds instead, at `_createInstance`: its single production site.
 * Every consumer, on every path, then holds an instance whose dispatch already
 * enforces. Binding rather than wrapping is also what keeps the rest a
 * non-problem — there is one object, so controller-specific members are
 * genuinely its own, the prototype chain (and `instanceof` across the SDK realm
 * boundary) is untouched, and `stripCompiledValues` / `detachSnapshotValue` see
 * exactly the object they always saw. It is the same in-place technique the
 * kernel already uses to fold detached-task draining into `teardown()` and
 * runtime CEL expansion into `invoke()`.
 *
 * Consequence, stated rather than left to be discovered: the bound `invoke`
 * shadows the controller's, so a controller calling `this.invoke()` internally
 * goes through its own contract.
 */

/** Compiles a JSON Schema to a validator. The kernel's `SchemaValidator` runs
 *  with `useDefaults`, so validating also fills declared defaults. */
export interface ContractValidatorFactory {
  (typeRef: unknown): { validate(value: unknown): void };
  /** Resolves a type field to its JSON Schema, for the schema-level decisions
   *  (stream skipping, default paths) a compiled validator can't answer. */
  schemaOf(typeRef: unknown): Record<string, any> | undefined;
  /** Resolves a `$ref` to the registered schema it names, so the schema walks
   *  can see through the reference form the compiled validator keeps intact. */
  resolveRef(ref: string): Record<string, any> | undefined;
  /** Whether some configuration varies the named shape at a reference. */
  varies(ref: string): boolean;
  /** Compiles an adjusted schema while keeping the CEL `rules:` registered under
   *  a named type — the one path that survives stripping a stream property from
   *  a named contract without abandoning its invariants. */
  withRules(name: string | undefined, schema: Record<string, any>): { validate(value: unknown): void };
  /** Whether a value satisfies a schema node — what holds a value of a type with
   *  members to a slot's type arguments. */
  accepts(schema: Record<string, any>, value: unknown): boolean;
}

export interface BoundContract {
  direction: ContractDirection;
  validate(value: unknown): void;
  /** The places of the bound declaration whose types ask for the member at
   *  `pointer`, a JSON Pointer into the value. */
  placesAskingFor(pointer: string): string[];
  /** Paths a default can be written to — how far the caller's value must be
   *  copied before validation runs. Empty when the contract declares none. */
  defaultPaths(): string[][];
  /** Paths whose declared type fixes a scalar representation — the leaves a
   *  value is normalized at, in either direction. Empty when the contract
   *  declares none. */
  scalarPaths(): DeclaredScalarPath[];
  /** Paths the contract marked `x-telo-sensitive` — the values a trace payload
   *  carries as `[redacted]`. Empty when the contract marks none. */
  sensitivePaths(): string[][];
  /** Properties the contract marked `x-telo-span-attribute` — the values its
   *  dispatch span carries. Empty when the contract marks none. */
  spanAttributes(): SpanAttributePath[];
  /** Members the contract marked `x-telo-idempotent-input` — what makes a call
   *  safe to repeat. Empty when the contract marks none. */
  idempotentContract(): IdempotentContract;
  /** Resolve the contract's `x-telo-schema-projection-from` slots now, throwing
   *  `ERR_SCHEMA_PROJECTION_UNRESOLVED` for one that cannot resolve. Compiling
   *  stays lazy. */
  resolveProjections(): void;
  /** `value` with every value of a type with members the contract declares built
   *  from the text or the object of members the call produced, on a copy — `value`
   *  itself when the contract declares no such slot — with every one that did not
   *  build. */
  buildMembers(value: unknown): { value: unknown } & MembersBuild;
  /** `value` as a trace payload shows it: every value of a type with members built as
   *  the call would build it, and one that does not build replaced by `censor` — on a
   *  copy, `value` itself when the contract declares no such slot. What a built one
   *  then shows is the payload writer's value rule. */
  payloadView(value: unknown, censor: string): unknown;
  /** The resolved contract as a held-stream walk reads it, to skip what can hold
   *  no stream. */
  walkGuide(): WalkGuide;
}

const CONTRACT_ERROR: Record<ContractDirection, string> = {
  inputType: ERR_INPUT_INVALID,
  outputType: ERR_OUTPUT_INVALID,
};

/**
 * Resolve one direction of a resource's contract to a bound validator.
 *
 * The declaration is layered instance-manifest → nearest along `extends` (see
 * `effectiveContractField` — nearest wins, contracts never merge), then compiled.
 *
 * A NAMED reference (`inputType: RequestShape`, or a `!ref` to a type) is
 * compiled by name so it keeps the CEL `rules:` registered alongside it, which a
 * plain schema copy would drop. Everything else is compiled from the resolved
 * schema — inline `{kind, schema}` and raw forms carry no rules, and resolving
 * first is what lets a `{ $ref: "telo://Self/X" }` contract compile at all
 * (`resolveTypeSchema` follows it through the kernel's registry, which AJV
 * cannot).
 *
 * The resolved schema is stripped of `x-telo-stream` properties first: a live
 * `Stream` in a declared slot is not data to be traversed, the same defect as
 * `stripCompiledValues` walking a live instance in a ref slot. Streams travel in
 * both directions (an encoder kind marks `input` on its `inputType` and requires
 * it), so the skip is not one-directional.
 *
 * WHICH declaration applies is decided here, at create time — that is a fact
 * about the manifest. COMPILING it is deferred to first dispatch and memoized: a
 * contract may reference a named `telo#Type` whose `Telo.JsonSchema` resource
 * initializes later in the same multi-pass loop, and resolving it eagerly would
 * make every contract-declaring kind depend on type-registration order. Nothing
 * can dispatch before the loop finishes, so first-use is always late enough.
 */
/** True when a type field names a registered `telo#Type` — a bare name, or the
 *  resolved reference a `!ref` normalizes to. Only these carry CEL `rules:`,
 *  so only these are worth compiling by name rather than from their schema. */
function isNamedTypeReference(declared: unknown): boolean {
  return typeof declared === "string" || isResolvedReference(declared);
}

export function resolveBoundContract(
  direction: ContractDirection,
  manifest: ResourceManifest,
  definition: ResourceDefinition | undefined,
  resolveDef: DefResolver,
  factory: ContractValidatorFactory,
  /**
   * Resolves a DECLARATION-derived slot — `x-telo-schema-projection-from`, to the
   * shape the referenced declaration projects to, and `x-telo-value-schema-from`,
   * to every type its location names.
   *
   * The kernel resolves it for the same reason the analyzer does, and it must be
   * the SAME resolution: a projected contract enforced statically and not at
   * dispatch is a contract with a hole exactly where a value is computed rather
   * than written — `telo check` rejects a misspelled column in a literal and the
   * identical key arriving from a CEL expression reaches the database. Omitted
   * only by callers with no scope to resolve against, where the annotated node
   * stays as it was.
   */
  projections?: ProjectionScope,
): BoundContract | undefined {
  const own = (manifest as unknown as Record<string, unknown>)[direction];
  const declared =
    own !== undefined && own !== null
      ? own
      : effectiveContractField(definition, resolveDef, direction);
  if (declared === undefined || declared === null) return undefined;

  let compiled: { validate(value: unknown): void } | undefined;
  let paths: string[][] | undefined;
  let scalars: DeclaredScalarPath[] | undefined;
  let sensitive: string[][] | undefined;
  /** The stripped schema, when it reaches a slot of a type with members. */
  let members: Record<string, any> | undefined;
  let spanAttributes: SpanAttributePath[] | undefined;
  let idempotentContract: IdempotentContract | undefined;
  let shaped: { schema: Record<string, any>; projected: Record<string, any> } | undefined;

  const shape = (): { schema: Record<string, any>; projected: Record<string, any> } => {
    if (shaped !== undefined) return shaped;
    const schema = factory.schemaOf(declared);
    if (!schema) {
      // A declared contract that resolves to nothing is a manifest fault — a
      // named type that never registered — and it MUST NOT degrade to
      // "unvalidated". Silently disabling enforcement is the failure mode
      // nobody notices: every later call passes because nothing is checking.
      throw new InvokeError(
        ERR_CONTRACT_UNRESOLVABLE,
        `declared \`${direction}\` could not be resolved to a schema: ${describeDeclaration(declared)}. ` +
          `The type is not registered, so the contract cannot be enforced.`,
      );
    }
    let projected = schema;
    if (projections) {
      const failures: ProjectionFailure[] = [];
      projected = resolveSchemaProjections(
        schema,
        manifest as unknown as Record<string, any>,
        projections,
        failures,
      ) as Record<string, any>;
      if (failures.length > 0) {
        // A slot that opted into a projection and got none is a DEFECT, not a
        // default: leaving it means the contract silently reopens to the slot's
        // own schema, which for a projected slot constrains nothing — the exact
        // reopening this mechanism exists to prevent. The analyzer reports the
        // same set, but only for the entry's own modules, so a dependency's
        // consumer slot would otherwise be unreported at BOTH ends. Same rule as
        // `ERR_CONTRACT_UNRESOLVABLE` above, for the same reason.
        throw new InvokeError(
          ERR_SCHEMA_PROJECTION_UNRESOLVED,
          `declared \`${direction}\` could not be projected: ` +
            failures.map(describeProjectionFailure).join(" ") +
            ` The slot declares 'x-telo-schema-projection-from', so leaving it unresolved ` +
            `would enforce nothing where it promises a declared shape.`,
        );
      }
    }
    if (projections) {
      // A node held to a type the declaration names (`x-telo-value-schema-from`)
      // — resolved against the LIVE declarations, so a reference `telo check`
      // could not follow (a library's resource input) is typed here.
      projected = resolveContractValueSchemas(
        projected,
        manifest as unknown as Record<string, any>,
        { scope: projections, typeSchemaOf: (value) => factory.schemaOf(value) },
      ) as Record<string, any>;
    }
    shaped = { schema, projected };
    return shaped;
  };

  const resolve = (): { validate(value: unknown): void } => {
    if (compiled !== undefined) return compiled;
    const { schema, projected } = shape();
    const stripped = withLiveValuesSkipped(projected, factory.resolveRef);
    paths = defaultBearingPaths(stripped, factory.resolveRef);
    members = reachesMembersSlot(stripped, factory.resolveRef) ? stripped : undefined;
    scalars = declaredScalarPaths(stripped, factory.resolveRef);
    // Both marks are read before live values are stripped: a shape stripped of one loses
    // its own fields, marks included, to those written beside its `$ref`. Neither walk
    // enters a live value.
    sensitive = sensitivePaths(projected, factory.resolveRef);
    // Refused rather than skipped: a mark the runtime cannot read is a span
    // attribute an author expects and a trace will never carry. `telo check`
    // runs this same walk over the same contract, but reports only for the
    // entry's own modules, so a dependency's contract is refused here.
    const marks = spanAttributePaths(projected, factory.resolveRef);
    if (marks.problems.length > 0) {
      throw new InvokeError(
        ERR_SPAN_ATTRIBUTE_INVALID,
        `declared \`${direction}\` carries an unreadable 'x-telo-span-attribute': ` +
          marks.problems.map(describeSpanAttributeProblem).join("; ") +
          ".",
        {
          problems: marks.problems.map(({ code, path, message }) => ({ code, path, message })),
        },
      );
    }
    spanAttributes = marks.attributes;
    // Compile by NAME whenever the declaration is one, so the type's CEL
    // `rules:` are composed in — including when a stream had to be stripped, in
    // which case the stream-bearing properties are dropped from the schema the
    // named validator sees rather than the reference being abandoned.
    // A named type compiles BY NAME so its CEL `rules:` compose in — but only
    // while the schema is untouched. Stripping a stream or resolving a
    // projection both produce a different schema, so both take the
    // rules-preserving path rather than the bare name.
    compiled = !isNamedTypeReference(declared)
      ? factory(stripped)
      : stripped === schema
        ? factory(declared)
        : factory.withRules(nameOf(declared), stripped);
    return compiled;
  };

  /** The marks as the repeat check reads them: a shape some configuration
   *  varies holds none, whatever the running one says. */
  const marksIn = (declared: unknown): IdempotentContract => {
    const named = nameOf(declared) ?? (declared as { $ref?: unknown }).$ref;
    if (typeof named === "string" && factory.varies(named)) return { inputs: [], whole: false };
    return idempotentContractOf(shape().projected, (ref) => (factory.varies(ref) ? undefined : factory.resolveRef(ref)));
  };

  return {
    direction,
    validate: (value: unknown) => resolve().validate(value),
    placesAskingFor: (pointer: string) => placesAskingFor(shape().projected, pointer, factory.resolveRef),
    defaultPaths: () => {
      resolve();
      return paths ?? [];
    },
    scalarPaths: () => {
      resolve();
      return scalars ?? [];
    },
    sensitivePaths: () => {
      resolve();
      return sensitive ?? [];
    },
    buildMembers: (value: unknown) => {
      resolve();
      if (!members) return { value, redacted: [], refusals: [] };
      const built = copyPlainContainers(value);
      return { value: built, ...buildMembersValues(built, members, factory.accepts, factory.resolveRef) };
    },
    payloadView: (value: unknown, censor: string) => {
      resolve();
      if (!members) return value;
      const built = copyPlainContainers(value);
      const { refusals } = buildMembersValues(built, members, factory.accepts, factory.resolveRef);
      return refusals.reduce((view, entry) => writeAtPointer(view, entry.pointer, censor), built);
    },
    spanAttributes: () => {
      resolve();
      return spanAttributes ?? [];
    },
    idempotentContract: () => (idempotentContract ??= marksIn(declared)),
    walkGuide: () => ({
      schema: shape().projected,
      resolveRef: (ref: string) => factory.resolveRef(ref),
    }),
    resolveProjections: () => {
      if (!projections) return;
      const schema = factory.schemaOf(declared);
      if (schema && carriesProjection(schema)) shape();
    },
  };
}

/** True when a schema writes `x-telo-schema-projection-from` anywhere. */
function carriesProjection(node: unknown, seen = new Set<object>()): boolean {
  if (!node || typeof node !== "object" || seen.has(node)) return false;
  seen.add(node);
  if (Array.isArray(node)) return node.some((item) => carriesProjection(item, seen));
  return Object.entries(node).some(
    ([key, value]) => key === "x-telo-schema-projection-from" || carriesProjection(value, seen),
  );
}

/** The key a named contract's rules were registered under — the same key its
 *  schema resolves through. */
const nameOf = (declared: unknown): string | undefined => typeReferenceKey(declared);

const describeDeclaration = (declared: unknown): string =>
  typeof declared === "string" ? `'${declared}'` : JSON.stringify(declared);

/**
 * A copy of `value` deep along exactly the paths a default can be written to and
 * shared everywhere else.
 *
 * A flat shallow copy would not do: AJV's `useDefaults` writes at every level it
 * finds a default, so a nested default would mutate the structure the caller
 * still holds. Bounded by the schema's defaults rather than by the size of the
 * payload — a contract declaring no defaults copies one level and nothing more.
 */
export function copyForDefaults(value: unknown, paths: readonly string[][]): unknown {
  if (!value || typeof value !== "object") return value;
  let out = shallowCopy(value);
  for (const path of paths) {
    // The leaf is what gets written; every CONTAINER above it is what must not
    // be shared. An `[]` segment fans out: the default lands in each element, so
    // the array and every element on the path have to be copied too — bailing
    // there would leave `rows[0]` shared and let a fill mutate the caller's data.
    out = copyAlong(out, path.slice(0, -1));
  }
  return out;
}

const shallowCopy = (value: object): any =>
  Array.isArray(value) ? [...value] : { ...(value as Record<string, unknown>) };

function copyAlong(node: unknown, segments: readonly string[]): unknown {
  if (!node || typeof node !== "object") return node;
  if (segments.length === 0) return node;
  const [head, ...rest] = segments;

  if (head === "[]") {
    if (!Array.isArray(node)) return node;
    return node.map((item) =>
      item && typeof item === "object" ? copyAlong(shallowCopy(item), rest) : item,
    );
  }

  const container = node as Record<string, unknown>;
  const child = container[head!];
  if (!child || typeof child !== "object") return node;
  container[head!] = copyAlong(shallowCopy(child), rest);
  return node;
}

/**
 * Raise a contract violation as a structured {@link InvokeError}.
 *
 * Structured rather than a plain error because the run engine assigns
 * `INTERNAL_ERROR` to anything that is not an `InvokeError` — a contract
 * violation would then reach a `catch` block indistinguishable from a crash, and
 * an author could neither match it nor rethrow it faithfully. These are ambient
 * kernel codes: catchable by name, and never counted against a kind's own
 * `throws:` union.
 *
 * The message names the target, the direction, and the offending detail, because
 * a caller several steps away otherwise cannot tell which boundary rejected the
 * value or which side supplied it; `data.issues` says where in the value each
 * refusal is, in the value-issue vocabulary, never quoting the value.
 */
export function contractViolation(
  direction: ContractDirection,
  describeTarget: () => string,
  cause: unknown,
  askingFor: (pointer: string) => string[],
): Error {
  // A type's CEL `rules:` raise the author's OWN code — that is the whole point
  // of declaring one, and the legacy type module documents rule codes as catchable.
  // Only a structural schema failure is the ambient contract violation.
  //
  // Re-raised as a STRUCTURED error carrying that code: the rule itself throws a
  // `RuntimeError`, which has a code but not the marker a catch block matches
  // on, so it used to reach `catch` as the generic plain-failure code — the
  // documented behaviour never actually worked. Wrapping preserves the code and
  // makes it match.
  const ruleCode = ruleViolationCode(cause);
  if (ruleCode) {
    return new InvokeError(ruleCode, (cause as Error).message, undefined, { cause });
  }

  const side = direction === "inputType" ? "inputs" : "result";
  const detail = cause instanceof Error ? cause.message : String(cause);
  // The input the refusal is about, for the dispatch exit to locate.
  const issues = (cause as { issues?: unknown } | null)?.issues;
  const first = Array.isArray(issues) ? (issues[0] as { pointer?: unknown; missingProperty?: unknown } | undefined) : undefined;
  const inputPointer = direction === "inputType" && typeof first?.pointer === "string" ? first.pointer : undefined;
  const asked =
    typeof first?.pointer === "string" && typeof first.missingProperty === "string"
      ? askedForSentence(first.missingProperty, askingFor(first.pointer))
      : undefined;
  return new InvokeError(
    CONTRACT_ERROR[direction],
    `${describeTarget()}: ${side} do not satisfy the declared ${direction}: ${detail}${asked ? `. ${asked}` : ""}`,
    schemaRefusalData(cause),
    { cause, ...(inputPointer !== undefined ? { inputPointer } : {}) },
  );
}

/** `root` with `value` written at a JSON Pointer of plain containers, the root itself
 *  replaced at `/`. Writes into `root`, which the caller owns. */
function writeAtPointer(root: unknown, pointer: string, value: unknown): unknown {
  const segments = pointer
    .split("/")
    .slice(1)
    .filter((segment) => segment !== "")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
  if (segments.length === 0) return value;
  let node = root as Record<string, unknown>;
  for (const segment of segments.slice(0, -1)) {
    const next = node?.[segment];
    if (typeof next !== "object" || next === null) return root;
    node = next as Record<string, unknown>;
  }
  node[segments[segments.length - 1]!] = value;
  return root;
}

/**
 * A value of a type with members that does not build at a contract boundary, raised as
 * the direction's ambient code — never as the type's own, which would widen what every
 * dispatch can throw — with each value's entry (pointer, the type's code, the reason)
 * in its data and its text. The value itself is never quoted.
 */
export function membersContractViolation(
  direction: ContractDirection,
  describeTarget: () => string,
  refusals: readonly MembersRefusalEntry[],
): InvokeError {
  const side = direction === "inputType" ? "inputs" : "result";
  return new InvokeError(
    CONTRACT_ERROR[direction],
    `${describeTarget()}: ${side} do not satisfy the declared ${direction}: ` +
      refusals.map((entry) => `${entry.pointer}: ${membersEntryText(entry)}`).join("; "),
    { issues: membersIssues(refusals) },
  );
}

/** Codes the validator itself raises for a STRUCTURAL failure. Anything else
 *  carrying a code came from a declared rule and belongs to its author. */
const STRUCTURAL_VALIDATION_CODES = new Set([
  "ERR_RESOURCE_SCHEMA_VALIDATION_FAILED",
  "ERR_TYPE_NOT_FOUND",
]);

function ruleViolationCode(cause: unknown): string | undefined {
  const code = (cause as { code?: unknown } | null)?.code;
  if (typeof code !== "string" || code.length === 0) return undefined;
  return STRUCTURAL_VALIDATION_CODES.has(code) ? undefined : code;
}

const boundInputs = new WeakMap<object, BoundContract>();

/** Record the input contract bound to `instance` — what a scope it opens reads
 *  its opening inputs by. First record wins, as for every per-instance fact. */
export function recordBoundInput(instance: object, input: BoundContract): void {
  if (!boundInputs.has(instance)) boundInputs.set(instance, input);
}

/** The input contract bound to `instance`, when it has one. */
export function boundInputOf(instance: unknown): BoundContract | undefined {
  return instance && typeof instance === "object" ? boundInputs.get(instance) : undefined;
}

const boundOutputs = new WeakMap<object, BoundContract>();

/** Record the output contract bound to `instance` — what a walk of its returned
 *  value is guided by. First record wins. */
export function recordBoundOutput(instance: object, output: BoundContract): void {
  if (!boundOutputs.has(instance)) boundOutputs.set(instance, output);
}

/** The output contract bound to `instance`, when it has one. */
export function boundOutputOf(instance: unknown): BoundContract | undefined {
  return instance && typeof instance === "object" ? boundOutputs.get(instance) : undefined;
}

export interface ContractBinding {
  input?: BoundContract;
  output?: BoundContract;
  /** Names the resource in a violation message — the target, so a caller several
   *  steps away can tell which boundary rejected the value. */
  describeTarget(): string;
  /** Set for a kind whose calls are written into the attempt they run under. */
  attempted?: AttemptedCall;
}

/**
 * Bind `invoke()`, `provide()` and `run()`'s input side in place.
 *
 * `provide()` takes no caller arguments, so it has no input side, but it returns
 * a value against a declared `outputType` and that result is validated exactly as
 * an invocable's is — same path, same stream skip, same ambient error code.
 * `run()` takes no caller arguments either: it receives the input contract
 * applied to `{}` after its dispatch context, and has no result to validate.
 */
export function bindContract(instance: ResourceInstance, binding: ContractBinding): void {
  const { input, output, describeTarget, attempted } = binding;
  if (!input && !output && !attempted) return;

  // Values of a type with members a call produced arrive as text or an object of
  // members and are built here, in both directions, as at creation; one that does not
  // build is the direction's ambient violation, the type's entry carried. A built one
  // joins no redaction set: every observability writer censors it by the value rule.
  // Where a side's schema leads past the engine's stack nothing was judged, so the
  // value is not said to be wrong.
  const judged = (contract: BoundContract, handed: () => unknown): unknown => {
    const { direction } = contract;
    return orNestingExceeded(describeTarget, direction === "inputType" ? "its inputs" : "its result", () => {
      const { value, refusals } = contract.buildMembers(handed());
      if (refusals.length > 0) throw membersContractViolation(direction, describeTarget, refusals);
      try {
        contract.validate(value);
      } catch (error) {
        throw isValidationOverflow(error) ? error : contractViolation(direction, describeTarget, error, contract.placesAskingFor);
      }
      return value;
    });
  };

  if (typeof instance.invoke === "function") {
    const original = instance.invoke.bind(instance) as (
      inputs: any,
      ...rest: unknown[]
    ) => Promise<unknown>;
    // EVERY argument is forwarded, not just `inputs`. `invoke(inputs, ctx)`
    // carries the InvokeContext — cancellation, tracing — as its second
    // parameter, and a wrapper that takes only `inputs` silently drops it: a
    // detached body would then never see its cancellation token and a lease
    // holding across it would never be released. The contract only concerns the
    // first argument; the rest belong to the caller and the callee.
    instance.invoke = async (inputs: any, ...rest: unknown[]) => {
      let effective = inputs;
      if (input) {
        // Copied only so the validator's default-fill cannot mutate what the
        // caller still holds. Making the value READABLE to a JSON Schema
        // validator regardless of representation is the validator's own concern
        // and is applied there (`bigint-schema-view.ts`).
        //
        // Deliberately NOT normalized on this side. Normalization states what a
        // value IS to whoever reads it next, and on the way in that reader is a
        // controller written in the host language — a declared `integer` reaching
        // one as an int64 is a change to the authoring surface of every module,
        // not a repair to a lie. On the way OUT the reader is CEL, which already
        // types the declaration as `int`, so there the declaration and the value
        // genuinely disagree. The asymmetry is the point: a controller still sees
        // whatever the call site produced and must accept both, which is what
        // `bigint-schema-view.ts` documents. Where the resource evaluates CEL over
        // these inputs, its context reads them normalized (`withTypedInputs`).
        effective = judged(input, () => copyForDefaults(inputs, input.defaultPaths()));
      }
      const produced = attempted
        ? await invokeUnderAttempt(attempted, effective, rest[0] as InvokeContext | undefined, (ctx) => original(effective, ctx, ...rest.slice(1)))
        : await original(effective, ...rest);
      if (output) {
        const result = judged(output, () => produced);
        // AFTER validation, not before: the validator fills declared defaults,
        // and a default written as a plain YAML number is exactly the leaf that
        // has to come out normalized too. Validation itself is indifferent to
        // which representation arrives (`bigint-schema-view.ts`), so ordering
        // costs nothing there.
        return normalizeDeclaredScalars(result, output.scalarPaths());
      }
      return produced;
    };
  }

  // A run is the contract applied to the empty call, handed over after the
  // dispatch context. Not async: `run()` may return an effect chain, which an
  // async wrapper would unwrap.
  if ((input || attempted) && typeof instance.run === "function") {
    const original = instance.run.bind(instance) as (...args: unknown[]) => unknown;
    instance.run = ((invokeCtx?: unknown, ...rest: unknown[]) => {
      let effective: unknown;
      if (input) {
        effective = judged(input, () => ({}));
      }
      const run = (ctx: unknown) => (input ? original(ctx, effective) : original(ctx, ...rest));
      return attempted ? runUnderAttempt(attempted, effective, invokeCtx as InvokeContext | undefined, run) : run(invokeCtx);
    }) as typeof instance.run;
  }

  if (output && typeof instance.provide === "function") {
    const original = instance.provide.bind(instance) as (...args: unknown[]) => Promise<unknown>;
    instance.provide = async (...args: unknown[]) => {
      const produced = await original(...args);
      const result = judged(output, () => produced);
      return normalizeDeclaredScalars(result, output.scalarPaths());
    };
  }
}

