import type { OperationEntry, OperationName, OperationOutput, UploadedFile } from "@telorun/playwright";
import type { HttpResponse } from "@telorun/http-client";
import { PLAIN_ENCODINGS, writePlainJson } from "@telorun/sdk";
import { jsonOf, mediaTypeOf } from "./wire-failure.js";

export interface WireBody {
  contentType: string;
  content: string | Uint8Array;
}

export function jsonBody(value: unknown): WireBody {
  return { contentType: "application/json", content: writePlainJson(value) };
}

/** An operation's arguments: JSON, or multipart with the bytes of its files beside it. */
export async function argumentsBody(entry: OperationEntry, inputs: object, replay: boolean | undefined): Promise<WireBody> {
  // An operation that is not journaled takes no `replay`.
  const args: { files?: UploadedFile[] } = entry.journaled && replay !== undefined ? { ...inputs, replay } : inputs;
  if (!args.files?.length) return jsonBody(args);
  const files = args.files.map(({ name, mediaType }, at) => ({ name, mediaType, part: `file${at}` }));
  const form = new FormData();
  form.append("arguments", writePlainJson({ ...args, files }));
  args.files.forEach(({ name, mediaType, content }, at) => {
    form.append(`file${at}`, new Blob([content as Uint8Array<ArrayBuffer>], { type: mediaType }), name);
  });
  const encoded = new Response(form);
  return { contentType: encoded.headers.get("content-type")!, content: new Uint8Array(await encoded.arrayBuffer()) };
}

/** The member of an answer that says it is the operation's; every other answers the tab. */
const ANSWERED: Partial<Record<OperationName, string>> = {
  "list-tabs": "tabs",
  "list-console-messages": "messages",
  "list-network-requests": "requests",
  "get-network-request": "index",
};

/** The JSON object of a success as the wire writes it; undefined for any other response,
 *  such as a gateway's own page. */
export function jsonAnswerOf(member: string, { status, headers, body }: HttpResponse): Record<string, unknown> | undefined {
  if (status !== 200 || mediaTypeOf(headers) !== "application/json") return undefined;
  const answer = jsonOf(body);
  return answer && member in answer ? answer : undefined;
}

/** An operation's answer as the host contract types it; undefined when the response holds none. */
export function answerOf<O extends OperationName>(operation: O, response: HttpResponse): OperationOutput<O> | undefined {
  const { status, headers, body } = response;
  if (operation === "take-screenshot") {
    if (status !== 200 || !mediaTypeOf(headers).startsWith("image/")) return undefined;
    return { content: body as Uint8Array, mediaType: headers["content-type"] } as OperationOutput<O>;
  }
  const answer = jsonAnswerOf(ANSWERED[operation] ?? "tab", response);
  if (!answer || operation !== "get-network-request") return answer as OperationOutput<O> | undefined;
  return {
    ...answer,
    duration: decoded("cel-duration", answer.duration),
    requestBody: decoded("base64url", answer.requestBody),
    responseBody: decoded("base64url", answer.responseBody),
  } as OperationOutput<O>;
}

/** What is not text of the encoding is left for the operation's contract to refuse. */
function decoded(encoding: "cel-duration" | "base64url", value: unknown): unknown {
  return typeof value === "string" ? (PLAIN_ENCODINGS[encoding]!.decode(value) ?? value) : value;
}
