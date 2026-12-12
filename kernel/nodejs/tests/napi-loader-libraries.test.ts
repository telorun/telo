import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  NapiControllerLoader,
  __resetNapiLoaderForTest,
  napiLibraryIndexName,
} from "../src/controller-loaders/napi-loader.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");
/** A use mark from before the reclamation window of a day. */
const twoDaysAgo = () => new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);

describe("a napi controller's built library", () => {
  let dir: string;
  let crate: string;
  let cacheRoot: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-napi-libraries-"));
    // The fixture crate as a workspace of its own, so it can be edited.
    crate = path.join(dir, "napi-echo");
    fs.cpSync(path.join(here, "napi-echo"), crate, { recursive: true });
    fs.appendFileSync(path.join(crate, "Cargo.toml"), "\n[workspace]\n");
    fs.copyFileSync(path.join(repoRoot, "Cargo.lock"), path.join(crate, "Cargo.lock"));
    cacheRoot = path.join(dir, "cache");
  });

  afterEach(() => {
    __resetNapiLoaderForTest();
    // A loaded addon stays mapped until the process ends; Windows will not remove it.
    if (process.platform !== "win32") fs.rmSync(dir, { recursive: true, force: true });
  });

  const load = () =>
    new NapiControllerLoader(cacheRoot).load(
      "pkg:cargo/napi-echo?local_path=./napi-echo",
      pathToFileURL(path.join(dir, "telo.yaml")).href,
    );

  it(
    "is loaded from a directory named by its bytes, indexed per crate, and a library no index names is reclaimed once a day unused",
    async () => {
      const libraries = path.join(cacheRoot, "cargo", "napi", "libraries");
      // The kernel's canonical path is `fs.promises.realpath`'s, which expands a Windows 8.3 short name.
      const indexFile = path.join(libraries, napiLibraryIndexName(fs.realpathSync.native(crate)));
      const contents = () => fs.readdirSync(libraries).filter((name) => !name.endsWith(".index.json")).sort();
      const indexed = () => JSON.parse(fs.readFileSync(indexFile, "utf8")).key as string;

      const first = await load();
      expect((first.instance as { marker?: unknown }).marker).toBeUndefined();
      const [one] = contents();
      expect(one).toMatch(/^sha256-[0-9a-f]{64}$/);
      expect(fs.readdirSync(path.join(libraries, one!))).toEqual(["napi_echo.node"]);
      expect(indexed()).toBe(one);

      const rebuild = async (marker: number) => {
        fs.appendFileSync(path.join(crate, "src", "lib.rs"), `\n#[napi]\npub fn marker${marker}() -> u32 {\n  ${marker}\n}\n`);
        __resetNapiLoaderForTest();
        return (await load()).instance as unknown as Record<string, () => number>;
      };
      expect((await rebuild(2)).marker2!()).toBe(2);
      const [two] = contents().filter((name) => name !== one);
      // Superseded, and kept: its mark is fresh.
      expect(contents()).toEqual([one, two].sort());
      expect(indexed()).toBe(two);

      // A build no index names and nothing has used for two days.
      const stale = `sha256-${"0".repeat(64)}`;
      fs.mkdirSync(path.join(libraries, stale));
      fs.writeFileSync(path.join(libraries, stale, "napi_echo.node"), "old");
      fs.utimesSync(path.join(libraries, stale), twoDaysAgo(), twoDaysAgo());
      expect((await rebuild(3)).marker3!()).toBe(3);
      const [three] = contents().filter((name) => name !== one && name !== two && name !== stale);

      // The unused stale build is gone; the superseded ones were marked, so they stay.
      expect(contents()).toEqual([one, two, three].sort());
      expect(indexed()).toBe(three);
    },
    // Three real `cargo build`s of the fixture crate into a fresh target directory.
    420_000,
  );
});
