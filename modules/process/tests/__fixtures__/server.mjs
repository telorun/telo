#!/usr/bin/env node
// server.mjs <port> [tree]: an HTTP server that takes a moment to listen.
//   GET  /              its process, its parent and what it started, as process ids
//   POST /exit?status=0 answers, then exits with that status
// `tree` starts a child, and an orphan leading a session of its own.
import { spawn } from "node:child_process";
import { createServer } from "node:http";

const [port, tree] = process.argv.slice(2);
const IDLE = "setInterval(() => {}, 1_000_000)";
const ORPHAN = `const { spawn } = require("node:child_process");
const orphan = spawn(process.execPath, ["-e", ${JSON.stringify(IDLE)}], { detached: true, stdio: "ignore" });
orphan.unref();
process.stdout.write(String(orphan.pid));`;

const started = [];
if (tree) {
  started.push(spawn(process.execPath, ["-e", IDLE], { stdio: "ignore" }).pid);
  const between = spawn(process.execPath, ["-e", ORPHAN], { detached: true, stdio: ["ignore", "pipe", "inherit"] });
  let printed = "";
  for await (const text of between.stdout.setEncoding("utf8")) printed += text;
  started.push(Number(printed));
}

const server = createServer((request, response) => {
  const url = new URL(request.url, "http://localhost");
  if (url.pathname !== "/exit") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ pid: process.pid, parent: process.ppid, started }));
    return;
  }
  response.end(() => process.exit(Number(url.searchParams.get("status"))));
});
setTimeout(() => server.listen(Number(port), "127.0.0.1"), 300);
