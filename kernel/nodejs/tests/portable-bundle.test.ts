import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildBrowserEntries } from "../src/controller-loaders/browser-bundle-builder.js";
import { buildControllerBundle } from "../src/controller-loaders/source-bundle-builder.js";

/** A portable build: one text for one source, wherever the sources are and wherever it is built from. */
describe("a portable bundle", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-portable-")));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** A module whose code wraps a CommonJS file of its own and a hoisted dependency's. */
  function checkout(root: string): string {
    const write = (file: string, text: string) => {
      const target = path.join(dir, root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
    };
    write("node_modules/dep/package.json", '{ "name": "dep", "version": "1.0.0", "main": "lib/dep.js" }');
    write("node_modules/dep/lib/dep.js", "module.exports = () => 'dep';");
    write("module/src/own.cjs", "exports.own = 'café';");
    write("module/src/index.ts", 'import dep from "dep"; import { own } from "./own.cjs"; export const create = () => dep() + own;');
    write("module/src/page.ts", 'import "./page.css"; import dep from "dep"; export const page = () => dep();');
    write("module/src/page.css", "body { color: red }");
    return path.join(dir, root, "module");
  }

  async function built(root: string): Promise<string[]> {
    const moduleDir = checkout(root);
    const cache = path.join(dir, `cache-${path.basename(root)}`);
    const controller = await buildControllerBundle(path.join(moduleDir, "src/index.ts"), cache, [], { portable: true });
    const browser = await buildBrowserEntries(
      {
        moduleDir,
        external: [],
        portable: true,
        entries: [{ specifier: "page", source: path.join(moduleDir, "src/page.ts"), path: "out/page.js", exports: ["page"] }],
      },
      cache,
    );
    return [
      fs.readFileSync(controller.path, "utf8"),
      ...browser.files.map((file) => `${file}\n${fs.readFileSync(path.join(browser.directory, file), "utf8")}`),
    ];
  }

  it("is the same from another checkout and another working directory, and still runs", async () => {
    const first = await built("one");
    const cwd = process.cwd();
    process.chdir(dir);
    let second: string[];
    try {
      second = await built("elsewhere/deeper/two");
    } finally {
      process.chdir(cwd);
    }
    expect(second).toEqual(first);
    expect(first.join("\n")).not.toContain("../");
    expect(first[0]).toContain('"node_modules/dep/lib/dep.js"');

    const file = path.join(dir, "bundle.mjs");
    fs.writeFileSync(file, first[0]!);
    expect(((await import(file)) as { create: () => string }).create()).toBe("depcafé");
  });

  it("is kept apart from the build a run loads", async () => {
    const source = path.join(checkout("one"), "src/index.ts");
    const cache = path.join(dir, "cache");
    const loaded = await buildControllerBundle(source, cache);
    const portable = await buildControllerBundle(source, cache, [], { portable: true });
    expect(portable.path).not.toBe(loaded.path);
    expect(fs.readFileSync((await buildControllerBundle(source, cache)).path, "utf8")).toBe(fs.readFileSync(loaded.path, "utf8"));
  });
});
