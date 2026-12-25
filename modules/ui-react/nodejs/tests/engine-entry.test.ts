import Fastify from "fastify";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { create, type AppResource } from "../src/app-controller.js";

const text = (written: string) => ({ text: written, context: null, lang: "en", computed: false });
const THEME = { provide: async () => ({ owner: "UiReact.Theme 'plain'", stylesheets: [], controls: [] }) };
const HOME = {
  snapshot: () => ({ path: "/", title: text("Home"), query: {}, assets: [] }),
  invoke: async () => ({ path: "/", title: text("Home"), query: {}, children: [] }),
  headerReads: () => new Set<string>(),
};
const RESOURCE = { kind: "UiReact.App", metadata: { name: "admin" }, title: text("Engine"), theme: THEME, router: { invoke: async () => ({ pages: [HOME], mounts: [], assets: [] }) } };

/** As much of a resource context as the application's start uses; the engine is installed at `root`, whatever its abi. */
function context(root: string, abi: string) {
  const entry = (specifier: string, file: string, digest: string, extra: Partial<{ siblings: string[]; abi: string }> = {}) => ({
    specifier,
    file: pathToFileURL(file).href,
    siblings: [],
    digest,
    abi: "ui_react-1",
    external: [],
    exports: [],
    ...extra,
  });
  const write = (name: string, body: string) => {
    const file = join(root, name);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, body);
    return file;
  };
  return {
    effect: () => ({ perform: async () => ({ dispose: async () => {} }) }),
    log: { error() {} },
    resolveControllerBrowserEntry: async (specifier: string) => entry(specifier, write(`${specifier.replace(/[^a-z]/g, "-")}.js`, "export {};"), specifier),
    resolveBuiltinBrowserEntry: async (specifier: string) =>
      entry(specifier, write("cel.mjs", "export const engine = 1;"), "sha256-engine", {
        siblings: [pathToFileURL(write("chunks/shared.mjs", "export const shared = 1;")).href],
        abi,
      }),
    createTypeValidator: () => ({ validate() {}, isValid: () => true }),
    resolveRef: (value: unknown) => value,
    declarationHandle: () => "handle",
    lookupSchema: () => ({}),
    resolveTimeZone: () => "UTC",
    translations: {
      fallback: "und",
      translate: (_tag: string, record: unknown) => record,
      keyed: () => ({ "Ui.Translations": { und: {} } }),
    },
  };
}

const scratch = () => mkdtempSync(join(tmpdir(), "ui-react-engine-"));

async function served(root: string) {
  const app = await create(RESOURCE as unknown as AppResource, context(root, "cel-1") as never);
  const server = Fastify();
  app.register(server, "/admin");
  await server.ready();
  const shell = await server.inject("/admin/");
  const imports = JSON.parse(/<script type="importmap">(.*?)<\/script>/s.exec(shell.body)![1]).imports as Record<string, string>;
  return { server, imports };
}

describe("the engine the application serves", () => {
  it("is the running telo's entry, mapped by its specifier and served with its files, immutable, at an address both replicas share", async () => {
    const first = await served(scratch());
    const second = await served(scratch());
    expect(first.imports["@telorun/cel"]).toMatch(/^\/admin\/_telo\/ui\/assets\/[0-9a-f]{64}\/cel\.mjs$/);
    expect(first.imports["@telorun/cel"]).toBe(second.imports["@telorun/cel"]);

    const module = await first.server.inject(first.imports["@telorun/cel"]);
    expect(module.statusCode).toBe(200);
    expect(module.headers["content-type"]).toBe("text/javascript");
    expect(module.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(module.body).toBe("export const engine = 1;");
    const chunk = await first.server.inject(first.imports["@telorun/cel"].replace("cel.mjs", "chunks/shared.mjs"));
    expect(chunk.body).toBe("export const shared = 1;");
    await first.server.close();
    await second.server.close();
  });

  it("is refused at start when its abi is not the one the renderer accepts", async () => {
    for (const abi of ["cel-2", "ui_react-1"]) {
      const app = await create(RESOURCE as unknown as AppResource, context(scratch(), abi) as never);
      const server = Fastify();
      app.register(server, "/admin");
      await expect(server.ready()).rejects.toMatchObject({
        code: "ERR_BROWSER_ENTRY_ABI_UNSUPPORTED",
        message: expect.stringContaining(`'${abi}', and this renderer accepts 'cel-1'`),
      });
    }
  });
});
