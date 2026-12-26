import { makeTarGz } from "@telorun/kernel";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildArchive } from "../src/deploy/build-archive.js";
import type { DeployBuildDocument } from "../src/deploy/deploy-contract.js";
import { createLogger } from "../src/logger.js";
import { Output, installOutput } from "../src/output.js";

/**
 * `telo deploy build --contract 2` on a source tree: the packages its lockfile fixes are read where
 * they are installed and fetched by `resolved` and `integrity` where they are not, never running a
 * lifecycle script, and the archive is one digest whichever way they arrived.
 */

const BIN = fileURLToPath(new URL("../bin/telo.mjs", import.meta.url));

let dir: string;
let restoreOutput: () => void;
let registry: http.Server;
let base: string;
/** Every path the fake registry was asked, a mirror request with its upstream URL. */
const asked: string[] = [];
const tarballs = new Map<string, Buffer>();
const integrity = new Map<string, string>();
let marker: string;

const sri = (bytes: Buffer): string => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

beforeAll(async () => {
  marker = path.join(fs.realpathSync.native(os.tmpdir()), `telo-postinstall-ran-${process.pid}`);
  const packages = {
    padx: {
      "package.json": JSON.stringify({
        name: "padx",
        version: "1.0.0",
        main: "index.js",
        dependencies: { repeatx: "2.0.0" },
        scripts: { postinstall: `node -e "require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')"` },
      }),
      "index.js": '/*! padx license */\nconst repeat = require("repeatx");\nmodule.exports = (text) => repeat(".", 3) + text;\n',
    },
    repeatx: {
      "package.json": JSON.stringify({ name: "repeatx", version: "2.0.0", main: "lib/repeat.js" }),
      "lib/repeat.js": "module.exports = (text, times) => text.repeat(times);\n",
    },
  };
  for (const [name, files] of Object.entries(packages)) {
    const bytes = await makeTarGz(Object.entries(files).map(([file, content]) => ({ name: `package/${file}`, content })));
    tarballs.set(name, bytes);
    integrity.set(name, sri(bytes));
  }
  registry = http.createServer((request, response) => {
    const url = new URL(request.url!, "http://registry");
    const upstream = url.pathname === "/mirror" ? new URL(url.searchParams.get("url")!) : url;
    asked.push(url.pathname === "/mirror" ? `mirror ${upstream.href}` : url.pathname);
    const name = /^\/([^/]+)\/-\//.exec(upstream.pathname)?.[1];
    const bytes = name === undefined ? undefined : tarballs.get(name);
    if (!bytes) return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "application/octet-stream" }).end(bytes);
  });
  await new Promise<void>((resolve) => registry.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => registry.close(resolve));
});

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-source-")));
  asked.length = 0;
  restoreOutput = installOutput(
    new Output({ format: "json", stdout: { write: () => {} }, stderr: { write: () => {} }, env: { NO_COLOR: "1" } }),
  );
});

afterEach(() => {
  restoreOutput();
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(marker, { force: true });
});

function write(file: string, text: string): string {
  const target = path.join(dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  return target;
}

/** A workspace whose library's TypeScript controller imports `padx`, which requires `repeatx`. */
function workspace(root: string): string {
  write(`${root}/telo-workspace.yaml`, "telo: 0.143.0\n");
  write(`${root}/package.json`, JSON.stringify({ private: true, dependencies: { padx: "1.0.0" } }));
  write(
    `${root}/libs/greet/telo.yaml`,
    `kind: Telo.Library
metadata: { name: Greet, version: 1.0.0, license: MIT }
exports: { kinds: [Hello] }
---
kind: Telo.Definition
metadata: { name: Hello }
extends: Telo.Task
controllers: ["pkg:telo/local/js?path=./nodejs/greet.mjs&local_path=./nodejs/src/index.ts#Hello"]
schema: { type: object, additionalProperties: false }
`,
  );
  write(
    `${root}/libs/greet/nodejs/src/index.ts`,
    `import padx from "padx";
export const Hello = { create: () => ({ run: async () => void padx("hello") }) };
`,
  );
  return write(
    `${root}/apps/hello/telo.yaml`,
    `kind: Telo.Application
metadata: { name: Hello, version: 1.0.0 }
imports: { Greet: ../../libs/greet }
targets: [!ref hello]
---
kind: Greet.Hello
metadata: { name: hello }
`,
  );
}

function npmLock(root: string, packages: Record<string, unknown> = npmPackages()): void {
  write(`${root}/package-lock.json`, JSON.stringify({ name: "ws", lockfileVersion: 3, requires: true, packages }));
}

function npmPackages(): Record<string, unknown> {
  return {
    "": { dependencies: { padx: "1.0.0" } },
    "node_modules/padx": {
      version: "1.0.0",
      resolved: `${base}/padx/-/padx-1.0.0.tgz`,
      integrity: integrity.get("padx"),
      dependencies: { repeatx: "2.0.0" },
      hasInstallScript: true,
    },
    "node_modules/repeatx": { version: "2.0.0", resolved: `${base}/repeatx/-/repeatx-2.0.0.tgz`, integrity: integrity.get("repeatx") },
  };
}

/** pnpm writes no tarball URL for a registry package: it is the npm registry's, asked of the mirror here. */
function pnpmLock(root: string): void {
  write(
    `${root}/pnpm-lock.yaml`,
    `lockfileVersion: '9.0'
settings: { autoInstallPeers: true, excludeLinksFromLockfile: false }
importers:
  .:
    dependencies:
      padx: { specifier: 1.0.0, version: 1.0.0 }
packages:
  padx@1.0.0:
    resolution: { integrity: ${integrity.get("padx")} }
    hasBin: false
  repeatx@2.0.0:
    resolution: { integrity: ${integrity.get("repeatx")} }
snapshots:
  padx@1.0.0:
    dependencies: { repeatx: 2.0.0 }
  repeatx@2.0.0: {}
`,
  );
}

/** A package as an installer lays it out: the tarball's contents below `directory`. */
async function installed(directory: string, name: string): Promise<void> {
  const { readTarGz } = await import("@telorun/kernel");
  for (const entry of await readTarGz(tarballs.get(name)!)) {
    if ("link" in entry) continue;
    const target = path.join(dir, directory, entry.name.slice("package/".length));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.content);
  }
}

/** The workspace a manifest of `workspace()` lies in: the first directory below the test's. */
const rootOf = (manifest: string): string => path.join(dir, path.relative(dir, manifest).split(path.sep)[0]!);

let outputs = 0;
async function build(manifest: string): Promise<DeployBuildDocument> {
  const output = path.join(dir, `out-${outputs++}`);
  fs.mkdirSync(output);
  return buildArchive({ manifest, output, contract: 2, root: rootOf(manifest), log: createLogger(false), report: () => {} });
}

/** The built CLI, as a release runs it: one JSON document on stdout. */
function cli(args: string[], env: Record<string, string>): Promise<{ status: number | null; document: DeployBuildDocument | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: dir, env: { PATH: process.env.PATH!, HOME: dir, NO_COLOR: "1", ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, document: stdout === "" ? null : (JSON.parse(stdout) as DeployBuildDocument), stderr }));
  });
}

const errorsOf = (document: DeployBuildDocument) => document.diagnostics.filter((diagnostic) => diagnostic.severity === "error");

describe("a source tree's packages", () => {
  it("give one archive digest installed hoisted, installed in a virtual store, fetched directly and fetched through a mirror, and no lifecycle script runs", async () => {
    const hoisted = workspace("hoisted");
    npmLock("hoisted");
    await installed("hoisted/node_modules/padx", "padx");
    await installed("hoisted/node_modules/repeatx", "repeatx");

    const store = workspace("store");
    pnpmLock("store");
    await installed("store/node_modules/.pnpm/padx@1.0.0/node_modules/padx", "padx");
    await installed("store/node_modules/.pnpm/repeatx@2.0.0/node_modules/repeatx", "repeatx");
    fs.symlinkSync("../../repeatx@2.0.0/node_modules/repeatx", path.join(dir, "store/node_modules/.pnpm/padx@1.0.0/node_modules/repeatx"), "dir");
    fs.symlinkSync(".pnpm/padx@1.0.0/node_modules/padx", path.join(dir, "store/node_modules/padx"), "dir");

    const fetched = workspace("fetched");
    npmLock("fetched");

    const mirrored = workspace("mirrored");
    pnpmLock("mirrored");

    const documents = [await build(hoisted), await build(store)];
    expect(asked).toEqual([]);
    documents.push(await build(fetched));
    expect(asked.sort()).toEqual(["/padx/-/padx-1.0.0.tgz", "/repeatx/-/repeatx-2.0.0.tgz"]);
    asked.length = 0;

    const output = path.join(dir, "out-mirror");
    const run = await cli(["deploy", "build", mirrored, "--contract", "2", "--root", rootOf(mirrored), "--output", output], { TELO_SOURCE_MIRROR: `${base}/mirror` });
    expect(run.status, run.stderr).toBe(0);
    expect(run.document!.contract).toBe(2);
    documents.push(run.document!);
    expect(asked.sort()).toEqual([
      "mirror https://registry.npmjs.org/padx/-/padx-1.0.0.tgz",
      "mirror https://registry.npmjs.org/repeatx/-/repeatx-2.0.0.tgz",
    ]);

    for (const document of documents) expect(errorsOf(document)).toEqual([]);
    expect(new Set(documents.map((document) => document.archive!.digest)).size).toBe(1);
    const { readTarGz } = await import("@telorun/kernel");
    const archived = await readTarGz(fs.readFileSync(documents[0]!.archive!.file));
    const textOf = (name: string): string => {
      const file = archived.find((entry) => entry.name === `app/libs/greet/nodejs/${name}`);
      return file && "content" in file ? Buffer.from(file.content).toString() : "";
    };
    expect(textOf("greet.mjs")).toContain('"padx@1.0.0/index.js"(');
    expect(textOf("greet.mjs")).toContain('"repeatx@2.0.0/lib/repeat.js"(');
    expect(textOf("greet.mjs.LEGAL.txt")).toContain("/*! padx license */");
    // A fetched package is named by the lockfile that fixed it, never by where it was laid out.
    expect(documents[2]!.sources).toContain(path.join(dir, "fetched/package-lock.json"));
    expect(documents[2]!.sources.filter((source) => !source.startsWith(path.join(dir, "fetched")))).toEqual([]);
    expect(fs.existsSync(marker)).toBe(false);
  }, 120_000);

  it("is an error at the module's manifest naming the lockfile when it fixes no entry for an import", async () => {
    const manifest = workspace("ws");
    const packages = npmPackages();
    delete packages["node_modules/padx"];
    npmLock("ws", packages);
    const document = await build(manifest);
    expect(document.ok).toBe(false);
    expect(errorsOf(document)).toEqual([
      expect.objectContaining({
        file: expect.stringMatching(/libs[\\/]greet[\\/]telo\.yaml$/),
        message: expect.stringContaining(`${path.join(dir, "ws/package-lock.json")} fixes no 'padx'`),
      }),
    ]);
    expect(asked).toEqual([]);
  });

  it("is an error at the module's manifest naming a lockfile this telo cannot read", async () => {
    const manifest = workspace("ws");
    write("ws/yarn.lock", "# yarn lockfile v1\n");
    const document = await build(manifest);
    expect(document.ok).toBe(false);
    expect(errorsOf(document)).toEqual([
      expect.objectContaining({
        file: expect.stringMatching(/libs[\\/]greet[\\/]telo\.yaml$/),
        message: expect.stringContaining(`${path.join(dir, "ws/yarn.lock")} is a lockfile this telo cannot read`),
      }),
    ]);
  });
});
