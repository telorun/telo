import type { ArtifactLayer } from "@telorun/analyzer";
import { spawn, type ChildProcess } from "node:child_process";
import { realpathSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { computeFilesIntegrity, type PayloadFile } from "../src/bundle/files-integrity.js";
import { LAYER_TREES_DIRECTORY, ModuleArtifact } from "../src/bundle/module-artifact.js";
import { NpmControllerLoader, __testing__ } from "../src/controller-loaders/npm-loader.js";
import { readOriginDigests } from "../src/manifest-sources/origin-digests.js";
import type { TransportRegistry } from "../src/transports/transport-registry.js";

/**
 * Several processes filling one `.telo/cache` at once (`kernel/specs/runtime-seam.md`
 * §9): no lock, content entries published by rename, index entries one file per
 * name. Each case runs real processes over a real directory.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");
const WRITER = path.join(here, "__fixtures__", "shared-cache", "writer.mjs");
const FIXTURE = path.join(here, "__fixtures__", "npm-controller");
const TMP_ROOT = realpathSync.native(os.tmpdir());
const BASE_URI = pathToFileURL(path.join(repoRoot, "fake-manifest.yaml")).href;
const REF = "oci://reg.test/acme/demo@1.0.0#sha256-abc";

/** The fixture controller under a version: another version is another alias,
 *  so another dependency set and another install root. */
const purlOf = (version: string) =>
  `pkg:npm/@telorun/npm-loader-fixture@${version}?local_path=${path.relative(repoRoot, FIXTURE).split(path.sep).join("/")}#echo`;

let work: string;
let entryUrl: string;
const started: ChildProcess[] = [];

beforeEach(async () => {
  work = await fs.mkdtemp(path.join(TMP_ROOT, "telo-shared-cache-"));
  const manifest = path.join(work, "telo.yaml");
  await fs.writeFile(manifest, "kind: Telo.Application\nmetadata:\n  name: Shared\n");
  entryUrl = pathToFileURL(manifest).href;
});

afterEach(async () => {
  for (const child of started.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
  await fs.rm(work, { recursive: true, force: true });
});

interface Running {
  child: ChildProcess;
  /** Resolves with the first line equal to `line`. */
  line(line: string): Promise<void>;
  /** Resolves with the exit code and everything printed. */
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string[]; stderr: string }>;
}

function writer(mode: string, args: unknown): Running {
  const child = spawn(process.execPath, [WRITER, mode, JSON.stringify(args)], { stdio: ["pipe", "pipe", "pipe"] });
  started.push(child);
  const stdout: string[] = [];
  let stderr = "";
  const waiting = new Map<string, () => void>();
  createInterface({ input: child.stdout! }).on("line", (text) => {
    stdout.push(text);
    waiting.get(text)?.();
  });
  child.stderr!.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string[]; stderr: string }>(
    (resolve) => child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr })),
  );
  return {
    child,
    line: (line) =>
      new Promise<void>((resolve, reject) => {
        if (stdout.includes(line)) return resolve();
        waiting.set(line, resolve);
        void exited.then((result) =>
          reject(new Error(`the writer ended before printing '${line}' (${result.code ?? result.signal}):\n${result.stderr}`)),
        );
      }),
    exited,
  };
}

/** What a writer printed last, parsed, once it exited 0. */
async function result<T>(running: Running): Promise<T> {
  const done = await running.exited;
  expect(done.code, done.stderr).toBe(0);
  return JSON.parse(done.stdout.at(-1)!) as T;
}

async function layerOf(role: ArtifactLayer["role"], blobByte: string, files: PayloadFile[], selector?: ArtifactLayer["selector"]) {
  const layer: ArtifactLayer = {
    role,
    ...(selector ? { selector } : {}),
    blob: `sha256:${blobByte.repeat(64)}`,
    integrity: await computeFilesIntegrity(files),
  };
  return layer;
}

const file = (name: string, content: string): PayloadFile => ({ name, content: Buffer.from(content) });

/** A layered module of a controller layer and a common layer, as a writer
 *  takes it and as an in-process artifact takes it. */
async function layeredModule(dir: string) {
  const code = [file("nodejs/c.mjs", "export const create = () => ({});")];
  const common = [file("LICENSE", "MIT"), file("public/index.html", "<h1>hi</h1>")];
  const controller = await layerOf("controller", "1", code, { format: "js" });
  const commonLayer = await layerOf("common", "2", common);
  const byBlob = { [controller.blob]: code, [commonLayer.blob]: common };
  return {
    controller,
    common: commonLayer,
    forWriter: (block: string[] = []) => ({
      pinnedRef: REF,
      dir,
      layers: [controller, commonLayer],
      files: Object.fromEntries(
        Object.entries(byBlob).map(([blob, files]) => [
          blob,
          files.map((f) => ({ name: f.name, content: Buffer.from((f as { content: Buffer }).content).toString("base64") })),
        ]),
      ),
      block,
    }),
    inProcess: () =>
      new ModuleArtifact({
        pinnedRef: REF,
        layers: [controller, commonLayer],
        dir,
        transports: { fetchLayer: async (_ref: string, blob: string) => byBlob[blob]! } as unknown as TransportRegistry,
      }),
  };
}

/** Every file under `dir`, relative, with `/` separators. */
async function walk(dir: string): Promise<string[]> {
  return (await fs.readdir(dir, { recursive: true })).map((name) => String(name).split(path.sep).join("/")).sort();
}

describe("processes sharing one cache", () => {
  it(
    "cold-start one npm-delivered controller and one layered module at once while another keeps loading from an older install root",
    async () => {
      // The older root: another dependency set, published before anything races.
      await new NpmControllerLoader({ entryUrl }).load(purlOf("1.0.0"), BASE_URI);
      const runner = await __testing__.installRootIn(entryUrl);
      const [olderRoot] = await fs.readdir(runner).then((names) => names.filter((n) => !n.startsWith(".")));

      const holder = writer("hold", { entryUrl, purl: purlOf("1.0.0"), baseUri: BASE_URI, root: path.join(runner, olderRoot!) });
      await holder.line("ready");

      const moduleDir = path.join(work, "module");
      const layered = await layeredModule(moduleDir);
      const writers = Array.from({ length: 3 }, () =>
        writer("cold", { entryUrl, purl: purlOf("latest"), baseUri: BASE_URI, module: layered.forWriter() }),
      );
      const outcomes = await Promise.all(writers.map((w) => result<{ controllerTree: string; filesTree: string }>(w)));

      holder.child.stdin!.end();
      const held = await result<{ iterations: number; sources: string[]; digests: string[] }>(holder);
      // Every load the holder made while the others installed found its root
      // published and unchanged.
      expect(held.sources).toEqual(["cache"]);
      expect(held.digests).toHaveLength(1);

      // One tree per set, whichever writer's copy stood, complete.
      expect(new Set(outcomes.map((o) => o.controllerTree)).size).toBe(1);
      expect(new Set(outcomes.map((o) => o.filesTree)).size).toBe(1);
      expect(await walk(outcomes[0]!.controllerTree)).toEqual(["LICENSE", "nodejs", "nodejs/c.mjs", "public", "public/index.html"]);
      expect(await walk(outcomes[0]!.filesTree)).toEqual(["LICENSE", "public", "public/index.html"]);

      // The older root and the new one, no temporary left by a racer that lost,
      // and no lock anywhere.
      const entries = await walk(work);
      expect((await fs.readdir(runner)).filter((n) => !n.startsWith(".")).sort()).toHaveLength(2);
      expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
      expect(entries.filter((name) => name.endsWith(".lock") || name.split("/").includes(".lock"))).toEqual([]);
      expect((await walk(path.join(moduleDir, LAYER_TREES_DIRECTORY))).filter((name) => !name.includes("/"))).toHaveLength(2);
    },
    { timeout: 180_000 },
  );

  it("starts at once after a writer was killed in the middle of building a tree", async () => {
    const moduleDir = path.join(work, "module");
    const layered = await layeredModule(moduleDir);
    // The common layer is extracted first; the controller layer is never answered.
    const killed = writer("block", { module: layered.forWriter([layered.controller.blob]) });
    await killed.line("blocked");
    const trees = path.join(moduleDir, LAYER_TREES_DIRECTORY);
    const partial = (await fs.readdir(trees)).filter((name) => name.endsWith(".tmp"));
    expect(partial).toHaveLength(1);
    expect(await walk(path.join(trees, partial[0]!))).toEqual(["LICENSE", "public", "public/index.html"]);
    killed.child.kill("SIGKILL");
    expect((await killed.exited).signal).toBe("SIGKILL");

    const resolved = await layered.inProcess().materializeController({ format: "js" });

    expect(resolved?.transferred).toBe(true);
    expect(await walk(resolved!.layer.dir)).toEqual(["LICENSE", "nodejs", "nodejs/c.mjs", "public", "public/index.html"]);
    // The killed writer's temporary is never read, and nothing waits on it.
    expect((await fs.readdir(trees)).sort()).toEqual([path.basename(resolved!.layer.dir), partial[0]!].sort());
  });

  it("keeps every tag two processes record at once", async () => {
    const manifestsDir = path.join(work, ".telo", "cache", "manifests");
    const digest = `sha256:${"ab".repeat(32)}`;
    const recorders = ["oci://reg.test/acme/a", "oci://reg.test/acme/b"].map((prefix) =>
      writer("tags", { manifestsDir, prefix, count: 40, digest }),
    );
    for (const recorder of recorders) await result(recorder);

    const recorded = await readOriginDigests(manifestsDir);
    expect(recorded.size).toBe(80);
    for (const prefix of ["oci://reg.test/acme/a", "oci://reg.test/acme/b"]) {
      for (let i = 0; i < 40; i++) expect(recorded.get(`${prefix}@${i}`)).toBe(digest);
    }
  });
});
