import { Kernel, LocalFileSource, LocalManifestCacheSource } from "@telorun/kernel";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deployMachine } from "../src/commands/deploy.js";
import type { DeployClosure, DeployPrepareDocument } from "../src/deploy/deploy-contract.js";
import { prepareClosure } from "../src/deploy/prepare-closure.js";
import { createLogger } from "../src/logger.js";
import { Output, installOutput } from "../src/output.js";

/**
 * `telo deploy prepare`: an unpacked archive as a tree a kernel starts from with no network and
 * nothing to write, prepared with no module code run — and the machine contract's invocations.
 */

const PLATFORM = { os: "linux", arch: "arm64", libc: "gnu", abi: "node-137" };

let dir: string;
let restoreOutput: () => void;

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-prepare-")));
  restoreOutput = installOutput(
    new Output({ format: "json", stdout: { write: () => {} }, stderr: { write: () => {} }, env: { NO_COLOR: "1" } }),
  );
  vi.stubEnv("TELO_CACHE_DIR", path.join(dir, "cache"));
});

afterEach(() => {
  restoreOutput();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  process.exitCode = undefined;
  delete (globalThis as Record<string, unknown>).__teloPrepareTest;
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(file: string, text: string): string {
  const target = path.join(dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  return target;
}

/** What an archive unpacks to: built controllers, no sources. */
function unpackedArchive(controllers = '["pkg:telo/local/js?path=./nodejs/lib.mjs&local_path=./nodejs/src/index.ts#Task"]'): string {
  write(
    "app/lib/telo.yaml",
    `kind: Telo.Library
metadata: { name: Lib, version: 1.0.0, license: MIT }
exports: { kinds: [Task, Runs] }
---
kind: Telo.Definition
metadata: { name: Task }
capability: Telo.Runnable
controllers: ${controllers}
schema: { type: object, additionalProperties: false, properties: { text: { type: string, x-telo-eval: compile } } }
---
kind: Telo.Definition
metadata: { name: Runs }
capability: Telo.Runnable
controllers: ["pkg:telo/local/js?path=./nodejs/lib.mjs&local_path=./nodejs/src/index.ts#Runs"]
schema:
  type: object
  additionalProperties: false
  properties: { source: { type: string, x-telo-application-source: {} } }
`,
  );
  write(
    "app/lib/nodejs/lib.mjs",
    `import { Stream } from "@telorun/sdk";
(globalThis.__teloPrepareTest ??= []).push("imported");
export const Task = { create: (resource) => ({ run: async () => globalThis.__teloPrepareTest.push(resource.text + typeof Stream) }) };
export const Runs = { create: () => ({ run: async () => {} }) };
`,
  );
  write("app/child/telo.yaml", `kind: Telo.Application\nmetadata: { name: Child }\nimports: { Lib: ../lib }\ntargets: [!ref task]\n---\nkind: Lib.Task\nmetadata: { name: task }\ntext: !cel "'child' + string(1 + 1)"\n`);
  return write(
    "app/telo.yaml",
    `kind: Telo.Application
metadata: { name: App, version: 1.0.0 }
imports: { Lib: ./lib }
variables: { name: { type: string, env: NAME, default: you } }
targets: [!ref task, !ref child]
---
kind: Lib.Task
metadata: { name: task }
text: !cel "'hello ' + variables.name"
---
kind: Lib.Runs
metadata: { name: child }
source: ./child/telo.yaml
`,
  );
}

const prepare = (entry: string): Promise<DeployPrepareDocument> =>
  prepareClosure({ entry, platform: PLATFORM, output: dir, contract: 1, log: createLogger(false), report: () => {} });

const listing = (): string[] =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      const { mtimeNs, size } = fs.statSync(file, { bigint: true });
      return `${path.relative(dir, file)} ${size} ${mtimeNs}`;
    })
    .sort();

describe("a prepared closure", () => {
  it("starts with no network and nothing written, its child application too, having run no module code", async () => {
    const entry = unpackedArchive();
    const document = await prepare(entry);
    expect(document.diagnostics).toEqual([]);
    expect(document).toMatchObject({ contract: 1, ok: true, refusals: [] });
    expect(globalThis).not.toHaveProperty("__teloPrepareTest");

    const closure = JSON.parse(fs.readFileSync(path.join(dir, "closure.json"), "utf8")) as DeployClosure;
    expect(closure).toMatchObject({
      format: 1,
      telo: document.telo,
      kernel: "node",
      platform: PLATFORM,
      entry: "app/telo.yaml",
      application: { name: "App", version: "1.0.0" },
      inputs: { variables: [{ name: "name", env: "NAME" }], secrets: [], ports: [] },
      needs: { reportVersion: 1, applications: [{ path: "child", needs: [] }] },
      warnings: [],
    });

    const before = listing();
    vi.stubGlobal("fetch", () => {
      throw new Error("the network was asked");
    });
    let logged = "";
    const stdout = { write: (chunk: string) => ((logged += chunk), true) } as unknown as NodeJS.WritableStream;
    for (const manifest of [entry, path.join(dir, "app/child/telo.yaml")]) {
      const kernel = new Kernel({
        sources: [new LocalFileSource(), new LocalManifestCacheSource(path.dirname(manifest), path.join(dir, "cache/manifests"))],
        stdout,
        stderr: stdout,
      });
      await kernel.load(manifest, { cacheDir: path.join(dir, "cache") });
      await kernel.start();
      expect(kernel.exitCode).toBe(0);
    }
    expect((globalThis as Record<string, any>).__teloPrepareTest).toEqual(["imported", "hello youfunction", "child2function"]);
    expect(logged).not.toContain("WARN");
    expect(listing()).toEqual(before);
  }, 60_000);

  it("is refused for what the check refuses, with no closure written", async () => {
    unpackedArchive();
    const document = await prepare(write("app/telo.yaml", "kind: Telo.Application\nmetadata: { name: App }\ntargets: [!ref nothing]\n"));
    expect(document.ok).toBe(false);
    expect(document.diagnostics.some((d) => d.severity === "error" && d.code !== undefined)).toBe(true);
    expect(fs.existsSync(path.join(dir, "closure.json"))).toBe(false);
  });

  it("places a nested entry's diagnostics against app, whatever marker lies below it", async () => {
    unpackedArchive();
    write("app/apps/telo-workspace.yaml", "telo: 0.143.0\n");
    const document = await prepare(write("app/apps/x/telo.yaml", "kind: Telo.Application\nmetadata: { name: App }\ntargets: [!ref nothing]\n"));
    expect(document.diagnostics.length).toBeGreaterThan(0);
    expect(document.diagnostics.map((d) => d.file)).toEqual(Array(document.diagnostics.length).fill("apps/x/telo.yaml"));
  });

  it("is refused for a kind only a crate build delivers, and for a bundle the archive lacks", async () => {
    const crate = await prepare(unpackedArchive('["pkg:cargo/acme-task?local_path=./rust#Task"]'));
    expect(crate.refusals.map((refusal) => refusal.code)).toEqual(["ERR_DEPLOY_CONTROLLER_NOT_PORTABLE"]);

    const entry = unpackedArchive();
    fs.rmSync(path.join(dir, "app/lib/nodejs/lib.mjs"));
    const missing = await prepare(entry);
    expect(missing.ok).toBe(false);
    expect(missing.diagnostics.map((d) => d.message).join("\n")).toContain("Task has no controller a run on linux/arm64 could load");
  });
});

describe("the machine contract", () => {
  async function invoke(...args: string[]): Promise<{ status: unknown; document: any }> {
    let stdout = "";
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => ((stdout += String(chunk)), true));
    const quiet = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    process.exitCode = undefined;
    try {
      deployMachine(["deploy", ...args]);
      await vi.waitFor(() => expect(process.exitCode).toBeDefined(), { timeout: 20_000 });
    } finally {
      spy.mockRestore();
      quiet.mockRestore();
    }
    return { status: process.exitCode, document: stdout === "" ? null : JSON.parse(stdout) };
  }

  it("answers one document and 0 for what it did, 1 for what it refused", async () => {
    const manifest = write("ok/telo.yaml", "kind: Telo.Application\nmetadata: { name: App }\n");
    const built = await invoke("build", manifest, "--contract", "1", "--output", path.join(dir, "out"));
    expect(built).toMatchObject({ status: 0, document: { contract: 1, ok: true, archive: { file: path.join(dir, "out/application.tar.gz") } } });
    const refused = await invoke("build", path.join(dir, "none.yaml"), "--contract", "1", "--output", path.join(dir, "out2"));
    expect(refused).toMatchObject({ status: 1, document: { ok: false, archive: null, application: null } });
  });

  it("places a generation 2 build's diagnostics against --root, whatever marker lies below it", async () => {
    const broken = "kind: Telo.Application\nmetadata: { name: App }\ntargets: [!ref missing]\n";
    for (const [tree, marker] of [["bare", undefined], ["marked", "src/apps/telo-workspace.yaml"]] as const) {
      const manifest = write(`${tree}/src/apps/x/telo.yaml`, broken);
      if (marker) write(`${tree}/${marker}`, "telo: 0.143.0\n");
      const built = await invoke("build", manifest, "--contract", "2", "--root", path.join(dir, tree, "src"), "--output", path.join(dir, `${tree}-out`));
      expect(built.status, tree).toBe(1);
      expect(built.document.diagnostics.map((diagnostic: { file: string }) => diagnostic.file), tree).toEqual(
        Array(built.document.diagnostics.length).fill("apps/x/telo.yaml"),
      );
      expect(built.document.diagnostics.length, tree).toBeGreaterThan(0);
    }
  });

  it("refuses with 2 and no document an unknown generation or an invocation outside the contract", async () => {
    const manifest = write("ok/telo.yaml", "kind: Telo.Application\nmetadata: { name: App }\n");
    const target = ["--platform", "linux/amd64", "--abi", "node-137"];
    write("full/file", "x");
    for (const args of [
      ["build", manifest, "--contract", "3", "--output", path.join(dir, "a")],
      ["build", "ok/telo.yaml", "--contract", "1", "--output", path.join(dir, "b")],
      ["build", manifest, "--contract", "1", "--output", path.join(dir, "full")],
      ["build", manifest, "--contract", "1", "--output", path.join(dir, "c"), "--verbose"],
      ["build", manifest, "--contract", "2", "--output", path.join(dir, "g")],
      ["build", manifest, "--contract", "2", "--root", path.join(dir, "elsewhere"), "--output", path.join(dir, "h")],
      ["build", manifest, "--contract", "1", "--root", dir, "--output", path.join(dir, "i")],
      ["prepare", "--contract", "1", "--entry", "oci://ghcr.io/acme/app@1.0.0", "--output", path.join(dir, "d"), ...target],
      ["prepare", "--contract", "1", "--entry", "../app/telo.yaml", "--output", path.join(dir, "e"), ...target],
      ["prepare", "--contract", "1", "--entry", "app/telo.yaml", "--output", path.join(dir, "f"), ...target],
      ["prepare", "--contract", "1", "--entry", "app/telo.yaml", "--output", dir, "--platform", "linux/amd64/bionic", "--abi", "node-137"],
    ]) {
      expect(await invoke(...args), args.join(" ")).toEqual({ status: 2, document: null });
    }
  });
});
