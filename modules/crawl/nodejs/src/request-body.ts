import { isCelRecord, toPlainJson, writePlainJson } from "@telorun/sdk";

/**
 * The body a request is sent with, as the exact text and content type that go
 * out. One value written twice is one text, whatever the order of its keys, so
 * it is one request.
 */
export interface RequestContent {
  readonly body: string;
  readonly contentType: string;
}

const FORM = /^application\/x-www-form-urlencoded(\s*;|$)/;
/** A lower-case media type and its parameters, on one line. */
const CONTENT_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(\s*;.*)?$/;
const JSON_TYPE = "application/json";
const TEXT_TYPE = "text/plain;charset=UTF-8";

/**
 * `body` as it is sent: text as written, an object or list as JSON with its keys
 * sorted, or an object as a form when `contentType` says so. A value that cannot
 * be sent is answered as the reason.
 */
export function requestContent(body: unknown, contentType: unknown): RequestContent | { readonly refusal: string } {
  if (contentType !== undefined && (typeof contentType !== "string" || !CONTENT_TYPE.test(contentType))) {
    return { refusal: "its 'contentType' is no lower-case media type" };
  }
  const value = toPlainJson(body);
  if (typeof value === "string") return { body: value, contentType: contentType ?? TEXT_TYPE };
  if (value === null || typeof value !== "object") return { refusal: "its 'body' is no text, object or list" };
  if (contentType !== undefined && FORM.test(contentType)) return formContent(value, contentType);
  return { body: writePlainJson(sorted(value)), contentType: contentType ?? JSON_TYPE };
}

function formContent(value: object, contentType: string): RequestContent | { readonly refusal: string } {
  if (Array.isArray(value)) return { refusal: "a form 'body' is an object of names and values, never a list" };
  const form = new URLSearchParams();
  for (const name of Object.keys(value).sort()) {
    const member = (value as Record<string, unknown>)[name];
    if (!["string", "number", "bigint", "boolean"].includes(typeof member)) {
      return { refusal: `its form field '${name}' is no text, number or boolean, and a form holds nothing else` };
    }
    form.append(name, String(member));
  }
  return { body: form.toString(), contentType };
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isCelRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
  );
}
