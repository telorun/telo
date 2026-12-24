import { HOST_CLOCK } from "@telorun/sdk";
import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { create } from "../src/http-request-controller.js";

type Json = Record<string, any>;

const servers: Server[] = [];
afterEach(() => Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve)))));

/** An origin recording every request it serves, answering `status` with bytes no text holds. */
async function origin(status = 200) {
  const served: { method?: string; path?: string; headers: IncomingHttpHeaders; body: Buffer }[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      served.push({ method: request.method, path: request.url, headers: request.headers, body: Buffer.concat(chunks) });
      response.writeHead(status, { "content-type": "application/octet-stream" }).end(Buffer.from([0xff, 0x00]));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/x`, served };
}

const ignore = () => {};
const ctx = {
  log: { warn: ignore, info: ignore, debug: ignore, enabled: () => false },
  clock: HOST_CLOCK,
  expandValue: (value: unknown) => value,
  resolveRef: (ref: unknown) => ref,
};

const invoke = async (resource: Json, call: Json = {}) => (await create(resource as never, ctx as never)).invoke(call);

describe("a request layered from the resource, its `inputs:` and the call", () => {
  // Each verdict `telo check` makes over these shapes assumes the method named here.
  it.each<[string, string, Json, Json]>([
    ["no layer writes one", "GET", {}, {}],
    ["the resource alone does", "POST", { method: "POST" }, {}],
    ["`inputs:` writes other members", "POST", { method: "POST", inputs: { headers: { a: "b" } } }, {}],
    ["`inputs:` does over the resource", "POST", { method: "GET", inputs: { method: "POST" } }, {}],
    ["`inputs:` reads over a resource that posts", "GET", { method: "POST", inputs: { method: "GET" } }, {}],
    ["the call does over both", "PUT", { method: "POST", inputs: { method: "DELETE" } }, { method: "PUT" }],
  ])("sends the method that decides where %s: %s", async (_, method, resource, call) => {
    const { url, served } = await origin();
    await invoke({ url, ...resource }, call);
    expect(served.map((request) => request.method)).toEqual([method]);
  });

  it("sends an `idempotencyKey` the resource writes, which makes no repeat of a POST safe", async () => {
    const { url, served } = await origin(503);
    await invoke({ url, method: "POST", idempotencyKey: "baked", retry: { attempts: 2, initialDelay: 1, jitter: "none" } });
    expect(served.map(({ headers }) => headers["idempotency-key"])).toEqual(["baked"]);
  });

  it("reads the response as the resource's `responseType` says, over its `mode`", async () => {
    const { url } = await origin();
    const response = await invoke({ url, responseType: "bytes", mode: "stream" });
    expect(response.body).toEqual(new Uint8Array([0xff, 0x00]));
  });

  it("decodes a base64 body wherever the encoding is written, and sends text without one", async () => {
    const { url, served } = await origin();
    const encoded = { method: "POST", body: "/wA=", bodyEncoding: "base64" };
    await invoke({ url, ...encoded });
    await invoke({ url, inputs: encoded });
    await invoke({ url, method: "POST", body: "/wA=" });
    expect(served.map(({ body }) => [...body])).toEqual([[0xff, 0x00], [0xff, 0x00], [...Buffer.from("/wA=")]]);
  });

  it("sends a list as JSON", async () => {
    const { url, served } = await origin();
    await invoke({ url, method: "POST", body: [1, { a: 2 }] });
    expect([served[0]!.headers["content-type"], String(served[0]!.body)]).toEqual(["application/json", '[1,{"a":2}]']);
  });

  it("refuses a request no layer gives a `url`, saying where to write one", async () => {
    await expect(invoke({ inputs: { method: "POST" } })).rejects.toMatchObject({
      code: "ERR_INPUT_INVALID",
      message: expect.stringContaining("no 'url' to send to — write one in the call's inputs"),
    });
  });
});

describe("the members of `Http.Request`", () => {
  const documents = parseAllDocuments(readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8"), { logLevel: "silent" });
  const kind = documents.map((document) => document.toJS() as Json).find((document) => document?.metadata?.name === "Request")!;
  const contract: Json = kind.inputType.schema.properties;
  const root: Json = kind.schema.properties;
  const baked: Json = root.inputs.properties;
  /** What a member's value may be, less what only its declaration says of it. */
  const typed = (node: Json) => {
    const { title: _title, description: _description, default: _default, ...type } = node;
    return Object.fromEntries(Object.entries(type).filter(([key]) => !["x-telo-sensitive", "x-telo-idempotent-input"].includes(key)));
  };

  it("take one type in the contract, in `inputs:` and beside it", () => {
    expect(Object.keys(baked).sort()).toEqual(Object.keys(contract).sort());
    for (const [member, declared] of Object.entries(contract)) {
      expect({ member, type: typed(baked[member]) }).toEqual({ member, type: typed(declared) });
      expect({ member, type: root[member] && typed(root[member]) }).toEqual({ member, type: typed(declared) });
    }
  });
});
