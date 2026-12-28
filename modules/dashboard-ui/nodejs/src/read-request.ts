import { InvokeError } from "@telorun/sdk";
import { versionInput, type RepeatValues } from "@telorun/dashboard";

const PARAMETER = "parameters.";

interface Issue {
  pointer: string;
  keyword: string;
  params: Record<string, unknown>;
}

const invalid = (message: string, issues: Issue[], cause?: unknown) => new InvokeError("ERR_INPUT_INVALID", message, { issues }, { cause });

/** What the keys of a read's address say. */
export interface ReadKeys {
  readonly version: number | undefined;
  readonly parameters: Readonly<Record<string, string>>;
  readonly repeat: RepeatValues;
}

export function readKeys(query: Readonly<Record<string, unknown>>): ReadKeys {
  const parameters = Object.entries(query).filter(([key]) => key.startsWith(PARAMETER));
  return {
    version: versionInput(query.version, "/query/version"),
    parameters: Object.fromEntries(parameters.map(([key, value]) => [key.slice(PARAMETER.length), value as string])),
    repeat: query.repeat === undefined ? {} : repeatOf(query.repeat as string),
  };
}

/** `repeat` as the object it is written as, each value one a dimension holds. */
function repeatOf(text: string): RepeatValues {
  const refused = (pointer: string, type: unknown, cause?: unknown) =>
    invalid("`repeat` is a JSON object from the path of each repeat to its value.", [{ pointer, keyword: "type", params: { type } }], cause);
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch (error) {
    throw refused("/query/repeat", "object", error);
  }
  if (typeof read !== "object" || read === null || Array.isArray(read)) throw refused("/query/repeat", "object");
  const nested = Object.entries(read).find(([, value]) => typeof value === "object" && value !== null);
  if (nested) throw refused(`/query/repeat${segment(nested[0])}`, ["string", "number", "boolean"]);
  return read as RepeatValues;
}

const segment = (name: string) => `/${name.replace(/~/g, "~0").replace(/\//g, "~1")}`;

/** A refusal of a parameter sent in the body, at its place there. */
export const inTheBody = (error: unknown): unknown => placed(error, (pointer) => (pointer.startsWith("/parameters/") ? `/body${pointer}` : pointer));

/** A refusal of what was read, at the key of the address that said it. */
export const atItsKey = (error: unknown): unknown => placed(error, keyOf);

function placed(error: unknown, place: (pointer: string, issue: Omit<Issue, "pointer">) => string): unknown {
  if (!(error instanceof InvokeError) || error.code !== "ERR_INPUT_INVALID") return error;
  const issues = (error.data as { issues?: Issue[] } | undefined)?.issues;
  if (!issues) return error;
  return invalid(error.message, issues.map(({ pointer, ...issue }) => ({ pointer: place(pointer, issue), ...issue })), error);
}

function keyOf(pointer: string, { params }: Omit<Issue, "pointer">): string {
  if (pointer.startsWith("/query/")) return pointer;
  if (pointer.startsWith("/parameters/")) return `/query/${PARAMETER}${pointer.slice("/parameters/".length)}`;
  const named = params.missingProperty ?? params.additionalProperty;
  if (/^\/repeat(\/|$)/.test(pointer) && typeof named === "string") return `/query/repeat${segment(named)}`;
  return "/query";
}
