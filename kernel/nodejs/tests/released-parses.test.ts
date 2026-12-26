import { findPositions, resolveRange, type LoadedGraph } from "@telorun/analyzer";
import { failureFramesOf } from "@telorun/sdk";
import * as fs from "fs/promises";
import * as v8 from "node:v8";
import * as vm from "node:vm";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * A booted application keeps no parsed YAML, and still says where a failure is
 * written: in the text it runs, or in the one a reconcile refused.
 */
v8.setFlagsFromString("--expose-gc");
const collect = vm.runInNewContext("gc") as () => void;

const APP = `kind: Telo.Application
metadata: { name: App }
imports: { Lib: ./lib }
---
kind: Telo.Sequence
metadata: { name: refuses }
steps:
  - name: refused
    throw: { code: NOT_TODAY, message: not today }
`;
const LIBRARY = `kind: Telo.Library
metadata: { name: Lib }
`;

let dir: string;
let kernel: Kernel;
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-released-parses-")));
  await fs.mkdir(path.join(dir, "lib"));
  await fs.writeFile(path.join(dir, "lib/telo.yaml"), LIBRARY);
  await fs.writeFile(path.join(dir, "telo.yaml"), APP);
  kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
});
afterEach(async () => {
  await kernel.teardown();
  await fs.rm(dir, { recursive: true, force: true });
});

const parsesOf = (graph: LoadedGraph): WeakRef<object>[] =>
  [...graph.modules.values()].flatMap(({ owner }) =>
    [...owner.documents, ...owner.astDocuments, ...owner.positions.map((each) => each.positionIndex)].map(
      (each) => new WeakRef<object>(each),
    ),
  );

/** The line the running application's failing step is reported at. */
async function failedLine(): Promise<number | undefined> {
  const error = await kernel.invoke("Telo.Sequence.refuses", {}).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toMatchObject({ code: "NOT_TODAY" });
  return failureFramesOf(error)[0]?.position?.line;
}

it("locates failures in the running text and in a refused one, with no parse kept", async () => {
  await kernel.load(path.join(dir, "telo.yaml"));
  const parses = parsesOf(kernel.getLoadedGraph()!);
  expect(parses.length).toBeGreaterThan(0);
  await kernel.boot();
  await expect.poll(() => (collect(), parses.filter((each) => each.deref()).length)).toBe(0);
  expect(await failedLine()).toBe(8);

  // Every line moves down three, and the step holds a key no step has.
  await fs.writeFile(path.join(dir, "telo.yaml"), `# one\n# two\n# three\n${APP.replace("throw:", "thrown:")}`);
  collect();
  expect(await failedLine()).toBe(8);

  const refused = await kernel.reconcile().then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(refused).toMatchObject({ code: "ERR_MANIFEST_VALIDATION_FAILED" });
  collect();
  const origin = kernel.failureDiagnostics(refused)[0]!.origin!;
  const place = { message: "", data: origin };
  expect(resolveRange(place, findPositions(kernel.failureGraph(refused)!, origin)!).start.line).toBe(10);
  expect(await failedLine()).toBe(8);
});
