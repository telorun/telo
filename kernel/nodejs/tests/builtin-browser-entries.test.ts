import { builtinBrowserEntries } from "@telorun/analyzer";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  builtinBrowserEntryFileName,
  checkPlacedBuiltinBrowserEntries,
  placeBuiltinBrowserEntries,
  resolveBuiltinBrowserEntryFiles,
  setBuiltinBrowserEntryProvider,
} from "../src/builtin-browser-entries.js";

const CEL = "@telorun/cel";
const FILE_NAME = builtinBrowserEntryFileName(CEL);

let scratch: string;
beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "telo-builtin-browser-"));
});
afterEach(() => {
  setBuiltinBrowserEntryProvider(undefined);
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe("the browser entries the running telo ships", () => {
  it("builds the engine from its sources in a checkout, honouring the archive's abi and exports", async () => {
    const files = await resolveBuiltinBrowserEntryFiles(CEL, path.join(scratch, "cache"), "probe");
    const [entry] = builtinBrowserEntries();
    expect(files.specifier).toBe(CEL);
    expect(files.abi).toBe("cel-1");
    expect(files.external).toEqual([]);
    expect(files.exports).toEqual([...entry!.exports]);
    expect(files.siblings).toEqual([]);
    expect(files.digest).toMatch(/^sha256-/);
    expect(fileURLToPath(files.file)).toContain(path.join(scratch, "cache", "browser-src"));
    const built = fs.readFileSync(fileURLToPath(files.file), "utf8");
    for (const name of entry!.exports) expect(built).toMatch(new RegExp(`\\b${name}\\b`));
  });

  it("serves the file a host's distribution carries ahead of building, with the same digest", async () => {
    const carried = path.join(scratch, "carried");
    await placeBuiltinBrowserEntries(carried, path.join(scratch, "cache"));
    expect(fs.readdirSync(carried).sort()).toEqual([`${FILE_NAME}.siblings.json`, FILE_NAME].sort());
    expect(await checkPlacedBuiltinBrowserEntries(carried, path.join(scratch, "cache"))).toEqual([]);
    setBuiltinBrowserEntryProvider(async () => carried);
    const fromProvider = await resolveBuiltinBrowserEntryFiles(CEL, undefined, "probe");
    const fromSource = await resolveBuiltinBrowserEntryFiles(CEL, path.join(scratch, "cache2"), "probe");
    expect(fromProvider.digest).toBe(fromSource.digest);
    expect(fileURLToPath(fromProvider.file)).toBe(path.join(carried, FILE_NAME));
  });

  it("refuses a placed file that is not what the engine builds", async () => {
    const carried = path.join(scratch, "carried");
    await placeBuiltinBrowserEntries(carried, path.join(scratch, "cache"));
    fs.appendFileSync(path.join(carried, FILE_NAME), "\n// drift\n");
    expect(await checkPlacedBuiltinBrowserEntries(carried, path.join(scratch, "cache"))).toEqual([
      `${FILE_NAME} is not what the built engine gives for '${CEL}'.`,
    ]);
  });

  it("refuses a specifier the release does not ship, naming the ones it does", async () => {
    await expect(resolveBuiltinBrowserEntryFiles("@demo/other", scratch, "probe")).rejects.toMatchObject({
      code: "ERR_BROWSER_ENTRY_UNKNOWN",
      message: expect.stringContaining(`It ships '${CEL}'`),
    });
  });

  it("refuses with the way out when the kernel has neither a provider nor a cache to build into", async () => {
    await expect(resolveBuiltinBrowserEntryFiles(CEL, undefined, "probe")).rejects.toMatchObject({
      code: "ERR_BROWSER_ENTRY_UNAVAILABLE",
      message: expect.stringContaining("setBuiltinBrowserEntryProvider"),
    });
  });
});
