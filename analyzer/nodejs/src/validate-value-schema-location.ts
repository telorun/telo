/**
 * Whether a kind's `x-telo-value-schema-from` annotations name a location its
 * own schema can hold a value at — in a configuration slot of `schema:`, and
 * inside its `inputType` / `outputType`, written there or in the named shape
 * the field names.
 *
 * A location nothing can be written at types its node from nothing: the slot
 * silently stops being checked, and a contract node silently reopens. One reader
 * for both halves: `telo check` reports `VALUE_SCHEMA_FROM_INVALID` at the
 * annotation, and the kernel raises `ERR_VALUE_SCHEMA_FROM_INVALID` when it
 * registers the definition, so a dependency's kind is refused too.
 *
 * Browser-safe: no Node built-ins.
 */
import { parseCanonicalTypeSchemaId } from "@telorun/sdk";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import {
  absoluteMemberProblem,
  describeValueSchemaLocation,
  readValueSchemaLocations,
  schemaReachesLocation,
  valueSchemaAnnotations,
  valueSchemaMemberProblem,
  type SlotKindResolver,
  type LocationCondition,
  type ValueSchemaAnnotation,
  type ValueSchemaMember,
} from "./value-schema-slot.js";

export type { SlotKindResolver } from "./value-schema-slot.js";
import { compileErrorWithoutShapes } from "./schema-validation.js";
import { isResolvedReference } from "./resolved-reference.js";
import type { ReferenceName } from "./scoped-name-resolver.js";

export interface ValueSchemaFromProblem {
  /** Where the annotation is written, from the definition document
   *  (`inputType.schema.properties.context.x-telo-value-schema-from`) — the
   *  contract field itself when a named shape carries it. */
  path: string;
  message: string;
}

const ANNOTATION = "x-telo-value-schema-from";

/** The definition fields an annotation is read in. */
const ANNOTATED_FIELDS = ["schema", "inputType", "outputType"] as const;

/**
 * The shape a contract field NAMES, or undefined when the field holds its
 * schema itself (inline, or raw) — in every spelling a host meets one: the
 * `!ref` tag, the reference it resolves to, a canonical id, a bare name.
 */
export function namedContractShape(
  typeField: unknown,
): ReferenceName | undefined {
  if (typeof typeField === "string") return typeField.length > 0 ? { name: typeField } : undefined;
  const tagged = refSentinelTarget(typeField);
  if (tagged) return { name: tagged.name, alias: tagged.alias };
  if (!typeField || typeof typeField !== "object" || Array.isArray(typeField)) return undefined;
  const field = typeField as Record<string, unknown>;
  if (field.schema !== undefined || field.type !== undefined || field.properties !== undefined) {
    return undefined;
  }
  if (isResolvedReference(field)) {
    return { name: field.name, alias: field.alias, ...(field.bound ? { bound: field.bound } : {}) };
  }
  const canonical = parseCanonicalTypeSchemaId(field.$ref);
  return canonical ? { name: canonical.typeName } : undefined;
}

/** A contract field that names a shape declared elsewhere, as resolved. */
export interface NamedContractShape {
  /** The shape's name, as a diagnostic says it. */
  name: string;
  /** The shape's own document. */
  schema: Record<string, any>;
}

/** The sentence an annotation whose location the kind's schema cannot hold is refused with. */
function unreachableLocation(kindName: string, raw: unknown, location: unknown, where: string): string {
  return (
    `'${kindName}' declares \`${ANNOTATION}: ${describeValueSchemaLocation(raw)}\` ${where}, but its schema ` +
    `declares nothing at ${location === raw ? "that location" : `the location \`${describeValueSchemaLocation(location)}\``}, ` +
    `so no resource of the kind can name a type there ` +
    `and the annotated node would be typed from nothing. Name a field the kind's ` +
    `\`schema:\` declares — by name, or by a JSON Pointer from the resource root, which may ` +
    `continue through a reference slot and range over a list or a map with '*'.`
  );
}

/** Why each condition of a location decides nothing: its schema does not compile
 *  on its own, or the kind's schema can hold no value where it reads one. */
function conditionProblems(when: readonly LocationCondition[] | undefined, schema: Record<string, any> | undefined): string[] {
  return (when ?? []).flatMap(({ pointer, segments, matches }, index) => {
    const uncompiled = matches && compileErrorWithoutShapes(matches);
    if (uncompiled !== undefined) {
      return [`\`when[${index}]\`: 'matches' must be a JSON Schema that compiles on its own, naming no named shape: ${uncompiled}`];
    }
    if (schema && schemaReachesLocation(schema, segments)) return [];
    return [
      `\`when[${index}]\`: 'at' (\`${pointer}\`) names a place its schema declares nothing at, so the condition decides ` +
        `nothing. Name a field the kind's \`schema:\` declares, by a JSON Pointer from the resource root.`,
    ];
  });
}

/**
 * Every unreadable or unreachable `x-telo-value-schema-from` of one definition.
 *
 * `schema` is the kind's author schema with inheritance resolved — a location
 * may name a field an ancestor declares. An annotation is judged wherever the
 * contract resolver types it: in the definition's own fields, and — when
 * `resolveShape` is given — in the document of the named shape an `inputType` /
 * `outputType` names ({@link shapeValueSchemaFromProblems}). A field
 * `resolveShape` cannot read is not judged.
 */
export function valueSchemaFromProblems(
  definition: Record<string, any>,
  schema: Record<string, any> | undefined,
  resolveShape?: (typeField: unknown) => NamedContractShape | undefined,
  /** The kinds a crossed reference slot names, for an absolute `member`; a
   *  location crossing one is not judged without it. */
  resolveSlotKind?: SlotKindResolver,
): ValueSchemaFromProblem[] {
  const problems: ValueSchemaFromProblem[] = [];
  const kindName = String(definition.metadata?.name);
  for (const field of ANNOTATED_FIELDS) {
    const written = definition[field];
    const writtenRoot = writtenSchemaRoot(written, field);
    for (const annotation of valueSchemaAnnotations(written, field)) {
      const { path, raw } = annotation;
      const at = `${path}.${ANNOTATION}`;
      for (const location of readValueSchemaLocations(raw) ?? []) {
        if ("invalid" in location) {
          problems.push({ path: at, message: `'${kindName}' at '${at}': ${location.invalid}` });
          continue;
        }
        if (!schema || !schemaReachesLocation(schema, location.segments)) {
          problems.push({ path: at, message: unreachableLocation(kindName, raw, location.raw, `at '${at}'`) });
        }
        const memberProblem = location.member
          ? memberProblemOf(writtenRoot, schema, annotation, location.segments, location.member, resolveSlotKind)
          : undefined;
        for (const problem of [memberProblem, ...conditionProblems(location.when, schema)]) {
          if (problem) problems.push({ path: at, message: `'${kindName}' at '${at}': ${problem}` });
        }
      }
    }
    if (field === "schema") continue;
    const shape = resolveShape?.(written);
    if (shape) {
      problems.push(...shapeValueSchemaFromProblems(kindName, field, shape, schema, undefined, resolveSlotKind));
    }
  }
  return problems;
}

/**
 * The annotations a named shape carries, judged as the kind `kindName` whose
 * `field` names it reads them — against the kind's effective `schema` — each
 * reported at the field.
 */
export function shapeValueSchemaFromProblems(
  kindName: string,
  field: "inputType" | "outputType",
  shape: NamedContractShape,
  schema: Record<string, any> | undefined,
  /** The annotations the shape carries, when already read. */
  annotations: readonly ValueSchemaAnnotation[] = valueSchemaAnnotations(shape.schema),
  resolveSlotKind?: SlotKindResolver,
): ValueSchemaFromProblem[] {
  const problems: ValueSchemaFromProblem[] = [];
  for (const annotation of annotations) {
    const { path, raw } = annotation;
    const within = path === "" ? "its root" : `'${path}'`;
    const where = `through \`${field}\`, which names the shape '${shape.name}' carrying it at ${within}`;
    for (const location of readValueSchemaLocations(raw) ?? []) {
      if ("invalid" in location) {
        problems.push({ path: field, message: `'${kindName}' ${where}: ${location.invalid}` });
        continue;
      }
      if (!schema || !schemaReachesLocation(schema, location.segments)) {
        problems.push({ path: field, message: unreachableLocation(kindName, raw, location.raw, where) });
      }
      const memberProblem = location.member
        ? memberProblemOf(shape.schema, schema, annotation, location.segments, location.member, resolveSlotKind)
        : undefined;
      for (const problem of [memberProblem, ...conditionProblems(location.when, schema)]) {
        if (problem) problems.push({ path: field, message: `'${kindName}' ${where}: ${problem}` });
      }
    }
  }
  return problems;
}

/** A {@link SlotKindResolver} over a definition resolver — `from` the
 *  definition a kind was read off, undefined for the kind being judged — and
 *  the author schema it reads each resolved definition by. */
export function slotKindResolverOf(
  resolve: (kind: string, from?: Record<string, any>) => Record<string, any> | undefined,
  schemaOf: (definition: Record<string, any>) => Record<string, any> | undefined,
): SlotKindResolver {
  return (kind, within) => {
    const definition = resolve(kind, within);
    return definition ? { definition, schema: schemaOf(definition) } : undefined;
  };
}

/** Why a location's `member` names no property: a relative one judged in the
 *  document the annotation is written in, an absolute one in the schema of the
 *  declaration holding what the location reaches. */
function memberProblemOf(
  writtenRoot: Record<string, any> | undefined,
  schema: Record<string, any> | undefined,
  annotation: ValueSchemaAnnotation,
  segments: readonly string[],
  member: ValueSchemaMember,
  resolveSlotKind: SlotKindResolver | undefined,
): string | undefined {
  if ("absolute" in member) {
    return schema ? absoluteMemberProblem(schema, segments, member.absolute, resolveSlotKind) : undefined;
  }
  return writtenRoot ? valueSchemaMemberProblem(writtenRoot, annotation, member) : undefined;
}

/** The schema document a definition field's annotations sit in: the kind's
 *  `schema:` itself, or a contract's inline schema. */
function writtenSchemaRoot(written: unknown, field: string): Record<string, any> | undefined {
  if (!written || typeof written !== "object" || Array.isArray(written)) return undefined;
  const node = written as Record<string, any>;
  if (field !== "schema" && node.schema && typeof node.schema === "object") return node.schema;
  return node;
}
