// Starts a child, and an orphan leading a session of its own; writes both their process ids.
import { spawn } from "node:child_process";

const IDLE = "setInterval(() => {}, 1_000_000)";
const child = spawn(process.execPath, ["-e", IDLE], { stdio: "ignore" });
const between = spawn(
  process.execPath,
  [
    "-e",
    `const orphan = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(IDLE)}], { detached: true, stdio: "ignore" });
     orphan.unref();
     process.stdout.write(String(orphan.pid));`,
  ],
  { stdio: ["ignore", "pipe", "inherit"] },
);
let orphan = "";
for await (const text of between.stdout.setEncoding("utf8")) orphan += text;
console.log(JSON.stringify([child.pid, Number(orphan)]));
