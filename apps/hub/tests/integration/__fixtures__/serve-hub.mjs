// Boots the hub on a free port with the environment it was given, waits for
// /.well-known/telo-hub and prints `{ status, headers, body }`; stops the hub.
import { spawn } from "node:child_process";
import { createServer } from "node:net";

const port = await new Promise((resolve) => {
  const probe = createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

// The runtime itself, not its wrapper script: one process in this group, so
// whatever stops this command stops the hub.
const hub = spawn("node_modules/bun/bin/bun.exe", ["cli/nodejs/bin/telo.ts", "run", "apps/hub/telo.yaml"], {
  env: { ...process.env, PORT: String(port), TRACK_ENABLED: "false" },
  stdio: ["ignore", "ignore", "inherit"],
});
let exited = false;
hub.on("exit", () => (exited = true));

const url = `http://127.0.0.1:${port}/.well-known/telo-hub`;
const deadline = Date.now() + 180_000;
let answer;
try {
  while (!answer && !exited && Date.now() < deadline) {
    answer = await fetch(url).catch(() => undefined);
    if (!answer) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (answer) {
    process.stdout.write(
      JSON.stringify({
        status: answer.status,
        headers: {
          "access-control-allow-origin": answer.headers.get("access-control-allow-origin"),
          "cache-control": answer.headers.get("cache-control"),
        },
        body: await answer.json(),
      }),
    );
  } else {
    console.error(exited ? "the hub exited before it answered" : `no answer from ${url} within 180 s`);
  }
} finally {
  // SIGKILL: a hub draining on SIGTERM would hold this process open.
  if (!exited) {
    hub.kill("SIGKILL");
    await new Promise((resolve) => hub.once("exit", resolve));
  }
}
process.exitCode = answer ? 0 : 1;
