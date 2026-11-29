/**
 * THE EVALUATION ENVIRONMENT — the one reader of `kind: Telo.CelEnvironment`
 * and of the `x-telo-eval` value naming one.
 *
 * A field marked `x-telo-eval: { mode: delegated, environment: <Alias>.<Name> }`
 * hands its CEL to an evaluator outside the kernel. The document says what that
 * evaluator supplies: the versioned libraries of the function catalog it binds,
 * and the bindings (`context`) it puts in scope at every site delegated to it.
 * It registers an environment under `<Module>.<Name>` and declares no kind, so
 * nothing instantiates or references it; it is exported through
 * `exports.resources`, as a named shape is.
 *
 * Browser-safe: no Node built-ins.
 */
import { catalogFunctionSupply, catalogKnownLibraries, type CatalogLibraryEntry } from "@telorun/cel";
import type { ResourceManifest } from "@telorun/sdk";
import { CEL_EVAL_MODES } from "./eval-mode.js";
import { declaredDocument } from "./referenced-shape.js";

export const CEL_ENVIRONMENT_KIND = "Telo.CelEnvironment";

/** The roots the kernel binds that an environment may not declare, and that no
 *  delegated site reads — `variables` aside, which the kernel writes in. */
export const KERNEL_ROOTS: readonly string[] = [
  "variables",
  "secrets",
  "resources",
  "ports",
  "request",
  "inputs",
  "steps",
  "self",
  "module",
];

/** True when `doc` declares an evaluation environment. */
export function isCelEnvironmentDoc(doc: { kind?: unknown } | undefined): boolean {
  return doc?.kind === CEL_ENVIRONMENT_KIND;
}

/** What an evaluator outside the kernel supplies. */
export interface CelEnvironmentShape {
  /** `<Module>.<Name>`. */
  readonly name: string;
  /** The catalog libraries it binds, each at a version. */
  readonly libraries: Readonly<Record<string, number>>;
  /** The bindings it puts in scope, by name, each a schema document of its own. */
  readonly context: Readonly<Record<string, Record<string, any>>>;
}

const isPlainObject = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Read an environment document's parts; malformed ones read as absent, the
 *  built-in schema being what refuses them. */
export function readCelEnvironment(doc: ResourceManifest, name: string): CelEnvironmentShape {
  const { libraries, context } = doc as unknown as { libraries?: unknown; context?: unknown };
  const bindings: Record<string, Record<string, any>> = {};
  const properties = isPlainObject(context) ? context.properties : undefined;
  if (isPlainObject(properties)) {
    for (const [binding, schema] of Object.entries(properties)) {
      if (isPlainObject(schema) && !KERNEL_ROOTS.includes(binding)) bindings[binding] = declaredDocument(schema);
    }
  }
  return {
    name,
    libraries: isPlainObject(libraries)
      ? (Object.fromEntries(Object.entries(libraries).filter(([, version]) => typeof version === "number")) as Record<string, number>)
      : {},
    context: bindings,
  };
}

/** `node` with the environment its `x-telo-eval` names mapped through `map` — a
 *  copy, or `node` itself where it names none or `map` answers nothing. */
export function withEvalEnvironment(
  node: Record<string, unknown>,
  map: (environment: string) => string | undefined,
): Record<string, unknown> {
  const value = node["x-telo-eval"];
  if (!isPlainObject(value) || typeof value.environment !== "string") return node;
  const environment = map(value.environment);
  return environment === undefined || environment === value.environment
    ? node
    : { ...node, "x-telo-eval": { ...value, environment } };
}

const CODE = "EVAL_ENVIRONMENT_INVALID";

/**
 * Why a written `x-telo-eval` is refused: a value that is no mode or no
 * `{ mode: delegated, environment }` (`SCHEMA_VIOLATION`), and an environment
 * that names none or stands beside another mode (`EVAL_ENVIRONMENT_INVALID`).
 * `environmentRefusal` answers a written name in the scope of the module
 * writing it.
 */
export function evalAnnotationProblem(
  value: unknown,
  where: string,
  environmentRefusal: (name: string) => string | undefined,
): { code: "SCHEMA_VIOLATION" | typeof CODE; message: string } | undefined {
  const plain = CEL_EVAL_MODES.filter((mode) => mode !== "delegated");
  if (!isPlainObject(value)) {
    if (plain.includes(value as never)) return undefined;
    return {
      code: "SCHEMA_VIOLATION",
      message:
        `'${where}' must be ${plain.map((mode) => `'${mode}'`).join(", ")} or ` +
        `'{ mode: delegated, environment: <Alias>.<Name> }'.`,
    };
  }
  const { mode, environment, ...rest } = value;
  const extra = Object.keys(rest);
  if (!CEL_EVAL_MODES.includes(mode) || typeof environment !== "string" || extra.length > 0) {
    return {
      code: "SCHEMA_VIOLATION",
      message:
        `'${where}' written as an object is '{ mode: delegated, environment: <Alias>.<Name> }'` +
        `${extra.length > 0 ? ` and holds no '${extra[0]}'` : ""}; another mode is written as plain text.`,
    };
  }
  if (mode !== "delegated") {
    return {
      code: CODE,
      message:
        `'${where}' names the environment '${environment}' beside the mode '${mode}', which the kernel ` +
        `evaluates or never evaluates itself. An environment is named only beside 'mode: delegated'.`,
    };
  }
  const refusal = environmentRefusal(environment);
  return refusal === undefined
    ? undefined
    : { code: CODE, message: `'${where}' names the environment '${environment}', and ${refusal}.` };
}

/**
 * Why the environment `environment` does not supply the catalog function
 * `name`, or undefined where it does — a function no library holds is always
 * supplied. Names the library, and the version when the environment supplies
 * an earlier one.
 */
export function unsuppliedFunctionReason(
  name: string,
  environment: CelEnvironmentShape,
  entries?: readonly CatalogLibraryEntry[],
): string | undefined {
  const supply = catalogFunctionSupply(name, environment.libraries, ...(entries ? [entries] : []));
  if (supply.supplied) return undefined;
  const known = catalogKnownLibraries(...(entries ? [entries] : []));
  const versioned =
    supply.suppliedVersion !== undefined || (known.find((library) => library.name === supply.library)?.versions.length ?? 1) > 1;
  if (supply.suppliedVersion !== undefined) {
    return (
      `\`${name}\` belongs to the \`${supply.library}\` library from version ${supply.joinedAt}, and ` +
      `\`${environment.name}\` supplies version ${supply.suppliedVersion}`
    );
  }
  return (
    `\`${name}\` belongs to the \`${supply.library}\` library` +
    `${versioned ? ` from version ${supply.joinedAt}` : ""}, which \`${environment.name}\` does not supply`
  );
}
