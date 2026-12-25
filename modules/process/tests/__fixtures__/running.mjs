#!/usr/bin/env node
// running.mjs <pid>…: how many of these processes are running. One that has ended and waits to be
// reaped is not: in a container whose first process reaps nothing, it waits for good.
import { readFileSync } from "node:fs";

const ended = (pid) => {
  if (process.platform !== "linux") return false;
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return "ZX".includes(stat.slice(stat.lastIndexOf(")") + 2)[0]);
};
const running = (pid) => {
  try {
    process.kill(Number(pid), 0);
    return !ended(pid);
  } catch (error) {
    if (["ESRCH", "ENOENT"].includes(error.code)) return false;
    throw error;
  }
};
process.stdout.write(String(process.argv.slice(2).filter(running).length));
