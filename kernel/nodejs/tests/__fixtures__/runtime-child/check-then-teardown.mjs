// A host whose only work is one check and its kernel's teardown: nothing else
// keeps its event loop alive while the idle checker is ended.
import "./typescript-hooks.mjs";
import { fileURLToPath } from "node:url";

const { Kernel } = await import("../../../src/kernel.ts");
const { MemorySource } = await import("../../../src/manifest-sources/memory-source.ts");
const { KernelRuntimeSeam } = await import("../../../src/runtime-seam.ts");

const memory = new MemorySource();
memory.set("app", "kind: Telo.Application\nmetadata: { name: App }\n");
const kernel = new Kernel({
  sources: [memory],
  env: {},
  childCommand: { command: process.execPath, args: [fileURLToPath(new URL("./entry.mjs", import.meta.url))] },
});
await kernel.load("memory://app");
await new KernelRuntimeSeam(kernel).check("memory://app", { isolation: "process" });
await kernel.teardown();
process.stdout.write("torn down");
