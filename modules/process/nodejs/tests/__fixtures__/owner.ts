// Starts one program as the controller does, writes its process and its tree's, and stays.
import { HOST_CLOCK, NOOP_LOGGER } from "@telorun/sdk";
import { ProgramRun } from "../../src/program-run.js";

const [guardScript, script] = process.argv.slice(2) as [string, string];
const run = await ProgramRun.start(
  {
    program: process.execPath,
    args: [script],
    env: process.env as Record<string, string>,
    cwd: undefined,
    stop: { signal: "TERM", graceMs: 0 },
    guardScript,
  },
  {
    clock: HOST_CLOCK,
    env: process.env,
    log: {
      ...NOOP_LOGGER,
      info: (message: string) => {
        process.stdout.write(`${JSON.stringify([run.pid, ...(JSON.parse(message) as number[])])}\n`);
      },
    },
    moduleContext: { secretValues: new Set() },
  } as never,
);
setInterval(() => {}, 1_000_000);
