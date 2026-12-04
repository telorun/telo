import * as path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * A metric sink is unwound last, after the store it writes into: the last
 * interval it is owed is collected and flushed before any resource unwinds, so
 * an application stopping with an interval pending stores its last points while
 * the store is still open.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(here, "__fixtures__/metric-sink-store");

describe("a metric sink at teardown", () => {
  it("delivers its last interval before the store it holds is unwound", async () => {
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
    await kernel.load(path.join(FIXTURE, "telo.yaml"));
    await kernel.boot();
    await kernel.teardown();
    const { record } = await import(pathToFileURL(path.join(FIXTURE, "nodejs/sink.mjs")).href);
    expect(record.refused).toBe(0);
    expect(record.points).toBeGreaterThan(0);
  }, 120_000);
});
