import { readModuleSources, type ModuleSource } from "@telorun/analyzer";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { buffer } from "node:stream/consumers";
import { gzipSync } from "node:zlib";
import { pack, type Headers } from "tar-stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { listPayloadFiles } from "../src/bundle/files-integrity.js";
import { ArchiveContentError, ensureStagedEntry } from "../src/bundle/source-staging.js";
import { checkStagedEntry } from "../src/bundle/staged-entry.js";

type Member = Headers & { content?: string };

const TREE: Member[] = [
  { name: "./release/", type: "directory" },
  { name: "./release/runtime/", type: "directory" },
  { name: "./release/runtime/bin/tool", mode: 0o755, content: "#!/bin/sh\n" },
  { name: "./release/runtime/bin/alias", type: "link", linkname: "./release/runtime/bin/tool" },
  { name: "./release/runtime/lib/libx.so.1", mode: 0o644, content: "elf" },
  { name: "./release/runtime/lib/libx.so", type: "symlink", linkname: "libx.so.1" },
  { name: "./release/elsewhere.txt", content: "not of the directory" },
];

const STAGED = ["bin/alias", "bin/tool", "lib/libx.so", "lib/libx.so.1"];

const line = (name: string, content: string, suffix = "") =>
  `${name}\0${createHash("sha256").update(content).digest("base64url")}${suffix}`;
const digest = (lines: string[]) => createHash("sha256").update([...lines].sort().join("\n")).digest("hex");
const PIN = digest([
  line("bin/tool", "#!/bin/sh\n", "\0x"),
  line("bin/alias", "#!/bin/sh\n", "\0x"),
  line("lib/libx.so.1", "elf"),
  "lib/libx.so\0l\0libx.so.1",
]);
const WINDOWS_PIN = digest([
  line("bin/tool", "#!/bin/sh\n"),
  line("bin/alias", "#!/bin/sh\n"),
  line("lib/libx.so.1", "elf"),
  "lib/libx.so\0l\0libx.so.1",
]);

async function archiveOf(members: readonly Member[]): Promise<Buffer> {
  const tar = pack();
  for (const { content, ...header } of members) tar.entry(header, content);
  tar.finalize();
  return gzipSync(await buffer(tar));
}

let server: http.Server;
let base: string;
let served: Buffer;
let requests = 0;

beforeAll(async () => {
  server = http.createServer((_req, res) => {
    requests++;
    res.writeHead(200).end(served);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

let dir: string;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-staged-directory-"));
  served = await archiveOf(TREE);
  requests = 0;
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function sourceFor(sha256: string, os = "linux", member = "release/runtime"): ModuleSource {
  const read = readModuleSources({
    native: [{ name: "runtime", format: "tree", os, arch: "amd64", entry: "directory", path: "./native/runtime" }],
    sources: {
      runtime: {
        version: "1.0.0",
        purl: "pkg:generic/runtime",
        url: `${base}/runtime-{version}.tgz`,
        archive: "tar.gz",
        notices: ["./LICENSE"],
        entries: { "./native/runtime": { upstream: "x", member, sha256 } },
      },
    },
  });
  expect(read.problems).toEqual([]);
  return read.sources[0]!;
}

const stage = (source: ModuleSource) => ensureStagedEntry(dir, source, source.entries[0]!);
const at = (relative: string) => path.join(dir, "native/runtime", relative);

// A Windows filesystem keeps no execute bit, so a Linux directory cannot be verified on one.
describe.skipIf(process.platform === "win32")("staging a native directory", () => {
  it("puts the archive's directory in place whole, its links and execute bits as shipped", async () => {
    expect(await stage(sourceFor(PIN))).toEqual({ state: "match" });
    expect(await listPayloadFiles(at(""))).toEqual(STAGED);
    expect(fs.readlinkSync(at("lib/libx.so"))).toBe("libx.so.1");
    expect(fs.readFileSync(at("bin/alias"), "utf8")).toBe("#!/bin/sh\n");
    expect(fs.statSync(at("bin/tool")).mode & 0o111).not.toBe(0);
    expect(fs.readdirSync(path.join(dir, "native"))).toEqual(["runtime"]);
  });

  it.each<[string, () => void]>([
    ["one byte of a file", () => fs.writeFileSync(at("lib/libx.so.1"), "elF")],
    ["an execute bit", () => fs.chmodSync(at("lib/libx.so.1"), 0o755)],
    ["a file more", () => fs.writeFileSync(at("lib/extra.so"), "extra")],
    ["a file less", () => fs.rmSync(at("bin/tool"))],
  ])("stages it again when it holds %s", async (_label, change) => {
    const source = sourceFor(PIN);
    await stage(source);
    await stage(source);
    expect(requests).toBe(1);
    change();
    expect((await checkStagedEntry(dir, source, source.entries[0]!)).state).toBe("mismatch");
    expect(await stage(source)).toEqual({ state: "match" });
    expect(requests).toBe(2);
    expect(await checkStagedEntry(dir, source, source.entries[0]!)).toEqual({ state: "match" });
    expect(fs.readdirSync(path.join(dir, "native"))).toEqual(["runtime"]);
  });

  it("replaces a link standing at the path, leaving what it led to alone", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "telo-staged-outside-"));
    try {
      fs.writeFileSync(path.join(outside, "kept.txt"), "kept");
      fs.mkdirSync(path.join(dir, "native"));
      fs.symlinkSync(outside, path.join(dir, "native/runtime"));
      expect(await stage(sourceFor(PIN))).toEqual({ state: "match" });
      expect(fs.lstatSync(path.join(dir, "native/runtime")).isDirectory()).toBe(true);
      expect(fs.readdirSync(outside)).toEqual(["kept.txt"]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it.each<[string, Member[]]>([
    ["a member climbing out of it", [{ name: "release/runtime/../../../evil", content: "x" }]],
    ["a member entering it through '..'", [{ name: "other/../release/runtime/evil", content: "x" }]],
    ["a link climbing out of it", [{ name: "release/runtime/up", type: "symlink", linkname: "../elsewhere.txt" }]],
    ["an absolute link", [{ name: "release/runtime/abs", type: "symlink", linkname: "/etc/hostname" }]],
    ["a link to a directory of it", [{ name: "release/runtime/lib64", type: "symlink", linkname: "lib" }]],
    ["a hard link to a file outside it", [{ name: "release/runtime/hard", type: "link", linkname: "release/elsewhere.txt" }]],
    [
      "a member written through a link",
      [
        { name: "release/runtime/out", type: "symlink", linkname: "bin/tool" },
        { name: "release/runtime/out/evil", content: "x" },
      ],
    ],
    ["a path twice", [{ name: "release/runtime/bin/tool", content: "again" }]],
    ["an entry that is no file", [{ name: "release/runtime/pipe", type: "fifo" }]],
    ["a backslash in a name", [{ name: "release/runtime/..\\evil", content: "x" }]],
  ])("refuses an archive with %s, writing nothing", async (_label, extra) => {
    served = await archiveOf([...TREE, ...extra]);
    const rejection = stage(sourceFor(PIN));
    await expect(rejection).rejects.toBeInstanceOf(ArchiveContentError);
    // Refused for what it holds, before its digest is compared to the pin.
    await expect(rejection).rejects.toThrow("cannot be staged");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it.each([
    ["is one file", "release/elsewhere.txt", "is one file in the archive"],
    ["the archive does not have", "release/missing", "is not in the archive"],
  ])("refuses a member that %s", async (_label, member, message) => {
    const rejection = stage(sourceFor(PIN, "linux", member));
    await expect(rejection).rejects.toBeInstanceOf(ArchiveContentError);
    await expect(rejection).rejects.toThrow(message);
  });
});

// Not skipped on Windows: the pin ignores execute bits there, and a chmod that does nothing on Windows leaves the assertions true.
describe("staging a windows native directory", () => {
  it("pins a windows directory whatever its files' execute bits", async () => {
    const source = sourceFor(WINDOWS_PIN, "windows");
    expect(await stage(source)).toEqual({ state: "match" });
    fs.chmodSync(at("lib/libx.so.1"), 0o755);
    expect(await checkStagedEntry(dir, source, source.entries[0]!)).toEqual({ state: "match" });
  });
});
