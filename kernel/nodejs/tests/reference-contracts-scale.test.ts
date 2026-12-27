import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/** A group asks for the contract of each part it holds as it initializes. */
const here = path.dirname(fileURLToPath(import.meta.url));
const KINDS = path.resolve(here, "../../../tests/__fixtures__/check-run-agreement/chosen-inline/kinds");

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

async function bootMillis(parts: number): Promise<number> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-contracts-scale-")));
  dirs.push(dir);
  const file = path.join(dir, "telo.yaml");
  const written = Array.from({ length: parts }, (_, i) => `  - { kind: Parts.Leaf, text: t${i} }`).join("\n");
  await fs.writeFile(file, `kind: Telo.Application\nmetadata: { name: ContractsScale }\nimports: { Parts: ${KINDS} }\n---\nkind: Parts.Group\nmetadata: { name: group }\nparts:\n${written}\n`);
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {}, stdout: { write: () => true } as never });
  try {
    await kernel.load(file);
    const start = performance.now();
    await kernel.boot();
    return performance.now() - start;
  } finally {
    await kernel.teardown();
  }
}

it("boots a resource asking the contract of each reference it holds in time linear in them", async () => {
  await bootMillis(20);
  const small = await bootMillis(100);
  const large = await bootMillis(1000);
  // Generous: linear is ~10x for 10x the parts, quadratic ~100x.
  expect(large / small).toBeLessThan(15);
}, 280_000);
