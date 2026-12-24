#!/usr/bin/env node
// running.mjs <pid>…: how many of these processes exist.
const exists = (pid) => {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
};
process.stdout.write(String(process.argv.slice(2).filter(exists).length));
