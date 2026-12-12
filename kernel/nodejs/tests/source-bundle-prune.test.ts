import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildControllerFromSource } from "../src/controller-loaders/source-bundle-builder.js";

/** A use mark from before the reclamation window of a day. */
const twoDaysAgo = () => new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);

describe("a superseded source bundle", () => {
  let dir: string;
  let cacheRoot: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-bundle-prune-"));
    cacheRoot = path.join(dir, ".telo");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function build(name: string, text: string): Promise<string> {
    const entry = path.join(dir, `${name}.mjs`);
    fs.writeFileSync(entry, `export const create = () => "${text}";\n`);
    return path.dirname(await buildControllerFromSource(entry, cacheRoot));
  }

  it("stays while its mark is younger than a day, and is reclaimed by a later build once it is older", async () => {
    const first = await build("index", "one");
    const second = await build("index", "two");
    expect(second).not.toBe(first);
    // Superseded, and marked as used when it was.
    expect(fs.existsSync(first)).toBe(true);

    fs.utimesSync(first, twoDaysAgo(), twoDaysAgo());
    const third = await build("index", "three");
    expect(fs.existsSync(first)).toBe(false);
    expect(fs.existsSync(second)).toBe(true);
    expect(fs.existsSync(third)).toBe(true);
  });

  it("is never reclaimed while an index names it, however old its mark", async () => {
    const named = await build("other", "kept");
    fs.utimesSync(named, twoDaysAgo(), twoDaysAgo());
    await build("index", "one");
    await build("index", "two");
    expect(fs.existsSync(named)).toBe(true);
  });
});
