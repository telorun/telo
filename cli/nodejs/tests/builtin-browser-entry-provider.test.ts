import { RuntimeError } from "@telorun/sdk";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  BROWSER_ENTRY_ASSET_PREFIX,
  builtinBrowserEntryProviderFor,
  type SeaModule,
} from "../src/browser-entries/builtin-browser-entry-provider.js";

const FILE = "telo-ui.mjs";
const BYTES = Buffer.from("export const entry = 1;\n");

function seaWith(assets: Record<string, Buffer>): SeaModule {
  return {
    isSea: () => true,
    getRawAsset(key: string) {
      const bytes = assets[key];
      if (!bytes) throw new Error(`no asset ${key}`);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    },
  };
}

let scratch: string;

beforeEach(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-browser-entry-")));
});

afterEach(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe("builtin browser entry provider (single-file executable)", () => {
  it("unpacks the embedded entry under the cache root the kernel passes", async () => {
    const provider = builtinBrowserEntryProviderFor(seaWith({ [`${BROWSER_ENTRY_ASSET_PREFIX}${FILE}`]: BYTES }));
    const directory = await provider({ specifier: "@telorun/ui", fileName: FILE, cacheRoot: scratch });

    expect(directory).toBeDefined();
    expect(path.dirname(path.dirname(directory as string))).toBe(scratch);
    expect(fs.readFileSync(path.join(directory as string, FILE))).toEqual(BYTES);
    expect(fs.existsSync(path.join(directory as string, `${FILE}.siblings.json`))).toBe(true);
  });

  it("answers undefined when the delivery carries no such entry", async () => {
    const provider = builtinBrowserEntryProviderFor(seaWith({}));
    const directory = await provider({ specifier: "@telorun/ui", fileName: FILE, cacheRoot: scratch });

    expect(directory).toBeUndefined();
    expect(fs.existsSync(path.join(scratch, "browser-entries"))).toBe(false);
  });

  it("throws an unavailable error naming the directory, with the write failure as its cause", async () => {
    // A file where the cache root must be a directory: the write cannot succeed.
    const blocker = path.join(scratch, "not-a-directory");
    fs.writeFileSync(blocker, "");
    const provider = builtinBrowserEntryProviderFor(seaWith({ [`${BROWSER_ENTRY_ASSET_PREFIX}${FILE}`]: BYTES }));

    const failure = await provider({ specifier: "@telorun/ui", fileName: FILE, cacheRoot: blocker }).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(RuntimeError);
    const error = failure as RuntimeError;
    expect(error.code).toBe("ERR_BROWSER_ENTRY_UNAVAILABLE");
    expect(error.message).toContain(path.join(blocker, "browser-entries"));
    expect(error.cause).toBeInstanceOf(Error);
    expect((error.cause as NodeJS.ErrnoException).code).toBe("ENOTDIR");
  });
});
