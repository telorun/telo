import {
  manifestFragmentOf,
  TELO_SCHEMA_ANNOTATIONS,
  TELO_CONTEXT_BINDING_ANNOTATIONS,
  TELO_CONTEXT_MEMBER_ANNOTATIONS,
  TELO_CONTEXT_UNDECLARED_ANNOTATIONS,
  TELO_DATA_SCHEMA_ANNOTATIONS,
  type AnalysisRegistry,
} from "@telorun/analyzer";
import type { CompletionResult } from "../types.js";
import { annotationValueSchema } from "./annotation-value-schema.js";
import { navigateSchema } from "./detect-context.js";

/** Kernel-implicit fields. Every Telo resource declares its `kind` and a
 *  `metadata` object; the analyzer's schema validator injects them when
 *  the definition uses `additionalProperties: false`. Completion has the
 *  same need — domain-specific schemas (`Http.Api`, `Sql.Query`, …) don't
 *  enumerate these in their own `properties`, so without an explicit fallback
 *  the user can't autocomplete `kind:` or `metadata:` on those resources. */
const ROOT_IMPLICIT_PROPS: Record<string, Record<string, any>> = {
  kind: { type: "string", description: "The fully-qualified resource kind." },
  metadata: {
    type: "object",
    description: "Resource metadata (name, namespace, version).",
  },
};

export function propKeyCompletions(
  kind: string,
  yamlPath: string[],
  existingKeys: Set<string>,
  registry: AnalysisRegistry | undefined,
  /** The arguments the enclosing call declares, when this path IS that call's
   *  argument slot. Resolved by the caller, which is the side holding the
   *  manifest the reference names. */
  callInputs?: Record<string, any>,
): CompletionResult[] {
  if (callInputs?.properties) {
    return buildItems(
      callInputs.properties as Record<string, any>,
      existingKeys,
      new Set<string>(Array.isArray(callInputs.required) ? callInputs.required : []),
    );
  }
  if (!registry) return [];

  const schema = registry.effectiveKind(kind)?.schema;
  if (!schema) {
    // Unknown kind (often: an unloaded import). At root level, still surface
    // the universal `kind` / `metadata` keys so completion isn't dead when
    // the registry hasn't resolved the resource type yet.
    if (yamlPath.length === 0) {
      return buildItems(ROOT_IMPLICIT_PROPS, existingKeys, new Set<string>());
    }
    return [];
  }

  // A binding of an `x-telo-context` in a kind's own schema takes the binding
  // vocabulary: the context's value is a schema no fragment types, so the
  // position is what says where the cursor is.
  if (
    (kind === "Telo.Definition" || kind === "Telo.Abstract") &&
    yamlPath[0] === "schema" &&
    yamlPath.length >= 3 &&
    yamlPath[yamlPath.length - 3] === "x-telo-context" &&
    yamlPath[yamlPath.length - 2] === "properties"
  ) {
    return buildItems(TELO_CONTEXT_BINDING_ANNOTATIONS, existingKeys, new Set<string>());
  }
  // What a context says of every root it does not declare.
  if (
    (kind === "Telo.Definition" || kind === "Telo.Abstract") &&
    yamlPath[0] === "schema" &&
    yamlPath[yamlPath.length - 2] === "x-telo-context" &&
    yamlPath[yamlPath.length - 1] === "additionalProperties"
  ) {
    return buildItems(TELO_CONTEXT_UNDECLARED_ANNOTATIONS, existingKeys, new Set<string>());
  }
  // A member of such a binding, at any depth through `properties`, takes the
  // member vocabulary.
  if ((kind === "Telo.Definition" || kind === "Telo.Abstract") && yamlPath[0] === "schema") {
    const context = yamlPath.lastIndexOf("x-telo-context");
    const tail = context < 0 ? [] : yamlPath.slice(context + 1);
    if (tail.length >= 4 && tail.length % 2 === 0 && tail.every((segment, i) => i % 2 !== 0 || segment === "properties")) {
      return buildItems(TELO_CONTEXT_MEMBER_ANNOTATIONS, existingKeys, new Set<string>());
    }
  }

  // The keys of an annotation's own mapping come from the analyzer's keyword schema.
  const annotationSchema = annotationValueSchema(kind, yamlPath);
  if (annotationSchema?.properties) {
    return buildItems(annotationSchema.properties as Record<string, any>, existingKeys, new Set<string>());
  }

  const targetSchema = yamlPath.length === 0
    ? schema
    : navigateSchema(schema, yamlPath, (from) =>
        registry.resolveSchemaFrom(from, kind),
      );

  // A NAME-KEYED map declares its keys nowhere in `properties` — they are the
  // author's own (a media type, a header name). `propertyNames` is JSON
  // Schema's own vocabulary for what they may be, and it carries the open/closed
  // distinction already: `enum` constrains, `examples` only suggests. So an open
  // list of known values needs no annotation and no analyzer-side knowledge of
  // any domain.
  const keySuggestions = propertyNameSuggestions(targetSchema, existingKeys);

  if (!targetSchema?.properties) {
    if (keySuggestions.length > 0) return keySuggestions;
    if (yamlPath.length === 0) {
      return buildItems(ROOT_IMPLICIT_PROPS, existingKeys, new Set<string>());
    }
    return [];
  }

  const required = new Set<string>(
    Array.isArray(targetSchema.required) ? targetSchema.required : [],
  );
  const properties =
    yamlPath.length === 0
      ? { ...ROOT_IMPLICIT_PROPS, ...(targetSchema.properties as Record<string, any>) }
      : { ...(targetSchema.properties as Record<string, any>), ...annotationKeys(targetSchema) };

  return [...keySuggestions, ...buildItems(properties, existingKeys, required)];
}

/**
 * Key candidates a map-valued node declares through `propertyNames`.
 *
 * `enum` is a closed set and `examples` an open one — suggestions with no
 * validation effect, which is exactly "these are the known values, others are
 * allowed". Both are stock JSON Schema, so nothing here knows what a media type
 * is and any name-keyed field gains the same behaviour by declaring it.
 */
function propertyNameSuggestions(
  schema: Record<string, any> | undefined,
  existingKeys: Set<string>,
): CompletionResult[] {
  const names = schema?.propertyNames as Record<string, any> | undefined;
  if (!names || typeof names !== "object") return [];
  const closed = Array.isArray(names.enum) ? (names.enum as unknown[]) : undefined;
  const open = Array.isArray(names.examples) ? (names.examples as unknown[]) : [];
  const values = closed ?? open;

  const out: CompletionResult[] = [];
  for (const value of values) {
    if (typeof value !== "string" || existingKeys.has(value)) continue;
    out.push({
      label: value,
      kind: "enumMember",
      insertText: `${value}: $0`,
      snippet: true,
      detail: closed ? names.title ?? "allowed key" : names.title ?? "known key",
      // Ahead of any structural key at the same level: at a name-keyed slot the
      // author is choosing one of these, not adding a sibling field.
      sortText: `0_${value}`,
    });
  }
  return out;
}

/**
 * The `x-telo-*` vocabulary, offered only inside a KIND's own schema.
 *
 * Read off the fragment stamp rather than the position: a kind schema nests, so
 * "am I inside one" is a fact about the node, not about how deep the cursor
 * sits. A plain data schema — an `inputType:`, a `status:` block — stamps
 * `JsonSchema7` and gets nothing, because an annotation there configures a slot
 * that does not exist.
 *
 * The vocabulary lives on the analyzer side and never enters a manifest: a
 * `properties` map holding a literal `x-telo-ref` key reads to the annotation
 * walkers as an annotated node.
 */
function annotationKeys(node: Record<string, any>): Record<string, any> {
  const fragment = manifestFragmentOf(node);
  // A kind's own `schema:` takes the whole annotation vocabulary. A DATA schema
  // — an `inputType` / `outputType` contract — takes only the annotations read
  // from one, which is where the kernel looks for them.
  if (fragment === "KindSchema") return TELO_SCHEMA_ANNOTATIONS;
  return fragment === "JsonSchema7" ? TELO_DATA_SCHEMA_ANNOTATIONS : {};
}

function buildItems(
  properties: Record<string, any>,
  existingKeys: Set<string>,
  required: Set<string>,
): CompletionResult[] {
  const items: CompletionResult[] = [];
  for (const [prop, propSchema] of Object.entries(properties)) {
    if (existingKeys.has(prop)) continue;

    const item: CompletionResult = {
      label: prop,
      kind: "property",
      insertText: `${prop}: $0`,
      snippet: true,
    };

    const parts: string[] = [];
    if (propSchema.type) parts.push(propSchema.type);
    if (propSchema.default !== undefined) parts.push(`default: ${JSON.stringify(propSchema.default)}`);
    if (parts.length) item.detail = parts.join("  ");
    if (propSchema.description) item.documentation = propSchema.description;

    if (required.has(prop)) {
      item.preselect = true;
      item.sortText = `0_${prop}`;
    } else {
      item.sortText = `1_${prop}`;
    }

    items.push(item);
  }

  return items;
}
