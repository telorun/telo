import {
  Loader,
  StaticAnalyzer,
  assembleGraphDiagnostics,
  collectModuleDocuments,
  flattenForAnalyzer,
  locateDiagnostic,
  type ManifestSource,
} from "@telorun/analyzer";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { RuntimeIsolation } from "@telorun/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nodeCelHandlers } from "../src/cel-handlers.js";
import { nodeHostVersions } from "../src/host-versions.js";
import { Kernel } from "../src/kernel.js";
import { childProcessesOf, until } from "./process-observation.js";
import { CHILD_COMMAND } from "./runtime-child-command.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { MemorySource } from "../src/manifest-sources/memory-source.js";
import { RuntimeCheckers } from "../src/runtime-checkers.js";
import { KernelRuntimeSeam } from "../src/runtime-seam.js";
import { defaultTransportRegistry } from "../src/transports/transport-registry.js";

/** Every isolation a check is served in; each contract below holds in both. */
const ISOLATIONS: RuntimeIsolation[] = ["none", "process"];

/** `source` checked over `sources` under `isolation`. */
function checkOver(isolation: RuntimeIsolation, source: string, ...sources: ManifestSource[]) {
  return new KernelRuntimeSeam(new Kernel({ childCommand: CHILD_COMMAND, sources, env: {} })).check(source, { isolation });
}

/** A diamond where `app` imports shared directly and through `sub`, at two
 *  versions — the shape `load()` reconciles, here to pin what `check()` reports
 *  about it.
 *
 *  Both edges must address the same versioned ref base: reconciliation groups by
 *  `refIdentity` (the ref with its version stripped), not by what a module
 *  declares its name to be, so two differently-named sources would be two
 *  groups and never a skew. */
function diamond(memory: MemorySource, high: string, low: string): void {
  memory.set(`shared@${high}`, `kind: Telo.Library\nmetadata:\n  name: shared\n  version: ${high}\n`);
  memory.set(`shared@${low}`, `kind: Telo.Library\nmetadata:\n  name: shared\n  version: ${low}\n`);
  memory.set(
    "sub",
    `kind: Telo.Library
metadata:
  name: sub
  version: 1.0.0
imports:
  SharedLow: memory://shared@${low}
`,
  );
  memory.set(
    "app",
    `kind: Telo.Application
metadata:
  name: DiamondApp
  version: 1.0.0
imports:
  SharedHigh: memory://shared@${high}
  Sub: memory://sub
`,
  );
}

describe.each(ISOLATIONS)("RuntimeSeam.check under isolation: %s", (isolation) => {
  it("reports a clean manifest as diagnostic-free", async () => {
    const memory = new MemorySource();
    memory.set("app", `kind: Telo.Application\nmetadata:\n  name: CleanApp\n  version: 1.0.0\n`);

    const result = await checkOver(isolation, "memory://app", memory);

    expect(result.loadError).toBeUndefined();
    expect(result.diagnostics).toEqual([]);
  });

  it("reports the parse error instead of analyzing the mangled tree", async () => {
    const memory = new MemorySource();
    memory.set(
      "app",
      `kind: Telo.Application
metadata:
  name: ParseFailApp
  version: 1.0.0
text: "unterminated
`,
    );

    const result = await checkOver(isolation, "memory://app", memory);

    // The unterminated quote swallows the rest of the doc, leaving a tree with a
    // stray `text` key. Analyzing it yields a SCHEMA_VIOLATION that exists only
    // because the parse failed — and the real parse error is absent entirely,
    // since parse findings never reach `analyze()`.
    expect(result.diagnostics.map((d) => d.code)).toEqual(["MANIFEST_PARSE_FAILED"]);
    expect(result.diagnostics[0].severity).toBe("error");
  });

  it("carries why an import is no text to whoever checks it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "telo-seam-text-"));
    try {
      writeFileSync(join(dir, "telo.yaml"), "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ./lib }\n");
      mkdirSync(join(dir, "lib"));
      writeFileSync(join(dir, "lib", "telo.yaml"), Buffer.from("# caf\xe9\n", "latin1"));

      const result = await checkOver(isolation, join(dir, "telo.yaml"), new LocalFileSource());

      expect(result.diagnostics.map((d) => d.message)).toEqual([
        `Cannot resolve import 'Lib' → './lib': ${pathToFileURL(join(dir, "lib", "telo.yaml")).href} exists but cannot be read: the byte 0xE9 at line 1, column 6 is not UTF-8, and a manifest is UTF-8 text; save the file as UTF-8, or name the manifest if this is another file.`,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("surfaces an incompatible major skew as an error", async () => {
    const memory = new MemorySource();
    diamond(memory, "2.0.0", "1.0.0");

    const result = await checkOver(isolation, "memory://app", memory);

    // `load()` refuses to boot this graph; `check()` must not call it clean.
    const conflict = result.diagnostics.find((d) => d.code === "MODULE_VERSION_CONFLICT");
    expect(conflict?.severity).toBe("error");
  });

  it("keeps analyzer findings alongside the merged loader findings", async () => {
    const memory = new MemorySource();
    diamond(memory, "2.0.0", "1.0.0");
    // A same-major hoist resolves silently, so the conflict case above is the
    // only version diagnostic reachable here; this pins that merging them does
    // not displace what `analyze()` itself found.
    memory.set(
      "app",
      `kind: Telo.Application
metadata:
  name: DiamondApp
  version: 1.0.0
imports:
  SharedHigh: memory://shared@2.0.0
  Sub: memory://sub
targets:
  - !ref NoSuchResource
`,
    );

    const result = await checkOver(isolation, "memory://app", memory);
    const codes = result.diagnostics.map((d) => d.code);

    expect(codes).toContain("MODULE_VERSION_CONFLICT");
    expect(codes.some((c) => c !== "MODULE_VERSION_CONFLICT")).toBe(true);
  });

  it("names the violated rule beside the code, and nothing where a finding is about none", async () => {
    const memory = new MemorySource();
    memory.set(
      "acme",
      `kind: Telo.Library
metadata: { name: Acme, version: 1.0.0 }
exports: { kinds: [Table] }
---
kind: Telo.Definition
metadata: { name: Table }
extends: Telo.Provider
controllers: ["pkg:npm/acme@1.0.0#Table"]
schema:
  type: object
  additionalProperties: false
  properties: { columns: { type: array, items: { type: string } }, key: { type: string } }
  x-telo-resource-rules:
    - { condition: !cel "self.key in self.columns", code: ACME_COLUMN_UNKNOWN, message: names no column. }
`,
    );
    memory.set("app", `kind: Telo.Application\nmetadata: { name: App, version: 1.0.0 }\nimports: { Acme: memory://acme }\n---\nkind: Acme.Table\nmetadata: { name: orders }\ncolumns: [id]\nkey: ide\n---\nkind: Acme.Tabel\nmetadata: { name: typo }\n`);

    const { diagnostics } = await checkOver(isolation, "memory://app", memory);

    expect(diagnostics.find((d) => d.code === "RESOURCE_RULE_VIOLATED")).toMatchObject({ rule: "ACME_COLUMN_UNKNOWN" });
    expect(diagnostics.find((d) => d.code === "UNDEFINED_KIND")).not.toHaveProperty("rule");
  });

  it("returns an unreadable entry as loadError, not a throw", async () => {
    const result = await checkOver(isolation, "memory://missing", new MemorySource());

    expect(result.loadError).toBeTruthy();
    expect(result.diagnostics).toEqual([]);
  });

  it("returns a failed import as its coded diagnostic at the import's line, with no loadError", async () => {
    const memory = new MemorySource();
    memory.set(
      "app",
      `kind: Telo.Application
metadata:
  name: App
imports:
  Lib: memory://absent
`,
    );

    const result = await checkOver(isolation, "memory://app", memory);

    expect(result.loadError).toBeUndefined();
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "INVALID_IMPORT_SOURCE",
        severity: "error",
        path: "imports.Lib",
        line: 4,
        message: expect.stringContaining("Cannot resolve import 'Lib' → 'memory://absent'"),
      }),
    ]);
  });
});

const FIXTURES = fileURLToPath(new URL("../../../tests/__fixtures__/", import.meta.url));

/** What `telo check` reports for a manifest: the shared assembler over the same
 *  load and analysis, each diagnostic located by the shared rule. */
async function assembled(source: string) {
  const graph = await new Loader(defaultTransportRegistry().sources(), {
    celHandlers: nodeCelHandlers,
  })
    .register(new LocalFileSource())
    .loadGraph(source, { desugarImports: true, migrate: true });
  const analysis = new StaticAnalyzer({ celHandlers: nodeCelHandlers }).analyze(
    flattenForAnalyzer(graph),
    { moduleDocuments: collectModuleDocuments(graph), hostVersions: nodeHostVersions() },
  );
  return assembleGraphDiagnostics(graph, analysis).diagnostics.map((d) => ({
    code: String(d.code),
    message: d.message,
    path: (d.data as { path?: string } | undefined)?.path,
    line: locateDiagnostic(graph, d)?.range.start.line,
  }));
}

describe.each(ISOLATIONS)("RuntimeSeam.check under isolation: %s over the import refusals", (isolation) => {
  it.each([
    ["check-run-agreement/builtin-vocabulary/telo.yaml", "INVALID_IMPORT_TARGET", "imports.Builtins", []],
    ["check-run-agreement/reserved-prefix/telo.yaml", "KIND_PREFIX_RESERVED", "imports.Lib", []],
    ["check-run-agreement/reserved-prefix/alias-telo/telo.yaml", "KIND_PREFIX_RESERVED", "imports.Telo", []],
    ["imports-an-application.yaml", "INVALID_IMPORT_TARGET", "imports.ForbiddenApp", []],
    // The target declares no module, which is also refused at its own file.
    ["imports-a-non-library.yaml", "INVALID_IMPORT_TARGET", "imports.NonLibrary", ["MODULE_DECLARATION_MISSING"]],
  ])("answers %s exactly as the shared assembler does", async (fixture, code, path, atTarget) => {
    const source = pathToFileURL(join(FIXTURES, fixture)).href;

    const result = await checkOver(isolation, source, new LocalFileSource());
    const expected = await assembled(source);

    expect(result.loadError).toBeUndefined();
    expect(expected).toEqual([
      ...atTarget.map((targetCode) => expect.objectContaining({ code: targetCode, line: 0 })),
      expect.objectContaining({ code, path, line: 5 }),
    ]);
    expect(
      result.diagnostics.map(({ code, message, path, line }) => ({ code, message, path, line })),
    ).toEqual(expected);
  });
});

describe("RuntimeCheckers teardown", () => {
  it("settles every check queued beyond the bound when the kernel is torn down", async () => {
    const memory = new MemorySource();
    memory.set("app", `kind: Telo.Application\nmetadata:\n  name: CleanApp\n  version: 1.0.0\n`);
    const kernel = new Kernel({ childCommand: CHILD_COMMAND, sources: [memory], env: {} });
    const checkers = new RuntimeCheckers(CHILD_COMMAND, kernel);

    const bound = availableParallelism();
    const checks = Array.from({ length: bound + 3 }, () =>
      checkers.check("memory://app", undefined, "kernel").then(
        () => "answered",
        (err: { code?: string }) => err.code,
      ),
    );
    await checkers.close();

    const settled = await Promise.all(checks);
    expect(settled.slice(bound)).toEqual(Array(3).fill("ERR_KERNEL_STATE_INVALID"));
  });
});

const CHILD_FIXTURES = fileURLToPath(new URL("./__fixtures__/runtime-child/", import.meta.url));

/** What a checking child wrote: its process id and the answer its check got. */
const answerIn = (file: string) => () =>
  existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as { pid: number; result: { diagnostics: Array<Record<string, unknown>>; loadError?: string } })
    : undefined;

/** The child-mode processes `pid` started — run children and checkers — leaving out helpers such as a bundler's service. */
const childKernelsOf = (pid: number) => childProcessesOf(pid).filter((started) => started.command.includes(CHILD_COMMAND.args[0]!));

// `/proc` is how a test reads which process started which; the pool is the same on every platform.
describe.skipIf(process.platform !== "linux")("RuntimeSeam.check asked by a child application", () => {
  const checked = pathToFileURL(join(FIXTURES, "imports-an-application.yaml")).href;
  let scratch: string;
  let kernel: Kernel;
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "telo-child-check-"));
    kernel = new Kernel({ childCommand: CHILD_COMMAND, sources: [new LocalFileSource()], env: {} });
  });
  afterEach(async () => {
    await kernel.teardown();
    rmSync(scratch, { recursive: true, force: true });
  });

  it("is answered by the root's checkers, for a child and a grandchild, exactly as telo check answers", async () => {
    const resultFile = join(scratch, "child.json");
    const grandchildResultFile = join(scratch, "grandchild.json");
    await new KernelRuntimeSeam(kernel).run(join(CHILD_FIXTURES, "check-middle.yaml"), {
      isolation: "process",
      inputs: { variables: { source: checked, resultFile, grandchildResultFile } },
    });
    const child = await until(answerIn(resultFile), 90_000, "the child's check");
    const grandchild = await until(answerIn(grandchildResultFile), 90_000, "the grandchild's check");

    const expected = await assembled(checked);
    for (const { result } of [child, grandchild]) {
      expect(result.loadError).toBeUndefined();
      expect(result.diagnostics.map(({ code, message, path, line }) => ({ code, message, path, line }))).toEqual(expected);
    }
    // Neither started a checker: the grandchild is the only kernel the child started.
    expect(childKernelsOf(child.pid).map((started) => started.pid)).toEqual([grandchild.pid]);
    expect(childKernelsOf(grandchild.pid)).toEqual([]);
    // Three kernels boot in processes of their own, and a checker beside them.
  }, 180_000);

  it("runs at most one checker per core for the whole tree, however many children of either isolation check at once", async () => {
    const bound = availableParallelism();
    const before = new Set(childKernelsOf(process.pid).map((started) => started.pid));
    const seam = new KernelRuntimeSeam(kernel);
    const resultFiles = Array.from({ length: bound + 2 }, (_, index) => join(scratch, `${index}.json`));
    for (const [index, resultFile] of resultFiles.entries()) {
      // Children in this process hand their process checks to this kernel too.
      const isolation = index % 2 === 0 ? "process" : "none";
      await seam.run(join(CHILD_FIXTURES, "check-holder.yaml"), { isolation, inputs: { variables: { source: checked, resultFile } } });
    }
    const answers = await Promise.all(resultFiles.map((file) => until(answerIn(file), 150_000, `${file}'s check`)));

    const children = new Set(answers.map((answer) => answer.pid));
    const checkers = childKernelsOf(process.pid).filter((started) => !before.has(started.pid) && !children.has(started.pid));
    expect(checkers.length).toBeGreaterThan(0);
    expect(checkers.length).toBeLessThanOrEqual(bound);
    // No child started a checker of its own.
    for (const answer of answers.filter((answer) => answer.pid !== process.pid)) expect(childKernelsOf(answer.pid)).toEqual([]);
    // One kernel per core and two more boot at once, beside as many checkers.
  }, 240_000);

  it("checks in the child's own process over its parent's sources, under isolation: none", async () => {
    const memory = new MemorySource();
    memory.set("checked", "kind: Telo.Application\nmetadata: { name: Checked }\n");
    const parent = new Kernel({ childCommand: CHILD_COMMAND, sources: [new LocalFileSource(), memory], env: {} });
    try {
      const resultFile = join(scratch, "child.json");
      await new KernelRuntimeSeam(parent).run(join(CHILD_FIXTURES, "check-holder.yaml"), {
        isolation: "process",
        inputs: { variables: { source: "memory://checked", resultFile, checkIsolation: "none" } },
      });
      const answer = await until(answerIn(resultFile), 90_000, "the child's check");
      expect(answer.result).toEqual({ diagnostics: [] });
      // Checked where it was asked: the child started no checker.
      expect(childKernelsOf(answer.pid)).toEqual([]);
    } finally {
      await parent.teardown();
    }
  }, 120_000);
});
