import {
  nativeDirectoriesOf,
  readModuleSources,
  readNativeEntries,
  type ArtifactLayer,
  type PlatformTarget,
} from "@telorun/analyzer";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { computeFilesIntegrity, type PayloadFile } from "../src/bundle/files-integrity.js";
import { LAYER_TREES_DIRECTORY, ModuleArtifact } from "../src/bundle/module-artifact.js";
import { createArchiveReader, ensureStagedEntry } from "../src/bundle/source-staging.js";
import {
  describeNativeLoadFailure,
  resolveNativeEntry,
  resolveNativeFileUri,
  resolveNativePathTarget,
  type ModuleFileLookup,
  type NativeFileModule,
} from "../src/module-file-resolution.js";
import type { TransportRegistry } from "../src/transports/transport-registry.js";

const GNU_137: PlatformTarget = { os: "linux", arch: "amd64", libc: "gnu", abi: "node-137" };

const NATIVE = [
  { name: "addon", format: "node", os: "linux", arch: "amd64", libc: "gnu", abi: "node-137", path: "./native/gnu-137/addon.node" },
  { name: "addon", format: "node", os: "linux", arch: "amd64", libc: "musl", abi: "node-137", path: "./native/musl-137/addon.node" },
  { name: "addon", format: "napi", os: "linux", arch: "amd64", path: "./native/napi/addon.node" },
  { name: "addon", format: "node", os: "darwin", arch: "arm64", abi: "node-141", path: "./native/darwin-141/addon.node" },
];

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-native-test-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const archives = createArchiveReader({ retryDelaysMs: [0, 0] });

const noArtifact: ModuleFileLookup = {
  getModuleArtifact: () => undefined,
  getDeclaringModule: () => undefined,
  ensureStagedEntry: (moduleDir, source, entry) => ensureStagedEntry(moduleDir, source, entry, { archives }),
};

function checkout(native: unknown[], sources?: unknown): NativeFileModule {
  const owner = { native, ...(sources ? { sources } : {}) };
  return {
    source: pathToFileURL(path.join(dir, "telo.yaml")).href,
    native: readNativeEntries(owner),
    sources: readModuleSources(owner),
    assetPatterns: [],
  };
}

function writeFile(relative: string, content: string): void {
  const abs = path.join(dir, relative);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

const relativeOf = (uri: string) => path.relative(dir, fileURLToPath(uri)).split(path.sep).join("/");

describe("resolveNativeFileUri", () => {
  it.each([
    // Both the gnu entry and the napi entry match; the one declared first wins.
    ["the first matching entry in declaration order", GNU_137, "native/gnu-137/addon.node"],
    ["the musl entry on a musl host", { ...GNU_137, libc: "musl" }, "native/musl-137/addon.node"],
    // Bun leaves abi undetermined, so no node-* entry matches it.
    ["no node-* entry on a host with no abi", { ...GNU_137, abi: undefined }, "native/napi/addon.node"],
  ])("selects %s", async (_label, host, expected) => {
    for (const entry of NATIVE) writeFile(entry.path, entry.path);
    const uri = await resolveNativeFileUri("addon", checkout(NATIVE), noArtifact, host);
    expect(uri.startsWith("file://")).toBe(true);
    expect(relativeOf(uri)).toBe(expected);
  });

  it("names the host tuple and every shipped tuple when no entry matches", async () => {
    const node = NATIVE.filter((entry) => entry.format === "node");
    await expect(
      resolveNativeFileUri("addon", checkout(node), noArtifact, { os: "linux", arch: "arm64", libc: "gnu" }),
    ).rejects.toMatchObject({
      code: "ERR_NATIVE_FILE_UNAVAILABLE",
      message: expect.stringContaining(
        "no entry matches this host (os=linux, arch=arm64, libc=gnu, abi=undetermined). The module " +
          "ships it for: node (linux/amd64/gnu/node-137); node (linux/amd64/musl/node-137); " +
          "node (darwin/arm64/node-141).",
      ),
    });
  });

  it("says the module declares no native file of a name it does not know", async () => {
    await expect(resolveNativeFileUri("sqlite", checkout(NATIVE), noArtifact, GNU_137)).rejects.toMatchObject({
      code: "ERR_NATIVE_FILE_UNAVAILABLE",
      message: expect.stringContaining(
        "Cannot resolve native file 'sqlite' of module 'file://",
      ),
    });
    await expect(resolveNativeFileUri("sqlite", checkout(NATIVE), noArtifact, GNU_137)).rejects.toThrow(
      "the module declares no native file of that name (it declares 'addon').",
    );
  });

  describe("from a published artifact", () => {
    const REF = "oci://reg.test/acme/demo@1.0.0#sha256-abc";
    const file = (name: string): PayloadFile => ({ name, content: Buffer.from(name) });

    async function artifactOf() {
      const byBlob: Record<string, PayloadFile[]> = {};
      const layers: ArtifactLayer[] = [];
      const add = async (role: ArtifactLayer["role"], files: PayloadFile[], selector?: ArtifactLayer["selector"]) => {
        const blob = `sha256:${String(layers.length + 1).repeat(64)}`;
        byBlob[blob] = files;
        layers.push({ role, ...(selector ? { selector } : {}), blob, integrity: await computeFilesIntegrity(files) });
      };
      const entries = readNativeEntries({ native: NATIVE }).entries;
      for (const entry of entries) await add("native", [file(entry.path)], entry.selector);
      await add("common", [file("README.md")]);
      const fetched: string[] = [];
      const transports = {
        fetchLayer: async (_ref: string, blob: string) => {
          fetched.push(blob);
          return byBlob[blob]!;
        },
      } as unknown as TransportRegistry;
      const artifact = new ModuleArtifact({ pinnedRef: REF, layers, dir, transports });
      const module: NativeFileModule = {
        source: "oci://reg.test/acme/demo@1.0.0",
        native: readNativeEntries({ native: NATIVE }),
        sources: readModuleSources({}),
        assetPatterns: [],
      };
      return {
        artifact,
        module,
        layers,
        fetched,
        lookup: { ...noArtifact, getModuleArtifact: () => artifact },
      };
    }

    /** The file's path inside the layer tree holding it. */
    const inTree = (uri: string) => relativeOf(uri).split("/").slice(2).join("/");

    it("materializes the matched native layer alone", async () => {
      const { module, layers, fetched, lookup } = await artifactOf();
      const uri = await resolveNativeFileUri("addon", module, lookup, GNU_137);
      expect(relativeOf(uri).startsWith(`${LAYER_TREES_DIRECTORY}/`)).toBe(true);
      expect(inTree(uri)).toBe("native/gnu-137/addon.node");
      expect(fs.readFileSync(fileURLToPath(uri), "utf-8")).toBe("native/gnu-137/addon.node");
      expect(fetched).toEqual([layers[0]!.blob]);
    });

    // A fresh artifact over the warmed directory, as a later run is, so nothing
    // in-process can answer for the disk: the host's file must be read back with
    // its own bytes, whatever the warm wrote beside it.
    it("still resolves the host's file after another platform's layers were warmed", async () => {
      const warm = await artifactOf();
      const darwin = (await warm.artifact.materializeAll({ os: "darwin", arch: "arm64", abi: "node-141" })).find(
        (tree) => tree.files.includes("native/darwin-141/addon.node"),
      )!;
      const darwinFile = path.join(darwin.dir, "native/darwin-141/addon.node");
      expect(fs.readFileSync(darwinFile, "utf-8")).toBe("native/darwin-141/addon.node");

      const run = await artifactOf();
      const uri = await resolveNativeFileUri("addon", run.module, run.lookup, GNU_137);
      expect(inTree(uri)).toBe("native/gnu-137/addon.node");
      expect(fs.readFileSync(fileURLToPath(uri), "utf-8")).toBe("native/gnu-137/addon.node");
      expect(run.fetched).toEqual([run.layers[0]!.blob]);
      expect(fs.readFileSync(darwinFile, "utf-8")).toBe("native/darwin-141/addon.node");
    });
  });

  describe("a directory entry", () => {
    const TREES = [
      { name: "runtime", format: "tree", os: "linux", arch: "amd64", entry: "directory", path: "./native/linux/runtime" },
      { name: "runtime", format: "tree", os: "windows", arch: "amd64", entry: "directory", path: "./native/windows/runtime" },
    ];
    const WINDOWS: PlatformTarget = { os: "windows", arch: "amd64" };
    const directories = nativeDirectoriesOf({ native: TREES });
    const shipped = (root: string): PayloadFile[] => [
      { name: `${root}/bin/tool`, content: Buffer.from("tool"), executable: true },
      { name: `${root}/lib/libx.so.1`, content: Buffer.from(root) },
      { name: `${root}/lib/libx.so`, link: "libx.so.1" },
    ];

    async function published() {
      const byBlob: Record<string, PayloadFile[]> = {};
      const layers: ArtifactLayer[] = [];
      for (const entry of readNativeEntries({ native: TREES }).entries) {
        const blob = `sha256:${String(layers.length + 1).repeat(64)}`;
        byBlob[blob] = shipped(entry.path);
        layers.push({
          role: "native",
          selector: entry.selector,
          blob,
          integrity: await computeFilesIntegrity(byBlob[blob]!, directories),
        });
      }
      const fetched: string[] = [];
      const transports = {
        fetchLayer: async (_ref: string, blob: string) => {
          fetched.push(blob);
          return byBlob[blob]!;
        },
      } as unknown as TransportRegistry;
      const artifact = new ModuleArtifact({
        pinnedRef: "oci://reg.test/acme/trees@1.0.0#sha256-abc",
        layers,
        nativeDirectories: directories,
        dir,
        transports,
      });
      const module: NativeFileModule = {
        source: "oci://reg.test/acme/trees@1.0.0",
        native: readNativeEntries({ native: TREES }),
        sources: readModuleSources({}),
        assetPatterns: [],
        browser: [],
      };
      return { artifact, module, layers, fetched, byBlob, lookup: { ...noArtifact, getModuleArtifact: () => artifact } };
    }

    it("is its platform's directory, whole, from that platform's layer alone", async () => {
      const { module, layers, fetched, lookup } = await published();
      const resolved = fileURLToPath(await resolveNativeFileUri("runtime", module, lookup, GNU_137));
      expect(path.isAbsolute(resolved)).toBe(true);
      expect(resolved.endsWith(path.join("native", "linux", "runtime"))).toBe(true);
      expect(fs.readFileSync(path.join(resolved, "lib/libx.so"), "utf-8")).toBe("native/linux/runtime");
      expect(fetched).toEqual([layers[0]!.blob]);
    });

    it("leaves a run nothing to fetch once its platform was warmed", async () => {
      await (await published()).artifact.materializeAll(WINDOWS);
      const run = await published();
      const uri = await resolveNativeFileUri("runtime", run.module, run.lookup, WINDOWS);
      expect(fs.readFileSync(path.join(fileURLToPath(uri), "bin/tool"), "utf-8")).toBe("tool");
      expect(run.fetched).toEqual([]);
    });

    it("is refused when its layer holds another byte than was published", async () => {
      const { module, layers, byBlob, lookup } = await published();
      byBlob[layers[0]!.blob] = shipped("native/linux/runtime").map((f) =>
        "content" in f && f.name.endsWith("libx.so.1") ? { ...f, content: Buffer.from("tampered") } : f,
      );
      await expect(resolveNativeFileUri("runtime", module, lookup, GNU_137)).rejects.toMatchObject({
        code: "ERR_MODULE_LAYER_INTEGRITY",
      });
    });

    it("is read as it is from a checkout nothing stages, and refused when it is not there", async () => {
      const module = checkout([TREES[0]]);
      await expect(resolveNativeFileUri("runtime", module, noArtifact, GNU_137)).rejects.toMatchObject({
        code: "ERR_NATIVE_FILE_UNAVAILABLE",
      });
      writeFile("native/linux/runtime/bin/tool", "tool");
      const uri = await resolveNativeFileUri("runtime", module, noArtifact, GNU_137);
      expect(relativeOf(uri)).toBe("native/linux/runtime");
    });

    it("is refused from a checkout when a link of it leads out of it", async () => {
      writeFile("secret.txt", "secret");
      writeFile("native/linux/runtime/bin/tool", "tool");
      fs.symlinkSync("../../../../secret.txt", path.join(dir, "native/linux/runtime/bin/out"));
      const rejection = resolveNativeFileUri("runtime", checkout([TREES[0]]), noArtifact, GNU_137);
      await expect(rejection).rejects.toMatchObject({ code: "ERR_NATIVE_FILE_UNAVAILABLE" });
      await expect(rejection).rejects.toThrow("escapes the directory");
    });
  });

  it("answers no path inside a directory that a link carries out of it", async () => {
    const entry = { name: "tool", format: "program", os: "linux", arch: "amd64", entry: "directory", path: "./native/tool" };
    const module = checkout([entry]);
    writeFile("secrets/key", "secret");
    writeFile("native/tool/bin/tool", "tool");
    fs.symlinkSync("../../../secrets", path.join(dir, "native/tool/bin/out"));
    const resolved = { uri: pathToFileURL(path.join(dir, "native/tool")).href, entry: module.native.entries[0]! };
    const lookup = { ...noArtifact, resolveNativeEntryOf: async () => resolved };
    const rejection = resolveNativePathTarget({ name: "tool", path: "bin/out/key" }, module.source, lookup);
    await expect(rejection).rejects.toMatchObject({ code: "ERR_NATIVE_FILE_UNAVAILABLE" });
    await expect(rejection).rejects.toThrow("leads outside native[0] ('tool') through a symbolic link");
  });

  describe("from a source checkout with a checked-in link", () => {
    const entry = NATIVE[0]!;

    it("reads a link to a file inside the module", async () => {
      writeFile("native/real.node", "bytes");
      fs.mkdirSync(path.join(dir, "native/gnu-137"), { recursive: true });
      fs.symlinkSync("../real.node", path.join(dir, entry.path));
      const uri = await resolveNativeFileUri("addon", checkout([entry]), noArtifact, GNU_137);
      expect(relativeOf(uri)).toBe("native/gnu-137/addon.node");
    });

    it("refuses a link leading outside the module", async () => {
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), "telo-native-outside-"));
      fs.writeFileSync(path.join(outside, "addon.node"), "elsewhere");
      fs.mkdirSync(path.join(dir, "native/gnu-137"), { recursive: true });
      fs.symlinkSync(path.join(outside, "addon.node"), path.join(dir, entry.path));
      const rejection = resolveNativeFileUri("addon", checkout([entry]), noArtifact, GNU_137);
      await expect(rejection).rejects.toMatchObject({ code: "ERR_NATIVE_FILE_UNAVAILABLE" });
      await expect(rejection).rejects.toThrow("leads outside the module directory");
      fs.rmSync(outside, { recursive: true, force: true });
    });
  });

  describe("from a source checkout with a staged file", () => {
    const entry = NATIVE[0]!;
    // Loopback with nothing listening on port 1, so a fetch fails at once.
    const staged = (content: string) => {
      const sha256 = createHash("sha256").update(content).digest("hex");
      return {
        addon: {
          version: "1.0.0",
          purl: "pkg:generic/addon",
          url: "http://127.0.0.1:1/{version}/{upstream}.tar.gz",
          archive: "tar.gz",
          notices: ["./LICENSE"],
          entries: { [entry.path]: { upstream: "x", member: "addon.node", sha256, executable: false } },
        },
      };
    };

    it("reads the file when it matches its pin, fetching nothing", async () => {
      writeFile(entry.path, "bytes");
      const uri = await resolveNativeFileUri("addon", checkout([entry], staged("bytes")), noArtifact, GNU_137);
      expect(relativeOf(uri)).toBe("native/gnu-137/addon.node");
    });

    it.each([
      ["missing", undefined],
      ["altered", "tampered"],
    ])("stages a %s file, and names the upstream when it cannot be reached", async (_label, content) => {
      if (content !== undefined) writeFile(entry.path, content);
      const rejection = resolveNativeFileUri("addon", checkout([entry], staged("bytes")), noArtifact, GNU_137);
      await expect(rejection).rejects.toMatchObject({ code: "ERR_NATIVE_FILE_UNAVAILABLE" });
      await expect(rejection).rejects.toThrow(
        "its archive could not be fetched: could not fetch the archive http://127.0.0.1:1/1.0.0/x.tar.gz",
      );
    });
  });
});

describe("describeNativeLoadFailure", () => {
  it("names the module, the entry's platform and the library the linker reported missing", async () => {
    writeFile("native/musl-137/addon.node", "bytes");
    const musl: PlatformTarget = { os: "linux", arch: "amd64", libc: "musl", abi: "node-137" };
    const module = checkout(NATIVE);
    const { uri, entry } = await resolveNativeEntry("addon", module, noArtifact, musl);
    const file = fileURLToPath(uri);
    const linker = Object.assign(
      new Error(`Error loading shared library libstdc++.so.6: No such file or directory (needed by ${file})`),
      { code: "ERR_DLOPEN_FAILED" },
    );

    const failure = describeNativeLoadFailure(linker, [{ file, module: module.source, name: "addon", entry }]);

    expect(failure).toMatchObject({ code: "ERR_NATIVE_FILE_UNAVAILABLE" });
    expect(failure?.message).toContain(`module '${module.source}'`);
    expect(failure?.message).toContain("node (linux/amd64/musl/node-137)");
    expect(failure?.message).toContain("needs the library 'libstdc++.so.6'");
  });

  it("recognises glibc's message, which does not carry the addon's path", async () => {
    writeFile("native/gnu-137/addon.node", "bytes");
    const module = checkout(NATIVE);
    const { uri, entry } = await resolveNativeEntry("addon", module, noArtifact, GNU_137);
    const linker = Object.assign(
      new Error("libssl.so.1.1: cannot open shared object file: No such file or directory"),
      { code: "ERR_DLOPEN_FAILED" },
    );

    const failure = describeNativeLoadFailure(linker, [{ file: fileURLToPath(uri), module: module.source, name: "addon", entry }]);

    expect(failure).toMatchObject({ code: "ERR_NATIVE_FILE_UNAVAILABLE" });
    expect(failure?.message).toContain("needs the library 'libssl.so.1.1'");
  });
});
