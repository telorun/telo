import { describe, expect, it, vi } from "vitest";
import { Kernel } from "../src/kernel.js";
import { MemorySource } from "../src/manifest-sources/memory-source.js";
import { ResourceContextImpl } from "../src/resource-context.js";
import { KernelRuntimeSeam } from "../src/runtime-seam.js";

const contextOf = (kernel: Kernel) => new ResourceContextImpl(kernel, {} as never, { name: "probe" });

describe("ctx.watchGeneration", () => {
  it("is the string the kernel was built with, and undefined when it was built with none", () => {
    expect(contextOf(new Kernel({ sources: [], watchGeneration: "g1" })).watchGeneration).toBe("g1");
    expect(contextOf(new Kernel({ sources: [] })).watchGeneration).toBeUndefined();
  });

  it("is inherited by a child started through ctx.runtime, and a child of a plain run has none", async () => {
    const memory = new MemorySource();
    memory.set("child", "kind: Telo.Application\nmetadata: { name: Child }\n");
    const load = vi.spyOn(Kernel.prototype, "load");
    try {
      for (const generation of ["g7", undefined]) {
        load.mockClear();
        const parent = new Kernel({ sources: [memory], env: {}, watchGeneration: generation });
        const run = await new KernelRuntimeSeam(parent).run("memory://child");
        expect(await run.exitCode).toBe(0);
        expect(load.mock.contexts.map((kernel) => (kernel as Kernel).watchGeneration)).toEqual([generation]);
      }
    } finally {
      load.mockRestore();
    }
  });
});
