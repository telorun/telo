import type { InvokeError, ValueIssue } from "@telorun/sdk";

/**
 * What a model wrote as one call's arguments, read by the one rule every model
 * provider shares: a JSON object, or why there is none. A call that cannot be
 * read is reported beside the rest of the answer, never raised.
 */

export type ToolArguments =
  | { arguments: Record<string, unknown>; argumentsError?: never }
  | { arguments?: never; argumentsError: string };

/** Arguments an endpoint answers with as an already-read value. */
export function toolArgumentsOf(value: unknown): ToolArguments {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { argumentsError: "not a JSON object" };
  }
  return { arguments: value as Record<string, unknown> };
}

/** Arguments written as JSON text. Blank text is a call with no arguments. */
export function readToolArguments(text: string): ToolArguments {
  if (text.trim() === "") return { arguments: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { argumentsError: `not valid JSON: ${(err as Error).message}` };
  }
  return toolArgumentsOf(parsed);
}

/** What a tool's parameters refuse of a call's arguments, as its model is told: a
 *  member missing or not allowed by its name, anything else by its place. `refusal`
 *  is `ctx.readPlainEncoded`'s. */
export function argumentIssues(refusal: InvokeError): string {
  const issues = (refusal.data as { issues?: ValueIssue[] } | undefined)?.issues ?? [];
  if (issues.length === 0) return refusal.message;
  return issues
    .map(({ pointer, keyword, params }) => {
      const holder = pointer.slice(0, pointer.lastIndexOf("/"));
      switch (keyword) {
        case "required":
          return at(holder, `missing required property '${params.missingProperty}'`);
        case "additionalProperties":
          return at(holder, `unknown property '${params.additionalProperty}'`);
        case "type":
          return at(pointer, `must be ${[params.type].flat().join(" or ")}`);
        case "enum":
          return at(pointer, `must be one of ${JSON.stringify(params.allowedValues)}`);
        case "format":
          return at(pointer, `is not a valid ${params.format}`);
        default:
          return at(pointer, `does not satisfy '${keyword}' ${JSON.stringify(params)}`);
      }
    })
    .join("; ");
}

function at(pointer: string, message: string): string {
  return pointer === "" ? message : `${pointer}: ${message}`;
}
