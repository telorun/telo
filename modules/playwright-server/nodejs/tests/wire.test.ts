import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Kernel, LocalFileSource } from "@telorun/kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

type Json = Record<string, unknown>;
interface WireRequest {
  method: string;
  path: string;
  headers?: { "Playwright-Session-Id": string };
  json?: unknown;
  multipart?: { arguments: Json; files: Record<string, string> };
}
interface Wire {
  rows: Array<{
    name: string;
    session: string;
    request: WireRequest;
    response: { status: number; json?: Json; problem?: Json; mediaType?: string; bytes?: string } | null;
  }>;
  refusals: Array<{ name: string; request: WireRequest; response: { status: number; code: string; data: unknown } }>;
}

const wire = JSON.parse(readFileSync(new URL("../../conformance/wire.json", import.meta.url), "utf8")) as Wire;
const MANIFEST = fileURLToPath(new URL("./__fixtures__/served-wire.yaml", import.meta.url));

const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
let origin = "";

beforeAll(async () => {
  await kernel.load(MANIFEST);
  await kernel.boot();
  await kernel.runTargets();
  origin = `http://127.0.0.1:${kernel.getResolvedPorts()[0]!.port}`;
}, 120_000);
afterAll(() => kernel.teardown());

function send({ method, path, headers, json, multipart }: WireRequest, signal?: AbortSignal): Promise<Response> {
  const url = `${origin}/browsers${path}`;
  if (!multipart) {
    if (json === undefined) return fetch(url, { method, headers, signal });
    return fetch(url, { method, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(json), signal });
  }
  const form = new FormData();
  form.append("arguments", JSON.stringify(multipart.arguments));
  for (const [part, content] of Object.entries(multipart.files)) form.append(part, new Blob([Buffer.from(content, "base64url")]), part);
  return fetch(url, { method, headers, body: form, signal });
}

/** The media type alone: a server may name the charset. */
const typeOf = (answered: Response): string | null => answered.headers.get("content-type")?.split(";")[0] ?? null;

async function callsOf(session: string): Promise<{ made: number; cancelled: number }> {
  return (await fetch(`${origin}/calls/${session}`)).json() as Promise<{ made: number; cancelled: number }>;
}

it("no request line of the wire holds a session id", () => {
  const lines = [...wire.rows, ...wire.refusals].map(({ request: { method, path } }) => `${method} ${path}`);
  expect(lines.filter((line) => line.includes("pws_"))).toEqual([]);
});

describe("a served mount answers the rows of the wire", () => {
  for (const { name, session, request, response } of wire.rows) {
    if (response === null) {
      it(`${name}: the call is cancelled with its connection`, async () => {
        const caller = new AbortController();
        const lost = expect(send(request, caller.signal)).rejects.toThrow();
        await expect.poll(() => callsOf(session)).toEqual({ made: 1, cancelled: 0 });
        caller.abort();
        await lost;
        await expect.poll(() => callsOf(session)).toEqual({ made: 1, cancelled: 1 });
      });
      continue;
    }
    it(name, async () => {
      const answered = await send(request);
      const { status, json, problem, mediaType, bytes } = response;
      const type = mediaType ?? (problem ? "application/problem+json" : json ? "application/json" : null);
      const body = Buffer.from(await answered.arrayBuffer());
      const read = json || problem ? JSON.parse(body.toString("utf8")) : body.toString("base64url");
      expect({ status: answered.status, type: typeOf(answered), body: read }).toEqual({ status, type, body: json ?? problem ?? bytes ?? "" });
    });
  }
});

describe("a served mount refuses what is no request of the wire", () => {
  for (const { name, request, response } of wire.refusals) {
    it(name, async () => {
      const named = request.headers?.["Playwright-Session-Id"] ?? "none";
      const asked = await callsOf(named);
      const answered = await send(request);
      const { title, ...problem } = (await answered.json()) as Json;
      expect({ ...problem, title: typeof title }).toEqual({ ...response, title: "string" });
      expect(typeOf(answered)).toBe("application/problem+json");
      expect(await callsOf(named)).toEqual(asked);
      expect(title).not.toContain(named);
    });
  }

  it("a multipart body that is none", async () => {
    const { path, headers } = wire.rows[0]!.request;
    const answered = await fetch(`${origin}/browsers${path}/upload-files`, {
      method: "POST",
      headers: { ...headers, "content-type": "multipart/form-data; boundary=b1" },
      body: "--b1\r\nno part",
    });
    expect(answered.status).toBe(400);
    expect(await answered.json()).toMatchObject({ code: "ERR_INPUT_INVALID" });
  });

  it("a body over the server's limit, with files in it or not", async () => {
    const { session, request } = wire.rows[0]!;
    const { path, headers } = request;
    const big = Buffer.alloc(2_000_000, "a").toString();
    const made = (await callsOf(session)).made;
    const statuses = [
      await send({ method: "POST", path: `${path}/type-text`, headers, json: { target: "#note", text: big } }),
      await send({ method: "POST", path: `${path}/upload-files`, headers, multipart: { arguments: {}, files: { file0: big } } }),
    ].map(({ status }) => status);
    expect(statuses).toEqual([413, 413]);
    expect((await callsOf(session)).made).toBe(made);
  });
});
