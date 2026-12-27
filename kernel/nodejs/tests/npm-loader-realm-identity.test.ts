import { celUint } from "@telorun/cel";
import { Stream } from "@telorun/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { realpathSync } from "fs";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { NpmControllerLoader, __testing__ } from "../src/controller-loaders/npm-loader.js";
import { ControllerEnvMissingError } from "../src/controller-loaders/napi-loader.js";
import { readKernelVersion } from "../src/runtime-versions.js";
import { remoteCacheRoot } from "../src/user-cache-root.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");

/** A controller delivered as an npm package, installed from its `local_path` so
 *  no test reaches the public registry. A fixture rather than a standard-library
 *  module, because a bundled module has no npm package for this loader. */
const FIXTURE_PURL =
  "pkg:npm/@telorun/npm-loader-fixture@latest?local_path=./kernel/nodejs/tests/__fixtures__/npm-controller#echo";

/** GitHub's Windows runners hand back an 8.3 SHORT path from os.tmpdir()
 *  (`C:\\Users\\RUNNER~1\\AppData\\Local\\Temp`). The `~` survives into the module
 *  URL the loader imports, where vite's resolver percent-encodes it to `%7E` and
 *  then cannot find the file. `realpathSync.native` is what expands a short name
 *  to its long form; the promises API has no `.native` variant. */
const TMP_ROOT = realpathSync.native(os.tmpdir());

/** The install roots published in the runner directory for `entryUrl`. */
async function rootsIn(entryUrl: string): Promise<string[]> {
  const runner = await __testing__.installRootIn(entryUrl);
  const names = await fs.readdir(runner, { withFileTypes: true });
  return names
    .filter((entry) => entry.isDirectory() && !entry.name.endsWith(".tmp"))
    .map((entry) => path.join(runner, entry.name))
    .sort();
}

/**
 * An npm-delivered controller imports `@telorun/sdk` and `@telorun/cel` through its
 * install root, whose `file:` dependencies are generated packages re-exporting what
 * the running kernel loaded, so one constructor of each class exists in the process.
 */
describe("NpmControllerLoader single-realm install", () => {
  let workDir: string;
  let manifestPath: string;
  let manifestUrl: string;

  beforeEach(async () => {
    workDir = await fs.mkdtemp(path.join(TMP_ROOT, "telo-realm-test-"));
    manifestPath = path.join(workDir, "manifest.yaml");
    await fs.writeFile(manifestPath, "kind: Telo.Application\nmetadata:\n  name: test\n");
    manifestUrl = pathToFileURL(manifestPath).toString();
  });

  afterEach(async () => {
    await fs.rm(workDir, { recursive: true, force: true });
  });

  it(
    "hands a controller the kernel's own SDK and CEL engine",
    async () => {
      const loader = new NpmControllerLoader({ entryUrl: manifestUrl });
      const fakeBaseUri = pathToFileURL(path.join(repoRoot, "fake-manifest.yaml")).toString();
      const { instance } = await loader.load(FIXTURE_PURL, fakeBaseUri);

      const controller = instance as unknown as { Stream: unknown; celUint: unknown };
      expect(controller.Stream).toBe(Stream);
      expect(controller.celUint).toBe(celUint);
    },
    { timeout: 60_000 },
  );

  it(
    "depends on generated realm packages inside the cache, at the kernel's version",
    async () => {
      const loader = new NpmControllerLoader({ entryUrl: manifestUrl });
      const fakeBaseUri = pathToFileURL(path.join(repoRoot, "fake-manifest.yaml")).toString();
      await loader.load(FIXTURE_PURL, fakeBaseUri);

      const npmBase = __testing__.computeInstallRoot(manifestUrl);
      const [installRoot] = await rootsIn(manifestUrl);
      const { dependencies } = JSON.parse(await fs.readFile(path.join(installRoot!, "package.json"), "utf8"));
      const [realm, ...others] = await fs.readdir(path.join(npmBase, "realm"));
      expect(others).toEqual([]);
      expect(realm).toMatch(/^[0-9a-f]{32}$/);
      for (const name of ["@telorun/sdk", "@telorun/cel"]) {
        expect(dependencies[name]).toBe(`file:../../realm/${realm}/${name}`);
        const manifest = JSON.parse(await fs.readFile(path.join(npmBase, "realm", realm!, name, "package.json"), "utf8"));
        expect(manifest).toMatchObject({ name, version: readKernelVersion() });
      }
    },
    { timeout: 60_000 },
  );

  it(
    "finds the installed root in a workspace copied to another place",
    async () => {
      const fakeBaseUri = pathToFileURL(path.join(repoRoot, "fake-manifest.yaml")).toString();
      await new NpmControllerLoader({ entryUrl: manifestUrl }).resolve(FIXTURE_PURL, fakeBaseUri);

      const elsewhere = `${workDir}-copied`;
      try {
        await fs.cp(workDir, elsewhere, { recursive: true, verbatimSymlinks: true });
        const copiedUrl = pathToFileURL(path.join(elsewhere, "manifest.yaml")).toString();
        const copied = await new NpmControllerLoader({ entryUrl: copiedUrl }).resolve(FIXTURE_PURL, fakeBaseUri);

        expect(copied.source).toBe("cache");
        expect(((await copied.importInstance()) as unknown as { Stream: unknown }).Stream).toBe(Stream);
      } finally {
        await fs.rm(elsewhere, { recursive: true, force: true });
      }
    },
    { timeout: 60_000 },
  );

  // Regression: a shared root used to be reinstalled in place — a realm change
  // rewrote its package.json and the install pruned every controller another
  // kernel was loading. A root is now never changed once published: another
  // dependency set is another root.
  it(
    "installs another dependency set as another root, leaving the published one as it is",
    async () => {
      const fakeBaseUri = pathToFileURL(path.join(repoRoot, "fake-manifest.yaml")).toString();
      await new NpmControllerLoader({ entryUrl: manifestUrl }).load(FIXTURE_PURL, fakeBaseUri);
      const [first] = await rootsIn(manifestUrl);
      const before = await fs.readFile(path.join(first!, "package.json"), "utf8");
      const beforeModules = (await fs.readdir(path.join(first!, "node_modules"))).sort();

      // Another version of the package is another alias, so another dependency set.
      const second = await new NpmControllerLoader({ entryUrl: manifestUrl }).resolve(
        FIXTURE_PURL.replace("@latest?", "@1.0.0?"),
        fakeBaseUri,
      );
      expect(second.source).toBe("local");
      expect(await second.importInstance()).toBeDefined();

      const roots = await rootsIn(manifestUrl);
      expect(roots).toHaveLength(2);
      expect(roots).toContain(first);
      expect(await fs.readFile(path.join(first!, "package.json"), "utf8")).toBe(before);
      expect((await fs.readdir(path.join(first!, "node_modules"))).sort()).toEqual(beforeModules);
    },
    { timeout: 120_000 },
  );

  it(
    "anchors http(s) and oci entry URLs in the per-user remote cache and materializes a working install root",
    async () => {
      // The per-user anchors move so the test doesn't pollute the developer's own cache.
      const cacheDir = await fs.mkdtemp(path.join(TMP_ROOT, "telo-remote-cache-"));
      const anchors = ["XDG_CACHE_HOME", "HOME", "LOCALAPPDATA"] as const;
      const saved = anchors.map((name) => process.env[name]);
      for (const name of anchors) process.env[name] = cacheDir;
      try {
        const entryUrl = "https://example.com/manifest.yaml";
        const loader = new NpmControllerLoader({ entryUrl });

        // baseUri = file:// so `local_path` resolves — in a real remote run
        // the baseUri would also be HTTP (registry-served definitions) and
        // the loader would fall through to a registry install. The root
        // computation is the same either way; using `local_path` here
        // keeps the test off the public npm registry.
        const fakeBaseUri = pathToFileURL(path.join(repoRoot, "fake-manifest.yaml")).toString();
        const result = await loader.load(
          FIXTURE_PURL,
          fakeBaseUri,
        );
        expect(result.instance).toBeDefined();

        // One base for every remote entry; within it, keyed by (runner, host platform) like every other.
        const runner = await __testing__.installRootIn(entryUrl);
        expect(runner.startsWith(path.join(remoteCacheRoot()!, "npm") + path.sep)).toBe(true);
        expect(remoteCacheRoot()!.startsWith(cacheDir)).toBe(true);
        expect(__testing__.computeInstallRoot("oci://ghcr.io/acme/app@1.0.0")).toBe(
          __testing__.computeInstallRoot(entryUrl),
        );

        // Sanity: the install root was actually published in that runner directory.
        const [root] = await rootsIn(entryUrl);
        const stat = await fs.stat(path.join(root!, "node_modules"));
        expect(stat.isDirectory()).toBe(true);
      } finally {
        anchors.forEach((name, i) => {
          if (saved[i] === undefined) delete process.env[name];
          else process.env[name] = saved[i];
        });
        await fs.rm(cacheDir, { recursive: true, force: true });
      }
    },
    { timeout: 60_000 },
  );

  it(
    "rejects unsupported entry URL schemes as env-missing so the dispatcher can fall back",
    async () => {
      // Anything that isn't file://, http://, https://, or a bare path is
      // env-missing rather than a hard error — the dispatcher uses this as
      // the signal to advance to a non-npm candidate.
      expect(() => __testing__.computeInstallRoot("ftp://example.com/manifest.yaml")).toThrow(
        ControllerEnvMissingError,
      );
      expect(() =>
        __testing__.computeInstallRoot("ftp://example.com/manifest.yaml"),
      ).toThrow(/scheme 'ftp' is not supported/);
    },
    { timeout: 10_000 },
  );

  it(
    "throws env-missing (not a hard error) when constructed without an entry URL",
    async () => {
      const loader = new NpmControllerLoader();
      const fakeBaseUri = pathToFileURL(path.join(repoRoot, "fake-manifest.yaml")).toString();
      try {
        await loader.load(
          FIXTURE_PURL,
          fakeBaseUri,
        );
        expect.fail("expected load() to throw");
      } catch (err) {
        expect(err).toBeInstanceOf(ControllerEnvMissingError);
      }
    },
    { timeout: 10_000 },
  );

  it(
    "skips re-running `npm install` on the same install state",
    async () => {
      const loader = new NpmControllerLoader({ entryUrl: manifestUrl });
      const fakeBaseUri = pathToFileURL(path.join(repoRoot, "fake-manifest.yaml")).toString();
      const purl = FIXTURE_PURL;

      const r1 = await loader.load(purl, fakeBaseUri);
      const r2 = await loader.load(purl, fakeBaseUri);

      // First call installs the root; second finds it published.
      expect(r2.source).toBe("cache");
      expect(r1.instance).toBeDefined();
      expect(r2.instance).toBeDefined();
    },
    { timeout: 60_000 },
  );
});
