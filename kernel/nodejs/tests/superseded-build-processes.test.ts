import { spawn, type ChildProcess } from "node:child_process";
import { realpathSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * Processes sharing one build family (`kernel/specs/runtime-seam.md` §9): a
 * superseded build is reclaimed only once no index names it and its use mark
 * is a day old, so a process still running from it keeps it.
 */

const PROCESS = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "build-cache", "process.mjs");
const TMP_ROOT = realpathSync.native(os.tmpdir());
const PURL = "pkg:telo/local/js?path=./nodejs/c.mjs&local_path=./nodejs/src/index.mjs";

let work: string;
const started: ChildProcess[] = [];

beforeEach(async () => {
  work = await fs.mkdtemp(path.join(TMP_ROOT, "telo-superseded-builds-"));
});

afterEach(async () => {
  for (const child of started.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
  await fs.rm(work, { recursive: true, force: true });
});

interface Running {
  child: ChildProcess;
  /** Every line printed so far. */
  stdout: string[];
  line(line: string): Promise<void>;
  exited: Promise<{ code: number | null; stdout: string[]; stderr: string }>;
}

function run(mode: string, args: unknown): Running {
  const child = spawn(process.execPath, [PROCESS, mode, JSON.stringify(args)], { stdio: ["pipe", "pipe", "pipe"] });
  started.push(child);
  const stdout: string[] = [];
  let stderr = "";
  const waiting = new Map<string, () => void>();
  createInterface({ input: child.stdout! }).on("line", (text) => {
    stdout.push(text);
    waiting.get(text)?.();
  });
  child.stderr!.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const exited = new Promise<{ code: number | null; stdout: string[]; stderr: string }>((resolve) =>
    child.on("close", (code) => resolve({ code, stdout, stderr })),
  );
  return {
    child,
    stdout,
    line: (line) =>
      new Promise<void>((resolve, reject) => {
        if (stdout.includes(line)) return resolve();
        waiting.set(line, resolve);
        void exited.then((done) => reject(new Error(`the process ended before printing '${line}':\n${done.stderr}`)));
      }),
    exited,
  };
}

async function result<T>(running: Running): Promise<T> {
  const done = await running.exited;
  expect(done.code, done.stderr).toBe(0);
  return JSON.parse(done.stdout.at(-1)!) as T;
}

describe("a build family shared by processes", () => {
  it(
    "keeps serving a held build while another process rebuilds in a loop, and reclaims only unnamed builds a day old",
    async () => {
      const moduleDir = path.join(work, "module");
      const source = path.join(moduleDir, "nodejs", "src", "index.mjs");
      await fs.mkdir(path.dirname(source), { recursive: true });
      await fs.writeFile(source, 'export const create = () => "held";\n');
      const cacheRoot = path.join(work, "cache");
      const args = { cacheRoot, purl: PURL, baseUri: pathToFileURL(path.join(moduleDir, "telo.yaml")).href, source };

      const holder = run("hold", args);
      await holder.line("ready");
      const held = JSON.parse(holder.stdout[holder.stdout.indexOf("ready") - 1]!) as { created: string; files: string[] };
      expect(held.created).toBe("held");
      // The build, and the linked entry it is imported from with the packages it imports.
      const heldEntries = [...new Set(held.files.map((file) => path.relative(cacheRoot, file).split(path.sep).slice(0, 2).join("/")))];
      expect(heldEntries.map((entry) => entry.split("/")[0]).sort()).toEqual(["controller-src", "linked"]);

      // A build no index names and a temporary a crashed writer left, last used two days ago.
      const family = path.join(cacheRoot, "controller-src");
      const stale = ["a".repeat(32), `${"a".repeat(32)}.4242.deadbeef.tmp`];
      const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      for (const name of stale) {
        await fs.mkdir(path.join(family, name));
        await fs.writeFile(path.join(family, name, "bundle.mjs"), "export const create = () => 'old';\n");
        await fs.utimes(path.join(family, name), twoDaysAgo, twoDaysAgo);
      }

      const rebuilt = await result<{ created: string[] }>(run("rebuild", { ...args, count: 5 }));
      expect(rebuilt.created).toEqual([0, 1, 2, 3, 4].map((i) => `rebuild ${i}`));

      holder.child.stdin!.end();
      const served = await result<{ reads: number; contents: number }>(holder);
      // Every read found the held files, unchanged.
      expect(served.reads).toBeGreaterThan(0);
      expect(served.contents).toBe(held.files.length);

      const names = await fs.readdir(family);
      for (const name of stale) expect(names).not.toContain(name);
      for (const entry of heldEntries) expect(await fs.stat(path.join(cacheRoot, entry)).then(() => true)).toBe(true);
    },
    // Two Node processes loading the kernel's sources and running esbuild six times.
    120_000,
  );

  it(
    "publishes one linked entry when two processes load the same bundle at once",
    async () => {
      const moduleDir = path.join(work, "module");
      const source = path.join(moduleDir, "nodejs", "src", "index.mjs");
      await fs.mkdir(path.dirname(source), { recursive: true });
      await fs.writeFile(source, 'export const create = () => "shared";\n');
      const cacheRoot = path.join(work, "cache");
      const args = { cacheRoot, purl: PURL, baseUri: pathToFileURL(path.join(moduleDir, "telo.yaml")).href };

      const loads = await Promise.all([run("load", args), run("load", args)].map((p) => result<{ created: string }>(p)));

      expect(loads.map((load) => load.created)).toEqual(["shared", "shared"]);
      const linked = await fs.readdir(path.join(cacheRoot, "linked"));
      expect(linked).toHaveLength(1);
      expect(linked[0]).toMatch(/^[0-9a-f]{32}$/);
    },
    // Two Node processes loading the kernel's sources and running esbuild.
    120_000,
  );
});

