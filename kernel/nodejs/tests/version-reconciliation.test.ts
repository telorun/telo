import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { MemorySource } from "../src/manifest-sources/memory-source.js";

/** A diamond where `app` imports `shared` directly and through `sub`, at two
 *  versions. Both refs address the same location (`memory://shared`) and differ
 *  only in the version they pin — which is what makes them one module to
 *  reconcile. `sharedHigh`/`sharedLow` set the two versions. */
function diamond(memory: MemorySource, sharedHigh: string, sharedLow: string): void {
  memory.set(
    `shared@${sharedHigh}`,
    `kind: Telo.Library\nmetadata:\n  name: shared\n  version: ${sharedHigh}\n`,
  );
  memory.set(
    `shared@${sharedLow}`,
    `kind: Telo.Library\nmetadata:\n  name: shared\n  version: ${sharedLow}\n`,
  );
  memory.set(
    "sub",
    `kind: Telo.Library
metadata:
  name: sub
  version: 1.0.0
imports:
  SharedLow: memory://shared@${sharedLow}
`,
  );
  memory.set(
    "app",
    `kind: Telo.Application
metadata:
  name: DiamondApp
  version: 1.0.0
imports:
  SharedHigh: memory://shared@${sharedHigh}
  Sub: memory://sub
`,
  );
}

describe("kernel version reconciliation", () => {
  it("hoists a same-major skew and redirects runtime import resolution to the winner", async () => {
    const memory = new MemorySource();
    diamond(memory, "0.2.0", "0.1.0");

    const kernel = new Kernel({ sources: [memory], env: {} });
    await kernel.load("memory://app");

    const graph = kernel.getLoadedGraph();
    expect(graph?.overrides.get("memory://shared@0.1.0/telo.yaml")).toBe(
      "memory://shared@0.2.0/telo.yaml",
    );

    // The runtime seam: the import-controller re-resolves `sub`'s lower-version
    // import through `kernel.resolveImportUrl`, which must land on the winner so
    // it loads the same module the analyzer registered — not a colliding copy.
    expect(await kernel.resolveImportUrl("memory://sub/telo.yaml", "memory://shared@0.1.0")).toBe(
      "memory://shared@0.2.0/telo.yaml",
    );

    await kernel.start();
    expect(kernel.exitCode).toBe(0);
  });

  it("rejects an incompatible major mismatch at load", async () => {
    const memory = new MemorySource();
    diamond(memory, "2.0.0", "1.0.0");

    const kernel = new Kernel({ sources: [memory], env: {} });
    await expect(kernel.load("memory://app")).rejects.toThrow(/incompatible major/);
  });

  // The rejection has to name the import that has to change, not just the
  // module: the diagnostics carry the importing file and the `imports.<alias>`
  // field so a renderer resolves it to a line.
  it("attaches the offending import's manifest site to the rejection", async () => {
    const memory = new MemorySource();
    diamond(memory, "2.0.0", "1.0.0");

    const kernel = new Kernel({ sources: [memory], env: {} });
    const thrown = await kernel.load("memory://app").catch((err) => err);

    expect(thrown.diagnostics?.length).toBeGreaterThan(0);
    expect(thrown.diagnostics[0]).toMatchObject({
      code: "MODULE_VERSION_CONFLICT",
      origin: { path: expect.stringMatching(/^imports\./) },
    });
    expect(thrown.diagnostics[0].origin.filePath).toContain("memory://");
  });

  it("runs the newer version for a scoped import naming the older one", async () => {
    const memory = new MemorySource();
    memory.set("acme@1.1.0", acme("1.1.0", "newer"));
    memory.set("acme@1.0.0", acme("1.0.0", "older"));
    memory.set("app", scopingApp("  Acme: memory://acme@1.1.0\n", "memory://acme@1.0.0"));

    const kernel = await booted(memory);
    expect(await kernel.invoke({ kind: "Telo.Sequence", name: "asks" }, {})).toEqual({ answer: "newer" });
  });

  it("locates a scoped import's major conflict at the member inside its holder", async () => {
    const memory = new MemorySource();
    memory.set("acme@2.0.0", acme("2.0.0", "newer"));
    memory.set("acme@1.0.0", acme("1.0.0", "older"));
    memory.set("app", scopingApp("  Acme: memory://acme@2.0.0\n", "memory://acme@1.0.0"));

    const thrown = await new Kernel({ sources: [memory], env: {} }).load("memory://app").catch((err) => err);
    expect(thrown.code).toBe("ERR_MANIFEST_VALIDATION_FAILED");
    expect(thrown.diagnostics.map(({ code, origin }: any) => ({ code, origin }))).toMatchObject([
      {
        code: "MODULE_VERSION_CONFLICT",
        origin: { filePath: "memory://app/telo.yaml", path: "with[0]", resource: { kind: "Telo.Sequence", name: "asks" } },
      },
    ]);
  });

  // Published files the author can neither run nor edit.
  it.each([
    ["whose resource documents do not parse", `${acme("1.0.0", "older")}---\nkind: Telo.Value\nmetadata: { name: broken\nvalue: [\n`],
    ["whose owner fields are malformed", acme("1.0.0", "older").replace("exports:", "layers: { role: 7 }\nnative: 7\nexports:")],
  ])("runs beside a replaced version %s", async (_, replaced) => {
    const memory = new MemorySource();
    memory.set("acme@1.1.0", acme("1.1.0", "newer"));
    memory.set("acme@1.0.0", replaced);
    memory.set("app", scopingApp("  Acme: memory://acme@1.1.0\n", "memory://acme@1.0.0"));

    const kernel = await booted(memory);
    expect(await kernel.invoke({ kind: "Telo.Sequence", name: "asks" }, {})).toEqual({ answer: "newer" });
  });

  it("chooses again when the file of a replaced version is edited", async () => {
    const memory = new MemorySource();
    memory.set("acme@1.1.0", acme("1.1.0", "newer"));
    memory.set("acme@1.0.0", acme("1.0.0", "older"));
    memory.set("lib", "kind: Telo.Library\nmetadata: { name: Lib, version: 1.0.0 }\nimports: { Acme: memory://acme@1.0.0 }\n");
    memory.set("app", `${scopingApp("  Lib: memory://lib\n  Acme: memory://acme@1.1.0\n", "memory://acme@1.1.0")}${asking("reads", "!ref Acme.greet")}`);

    const kernel = await booted(memory);
    const reads = () => kernel.invoke({ kind: "Telo.Sequence", name: "reads" }, {});
    expect(await reads()).toEqual({ answer: "newer" });

    memory.set("acme@1.0.0", acme("1.2.0", "edited"));
    expect((await kernel.reconcile()).restartRequired).toBeUndefined();
    expect(await reads()).toEqual({ answer: "edited" });
    expect(await kernel.invoke({ kind: "Telo.Sequence", name: "asks" }, {})).toEqual({ answer: "edited" });
  });

  it("names the file of a replaced version among those a watching host watches", async () => {
    const memory = new MemorySource();
    memory.set("acme@1.1.0", acme("1.1.0", "newer"));
    memory.set("acme@1.0.0", acme("1.0.0", "older"));
    memory.set("app", scopingApp("  Acme: memory://acme@1.1.0\n", "memory://acme@1.0.0"));

    const kernel = await booted(memory);
    expect([...(await kernel.applicationFiles()).texts.keys()].sort()).toEqual([
      "memory://acme@1.0.0/telo.yaml",
      "memory://acme@1.1.0/telo.yaml",
      "memory://app/telo.yaml",
    ]);
  });
});

/** A library answering `says` through its exported `greet`. */
function acme(version: string, says: string): string {
  return `kind: Telo.Library
metadata: { name: Acme, version: ${version} }
exports: { resources: [greet] }
---
kind: Telo.Value
metadata: { name: greet }
value: { answer: ${says} }
`;
}

/** A sequence answering what `asked` answers. */
function asking(name: string, asked: string, scope = ""): string {
  return `---
kind: Telo.Sequence
metadata: { name: ${name} }
${scope}steps:
  - { name: ask, invoke: ${asked} }
outputs: { answer: !cel "steps.ask.result.answer" }
`;
}

/** An application of `imports` whose `asks` asks the library its scope imports from `source`. */
function scopingApp(imports: string, source: string): string {
  const scope = `with:\n  - { kind: Telo.Import, metadata: { name: Inner }, source: "${source}" }\n`;
  return `kind: Telo.Application
metadata: { name: App, version: 1.0.0 }
imports:
${imports}${asking("asks", "!ref Inner.greet", scope)}`;
}

const kernels: Kernel[] = [];
afterEach(async () => {
  for (const kernel of kernels.splice(0)) await kernel.teardown();
});

async function booted(memory: MemorySource): Promise<Kernel> {
  const kernel = new Kernel({ sources: [memory], env: {} });
  kernels.push(kernel);
  await kernel.load("memory://app");
  await kernel.boot();
  return kernel;
}
