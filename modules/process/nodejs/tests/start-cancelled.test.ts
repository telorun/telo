import { createCancellationSource, ERR_INVOKE_CANCELLED, HOST_CLOCK, NOOP_LOGGER } from "@telorun/sdk";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { ProgramSupervisor } from "../src/program-supervisor.js";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const exists = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it("ends the program when the start is cancelled while its readiness is being reported", async () => {
  const cancellation = createCancellationSource(HOST_CLOCK);
  const pids: number[] = [];
  // A status sink that takes the cancellation at the report of readiness, the last await of the start.
  const ctx = {
    clock: HOST_CLOCK,
    env: process.env,
    log: NOOP_LOGGER,
    moduleContext: { secretValues: new Set() },
    setStatus: async (status: { pid: number | null; state: string }) => {
      if (status.state === "starting") pids.push(status.pid!);
      if (status.state === "ready") cancellation.cancel("interrupted");
    },
  };
  const supervisor = new ProgramSupervisor(
    {
      program: process.execPath,
      args: [at("./__fixtures__/program.mjs"), "obeys"],
      env: process.env as Record<string, string>,
      cwd: undefined,
      ports: new Map(),
      restart: { initialMs: 1_000, maxMs: 4_000 },
      stop: { signal: "TERM", graceMs: 20_000 },
      guardScript: at(process.platform === "win32" ? "../../guards/windows.ps1" : "../../guards/posix.sh"),
    },
    "Process.Instance test",
    ctx as never,
  );
  await expect(supervisor.start({ cancellation: cancellation.token } as never)).rejects.toMatchObject({ code: ERR_INVOKE_CANCELLED });
  expect(pids).toHaveLength(1);
  expect(exists(pids[0]!)).toBe(false);
}, 60_000);
