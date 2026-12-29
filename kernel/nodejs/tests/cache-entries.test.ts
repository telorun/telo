import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { replaceIndexFile } from "../src/cache-entries.js";

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "telo-cache-entries-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

describe("replaceIndexFile", () => {
  // Windows refuses a rename over a file another writer is replacing.
  it("lets writers replacing one entry at once all succeed, leaving one whole entry and no temporary", async () => {
    const target = path.join(dir, "entry.json");
    for (let round = 0; round < 20; round++) {
      const contents = [0, 1, 2, 3].map((writer) => JSON.stringify({ round, writer }));
      await Promise.all(contents.map((content) => replaceIndexFile(target, content)));
      expect(contents).toContain(await fs.readFile(target, "utf8"));
    }
    expect(await fs.readdir(dir)).toEqual(["entry.json"]);
  });
});
