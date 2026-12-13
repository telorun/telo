// Draws a manifest on Studio's canvas in headless Chrome and saves a PNG:
//   pnpm --filter @telorun/studio canvas-image <manifest> [--out canvas.png]
// CHROME_BIN names another Chrome than `google-chrome`.
import { spawn } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createServer } from "vite";

const PADDING = 32;
const MAX_PIXELS = 16000;
const TIMEOUT_MS = 120_000;

const studio = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cwd = process.env.INIT_CWD ?? process.cwd();
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string", default: "canvas.png" } },
});
if (positionals.length !== 1) {
  console.error("usage: canvas-image <manifest> [--out canvas.png]");
  process.exit(2);
}
let manifest = resolve(cwd, positionals[0]);
if ((await stat(manifest)).isDirectory()) manifest = join(manifest, "telo.yaml");
const out = resolve(cwd, values.out);

const repo = resolve(studio, "../..");
process.env.TELO_CANVAS_ROOT = relative(repo, manifest).startsWith("..") ? dirname(manifest) : repo;
// Tailwind looks for class names from the working directory.
process.chdir(studio);

/** A DevTools protocol connection over Chrome's browser socket. */
async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = () => fail(new Error(`Could not connect to Chrome at ${url}`));
  });
  const waiting = new Map();
  let lastId = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const call = waiting.get(message.id);
    if (!call) return;
    waiting.delete(message.id);
    if (message.error) call.fail(new Error(`${call.method}: ${message.error.message}`));
    else call.done(message.result);
  };
  socket.onclose = () => {
    for (const call of waiting.values()) call.fail(new Error(`${call.method}: Chrome closed`));
  };
  return (method, params = {}, sessionId) =>
    new Promise((done, fail) => {
      waiting.set(++lastId, { method, done, fail });
      socket.send(JSON.stringify({ id: lastId, method, params, sessionId }));
    });
}

function launchChrome(profile) {
  const binary = process.env.CHROME_BIN ?? "google-chrome";
  const chrome = spawn(
    binary,
    ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const socketUrl = new Promise((done, fail) => {
    let output = "";
    chrome.stderr.on("data", (chunk) => {
      output += chunk;
      const found = output.match(/DevTools listening on (ws:\S+)/);
      if (found) done(found[1]);
    });
    chrome.on("error", fail);
    chrome.on("exit", (code) => fail(new Error(`${binary} exited with ${code}:\n${output}`)));
  });
  return { chrome, socketUrl };
}

// What the canvas has drawn, as text that stops changing once it has settled.
const DRAWN = `(() => {
  const nodes = document.querySelectorAll(".react-flow__node");
  return {
    error: window.canvasImageError,
    nodes: nodes.length,
    shown: nodes.length ? document.querySelector(".react-flow__viewport").innerHTML : "",
    fonts: document.fonts.status,
  };
})()`;

// Moves the drawing to the top left corner and answers its size.
const FRAME = `(() => {
  const parts = document.querySelectorAll(
    ".react-flow__node, .react-flow__edge-path, .react-flow__edgelabel-renderer > *");
  const boxes = [...parts].map((part) => part.getBoundingClientRect());
  const left = Math.min(...boxes.map((b) => b.left));
  const top = Math.min(...boxes.map((b) => b.top));
  const viewport = document.querySelector(".react-flow__viewport");
  const origin = document.querySelector(".react-flow").getBoundingClientRect();
  viewport.style.transform =
    "translate(" + (${PADDING} - (left - origin.left)) + "px, " + (${PADDING} - (top - origin.top)) + "px) scale(1)";
  return {
    width: Math.ceil(Math.max(...boxes.map((b) => b.right)) - left) + ${2 * PADDING},
    height: Math.ceil(Math.max(...boxes.map((b) => b.bottom)) - top) + ${2 * PADDING},
  };
})()`;

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

const server = await createServer({
  configFile: join(studio, "canvas-image/vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 },
  logLevel: "warn",
});
const profile = await mkdtemp(join(tmpdir(), "canvas-image-"));
let chrome;
try {
  await server.listen();
  const { port } = server.httpServer.address();
  const launched = launchChrome(profile);
  chrome = launched.chrome;
  const send = await connect(await launched.socketUrl);
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await page("Runtime.evaluate", { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const resize = (width, height, deviceScaleFactor) =>
    page("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false });

  await resize(1600, 1000, 1);
  await page("Page.navigate", {
    url: `http://127.0.0.1:${port}/canvas-image/index.html?manifest=${encodeURIComponent(manifest)}`,
  });

  const deadline = Date.now() + TIMEOUT_MS;
  let previous;
  let unchanged = 0;
  while (unchanged < 4) {
    if (Date.now() > deadline) throw new Error(`The canvas drew nothing stable within ${TIMEOUT_MS / 1000}s.`);
    await pause(250);
    const drawn = await evaluate(DRAWN);
    if (drawn.error) throw new Error(drawn.error);
    const settled = drawn.nodes > 0 && drawn.fonts === "loaded" && drawn.shown === previous;
    unchanged = settled ? unchanged + 1 : 0;
    previous = drawn.shown;
  }

  const { width, height } = await evaluate(FRAME);
  await resize(width, height, Math.min(2, MAX_PIXELS / Math.max(width, height)));
  await pause(500);
  await evaluate(FRAME);
  await pause(250);
  const { data } = await page("Page.captureScreenshot", { format: "png" });
  await writeFile(out, Buffer.from(data, "base64"));
  console.log(`${out} (${width}×${height})`);
} finally {
  if (chrome && chrome.exitCode === null) {
    const exited = new Promise((done) => chrome.once("exit", done));
    chrome.kill();
    await exited;
  }
  await server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
