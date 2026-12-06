/**
 * Request-parameter plumbing shared by this module's controllers (chat completions
 * and image generation). A pure function with no state — each controller bundle
 * inlines its own copy, which is exactly why nothing mutable may live here.
 */
import type { ResponseFormat } from "@telorun/ai";

/** Shallow-merge option layers, downstream wins. Manifest-level defaults sit
 *  beneath whatever the caller passed. */
export function mergeOptions(
  manifestOptions: Record<string, unknown> | undefined,
  callerOptions: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return { ...(manifestOptions ?? {}), ...(callerOptions ?? {}) };
}

/** Telo manifest props are camelCase; the OpenAI wire API is snake_case. Convert
 *  each top-level option key (`maxTokens` → `max_tokens`, `topP` → `top_p`).
 *  Only top-level keys are converted — values pass through untouched so nested
 *  structures (a `responseFormat` JSON schema, a `logitBias` token map) keep
 *  their own casing. Keys that are already snake_case are left unchanged. */
export function toOpenAiParams(options: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    out[snakeCase(key)] = value;
  }
  return out;
}

function snakeCase(key: string): string {
  return key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

/** Build an actionable error message from a non-OK response, preferring the
 *  provider's `{ error: { message } }` body and falling back to the raw text. */
export async function errorMessage(res: Response, label: string): Promise<string> {
  let detail = "";
  try {
    detail = await res.text();
  } catch {
    // Body already consumed or unavailable — status line is all we have.
  }
  if (detail) {
    try {
      const parsed = JSON.parse(detail) as { error?: { message?: string } };
      if (typeof parsed.error?.message === "string") detail = parsed.error.message;
    } catch {
      // Non-JSON body (gateway HTML, plain text) — keep it verbatim.
    }
  }
  return `${label} failed (${res.status} ${res.statusText})${detail ? `: ${detail}` : ""}`;
}

/**
 * `responseFormat` is the contract's `{ name?, description?, schema }`; the two
 * APIs spell the same request differently and each refuses the other's form
 * (chat nests `json_schema: { name, schema, strict }`, responses takes it flat
 * under `text.format`), so each dialect builds its own from the one value.
 *
 * `strict` is sent only for a schema the endpoint's strict mode accepts (closed
 * objects listing every property as required); any other schema goes unconstrained
 * by that mode rather than being refused, and the consumer validates the answer.
 */

const DEFAULT_FORMAT_NAME = "response";

function strictCompatible(node: unknown): boolean {
  if (Array.isArray(node)) return node.every(strictCompatible);
  if (!node || typeof node !== "object") return true;
  const schema = node as Record<string, unknown>;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.includes("object")) {
    const properties = schema.properties as Record<string, unknown> | undefined;
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
    if (schema.additionalProperties !== false || !properties) return false;
    if (!Object.keys(properties).every((key) => required.includes(key))) return false;
  }
  return Object.values(schema).every(strictCompatible);
}

function jsonSchemaFormat(format: ResponseFormat): Record<string, unknown> {
  return {
    name: format.name ?? DEFAULT_FORMAT_NAME,
    ...(format.description === undefined ? {} : { description: format.description }),
    schema: format.schema,
    ...(strictCompatible(format.schema) ? { strict: true } : {}),
  };
}

/** The nested form `/chat/completions` takes. */
export function toChatResponseFormat(format: ResponseFormat): Record<string, unknown> {
  return { type: "json_schema", json_schema: jsonSchemaFormat(format) };
}

/** The flat form `/v1/responses` takes under `text.format`. */
export function toResponsesTextFormat(format: ResponseFormat): Record<string, unknown> {
  return { type: "json_schema", ...jsonSchemaFormat(format) };
}
