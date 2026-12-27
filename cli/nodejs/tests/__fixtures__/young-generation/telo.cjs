// Stands in for the CLI behind the bin: reports what the process it runs in looks like.
const { getHeapStatistics } = require("node:v8");

exports.main = async function main(args) {
  const stdin = process.stdin.isTTY ? "" : await new Promise((resolve) => {
    let text = "";
    process.stdin.setEncoding("utf8").on("data", (chunk) => (text += chunk)).on("end", () => resolve(text));
  });
  if (args[0] === "wait") {
    process.on("SIGTERM", () => process.exit(7));
    process.stdout.write("ready\n");
    setInterval(() => {}, 1000);
    return;
  }
  process.stdout.write(JSON.stringify({ args, execArgv: process.execArgv, heapLimit: getHeapStatistics().heap_size_limit, stdin }));
  process.exitCode = 3;
};
