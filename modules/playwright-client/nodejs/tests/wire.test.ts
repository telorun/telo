import { readFileSync } from "node:fs";
import type { OperationInputs, OperationName, PlaywrightHost } from "@telorun/playwright";
import { PLAIN_ENCODINGS, UNCANCELLABLE_CONTEXT, writePlainJson } from "@telorun/sdk";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Received, SESSION, WireServer, remoteHost } from "./client-bench.js";

type Json = Record<string, unknown>;
type Call = { open: Json } | { close: Json } | { perform: OperationName; inputs: Json; replay?: boolean };
interface WireResponse {
  status: number;
  json?: Json;
  problem?: Json;
  mediaType?: string;
  bytes?: string;
  location?: string;
}
interface Outcome {
  answer?: unknown;
  failure?: { code: string; message?: string; data?: Json };
}
interface Wire {
  rows: Array<{
    name: string;
    session: string;
    call: Call;
    request: { method: string; path: string; headers: { "Playwright-Session-Id": string }; json?: unknown; multipart?: { arguments: Json; files: Record<string, string> } };
    response: WireResponse | null;
    outcome: Outcome;
  }>;
  foreign: Array<{ name: string; call?: Call; response: WireResponse; outcome: Outcome }>;
}

const wire = JSON.parse(readFileSync(new URL("../../../playwright-server/conformance/wire.json", import.meta.url), "utf8")) as Wire;
const { decode } = PLAIN_ENCODINGS.base64url!;

const server = new WireServer();
let host: PlaywrightHost;
beforeAll(async () => {
  const address = await server.start();
  // What the client sends again by itself, an operation that changes the page never is.
  host = await remoteHost({ baseUrl: `http://${address}/browsers`, retry: { attempts: 3 } });
});
beforeEach(() => void server.received.splice(0));
afterAll(() => server.stop());

/** The bytes and durations a row writes as text, as a caller of the contract holds them. */
function typed(inputs: Json): Json {
  const files = inputs.files as Array<{ content: string }> | undefined;
  return {
    ...inputs,
    ...(inputs.timeout ? { timeout: PLAIN_ENCODINGS["cel-duration"]!.decode(inputs.timeout as string) } : {}),
    ...(files ? { files: files.map((file) => ({ ...file, content: decode(file.content) })) } : {}),
  };
}

function made(session: string, call: Call): Promise<unknown> {
  if ("open" in call) return host.open({ session, options: call.open }, UNCANCELLABLE_CONTEXT);
  if ("close" in call) return host.close({ session }, UNCANCELLABLE_CONTEXT);
  const { perform: operation, inputs, replay } = call;
  return host.perform({ session, operation, inputs: typed(inputs) as OperationInputs<typeof operation>, replay }, UNCANCELLABLE_CONTEXT);
}

function answerWith(response: WireResponse | null): void {
  server.answers = [
    (reply, request) => {
      if (!response) return void request.socket.destroy();
      const { status, json, problem, mediaType, bytes, location } = response;
      const type = mediaType ?? (problem ? "application/problem+json; charset=utf-8" : json ? "application/json" : undefined);
      reply.writeHead(status, { ...(type ? { "content-type": type } : {}), ...(location ? { location } : {}) });
      reply.end(bytes ? decode(bytes) : json || problem ? JSON.stringify(json ?? problem) : undefined);
    },
  ];
}

async function outcomeOf(call: Promise<unknown>): Promise<Outcome> {
  try {
    const answer: unknown = JSON.parse(writePlainJson((await call) ?? null));
    return { answer };
  } catch (err) {
    const { code, message, data } = err as { code: string; message: string; data?: Json };
    if (code === undefined) throw err;
    return { failure: { code, message, ...(data === undefined ? {} : { data }) } };
  }
}

async function bodyOf({ body, contentType }: Received): Promise<unknown> {
  if (!contentType?.startsWith("multipart/")) return body.length ? { json: JSON.parse(body.toString("utf8")) } : {};
  const form = await new Response(new Uint8Array(body), { headers: { "content-type": contentType } }).formData();
  const args = JSON.parse(form.get("arguments") as string) as { files: Array<{ part: string }> };
  const files: Record<string, string> = {};
  for (const { part } of args.files) files[part] = Buffer.from(await (form.get(part) as File).arrayBuffer()).toString("base64url");
  return { multipart: { arguments: args, files } };
}

describe("the host speaks the rows of the wire", () => {
  for (const { name, session, call, request, response, outcome } of wire.rows) {
    it(name, async () => {
      answerWith(response);
      expect(await outcomeOf(made(session, call))).toMatchObject(outcome);
      const { method, path, headers, ...body } = request;
      // The Fetch standard sends a request refused with 421 again over a new connection.
      const [received, ...again] = server.received;
      expect(again).toEqual(response?.status === 421 ? [received] : []);
      expect({ method: received!.method, path: received!.path, headers: { "Playwright-Session-Id": received!.session } }).toEqual({
        method,
        path: `/browsers${path}`,
        headers,
      });
      expect(await bodyOf(received!)).toEqual(body);
    });
  }
});

describe("the host reads an answer that is no browser host's", () => {
  const step: Call = { perform: "click", inputs: { target: "#buy" } };
  for (const { name, call = step, response, outcome } of wire.foreign) {
    it(name, async () => {
      answerWith(response);
      const { code, data } = outcome.failure!;
      const failed = await outcomeOf(made(SESSION, call));
      const named = code.startsWith("ERR_PLAYWRIGHT_") ? { session: SESSION } : {};
      expect(failed.failure).toMatchObject({ code, data: { ...named, ...data } });
      expect(failed.failure!.message).not.toContain(SESSION);
      expect(server.received).toHaveLength(1);
    });
  }
});
