import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * Early controller loads through a whole kernel. `wait`'s creation holds until
 * some fixture controller module has loaded, and `thing` comes after it, so the
 * init loop passes `wait` only when `thing`'s controller was loaded ahead of the
 * loop — which needs the declaration to be read at load, and the kind's
 * definition to start the load as it registers.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(here, "__fixtures__/early-controller-loads");
const BOARD = Symbol.for("telo.tests.earlyControllerLoads");

/** What the fixture controller modules report to as they load. */
function installBoard(): { loaded: string[] } {
  const loaded: string[] = [];
  let first!: () => void;
  const firstLoad = new Promise<void>((resolve) => (first = resolve));
  (globalThis as Record<symbol, unknown>)[BOARD] = {
    firstLoad,
    loaded: (module: string) => {
      loaded.push(module);
      first();
    },
  };
  return { loaded };
}

const dirs: string[] = [];

afterEach(async () => {
  delete (globalThis as Record<symbol, unknown>)[BOARD];
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

/** `realpath` because Windows' 8.3 temp path percent-encodes into the module URL. */
async function writeApp(app: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-early-loads-")));
  dirs.push(dir);
  await fs.cp(FIXTURES, dir, { recursive: true });
  const appPath = path.join(dir, "app", "telo.yaml");
  await fs.mkdir(path.dirname(appPath));
  await fs.writeFile(appPath, app);
  return appPath;
}

async function run(appPath: string): Promise<void> {
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  await kernel.load(appPath);
  await kernel.start();
  expect(kernel.exitCode).toBe(0);
}

describe("early controller loads", () => {
  it("awaits the first fixture controller load, which the early load of the later-declared kind triggers", async () => {
    const board = installBoard();
    await run(
      await writeApp(`kind: Telo.Application
metadata: { name: EarlyApp, version: 1.0.0 }
imports:
  Gate: ../gate
  Bravo: ../bravo
---
kind: Gate.Wait
metadata: { name: wait }
---
kind: Bravo.Thing
metadata: { name: thing }
`),
    );
    expect(board.loaded).toEqual(["Bravo"]);
  });

  it("awaits the first fixture controller load, triggered by a kind an imported library declares", async () => {
    const board = installBoard();
    await run(
      await writeApp(`kind: Telo.Application
metadata: { name: EarlyApp, version: 1.0.0 }
imports:
  Stack: ../stack
`),
    );
    expect(board.loaded).toEqual(["Bravo"]);
  });

  it("awaits the first fixture controller load, which must be the kind the alias names, not a module named like it", async () => {
    const board = installBoard();
    await run(
      await writeApp(`kind: Telo.Application
metadata: { name: EarlyApp, version: 1.0.0 }
imports:
  Gate: ../gate
  Acme: ../bravo
  Other: ../acme
---
kind: Gate.Wait
metadata: { name: wait }
---
kind: Acme.Thing
metadata: { name: thing }
`),
    );
    expect(board.loaded).toEqual(["Bravo"]);
  });
});
