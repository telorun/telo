#!/usr/bin/env node
// Memory checks of the Node kernel, driven through the built CLI as a real process.
// Usage: node benchmarks/memory/check.mjs [--write] [--ceilings <file>] [--runs <n>]
// What each check catches and how to act on a refusal: benchmarks/memory/README.md.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const CLI = join(ROOT, "cli/nodejs/bin/telo.mjs");
const HEADROOM = 1.05;
const READY_TIMEOUT_MS = 120_000;
const STOP_TIMEOUT_MS = 20_000;
const WARMUP_REQUESTS = 100;
const MEASURED_REQUESTS = 300;
const SAMPLING_INTERVAL = 4096;
const SPREAD_LIMIT = 0.01;

const HEAP_APPS = [
  { name: "hello-api", dir: "examples/hello-api" },
  { name: "todo-app", dir: "examples/todo-app" },
];
const REQUEST_APP = { name: "lead-intake", dir: "benchmarks/lead-intake/telo", path: "/leads/seed/summary" };

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const write = flag("--write");
const ceilingsFile = resolve(option("--ceilings", join(HERE, "ceilings.json")));
const runs = Number(option("--runs", "1"));
if (!Number.isInteger(runs) || runs < 1) fail("--runs takes a positive integer");

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const mb = (bytes) => `${(bytes / 1e6).toFixed(2)} MB`;
const kb = (bytes) => `${(bytes / 1e3).toFixed(1)} KB`;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const live = new Set();
const cleanup = () => {
  for (const app of live) app.child.kill("SIGKILL");
};
process.on("exit", cleanup);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

async function freePort() {
  return await new Promise((done, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

/** Environment of a measured process: the caller's, minus every host value that could change what it does. */
function baseEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("TELO_") || key === "NODE_OPTIONS" || key === "NODE_V8_COVERAGE") delete env[key];
  }
  return env;
}

/**
 * Starts one application as a process of its own. `--max-semi-space-size=4` is passed so the
 * bin does not re-exec into a second process; `inspect` adds the inspector on a free port.
 */
async function start({ app, cacheDir, workDir, inspect = false, coverageDir }) {
  const port = await freePort();
  const healthPort = await freePort();
  const stateDir = mkdtempSync(join(workDir, "state-"));
  const env = {
    ...baseEnvironment(),
    PORT: String(port),
    TELO_CACHE_DIR: cacheDir,
    TELO_HOST_HEALTH_LISTEN: `127.0.0.1:${healthPort}`,
    STATE_DIR: stateDir,
    DB_FILE: join(stateDir, "todo.db"),
  };
  if (coverageDir) env.NODE_V8_COVERAGE = coverageDir;
  const execArgs = ["--max-semi-space-size=4", ...(inspect ? ["--inspect=127.0.0.1:0"] : [])];
  const child = spawn(process.execPath, [...execArgs, CLI, "run", join(ROOT, app.dir)], {
    cwd: workDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const exited = new Promise((done) => child.once("exit", (code, signal) => done({ code, signal })));
  let exit;
  exited.then((result) => (exit = result));
  const collect = (chunk) => (output += chunk.toString());
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  const running = { child, port, healthPort, output: () => output, exited, inspectorUrl: undefined };
  live.add(running);
  running.stop = async () => {
    live.delete(running);
    if (exit === undefined) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
      await exited;
      clearTimeout(timer);
    }
    return exit ?? (await exited);
  };
  try {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    for (;;) {
      if (exit !== undefined) throw new Error(`${app.name} exited before it was ready (${JSON.stringify(exit)})`);
      if (Date.now() > deadline) throw new Error(`${app.name} was not ready within ${READY_TIMEOUT_MS / 1000}s`);
      const ready = await fetch(`http://127.0.0.1:${healthPort}/readyz`).then(
        (response) => response.status === 200,
        () => false,
      );
      if (ready) break;
      await sleep(100);
    }
    if (inspect) {
      running.inspectorUrl = /ws:\/\/127\.0\.0\.1:\d+\/[\w-]+/.exec(output)?.[0];
      if (!running.inspectorUrl) throw new Error(`${app.name} printed no inspector address`);
    }
  } catch (error) {
    await running.stop();
    throw new Error(`${error.message}\n--- ${app.name} output ---\n${output}`);
  }
  return running;
}

class Inspector {
  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((done, reject) => {
      socket.addEventListener("open", done, { once: true });
      socket.addEventListener("error", () => reject(new Error(`cannot connect to the inspector at ${url}`)), { once: true });
    });
    return new Inspector(socket);
  }

  #next = 1;
  #pending = new Map();
  constructor(socket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      const entry = this.#pending.get(message.id);
      if (!entry) return;
      this.#pending.delete(message.id);
      if (message.error) entry.reject(new Error(`${entry.method}: ${message.error.message}`));
      else entry.resolve(message.result);
    });
  }

  send(method, params = {}) {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.socket.close();
  }
}

/** Bytes held by live objects after two full collections. */
async function liveHeap(app, cacheDir, workDir) {
  const running = await start({ app, cacheDir, workDir, inspect: true });
  try {
    const inspector = await Inspector.connect(running.inspectorUrl);
    await inspector.send("HeapProfiler.collectGarbage");
    await inspector.send("HeapProfiler.collectGarbage");
    const { usedSize } = await inspector.send("Runtime.getHeapUsage");
    inspector.close();
    return usedSize;
  } catch (error) {
    throw new Error(`${error.message}\n--- ${app.name} output ---\n${running.output()}`);
  } finally {
    await running.stop();
  }
}

function sampledBytes(node) {
  return node.selfSize + node.children.reduce((sum, child) => sum + sampledBytes(child), 0);
}

/** Bytes allocated per request, collected objects included, by the inspector's sampling heap profiler. */
async function allocationPerRequest(app, cacheDir, workDir) {
  const running = await start({ app, cacheDir, workDir, inspect: true });
  try {
    const url = `http://127.0.0.1:${running.port}${app.path}`;
    const request = async () => {
      const response = await fetch(url);
      await response.arrayBuffer();
      if (response.status !== 200) throw new Error(`GET ${app.path} answered ${response.status}`);
    };
    for (let i = 0; i < WARMUP_REQUESTS; i++) await request();
    const inspector = await Inspector.connect(running.inspectorUrl);
    await inspector.send("HeapProfiler.collectGarbage");
    await inspector.send("HeapProfiler.startSampling", {
      samplingInterval: SAMPLING_INTERVAL,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    for (let i = 0; i < MEASURED_REQUESTS; i++) await request();
    const { profile } = await inspector.send("HeapProfiler.stopSampling");
    inspector.close();
    return sampledBytes(profile.head) / MEASURED_REQUESTS;
  } catch (error) {
    throw new Error(`${error.message}\n--- ${app.name} output ---\n${running.output()}`);
  } finally {
    await running.stop();
  }
}

/** How many times the analyzer's `parseYamlText` ran in one start-to-stop of the application. */
async function parseCount(app, cacheDir, workDir) {
  const coverageDir = mkdtempSync(join(workDir, "coverage-"));
  const running = await start({ app, cacheDir, workDir, coverageDir });
  const exit = await running.stop();
  if (exit.code === null) throw new Error(`${app.name} did not stop normally (${JSON.stringify(exit)}); its coverage was not written\n${running.output()}`);
  let count = 0;
  for (const file of readdirSync(coverageDir)) {
    const { result } = JSON.parse(readFileSync(join(coverageDir, file), "utf8"));
    for (const script of result) {
      if (!script.url.endsWith("/analyzer/nodejs/dist/parse-loaded-file.js")) continue;
      for (const fn of script.functions) if (fn.functionName === "parseYamlText") count += fn.ranges[0].count;
    }
  }
  return count;
}

const spread = (values) => (Math.max(...values) - Math.min(...values)) / Math.min(...values);

async function main() {
  const ceilings = write && !existsSync(ceilingsFile) ? {} : JSON.parse(readFileSync(ceilingsFile, "utf8"));
  if (!write && ceilings.node !== process.version) {
    fail(
      `memory checks: the ceilings in ${ceilingsFile} were recorded on Node ${ceilings.node}; this is Node ${process.version}, ` +
        `and heap sizes differ between Node versions, so nothing was compared. Run them under Node ${ceilings.node}, ` +
        `or record the ceilings for this version with \`pnpm run check:memory -- --write\` and justify the change in the pull request.`,
    );
  }

  const work = mkdtempSync(join(tmpdir(), "telo-memory-"));
  const cacheDir = join(work, "cache");
  mkdirSync(cacheDir);
  const failures = [];
  const recorded = { node: process.version, liveHeapBytes: {}, allocationPerRequestBytes: ceilings.allocationPerRequestBytes ?? 500_000 };
  try {
    // One start per application fills the cache, so every measured start is a warm one.
    for (const app of [...HEAP_APPS, REQUEST_APP]) {
      const warm = await start({ app, cacheDir, workDir: work });
      await warm.stop();
    }

    for (const app of HEAP_APPS) {
      const sizes = [];
      for (let i = 0; i < runs; i++) sizes.push(await liveHeap(app, cacheDir, work));
      const measured = Math.max(...sizes);
      recorded.liveHeapBytes[app.name] = Math.ceil(measured * HEADROOM);
      const note = runs > 1 ? ` (${runs} runs, spread ${(spread(sizes) * 100).toFixed(2)}%)` : "";
      const ceiling = ceilings.liveHeapBytes?.[app.name];
      console.log(`live-heap ${app.name}: ${mb(measured)}${note}${ceiling ? `, ceiling ${mb(ceiling)}` : ""}`);
      if (!write && runs > 1 && spread(sizes) > SPREAD_LIMIT) {
        failures.push(`live-heap ${app.name}: the ${runs} runs differ by ${(spread(sizes) * 100).toFixed(2)}%, over ${SPREAD_LIMIT * 100}%; the measurement is not deterministic, so no ceiling can be judged against it`);
      }
      if (!write && ceiling === undefined) failures.push(`live-heap ${app.name}: no ceiling is recorded in ${ceilingsFile}; record one with \`--write\``);
      if (!write && ceiling !== undefined && measured > ceiling) {
        failures.push(
          `live-heap ${app.name}: ${mb(measured)} of live heap after two collections is over the ceiling ${mb(ceiling)}. ` +
            `Find what the last change keeps alive after boot (compare a heap snapshot of a checkout before it), ` +
            `or, if the growth is intended, raise the ceiling with \`pnpm run check:memory -- --write\` and justify it in the pull request.`,
        );
      }
    }

    const perRequest = await allocationPerRequest(REQUEST_APP, cacheDir, work);
    const limit = recorded.allocationPerRequestBytes;
    console.log(`allocation-per-request ${REQUEST_APP.name} GET ${REQUEST_APP.path}: ${kb(perRequest)}, ceiling ${kb(limit)}`);
    if (!write && perRequest > limit) {
      failures.push(
        `allocation-per-request ${REQUEST_APP.name}: ${kb(perRequest)} allocated per GET ${REQUEST_APP.path} is over the ceiling ${kb(limit)}. ` +
          `Find what the request path now allocates (a sampling heap profile over warmed requests shows it), ` +
          `or raise allocationPerRequestBytes in ${ceilingsFile} and justify it in the pull request.`,
      );
    }

    for (const app of HEAP_APPS) {
      const cold = await parseCount(app, mkdtempSync(join(work, "cold-cache-")), work);
      const warm = await parseCount(app, cacheDir, work);
      console.log(`warm-parse ${app.name}: parseYamlText ran ${warm} times warm (${cold} cold)`);
      if (cold === 0) {
        failures.push(`warm-parse ${app.name}: the control failed, parseYamlText ran 0 times on a cold start. The check no longer sees the parser (renamed or moved?); update it in benchmarks/memory/check.mjs.`);
      } else if (warm > 0) {
        failures.push(
          `warm-parse ${app.name}: parseYamlText ran ${warm} times on a warm start, ceiling 0. ` +
            `Something on the load path no longer reads the parsed-YAML cache; find what parses the manifests again.`,
        );
      }
    }
  } finally {
    cleanup();
    rmSync(work, { recursive: true, force: true });
  }

  if (write) {
    writeFileSync(ceilingsFile, `${JSON.stringify(recorded, null, 2)}\n`);
    console.log(`recorded ${ceilingsFile} (Node ${process.version}, measured x ${HEADROOM})`);
    if (failures.length) fail(failures.join("\n"));
    return;
  }
  if (failures.length) {
    process.stderr.write(`\nmemory checks failed:\n${failures.map((line) => `- ${line}`).join("\n")}\n`);
    process.exit(1);
  }
  console.log("memory checks passed");
}

main().catch((error) => {
  cleanup();
  process.stderr.write(`memory checks could not run: ${error.stack ?? error.message}\n`);
  process.exit(2);
});
