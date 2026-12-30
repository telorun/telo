// A host that loads `parent` over `cacheDir`, starts every manifest of `children`
// at once under `isolation`, and prints how each ended. argv: one JSON object.
import "./typescript-hooks.mjs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const { parent, children, isolation, cacheDir } = JSON.parse(process.argv[2]);
const { Kernel } = await import("../../../src/kernel.ts");
const { LocalFileSource } = await import("../../../src/manifest-sources/local-file-source.ts");
const { LocalManifestCacheSource } = await import("../../../src/manifest-sources/local-manifest-cache-source.ts");
const { KernelRuntimeSeam } = await import("../../../src/runtime-seam.ts");

const kernel = new Kernel({
  sources: [new LocalFileSource(), new LocalManifestCacheSource("", path.join(cacheDir, "manifests"))],
  env: {},
  childCommand: { command: process.execPath, args: [fileURLToPath(new URL("./entry.mjs", import.meta.url))] },
});
await kernel.load(parent, { cacheDir });
const seam = new KernelRuntimeSeam(kernel);
const ended = await Promise.all(
  children.map(async (child) => {
    const run = await seam.run(child, { isolation });
    let stderr = "";
    for await (const chunk of run.stderr) stderr += chunk;
    return { exitCode: await run.exitCode, stderr };
  }),
);
await kernel.teardown();
process.stdout.write(JSON.stringify(ended));
