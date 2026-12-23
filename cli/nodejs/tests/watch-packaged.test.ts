import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { encodeTrailer } from "../src/package/app-trailer.js";
import { buildAppPayload } from "../src/package/build-app-payload.js";
import { freePort, moduleSource, WatchSession } from "./watch-session.js";

/** `telo run --watch` of a packaged executable: a rebuilt binary is the new application. */

let scratch: string;
let session: WatchSession | undefined;
beforeAll(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-watch-packaged-")));
});
afterEach(async () => {
  await session?.stop();
  session = undefined;
}, 20_000);
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** The bytes of an executable carrying a served application listening on `port`. */
async function executableServing(port: number, source: string): Promise<Buffer> {
  const dir = path.join(scratch, source);
  fs.mkdirSync(dir);
  fs.writeFileSync(
    path.join(dir, "telo.yaml"),
    `kind: Telo.Application
metadata: { name: Packaged, version: 1.0.0 }
imports:
  Http: ${moduleSource(dir, "http-server")}
targets:
  - !ref server
---
kind: Http.Server
metadata: { name: server }
listen: { port: ${port} }
mounts: []
`,
  );
  const { payload } = await buildAppPayload({
    manifestPath: dir,
    platform: { os: "linux", arch: "amd64", libc: "gnu", abi: "node-137" },
    report: () => {},
  });
  return Buffer.concat([Buffer.alloc(64, 1), payload, encodeTrailer(payload)]);
}

it.skipIf(process.platform === "win32")("starts the application of a rebuilt executable instead of reporting nothing to reload", async () => {
  const [first, second] = [await freePort(), await freePort()];
  const dir = path.join(scratch, "run");
  fs.mkdirSync(dir);
  const executable = path.join(dir, "packaged");
  fs.writeFileSync(executable, await executableServing(first, "one"), { mode: 0o755 });
  const next = await executableServing(second, "two");

  session = WatchSession.start(dir, path.join(scratch, "cache"), { TELO_APP_DIR: path.join(scratch, "apps") }, "./packaged");
  await session.until("the first application to start", () => session!.events("Kernel.Started").length === 1);

  fs.writeFileSync(executable, next);
  await session.untilPrinted("[watch] restarting: the application document changed");
  await session.until("the rebuilt application to start", () => session!.events("Kernel.Started").length === 2);
  expect(session.watchLines).not.toContain("[watch] nothing to reload");
  expect((await fetch(`http://127.0.0.1:${second}/`)).status).toBe(404);
}, 300_000);
