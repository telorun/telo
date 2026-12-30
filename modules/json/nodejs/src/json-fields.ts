/**
 * Typed values read out of a parsed JSON document by RFC 6901 pointer. A field
 * takes only the JSON type it names; JSON `null` and an absent member are both
 * missing.
 */
import { parseTimestamp, readUrlText, resolveUrl, RuntimeError, isCelTimestamp, type UrlValue } from "@telorun/sdk";
import { JsonNumber, type JsonValue } from "./json-document.js";
import { ERR_JSON_FIELD_CONVERSION, ERR_JSON_FIELD_MISSING, fieldError } from "./json-error.js";
import { int64Of, integerValue } from "./json-number.js";

export type FieldType = "text" | "number" | "integer" | "boolean" | "timestamp" | "url" | "any";

/** One value to read, as the `Field` shape declares it. */
export interface Field {
  readonly pointer: string;
  readonly type?: FieldType;
  readonly many?: boolean;
  readonly nullable?: boolean;
  readonly fields?: Readonly<Record<string, Field>>;
}

export interface CompiledField {
  readonly name: string;
  readonly path: string;
  readonly pointer: string;
  /** Where a failure message places the value. */
  readonly place: string;
  readonly tokens: readonly string[];
  readonly type?: FieldType;
  readonly many: boolean;
  readonly nullable: boolean;
  readonly fields?: readonly CompiledField[];
}

const POINTER = /^(?:\/(?:[^~/]|~0|~1)*)*$/;
const ARRAY_INDEX = /^(?:0|[1-9]\d*)$/;

export function compileFields(
  fields: Readonly<Record<string, Field>>,
  label: string,
  prefix = "",
): CompiledField[] {
  return Object.entries(fields).map(([name, field]) => {
    const path = prefix ? `${prefix}.${name}` : name;
    if (!POINTER.test(field.pointer)) {
      throw new RuntimeError(
        "ERR_INVALID_VALUE",
        `${label}: field '${path}' has the pointer ${JSON.stringify(field.pointer)}, which is not a JSON Pointer (RFC 6901).`,
      );
    }
    return {
      name,
      path,
      pointer: field.pointer,
      place: field.pointer ? `at ${field.pointer}` : `at the ${prefix ? "matched value" : "document"} itself`,
      tokens: field.pointer.split("/").slice(1).map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~")),
      ...(field.type ? { type: field.type } : {}),
      many: field.many ?? false,
      nullable: field.nullable ?? false,
      ...(field.fields ? { fields: compileFields(field.fields, label, path) } : {}),
    };
  });
}

/** What `tokens` name inside `value`, or undefined when nothing is there. */
function valueAt(value: JsonValue, tokens: readonly string[]): JsonValue | undefined {
  let at: JsonValue = value;
  for (const token of tokens) {
    if (Array.isArray(at)) {
      if (!ARRAY_INDEX.test(token) || Number(token) >= at.length) return undefined;
      at = at[Number(token)]!;
    } else if (at !== null && typeof at === "object" && !(at instanceof JsonNumber) && Object.hasOwn(at, token)) {
      at = at[token]!;
    } else return undefined;
  }
  return at;
}

/** A value as a failure's `text` names it. */
function written(value: JsonValue): string {
  if (typeof value === "string") return value;
  if (value instanceof JsonNumber) return value.literal;
  if (Array.isArray(value)) return "a list";
  return value !== null && typeof value === "object" ? "an object" : String(value);
}

function conversion(field: CompiledField, value: JsonValue, what: string) {
  const text = written(value);
  const read = typeof value === "string" ? JSON.stringify(value) : text;
  return fieldError(
    ERR_JSON_FIELD_CONVERSION,
    { field: field.path, selector: field.pointer },
    `field '${field.path}' ${field.place} read ${read}, which is not ${what}`,
    { field: field.path, text },
  );
}

function missing(field: CompiledField) {
  return fieldError(
    ERR_JSON_FIELD_MISSING,
    { field: field.path, selector: field.pointer },
    `field '${field.path}' has nothing ${field.place}`,
    { field: field.path },
  );
}

/** An `any` value: the document's own, with a whole number kept exact. */
function anyValue(field: CompiledField, value: JsonValue): unknown {
  if (value instanceof JsonNumber) {
    const whole = int64Of(value.literal);
    if (whole !== undefined) return integerValue(whole);
    const number = Number(value.literal);
    // A whole number past int64 has no exact value here, so it is not rounded into one.
    if (!Number.isFinite(number) || /^-?\d+$/.test(value.literal)) {
      throw conversion(field, value, "a number that can be held exactly");
    }
    return number;
  }
  if (Array.isArray(value)) return value.map((item) => anyValue(field, item));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, member]) => [name, anyValue(field, member)]));
  }
  return value;
}

function convert(field: CompiledField, value: JsonValue, baseUrl: UrlValue | undefined): unknown {
  switch (field.type) {
    case "text":
      if (typeof value === "string") return value;
      throw conversion(field, value, "a string");
    case "number": {
      const number = value instanceof JsonNumber ? Number(value.literal) : undefined;
      if (number !== undefined && Number.isFinite(number)) return number;
      throw conversion(field, value, "a number");
    }
    case "integer": {
      const whole = value instanceof JsonNumber ? int64Of(value.literal) : undefined;
      if (whole !== undefined) return integerValue(whole);
      throw conversion(field, value, "an integer");
    }
    case "boolean":
      if (typeof value === "boolean") return value;
      throw conversion(field, value, "a boolean");
    case "timestamp": {
      const instant = typeof value === "string" ? parseTimestamp(value) : undefined;
      if (isCelTimestamp(instant)) return instant;
      throw conversion(field, value, "an RFC 3339 timestamp");
    }
    case "url": {
      if (typeof value !== "string") throw conversion(field, value, "a URL");
      if (baseUrl !== undefined) {
        const resolved = resolveUrl(baseUrl, value);
        if (resolved !== undefined) return resolved;
        throw conversion(field, value, "a URL");
      }
      const absolute = readUrlText(value);
      if ("value" in absolute) return absolute.value;
      throw conversion(field, value, "a URL (there is no baseUrl to resolve it against)");
    }
    default:
      return anyValue(field, value);
  }
}

export function extractRecord(
  fields: readonly CompiledField[],
  scope: JsonValue,
  baseUrl: UrlValue | undefined,
): Record<string, unknown> {
  const one = (field: CompiledField, value: JsonValue): unknown => {
    if (!field.fields) return convert(field, value, baseUrl);
    // A text, number or boolean has no members, so only `""` reads it: the value itself.
    const scalar = typeof value !== "object" || value instanceof JsonNumber;
    if (scalar && field.fields.some((nested) => nested.pointer !== "")) {
      throw conversion(field, value, "an object, which a nested record reads");
    }
    return extractRecord(field.fields, value, baseUrl);
  };

  const read = (field: CompiledField): unknown => {
    const value = valueAt(scope, field.tokens);
    if (value === undefined || value === null) {
      if (field.nullable) return null;
      throw missing(field);
    }
    if (!field.many) return one(field, value);
    if (!Array.isArray(value)) throw conversion(field, value, "a list");
    return value.map((item) => {
      // `null` is missing wherever it stands, and a list has no place to leave one out unnoticed.
      if (item === null) throw missing(field);
      return one(field, item);
    });
  };

  // Entries, so a field named `__proto__` is an ordinary member.
  return Object.fromEntries(fields.map((field) => [field.name, read(field)]));
}
