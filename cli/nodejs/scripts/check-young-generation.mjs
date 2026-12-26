#!/usr/bin/env node
// Holds the image's `telo` to its young-generation default, inside the image as it is built: a run through
// the launcher has the heap limit of a plain `node` with the 4 MiB flag, not the one without it, and an
// operator's `NODE_OPTIONS=--max-semi-space-size=16` wins. Plain `node` is the reference, so V8's
// formula is never assumed.
//
//   node check-young-generation.mjs [--baked] [telo launcher, default: telo]
//
// `--baked` is for a single-file executable, whose young generation is fixed in it: there is no override
// to prove, and no restart, so the probe ends the process once it has reported.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const baked = args[0] === "--baked";
const launcher = (baked ? args[1] : args[0]) ?? "telo";
const dir = mkdtempSync(join(tmpdir(), "telo-young-generation-"));
const probe = join(dir, "probe.cjs");
writeFileSync(
  probe,
  'process.stderr.write(`heap_size_limit=${require("node:v8").getHeapStatistics().heap_size_limit}\\n`);\n' +
    (baked ? "process.exit(0);\n" : ""),
);

// The heap cap makes the young generation a visible share of the limit; the probe prints what V8 settled on.
const OLD_SPACE = "--max-old-space-size=1024";
function heapLimit(command, args, flag) {
  const options = [OLD_SPACE, ...(flag ? [flag] : [])].join(" ");
  const run = spawnSync(command, args, { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: `${options} --require ${probe}` } });
  // A launcher that restarts node preloads the probe twice: the last report is the process that ran.
  const match = [...(run.stderr ?? "").matchAll(/heap_size_limit=(\d+)/g)].at(-1);
  if (!match) throw new Error(`${command} ${args.join(" ")} reported no heap limit (exit ${run.status}):\n${run.stderr}${run.stdout}`);
  return Number(match[1]);
}

try {
  const withFlag = (mib) => `--max-semi-space-size=${mib}`;
  const reference = (mib) => heapLimit(process.execPath, ["-e", ""], mib ? withFlag(mib) : "");
  const failures = [];
  const expect = (what, actual, wanted, differs) => {
    if (differs ? actual === wanted : actual !== wanted) failures.push(`${what}: ${actual} ${differs ? "must differ from" : "must equal"} ${wanted}`);
  };
  const dflt = heapLimit(launcher, ["--version"], "");
  expect("the launcher's default against plain node with the 4 MiB flag", dflt, reference(4), false);
  expect("the launcher's default against plain node's own default", dflt, reference(0), true);
  if (!baked) expect("NODE_OPTIONS=--max-semi-space-size=16 through the launcher against plain node with 16", heapLimit(launcher, ["--version"], withFlag(16)), reference(16), false);
  if (failures.length) {
    for (const failure of failures) console.error(failure);
    process.exit(1);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
