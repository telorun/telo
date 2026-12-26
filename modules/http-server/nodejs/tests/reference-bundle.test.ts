import swagger from "@fastify/swagger";
import Fastify from "fastify";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { create } from "../src/http-reference-controller.js";

let dir: string | undefined;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

async function reference(file: string) {
  const ctx = { resolveControllerFile: async () => pathToFileURL(file).href };
  return (await create({ metadata: { name: "docs" } } as never, ctx as never)) as unknown as {
    init(): Promise<void>;
    register(app: unknown, prefix: string): void;
  };
}

describe("Http.Reference browser bundle", () => {
  it("fails at init, naming the file, when the bundle is missing", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "telo-reference-"));
    const missing = path.join(dir, "standalone.js");
    await expect((await reference(missing)).init()).rejects.toThrow(`unreadable at ${missing}`);
  });

  it("streams the bundle with its length, as a GET and a HEAD", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "telo-reference-"));
    const file = path.join(dir, "standalone.js");
    const text = "console.log('bundle');\n".repeat(1000);
    await writeFile(file, text);
    const docs = await reference(file);
    await docs.init();
    const app = Fastify();
    await app.register(swagger, { openapi: { info: { title: "t", version: "1" } } });
    await app.register(async (scope) => docs.register(scope, "/docs"));
    await app.ready();

    const get = await app.inject({ method: "GET", url: "/docs/js/scalar.js" });
    expect(get.statusCode).toBe(200);
    expect(get.headers["content-type"]).toBe("application/javascript; charset=utf-8");
    expect(get.headers["content-length"]).toBe(String(Buffer.byteLength(text)));
    expect(get.body).toBe(text);

    const head = await app.inject({ method: "HEAD", url: "/docs/js/scalar.js" });
    expect(head.statusCode).toBe(200);
    expect(head.headers["content-length"]).toBe(String(Buffer.byteLength(text)));
    expect(head.body).toBe("");
    await app.close();
  });
});
