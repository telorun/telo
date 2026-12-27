/**
 * The strict half of the annotations a kind types its value tree with — the
 * eval mode of a field (`x-telo-eval`) and the marks of an `x-telo-context`
 * binding (`x-telo-context-eval`, `-from-referrer`, `-ref-from`, `-partial`,
 * `-withheld`, `-from-path-template`, `-nullable-when`, `-item-fills`,
 * `-element-from-item`) — and of a selector's `x-telo-namespaces-from` and a
 * literal's `x-telo-known-values`. Each
 * annotation's reader is its own file.
 *
 * Reported where the annotation is written — a kind's `schema:` or a
 * `Telo.JsonSchema`'s — for the entry's own modules.
 *
 * Browser-safe: no Node built-ins.
 */
import { evalAnnotationProblem } from "./cel-environment-document.js";
import type { NamedShapeLookup } from "./eval-paths.js";
import { resolveSchemaReference } from "./schema-reference.js";
import { CONTEXT_EVAL, contextEvalValueProblem } from "./context-eval.js";
import { CONTEXT_FROM_PATH_TEMPLATE, fromPathTemplateProblem } from "./context-from-path-template.js";
import { CONTEXT_FROM_REFERRER, fromReferrerProblem } from "./context-from-referrer.js";
import { CONTEXT_PARTIAL, partialProblem } from "./context-partial.js";
import { CONTEXT_REF_FROM, refFromHolderProblem, refFromPaths, refFromValueProblem } from "./context-ref-from.js";
import { CONTEXT_WITHHELD, withheldProblem, withheldReason } from "./context-withheld.js";
import { ITEM_FILLS, itemFillsValueProblem } from "./context-fill-cycle.js";
import { NULLABLE_WHEN, nullableWhenRefusal, nullableWhenValueProblem, readNullableWhen } from "./context-nullable-when.js";
import { ELEMENT_FROM_ITEM, readRelativePointer, relativePointerRefusal, type SchemaLevel } from "./element-from-item.js";
import { IDEMPOTENT_INPUT_ANNOTATION, idempotentInputProblem } from "./idempotent-input.js";
import { KNOWN_VALUES_ANNOTATION, knownValuesAnnotationProblem, type KindPointerReach } from "./known-values.js";
import { NAMESPACES_FROM_ANNOTATION, namespacesFromAnnotationProblem } from "./namespaces-from-slot.js";
import { renderValuePath, type ValuePath } from "./text-slot.js";

type Schema = Record<string, any>;

const X_TELO_EVAL = "x-telo-eval";

const isSchema = (node: unknown): node is Schema =>
  !!node && typeof node === "object" && !Array.isArray(node);

export interface AnnotationProblem {
  readonly code:
    | "SCHEMA_VIOLATION"
    | "EVAL_ENVIRONMENT_INVALID"
    | "CONTEXT_EVAL_MISPLACED"
    | "ELEMENT_FROM_ITEM_INVALID"
    | "CONTEXT_FROM_REFERRER_INVALID"
    | "CONTEXT_FROM_PATH_TEMPLATE_INVALID"
    | "CONTEXT_NULLABLE_WHEN_INVALID"
    | "CONTEXT_WITHHELD_INVALID"
    | "CONTEXT_PARTIAL_INVALID"
    | "CONTEXT_REF_FROM_INVALID"
    | "CONTEXT_ITEM_FILLS_INVALID";
  readonly warning?: true;
  /** Where the annotation is written, from the document root. */
  readonly path: string;
  readonly message: string;
}

/** Where a schema node sits relative to its parent. */
type Role =
  | { kind: "binding"; field: readonly SchemaLevel[] | undefined }
  /** The `additionalProperties` of an `x-telo-context`: every root it does not declare. */
  | { kind: "undeclared" }
  | { kind: "definition" }
  | { kind: "other" };

/**
 * Every misuse of the annotations a value tree is typed with in one schema
 * document, `at` naming where the schema is written in its manifest
 * (`["schema"]`). `shapes` resolves a named shape a pointer's target is written
 * as; `environmentRefusal` says why a name the declaring module writes names no
 * evaluation environment; `compilesAlone` whether a schema an annotation holds
 * compiles naming no named shape; `isResource` says the document is a kind's
 * schema rather than a named shape's; `reach` follows a pointer from the
 * kind's root across its reference slots.
 */
export function annotationDeclarationProblems(
  schema: unknown,
  at: ValuePath,
  shapes: NamedShapeLookup,
  environmentRefusal: (name: string) => string | undefined,
  compilesAlone: (schema: Record<string, any>) => boolean,
  isResource = true,
  reach?: KindPointerReach,
): AnnotationProblem[] {
  if (!isSchema(schema)) return [];
  const root = schema;
  const problems: AnnotationProblem[] = [];
  const seen = new Set<object>();
  /** The node `node`'s `$ref` names, read as if written on it. */
  const referenced = (node: Schema): unknown =>
    typeof node.$ref === "string" ? resolveSchemaReference(node.$ref, root, shapes)?.node : undefined;
  /** `levels` is the instance-level walk from the document root to `node`, or
   *  undefined where the walk cannot tell (a `$defs` entry, a context schema). */
  /** `binding` is the binding `node` is, or sits beneath through `properties`:
   *  the instance-level walk to the field its region is declared on. */
  const visit = (
    node: unknown,
    path: ValuePath,
    role: Role,
    levels: readonly SchemaLevel[] | undefined,
    binding?: { field: readonly SchemaLevel[] | undefined },
  ): void => {
    if (!isSchema(node) || seen.has(node)) return;
    seen.add(node);
    const here = levels && levels.length > 0 ? [...levels.slice(0, -1), { node, key: levels[levels.length - 1]!.key }] : levels;

    if (X_TELO_EVAL in node) {
      const where = renderValuePath([...path, X_TELO_EVAL]);
      const problem = evalAnnotationProblem(node[X_TELO_EVAL], where, environmentRefusal);
      if (problem) problems.push({ code: problem.code, path: where, message: problem.message });
    }

    if (CONTEXT_EVAL in node) {
      const where = renderValuePath([...path, CONTEXT_EVAL]);
      const problem = contextEvalValueProblem(node[CONTEXT_EVAL]);
      if (problem !== undefined) {
        problems.push({
          code: "SCHEMA_VIOLATION",
          path: where,
          message: `'${where}' names the eval modes a binding exists at, and ${problem}.`,
        });
      } else if (role.kind !== "binding" && role.kind !== "undeclared") {
        problems.push({
          code: "CONTEXT_EVAL_MISPLACED",
          warning: true,
          path: where,
          message: `'${where}' is read only on a binding — a property of an 'x-telo-context' — or on its 'additionalProperties', so here it marks nothing.`,
        });
      }
    }

    if (CONTEXT_FROM_REFERRER in node) {
      const where = renderValuePath([...path, CONTEXT_FROM_REFERRER]);
      const place = binding !== undefined ? "binding" : role.kind === "undeclared" ? "undeclared" : undefined;
      const problem = fromReferrerProblem(node, where, place, withheldReason(node) !== undefined || withheldReason(referenced(node)) !== undefined);
      if (problem) problems.push({ code: problem.code, path: where, message: problem.message });
    }

    if (CONTEXT_REF_FROM in node) {
      const where = renderValuePath([...path, CONTEXT_REF_FROM]);
      const written = node[CONTEXT_REF_FROM];
      const malformed = refFromValueProblem(written);
      const holder = binding?.field ? regionHolder(binding.field) : undefined;
      if (malformed !== undefined) {
        problems.push({ code: "SCHEMA_VIOLATION", path: where, message: `'${where}' names what types the node, and ${malformed}.` });
      } else if (holder) {
        for (const segments of refFromPaths(written) ?? []) {
          const refusal = refFromHolderProblem(holder, root, segments, shapes);
          if (refusal) {
            problems.push({
              code: "CONTEXT_REF_FROM_INVALID",
              path: where,
              message: `'${where}: ${segments.join("/")}' names no declaration to type the node from: ${refusal}.`,
            });
          }
        }
      }
    }

    if (CONTEXT_PARTIAL in node) {
      const where = renderValuePath([...path, CONTEXT_PARTIAL]);
      const problem = partialProblem(node, where, binding !== undefined || (role.kind === "undeclared" && CONTEXT_FROM_REFERRER in node));
      if (problem) problems.push({ code: problem.code, path: where, message: problem.message });
    }

    if (CONTEXT_WITHHELD in node) {
      const where = renderValuePath([...path, CONTEXT_WITHHELD]);
      const problem = withheldProblem(node, where, binding !== undefined || role.kind === "undeclared" || role.kind === "definition");
      if (problem) problems.push({ code: problem.code, path: where, message: problem.message });
    } else if ((binding !== undefined || role.kind === "undeclared") && typeof node.$ref === "string") {
      // A binding naming a withheld node by `$ref` is read as that node, its
      // own keys over it: they too may only be those beside the mark.
      const target = referenced(node);
      if (isSchema(target) && withheldReason(target) !== undefined) {
        const { $ref: _ref, ...own } = node;
        const where = renderValuePath([...path, "$ref"]);
        const problem = withheldProblem({ ...target, ...own }, where, true);
        if (problem) problems.push({ code: problem.code, path: where, message: problem.message });
      }
    }

    if (CONTEXT_FROM_PATH_TEMPLATE in node) {
      const where = renderValuePath([...path, CONTEXT_FROM_PATH_TEMPLATE]);
      const problem = fromPathTemplateProblem(node, where, binding !== undefined, binding?.field, root, shapes, isResource);
      if (problem) problems.push({ code: problem.code, path: where, message: problem.message });
    }

    if (NULLABLE_WHEN in node) {
      const where = renderValuePath([...path, NULLABLE_WHEN]);
      const problem = nullableWhenValueProblem(node[NULLABLE_WHEN]);
      const rule = readNullableWhen(node);
      if (problem !== undefined || (rule?.matches && !compilesAlone(rule.matches))) {
        problems.push({
          code: "SCHEMA_VIOLATION",
          path: where,
          message: `'${where}' says where the node may be null, and ${
            problem ?? "'matches' must be a JSON Schema that compiles on its own, naming no named shape"
          }.`,
        });
      } else if (!binding) {
        problems.push({
          code: "CONTEXT_NULLABLE_WHEN_INVALID",
          path: where,
          message: `'${where}' is read only on a binding — a property of an 'x-telo-context' — or a member beneath one, so here it marks nothing.`,
        });
      } else if (rule && binding.field) {
        const refusal = nullableWhenRefusal(binding.field, rule, root, shapes, isResource);
        if (refusal) {
          problems.push({
            code: "CONTEXT_NULLABLE_WHEN_INVALID",
            path: where,
            message: `'${where}' at '${rule.pointer}' never decides anything: ${refusal}.`,
          });
        }
      }
    }

    if (ITEM_FILLS in node) {
      const where = renderValuePath([...path, ITEM_FILLS]);
      const problem = itemFillsValueProblem(node[ITEM_FILLS]);
      const field = role.kind === "binding" ? role.field?.[role.field.length - 1]?.node : undefined;
      if (problem !== undefined) {
        problems.push({
          code: "SCHEMA_VIOLATION",
          path: where,
          message: `'${where}' names the member each item of the list fills, and ${problem}.`,
        });
      } else if (role.kind !== "binding") {
        problems.push({
          code: "CONTEXT_ITEM_FILLS_INVALID",
          path: where,
          message: `'${where}' is read only on a binding — a property of an 'x-telo-context' — so here it says nothing.`,
        });
      } else if (role.field && field && !isArraySchema(field)) {
        problems.push({
          code: "CONTEXT_ITEM_FILLS_INVALID",
          path: where,
          message: `'${where}' says what each item of a list fills, but the region it sits in is declared on a field that is no list.`,
        });
      }
    }

    if (ELEMENT_FROM_ITEM in node) {
      const where = renderValuePath([...path, ELEMENT_FROM_ITEM]);
      const written = node[ELEMENT_FROM_ITEM];
      const pointer = readRelativePointer(written);
      if (!pointer) {
        problems.push({
          code: "SCHEMA_VIOLATION",
          path: where,
          message: `'${where}' must be a relative JSON pointer — the levels to climb from the object holding the field, then a JSON Pointer to the field whose chain names the collection ('0/rows', '2/rows').`,
        });
      } else if (role.kind === "binding" && role.field) {
        const refusal = relativePointerRefusal(role.field, pointer, root, shapes, isResource);
        if (refusal) {
          problems.push({
            code: "ELEMENT_FROM_ITEM_INVALID",
            path: where,
            message: `'${where}: ${String(written)}' names no collection to type the binding from: ${refusal}.`,
          });
        }
      }
    }

    if (NAMESPACES_FROM_ANNOTATION in node) {
      const where = renderValuePath([...path, NAMESPACES_FROM_ANNOTATION]);
      const problem = namespacesFromAnnotationProblem(node, where, root, isResource, shapes);
      if (problem) problems.push({ code: "SCHEMA_VIOLATION", path: where, message: problem });
    }

    if (KNOWN_VALUES_ANNOTATION in node) {
      const where = renderValuePath([...path, KNOWN_VALUES_ANNOTATION]);
      const problem = knownValuesAnnotationProblem(node, where, shapes, isResource ? reach : undefined);
      if (problem) problems.push({ code: "SCHEMA_VIOLATION", path: where, message: problem });
    }

    if (IDEMPOTENT_INPUT_ANNOTATION in node) {
      const where = renderValuePath([...path, IDEMPOTENT_INPUT_ANNOTATION]);
      const problem = idempotentInputProblem(node, where);
      if (problem) problems.push({ code: "SCHEMA_VIOLATION", path: where, message: problem });
    }

    const other: Role = { kind: "other" };
    const deeper = (key: string | undefined, child: unknown) =>
      here && isSchema(child) ? [...here, { node: child, key }] : undefined;
    for (const map of ["properties", "patternProperties"] as const) {
      if (!isSchema(node[map])) continue;
      for (const [key, child] of Object.entries(node[map] as Schema)) {
        visit(
          child,
          [...path, map, key],
          other,
          deeper(map === "properties" ? key : "*", child),
          map === "properties" ? binding : undefined,
        );
      }
    }
    for (const map of ["$defs", "definitions"] as const) {
      if (!isSchema(node[map])) continue;
      for (const [key, child] of Object.entries(node[map] as Schema)) {
        visit(child, [...path, map, key], { kind: "definition" }, undefined);
      }
    }
    visit(node.additionalProperties, [...path, "additionalProperties"], other, deeper("*", node.additionalProperties));
    for (const key of ["not", "if", "then", "else", "contains", "x-telo-error-context"]) {
      visit(node[key], [...path, key], other, key === "x-telo-error-context" ? undefined : here);
    }
    if (Array.isArray(node.items)) {
      node.items.forEach((item, i) => visit(item, [...path, "items", i], other, deeper("*", item)));
    } else visit(node.items, [...path, "items"], other, deeper("*", node.items));
    for (const key of ["oneOf", "anyOf", "allOf"] as const) {
      if (!Array.isArray(node[key])) continue;
      node[key].forEach((branch: unknown, i: number) => visit(branch, [...path, key, i], other, here));
    }
    const context = node["x-telo-context"];
    if (isSchema(context)) {
      // Its bindings and its `additionalProperties` first, so the walk of the
      // context below meets each as seen.
      if (isSchema(context.properties)) {
        for (const [key, binding] of Object.entries(context.properties as Schema)) {
          visit(binding, [...path, "x-telo-context", "properties", key], { kind: "binding", field: here }, undefined, { field: here });
        }
      }
      visit(context.additionalProperties, [...path, "x-telo-context", "additionalProperties"], { kind: "undeclared" }, undefined);
      visit(context, [...path, "x-telo-context"], other, undefined);
    }
  };
  visit(schema, at, { kind: "other" }, [{ node: schema, key: undefined }]);
  return problems;
}

/** The schema of the object holding the region declared on the field `levels`
 *  ends at — the field's enclosing object, a list item for a region on `items`,
 *  the resource for one at the root — as the context reader reads it. */
function regionHolder(levels: readonly SchemaLevel[]): Schema | undefined {
  const field = levels[levels.length - 1];
  const enclosing = levels[levels.length - 2];
  if (!field) return undefined;
  if (!enclosing || enclosing.node.items === field.node) return field.node;
  return enclosing.node;
}

function isArraySchema(node: Schema): boolean {
  return node.items !== undefined || node.type === "array";
}
