/**
 * `x-telo-property-name-of: <S>` — on a string node (on `items` for a list of
 * names): the string must name a property of the schema the expression `<S>`
 * yields (the grammar of `x-telo-synthesized-schema`, read by the same fold).
 * An open schema checks nothing, since any name may be one of its properties.
 *
 * `PROPERTY_NAME_UNDECLARED` at the string, `ERR_PROPERTY_NAME_UNDECLARED` when
 * the kernel creates the resource; a misplaced or malformed annotation is
 * `PROPERTY_NAME_OF_INVALID` at the shape or kind, `ERR_PROPERTY_NAME_OF_INVALID`
 * at registration.
 *
 * Browser-safe: no Node built-ins.
 */
import { concretePathOf } from "@telorun/sdk";
import { appendConcreteKey } from "@telorun/sdk";
import type { NamedShapeLookup } from "./schema-reference.js";
import { followSchemaReferences } from "./schema-reference.js";
import {
  annotationSites,
  readSynthesisExpression,
  schemaExpressionProblems,
  SYNTHESIZED_SCHEMA_INVALID,
  synthesizedSchemaProblems,
  type SchemaSynthesis,
} from "./synthesized-schema.js";

export const PROPERTY_NAME_OF = "x-telo-property-name-of";
export const PROPERTY_NAME_OF_INVALID = "PROPERTY_NAME_OF_INVALID";
export const PROPERTY_NAME_UNDECLARED = "PROPERTY_NAME_UNDECLARED";

type Schema = Record<string, any>;

/** Every misplaced or malformed `x-telo-property-name-of` in the document `root`. */
export function propertyNameOfProblems(
  root: Schema | undefined,
  shapes: NamedShapeLookup | undefined,
  rootIsResource: boolean,
): Array<{ readonly path: string; readonly message: string }> {
  if (!root || typeof root !== "object") return [];
  const misplaced = annotationSites(root, PROPERTY_NAME_OF)
    .filter((site) => followSchemaReferences(site.node, site.document, shapes).node.type !== "string")
    .map((site) => ({
      path: `${site.path}/${PROPERTY_NAME_OF}`,
      message: "it is on a node that is no string — it names a property, so it sits on a 'type: string' node (on 'items' for a list of names)",
    }));
  return [...misplaced, ...schemaExpressionProblems(root, PROPERTY_NAME_OF, shapes, rootIsResource)];
}

/** One string naming no property of the schema its annotation computes. */
export interface PropertyNameFinding {
  /** Concrete path of the string (`expr.group[0]`). */
  readonly path: string;
  readonly name: string;
  /** The names the schema declares, sorted. */
  readonly declared: readonly string[];
  readonly message: string;
}

const concretePath = (pointer: readonly string[]): string =>
  concretePathOf(pointer.map((segment) => (/^(0|[1-9][0-9]*)$/.test(segment) ? Number(segment) : segment)));

/** Every string of `declaration` its `x-telo-property-name-of` refuses. */
export function propertyNameFindings(declaration: Record<string, any>, synthesis: SchemaSynthesis): PropertyNameFinding[] {
  const out: PropertyNameFinding[] = [];
  for (const place of synthesis.annotatedPlaces(declaration, PROPERTY_NAME_OF)) {
    const value = place.stack[place.stack.length - 1]!.value;
    if (typeof value !== "string") continue;
    const read = readSynthesisExpression(place.node[PROPERTY_NAME_OF]);
    if ("invalid" in read) continue;
    const model = synthesis.evaluateAt(declaration, place, read.expression);
    if (model.open || model.properties.has(value)) continue;
    const declared = [...model.properties.keys()].sort();
    const path = concretePath(place.pointer);
    out.push({
      path,
      name: value,
      declared,
      message:
        `'${value}' names no property of the schema it is held to, which ` +
        (declared.length === 0 ? "declares none" : `declares ${declared.map((n) => `'${n}'`).join(", ")}`),
    });
  }
  return out;
}

/** A JSON Pointer inside a document, as a kind document problem's path. */
function dottedPath(prefix: readonly string[], pointer: string): string {
  const segments = [...prefix, ...pointer.split("/").slice(1).map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"))];
  return segments.reduce<string>(
    (out, segment) => (/^(0|[1-9][0-9]*)$/.test(segment) ? `${out}[${segment}]` : appendConcreteKey(out, segment)),
    "",
  );
}

/**
 * Every problem of the two schema-expression annotations in one document — a
 * kind's `schema` (`rootIsResource`) or a named shape's — with its code, each
 * at its dotted path under `prefix` and worded at `name`.
 */
export function schemaExpressionAnnotationProblems(
  name: string,
  root: Schema | undefined,
  shapes: NamedShapeLookup | undefined,
  rootIsResource: boolean,
  prefix: readonly string[] = ["schema"],
): Array<{ readonly code: string; readonly path: string; readonly message: string }> {
  const worded = (code: string) => (problem: { path: string; message: string }) => {
    const path = dottedPath(prefix, problem.path);
    return { code, path, message: `'${name}' declares '${path}': ${problem.message}` };
  };
  return [
    ...synthesizedSchemaProblems(root, shapes, rootIsResource).map(worded(SYNTHESIZED_SCHEMA_INVALID)),
    ...propertyNameOfProblems(root, shapes, rootIsResource).map(worded(PROPERTY_NAME_OF_INVALID)),
  ];
}
