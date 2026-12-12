import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { ResourceContextImpl } from "../src/resource-context.js";
import { KernelRuntimeSeam } from "../src/runtime-seam.js";

const contextOf = (kernel: Kernel) => new ResourceContextImpl(kernel, {} as never, { name: "probe" });

describe("ctx.watchGeneration", () => {
  it("is the string the kernel was built with, and undefined when it was built with none", () => {
    expect(contextOf(new Kernel({ sources: [], watchGeneration: "g1" })).watchGeneration).toBe("g1");
    expect(contextOf(new Kernel({ sources: [] })).watchGeneration).toBeUndefined();
  });

  it("is inherited by a child started through ctx.runtime, and a child of a plain run has none", async () => {
    const child = fileURLToPath(new URL("./__fixtures__/runtime-child/watch-generation.yaml", import.meta.url));
    for (const generation of ["g7", undefined]) {
      const parent = new Kernel({ sources: [new LocalFileSource()], env: {}, watchGeneration: generation });
      const run = await new KernelRuntimeSeam(parent).run(child);
      let stdout = "";
      for await (const chunk of run.stdout) stdout += chunk;
      expect(await run.exitCode).toBe(0);
      expect(stdout).toBe(generation ?? "none");
    }
  });
});
