// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { bundledEnginePlugin } from "./vite-bundled-engine";

const dir = mkdtempSync(join(tmpdir(), "telo-engine-"));
const engineFile = join(dir, "language-server.mjs");
let server: ViteDevServer;

async function served(url: string) {
  const request = { url, headers: {} } as never;
  let status = 200;
  let body = "";
  await new Promise<void>((resolve) => {
    const response = {
      get statusCode() {
        return status;
      },
      set statusCode(value: number) {
        status = value;
      },
      setHeader: () => response,
      end: (text: string) => {
        body = String(text);
        resolve();
      },
    };
    server.middlewares(request, response as never, () => {
      status = 0;
      resolve();
    });
  });
  return { status, body };
}

const nameOf = async () => {
  const result = await server.transformRequest("virtual:telo-bundled-engine");
  return /"(engine\/language-server-[0-9a-f]+\.mjs)"/.exec(result!.code)![1]!;
};

beforeAll(async () => {
  writeFileSync(engineFile, "export const a = 1;");
  server = await createServer({
    root: dir,
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, watch: { usePolling: true, interval: 50 } },
    plugins: [bundledEnginePlugin({ engineFile })],
  });
});

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

it("names a rebuilt engine without a restart and answers 404 for the old name", async () => {
  const before = await nameOf();
  expect((await served(`/${before}`)).status).toBe(200);

  writeFileSync(engineFile, "export const a = 2;");
  await vi.waitFor(async () => expect(await nameOf()).not.toBe(before), { timeout: 10_000, interval: 100 });
  const after = await nameOf();
  expect((await served(`/${after}`)).status).toBe(200);
  expect((await served(`/${before}`)).status).toBe(404);
});
