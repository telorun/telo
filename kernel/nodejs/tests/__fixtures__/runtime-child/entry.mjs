// The host program a kernel test's children run in: the kernel from source, in
// child mode. `KernelOptions.childCommand` restarts this file.
import "./typescript-hooks.mjs";
import { fileURLToPath } from "node:url";

const { runChildProcess } = await import("../../../src/index.ts");
const code = await runChildProcess({ childCommand: { command: process.execPath, args: [fileURLToPath(import.meta.url)] } });
process.exit(code);
