import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURES, HarnessHost, REPO } from "./harness.js";

/** The bun executable itself: on Windows `node_modules/.bin` holds only `.cmd` /
 *  `.ps1` shims for it, which `spawnSync` cannot run. */
function bunExecutable(): string {
  const manifest = createRequire(join(REPO, "package.json")).resolve("bun/package.json");
  return join(dirname(manifest), JSON.parse(readFileSync(manifest, "utf8")).bin.bun);
}

/** `telo check -o json` over one entry, as the CLI of this checkout runs it. */
function teloCheck(entry: string): Array<Record<string, unknown>> {
  const run = spawnSync(
    bunExecutable(),
    [join(REPO, "cli", "nodejs", "bin", "telo.ts"), "-o", "json", "check", "--no-cache-write", entry],
    { cwd: REPO, encoding: "utf8" },
  );
  if (run.error) throw new Error(`telo check could not start: ${run.error.message}`);
  if (!run.stdout) throw new Error(`telo check produced no payload: ${run.stderr}`);
  return JSON.parse(run.stdout).diagnostics;
}

const row = (d: { file: string; line: number; column: number; severity: string; code?: string }) =>
  `${d.file}:${d.line}:${d.column} ${d.severity} ${d.code ?? ""}`;

// Owners from the repo's own fixtures: diagnostics in the entry, in a library
// the entry imports, across a stdlib closure, and a clean module with a partial.
const ENTRIES = [
  "tests/__fixtures__/cel-typing-gaps.yaml",
  "tests/__fixtures__/extends-unknown-target.yaml",
  "tests/__fixtures__/library-variables/typo-app.yaml",
  "tests/__fixtures__/base-mismatch/telo.yaml",
  "tests/__fixtures__/stream-argument-mismatch.yaml",
  relative(REPO, join(FIXTURES, "billing", "telo.yaml")),
  relative(REPO, join(FIXTURES, "kind-not-text", "telo.yaml")),
  relative(REPO, join(FIXTURES, "missing-include", "telo.yaml")),
];

describe("published diagnostics", () => {
  it.each(ENTRIES)("equal telo check's for %s", async (entry) => {
    const host = new HarnessHost();
    await host.start();
    const path = join(REPO, entry);
    host.open(path);
    await host.published(path);

    const engine = [...host.diagnostics()].flatMap(([file, list]) =>
      list.map((d) =>
        row({
          file: relative(REPO, file),
          line: d.range.start.line + 1,
          column: d.range.start.character + 1,
          severity: d.severity === 1 ? "error" : "warning",
          code: d.code,
        }),
      ),
    );
    expect(engine.sort()).toEqual(teloCheck(entry).map((d) => row(d as never)).sort());
  });

  it("publishes data.configurations exactly as telo check -o json reports them", async () => {
    const entry = "tests/__fixtures__/configurations/dialect.yaml";
    const host = new HarnessHost();
    await host.start();
    const path = join(REPO, entry);
    host.open(path);
    await host.published(path);

    const published = (host.diagnostics().get(path) ?? []).map(
      (d) => (d.data as { configurations?: unknown } | undefined)?.configurations,
    );
    const checked = teloCheck(entry).map((d) => d.configurations);
    expect(published).toEqual([
      [{ "variables.dialect": "memory" }],
      [{ "variables.dialect": "memory" }],
      [{ "variables.dialect": "memory" }],
    ]);
    expect(published.sort()).toEqual(checked.sort());
  });

  // A module is analysed as a whole, so an edit to its owner can change what a
  // partial reports — and the partial's diagnostics are republished even though
  // nothing was typed into it.
  it("republishes another open document an edit affects", async () => {
    const host = new HarnessHost();
    await host.start();
    const owner = join(FIXTURES, "billing", "telo.yaml");
    const partial = join(FIXTURES, "billing", "handlers.yaml");
    host.open(owner);
    host.open(partial);
    await host.published(partial);
    expect(host.diagnostics().get(partial)).toEqual([]);

    host.change(owner, readFileSync(owner, "utf8").replace("  Ledger: ../ledger\n", ""));
    await host.published(partial, 2);
    expect(host.diagnostics().get(partial)!.map((d) => d.code)).toContain("UNDEFINED_KIND");
  });
});
