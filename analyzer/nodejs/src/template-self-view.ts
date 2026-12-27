import type { ResourceManifest } from "@telorun/sdk";
import { rootMemberReads } from "@telorun/cel";
import { celExpressionsOf, walkCelExpressions } from "@telorun/templating";
import { parseCelSource } from "./cel-environment.js";
import { OBSERVED_MAPPING_FIELD } from "./observed-state-mapping.js";
import { resolveSchemaReference, type NamedShapeLookup } from "./schema-reference.js";
import { selfContainedSchema } from "./self-contained-schema.js";
import { TEMPLATE_BODY_FIELDS } from "./template-expansion.js";

/**
 * `self` in a `Telo.Definition`'s own CEL — its template body, `base:`,
 * `inputs:`, `result:` and `observed:` — is the resource's declaration: the
 * fields the kind declares, `kind` and `metadata`. One view of it, which types
 * every such expression and which the kernel refuses a definition by.
 *
 * Browser-safe.
 */

/** The `Telo.Definition` keys whose CEL reads the resource as `self`. */
const selfReadingFields = (): readonly string[] => [...TEMPLATE_BODY_FIELDS, "base", OBSERVED_MAPPING_FIELD];

type Schema = Record<string, any>;

const isSchema = (value: unknown): value is Schema => value !== null && typeof value === "object" && !Array.isArray(value);

/** Where a field is declared: at the schema's root, in what an `allOf` adds to
 *  it, or in a branch only some resources take. */
type DeclaringPlace = "root" | "allOf" | "conditional";

interface DeclaredFields {
  readonly fields: Schema;
  readonly required: readonly string[];
  /** False where a reference names nothing this can follow, so what it declares
   *  is unknown. */
  readonly complete: boolean;
  /** Whether a typed field was read off a named shape, a document of its own. */
  readonly acrossDocuments: boolean;
}

/** The fields `schema` declares, through every reference it and its branches
 *  are. The root types a field, else the one `allOf` branch declaring it; one
 *  several branches declare, or only a conditional place does, is open. */
function declaredFields(schema: Schema, shapes: NamedShapeLookup | undefined): DeclaredFields {
  const declared: Record<DeclaringPlace, Map<string, unknown>> = { root: new Map(), allOf: new Map(), conditional: new Map() };
  const seen: Record<DeclaringPlace, Set<object>> = { root: new Set(), allOf: new Set(), conditional: new Set() };
  const required = new Set<string>();
  let complete = true;
  let acrossDocuments = false;
  const read = (node: unknown, document: Schema, place: DeclaringPlace): void => {
    if (!isSchema(node) || seen[place].has(node)) return;
    seen[place].add(node);
    for (const [name, field] of Object.entries(isSchema(node.properties) ? node.properties : {})) {
      if (place === "root") {
        // What stands beside a reference wins over what it names.
        if (!declared.root.has(name)) declared.root.set(name, field);
      } else if (field !== false) {
        declared[place].set(name, place === "allOf" && !declared.allOf.has(name) ? field : {});
      }
    }
    if (place !== "conditional" && Array.isArray(node.required)) for (const name of node.required) required.add(name);
    if (typeof node.$ref === "string") {
      const target = resolveSchemaReference(node.$ref, document, shapes);
      if (!target) complete = false;
      else {
        if (target.shape !== undefined && place !== "conditional") acrossDocuments = true;
        read(target.node, target.document, place);
      }
    }
    if (Array.isArray(node.allOf)) for (const branch of node.allOf) read(branch, document, place === "conditional" ? place : "allOf");
    for (const key of ["anyOf", "oneOf"]) if (Array.isArray(node[key])) for (const branch of node[key]) read(branch, document, "conditional");
    for (const key of ["then", "else"]) read(node[key], document, "conditional");
  };
  read(schema, schema, "root");
  return {
    fields: Object.fromEntries([...declared.conditional, ...declared.allOf, ...declared.root]),
    required: [...required],
    complete,
    acrossDocuments,
  };
}

/** The schema `self` is typed by, over the kind's author schema with its
 *  inheritance folded: closed, unless not every declared field is known.
 *  `shapes` answers the named shapes the schema references. */
export function selfViewOf(authorSchema: Schema | undefined, shapes?: NamedShapeLookup): Schema {
  const schema = authorSchema ?? {};
  const { fields, required, complete, acrossDocuments } = declaredFields(schema, shapes);
  // A field of another document writes its references against that one: read
  // the schema as the one document holding every shape it reaches.
  if (acrossDocuments && shapes) return selfViewOf(selfContainedSchema(schema, shapes).schema);
  // The view keeps the schema's root, so a `#/$defs/…` reference beneath it
  // resolves where it was written.
  const localDefinitions = Object.fromEntries(
    (["$defs", "definitions"] as const).filter((key) => schema[key] !== undefined).map((key) => [key, schema[key]]),
  );
  return {
    ...localDefinitions,
    type: "object",
    additionalProperties: !complete,
    properties: {
      ...fields,
      kind: { type: "string" },
      // Open: metadata carries fields its author adds.
      metadata: {
        type: "object",
        additionalProperties: true,
        properties: { name: { type: "string" } },
        required: ["name"],
      },
    },
    required: [...required, "kind", "metadata"],
  };
}

/** The first members of `self` that `expression` reads and `view` does not
 *  declare, a presence read included. A `self` the expression binds itself is
 *  another value, and one that does not parse reads nothing. */
export function undeclaredSelfMembers(expression: string, view: Record<string, any>): string[] {
  if (view.additionalProperties === true || !expression.includes("self")) return [];
  const parsed = parseCelSource(expression);
  if (!parsed) return [];
  const declared = (view.properties ?? {}) as Record<string, unknown>;
  const members = new Set<string>();
  for (const { steps } of rootMemberReads(parsed.root, "self")) {
    const first = steps[0]?.key;
    if (typeof first === "string" && !Object.hasOwn(declared, first)) members.add(first);
  }
  return [...members];
}

/** A read of `self` naming a field the kind does not declare. */
export interface UndeclaredSelfRead {
  /** Where the expression is written in the definition (`inputs.sql`). */
  readonly path: string;
  readonly field: string;
}

/** Every read of an undeclared field of `self` the definition's own CEL makes,
 *  over the kind's author schema with its inheritance folded; `shapes` answers
 *  the named shapes it references. */
export function undeclaredSelfReads(
  definition: ResourceManifest,
  authorSchema: Schema | undefined,
  shapes?: NamedShapeLookup,
): UndeclaredSelfRead[] {
  const view = selfViewOf(authorSchema, shapes);
  const reads: UndeclaredSelfRead[] = [];
  for (const field of selfReadingFields()) {
    walkCelExpressions((definition as Record<string, unknown>)[field], field, (source, path, engine) => {
      for (const expression of celExpressionsOf(engine, source)) {
        for (const member of undeclaredSelfMembers(expression, view)) reads.push({ path, field: member });
      }
    });
  }
  return reads;
}

/** Whether `path` of a `Telo.Definition` is one of its own expressions over `self`. */
export function readsSelfView(path: string): boolean {
  return selfReadingFields().includes(path.split(/[.[]/, 1)[0]!);
}

/** What the refusal of an undeclared `self.<field>` adds: for `name`, where the
 *  resource's own name is. */
export function undeclaredSelfFieldClause(field: string): string {
  return field === "name"
    ? " `self` holds the fields this kind declares. The resource's own name is `self.metadata.name`."
    : "";
}
