import * as engine from "@telorun/cel";
import * as source from "@telorun/message-format";
import { build } from "esbuild";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { loadVectors } from "../../../../message-format/nodejs/conformance/load-vectors.js";
import { runVectors, type MessageFormatCore } from "../../../../message-format/nodejs/conformance/vector-runner.js";

/**
 * The renderer browser entry as the kernel builds it — the entry's own
 * declaration (source, external list, exports) under the kernel's browser
 * build options — holds the message core every browser formats with: it
 * answers the core's conformance vectors as the package does, and it carries
 * the Unicode notice of the CLDR data inlined into it and the notices of the
 * highlighter, the markdown parser and the transcript's virtualizer.
 */
const manifest = parseAllDocuments(readFileSync(new URL("../../telo.yaml", import.meta.url), "utf8"), { logLevel: "silent" })[0].toJS();
const entry = manifest.exports.browser.find((each: { specifier: string }) => each.specifier === "@telorun/ui-react-renderer");

// The built entry runs React's production build, as a page does.
process.env.NODE_ENV = "production";

let directory: string;
let built: string;
let module: Record<string, unknown>;

beforeAll(async () => {
  // Built beside this package's dependencies, so the entry's external imports
  // resolve as a page's import map resolves them.
  directory = mkdtempSync(join(fileURLToPath(new URL("../node_modules/", import.meta.url)), ".renderer-entry-"));
  const result = await build({
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    splitting: true,
    conditions: ["source"],
    define: { "process.env.NODE_ENV": '"production"' },
    // The engine a page's import map supplies is not what this test runs: its names stand in, so the entry loads.
    external: entry.external.filter((specifier: string) => specifier !== "@telorun/cel"),
    plugins: [
      {
        name: "engine-stand-in",
        setup(build) {
          build.onResolve({ filter: /^@telorun\/cel$/ }, () => ({ path: "@telorun/cel", namespace: "engine" }));
          build.onLoad({ filter: /.*/, namespace: "engine" }, () => ({
            contents: Object.keys(engine)
              .map((name) => `export const ${name} = undefined;`)
              .join("\n"),
          }));
        },
      },
    ],
    entryPoints: { renderer: fileURLToPath(new URL(`../../${entry.source}`, import.meta.url)) },
    outdir: directory,
    logLevel: "silent",
  });
  expect(result.errors).toEqual([]);
  // The entry and the chunks it loads: the markdown renderer splits the build.
  built = readdirSync(directory)
    .filter((file) => file.endsWith(".js"))
    .map((file) => readFileSync(join(directory, file), "utf8"))
    .join("\n");
  module = await import(pathToFileURL(join(directory, "renderer.js")).href);
}, 60_000);

afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("the renderer entry as built", () => {
  it("exports every name it declares", () => {
    expect(Object.keys(module).sort()).toEqual([...entry.exports].sort());
  });

  it("answers the message core's conformance vectors as the core does", () => {
    const vectors = loadVectors();
    const report = runVectors(module as unknown as MessageFormatCore, vectors);
    expect(report.failures).toEqual([]);
    expect(report.counts).toEqual(runVectors(source, vectors).counts);
  });

  it("carries the Unicode license notice of the CLDR data it inlines", () => {
    expect(built).toMatch(/\/\*![^]*CLDR data \(Unicode CLDR, https:\/\/cldr\.unicode\.org\), used under this licence:[^]*SPDX-License-Identifier: Unicode-3\.0/);
  });

  it("carries the licence notices of the highlighter, the markdown parser, the transcript's virtualizer and the chart engine's scales it bundles", () => {
    expect(built).toMatch(/\/\*![^]*highlight\.js 11[^]*BSD-3-Clause[^]*Copyright \(c\) 2006, Ivan Sagalaev[^]*Copyright \(c\) Titus Wormer/);
    expect(built).toMatch(/\/\*![^]*TanStack Virtual[^]*MIT[^]*Copyright \(c\) 2021-present Tanner Linsley/);
    expect(built).toMatch(/\/\*![^]*d3-array[^]*ISC[^]*Copyright 2010-2026 Mike Bostock[^]*GeographicLib[^]*Copyright 2008-2012 Charles Karney/);
  });
});
