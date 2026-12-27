import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, "..");
const FLAG = "--max-semi-space-size=4";
/** Windows cannot replace a process, so the npm bin keeps Node's default there. */
const WINDOWS = process.platform === "win32";
const DEFAULT = WINDOWS ? [] : [FLAG];

type Report = { args: string[]; execArgv: string[]; heapLimit: number; stdin: string };

let work: string;
let bin: string;
let launcher: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "telo-young-generation-"));
  // The real bin beside a stand-in `dist/telo.cjs`, so what runs is the bin's own start-up.
  mkdirSync(join(work, "bin"), { recursive: true });
  mkdirSync(join(work, "dist"), { recursive: true });
  bin = join(work, "bin", "telo.mjs");
  copyFileSync(join(packageRoot, "bin", "telo.mjs"), bin);
  copyFileSync(join(here, "__fixtures__", "young-generation", "telo.cjs"), join(work, "dist", "telo.cjs"));
  writeFileSync(join(work, "package.json"), '{"type":"module"}');
  // The image's launcher, pointed at the stand-in instead of /opt/telo.
  launcher = join(work, "telo");
  writeFileSync(
    launcher,
    readFileSync(join(packageRoot, "docker-launcher.sh"), "utf8").replaceAll("/opt/telo/bin/telo.mjs", bin),
    { mode: 0o755 },
  );
});

afterAll(() => rmSync(work, { recursive: true, force: true }));

function run(command: string, args: string[], options: { env?: Record<string, string>; input?: string; nodeArgs?: string[] } = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, ...options.env };
  if (!options.env?.NODE_OPTIONS) delete env.NODE_OPTIONS;
  const result = spawnSync(command, [...(options.nodeArgs ?? []), ...args], { encoding: "utf8", env, input: options.input ?? "" });
  return { ...result, report: result.stdout ? (JSON.parse(result.stdout) as Report) : undefined };
}

const heapLimitOf = (nodeArgs: string[]) =>
  Number(spawnSync(process.execPath, [...nodeArgs, "-p", "require('node:v8').getHeapStatistics().heap_size_limit"], { encoding: "utf8" }).stdout);

describe("the npm bin", () => {
  it("starts the CLI with the platform's default, keeping arguments, stdin, stderr and the exit status", () => {
    const result = run(process.execPath, [bin, "run", "x.yaml"], { input: "hello", nodeArgs: ["--stack-trace-limit=7"] });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(3);
    expect(result.report).toMatchObject({ args: ["run", "x.yaml"], stdin: "hello" });
    expect(result.report?.execArgv).toEqual([...DEFAULT, "--stack-trace-limit=7"]);
    expect(result.report?.heapLimit).toBe(heapLimitOf(DEFAULT));
  });

  it("leaves a young generation the operator set in NODE_OPTIONS alone", () => {
    const result = run(process.execPath, [bin], { env: { NODE_OPTIONS: "--max-semi-space-size=16" } });
    expect(result.report?.execArgv).toEqual([]);
    expect(result.report?.heapLimit).toBe(heapLimitOf(["--max-semi-space-size=16"]));
  });

  it("leaves one named on the command line alone, in either spelling", () => {
    expect(run(process.execPath, [bin], { nodeArgs: ["--max_semi_space_size=16"] }).report?.execArgv).toEqual(["--max_semi_space_size=16"]);
  });

  it("does not restart where that would close a descriptor the CLI was handed", async () => {
    expect(run(process.execPath, [bin, "check", "/dev/fd/11"]).report?.execArgv).toEqual([]);
    expect(run(process.execPath, [bin], { env: { SECRET_FILE: "/dev/fd/3" } }).report?.execArgv).toEqual([]);

    const forked = spawn(process.execPath, [bin], { stdio: ["ignore", "pipe", "inherit", "ipc"] });
    let output = "";
    forked.stdout!.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    await new Promise((resolve) => forked.once("close", resolve));
    expect((JSON.parse(output) as Report).execArgv).toEqual([]);
  });

  // A signal ends a Windows process without reaching it.
  it.skipIf(WINDOWS)("delivers a signal to the program the CLI runs", async () => {
    const child = spawn(process.execPath, [bin, "wait"], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((resolve) => child.stdout.once("data", resolve));
    const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
    child.kill("SIGTERM");
    expect(await exited).toBe(7);
  });
});

describe.skipIf(WINDOWS)("the image launcher", () => {
  it("starts the CLI with the 4 MiB young generation", () => {
    const { report } = run(launcher, ["run", "x.yaml"]);
    expect(report?.execArgv).toEqual([FLAG]);
    expect(report?.args).toEqual(["run", "x.yaml"]);
  });

  it.each(["--max-semi-space-size=16", "--max_semi_space_size=16 --max-old-space-size=512"])("leaves NODE_OPTIONS=%s to win", (options) => {
    const { report } = run(launcher, [], { env: { NODE_OPTIONS: options } });
    expect(report?.execArgv).toEqual([]);
    expect(report?.heapLimit).toBe(heapLimitOf(options.split(" ")));
  });

  it("keeps a heap cap the operator set and adds the default beside it", () => {
    const { report } = run(launcher, [], { env: { NODE_OPTIONS: "--max-old-space-size=512" } });
    expect(report?.execArgv).toEqual([FLAG]);
    expect(report?.heapLimit).toBe(heapLimitOf([FLAG, "--max-old-space-size=512"]));
  });
});
