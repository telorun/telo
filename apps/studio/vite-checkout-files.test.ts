// @vitest-environment node
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { CHECKOUT_ENTRY_HEADER, CHECKOUT_FILE_CHANGED, checkoutPagePath } from "./src/loader/checkout-files-route";
import { checkoutFilesPlugin, readCheckout } from "./vite-checkout-files";

// `native` expands the 8.3 names of a Windows temp directory, as the server's `realpath` does.
const outside = realpathSync.native(mkdtempSync(join(tmpdir(), "telo-outside-")));
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "telo-checkout-")));
const manifest = join(root, "modules", "console", "telo.yaml");
let server: ViteDevServer;

beforeAll(async () => {
  mkdirSync(join(root, "modules", "console"), { recursive: true });
  writeFileSync(manifest, "kind: Telo.Library\n");
  writeFileSync(join(outside, "secret.txt"), "secret");
  symlinkSync(join(outside, "secret.txt"), join(root, "escape.txt"));
  symlinkSync(join(root, "modules", "console"), join(root, "console-link"));
  server = await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, watch: { usePolling: true, interval: 50 } },
    plugins: [checkoutFilesPlugin(root)],
  });
});

afterAll(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const routeTo = (path: string) => `/__telo/checkout${checkoutPagePath(path)}`;

async function served(url: string, method = "GET") {
  const request = { url, method, headers: {} } as never;
  const headers: Record<string, string> = {};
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
      setHeader: (name: string, value: string) => {
        headers[name] = value;
        return response;
      },
      end: (data?: Buffer | string) => {
        body = data === undefined ? "" : String(data);
        resolve();
      },
    };
    server.middlewares(request, response as never, () => {
      status = 0;
      resolve();
    });
  });
  return { status, headers, body };
}

it("answers a file, a directory's listing and nothing there, links followed inside the checkout", async () => {
  expect(await readCheckout(root, manifest)).toMatchObject({ status: 200, entry: "file", realPath: manifest });
  expect(await readCheckout(root, join(root, "console-link", "telo.yaml"))).toMatchObject({ status: 200, entry: "file" });
  const listing = await readCheckout(root, join(root, "modules"));
  expect(listing).toMatchObject({ status: 200, entry: "directory" });
  expect(JSON.parse(listing.body as string)).toEqual([{ name: "console", kind: "directory" }]);
  expect((await readCheckout(root, join(root, "modules", "nope.yaml"))).status).toBe(404);
});

it("refuses a path outside the checkout, and a link leading out of it", async () => {
  expect((await readCheckout(root, join(root, "..", "elsewhere"))).status).toBe(403);
  expect((await readCheckout(root, join(outside, "secret.txt"))).status).toBe(403);
  expect((await readCheckout(root, join(root, "escape.txt"))).status).toBe(403);
});

it("serves the route read-only, naming what it found", async () => {
  const file = await served(routeTo(manifest));
  expect(file).toMatchObject({ status: 200, body: "kind: Telo.Library\n" });
  expect(file.headers[CHECKOUT_ENTRY_HEADER]).toBe("file");
  const head = await served(routeTo(join(root, "modules")), "HEAD");
  expect(head).toMatchObject({ status: 200, body: "" });
  expect(head.headers[CHECKOUT_ENTRY_HEADER]).toBe("directory");
  expect((await served(routeTo(join(root, "missing")))).status).toBe(404);
  expect((await served(routeTo(manifest), "POST")).status).toBe(405);
});

it("tells the page when a file it read changes", async () => {
  const send = vi.spyOn(server.ws, "send");
  await served(routeTo(manifest));
  writeFileSync(manifest, "kind: Telo.Library\nmetadata: { name: Console }\n");
  await vi.waitFor(
    () =>
      expect(send).toHaveBeenCalledWith({
        type: "custom",
        event: CHECKOUT_FILE_CHANGED,
        data: { path: checkoutPagePath(manifest), change: "changed" },
      }),
    { timeout: 10_000, interval: 50 },
  );
}, 15_000);
