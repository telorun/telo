import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildBrowserEntries } from "../src/controller-loaders/browser-bundle-builder.js";
import { shippedJavaScriptFaults } from "../src/controller-loaders/shipped-javascript.js";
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
    write("node_modules/dep/lib/dep.js", "/*! dep © */\nmodule.exports = /*! inside dep */ () => 'dep'; // a comment");
    write("node_modules/built/package.json", '{ "name": "built", "version": "2.0.0", "main": "index.js" }');
    write("node_modules/built/index.js", "exports.built = 'x';");
    write("node_modules/built/index.js.LEGAL.txt", "/*! what built was built from */\n");
    write("module/src/own.cjs", "exports.own = 'café';");
    write("module/src/index.ts", 'import dep from "dep"; import { own } from "./own.cjs"; import { built } from "built"; export const create = () => dep() + own + built;');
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
      fs.readFileSync(controller.notices!, "utf8"),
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
    expect(first[0]).toContain('"dep@1.0.0/lib/dep.js"');

    const file = path.join(dir, "bundle.mjs");
    fs.writeFileSync(file, first[0]!);
    expect(((await import(file)) as { create: () => string }).create()).toBe("depcaféx");
  });

  it("is ASCII with no comment, and leaves every notice of what it inlines in a file of its own", async () => {
    const [code, notices] = await built("one");
    expect(shippedJavaScriptFaults(code!)).toEqual([]);
    expect(notices).toBe(
      [
        "Bundled license information:\n\ndep/lib/dep.js:\n  /*! dep © */",
        "/*! inside dep */",
        "built/index.js:\n/*! what built was built from */\n",
      ].join("\n\n"),
    );
  });

  it("is built again when a notice standing beside an inlined file changes", async () => {
    const source = path.join(checkout("one"), "src/index.ts");
    const build = () => buildControllerBundle(source, path.join(dir, "cache"), [], { portable: true });
    await build();
    fs.writeFileSync(path.join(dir, "one/node_modules/built/index.js.LEGAL.txt"), "/*! another license */\n");
    expect(fs.readFileSync((await build()).notices!, "utf8")).toContain("/*! another license */");
  });

  it("names no notices file when what it inlines carries none", async () => {
    const source = path.join(dir, "plain.ts");
    fs.writeFileSync(source, "export const create = () => 1; // plain");
    const bundle = await buildControllerBundle(source, path.join(dir, "cache"), [], { portable: true });
    expect(bundle.notices).toBeUndefined();
    expect(fs.readdirSync(path.dirname(bundle.path))).toEqual(["bundle.mjs"]);
  });

  it("refuses an import that builds a stylesheet, as the build a run loads does", async () => {
    fs.writeFileSync(path.join(dir, "page.css"), "body { color: red }");
    fs.writeFileSync(path.join(dir, "styled.ts"), 'import "./page.css"; export const create = () => 1;');
    const build = (portable: boolean) =>
      buildControllerBundle(path.join(dir, "styled.ts"), path.join(dir, "cache"), [], { portable });
    await expect(build(false)).rejects.toMatchObject({ code: "ERR_CONTROLLER_BUILD_FAILED" });
    await expect(build(true)).rejects.toMatchObject({ code: "ERR_CONTROLLER_BUILD_FAILED" });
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
