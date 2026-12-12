// One process using a shared build cache, for the tests that race several
// against one another. argv: the mode, then one JSON object of its arguments.
// Prints one JSON line with what it did, and exits 0 when the work succeeded.
import "../runtime-child/typescript-hooks.mjs";
import { readdir, readFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const [mode, json] = process.argv.slice(2);
const args = JSON.parse(json);

const { BundleControllerLoader } = await import("../../../src/controller-loaders/bundle-loader.ts");
const { materializeStoredLayer } = await import("../../../src/bundle/layer-store.ts");

/** Resolve and import the working copy's controller, built from its source. */
async function loadController() {
  const loader = new BundleControllerLoader(args.cacheRoot);
  const resolved = await loader.resolve(args.purl, args.baseUri);
  const instance = await resolved.importInstance();
  if (typeof instance.create !== "function") throw new Error("the controller exports no create()");
  return instance;
}

if (mode === "hold") {
  // Loads the controller into an empty cache once, then keeps reading every
  // file of the builds and linked entries it was loaded from until stdin ends.
  const instance = await loadController();
  const files = [];
  for (const family of ["controller-src", "linked"]) {
    files.push(
      ...(await readdir(join(args.cacheRoot, family), { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile() && !entry.name.endsWith(".index.json"))
        .map((entry) => join(entry.parentPath, entry.name)),
    );
  }
  files.sort();
  const seen = new Set();
  let reads = 0;
  let open = true;
  createInterface({ input: process.stdin }).on("close", () => {
    open = false;
  });
  process.stdout.write(`${JSON.stringify({ created: instance.create(), files })}\n`);
  process.stdout.write("ready\n");
  while (open) {
    for (const file of files) seen.add(`${file}\0${await readFile(file, "utf8")}`);
    reads += 1;
    await new Promise((resolve) => setImmediate(resolve));
  }
  process.stdout.write(`${JSON.stringify({ reads, contents: seen.size })}\n`);
} else if (mode === "load") {
  // Loads the controller once.
  process.stdout.write(`${JSON.stringify({ created: (await loadController()).create() })}\n`);
} else if (mode === "rebuild") {
  // Edits the source and loads the controller again, `count` times.
  const created = [];
  for (let i = 0; i < args.count; i++) {
    writeFileSync(args.source, `export const create = () => "rebuild ${i}";\n`);
    created.push((await loadController()).create());
  }
  process.stdout.write(`${JSON.stringify({ created })}\n`);
} else if (mode === "layer") {
  // Materializes a stored layer through a fetcher over the bytes handed in.
  const files = args.files.map((file) => ({ name: file.name, content: Buffer.from(file.content, "base64") }));
  const stored = await materializeStoredLayer({
    cacheRoot: args.cacheRoot,
    pinnedRef: args.pinnedRef,
    layer: args.layer,
    transports: { fetchLayer: async () => files },
  });
  const content = await readFile(join(stored.dir, files[0].name), "utf8");
  process.stdout.write(`${JSON.stringify({ dir: stored.dir, content })}\n`);
} else {
  throw new Error(`unknown mode ${mode}`);
}
