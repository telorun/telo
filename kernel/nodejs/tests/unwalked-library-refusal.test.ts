import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * A library no load walked — one an import a controller builds at run time names —
 * is refused as a load refuses one that did not load as written: through the
 * library analysis host the import controller loads it with, since no manifest
 * names such an import.
 */
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("refuses a library whose kind's schema nests past the depth a validation follows", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "telo-unwalked-"));
  cleanups.push(() => fs.rm(dir, { recursive: true }));
  let schema = "{ type: string }";
  for (let level = 1; level < 100; level++) schema = `{ if: true, then: ${schema} }`;
  const entry = path.join(dir, "telo.yaml");
  const library = path.join(dir, "lib.yaml");
  await fs.writeFile(entry, "kind: Telo.Application\nmetadata: { name: Acme, version: 1.0.0 }\n");
  await fs.writeFile(
    library,
    `kind: Telo.Library\nmetadata: { name: Lib, version: 1.0.0 }\n---\nkind: Telo.Definition\nmetadata: { name: Parcel }\nextends: Telo.Operation\nschema: ${schema}\n`,
  );
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  cleanups.push(() => kernel.teardown());
  await kernel.load(entry, { cacheDir: null });
  await expect(kernel.libraryAnalysisHost().loadLibrary(library)).rejects.toMatchObject({ code: "ERR_SCHEMA_NESTING_EXCEEDED" });
});
