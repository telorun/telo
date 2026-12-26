import type { ArtifactLayer } from "@telorun/analyzer";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { ModulePayloadBuilder, type ModulePayload } from "../src/bundle/module-payload.js";
import { digestPayload } from "../src/release/evidence.js";
import { selectFiles } from "../src/bundle/select-files.js";
import { makeTarGz, readTarGz } from "@telorun/kernel";

let workdir: string;

beforeEach(() => {
  workdir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-bundle-test-"));
});

afterEach(() => {
  fs.rmSync(workdir, { recursive: true, force: true });
});

function write(rel: string, content = "x"): void {
  const abs = path.join(workdir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

describe("selectFiles", () => {
  it("returns [] for no patterns", () => {
    expect(selectFiles(workdir, [])).toEqual([]);
  });

  it("selects files matching a positive glob, sorted and relative", () => {
    write("public/index.html");
    write("public/app.js");
    write("public/nested/style.css");
    write("telo.yaml");
    expect(selectFiles(workdir, ["public/**"])).toEqual([
      "public/app.js",
      "public/index.html",
      "public/nested/style.css",
    ]);
  });

  it("carves out files with a trailing `!` negation (last-match-wins)", () => {
    write("public/app.js");
    write("public/app.js.map");
    write("public/index.html");
    expect(selectFiles(workdir, ["public/**", "!**/*.map"])).toEqual([
      "public/app.js",
      "public/index.html",
    ]);
  });

  it("re-includes when a later positive pattern overrides a negation", () => {
    write("public/app.js.map");
    expect(selectFiles(workdir, ["public/**", "!**/*.map", "public/app.js.map"])).toEqual([
      "public/app.js.map",
    ]);
  });

  it("never ships the default-ignore set even when a pattern selects it", () => {
    write("node_modules/dep/index.js");
    write(".git/config");
    write(".telo/cache/manifests/x/telo.yaml");
    write("public/app.js");
    expect(selectFiles(workdir, ["**"])).toEqual(["public/app.js"]);
  });

  it("never ships the default-ignore set as a symlink when links are selected", () => {
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), "telo-shared-cache-"));
    try {
      for (const name of [".telo", "node_modules", ".git", "nested/node_modules"]) {
        fs.mkdirSync(path.dirname(path.join(workdir, name)), { recursive: true });
        fs.symlinkSync(cache, path.join(workdir, name));
      }
      write("public/app.js");
      expect(selectFiles(workdir, ["**"], { links: true })).toEqual(["public/app.js"]);
    } finally {
      fs.rmSync(cache, { recursive: true, force: true });
    }
  });

  it("can opt out of the default-ignore set (include: resolution)", () => {
    write("node_modules/dep/index.js");
    write("partials/a.yaml");
    const selected = selectFiles(workdir, ["**/*.yaml"], { applyDefaultIgnore: false });
    expect(selected).toContain("partials/a.yaml");
  });

  it("does not leak a symlink pointing outside the module directory", () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "telo-outside-"));
    fs.writeFileSync(path.join(outside, "secret.txt"), "s");
    try {
      fs.symlinkSync(path.join(outside, "secret.txt"), path.join(workdir, "leak.txt"));
    } catch {
      return; // platform without symlink permission — skip
    }
    // A symlink is not a regular file, so it is skipped during enumeration —
    // it never enters the bundle. (The realpath confinement check is a
    // belt-and-suspenders guard for any path that does get enumerated.)
    expect(selectFiles(workdir, ["leak.txt"])).toEqual([]);
    fs.rmSync(outside, { recursive: true, force: true });
  });
});

describe("makeTarGz / readTarGz", () => {
  it("round-trips text and binary entries", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const gz = await makeTarGz([
      { name: "telo.yaml", content: "kind: Telo.Application\n" },
      { name: "public/logo.png", content: png },
    ]);
    expect(gz.subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b])); // gzip magic

    const entries = await readTarGz(gz);
    const byName = new Map(entries.map((e) => [e.name, e.content as Buffer]));
    expect(byName.get("telo.yaml")?.toString("utf-8")).toBe("kind: Telo.Application\n");
    expect(byName.get("public/logo.png")).toEqual(png);
  });

});

describe("ModulePayloadBuilder — executable and link entries", () => {
  const manifest = [
    "kind: Telo.Library",
    "metadata:",
    "  name: nativelib",
    "  version: 1.0.0",
    "files:",
    '  - "**"',
    "assets:",
    '  - "public/**"',
    "",
  ].join("\n");

  function link(rel: string, target: string): void {
    const abs = path.join(workdir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.symlinkSync(target, abs);
  }

  const build = () =>
    new ModulePayloadBuilder({ cacheRoot: path.join(workdir, ".telo") }).payload(
      path.join(workdir, "telo.yaml"),
      "oci://registry.example/test/nativelib",
    );

  it("publishes a symlink as a link and a file with an execute bit as executable", async () => {
    write("telo.yaml", manifest);
    write("native/tool", "#!/bin/sh\n");
    fs.chmodSync(path.join(workdir, "native/tool"), 0o755);
    write("native/libx.so.1", "elf");
    link("native/libx.so", "libx.so.1");

    const payload = await build();
    const common = payload.layers.find((layer) => layer.role === "common")!;
    expect(common.files.filter((f) => f.name.startsWith("native/"))).toEqual([
      { name: "native/libx.so", link: "libx.so.1" },
      { name: "native/libx.so.1", content: Buffer.from("elf") },
      // Windows keeps no execute bit, so the file reads as a plain one there.
      {
        name: "native/tool",
        content: Buffer.from("#!/bin/sh\n"),
        ...(process.platform === "win32" ? {} : { executable: true }),
      },
    ]);
  });

  it("refuses a link that escapes the module, points at a directory, names a file in another layer, or dangles", async () => {
    write("telo.yaml", manifest);
    write("public/index.html", "<h1>hi</h1>");
    write("vendor/v2/lib.js");
    link("native/escape.so", "../../outside.so");
    link("native/elsewhere.html", "../public/index.html");
    link("native/dangling.so", "missing.so");
    link("vendor/current", "v2");

    const error = await build().then(
      () => undefined,
      (err: Error) => err,
    );
    expect(error?.message).toContain(
      "'native/escape.so' → '../../outside.so': escapes the module directory",
    );
    expect(error?.message).toContain(
      "'native/elsewhere.html' → '../public/index.html': names 'public/index.html', which ships in another layer",
    );
    expect(error?.message).toContain(
      "'native/dangling.so' → 'missing.so': names 'native/missing.so', which no file of the layer has (the link dangles)",
    );
    expect(error?.message).toContain(
      "'vendor/current' → 'v2': points at a directory; only a link to a file can ship",
    );
    expect(error?.message).not.toContain("'vendor/current' → 'v2': names");
  });
});

describe("ModulePayloadBuilder — browser entries", () => {
  it("builds each entry into the browser layer of its selector, sidecar and chunks included", async () => {
    write(
      "telo.yaml",
      [
        "kind: Telo.Library",
        "metadata:",
        "  name: Widgets",
        "  version: 1.0.0",
        "exports:",
        "  browser:",
        '    - specifier: "@demo/badges"',
        "      path: ./browser/badges.js",
        "      source: ./src/badges.js",
        "      abi: ui-1",
        "      exports: [StatusPill]",
        '    - specifier: "@demo/charts"',
        "      path: ./browser/charts.js",
        "      source: ./src/charts.js",
        "      abi: ui-1",
        "      exports: [Bar]",
        "",
      ].join("\n"),
    );
    write("src/shared.js", "export const label = (x) => `label:${x}`;\n");
    write("src/badges.js", 'import { label } from "./shared.js";\nexport const StatusPill = (p) => label(p.done);\n');
    write("src/charts.js", 'import { label } from "./shared.js";\nexport const Bar = (p) => label(p.done);\n');

    const payload = await new ModulePayloadBuilder({ cacheRoot: path.join(workdir, ".telo") }).payload(
      path.join(workdir, "telo.yaml"),
      "oci://registry.example/test/widgets",
    );

    expect(payload.layers.map((l) => l.role)).toEqual(["browser", "sbom"]);
    const [layer] = payload.layers;
    expect([layer!.role, layer!.selector]).toEqual(["browser", { format: "esm", abi: "ui-1" }]);
    const names = layer!.files.map((f) => f.name);
    const chunk = names.find((name) => name.startsWith("browser/chunks/"))!;
    expect(names).toEqual(
      [
        "browser/badges.js",
        "browser/badges.js.siblings.json",
        "browser/charts.js",
        "browser/charts.js.siblings.json",
        chunk,
      ].sort(),
    );
    // The published manifest indexes the layer, and the sources it was built
    // from are the release edges.
    expect(payload.manifest).toContain("role: browser");
    expect(payload.buildInputs).toContain(path.join(workdir, "src/shared.js"));
  });

  it("refuses an author's file at the path an entry's sidecar is written to", async () => {
    write(
      "telo.yaml",
      [
        "kind: Telo.Library",
        "metadata:",
        "  name: Widgets",
        "  version: 1.0.0",
        "files:",
        '  - "browser/**"',
        "exports:",
        "  browser:",
        '    - specifier: "@demo/badges"',
        "      path: ./browser/badges.js",
        "      source: ./src/badges.js",
        "",
      ].join("\n"),
    );
    write("src/badges.js", "export const StatusPill = 1;\n");
    write("browser/badges.js.siblings.json", "[]");

    await expect(
      new ModulePayloadBuilder({ cacheRoot: path.join(workdir, ".telo") }).payload(
        path.join(workdir, "telo.yaml"),
        "oci://registry.example/test/widgets",
      ),
    ).rejects.toThrow(/'browser\/badges\.js\.siblings\.json' is a reserved name/);
  });
});

describe("ModulePayloadBuilder — a code entry point", () => {
  const manifest = [
    "kind: Telo.Library",
    "metadata:",
    "  name: Greeter",
    "  version: 1.0.0",
    "exports:",
    "  code:",
    '    - { specifier: "@demo/greeter", format: js, path: ./nodejs/greeter.mjs, source: ./src/index.js }',
    "---",
    "kind: Telo.Definition",
    "metadata: { name: Greet }",
    "extends: Telo.Operation",
    "controllers: [pkg:telo/local/js?path=./nodejs/greeter.mjs&local_path=./src/index.js#greet]",
    "schema: { type: object }",
    "",
  ].join("\n");

  const build = (directory = workdir) =>
    new ModulePayloadBuilder({ cacheRoot: path.join(workdir, ".telo") }).payload(
      path.join(directory, "telo.yaml"),
      "oci://registry.example/test/greeter",
    );

  // A junction on Windows, which needs no privilege.
  it("builds in a module directory reached through a link", async () => {
    write("module/telo.yaml", manifest);
    write("module/src/index.js", "export const greet = {};\n");
    const link = path.join(workdir, "link");
    fs.symlinkSync(path.join(workdir, "module"), link, "junction");

    const { layers } = await build(link);
    expect(layers[0]!.files.map((file) => file.name)).toEqual(["nodejs/greeter.mjs"]);
  });

  it("ships as ASCII code with no comment, its license notices beside it in its layer", async () => {
    write("telo.yaml", manifest);
    write("src/index.js", '/*! demo greeter © Demo */\n// why\nexport const greet = { create: () => "—" };\n');

    const { layers } = await build();
    expect(layers.map(({ role, files }) => [role, files.map((file) => file.name)])).toEqual([
      ["library", ["nodejs/greeter.mjs", "nodejs/greeter.mjs.LEGAL.txt"]],
      ["sbom", ["sbom.cdx.json"]],
    ]);
    const [code, notices] = layers[0]!.files.map((file) => Buffer.from((file as { content: Uint8Array }).content).toString("utf8"));
    expect(code).toContain('create: () => "\\u2014"');
    expect(code).not.toMatch(/\/\/|\/\*|[^\0-\x7f]/);
    expect(notices).toBe("/*! demo greeter © Demo */\n");
  });

  it("refuses an author's file at the path its notices are written to", async () => {
    write("telo.yaml", manifest.replace("exports:", 'files: ["nodejs/**"]\nexports:'));
    write("src/index.js", "export const greet = {};\n");
    write("nodejs/greeter.mjs.LEGAL.txt", "mine");

    await expect(build()).rejects.toThrow(/'nodejs\/greeter\.mjs\.LEGAL\.txt' is a reserved name/);
  });
});

describe("ModulePayloadBuilder — the module's license", () => {
  const manifest = ["kind: Telo.Library", "metadata:", "  name: licensed", "  version: 1.0.0", ""].join("\n");

  const build = () =>
    new ModulePayloadBuilder({ cacheRoot: path.join(workdir, ".telo") }).payload(
      path.join(workdir, "telo.yaml"),
      "oci://registry.example/test/licensed",
    );

  it("ships a root LICENSE in common with no files: entry", async () => {
    write("telo.yaml", manifest);
    write("LICENSE", "MIT License\n");
    write("notes.txt", "not selected");

    const payload = await build();
    expect(payload.layers.map((l) => [l.role, l.files.map((f) => f.name)])).toEqual([
      ["common", ["LICENSE"]],
      ["sbom", ["sbom.cdx.json"]],
    ]);
    expect(payload.layers[0]!.files).toEqual([{ name: "LICENSE", content: Buffer.from("MIT License\n") }]);
  });

  it("ships only its record for a module with no LICENSE and no payload", async () => {
    write("telo.yaml", manifest);

    expect((await build()).layers.map((l) => l.role)).toEqual(["sbom"]);
  });
});

describe("ModulePayloadBuilder — native entries", () => {
  const nativeBlock = [
    "native:",
    "  - name: addon",
    "    format: node",
    "    os: linux",
    "    arch: amd64",
    "    abi: node-137",
    "    path: ./native/linux/addon.node",
    "  - name: addon",
    "    format: napi",
    "    os: darwin",
    "    arch: arm64",
    "    path: ./native/darwin/addon.node",
  ];
  const manifest = [
    "kind: Telo.Library",
    "metadata:",
    "  name: nativelib",
    "  version: 1.0.0",
    ...nativeBlock,
    "",
  ].join("\n");

  const build = () =>
    new ModulePayloadBuilder({ cacheRoot: path.join(workdir, ".telo") }).payload(
      path.join(workdir, "telo.yaml"),
      "oci://registry.example/test/nativelib",
    );

  it("ships each entry in its native layer and publishes the native: block unchanged", async () => {
    write("telo.yaml", manifest);
    write("native/linux/addon.node", "elf");
    write("native/darwin/addon.node", "macho");

    const payload = await build();
    expect(payload.layers.map((l) => [l.role, l.selector, l.files.map((f) => f.name)])).toEqual([
      ["native", { format: "node", os: "linux", arch: "amd64", abi: "node-137" }, ["native/linux/addon.node"]],
      ["native", { format: "napi", os: "darwin", arch: "arm64" }, ["native/darwin/addon.node"]],
      ["sbom", undefined, ["sbom.cdx.json"]],
    ]);
    expect(payload.manifest).toContain(`${nativeBlock.join("\n")}\n`);
    expect(payload.manifest).toMatch(/layers:\n\s+- role: native/);
  });

  it("fails naming the entry whose file is absent", async () => {
    write("telo.yaml", manifest);
    write("native/linux/addon.node", "elf");

    await expect(build()).rejects.toThrow(
      "native[1] ('addon') for napi (darwin/arm64): 'native/darwin/addon.node' is not a file",
    );
  });
});

describe("ModulePayloadBuilder — staged files", () => {
  const ELF_SHA256 = createHash("sha256").update("elf").digest("hex");
  const manifest = (url = "https://example.test/v{version}/{upstream}.tar.gz", sha256 = ELF_SHA256) =>
    [
      "kind: Telo.Library",
      "metadata:",
      "  name: nativelib",
      "  version: 1.0.0",
      "native:",
      "  - name: addon",
      "    format: node",
      "    os: linux",
      "    arch: amd64",
      "    abi: node-137",
      "    path: ./native/linux/addon.node",
      "sources:",
      "  addon:",
      "    version: 1.2.3",
      "    purl: pkg:generic/addon",
      `    url: ${url}`,
      "    archive: tar.gz",
      "    notices: [./LICENSE]",
      "    entries:",
      "      ./native/linux/addon.node:",
      "        upstream: linux-x64",
      "        member: build/addon.node",
      `        sha256: ${sha256}`,
      "        executable: false",
      "",
    ].join("\n");

  const build = (stagedFiles: "pins" | "disk") =>
    new ModulePayloadBuilder({ cacheRoot: path.join(workdir, ".telo"), stagedFiles }).payload(
      path.join(workdir, "telo.yaml"),
      "oci://registry.example/test/nativelib",
    );
  const indexOf = (payload: ModulePayload) =>
    (parseAllDocuments(payload.manifest)[0]!.toJSON() as { layers: ArtifactLayer[] }).layers;

  it("digests a tree with nothing staged from the pins, as publish does from the staged bytes", async () => {
    // Executable, so the two agree only when publish takes the bit from the pin:
    // a Windows checkout keeps none to read.
    write("telo.yaml", manifest().replace("executable: false", "executable: true"));
    write("LICENSE", "MIT");
    const cold = await build("pins");
    write("native/linux/addon.node", "elf");
    fs.chmodSync(path.join(workdir, "native/linux/addon.node"), 0o755);
    const published = await build("disk");

    // Only the stand-in `blob` differs, and only a manifest digest can see it.
    const [coldNative, publishedNative] = [indexOf(cold)[0]!, indexOf(published)[0]!];
    expect(coldNative.role).toBe("native");
    expect(coldNative.integrity).toBe(publishedNative.integrity);
    expect(coldNative.blob).not.toBe(publishedNative.blob);
  });

  it("publishes no sources: block, and ships its notices in common with no files: entry", async () => {
    write("telo.yaml", manifest());
    write("LICENSE", "MIT");

    const payload = await build("pins");
    expect(payload.manifest).not.toContain("sources:");
    expect(payload.manifest).toContain("native:");
    expect(payload.layers.find((layer) => layer.role === "common")?.files).toEqual([
      { name: "LICENSE", content: Buffer.from("MIT") },
    ]);
  });

  it("moves no digest when only a source's url changes", async () => {
    write("telo.yaml", manifest());
    write("LICENSE", "MIT");
    const before = await build("pins");
    write("telo.yaml", manifest("https://mirror.example/{version}/{upstream}.tgz"));
    const after = await build("pins");

    expect(after.manifest).toBe(before.manifest);
    expect(await digestPayload(after)).toEqual(await digestPayload(before));
  });

  it("moves only the sbom layer, and the manifest indexing it, when only a source's purl changes", async () => {
    write("telo.yaml", manifest());
    write("LICENSE", "MIT");
    const before = await digestPayload(await build("pins"));
    write("telo.yaml", manifest().replace("pkg:generic/addon", "pkg:generic/addon-core"));
    const after = await digestPayload(await build("pins"));

    expect(Object.keys(before)).toContain("sbom");
    const moved = Object.keys(after).filter((layer) => after[layer] !== before[layer]);
    expect(moved.sort()).toEqual(["manifest", "sbom"]);
  });

  it("refuses at publish a staged file whose bytes do not match its pin", async () => {
    write("telo.yaml", manifest());
    write("LICENSE", "MIT");
    write("native/linux/addon.node", "tampered");

    await expect(build("disk")).rejects.toThrow(
      "'native/linux/addon.node' is staged by source 'addon', but its bytes do not match its pin",
    );
  });

  describe("a staged file an assets: pattern selects", () => {
    const APP_SHA256 = createHash("sha256").update("app").digest("hex");
    const assetManifest = (assets: string) =>
      [
        "kind: Telo.Library",
        "metadata:",
        "  name: assetlib",
        "  version: 1.0.0",
        `assets: [${assets}]`,
        "sources:",
        "  ui:",
        "    version: 1.0.0",
        "    purl: pkg:generic/ui",
        "    url: https://example.test/{version}/{upstream}.tgz",
        "    archive: tar.gz",
        "    notices: [./LICENSE]",
        "    entries:",
        "      ./assets/ui/app.js:",
        "        upstream: ui",
        "        member: package/app.js",
        `        sha256: ${APP_SHA256}`,
        "        executable: false",
        "",
      ].join("\n");

    it("ships in the assets layer, digested from its pin exactly as publish digests its bytes", async () => {
      write("telo.yaml", assetManifest("./assets/"));
      write("LICENSE", "MIT");
      const cold = await build("pins");
      write("assets/ui/app.js", "app");
      const published = await build("disk");

      const assetsOf = (payload: ModulePayload) => indexOf(payload).find((layer) => layer.role === "assets")!;
      expect(published.layers.find((layer) => layer.role === "assets")?.files).toEqual([
        { name: "assets/ui/app.js", content: Buffer.from("app") },
      ]);
      expect(assetsOf(cold).integrity).toBe(assetsOf(published).integrity);
    });

    it("is refused when no assets: pattern selects it", async () => {
      write("telo.yaml", assetManifest("./public/"));
      write("LICENSE", "MIT");
      await expect(build("pins")).rejects.toThrow(
        "source 'ui' entry './assets/ui/app.js': nothing in the manifest names 'assets/ui/app.js'",
      );
    });

    describe("named by !module-path", () => {
      const CSS_SHA256 = createHash("sha256").update("css").digest("hex");
      const withModulePath = (location: string) =>
        [
          assetManifest("./assets/").replace(
            "        executable: false\n",
            [
              "        executable: false",
              "      ./assets/ui/style.css:",
              "        upstream: ui",
              "        member: package/style.css",
              `        sha256: ${CSS_SHA256}`,
              "        executable: false",
              "",
            ].join("\n"),
          ),
          "---",
          "kind: Self.Thing",
          "metadata:",
          "  name: thing",
          `data: !module-path ${location}`,
          "",
        ].join("\n");
      const assetFiles = (payload: ModulePayload) =>
        payload.layers.find((layer) => layer.role === "assets")?.files;

      it("ships a staged file from its pin when nothing is on disk", async () => {
        write("telo.yaml", withModulePath("./assets/ui/app.js"));
        write("LICENSE", "MIT");

        expect(assetFiles(await build("pins"))).toEqual([
          { name: "assets/ui/app.js", sha256: APP_SHA256, executable: false },
          { name: "assets/ui/style.css", sha256: CSS_SHA256, executable: false },
        ]);
      });

      it("still refuses a location no entry stages and nothing is at", async () => {
        write("telo.yaml", withModulePath("./assets/other"));
        write("LICENSE", "MIT");

        await expect(build("pins")).rejects.toThrow(
          "!module-path at 'data': nothing at 'assets/other' (MODULE_PATH_NOT_FOUND)",
        );
      });

      it("reads only the disk at publish: a staged file not on disk is missing, an empty directory empty", async () => {
        write("telo.yaml", withModulePath("./assets/ui/app.js"));
        write("LICENSE", "MIT");
        await expect(build("disk")).rejects.toThrow(
          "!module-path at 'data': nothing at 'assets/ui/app.js' (MODULE_PATH_NOT_FOUND)",
        );

        write("telo.yaml", withModulePath("./assets/ui"));
        fs.mkdirSync(path.join(workdir, "assets/ui"), { recursive: true });
        await expect(build("disk")).rejects.toThrow(
          "!module-path at 'data': 'assets/ui' holds no files (MODULE_PATH_EMPTY)",
        );
      });
    });
  });

  it("refuses at publish a native file no source stages that git does not track", async () => {
    write(
      "telo.yaml",
      manifest().slice(0, manifest().indexOf("sources:")),
    );
    write("native/linux/addon.node", "elf");
    execFileSync("git", ["init", "-q"], { cwd: workdir });

    await expect(build("disk")).rejects.toThrow(
      "'native/linux/addon.node' is not tracked by git, and no sources: entry stages it",
    );
  });
});

describe("ModulePayloadBuilder — native directories", () => {
  const digest = (lines: string[]) => createHash("sha256").update([...lines].sort().join("\n")).digest("hex");
  const line = (name: string, content: string, suffix = "") =>
    `${name}\0${createHash("sha256").update(content).digest("base64url")}${suffix}`;
  const PINS = {
    linux: digest([line("bin/tool", "tool", "\0x"), line("lib/libx.so.1", "elf"), "lib/libx.so\0l\0libx.so.1"]),
    windows: digest([line("bin/tool.exe", "tool"), line("node_modules/x.js", "x")]),
  };
  const manifest = (staged: boolean) =>
    [
      "kind: Telo.Library",
      "metadata:",
      "  name: nativelib",
      "  version: 1.0.0",
      "native:",
      "  - { name: runtime, format: tree, os: linux, arch: amd64, entry: directory, path: ./native/linux }",
      "  - { name: runtime, format: tree, os: windows, arch: amd64, entry: directory, path: ./native/windows }",
      ...(staged
        ? [
            "sources:",
            "  runtime:",
            "    version: 1.2.3",
            "    purl: pkg:generic/runtime",
            '    url: "https://example.test/v{version}/{upstream}.tar.gz"',
            "    archive: tar.gz",
            "    notices: [./LICENSE]",
            "    entries:",
            `      native/linux: { upstream: linux-x64, member: runtime, sha256: ${PINS.linux} }`,
            `      native/windows: { upstream: windows-x64, member: runtime, sha256: ${PINS.windows} }`,
          ]
        : []),
      "",
    ].join("\n");
  const writeDirectories = () => {
    write("native/linux/bin/tool", "tool");
    fs.chmodSync(path.join(workdir, "native/linux/bin/tool"), 0o755);
    write("native/linux/lib/libx.so.1", "elf");
    fs.symlinkSync("libx.so.1", path.join(workdir, "native/linux/lib/libx.so"));
    write("native/windows/bin/tool.exe", "tool");
    // Staged where there is an execute bit, which a windows directory does not have.
    fs.chmodSync(path.join(workdir, "native/windows/bin/tool.exe"), 0o755);
    write("native/windows/node_modules/x.js", "x");
  };
  const build = (stagedFiles: "pins" | "disk") =>
    new ModulePayloadBuilder({ cacheRoot: path.join(workdir, ".telo"), stagedFiles }).payload(
      path.join(workdir, "telo.yaml"),
      "oci://registry.example/test/nativelib",
    );
  const nativeIndex = (payload: ModulePayload) =>
    (parseAllDocuments(payload.manifest)[0]!.toJSON() as { layers: ArtifactLayer[] }).layers.filter((l) => l.role === "native");

  it.skipIf(process.platform === "win32")("digests a cold tree from the pins, as publish does from every file on disk", async () => {
    write("telo.yaml", manifest(true));
    write("LICENSE", "MIT");
    const cold = await build("pins");
    writeDirectories();
    const published = await build("disk");

    expect(published.layers.filter((layer) => layer.role === "native").map((layer) => layer.files)).toEqual([
      [
        { name: "native/linux/bin/tool", content: Buffer.from("tool"), executable: true },
        { name: "native/linux/lib/libx.so", link: "libx.so.1" },
        { name: "native/linux/lib/libx.so.1", content: Buffer.from("elf") },
      ],
      [
        { name: "native/windows/bin/tool.exe", content: Buffer.from("tool") },
        { name: "native/windows/node_modules/x.js", content: Buffer.from("x") },
      ],
    ]);
    expect(nativeIndex(cold)).toHaveLength(2);
    expect(nativeIndex(cold).map((l) => l.integrity)).toEqual(nativeIndex(published).map((l) => l.integrity));
    expect((await digestPayload(cold)).sbom).toBe((await digestPayload(published)).sbom);
  });

  it("refuses at publish a staged directory that is not on disk, or holds another byte than its pin", async () => {
    write("telo.yaml", manifest(true));
    write("LICENSE", "MIT");
    writeDirectories();
    fs.rmSync(path.join(workdir, "native/windows"), { recursive: true });
    write("native/linux/lib/libx.so.1", "elF");
    const rejection = build("disk");
    await expect(rejection).rejects.toThrow(
      "'native/linux' is staged by source 'runtime', but its bytes do not match its pin",
    );
    await expect(rejection).rejects.toThrow("'native/windows' is staged by source 'runtime', but 'native/windows' is not on disk");
  });

  it("refuses a directory no source stages that is missing, empty, or not committed whole", async () => {
    write("telo.yaml", manifest(false));
    fs.mkdirSync(path.join(workdir, "native/windows"), { recursive: true });
    const absent = build("disk");
    await expect(absent).rejects.toThrow("'native/linux' is not a directory, and no sources: entry stages it");
    await expect(absent).rejects.toThrow("'native/windows' is an empty directory, and no sources: entry stages it");

    writeDirectories();
    execFileSync("git", ["init", "-q"], { cwd: workdir });
    execFileSync("git", ["add", "-f", "native/linux", "native/windows/bin"], { cwd: workdir });
    const untracked = build("disk");
    await expect(untracked).rejects.toThrow("'native/windows' holds a file git does not track (native/windows/node_modules/x.js)");
    await expect(untracked).rejects.not.toThrow("'native/linux' holds");
  });
});
