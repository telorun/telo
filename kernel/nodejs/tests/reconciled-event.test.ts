import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

const app = (text: string, title = "Reconciled") => `kind: Telo.Application
metadata:
  name: ${title}
  version: 1.0.0
---
kind: Telo.Value
metadata:
  name: greet
value: { text: ${text} }
`;

async function booted(): Promise<{ kernel: Kernel; file: string; events: Array<Record<string, unknown>> }> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-reconciled-")));
  dirs.push(dir);
  const file = path.join(dir, "telo.yaml");
  await fs.writeFile(file, app("Hello"));
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  const events: Array<Record<string, unknown>> = [];
  kernel.on("Kernel.Reconciled", (event) => events.push(event.payload as Record<string, unknown>));
  await kernel.load(file);
  await kernel.boot();
  return { kernel, file, events };
}

describe("Kernel.Reconciled", () => {
  it("follows every successful reconcile, the empty one included, and never a restart-required one", async () => {
    const { kernel, file, events } = await booted();

    await kernel.reconcile();
    expect(events).toEqual([{ reinitialized: [], removed: [] }]);

    await fs.writeFile(file, app("Hi"));
    await kernel.reconcile();
    expect(events[1]).toEqual({ reinitialized: ["Telo.Value/greet"], removed: [] });

    await fs.writeFile(file, app("Hi", "Renamed"));
    const outcome = await kernel.reconcile();
    expect(outcome.restartRequired).toBeDefined();
    expect(events).toHaveLength(2);
  });
});
