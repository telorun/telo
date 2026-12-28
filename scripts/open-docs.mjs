#!/usr/bin/env node
// Opens the documentation site with this checkout's pages, uncommitted changes
// included: it starts the preview of the docs repository checked out beside the
// main checkout, so it also works from a worktree.
//
// Usage: pnpm run docs [--port n]   (other arguments reach the preview too)

import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MISSING =
  "The documentation site is not at ../docs. Get it with: git clone https://github.com/telorun/docs ../docs";

/** What to run for the checkout at `root`: `{ cwd, args }` of pnpm, or `{ problem }`. */
export function previewCommand(root, args) {
  const commonDir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  const docs = join(dirname(dirname(commonDir)), "docs");
  if (!existsSync(docs)) return { problem: MISSING };
  const forwarded = args[0] === "--" ? args.slice(1) : args;
  return { cwd: docs, args: ["run", "dev", "--source", `telo=${root}`, ...forwarded] };
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const command = previewCommand(root, process.argv.slice(2));
  if (command.problem) {
    console.error(command.problem);
    process.exit(1);
  }
  const child = spawn("pnpm", command.args, {
    cwd: command.cwd,
    stdio: "inherit",
    // pnpm is a `.cmd` file on Windows, which only a shell runs.
    shell: process.platform === "win32",
  });
  // A signal sent to this process alone must reach the preview, or it outlives the command.
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.on("error", (error) => {
    console.error(`The documentation preview could not be started: ${error.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => process.exit(signal ? 1 : code));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
