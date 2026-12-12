// One process filling a shared `.telo/cache`, for the tests that race several
// against one another. argv: the mode, then one JSON object of its arguments.
// Prints one JSON line with what it did, and exits 0 when the work succeeded.
//
// Layers are served by a fetcher over the bytes the test hands in, through the
// `transports` door `ModuleArtifact` already takes; a blob listed in `block` is
// never answered, after "blocked" is printed, so the test can end the process
// in the middle of building a tree.
import "../runtime-child/typescript-hooks.mjs";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

const [mode, json] = process.argv.slice(2);
const args = JSON.parse(json);

const { ModuleArtifact } = await import("../../../src/bundle/module-artifact.ts");
const { NpmControllerLoader } = await import("../../../src/controller-loaders/npm-loader.ts");
const { writeOriginDigests } = await import("../../../src/manifest-sources/origin-digests.ts");

function artifactOf({ pinnedRef, dir, layers, files, block = [] }) {
  const transports = {
    fetchLayer: async (_ref, blob) => {
      if (block.includes(blob)) {
        process.stdout.write("blocked\n");
        return new Promise(() => undefined);
      }
      return files[blob].map((file) => ({ name: file.name, content: Buffer.from(file.content, "base64") }));
    },
  };
  return new ModuleArtifact({ pinnedRef, layers, dir, transports });
}

/** A digest of a directory's file names and contents, so a reader can tell
 *  whether it changed between two looks. */
async function digestOf(dir, prefix = "") {
  const hash = createHash("sha256");
  for (const entry of (await readdir(join(dir, prefix), { withFileTypes: true })).sort((a, b) =>
    a.name < b.name ? -1 : 1,
  )) {
    const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    hash.update(name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) hash.update(await digestOf(dir, name));
    else if (entry.isFile()) hash.update(await readFile(join(dir, name)));
  }
  return hash.digest("hex");
}

if (mode === "cold") {
  // A cold start: an npm-delivered controller and a layered module, at once.
  const artifact = artifactOf(args.module);
  const [npm, code, files] = await Promise.all([
    new NpmControllerLoader({ entryUrl: args.entryUrl }).load(args.purl, args.baseUri),
    artifact.materializeController({ format: "js" }),
    artifact.materializeModuleFiles(),
  ]);
  if (typeof npm.instance.create !== "function") throw new Error("the controller exports no create()");
  process.stdout.write(`${JSON.stringify({ controllerTree: code.layer.dir, filesTree: files.dir })}\n`);
} else if (mode === "hold") {
  // Keeps loading one controller from its published root until stdin ends,
  // recording what each load found.
  const sources = new Set();
  const digests = new Set();
  let iterations = 0;
  let open = true;
  createInterface({ input: process.stdin }).on("close", () => {
    open = false;
  });
  while (open) {
    const resolved = await new NpmControllerLoader({ entryUrl: args.entryUrl }).resolve(args.purl, args.baseUri);
    if (iterations === 0) await resolved.importInstance();
    sources.add(resolved.source);
    digests.add(await digestOf(args.root));
    iterations += 1;
    if (iterations === 1) process.stdout.write("ready\n");
    await new Promise((resolve) => setImmediate(resolve));
  }
  process.stdout.write(`${JSON.stringify({ iterations, sources: [...sources], digests: [...digests] })}\n`);
} else if (mode === "block") {
  await artifactOf(args.module).materializeController({ format: "js" });
} else if (mode === "tags") {
  for (let i = 0; i < args.count; i++) {
    await writeOriginDigests(args.manifestsDir, new Map([[`${args.prefix}@${i}`, args.digest]]));
  }
  process.stdout.write(`${JSON.stringify({ written: args.count })}\n`);
} else {
  throw new Error(`unknown mode ${mode}`);
}
