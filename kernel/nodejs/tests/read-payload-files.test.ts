import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { readPayloadFiles } from "../src/bundle/files-integrity.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("readPayloadFiles", () => {
  it("reads a directory far larger than the files it opens at once, each file in the order named", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-payload-files-"));
    dirs.push(dir);
    const names = Array.from({ length: 300 }, (_, index) => `file-${String(index).padStart(3, "0")}`);
    for (const name of names) fs.writeFileSync(path.join(dir, name), name);
    const files = await readPayloadFiles(dir, names);
    expect(files.map((file) => ("content" in file ? `${file.name}=${file.content.toString()}` : file.name))).toEqual(names.map((name) => `${name}=${name}`));
  });
});
