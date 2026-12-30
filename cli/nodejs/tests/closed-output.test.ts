import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../bin/telo.ts");
const FIXTURES = path.join(HERE, "__fixtures__/closed-output");
const VIA_CMD = process.platform === "win32";
const quote = (arg: string) => (VIA_CMD ? `"${arg}"` : arg);

let scratch: string;
beforeEach(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-closed-output-")));
});
afterEach(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** `telo` as a process of its own, started from `scratch`. */
function start(args: string[]) {
  const running = spawn("bun", [CLI, ...args].map(quote), { cwd: scratch, shell: VIA_CMD });
  return {
    running,
    status: new Promise((resolve) => running.on("exit", (code, signal) => resolve(code ?? signal))),
    /** The first line it prints. */
    printed: new Promise((resolve) => createInterface({ input: running.stdout }).once("line", resolve)),
  };
}

/** Closes the test's end of a pipe; until that is done, a write to the other end succeeds. */
const closed = (stream: Readable) =>
  new Promise((resolve) => {
    stream.once("close", resolve);
    stream.destroy();
  });

const recordsOf = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));

describe("telo run, once nobody reads its output", () => {
  it("runs on to the application's own end and status, counting the log lines it could not write", async () => {
    const { running, status, printed } = start(["run", path.join(FIXTURES, "telo.yaml")]);
    try {
      const send = (message: object) => running.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
      running.stderr.resume();
      send({
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
      });
      await printed;
      send({ id: 2, method: "tools/call", params: { name: "wait", arguments: {} } });
      await Promise.all([closed(running.stdout), closed(running.stderr)]);
      running.stdin.end();
      expect(await status).toBe(0);

      const records = recordsOf(fs.readFileSync(path.join(scratch, "run.jsonl"), "utf8"));
      const named = (name: string) => records.filter((record) => record.event_name === name);
      expect(named("mcp.server.operation").map((record) => record.attributes["telo.unit.outcome"])).toEqual(["cancelled"]);
      expect(named("telo.log.dropped").map((record) => record.attributes["telo.log.drop_cause"])).toEqual(["sink_error"]);
    } finally {
      running.kill();
    }
  }, 60_000);

  it("says once that stdout lost its reader, and still ends with the application's own failure", async () => {
    const { running, status, printed } = start(["run", path.join(FIXTURES, "prints.yaml")]);
    try {
      let stderr = "";
      running.stderr.on("data", (chunk) => (stderr += chunk));
      const drained = new Promise((resolve) => running.stderr.on("close", resolve));
      expect(await printed).toBe("ready");
      await closed(running.stdout);
      running.stdin.end("go\n");
      expect(await status).toBe(1);
      await drained;
      expect(recordsOf(stderr).map(({ level, event_name, msg }) => [level, event_name, msg])).toEqual([
        [
          "WARN",
          "telo.stdout.reader_gone",
          "Nothing reads standard output any more; what the application writes there is discarded.",
        ],
      ]);
    } finally {
      running.kill();
    }
  }, 60_000);
});
