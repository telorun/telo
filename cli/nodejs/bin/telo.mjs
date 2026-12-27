#!/usr/bin/env node

import { createRequire } from "node:module";

const YOUNG_GENERATION = /(^|\s)--max[-_]semi[-_]space[-_]size(=|\s|$)/;
const named = process.execArgv.some((arg) => YOUNG_GENERATION.test(arg)) || YOUNG_GENERATION.test(process.env.NODE_OPTIONS ?? "");
const holdsDescriptors = process.channel !== undefined || [...process.argv, ...Object.values(process.env)].some((value) => /\/(dev|proc\/self)\/fd\/\d/.test(value));
const mayRestart = process.platform !== "win32" && typeof process.execve === "function" && process.permission?.has("child") !== false;
if (!named && !holdsDescriptors && mayRestart) {
  process.execve(
    process.execPath,
    [process.execPath, "--max-semi-space-size=4", ...process.execArgv, ...process.argv.slice(1)],
    process.env,
  );
}

const { main } = createRequire(import.meta.url)("../dist/telo.cjs");
main(process.argv.slice(2));
