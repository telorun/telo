import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { afterAll, describe, expect, it } from "vitest";

const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const defaults = fileURLToPath(new URL("../../conformance/defaults.json", import.meta.url));
const directory = mkdtempSync(join(tmpdir(), "visualization-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const builtins = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);
const refused: string[] = [];
const refuseBuiltins: Plugin = {
  name: "refuse-node-builtins",
  setup(at) {
    at.onResolve({ filter: /.*/ }, ({ path, importer }) => {
      if (!builtins.has(path)) return undefined;
      refused.push(`${importer} imports ${path}`);
      return { path, external: true };
    });
  },
};

const bundle = (contents: string, outfile: string) =>
  build({
    stdin: { contents, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "js" },
    bundle: true,
    outfile,
    platform: "browser",
    format: "esm",
    target: "es2024",
    conditions: ["browser", "source"],
    metafile: true,
    logLevel: "silent",
    plugins: [refuseBuiltins],
  });

// Each bundles the whole engine, which a busy machine takes longer over than a test is given.
describe("the engine in a browser", { timeout: 60_000 }, () => {
  it("bundles without a Node built-in or a call that compiles code, and brings nothing of a server with it", async () => {
    const outfile = join(directory, "engine.mjs");
    const { metafile } = await bundle(`export { prepareChart } from ${JSON.stringify(entry)};`, outfile);
    expect(refused).toEqual([]);
    // A call, not a member or a method that merely has the name.
    const written = readFileSync(outfile, "utf8");
    expect(written.match(/(?<![.\w])eval\s*\([^)]*\)(?!\s*\{)|(?<![.\w])Function\s*\([^)]*\)(?!\s*\{)/g)).toBeNull();
    // What loads a published drawing in a process has nothing to do in a page, which knows no address only a server computes.
    expect(written.match(/(?<![.\w])import\s*\((?!\s*["'])/g)).toBeNull();
    const [output] = Object.values(metafile.outputs);
    const shipped = Object.entries(output!.inputs).flatMap(([path, { bytesInOutput }]) => (bytesInOutput > 0 ? [path] : []));
    expect(shipped.filter((path) => /published-function-controller|published-reader|\/sdk\//.test(path))).toEqual([]);
  });

  it("lays a chart with a computed channel out where compiling code from text is refused", async () => {
    const outfile = join(directory, "drawn.mjs");
    await bundle(
      `import defaults from ${JSON.stringify(defaults)};
       import { prepareChart } from ${JSON.stringify(entry)};
       const number = { type: "integer" };
       const chart = prepareChart({
         ...defaults,
         row: { type: "object", properties: { a: number, b: number } },
         rows: [{ a: 1, b: 2 }],
         chart: { kind: "Visualization.Plot", marks: [{ kind: "Visualization.PointMark", x: { expression: "row.a + 1" }, y: { expression: "row.b * 2" } }] },
       });
       let refusal = "none";
       try { new Function("return 1")(); } catch (error) { refusal = error.name; }
       console.log(JSON.stringify([refusal, chart.layout(chart.texts.map(() => 10)).data[0].name]));`,
      outfile,
    );
    const printed = execFileSync(process.execPath, ["--disallow-code-generation-from-strings", outfile], { encoding: "utf8" });
    expect(JSON.parse(printed)).toEqual(["EvalError", "X: 2, Y: 4"]);
  });
});
