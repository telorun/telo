import {
  admitsAbsence,
  type ApplicationPortDeclaration,
  type ApplicationUsageRequirements,
  type ArgBinding,
  type InputRequirement,
  type DefResolver,
  describeArgBinding,
  type NeedEnvironmentEntry,
  type NeedTypeShape,
  effectiveAuthorSchema,
  inputValueTypeName,
  isGeneratedSecretType,
  isValidationOverflow,
  readApplicationArguments,
  readApplicationPorts,
  SECRET_SEED_HOST_VALUE,
  renderApplicationUsage,
  residualEntrySchema,
  withLiveValuesSkipped,
  membersSlotOf,
  decodePlainLiterals,
  quoteKind,
  schemaNestingExceededMessage,
  schemaNestingExceededSentence,
  unfinishedValidationOf,
  VALIDATION_UNFINISHED,
  type KindSpelling,
} from "@telorun/analyzer";
import type {
  ResourceContext,
  ResourceDefinition,
  ResourceManifest,
  TypeRule,
} from "@telorun/sdk";
import { RuntimeError } from "@telorun/sdk";
import { parseApplicationArguments } from "./application-arguments.js";
import { refuseInPlaceCycleModuleInputs } from "./controllers/resource-definition/in-place-cycle-guard.js";
import { create as createJsonSchemaType } from "./controllers/type/json-schema-controller.js";
import { decodeHostValue, hostPathMismatches, hostPathMismatchText } from "./host-paths.js";
import {
  acceptsBy,
  copyPlainContainers,
  membersEntryText,
  membersRefusalEntry,
  settleMembersValue,
} from "./members-values.js";
import { needRefusalError } from "./need-refusals.js";
import { SchemaValidator } from "./schema-validator.js";
import { publicUrlsAwaitingPorts, withDerivedPublicUrls } from "./public-urls.js";
import { withStateDirectories } from "./durable-directories.js";
import { generatedSecretAnswers, generatedValueProblem } from "./generated-secrets.js";
import {
  type ApplicationInputResolver,
  type UnresolvedApplicationInput,
  UnresolvedInputsError,
  unresolvedInputsOf,
} from "./unresolved-inputs.js";
import { resolveTypeFieldSchema } from "./type-field-schema.js";

type EntryType = "string" | "integer" | "number" | "boolean" | "object" | "array";

interface EnvEntry {
  env?: string;
  type: EntryType;
  items?: { type?: EntryType };
  default?: unknown;
  [key: string]: unknown;
}

export interface EnvResolutionResult {
  variables: Record<string, unknown>;
  secrets: Record<string, unknown>;
  ports: Record<string, number>;
  /** The decoded fields of each need reaching the root unsupplied, by need path
   *  (`Orders.databaseAccess`); `null` for an optional need with nothing set.
   *  Present when the caller asked for the needs to be read. */
  needs?: Map<string, Record<string, unknown> | null>;
  /** Set when the command line asked for `--help`: the application's usage,
   *  answered INSTEAD of resolving anything — nothing else in the result is
   *  populated, and the caller runs nothing. */
  help?: string;
}

/** What the command line supplied for one block, and how each entry is spelled
 *  there — for the value's source in a message. */
interface ArgumentChannel {
  values: Record<string, string | boolean | string[]>;
  bindings: Map<string, ArgBinding>;
}

/**
 * Values supplied for this application's declared inputs by whoever started it —
 * a parent application running it as a resource — keyed by DECLARATION name, not
 * by the environment variable the declaration binds.
 *
 * A supplied value replaces the env read for that name and is validated against
 * the same residual schema, so the child stays the authority on what it accepts.
 * A supplied name the application does not declare is an error rather than a
 * silent no-op: it is either a typo or a stale caller, and both read as "the
 * value I passed was ignored" at the far end.
 */
export interface ApplicationInputs {
  variables?: Record<string, unknown>;
  secrets?: Record<string, unknown>;
  ports?: Record<string, number>;
  /** The fields of each of the application's own `needs:`, by need name. A need
   *  supplied here is answered before the environment and the host values. */
  needs?: Record<string, Record<string, unknown>>;
  /** Who supplied these values, for a refusal naming where one came from. */
  suppliedBy?: string;
  /** Set when the application runs as a resource of another: the resource's kind
   *  and name, the parent application's name and the `source:` as the resource
   *  writes it. Such an application never asks for an input, and refuses one
   *  with no value naming the instance. */
  child?: { kind: string; name: string; parent?: string; source?: string };
}

/** Where a value supplied by name came from, when the supplier did not say. */
const UNNAMED_SUPPLIER = "whoever started this application";

/** Who supplied an application's inputs by name, as a refusal names it. */
export function inputSupplier(inputs: ApplicationInputs | undefined): string {
  return inputs?.suppliedBy ?? UNNAMED_SUPPLIER;
}

/** The singular a refusal names an input of `block` by. */
const INPUT_NOUN: Record<UnresolvedApplicationInput["block"], string> = {
  variables: "variable",
  secrets: "secret",
  ports: "port",
  needs: "need",
  host: "host value",
};

/**
 * A child application's refusal for inputs that have no value, extended with
 * the instance that runs it and the two ways to repair it: supply the input
 * under the instance, or declare it on the root, which asks. Any other failure,
 * and a refusal that does not lack values, is returned as it is.
 */
export function childInputRefusal(
  error: unknown,
  child: NonNullable<ApplicationInputs["child"]>,
): unknown {
  const unresolved = unresolvedInputsOf(error);
  if (!unresolved || !(error instanceof RuntimeError)) return error;
  const parent = child.parent ? `Telo.Application/${child.parent}` : "the root application";
  const lines = unresolved.map(
    (input) =>
      `${child.kind}/${child.name}: ${INPUT_NOUN[input.block]} '${input.name}' of ${child.source ?? "the child application"} has no value: ` +
      `supply it under ${child.name}'s ${input.block}:, or declare it on ${parent} and pass it through, which asks for it`,
  );
  return new RuntimeError(error.code, `${error.message}\n${lines.map((line) => `  - ${line}`).join("\n")}`);
}

/** The application's own needs a value was supplied for by name. Only a root
 *  need can be: one a library declares is supplied at its import. */
export function suppliedNeedEntries<T extends NeedEnvironmentEntry>(
  entries: readonly T[],
  inputs: ApplicationInputs | undefined,
): Set<T> {
  const supplied = inputs?.needs;
  if (!supplied) return new Set();
  return new Set(
    entries.filter(
      (entry) => !entry.via && entry.path.length === 1 && Object.hasOwn(supplied, entry.need.name),
    ),
  );
}

/**
 * Which inputs the configuration an application starts in demands. An input
 * nothing supplies is refused only where `required` says the configuration
 * requires it; one it does not require is left out, and a need of it is bound to
 * nothing. A supplied value is read and validated either way. `usage` is what
 * `--help` reports requiredness from.
 */
export interface InputDemand {
  required(block: InputRequirement["block"], name: string): boolean;
  usage(): ApplicationUsageRequirements;
}

/** Everything a root Application's inputs are read from besides the
 *  environment. */
export interface ApplicationInputSources {
  demand: InputDemand;
  inputs?: ApplicationInputs;
  argv?: readonly string[];
  needs?: NeedEnvironmentRequest;
  /** Resolve only these `variables:` / `secrets:` entries and these needs (by
   *  need path, `.`-joined) — the dimensions a load reads before it expands its
   *  documents. Ports are read with the rest unless a need is asked for (an
   *  address need is answered from a port); the command line is still read
   *  against every binding. */
  only?: {
    readonly variables: ReadonlySet<string>;
    readonly secrets: ReadonlySet<string>;
    readonly needs?: ReadonlySet<string>;
  };
  /** Binds and holds a socket for a port supplied `0`, resolving to the number
   *  the OS assigned — which the port resolves to from then on, so nothing reads
   *  `0`. Without it a `0` is resolved as it is. */
  assignPort?(port: ApplicationPortDeclaration): Promise<number>;
  /** Called once every `0` port of a round has its number, or the assignment failed: what `assignPort` kept open to keep numbers apart is let go. */
  releaseFreePorts?(): Promise<void>;
  /** Whether a socket is already bound to `number` on the port's transport. Set
   *  only for a root a person can be asked about: a port whose value is its
   *  `default:` and is in use reaches the resolver as a refused input. Advisory —
   *  the server's own bind stays the refusal. */
  portInUse?(port: ApplicationPortDeclaration, number: number): Promise<boolean>;
}

/** Residual schema every supplied port value is validated against. Ports are
 *  implicitly integers in the IANA range, `0` asking the OS for a free one;
 *  `protocol`, `transport` and `exposure` carry no validation. */
const PORT_RESIDUAL_SCHEMA: Record<string, unknown> = {
  type: "integer",
  minimum: 0,
  maximum: 65535,
};

/** Where an answer a host gave stands in a message, beside `environment
 *  variable X` and `argument --x`. */
const ANSWER_SOURCE = "the answer";

/**
 * Populate the root Application's `variables` / `secrets` / `ports` namespaces
 * from the host — the command line through each entry's `arg:` binding, the
 * environment through its `env:` binding — and read the needs reaching it.
 *
 * For each entry the first source that has a value wins: a value supplied by
 * name (`inputs`), then the command line, then the environment, then
 * `default:`. The raw text is coerced per `entry.type`, validated against the
 * entry's residual schema, and every failure — including every command-line
 * token nothing declares — aggregates into a single
 * `ERR_MANIFEST_VALIDATION_FAILED` error so all problems surface before any
 * controller initializes. `--help` on the command line resolves nothing and
 * returns the usage instead. Argument grammar: `kernel/specs/application-arguments.md`.
 *
 * This must run BEFORE any Telo.Import controller initializes — imports may
 * pass `${{ variables.X }}` as their `variables:` inputs, so the root scope
 * has to be populated by the time the import controller evaluates those
 * expressions.
 */
export function resolveApplicationEnv(
  manifest: Record<string, any>,
  env: Record<string, string | undefined>,
  validator: SchemaValidator,
  demand: InputDemand,
  inputs?: ApplicationInputs,
  argv: readonly string[] = [],
  needs?: NeedEnvironmentRequest,
): EnvResolutionResult {
  refuseInPlaceCycleModuleInputs(manifest as ResourceManifest);
  const reading = readApplicationInputs(manifest, env, validator, { demand, inputs, argv, needs }, new Map(), new Map());
  const refusal = refusalOf(reading);
  if (refusal) throw refusal;
  return reading.result;
}

/**
 * {@link resolveApplicationEnv} with the fifth source: when every failure is a
 * value nothing supplied, the missing entries are handed to `resolver`, its
 * answers read as the environment's text would be, and the inputs read again —
 * asking only for what is still missing or whose answer was refused — until
 * they resolve or the resolver declines, which raises the missing-values
 * refusal. Any other failure is raised at once, without asking.
 */
export async function resolveApplicationInputs(
  manifest: Record<string, any>,
  env: Record<string, string | undefined>,
  validator: SchemaValidator,
  sources: ApplicationInputSources,
  resolver?: ApplicationInputResolver,
): Promise<EnvResolutionResult> {
  // An entry recursing in place is one no value can be validated against.
  refuseInPlaceCycleModuleInputs(manifest as ResourceManifest);
  const answers = new Map<string, string>();
  const assigned = new Map<string, number>();
  // Only a resolver can be asked about a busy default, so only then is one probed.
  const busy = resolver ? await portsInUse(manifest, env, sources) : new Set<string>();
  for (;;) {
    const reading = readApplicationInputs(manifest, env, validator, sources, answers, assigned, busy);
    const refusal = refusalOf(reading);
    // Assigned once every input reads clean, then read again with the numbers,
    // so what is derived from a port (a public URL) reads the assigned one.
    const unassigned =
      !refusal && sources.assignPort
        ? readApplicationPorts(manifest).filter((port) => reading.result.ports[port.name] === 0)
        : [];
    if (unassigned.length > 0) {
      try {
        for (const port of unassigned) assigned.set(port.name, await sources.assignPort!(port));
      } finally {
        await sources.releaseFreePorts?.();
      }
      continue;
    }
    if (!refusal) return reading.result;
    const unresolved = unresolvedInputsOf(refusal);
    if (!resolver || !unresolved) throw refusal;
    const given = await resolver(unresolved);
    const unanswered = unresolved.filter((input) => !given?.has(input.id));
    if (unanswered.length > 0) {
      // A busy default left unanswered is declined: the default stands, and the
      // server's own bind is the refusal. Anything else unanswered is the refusal.
      const declined = unanswered.filter((input) => input.block === "ports" && busy.has(input.name));
      if (declined.length < unanswered.length) throw refusal;
      for (const input of declined) busy.delete(input.name);
    }
    for (const input of unresolved) if (given?.has(input.id)) answers.set(input.id, given.get(input.id)!);
  }
}

/** The ports whose value would be their `default:` and whose default is in use. */
async function portsInUse(
  manifest: Record<string, any>,
  env: Record<string, string | undefined>,
  sources: ApplicationInputSources,
): Promise<Set<string>> {
  const busy = new Set<string>();
  if (!sources.portInUse) return busy;
  const declared = readApplicationArguments(manifest);
  const parsed = parseApplicationArguments(declared.bindings, sources.argv ?? []);
  for (const port of readApplicationPorts(manifest)) {
    if (sources.inputs?.ports && Object.hasOwn(sources.inputs.ports, port.name)) continue;
    const bound = declared.bindings.some((b) => b.block === "ports" && b.name === port.name);
    if (bound && Object.hasOwn(parsed.values.ports, port.name)) continue;
    if (port.env && env[port.env] !== undefined && env[port.env] !== null) continue;
    if (typeof port.default !== "number" || port.default < 1) continue;
    if (await sources.portInUse(port, port.default)) busy.add(port.name);
  }
  return busy;
}

/** The needs a root reads from the environment, and the type each is of. */
export interface NeedEnvironmentRequest {
  entries: readonly NeedEnvironmentEntry[];
  shapeOf(entry: NeedEnvironmentEntry): NeedTypeShape | undefined;
  /** Names a need type's module in a refusal. */
  kindNames: KindSpelling;
}

/** A need the environment cannot fulfil: nothing set for a required one
 *  (`ERR_NEED_UNMET`), some fields set and a required one not
 *  (`ERR_NEED_PARTIALLY_SUPPLIED`), or a generated need's value its parameters
 *  refuse (`ERR_NEED_VALUE_INVALID`). */
interface NeedEnvironmentRefusal {
  code: "ERR_NEED_UNMET" | "ERR_NEED_PARTIALLY_SUPPLIED" | "ERR_NEED_VALUE_INVALID";
  message: string;
  entry: NeedEnvironmentEntry;
  /** The required fields still without a value — what a host is asked for. */
  missing: UnresolvedApplicationInput[];
}

/** One reading of every input, with what it could not resolve. */
interface InputReading {
  result: EnvResolutionResult;
  /** Every failure, in reading order, as the refusal lists it. */
  lines: string[];
  /** A failure that is not a missing value — nothing is asked then. */
  invalid: boolean;
  /** The `variables:` / `secrets:` / `ports:` entries with no value. */
  missing: UnresolvedApplicationInput[];
  needRefusals: NeedEnvironmentRefusal[];
}

/** How a reading records what it found wrong. */
interface Findings {
  answers: ReadonlyMap<string, string>;
  /** A failure no answer can repair. */
  fail(line: string): void;
  /** An entry with no value, or whose answer was refused (`input.refusal`). */
  miss(line: string, input: UnresolvedApplicationInput): void;
}

function readApplicationInputs(
  manifest: Record<string, any>,
  env: Record<string, string | undefined>,
  validator: SchemaValidator,
  sources: ApplicationInputSources,
  answers: ReadonlyMap<string, string>,
  assigned: ReadonlyMap<string, number>,
  busy: ReadonlySet<string> = new Set(),
): InputReading {
  const reading: InputReading = {
    result: { variables: {}, secrets: {}, ports: {} },
    lines: [],
    invalid: false,
    missing: [],
    needRefusals: [],
  };
  const findings: Findings = {
    answers,
    fail(line) {
      reading.lines.push(line);
      reading.invalid = true;
    },
    miss(line, input) {
      reading.lines.push(line);
      reading.missing.push(input);
    },
  };
  const declaredArguments = readApplicationArguments(manifest);
  for (const issue of declaredArguments.issues) findings.fail(issue.message);
  const parsed = parseApplicationArguments(declaredArguments.bindings, sources.argv ?? []);
  if (parsed.help && reading.lines.length === 0) {
    reading.result.help = renderApplicationUsage(manifest, sources.demand.usage());
    return reading;
  }
  for (const error of parsed.errors) findings.fail(error);
  const channel = (block: "variables" | "ports"): ArgumentChannel => ({
    values: parsed.values[block],
    bindings: new Map(
      declaredArguments.bindings.filter((b) => b.block === block).map((b) => [b.name, b]),
    ),
  });

  reportUndeclaredInputs(manifest, sources.inputs, findings);
  const { inputs, needs, only, demand } = sources;
  const variables = resolveBlock(
    "variables",
    selected(manifest.variables, only?.variables),
    env,
    validator,
    findings,
    (name) => demand.required("variables", name),
    inputs?.variables,
    channel("variables"),
  );
  const secrets = resolveBlock(
    "secrets",
    selected(manifest.secrets, only?.secrets),
    env,
    validator,
    findings,
    (name) => demand.required("secrets", name),
    inputs?.secrets,
  );
  const onlyNeeds = only?.needs;
  const ports =
    only && !onlyNeeds?.size
      ? {}
      : resolvePorts(
          readApplicationPorts(manifest),
          env,
          validator,
          findings,
          (name) => demand.required("ports", name),
          inputs?.ports,
          channel("ports"),
          assigned,
          busy,
        );
  reading.result = { variables, secrets, ports };
  if (needs && (!only || onlyNeeds?.size)) {
    // A need supplied by name is answered by that supply alone. Of the rest, a
    // `Telo.PublicUrl` nothing else supplies is answered from the host's
    // templates, a `Telo.DurableDirectory` from the host's state directory, and
    // a generated key or password from the host's secret seed, each read as if
    // its env name held the derived value; an address whose port has no value
    // yet waits for it rather than being asked.
    const request: NeedEnvironmentRequest = onlyNeeds
      ? { ...needs, entries: needs.entries.filter((entry) => onlyNeeds.has(entry.path.join("."))) }
      : needs;
    const supplied = suppliedNeedEntries(request.entries, inputs);
    const unsupplied = request.entries.filter((entry) => !supplied.has(entry));
    const seedAnswer = answers.get(seedInputId());
    const seeded =
      seedAnswer !== undefined && !isSetIn(env, SECRET_SEED_HOST_VALUE)
        ? { ...env, [SECRET_SEED_HOST_VALUE]: seedAnswer }
        : env;
    const generated = generatedSecretAnswers(unsupplied, seeded, request.shapeOf);
    const derived = {
      ...withStateDirectories(unsupplied, withDerivedPublicUrls(unsupplied, seeded, ports)),
      ...Object.fromEntries(generated),
    };
    const awaiting = publicUrlsAwaitingPorts(unsupplied, env, ports);
    reading.result.needs = resolveNeedEnvironment(
      request,
      derived,
      validator,
      findings,
      reading,
      awaiting,
      supplied,
      (path) => demand.required("needs", path),
      new Set(generated.keys()),
      inputs?.child,
    );
    for (const entry of supplied) {
      const value = resolveSuppliedNeed(entry, request, inputs!, validator, findings, reading);
      if (value) reading.result.needs.set(entry.path.join("."), value);
    }
  }
  return reading;
}

/** The entries of a `variables:` / `secrets:` block `names` selects, or the
 *  whole block when nothing selects. */
function selected(block: unknown, names: ReadonlySet<string> | undefined): unknown {
  if (!names || !block || typeof block !== "object" || Array.isArray(block)) return block ?? {};
  return Object.fromEntries(Object.entries(block as Record<string, unknown>).filter(([name]) => names.has(name)));
}

/**
 * The refusal a reading amounts to, or `undefined` when everything resolved.
 * One that only lacks values carries those entries (`UnresolvedInputsError`),
 * under the code it always had: a need refused alone keeps the need's,
 * anything else is `ERR_MANIFEST_VALIDATION_FAILED`, listing the needs' too.
 */
function refusalOf(reading: InputReading): RuntimeError | undefined {
  const { lines, needRefusals } = reading;
  if (lines.length === 0 && needRefusals.length === 0) return undefined;
  const askable = !reading.invalid && needRefusals.every((refusal) => refusal.missing.length > 0);
  const unresolved = askable
    ? distinctInputs([...reading.missing, ...needRefusals.flatMap((refusal) => refusal.missing)])
    : undefined;
  if (lines.length === 0) {
    return needRefusalError(
      needRefusals.map((refusal) => ({
        runtimeCode: refusal.code,
        message: refusal.message,
        filePath: refusal.entry.filePath,
        path: `needs.${refusal.entry.need.name}`,
      })),
      [],
      unresolved,
    );
  }
  const message =
    `Application input validation failed:\n` +
    [...lines, ...needRefusals.map((refusal) => `${refusal.message} (${refusal.code})`)]
      .map((line) => `  - ${line}`)
      .join("\n");
  return unresolved
    ? new UnresolvedInputsError("ERR_MANIFEST_VALIDATION_FAILED", message, unresolved)
    : new RuntimeError("ERR_MANIFEST_VALIDATION_FAILED", message);
}

/**
 * Read every need reaching the root unsupplied from the one environment name of
 * each of its fields — an answer standing in for a name the environment leaves
 * unset — and decode each value against the field's schema as a root
 * variable's is. A value that does not decode joins the application's
 * `ERR_MANIFEST_VALIDATION_FAILED`, naming the variable and, for a sensitive
 * field, never the value. A need in `awaiting` is left for a later reading.
 * A need with nothing set is `null` when it is optional or `required` says the
 * configuration does not require it.
 */
function resolveNeedEnvironment(
  request: NeedEnvironmentRequest,
  environment: Record<string, string | undefined>,
  validator: SchemaValidator,
  findings: Findings,
  reading: InputReading,
  awaiting: ReadonlySet<NeedEnvironmentEntry>,
  supplied: ReadonlySet<NeedEnvironmentEntry>,
  demanded: (path: string) => boolean,
  /** The env names the host's secret seed answered, whose values need no check. */
  derivedSecrets: ReadonlySet<string>,
  child: ApplicationInputs["child"],
): Map<string, Record<string, unknown> | null> {
  const values = new Map<string, Record<string, unknown> | null>();
  for (const entry of request.entries) {
    if (awaiting.has(entry) || supplied.has(entry)) continue;
    const path = entry.path.join(".");
    const shape = request.shapeOf(entry);
    const fields = Object.entries(entry.fields ?? {});
    const inputOf = (name: string, field: { env: string; sensitive: boolean }, refusal?: string) =>
      needFieldInput(path, name, field, shape?.fields[name] ?? {}, refusal);
    // An answer is read only where the environment holds nothing.
    const answered = new Set<string>();
    const env: Record<string, string | undefined> = { ...environment };
    for (const [name, field] of fields) {
      const answer = findings.answers.get(inputOf(name, field).id);
      if (answer === undefined || isSetIn(env, field.env)) continue;
      env[field.env] = answer;
      answered.add(field.env);
    }
    const subject =
      `Need '${path}' (type ${quoteKind(entry.need.type ?? entry.need.kind, request.kindNames, entry.need.kind)}, declared by module ` +
      `'${entry.moduleName}')`;
    const set = fields.filter(([, field]) => isSetIn(env, field.env));
    if (set.length === 0) {
      if (entry.need.optional || !demanded(path)) {
        values.set(path, null);
        continue;
      }
      const required = fields.filter(([, field]) => field.required);
      const optional = fields.filter(([, field]) => !field.required).map(([, field]) => field.env);
      if (isGeneratedSecretType(entry.need.type)) {
        reading.needRefusals.push(generatedNeedUnmet(entry, subject, required.map(([, field]) => field.env), child));
        continue;
      }
      reading.needRefusals.push({
        code: "ERR_NEED_UNMET",
        entry,
        missing: required.map(([name, field]) => inputOf(name, field)),
        message:
          `${subject} is required and nothing supplies it. Set ` +
          `${required.length > 0 ? required.map(([, field]) => field.env).join(", ") : "its environment variables"}` +
          `${optional.length > 0 ? ` (optional: ${optional.join(", ")})` : ""}` +
          (entry.via
            ? `, supply it at the import that reaches it ('needs: { ${entry.need.name}: … }'), ` +
              `or mark it 'optional: true'.`
            : `, or mark it 'optional: true'.`),
      });
      continue;
    }
    const missing = fields.filter(([, field]) => field.required && !isSetIn(env, field.env));
    if (missing.length > 0) {
      reading.needRefusals.push({
        code: "ERR_NEED_PARTIALLY_SUPPLIED",
        entry,
        missing: missing.map(([name, field]) => inputOf(name, field)),
        message:
          `${subject} is set in the environment only in part: ` +
          `${set.map(([, field]) => field.env).join(", ")} ${set.length === 1 ? "is" : "are"} set, ` +
          `and the required ${missing.map(([, field]) => field.env).join(", ")} ` +
          `${missing.length === 1 ? "is" : "are"} not. Set every required one, or none.`,
      });
      continue;
    }
    const decoded: Record<string, unknown> = {};
    for (const [name, field] of set) {
      const schema = shape?.fields[name] ?? {};
      const label = `needs ${path}.${name}`;
      const fromAnswer = answered.has(field.env);
      const source = fromAnswer ? ANSWER_SOURCE : `environment variable ${field.env}`;
      const report = (line: string) =>
        fromAnswer ? findings.miss(line, inputOf(name, field, line)) : findings.fail(line);
      try {
        const coerced = coerce(env[field.env] as string, fieldEntryType(schema), source, field.sensitive);
        const value = decodeFromOutside(coerced, schema, validator);
        const refused = membersEnvRefusal(value, schema, validator);
        if (refused) {
          report(`${label}: ${source}: ${refused}`);
          continue;
        }
        const validation = validateResidual(value, schema, validator);
        if (validation) {
          report(`${label}: ${source}: ${validation}`);
          continue;
        }
        decoded[name] = value;
      } catch (e) {
        report(`${label}: ${(e as Error).message}`);
      }
    }
    const invalid = generatedValueProblem(
      entry.need.type,
      shape,
      entry.need.parameters,
      Object.fromEntries(
        Object.entries(decoded).filter(([name]) => !derivedSecrets.has(entry.fields[name]!.env)),
      ),
      (name) => entry.fields[name]!.env,
    );
    if (invalid) {
      reading.needRefusals.push({ code: "ERR_NEED_VALUE_INVALID", entry, missing: [], message: `${subject}: ${invalid}.` });
      continue;
    }
    values.set(path, decoded);
  }
  return values;
}

/**
 * A generated key or password nothing supplies: never asked for — whoever runs
 * the application sets the host's secret seed, or the need's own env name. A
 * started application is never handed its parent's seed, so the instance
 * running it is named as what supplies the need.
 */
function generatedNeedUnmet(
  entry: NeedEnvironmentEntry,
  subject: string,
  envNames: readonly string[],
  child: ApplicationInputs["child"],
): NeedEnvironmentRefusal {
  const own = !entry.via && entry.path.length === 1;
  const message =
    child && own
      ? `${subject} is required and nothing supplies it: ${child.kind}/${child.name} runs this ` +
        `application, and a started application is never given its parent's ` +
        `${SECRET_SEED_HOST_VALUE}. Supply it on the instance ('needs: { ${entry.need.name}: … }' ` +
        `on ${child.name}), or mark it 'optional: true'.`
      : `${subject} is required and nothing supplies it. Set ${SECRET_SEED_HOST_VALUE}, or ` +
        `${envNames.join(", ")}` +
        (entry.via
          ? `, supply it at the import that reaches it ('needs: { ${entry.need.name}: … }'), or mark ` +
            `it 'optional: true'.`
          : `, or mark it 'optional: true'.`);
  // A child never asks.
  const missing = child && own ? [] : [seedInput()];
  return { code: "ERR_NEED_UNMET", entry, missing, message };
}

function seedInputId(): string {
  return `host ${SECRET_SEED_HOST_VALUE}`;
}

/** The one entry standing for every generated need's fields: the host's secret
 *  seed, which the person may have made for them. */
function seedInput(): UnresolvedApplicationInput {
  return {
    id: seedInputId(),
    block: "host",
    name: SECRET_SEED_HOST_VALUE,
    env: SECRET_SEED_HOST_VALUE,
    sensitive: true,
    type: "string",
    schema: { type: "string" },
    generable: true,
  };
}

function distinctInputs(inputs: UnresolvedApplicationInput[]): UnresolvedApplicationInput[] {
  const seen = new Set<string>();
  return inputs.filter((input) => !seen.has(input.id) && seen.add(input.id));
}

/**
 * Read one of the application's own needs from the fields supplied for it by
 * name. A supplied value is already a value, so each field is validated against
 * its schema but never coerced; a field the type does not declare, or a value
 * it refuses, joins the application's `ERR_MANIFEST_VALIDATION_FAILED`, and a
 * required field left out is `ERR_NEED_PARTIALLY_SUPPLIED`. Undefined when the
 * supply is refused.
 */
function resolveSuppliedNeed(
  entry: NeedEnvironmentEntry,
  request: NeedEnvironmentRequest,
  inputs: ApplicationInputs,
  validator: SchemaValidator,
  findings: Findings,
  reading: InputReading,
): Record<string, unknown> | undefined {
  const path = entry.path.join(".");
  const supplier = inputSupplier(inputs);
  const supply = inputs.needs![entry.need.name];
  const label = `needs ${path}`;
  if (!supply || typeof supply !== "object" || Array.isArray(supply)) {
    findings.fail(`${label}: the value ${supplier} supplied is not an object of the need type's fields`);
    return undefined;
  }
  const shape = request.shapeOf(entry);
  const fields = entry.fields ?? {};
  let refused = false;
  for (const name of Object.keys(supply)) {
    if (Object.hasOwn(fields, name)) continue;
    findings.fail(
      `${label}: field '${name}' is not declared by need type ${quoteKind(entry.need.type ?? entry.need.kind, request.kindNames, entry.need.kind)}` +
        ` (it declares: ${Object.keys(fields).join(", ") || "none"})`,
    );
    refused = true;
  }
  const missing = Object.entries(fields).filter(
    ([name, field]) => field.required && (supply[name] === undefined || supply[name] === null),
  );
  if (missing.length > 0) {
    const given = Object.keys(supply).filter((name) => supply[name] !== undefined && supply[name] !== null);
    reading.needRefusals.push({
      code: "ERR_NEED_PARTIALLY_SUPPLIED",
      entry,
      missing: [],
      message:
        `Need '${path}' (type ${quoteKind(entry.need.type ?? entry.need.kind, request.kindNames, entry.need.kind)}, declared by module ` +
        `'${entry.moduleName}') is supplied by name by ${supplier} only in part: ` +
        `${given.length > 0 ? `${given.join(", ")} ${given.length === 1 ? "is" : "are"} given, and ` : ""}` +
        `the required ${missing.map(([name]) => name).join(", ")} ` +
        `${missing.length === 1 ? "is" : "are"} not. Supply every required field.`,
    });
    return undefined;
  }
  const decoded: Record<string, unknown> = {};
  for (const name of Object.keys(fields)) {
    if (supply[name] === undefined || supply[name] === null) continue;
    const schema = shape?.fields[name] ?? {};
    const source = `the value ${supplier} supplied`;
    const value = decodeSupplied(supply[name], schema, validator);
    // None of these quotes the value, so a sensitive field is never printed.
    const problem =
      membersEnvRefusal(value, schema, validator) ?? validateResidual(value, schema, validator);
    if (problem) {
      findings.fail(`${label}.${name}: ${source}: ${problem}`);
      refused = true;
      continue;
    }
    decoded[name] = value;
  }
  if (refused) return undefined;
  const invalid = generatedValueProblem(
    entry.need.type,
    shape,
    entry.need.parameters,
    decoded,
    (name) => `the '${name}' ${supplier} supplied`,
  );
  if (invalid) {
    reading.needRefusals.push({
      code: "ERR_NEED_VALUE_INVALID",
      entry,
      missing: [],
      message:
        `Need '${path}' (type ${quoteKind(entry.need.type ?? entry.need.kind, request.kindNames, entry.need.kind)}, declared by module ` +
        `'${entry.moduleName}'): ${invalid}.`,
    });
    return undefined;
  }
  return decoded;
}

function isSetIn(env: Record<string, string | undefined>, name: string): boolean {
  return env[name] !== undefined && env[name] !== null;
}

function needFieldInput(
  path: string,
  name: string,
  field: { env: string; sensitive: boolean },
  schema: Record<string, unknown>,
  refusal: string | undefined,
): UnresolvedApplicationInput {
  return {
    id: `needs ${path}.${name}`,
    block: "needs",
    name: `${path}.${name}`,
    env: field.env,
    sensitive: field.sensitive,
    type: inputValueTypeName("needs", schema),
    schema,
    ...describedBy(schema),
    ...(refusal !== undefined ? { refusal } : {}),
  };
}

/** The `title` / `description` an entry carries, for whoever is asked for it. */
function describedBy(entry: Record<string, unknown>): { title?: string; description?: string } {
  return {
    ...(typeof entry.title === "string" ? { title: entry.title } : {}),
    ...(typeof entry.description === "string" ? { description: entry.description } : {}),
  };
}

/** How a field's environment text is read: by the JSON type its schema
 *  declares (the first besides `null`), text when it declares none. */
function fieldEntryType(schema: Record<string, unknown>): EntryType {
  const declared = Array.isArray(schema.type)
    ? (schema.type as unknown[]).find((t) => t !== "null")
    : schema.type;
  return ENTRY_TYPES.has(declared as EntryType) ? (declared as EntryType) : "string";
}

const ENTRY_TYPES = new Set<EntryType>(["string", "integer", "number", "boolean", "object", "array"]);

/**
 * Collect the host env-var *names* the root Application binds — the `env:` key
 * of every `variables` / `secrets` / `ports` entry. This is the denied set for
 * the controller `process.env` guardrail (see `host-env.ts`): a controller must
 * read these through `ctx.env` / the declared binding, never the raw env var.
 */
export function collectDeclaredEnvKeys(manifest: Record<string, any>): string[] {
  const keys: string[] = [];
  for (const block of [manifest.variables, manifest.secrets]) {
    if (!block || typeof block !== "object" || Array.isArray(block)) continue;
    for (const entry of Object.values(block as Record<string, { env?: unknown }>)) {
      if (entry && typeof entry === "object" && typeof entry.env === "string") {
        keys.push(entry.env);
      }
    }
  }
  for (const port of readApplicationPorts(manifest)) if (port.env) keys.push(port.env);
  return keys;
}

/** Says, where the warm pass could not compile `place` of the declaration `label` names,
 *  that it nests past the engine's stack. Any other failure is the analysis's or the
 *  runtime's to report. */
function reportUnwarmed(validator: SchemaValidator, label: string, place: string, error: unknown): void {
  if (!isValidationOverflow(error)) return;
  validator.logger.warn(schemaNestingExceededMessage(label, place, VALIDATION_UNFINISHED), {
    "telo.diagnostic.code": "ERR_SCHEMA_NESTING_EXCEEDED",
  });
}

const declarationLabel = (m: Record<string, any>): string => `${m.kind}/${m.metadata?.name ?? "<unnamed>"}`;

/**
 * Build-time cache warm: compile — but do NOT validate — the residual schema
 * for every `variables` / `secrets` / `ports` entry the runtime
 * `resolveApplicationEnv` would, so each standalone validator lands in the
 * on-disk `__validators` cache. Schema *compilation* is value-independent, so
 * this needs none of the host env vars / secrets `resolveApplicationEnv`
 * requires — it can run during `telo install`. At run time on a read-only
 * session rootfs `resolveApplicationEnv` then hits the cache instead of
 * recompiling and failing to persist (ENOENT / EROFS).
 *
 * Mirrors `resolveApplicationEnv` exactly: same `residualEntrySchema` per
 * variable/secret and the same `PORT_RESIDUAL_SCHEMA`, so the cache keys
 * match byte-for-byte. A broken schema surfaces through the normal
 * analysis/runtime path, not here; one nesting past the engine is logged.
 */
export function precompileApplicationEnvSchemas(
  manifest: Record<string, any>,
  validator: SchemaValidator,
): void {
  const compile = (schema: Record<string, unknown>, place: string): void => {
    try {
      validator.compile(schema as any);
    } catch (error) {
      reportUnwarmed(validator, declarationLabel(manifest), place, error);
    }
  };
  for (const name of ["variables", "secrets"] as const) {
    const block = manifest[name];
    if (!block || typeof block !== "object" || Array.isArray(block)) continue;
    for (const [key, entry] of Object.entries(block as Record<string, EnvEntry>)) {
      if (!entry || typeof entry !== "object") continue;
      compile(residualEntrySchema(entry as Record<string, unknown>), `'${name}.${key}'`);
    }
  }
  if (readApplicationPorts(manifest).length > 0) compile(PORT_RESIDUAL_SCHEMA, "'ports'");
}

/**
 * Register every `Telo.JsonSchema` resource's resolved schema into `validator`,
 * ahead of the contract warm below.
 *
 * A contract declared as `{kind: Telo.JsonSchema, schema: {$ref: "telo:m/X"}}`
 * — what a module sharing one set of shapes writes — is compiled at runtime from
 * the schema registered under that id, reached by following the alias. With no
 * types registered the warm follows it to the `$ref` wrapper itself, AJV refuses
 * the unresolvable reference, and the entry is silently not baked while the
 * runtime goes on compiling something else: a guaranteed miss for exactly the
 * modules that declare their shapes once and reference them.
 *
 * Runs the REAL type controller rather than re-deriving registration here. The
 * three names a type registers under, the canonical `telo:` id and the `extends`
 * merge are its rules; a second implementation would drift into baking schemas
 * under keys the runtime never asks for — the failure this whole pass exists to
 * remove. The loop mirrors the kernel's multi-pass init (`create` returns null
 * while a parent type is unregistered) and stops as soon as a pass registers
 * nothing new, so an unresolvable parent ends it instead of spinning.
 *
 * The deprecated legacy JSON Schema kind is not warmed: it is a module kind with its
 * own controller, and reaching for this one would be assuming the two stayed
 * identical.
 */
export async function precompileTypeSchemas(
  manifests: Array<Record<string, any>>,
  validator: SchemaValidator,
): Promise<void> {
  const ctx = {
    lookupSchema: (name: string) => validator.getSchema(name),
    registerSchema: (name: string, schema: object) => validator.addSchema(name, schema),
    // This validator only bakes compiled schemas; nothing evaluates a rule
    // through it, so the rules resolve no module call.
    registerTypeRules: (name: string, rules: TypeRule[]) =>
      validator.addTypeRules(name, rules, new Set()),
  } as unknown as ResourceContext;

  let pending = manifests.filter(
    (m) =>
      m?.kind === "Telo.JsonSchema" &&
      m.schema &&
      typeof m.metadata?.name === "string" &&
      typeof m.metadata?.module === "string",
  );
  while (pending.length > 0) {
    const deferred: Array<Record<string, any>> = [];
    for (const m of pending) {
      try {
        if ((await createJsonSchemaType(m as unknown as ResourceManifest, ctx)) === null) {
          deferred.push(m);
        }
      } catch (error) {
        reportUnwarmed(validator, declarationLabel(m), "its schema", error);
      }
    }
    if (deferred.length === pending.length) break;
    pending = deferred;
  }
}

/**
 * Build-time cache warm for resource-config validators. The runtime
 * `_createInstance` compiles the declaring `Telo.Definition`'s `schema` to
 * validate every resource's config, then validates inputs/outputs against
 * `inputType` / `outputType`. The analyze-only warm pass stops before
 * instantiation, so without this those validators are absent from the
 * `__validators` cache and the runtime recompiles (and, on a read-only image,
 * fails to persist) them on every boot.
 *
 * Compiling each definition's `schema` (plus any inline `inputType` /
 * `outputType` object schemas) here writes them into the same content-addressed
 * cache the runtime reads, keyed identically because the same schema object is
 * fed to the same `validator.compile`. Every kind is bakeable now that the
 * manifest is the sole config contract — a controller can no longer supply a
 * schema the warm cannot see. A broken schema surfaces through analysis /
 * runtime, not here; one nesting past the engine is logged.
 *
 * `resolverFor` bakes the INHERITANCE-RESOLVED schema too. A `base:`-less
 * `extends` child is validated at runtime against `merge(parent, own)` — a
 * different object than its raw `schema:`, so a different cache key. Without
 * this the warm bakes a schema the runtime never asks for and every inheriting
 * kind misses on every boot, recompiling (and, on a read-only image, failing to
 * persist) forever. Both forms are compiled — the raw one still backs
 * definitions that don't inherit.
 *
 * It is a factory, not a single resolver, because `extends` aliases are scoped
 * to the DECLARING module — a store kind reads against that library's import
 * map, `Self.Host` against its own name. A global resolver silently fails to
 * resolve those, yielding the un-merged schema and reintroducing the very miss
 * this exists to prevent.
 */
export function precompileDefinitionSchemas(
  manifests: Array<Record<string, any>>,
  validator: SchemaValidator,
  resolverFor?: (def: Record<string, any>) => DefResolver,
): void {
  const compile = (m: Record<string, any>, place: string, schemaOf: () => unknown): void => {
    try {
      const schema = schemaOf();
      if (schema && typeof schema === "object") validator.compile(schema as any);
    } catch (error) {
      reportUnwarmed(validator, declarationLabel(m), place, error);
    }
  };
  const lookup = (name: string) => validator.getSchema(name);
  // A contract validator is compiled from the RESOLVED schema with its
  // `x-telo-stream` properties stripped, never from the declaration — see
  // `resolveBoundContract`. Baking the declaration instead bakes a validator for
  // `{kind, schema}`, which no dispatch asks for. A declaration that needs the
  // runtime type registry (a bare name, a `{kind, name}` ref) resolves to
  // nothing here — named types register when their resources initialize, long
  // after the warm — so it is skipped rather than baked wrong.
  const compileContract = (m: Record<string, any>, direction: "inputType" | "outputType"): void => {
    const declared = m?.[direction];
    if (declared === undefined || declared === null) return;
    compile(m, `its ${direction}`, () => {
      const schema = resolveTypeFieldSchema(declared, lookup);
      return schema && withLiveValuesSkipped(schema, (ref) => lookup(ref) as any);
    });
  };
  for (const m of manifests) {
    // A per-instance contract overrides the kind's, so a resource declaring its
    // own narrowing is what the runtime compiles for that instance.
    compileContract(m, "inputType");
    compileContract(m, "outputType");
    if (m?.kind !== "Telo.Definition") continue;
    compile(m, "its schema", () => m.schema);
    if (resolverFor && m.extends) {
      // The schema the runtime validates an instance against is the registry's
      // effective one; folding with `effectiveAuthorSchema`, its computation,
      // keeps the two cache keys identical.
      compile(m, "its schema with what it inherits", () => effectiveAuthorSchema(m as unknown as ResourceDefinition, resolverFor(m)));
    }
  }
}

/**
 * Populate the root Application's `ports` namespace. Mirrors `resolveBlock` but
 * fixes the value type to a port integer (0–65535): the host text — from the
 * command line, else `entry.env`, else an answer — is coerced as an integer and
 * validated against `PORT_RESIDUAL_SCHEMA`, falling back to `entry.default`
 * before an answer. A port resolving to `0` resolves to the number `assigned`
 * holds for it, when it holds one. Failures go to the shared findings so they
 * surface alongside variable/secret problems.
 */
function resolvePorts(
  ports: readonly ApplicationPortDeclaration[],
  env: Record<string, string | undefined>,
  validator: SchemaValidator,
  findings: Findings,
  required: (name: string) => boolean,
  supplied: Record<string, number> | undefined,
  args: ArgumentChannel,
  assigned: ReadonlyMap<string, number>,
  busy: ReadonlySet<string>,
): Record<string, number> {
  const out = readPorts(ports, env, validator, findings, required, supplied, args, busy);
  for (const [name, port] of assigned) if (out[name] === 0) out[name] = port;
  return out;
}

function readPorts(
  ports: readonly ApplicationPortDeclaration[],
  env: Record<string, string | undefined>,
  validator: SchemaValidator,
  findings: Findings,
  required: (name: string) => boolean,
  supplied: Record<string, number> | undefined,
  args: ArgumentChannel,
  busy: ReadonlySet<string> = new Set(),
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const port of ports) {
    const { name } = port;
    // What the host reads of the entry: its binding, description and transport.
    const entry = {
      ...(port.env ? { env: port.env } : {}),
      ...(port.description ? { description: port.description } : {}),
      transport: port.transport,
    };
    // A supplied value is already in the value domain — it came from a parent
    // manifest, not from host text — so it is validated but never coerced.
    if (supplied && Object.hasOwn(supplied, name)) {
      const validation = validateResidual(supplied[name], PORT_RESIDUAL_SCHEMA, validator);
      if (validation) findings.fail(`${name}: ${validation}`);
      else out[name] = supplied[name];
      continue;
    }
    const input = (refusal?: string) =>
      entryInput("ports", name, entry as Record<string, unknown>, PORT_RESIDUAL_SCHEMA, args, refusal);
    const host = hostText(name, entry, env, args);
    if (host === undefined && port.default === null) {
      findings.fail(
        `${name}: 'default: null' — a port never admits absence; every declared port is assigned ` +
          `wherever the application runs. Give it a port number, or leave 'default:' out to require one`,
      );
      continue;
    }
    if (host === undefined && port.default !== undefined && !busy.has(name)) {
      const validation = validateResidual(port.default, PORT_RESIDUAL_SCHEMA, validator);
      if (validation) findings.fail(`${name}: ${validation}`);
      else out[name] = port.default as number;
      continue;
    }
    const read = host ?? answerText(findings, input().id);
    if (read === undefined) {
      if (busy.has(name)) {
        const reason = `port ${port.default} is in use`;
        findings.miss(`${name}: ${reason}`, input(reason));
      } else if (required(name)) findings.miss(`${name}: ${describeMissing(name, entry, args)}`, input());
      continue;
    }
    const report = (line: string) => (read.answered ? findings.miss(line, input(line)) : findings.fail(line));

    let coerced: unknown;
    try {
      coerced = coerce(read.raw as string, "integer", read.source, false);
    } catch (e) {
      report(`${name}: ${(e as Error).message}`);
      continue;
    }

    const validation = validateResidual(coerced, PORT_RESIDUAL_SCHEMA, validator);
    if (validation) {
      report(`${name}: ${validation}`);
      continue;
    }

    out[name] = coerced as number;
  }
  return out;
}

function resolveBlock(
  blockName: "variables" | "secrets",
  block: Record<string, EnvEntry> | unknown,
  env: Record<string, string | undefined>,
  validator: SchemaValidator,
  findings: Findings,
  required: (name: string) => boolean,
  supplied?: Record<string, unknown>,
  args?: ArgumentChannel,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!block || typeof block !== "object" || Array.isArray(block)) {
    return out;
  }
  const isSecret = blockName === "secrets";
  for (const [name, entry] of Object.entries(block as Record<string, EnvEntry>)) {
    if (!entry || typeof entry !== "object") continue;
    const residual = residualEntrySchema(entry as Record<string, unknown>);
    // See the note in `resolvePorts`: a supplied value is a value, not text, so
    // it is validated against the same residual schema but never coerced.
    if (supplied && Object.hasOwn(supplied, name)) {
      // An input declaring `default: null` may be supplied as absent.
      if (supplied[name] === null && admitsAbsence(entry)) {
        out[name] = null;
        continue;
      }
      const value = decodeSupplied(supplied[name], residual, validator);
      const validation =
        membersEnvRefusal(value, residual, validator) ?? validateResidual(value, residual, validator);
      if (validation) findings.fail(`${name}: ${validation}`);
      else out[name] = value;
      continue;
    }
    const input = (refusal?: string) => entryInput(blockName, name, entry, residual, args, refusal);
    const host = hostText(name, entry, env, args);
    // `default: null` declares that the input may be absent: nothing supplied
    // is its absence, whatever its type.
    if (host === undefined && admitsAbsence(entry)) {
      out[name] = null;
      continue;
    }
    if (host === undefined && entry.default !== undefined) {
      // Decoded on a copy: the default is the manifest's own literal.
      const fallback = decodeFromOutside(structuredClone(entry.default), residual, validator);
      const validation =
        membersEnvRefusal(fallback, residual, validator) ??
        validateResidual(fallback, residual, validator) ??
        hostPathRefusal(fallback, residual, validator);
      if (validation) findings.fail(`${name}: ${validation}`);
      else out[name] = fallback;
      continue;
    }
    const read = host ?? answerText(findings, input().id);
    if (read === undefined) {
      // An input this configuration does not require is left out unrefused.
      if (required(name)) findings.miss(`${name}: ${describeMissing(name, entry, args)}`, input());
      continue;
    }
    const report = (line: string) => (read.answered ? findings.miss(line, input(line)) : findings.fail(line));

    let coerced: unknown;
    try {
      coerced = decodeFromOutside(coerceHostText(read, entry, isSecret), residual, validator);
    } catch (e) {
      report(`${name}: ${(e as Error).message}`);
      continue;
    }

    const refused = membersEnvRefusal(coerced, residual, validator);
    if (refused) {
      report(`${name}: ${read.source}: ${refused}`);
      continue;
    }
    const validation = validateResidual(coerced, residual, validator);
    if (validation) {
      report(`${name}: ${validation}`);
      continue;
    }
    const misplaced = hostPathRefusal(coerced, residual, validator);
    if (misplaced) {
      report(`${name}: ${read.source}: ${misplaced}`);
      continue;
    }

    out[name] = coerced;
  }
  return out;
}

/** Why a value's host path that exists is not the entry its declaration names
 *  (`entry: file | directory`), is a file of another media type than it declares
 *  (`mediaType`), lacks an entry its directory holds (`contains`), or cannot be
 *  read, or undefined. Never the value of a secret: a
 *  host path is a location, which the message names. */
function hostPathRefusal(
  value: unknown,
  residual: Record<string, unknown>,
  validator: SchemaValidator,
): string | undefined {
  const [mismatch] = hostPathMismatches(
    value,
    residual,
    (ref) => validator.getSchema(ref) as Record<string, any> | undefined,
  );
  if (!mismatch) return undefined;
  return hostPathMismatchText(mismatch);
}

/** A `variables:` / `secrets:` / `ports:` entry as a host is asked for it. */
function entryInput(
  block: "variables" | "secrets" | "ports",
  name: string,
  entry: Record<string, unknown>,
  schema: Record<string, unknown>,
  args: ArgumentChannel | undefined,
  refusal: string | undefined,
): UnresolvedApplicationInput {
  const binding = args?.bindings.get(name);
  return {
    id: `${block}.${name}`,
    block,
    name,
    ...(typeof entry.env === "string" ? { env: entry.env } : {}),
    ...(binding ? { arg: describeArgBinding(binding) } : {}),
    sensitive: block === "secrets",
    type: inputValueTypeName(block, entry),
    schema,
    ...describedBy(entry),
    ...(refusal !== undefined ? { refusal } : {}),
  };
}

/** The host text an entry receives and where it came from — the command line
 *  first, then the environment, and last an answer the host gave — or
 *  `undefined` when none supplies one. A boolean flag arrives already read; a
 *  repeated flag as its list of tokens. */
interface HostText {
  raw: string | boolean | string[];
  source: string;
  /** The text is an answer, so a refusal of it is asked again. */
  answered?: boolean;
}

function hostText(
  name: string,
  entry: { env?: string },
  env: Record<string, string | undefined>,
  args: ArgumentChannel | undefined,
): HostText | undefined {
  const binding = args?.bindings.get(name);
  if (binding && args && Object.hasOwn(args.values, name)) {
    return { raw: args.values[name]!, source: `argument ${describeArgBinding(binding)}` };
  }
  if (typeof entry.env === "string") {
    const raw = env[entry.env];
    if (raw !== undefined && raw !== null) {
      return { raw, source: `environment variable ${entry.env}` };
    }
  }
  return undefined;
}

function answerText(findings: Findings, id: string): HostText | undefined {
  const raw = findings.answers.get(id);
  return raw === undefined ? undefined : { raw, source: ANSWER_SOURCE, answered: true };
}

/** A command-line value is read per token — each element of a repeated flag by
 *  `items.type` — where an environment value (or an answer) of an array or
 *  object type is one JSON document. */
function coerceHostText(host: HostText, entry: EnvEntry, isSecret: boolean): unknown {
  if (typeof host.raw === "boolean") return host.raw;
  if (Array.isArray(host.raw)) {
    const itemType = (entry.items?.type ?? "string") as EntryType;
    return host.raw.map((token) => coerce(token, itemType, host.source, isSecret));
  }
  return coerce(host.raw, entry.type, host.source, isSecret);
}

function describeMissing(
  name: string,
  entry: { env?: string },
  args: ArgumentChannel | undefined,
): string {
  const binding = args?.bindings.get(name);
  const channels = [
    ...(binding ? [`argument ${describeArgBinding(binding)} was not given`] : []),
    ...(typeof entry.env === "string" ? [`environment variable ${entry.env} is not set`] : []),
  ];
  return `${channels.join(" and ")} (no default)`;
}

/**
 * Refuse every supplied name the application does not declare, before any of
 * them is resolved, so a caller sees the whole list at once rather than the
 * first one.
 *
 * The declared names are named back: a caller that misspelled one is looking at
 * the spelling it should have used, and a caller written against an older
 * version of the child sees what the child accepts now.
 */
function reportUndeclaredInputs(
  manifest: Record<string, any>,
  inputs: ApplicationInputs | undefined,
  findings: Findings,
): void {
  if (!inputs) return;
  for (const block of ["variables", "secrets", "ports", "needs"] as const) {
    const supplied = inputs[block];
    if (!supplied) continue;
    const declared = manifest[block];
    const names =
      block === "ports"
        ? readApplicationPorts(manifest).map((port) => port.name)
        : declared && typeof declared === "object" && !Array.isArray(declared)
          ? Object.keys(declared)
          : [];
    for (const name of Object.keys(supplied)) {
      if (names.includes(name)) continue;
      findings.fail(
        `${name}: this application declares no \`${block}\` entry by that name` +
          (names.length > 0 ? ` (it declares: ${names.join(", ")})` : ` (it declares none)`),
      );
    }
  }
}
/** An env value arrives from outside Telo, so every instance-typed slot in it is
 *  read from its plain encoding — the whole value (`x-telo-type: Telo.Timestamp`)
 *  or a field of a JSON-decoded one — and every host path in it is resolved
 *  against its anchor. Text the encoding refuses is left for validation to
 *  report. */
function decodeFromOutside(
  value: unknown,
  residual: Record<string, unknown>,
  validator: SchemaValidator,
): unknown {
  return decodeHostValue(
    value,
    residual as Record<string, any>,
    (ref) => validator.getSchema(ref) as Record<string, any> | undefined,
  );
}

/**
 * A value a parent supplied by name, each value-type leaf it holds as its plain
 * encoding built (`postgres://…` into a `Telo.Url`) on a copy, so the supplier's
 * own value is left as it is. Read like environment text, but never coerced and
 * never anchored: the supplier's value is a value, not text.
 */
function decodeSupplied(
  value: unknown,
  schema: Record<string, unknown>,
  validator: SchemaValidator,
): unknown {
  return decodePlainLiterals(
    copyPlainContainers(value),
    schema as Record<string, any>,
    (ref) => validator.getSchema(ref) as Record<string, any> | undefined,
  );
}

/**
 * Why a value arriving from outside at a slot of a type with members is not one — its text
 * not reading, or a member the slot's argument refuses — as the entry of the application's
 * refusal: the type's own `ERR_` code, then the reason, never the value. Undefined when
 * the slot is of no such type or the value is one.
 */
function membersEnvRefusal(
  value: unknown,
  schema: Record<string, unknown>,
  validator: SchemaValidator,
): string | undefined {
  const slot = membersSlotOf(schema);
  if (!slot) return undefined;
  const settled = settleMembersValue(schema as Record<string, any>, slot, value, acceptsBy(validator));
  if (!("reason" in settled)) return undefined;
  return membersEntryText(membersRefusalEntry(slot, "/", settled.reason));
}

/** Render a raw env value for inclusion in an error message. Secret values
 *  are masked so coercion / schema diagnostics don't leak secret material
 *  into logs (the env-var name and the failure reason still surface). */
function renderRawForError(raw: string, isSecret: boolean): string {
  return isSecret ? "<redacted>" : `"${raw}"`;
}

function coerce(
  raw: string,
  type: EntryType,
  source: string,
  isSecret: boolean,
): unknown {
  switch (type) {
    case "string":
      return raw;
    case "integer": {
      const trimmed = raw.trim();
      if (!/^-?\d+$/.test(trimmed)) {
        throw new Error(
          `${source}: value ${renderRawForError(raw, isSecret)} is not a valid integer`,
        );
      }
      return parseInt(trimmed, 10);
    }
    case "number": {
      const n = parseFloat(raw);
      if (Number.isNaN(n)) {
        throw new Error(
          `${source}: value ${renderRawForError(raw, isSecret)} is not a valid number`,
        );
      }
      return n;
    }
    case "boolean":
      if (raw === "true") return true;
      if (raw === "false") return false;
      throw new Error(
        `${source}: value ${renderRawForError(raw, isSecret)} is not a valid boolean (expected "true" or "false")`,
      );
    case "object": {
      const parsed = parseJson(raw, source, isSecret);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(
          `${source}: expected JSON object, got ${describeJsonType(parsed)}`,
        );
      }
      return parsed;
    }
    case "array": {
      const parsed = parseJson(raw, source, isSecret);
      if (!Array.isArray(parsed)) {
        throw new Error(
          `${source}: expected JSON array, got ${describeJsonType(parsed)}`,
        );
      }
      return parsed;
    }
  }
}

function parseJson(raw: string, source: string, isSecret: boolean): unknown {
  try {
    return JSON.parse(raw);
  } catch (e) {
    // Node's JSON.parse error embeds the offending character / position; for
    // secrets, swallow the parser detail and surface only the env var name.
    const detail = isSecret ? "value is not valid JSON" : (e as Error).message;
    throw new Error(`${source}: ${isSecret ? detail : `value is not valid JSON: ${detail}`}`);
  }
}

function describeJsonType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function validateResidual(
  value: unknown,
  residual: Record<string, unknown>,
  validator: SchemaValidator,
): string | null {
  try {
    validator.compile(residual as any).validate(value);
    return null;
  } catch (e) {
    const unfinished = unfinishedValidationOf(e);
    if (unfinished) return schemaNestingExceededSentence("the value", unfinished);
    const msg = e instanceof Error ? e.message : String(e);
    // Strip SchemaValidator's "Invalid value passed: <JSON>. Error: " prefix
    // so the JSON-stringified value (which can be secret material for entries
    // under `secrets:`) never reaches the caller. The split is anchored on
    // the literal ". Error: " delimiter — a `[^.]*` regex would have leaked
    // any value containing a dot (URLs, versions, paths).
    const sentinel = ". Error: ";
    const idx = msg.indexOf(sentinel);
    if (msg.startsWith("Invalid value passed:") && idx !== -1) {
      return msg.slice(idx + sentinel.length);
    }
    return msg;
  }
}
