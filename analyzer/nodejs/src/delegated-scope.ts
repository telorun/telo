/**
 * WHAT A DELEGATED SITE READS — the one builder of the bindings in scope where
 * an expression is handed to an evaluator outside the kernel.
 *
 * Its environment's `context` is the outermost region, the regions the kind
 * declares there add to it in the plain form of what they hold, `variables` and
 * the bindings of the loops an emitted item stands in are written into the
 * expression as literals, and every other root the kernel binds is withheld:
 * kernel state never leaves the kernel, whatever an environment declares.
 *
 * Browser-safe: no Node built-ins.
 */
import type { CelEnvironment } from "@telorun/cel";
import type { CelEnvironmentShape } from "./cel-environment-document.js";
import { KERNEL_ROOTS } from "./kernel-roots.js";
import { chainForwardIn } from "./cel-schema-node.js";
import { CONTEXT_WITHHELD } from "./context-withheld.js";
import { plainFormSchema, schemaOfPlainType, UNSPELLED_REFERENCE, unspelledValueType } from "./plain-form-schema.js";
import { inlineNamedShapes, type ExternalSchemaResolver } from "./schema-compat.js";
import { elementOfCollection } from "./validate-cel-context.js";

type Schema = Record<string, any>;

/** Every root the kernel binds, as the names a delegated scope marks itself. */
export const DELEGATED_WITHHELD_NAMES: ReadonlySet<string> = new Set(KERNEL_ROOTS);

/** How a message names an environment, known or not. */
const named = (environment: string | undefined) => (environment === undefined ? "outside the kernel" : `by '${environment}'`);

/** How a value written into a delegated expression is named, and what to read instead. */
interface Written {
  readonly what: string;
  readonly instead: string;
  /** Whether a reference slot is beneath what it writes: an instance has no literal. */
  readonly references: boolean;
}

const VARIABLE: Written = { what: "a variable", instead: "Declare another variable holding the text it needs", references: false };
const LOOP_BINDING: Written = { what: "a loop's binding", instead: "Read a member of it that holds data", references: true };

/** The names of the loop bindings a delegated context writes in, by the context. */
const loopBindingNames = new WeakMap<object, readonly string[]>();

/** The loop bindings {@link delegatedContext} put in `context`: each read of one is written into the expression as a literal. */
export function delegatedLoopBindings(context: unknown): readonly string[] {
  return context && typeof context === "object" ? (loopBindingNames.get(context) ?? []) : [];
}

/**
 * `context` — the site's own regions, resolved — as a delegated site of
 * `environment` reads it: `plain` the engine's reading with references intact,
 * or the expanded one members are placed by. `variables` is the kernel global's
 * schema of the declaring module, `loops` the record of each loop an emitted
 * item stands in by its binding's name, `shapeOf` a named shape by its id.
 */
export function delegatedContext(
  context: Schema,
  environment: { readonly name: string | undefined; readonly shape: CelEnvironmentShape | undefined },
  variables: Schema | undefined,
  shapeOf: ExternalSchemaResolver,
  loops?: Readonly<Record<string, Schema>>,
): Schema {
  const properties: Schema = {};
  for (const [name, schema] of Object.entries(environment.shape?.context ?? {})) {
    properties[name] = inlineNamedShapes(schema, shapeOf);
  }
  for (const [name, schema] of Object.entries((context.properties ?? {}) as Schema)) {
    if (DELEGATED_WITHHELD_NAMES.has(name)) continue;
    properties[name] = schema && typeof schema === "object" ? plainFormSchema(schema) : schema;
  }
  // A loop's binding is written in before the environment sees the expression, so it shadows a binding of the same name.
  const loopNames = Object.keys(loops ?? {}).filter((name) => !DELEGATED_WITHHELD_NAMES.has(name));
  for (const name of loopNames) properties[name] = delegatedNode(loops![name], environment.name, shapeOf, LOOP_BINDING);
  for (const name of KERNEL_ROOTS) {
    properties[name] = {
      [CONTEXT_WITHHELD]:
        `the expression is evaluated ${named(environment.name)}, and the kernel's own state never leaves it` +
        `. Read a value the field's bindings hold, or a variable`,
    };
  }
  properties.variables = delegatedVariables(variables, environment.name, shapeOf);
  const out = { ...context, properties };
  if (loopNames.length > 0) loopBindingNames.set(out, loopNames);
  return out;
}

/** `variables` as a delegated site reads it: each entry as its type, with a node whose type has
 *  no CEL literal withheld — the node alone, so a sibling beside it stays readable. */
function delegatedVariables(variables: Schema | undefined, environment: string | undefined, shapeOf: ExternalSchemaResolver): Schema {
  const entries = variables?.properties;
  if (!variables || !entries || typeof entries !== "object") return variables ?? { type: "object", properties: {}, additionalProperties: false };
  return {
    ...variables,
    properties: Object.fromEntries(
      Object.entries(entries as Schema).map(([name, schema]) => [name, delegatedNode(schema, environment, shapeOf, VARIABLE)]),
    ),
  };
}

function delegatedNode(schema: unknown, environment: string | undefined, shapeOf: ExternalSchemaResolver, written: Written): unknown {
  if (!schema || typeof schema !== "object") return schema;
  const node = inlineNamedShapes(schema as Schema, shapeOf) as Schema;
  const options = { references: written.references };
  const type = unspelledValueType(node, shapeOf, options);
  if (type === undefined) return node;
  const { properties, ...own } = node;
  if (properties && typeof properties === "object" && unspelledValueType(own, shapeOf, options) === undefined) {
    return {
      ...node,
      properties: Object.fromEntries(
        Object.entries(properties as Schema).map(([name, child]) => [name, delegatedNode(child, environment, shapeOf, written)]),
      ),
    };
  }
  return {
    [CONTEXT_WITHHELD]:
      `${written.what} is written into an expression evaluated ${named(environment)} as a CEL literal, ` +
      `and ${type === UNSPELLED_REFERENCE ? "a reference to a resource" : `a '${type}'`} has none. ${written.instead}`,
  };
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

const elements = new WeakMap<CelEnvironment, Map<string, { schema: Schema | undefined }>>();

/**
 * The element of the collection the expression `source` produces in `env`, as
 * the plain JSON its evaluator hands on: the element of the node the engine
 * read the value from, else the element of its checked type — each member from
 * the node it is read from where the engine locates one. Undefined where the
 * expression is not typed as a list, or its element is `dyn`.
 */
export function computedElementSchema(env: CelEnvironment, source: string): Schema | undefined {
  let known = elements.get(env);
  if (!known) elements.set(env, (known = new Map()));
  let entry = known.get(source);
  if (!entry) known.set(source, (entry = { schema: elementIn(env, source) }));
  return entry.schema;
}

function elementIn(env: CelEnvironment, source: string): Schema | undefined {
  const located = elementOfCollection(chainForwardIn(env, source));
  if (located) return plainFormSchema(located);
  const parsed = env.parse(source);
  if (parsed.diagnostics.length > 0) return undefined;
  const checked = env.check(parsed);
  if (!checked.valid || checked.type.kind !== "list") return undefined;
  const element = checked.type.element;
  const schema = schemaOfPlainType(element);
  if (!schema || element.kind !== "record") return schema;
  const properties: Schema = { ...schema.properties };
  for (const name of element.fields.keys()) {
    if (!IDENTIFIER.test(name)) continue;
    const node = chainForwardIn(env, `(${source})[0].${name}`);
    if (node) properties[name] = plainFormSchema(node);
  }
  return { ...schema, properties };
}
