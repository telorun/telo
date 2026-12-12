// A parent process for the tests that end one: runs each child manifest given
// (argv: the manifest, then one JSON object of inputs per child) and lives
// until told on stdin how to end — `exit` (process.exit) or `throw` (an
// uncaught exception) — or until it is killed.
import "./typescript-hooks.mjs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const [manifest, ...inputs] = process.argv.slice(2);
const { Kernel } = await import("../../../src/kernel.ts");
const { LocalFileSource } = await import("../../../src/manifest-sources/local-file-source.ts");
const { KernelRuntimeSeam } = await import("../../../src/runtime-seam.ts");

const kernel = new Kernel({
  sources: [new LocalFileSource()],
  env: {},
  childCommand: { command: process.execPath, args: [fileURLToPath(new URL("./entry.mjs", import.meta.url))] },
});
const seam = new KernelRuntimeSeam(kernel);
for (const text of inputs) {
  const run = await seam.run(manifest, { isolation: "process", inputs: JSON.parse(text) });
  void (async () => {
    for await (const chunk of run.stderr) process.stderr.write(chunk);
  })();
  void (async () => {
    for await (const chunk of run.stdout) process.stderr.write(chunk);
  })();
}
const keepAlive = setInterval(() => undefined, 1 << 30);
createInterface({ input: process.stdin }).on("line", (line) => {
  if (line === "exit") process.exit(0);
  if (line === "throw") {
    clearInterval(keepAlive);
    setImmediate(() => {
      throw new Error("the parent crashed");
    });
  }
});
