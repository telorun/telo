import type { FastifyRequest } from "fastify";
import { ERR_INPUT_INVALID, InvokeError, type ValueIssue, isInvokeError, valueIssue } from "@telorun/sdk";

/** The arguments an operation's request carries, each file's bytes in its `content`. */
export async function requestArguments(request: FastifyRequest): Promise<Record<string, unknown>> {
  const contentType = request.headers["content-type"] ?? "";
  if (!/^multipart\/form-data\s*(;|$)/i.test(contentType)) return withFiles(jsonObject(request.body ?? {}), undefined);
  const form = await multipartForm(request.body as AsyncIterable<Uint8Array>, contentType);
  const written = form.get("arguments");
  if (written === null) throw invalid("The multipart body has no part named `arguments`.", valueIssue("/arguments", "required", { missingProperty: "arguments" }));
  let parsed: unknown;
  try {
    parsed = JSON.parse(typeof written === "string" ? written : await written.text());
  } catch {
    throw invalid("The `arguments` part is not JSON.", valueIssue("", "invalid"));
  }
  return withFiles(jsonObject(parsed), form);
}

/** A request body that is one JSON object; none at all is an empty one. */
export function jsonObject(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw invalid("The request holds no JSON object.", valueIssue("", "type", { type: "object" }));
  }
  return body as Record<string, unknown>;
}

async function multipartForm(body: AsyncIterable<Uint8Array>, contentType: string): Promise<FormData> {
  const chunks: Uint8Array[] = [];
  // Bounded by the server's `maxBodyBytes`, past which it fails the iteration and answers itself.
  for await (const chunk of body) chunks.push(chunk);
  try {
    return await new Response(Buffer.concat(chunks), { headers: { "content-type": contentType } }).formData();
  } catch {
    throw invalid("The multipart body cannot be read.", valueIssue("", "invalid"));
  }
}

/** Every file's `part` replaced by the bytes of the part it names. */
async function withFiles(args: Record<string, unknown>, form: FormData | undefined): Promise<Record<string, unknown>> {
  if (!Array.isArray(args.files)) return args;
  const files = await Promise.all(
    args.files.map(async (file: unknown, at) => {
      if (file === null || typeof file !== "object") return file;
      const { part, ...described } = file as Record<string, unknown>;
      // A part with no `filename` is read as text, which would alter its bytes.
      const content = typeof part === "string" ? form?.get(part) : undefined;
      if (!content || typeof content === "string" || "content" in described) {
        throw invalid(
          "A file names, as `part`, the part of the multipart body that holds it under a `filename`.",
          valueIssue(`/files/${at}/part`, "required", { missingProperty: "part" }),
        );
      }
      return { ...described, content: new Uint8Array(await content.arrayBuffer()) };
    }),
  );
  return { ...args, files };
}

/** A refusal by schema, worded from its issues: its own message quotes the whole value,
 *  which holds the session id and may hold a password. Any other error is itself. */
export function unquoted(err: unknown): unknown {
  if (!isInvokeError(err) || err.code !== ERR_INPUT_INVALID) return err;
  const { issues } = err.data as { issues: ValueIssue[] };
  const found = issues.map(({ pointer, keyword }) => `${pointer || "the body"} (${keyword})`).join(", ");
  return invalid(`The request is not what the operation takes: ${found}.`, ...issues);
}

export function invalid(message: string, ...issues: ValueIssue[]): InvokeError {
  return new InvokeError(ERR_INPUT_INVALID, message, { issues });
}
