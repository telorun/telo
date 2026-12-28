import type { ArtifactLayer } from "@telorun/analyzer";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  computeFilesIntegrity,
  readPayloadFile,
  type PayloadFile,
} from "../src/bundle/files-integrity.js";
import {
  LAYER_TREES_DIRECTORY,
  layerTreeName,
  ModuleArtifact,
  moduleArtifactFor,
  moduleDirectoryFor,
} from "../src/bundle/module-artifact.js";
import type { TransportRegistry } from "../src/transports/transport-registry.js";

const REF = "oci://reg.test/acme/demo@1.0.0#sha256-abc";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-artifact-test-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** A transport registry that serves canned layers by blob digest and counts the
 *  fetches, so a test can prove what was — and was not — transferred. */
function fakeTransports(byBlob: Record<string, PayloadFile[]>) {
  const fetched: string[] = [];
  const transports = {
    fetchLayer: async (_ref: string, blob: string) => {
      fetched.push(blob);
      const files = byBlob[blob];
      if (!files) throw new Error(`no such blob ${blob}`);
      return files;
    },
  } as unknown as TransportRegistry;
  return { transports, fetched };
}

async function layer(
  role: ArtifactLayer["role"],
  blobSuffix: string,
  files: PayloadFile[],
  selector?: ArtifactLayer["selector"],
): Promise<ArtifactLayer> {
  return {
    role,
    ...(selector ? { selector } : {}),
    blob: `sha256:${blobSuffix.repeat(64).slice(0, 64)}`,
    integrity: await computeFilesIntegrity(files),
  };
}

const file = (name: string, content: string): PayloadFile => ({
  name,
  content: Buffer.from(content),
});

describe("ModuleArtifact", () => {
  it("materializes the controller layer matching the host and extracts it", async () => {
    const files = [file("nodejs/c.mjs", "export const x = 1")];
    const js = await layer("controller", "1", files, { format: "js" });
    const { transports, fetched } = fakeTransports({ [js.blob]: files });

    const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [js], dir, transports });
    const result = await artifact.materializeController({ format: "js" });

    expect(result?.layer.files).toEqual(["nodejs/c.mjs"]);
    expect(path.dirname(result!.layer.dir)).toBe(path.join(dir, LAYER_TREES_DIRECTORY));
    expect(fs.readFileSync(path.join(result!.layer.dir, "nodejs/c.mjs"), "utf-8")).toBe("export const x = 1");
    expect(fetched).toEqual([js.blob]);
  });

  // Regression: the loader used to hand the *host* target here, so a lookup ran
  // `matchControllerLayer` (first match in declaration order). A module shipping
  // both a neutral and a constrained layer of one format then fetched whichever
  // came first, regardless of which candidate asked.
  it("materializes the layer whose selector matches exactly, not the first host match", async () => {
    const neutralFiles = [file("nodejs/any.mjs", "neutral")];
    const linuxFiles = [file("nodejs/linux.mjs", "linux")];
    const neutral = await layer("controller", "1", neutralFiles, { format: "js" });
    const linux = await layer("controller", "2", linuxFiles, {
      format: "js",
      os: "linux",
      arch: "amd64",
    });
    const { transports, fetched } = fakeTransports({
      [neutral.blob]: neutralFiles,
      [linux.blob]: linuxFiles,
    });

    // Neutral is declared first, so a host-match lookup would pick it.
    const artifact = new ModuleArtifact({
      pinnedRef: REF,
      layers: [neutral, linux],
      dir,
      transports,
    });
    const result = await artifact.materializeController({
      format: "js",
      os: "linux",
      arch: "amd64",
    });

    expect(result?.layer.files).toEqual(["nodejs/linux.mjs"]);
    expect(fetched).toEqual([linux.blob]);
  });

  // Regression: the asset path fetched only `assets`, so a module shipping static
  // files with no `assets:` declaration (everything in `common`) and no bundled
  // controller had no route to its own payload — Http.Static served an empty root.
  it("materializes assets and common together for a module-relative file read", async () => {
    const commonFiles = [file("public/index.html", "<h1>hi</h1>")];
    const common = await layer("common", "1", commonFiles);
    const { transports, fetched } = fakeTransports({ [common.blob]: commonFiles });

    const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [common], dir, transports });
    const tree = await artifact.materializeModuleFiles();

    expect(fetched).toEqual([common.blob]);
    expect(fs.readFileSync(path.join(tree.dir, "public/index.html"), "utf-8")).toBe("<h1>hi</h1>");
  });

  it("fetches no layer for a selector the artifact does not ship", async () => {
    const files = [file("nodejs/c.mjs", "x")];
    const js = await layer("controller", "1", files, { format: "js" });
    const { transports, fetched } = fakeTransports({ [js.blob]: files });

    const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [js], dir, transports });
    expect(
      await artifact.materializeController({ format: "napi", os: "linux", arch: "amd64" }),
    ).toBeUndefined();
    expect(fetched).toEqual([]);
  });

  // The sink rule: `common` holds what no candidate claimed, so it has to arrive
  // with any controller or an undeclared sidecar would be missing at import.
  it("materializes the common layer alongside a controller layer", async () => {
    const jsFiles = [file("nodejs/glue.mjs", "glue")];
    const commonFiles = [file("nodejs/mod.wasm", "wasm")];
    const js = await layer("controller", "1", jsFiles, { format: "js" });
    const common = await layer("common", "2", commonFiles);
    const { transports, fetched } = fakeTransports({
      [js.blob]: jsFiles,
      [common.blob]: commonFiles,
    });

    const artifact = new ModuleArtifact({
      pinnedRef: REF,
      layers: [js, common],
      dir,
      transports,
    });
    const resolved = await artifact.materializeController({ format: "js" });

    expect(fetched.sort()).toEqual([common.blob, js.blob].sort());
    expect(fs.existsSync(path.join(resolved!.layer.dir, "nodejs/mod.wasm"))).toBe(true);
  });

  it("leaves the asset layer untouched until something asks for it", async () => {
    const jsFiles = [file("nodejs/c.mjs", "x")];
    const assetFiles = [file("public/index.html", "<h1>hi</h1>")];
    const js = await layer("controller", "1", jsFiles, { format: "js" });
    const assets = await layer("assets", "2", assetFiles);
    const { transports, fetched } = fakeTransports({
      [js.blob]: jsFiles,
      [assets.blob]: assetFiles,
    });

    const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [js, assets], dir, transports });
    const code = await artifact.materializeController({ format: "js" });
    expect(fetched).toEqual([js.blob]);
    expect(code!.layer.files).toEqual(["nodejs/c.mjs"]);

    const files = await artifact.materializeModuleFiles();
    expect(fetched).toContain(assets.blob);
    expect(fs.readFileSync(path.join(files.dir, "public/index.html"), "utf-8")).toBe("<h1>hi</h1>");
  });

  // Another set is another tree: a published tree is never extracted into, so a
  // reader holding the controller tree never sees it change.
  it("materializes another set of layers as another tree, leaving the published one as it is", async () => {
    const jsFiles = [file("nodejs/c.mjs", "x")];
    const assetFiles = [file("public/index.html", "<h1>hi</h1>")];
    const js = await layer("controller", "1", jsFiles, { format: "js" });
    const assets = await layer("assets", "2", assetFiles);
    const { transports } = fakeTransports({ [js.blob]: jsFiles, [assets.blob]: assetFiles });

    const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [js, assets], dir, transports });
    const code = await artifact.materializeController({ format: "js" });
    const files = await artifact.materializeModuleFiles();

    expect(files.dir).not.toBe(code!.layer.dir);
    expect(fs.readdirSync(code!.layer.dir, { recursive: true }).map(String).sort()).toEqual(["nodejs", path.join("nodejs", "c.mjs")]);
    expect(fs.readdirSync(path.join(dir, LAYER_TREES_DIRECTORY)).sort()).toEqual(
      [path.basename(code!.layer.dir), path.basename(files.dir)].sort(),
    );
  });

  it("fetches a layer once — concurrent asks share one transfer", async () => {
    const files = [file("nodejs/c.mjs", "x")];
    const js = await layer("controller", "1", files, { format: "js" });
    const { transports, fetched } = fakeTransports({ [js.blob]: files });

    const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [js], dir, transports });
    await Promise.all(
      Array.from({ length: 5 }, () => artifact.materializeController({ format: "js" })),
    );
    // And again after they settled, to exercise the published tree.
    await artifact.materializeController({ format: "js" });

    expect(fetched).toEqual([js.blob]);
  });

  // What the CLI's progress trail keys on: a warm start does no work, so it must
  // not report a controller load as a transfer the user waited for.
  it("reports `transferred` only for the call that fetched the layer", async () => {
    const files = [file("nodejs/c.mjs", "x")];
    const js = await layer("controller", "1", files, { format: "js" });
    const { transports } = fakeTransports({ [js.blob]: files });

    const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [js], dir, transports });
    const cold = await artifact.materializeController({ format: "js" });
    expect(cold?.transferred).toBe(true);
    expect(cold?.layer.files).toEqual(["nodejs/c.mjs"]);

    // In-process: joined the memoized transfer, so it fetched nothing itself.
    expect((await artifact.materializeController({ format: "js" }))?.transferred).toBe(false);

    // A fresh handle over the same directory — the next `telo run` — finds the
    // published tree.
    const warm = new ModuleArtifact({ pinnedRef: REF, layers: [js], dir, transports });
    expect((await warm.materializeController({ format: "js" }))?.transferred).toBe(false);
  });

  // The controller layer can be warm while the common layer that rides along is
  // not; the caller is asking whether this resolve cost a transfer at all.
  it("reports `transferred` when only the common layer had to be fetched", async () => {
    const jsFiles = [file("nodejs/c.mjs", "x")];
    const commonFiles = [file("nodejs/side.wasm", "w")];
    const js = await layer("controller", "1", jsFiles, { format: "js" });
    const common = await layer("common", "2", commonFiles);
    const { transports } = fakeTransports({ [js.blob]: jsFiles, [common.blob]: commonFiles });

    const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [js], dir, transports });
    await artifact.materializeController({ format: "js" });

    const withCommon = new ModuleArtifact({
      pinnedRef: REF,
      layers: [js, common],
      dir,
      transports,
    });
    expect((await withCommon.materializeController({ format: "js" }))?.transferred).toBe(true);
  });

  it("hard-fails when a layer's contents do not match its pinned integrity", async () => {
    const declared = [file("nodejs/c.mjs", "the published bytes")];
    const js = await layer("controller", "1", declared, { format: "js" });
    // The registry answers with different content than the index pinned.
    const { transports } = fakeTransports({ [js.blob]: [file("nodejs/c.mjs", "tampered")] });

    const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [js], dir, transports });
    await expect(artifact.materializeController({ format: "js" })).rejects.toThrow(
      /Integrity check failed/,
    );
    // Verification runs before extraction, so no tree was published.
    expect(fs.readdirSync(path.join(dir, LAYER_TREES_DIRECTORY))).toEqual([]);
  });

  it("rejects a layer entry that escapes the module directory", async () => {
    const evil = [file("../escape.txt", "x")];
    const bad = await layer("assets", "1", evil);
    const { transports } = fakeTransports({ [bad.blob]: evil });

    const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [bad], dir, transports });
    await expect(artifact.materializeModuleFiles()).rejects.toThrow(
      /resolves outside the module's cache directory/,
    );
    expect(fs.existsSync(path.join(path.dirname(dir), "escape.txt"))).toBe(false);
  });

  describe("executable and link entries", () => {
    const nativeFiles: PayloadFile[] = [
      { name: "native/tool", content: Buffer.from("#!/bin/sh\n"), executable: true },
      file("native/libx.so.1.2", "elf"),
      { name: "native/libx.so.1", link: "libx.so.1.2" },
      { name: "native/libx.so", link: "./libx.so.1" },
    ];

    async function materialized() {
      const common = await layer("common", "1", nativeFiles);
      const { transports } = fakeTransports({ [common.blob]: nativeFiles });
      const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [common], dir, transports });
      const result = await artifact.materializeModuleFiles();
      return { common, names: result.files, tree: result.dir };
    }

    const onDisk = async (tree: string, names: string[]) =>
      computeFilesIntegrity(await Promise.all(names.map((name) => readPayloadFile(tree, name))));

    it("restores the executable bit and creates the links, so the layer revalidates from disk", async () => {
      const { common, names, tree } = await materialized();

      expect(fs.readlinkSync(path.join(tree, "native/libx.so.1"))).toBe("libx.so.1.2");
      expect(fs.readFileSync(path.join(tree, "native/libx.so"), "utf-8")).toBe("elf");
      // Windows keeps no execute bit, so neither the bit nor a digest over it
      // reads back there.
      if (process.platform !== "win32") {
        expect(fs.statSync(path.join(tree, "native/tool")).mode & 0o111).not.toBe(0);
        expect(fs.statSync(path.join(tree, "native/libx.so.1.2")).mode & 0o111).toBe(0);
        expect(await onDisk(tree, names)).toBe(common.integrity);
      }
    });

    // Every assertion compares against a digest over the execute bit, which
    // Windows does not keep, so there each would pass whatever the disk held.
    it.skipIf(process.platform === "win32")("fails revalidation when a file lost its bit, or a link was repointed or replaced", async () => {
      const { common, names, tree } = await materialized();
      const tool = path.join(tree, "native/tool");
      const link = path.join(tree, "native/libx.so.1");

      fs.chmodSync(tool, 0o644);
      expect(await onDisk(tree, names)).not.toBe(common.integrity);
      fs.chmodSync(tool, 0o755);

      fs.rmSync(link);
      fs.symlinkSync("./libx.so.1.2", link);
      expect(await onDisk(tree, names)).not.toBe(common.integrity);

      fs.rmSync(link);
      fs.writeFileSync(link, "elf");
      expect(await onDisk(tree, names)).not.toBe(common.integrity);
    });

    it("refuses a link that escapes, names a file outside its layer, or dangles", async () => {
      const files: PayloadFile[] = [
        file("lib/real.so", "elf"),
        { name: "lib/escape.so", link: "../../outside.so" },
        { name: "lib/absolute.so", link: "/usr/lib/libc.so" },
        { name: "lib/elsewhere.so", link: "../public/index.html" },
        { name: "lib/loop.so", link: "loop2.so" },
        { name: "lib/loop2.so", link: "loop.so" },
      ];
      const bad = await layer("common", "1", files);
      const { transports } = fakeTransports({ [bad.blob]: files });

      const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [bad], dir, transports });
      const error = await artifact.materializeModuleFiles().then(
        () => undefined,
        (err: unknown) => err as { code?: string; message: string },
      );
      expect(error?.code).toBe("ERR_MODULE_LAYER_INVALID");
      const message = error!.message;
      expect(message).toContain("'lib/escape.so' → '../../outside.so': escapes the module directory");
      expect(message).toContain("'lib/absolute.so' → '/usr/lib/libc.so': is absolute");
      expect(message).toContain(
        "'lib/elsewhere.so' → '../public/index.html': names 'public/index.html', which no file of the layer has",
      );
      expect(message).toContain("'lib/loop.so' → 'loop2.so': forms a cycle through 'lib/loop2.so'");
      expect(message).not.toContain("lib/real.so");
      // Refused before extraction, so no tree was published.
      expect(fs.readdirSync(path.join(dir, LAYER_TREES_DIRECTORY))).toEqual([]);
    });

    // A link standing where a later entry needs a directory redirected that
    // entry's removal and write out of the module directory.
    it("refuses a layer whose entries run through a link, writing nothing outside", async () => {
      const moduleDir = path.join(dir, "a", "b", "module");
      fs.mkdirSync(moduleDir, { recursive: true });
      const files: PayloadFile[] = [
        file("b/x", "x"),
        { name: "p/q/c", link: "../../b" },
        { name: "p/q/c/e", link: "../../../victim" },
        file("p/q/c/e/pwned", "pwned"),
        file("b", "b"),
        file("victim", "v"),
      ];
      const crafted = await layer("common", "1", files);
      const { transports } = fakeTransports({ [crafted.blob]: files });

      const artifact = new ModuleArtifact({
        pinnedRef: REF,
        layers: [crafted],
        dir: moduleDir,
        transports,
      });
      const error = await artifact.materializeModuleFiles().then(
        () => undefined,
        (err: unknown) => err as { code?: string; message: string },
      );
      expect(error?.code).toBe("ERR_MODULE_LAYER_INVALID");
      expect(error?.message).toContain(
        "'b/x': runs through 'b', another entry of the layer, as a directory",
      );
      expect(error?.message).toContain(
        "'p/q/c/e': runs through 'p/q/c', another entry of the layer, as a directory",
      );
      // Unguarded, the write lands at `a/victim/pwned`, two levels above the module.
      const outside = fs
        .readdirSync(dir, { recursive: true })
        .map(String)
        .filter((entry) => !path.join(dir, entry).startsWith(moduleDir + path.sep));
      expect(outside.sort()).toEqual(["a", path.join("a", "b"), path.join("a", "b", "module")]);
      expect(fs.readdirSync(path.join(moduleDir, LAYER_TREES_DIRECTORY))).toEqual([]);
    });
  });

  // A native layer is reached by name alone (`resolveNativeFile`) or by a warm;
  // resolving a controller, a library or a module file never fetches one.
  it("loads an index carrying native layers and fetches none for code or module files", async () => {
    const jsFiles = [file("nodejs/c.mjs", "x")];
    const nativeFiles = [file("native/linux/addon.node", "elf")];
    const commonFiles = [file("README.md", "hi")];
    const js = await layer("controller", "1", jsFiles, { format: "js" });
    const linux = { format: "node", os: "linux", arch: "amd64", abi: "node-137" };
    const native = await layer("native", "2", nativeFiles, linux);
    const common = await layer("common", "3", commonFiles);

    const { transports, fetched } = fakeTransports({
      [js.blob]: jsFiles,
      [native.blob]: nativeFiles,
      [common.blob]: commonFiles,
    });
    const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [js, native, common], dir, transports });
    await artifact.materializeController({ format: "js" });
    await artifact.materializeController(linux);
    await artifact.materializeLibrary(linux);
    await artifact.materializeModuleFiles();

    expect(fetched.sort()).toEqual([common.blob, js.blob].sort());
  });

  it("warms every browser layer whatever the target, and fetches one only when asked", async () => {
    const jsFiles = [file("nodejs/c.mjs", "x")];
    const plainFiles = [file("browser/shell.js", "export {}")];
    const abiFiles = [file("browser/badges.js", "export {}")];
    const js = await layer("controller", "1", jsFiles, { format: "js" });
    const plain = await layer("browser", "2", plainFiles, { format: "esm" });
    const withAbi = await layer("browser", "3", abiFiles, { format: "esm", abi: "ui-1" });

    const { transports, fetched } = fakeTransports({
      [js.blob]: jsFiles,
      [plain.blob]: plainFiles,
      [withAbi.blob]: abiFiles,
    });
    const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [js, plain, withAbi], dir, transports });

    // A target naming another platform and no abi still warms both: a browser
    // layer is the same file everywhere, and its abi is the page's.
    const plan = artifact.warmPlan({ os: "darwin", arch: "arm64" });
    expect(plan.layers.map((l) => l.blob)).toEqual([js.blob, plain.blob, withAbi.blob]);
    expect(plan.undetermined).toEqual([]);

    await artifact.materializeController({ format: "js" });
    expect(fetched).toEqual([js.blob]);
    await expect(artifact.materializeBrowser({ format: "esm", abi: "ui-1" })).resolves.toMatchObject({
      files: ["browser/badges.js"],
    });
    expect(fetched).toEqual([js.blob, withAbi.blob]);
    expect(await artifact.materializeBrowser({ format: "esm", abi: "ui-2" })).toBeUndefined();
  });

  it("builds a browser layer's tree again where one of an earlier layout stands", async () => {
    const files = [file("browser/badges.js", "export {}")];
    const badges = await layer("browser", "2", files, { format: "esm" });
    const earlier = path.join(dir, LAYER_TREES_DIRECTORY, layerTreeName(REF, [badges.blob]));
    fs.mkdirSync(path.join(earlier, "browser"), { recursive: true });
    fs.writeFileSync(path.join(earlier, "browser/badges.js"), "export {}");

    const { transports } = fakeTransports({ [badges.blob]: files });
    const layerDir = (await new ModuleArtifact({ pinnedRef: REF, layers: [badges], dir, transports }).materializeBrowser({ format: "esm" }))!.dir;
    expect(layerDir).not.toBe(earlier);
    expect(JSON.parse(fs.readFileSync(path.join(layerDir, "package.json"), "utf8"))).toEqual({ type: "module" });
  });

  it("retries after a transient fetch failure rather than caching the rejection", async () => {
    const files = [file("nodejs/c.mjs", "x")];
    const js = await layer("controller", "1", files, { format: "js" });
    let attempts = 0;
    const transports = {
      fetchLayer: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("network blip");
        return files;
      },
    } as unknown as TransportRegistry;

    const artifact = new ModuleArtifact({ pinnedRef: REF, layers: [js], dir, transports });
    await expect(artifact.materializeController({ format: "js" })).rejects.toThrow("network blip");
    await expect(artifact.materializeController({ format: "js" })).resolves.toMatchObject({
      layer: { files: ["nodejs/c.mjs"] },
    });
    expect(attempts).toBe(2);
  });
});

describe("moduleArtifactFor", () => {
  it("returns nothing for a module with no payload layers", () => {
    const { transports } = fakeTransports({});
    expect(
      moduleArtifactFor({
        pinnedRef: REF,
        layers: [],
        nativeDirectories: [],
        moduleDir: dir,
        transports,
      }),
    ).toBeUndefined();
  });

  it("returns nothing for a module this cache cannot place (a local file:// module)", async () => {
    const files = [file("nodejs/c.mjs", "x")];
    const js = await layer("controller", "1", files, { format: "js" });
    const { transports } = fakeTransports({});
    expect(
      moduleArtifactFor({ pinnedRef: REF, layers: [js], nativeDirectories: [], moduleDir: null, transports }),
    ).toBeUndefined();
  });

  it("anchors the module directory on the directory it is handed", async () => {
    const files = [file("nodejs/c.mjs", "x")];
    const js = await layer("controller", "1", files, { format: "js" });
    const { transports } = fakeTransports({});
    const artifact = moduleArtifactFor({
      pinnedRef: REF,
      layers: [js],
      nativeDirectories: [],
      moduleDir: dir,
      transports,
    });
    expect(artifact?.directory).toBe(dir);
  });
});

// Regression: placement used to be derived from the canonical `source`, which
// diverges from the pinned ref the moment the manifest cache is warm —
// `LocalManifestCacheSource` serves a hit as a `file://` URL that no transport
// claims, so `cacheCoords` returned null, no artifact was built, and every OCI
// module silently lost lazy materialization from the second run onward.
describe("moduleDirectoryFor", () => {
  const PINNED = "oci://ghcr.io/acme/demo@1.0.0#sha256-Ab3cDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-ab";

  it("places a module identically whether the manifest came from the network or the cache", () => {
    const manifests = path.join(dir, "manifests");
    const digest = `sha256:${"cd".repeat(32)}`;
    const cold = moduleDirectoryFor(PINNED, "oci://ghcr.io/acme/demo@1.0.0", "", manifests);
    // Warm: the cache source served the copy under the digest the tag reached,
    // so `source` is a local file:// URL there.
    const warm = moduleDirectoryFor(
      PINNED,
      pathToFileURL(path.join(manifests, "oci/ghcr.io/acme/demo", digest.replace(":", "-"), "telo.yaml")).href,
      "",
      manifests,
    );
    // Named by the tag as written, so a child kernel that never read it places it too.
    expect(cold).toBe(path.join(manifests, "oci/ghcr.io/acme/demo/1.0.0"));
    expect(warm).toBe(cold);
  });

  it("falls back to the manifest's own directory for a module already on disk", () => {
    const local = pathToFileURL("/srv/mod/telo.yaml").href;
    expect(moduleDirectoryFor(local, local, "", undefined, undefined)).toBe(path.resolve("/srv/mod"));
  });

  it("returns null when neither route places the module", () => {
    expect(moduleDirectoryFor("memory://x", "memory://x", "", undefined, undefined)).toBeNull();
  });
});

// The host target is memoized per module instance, so each case imports a fresh one.
describe("hostPlatformTarget abi", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("is node-<process.versions.modules> on Node", async () => {
    vi.resetModules();
    const { hostPlatformTarget } = await import("../src/bundle/module-artifact.js");
    expect(hostPlatformTarget().abi).toBe(`node-${process.versions.modules}`);
  });

  // Bun reports Node's `process.versions.modules` and loads none of its addons.
  it("is undetermined under Bun", async () => {
    vi.resetModules();
    vi.stubGlobal("Bun", {});
    const { hostPlatformTarget } = await import("../src/bundle/module-artifact.js");
    expect(hostPlatformTarget().abi).toBeUndefined();
  });
});
