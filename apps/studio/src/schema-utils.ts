import { resolveSchemaReference, topologyRoleOf } from "@telorun/analyzer";
import { isRecord } from "./lib/utils";

/** `node` with the reference it holds replaced by `target`, whatever the node
 *  declares beside it (a title, a description, a stamp) laid over. */
export function besideReference<T extends Record<string, unknown>>(node: T, target: T): T {
  const beside = Object.entries(node).filter(([key]) => key !== "$ref");
  return beside.length === 0 ? target : { ...target, ...Object.fromEntries(beside) };
}

/**
 * The schema node `schema` is, its `$ref` followed against the root schema with
 * what stands beside the reference laid over. Nested `$ref`s are left alone, so
 * it is safe on circular schemas — expansion is demand-driven by the caller.
 *
 * A reference this cannot follow — a missing target, or a shape of a module that
 * is not loaded (`telo://Ui/Node`) — is `undefined`, never a throw: every caller
 * walks a schema during render, where a throw takes the view down with it.
 */
export function resolveRef(schema: unknown, root: unknown): unknown {
  const followed = new Set<string>();
  let node = schema;
  while (isRecord(node) && typeof node.$ref === "string") {
    if (!isRecord(root) || followed.has(node.$ref)) return undefined;
    followed.add(node.$ref);
    const target = resolveSchemaReference(node.$ref, root, undefined);
    if (!target) return undefined;
    node = besideReference(node, target.node);
  }
  return node;
}

// ─── Variant metadata ─────────────────────────────────────────────────────────

export interface VariantMeta {
  title: string;
  schema: Record<string, unknown>;
  requiredFields: string[];
  invokeField: string | null;
  predicateFields: string[];
  discriminatorFields: string[];
  branchFields: string[];
  caseMaps: string[];
  branchLists: string[];
}

// ─── Public utilities ─────────────────────────────────────────────────────────

/** Name of the field annotated `x-telo-topology-role: steps` on a kind schema,
 *  or null. One reader: it drives step rendering, the exclusion of
 *  step-internal refs from a node's port rail, and which property the editor's
 *  property rail leaves to the canvas. */
export function stepsFieldName(kindSchema: Record<string, unknown>): string | null {
  if (!isRecord(kindSchema.properties)) return null;
  for (const [name, prop] of Object.entries(kindSchema.properties)) {
    if (topologyRoleOf(prop) === "steps") return name;
  }
  return null;
}

/**
 * Finds the field annotated `x-telo-topology-role: steps` in the topology
 * schema and returns its resolved items schema (the per-step schema).
 */
export function getStepSchema(
  topologySchema: Record<string, unknown>,
): Record<string, unknown> | null {
  if (!isRecord(topologySchema.properties)) return null;
  for (const prop of Object.values(topologySchema.properties)) {
    if (topologyRoleOf(prop) !== "steps" || !isRecord(prop)) continue;
    const items = resolveRef(prop.items, topologySchema);
    return isRecord(items) ? items : null;
  }
  return null;
}

/**
 * The field carrying a branch-list entry's nested steps (role `branch`), e.g.
 * `elseif[].then`. Falls back to `then` when the schema does not name one.
 *
 * Schema knowledge rather than any one renderer's: the canvas model reads it to
 * anchor an edge inside an else-if body, and the step list reads it to know
 * which array a row belongs to. Two copies would disagree the first time a
 * composer named the branch something else.
 */
export function branchListBranchKey(
  variant: VariantMeta,
  field: string,
  root: unknown,
): string {
  return branchListItemKey(variant, field, root, "branch") ?? "then";
}

/** The field carrying a branch-list entry's own condition (role `predicate`),
 *  e.g. `elseif[].if` — what tells one else-if branch from the next. */
export function branchListPredicateKey(
  variant: VariantMeta,
  field: string,
  root: unknown,
): string {
  return branchListItemKey(variant, field, root, "predicate") ?? "if";
}

/** The property of a branch-list ITEM carrying `role`. The item is a schema of
 *  its own, so its roles are read there rather than on the variant — the two
 *  agree today (`if`/`then` at both levels) and there is nothing making them. */
function branchListItemKey(
  variant: VariantMeta,
  field: string,
  root: unknown,
  role: string,
): string | null {
  const props = isRecord(variant.schema.properties) ? variant.schema.properties : {};
  const listProp = isRecord(props[field]) ? props[field] : {};
  const items = resolveRef(listProp.items, root);
  if (isRecord(items) && isRecord(items.properties)) {
    for (const [k, p] of Object.entries(items.properties)) {
      if (topologyRoleOf(p) === role) return k;
    }
  }
  return null;
}

/** The property carrying a step's arguments — the one annotated
 *  `x-telo-topology-role: inputs`, else the conventional `inputs`. */
export function stepInputsField(
  stepSchema: Record<string, unknown>,
  variant: VariantMeta | null,
): string {
  for (const source of [variant?.schema.properties, stepSchema.properties]) {
    if (!isRecord(source)) continue;
    for (const [name, prop] of Object.entries(source)) {
      if (topologyRoleOf(prop) === "inputs") return name;
    }
  }
  return "inputs";
}

/**
 * Reads the `oneOf` array from a step schema and returns a `VariantMeta` for
 * each variant, with role fields pre-classified.
 */
export function getVariants(
  stepSchema: Record<string, unknown>,
  root: unknown,
): VariantMeta[] {
  if (!Array.isArray(stepSchema.oneOf)) return [];

  return stepSchema.oneOf.flatMap((entry: unknown) => {
    const variant = resolveRef(entry, root);
    if (!isRecord(variant) || !isRecord(variant.properties)) return [];

    const meta: VariantMeta = {
      title: typeof variant.title === "string" ? variant.title : "",
      schema: variant,
      requiredFields: Array.isArray(variant.required)
        ? variant.required.filter((f): f is string => typeof f === "string")
        : [],
      invokeField: null,
      predicateFields: [],
      discriminatorFields: [],
      branchFields: [],
      caseMaps: [],
      branchLists: [],
    };

    for (const [name, prop] of Object.entries(variant.properties)) {
      if (!isRecord(prop)) continue;
      const role = topologyRoleOf(prop);
      if (role === "invoke") meta.invokeField = name;
      else if (role === "predicate") meta.predicateFields.push(name);
      else if (role === "discriminator") meta.discriminatorFields.push(name);
      else if (role === "branch") meta.branchFields.push(name);
      else if (role === "case-map") meta.caseMaps.push(name);
      else if (role === "branch-list") meta.branchLists.push(name);
    }

    return [meta];
  });
}

/**
 * Returns the first variant whose required fields are all present in `stepData`.
 */
export function matchVariant(
  stepData: Record<string, unknown>,
  variants: VariantMeta[],
): VariantMeta | null {
  let bestMatch: VariantMeta | null = null;
  let bestScore = -1;

  for (const variant of variants) {
    if (!variant.requiredFields.every((f) => f in stepData)) continue;

    const identifyingFields = new Set([
      ...variant.requiredFields,
      ...variant.predicateFields,
      ...variant.discriminatorFields,
      ...variant.branchFields,
      ...variant.caseMaps,
      ...variant.branchLists,
    ]);

    if (variant.invokeField) identifyingFields.add(variant.invokeField);

    const score = [...identifyingFields].filter((field) => field in stepData).length;
    if (score === 0 && identifyingFields.size > 0) continue;
    if (score <= bestScore) continue;

    bestMatch = variant;
    bestScore = score;
  }

  return bestMatch;
}

/** Roles the step LIST renders as structure — the bodies a control-flow step
 *  owns, edited as rows rather than as form fields. */
const BODY_ROLES = new Set(["branch", "case-map", "branch-list", "steps"]);

/**
 * The form for a step that matches no variant.
 *
 * A step becomes something by carrying the field that identifies it, so one
 * that carries none — which is exactly what a freshly created dispatch is,
 * since a reference has no empty value to seed — matches nothing, and this is
 * the form it gets: the step's own base fields, and no more.
 *
 * Deliberately NOT the union of what every variant needs. That was tried, and a
 * step meant as a dispatch offered `if`, `while`, `switch` and `throw` beside
 * its target — seven fields where the author has ONE thing to decide. Which
 * operation a step performs is a choice, and it is offered as one, on the row.
 */
export function buildUnclassifiedSchema(
  stepSchema: Record<string, unknown>,
  root: unknown,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  if (isRecord(stepSchema.properties)) {
    for (const [name, prop] of Object.entries(stepSchema.properties)) {
      if (!isRecord(prop)) continue;
      const role = topologyRoleOf(prop);
      if (typeof role === "string" && BODY_ROLES.has(role)) continue;
      properties[name] = resolveRef(prop, root) ?? prop;
    }
  }
  return { type: "object", properties };
}

/**
 * Builds a flat editable schema for the detail panel by merging the step
 * schema's base properties with the matched variant's properties, excluding
 * any field the step list renders as STRUCTURE — the bodies a control-flow step
 * owns, which are rows in the list and are edited there.
 *
 * A predicate and a discriminator are NOT excluded, though the list shows them
 * too: it shows them as text and offers no way to change them, so excluding
 * them left `if:` / `while:` / `switch:` with no editor anywhere. Showing a
 * value and editing it are different jobs, and only the second one is a reason
 * to keep a field out of the form.
 */
export function buildEditableSchema(
  stepSchema: Record<string, unknown>,
  variant: VariantMeta,
  root: unknown,
): Record<string, unknown> {

  const editableProps: Record<string, unknown> = {};

  function addProps(source: unknown) {
    if (!isRecord(source)) return;
    for (const [name, prop] of Object.entries(source)) {
      if (!isRecord(prop)) continue;
      const role = topologyRoleOf(prop);
      if (typeof role === "string" && BODY_ROLES.has(role)) continue;
      if (
        variant.branchFields.includes(name) ||
        variant.caseMaps.includes(name) ||
        variant.branchLists.includes(name)
      ) {
        continue;
      }
      editableProps[name] = resolveRef(prop, root) ?? prop;
    }
  }

  addProps(stepSchema.properties);
  addProps(variant.schema.properties);

  const baseRequired = Array.isArray(stepSchema.required) ? stepSchema.required : [];
  const variantRequired = variant.requiredFields;
  const required = [...new Set([...baseRequired, ...variantRequired])].filter(
    (r) => r in editableProps,
  );

  return { type: "object", properties: editableProps, required };
}

/**
 * Returns a symbol character for a variant based on its role pattern.
 * Invoke → null, predicate+branch-list → ◇ (if), predicate only → ↻ (while),
 * discriminator → ◇ (switch), branches only → ⚡ (try).
 */
export function getVariantSymbol(variant: VariantMeta): string | null {
  if (variant.invokeField !== null) return null;
  if (variant.predicateFields.length > 0) {
    return variant.branchLists.length > 0 ? "◇" : "↻";
  }
  if (variant.discriminatorFields.length > 0) return "◇";
  if (variant.branchFields.length > 0 || variant.caseMaps.length > 0) return "⚡";
  return null;
}
