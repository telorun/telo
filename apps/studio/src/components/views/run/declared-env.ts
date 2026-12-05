import type { ApplicationContract } from "@telorun/editor-protocol";
import type { DeclaredEnvEntry } from "./DeclaredEnvEditor";

const SUPPORTED_TYPES: ReadonlySet<string> = new Set(["string", "integer", "number", "boolean", "object", "array"]);

/** The Variables tab's rows for the contract's variables and secrets, in
 *  declaration order. An entry bound to no env var, or of a type the tab cannot
 *  edit, has no row. A secret's declared default is never reported, so its row
 *  carries none. */
export function declaredEnvEntries(contract: ApplicationContract): DeclaredEnvEntry[] {
  const out: DeclaredEnvEntry[] = [];
  const required = (entry: { required: boolean; requiredWhen?: unknown }) =>
    entry.required && entry.requiredWhen === undefined;
  for (const v of contract.variables) {
    const type = typeof v.schema.type === "string" ? v.schema.type : null;
    if (v.env === "" || !isSupportedType(type)) continue;
    out.push({
      name: v.name,
      envVar: v.env,
      type,
      secret: false,
      required: required(v),
      defaultText: "default" in v ? formatDefault(v.default) : undefined,
      constraints: summariseConstraints(v.schema),
    });
  }
  for (const s of contract.secrets) {
    const type = typeof s.schema.type === "string" ? s.schema.type : null;
    if (s.env === "" || !isSupportedType(type)) continue;
    out.push({ name: s.name, envVar: s.env, type, secret: true, required: required(s) });
  }
  return out;
}

/** Declared env entries that the kernel would reject at boot: required and with
 *  no value in the workspace's env files. Used to pre-flight a run so the user
 *  is sent to the Variables tab instead of hitting `ERR_MANIFEST_VALIDATION_FAILED`
 *  on the runner. */
export function findMissingRequiredEnv(
  entries: readonly DeclaredEnvEntry[],
  env: Record<string, string>,
): DeclaredEnvEntry[] {
  return entries.filter((entry) => entry.required && !hasValue(env[entry.envVar]));
}

function hasValue(value: string | undefined): boolean {
  return typeof value === "string" && value.trim() !== "";
}

export function isSupportedType(value: string | null): value is DeclaredEnvEntry["type"] {
  return value !== null && SUPPORTED_TYPES.has(value);
}

export function formatDefault(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

export function summariseConstraints(entry: Record<string, unknown>): string | undefined {
  const parts: string[] = [];
  const omit = new Set(["env", "default", "type", "description", "title"]);
  if (entry.minimum !== undefined || entry.maximum !== undefined) {
    const min = entry.minimum !== undefined ? `≥ ${entry.minimum}` : "";
    const max = entry.maximum !== undefined ? `≤ ${entry.maximum}` : "";
    parts.push([min, max].filter(Boolean).join(", "));
  }
  if (Array.isArray(entry.enum)) {
    parts.push(`enum: ${entry.enum.join(", ")}`);
  }
  if (typeof entry.pattern === "string") {
    parts.push(`pattern: ${entry.pattern}`);
  }
  if (typeof entry.format === "string") {
    parts.push(`format: ${entry.format}`);
  }
  if (entry.minLength !== undefined || entry.maxLength !== undefined) {
    const min = entry.minLength !== undefined ? `min length ${entry.minLength}` : "";
    const max = entry.maxLength !== undefined ? `max length ${entry.maxLength}` : "";
    parts.push([min, max].filter(Boolean).join(", "));
  }
  if (entry.minItems !== undefined || entry.maxItems !== undefined) {
    const min = entry.minItems !== undefined ? `min items ${entry.minItems}` : "";
    const max = entry.maxItems !== undefined ? `max items ${entry.maxItems}` : "";
    parts.push([min, max].filter(Boolean).join(", "));
  }
  const items = entry.items as Record<string, unknown> | undefined;
  if (items && typeof items.type === "string") {
    parts.push(`array of ${items.type}`);
  }
  const properties = entry.properties as Record<string, unknown> | undefined;
  if (properties && Object.keys(properties).length > 0) {
    parts.push(`object{${Object.keys(properties).join(", ")}}`);
  }
  // Carry over any remaining unrecognised JSON Schema keywords as a hint that
  // the manifest has constraints we don't pretty-print here.
  const extra = Object.keys(entry).filter(
    (k) =>
      !omit.has(k) &&
      ![
        "minimum",
        "maximum",
        "enum",
        "pattern",
        "format",
        "minLength",
        "maxLength",
        "minItems",
        "maxItems",
        "items",
        "properties",
      ].includes(k),
  );
  if (extra.length > 0) {
    parts.push(`+ ${extra.join(", ")}`);
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}
