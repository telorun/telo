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

describe("Kernel.adoptWatchGeneration", () => {
  it("moves every read to the new generation and tells each listener once, in subscription order", () => {
    const kernel = new Kernel({ sources: [], watchGeneration: "g1" });
    const ctx = contextOf(kernel);
    const heard: string[] = [];
    ctx.onWatchGenerationChanged((g) => heard.push(`a:${g}`));
    contextOf(kernel).onWatchGenerationChanged((g) => heard.push(`b:${g}`));
    kernel.adoptWatchGeneration("g2");
    kernel.adoptWatchGeneration("g2");
    expect(heard).toEqual(["a:g2", "b:g2"]);
    expect(ctx.watchGeneration).toBe("g2");
    expect(kernel.watchGeneration).toBe("g2");
  });

  it("announces nothing outside a watch run and nothing for no candidate", () => {
    const heard: string[] = [];
    const plain = new Kernel({ sources: [] });
    contextOf(plain).onWatchGenerationChanged((g) => heard.push(g));
    plain.adoptWatchGeneration("g2");
    expect(plain.watchGeneration).toBeUndefined();
    const watched = new Kernel({ sources: [], watchGeneration: "g1" });
    contextOf(watched).onWatchGenerationChanged((g) => heard.push(g));
    watched.adoptWatchGeneration(undefined);
    expect(watched.watchGeneration).toBe("g1");
    expect(heard).toEqual([]);
  });

  it("stops calling a listener once it is unsubscribed, also while a delivery is running", () => {
    const kernel = new Kernel({ sources: [], watchGeneration: "g1" });
    const heard: string[] = [];
    let stopSecond = (): void => {};
    contextOf(kernel).onWatchGenerationChanged((g) => {
      heard.push(`first:${g}`);
      stopSecond();
    });
    stopSecond = contextOf(kernel).onWatchGenerationChanged((g) => heard.push(`second:${g}`));
    const stopThird = contextOf(kernel).onWatchGenerationChanged((g) => heard.push(`third:${g}`));
    stopThird();
    kernel.adoptWatchGeneration("g2");
    expect(heard).toEqual(["first:g2"]);
  });

  it("reports a throwing listener through the logger of its resource and still calls the others", () => {
    const kernel = new Kernel({ sources: [], watchGeneration: "g1" });
    const failing = contextOf(kernel);
    const records: unknown[] = [];
    Object.defineProperty(failing, "log", {
      value: { error: (...args: unknown[]) => records.push(args) },
    });
    const heard: string[] = [];
    failing.onWatchGenerationChanged(() => {
      throw new Error("boom");
    });
    contextOf(kernel).onWatchGenerationChanged((g) => heard.push(g));
    kernel.adoptWatchGeneration("g2");
    expect(heard).toEqual(["g2"]);
    expect(records).toHaveLength(1);
    expect(JSON.stringify((records[0] as unknown[])[2], (_k, v) => (v instanceof Error ? v.message : v))).toContain("boom");
  });
});
