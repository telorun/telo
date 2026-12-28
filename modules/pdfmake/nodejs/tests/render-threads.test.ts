/**
 * The bounds are no settings, and reaching the real ones takes a gigabyte and minutes, so the threads
 * are built here with small ones. The bundle is built as the kernel builds it: a thread loads no TypeScript.
 */
import { createCancellationSource, HOST_CLOCK, ManualClock, type Clock } from "@telorun/sdk";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import type { PdfPlace } from "../src/render-threads.js";

type Bundle = typeof import("./__fixtures__/threads-bundle.js");

const jobs = new URL("./__fixtures__/jobs.mjs", import.meta.url).href;
let directory: string;
let bundle: Bundle;
const closing: (() => Promise<void>)[] = [];

beforeAll(async () => {
  directory = await mkdtemp(fileURLToPath(new URL("./.built-", import.meta.url)));
  const outfile = `${directory}/threads.mjs`;
  await build({
    entryPoints: [fileURLToPath(new URL("./__fixtures__/threads-bundle.ts", import.meta.url))],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    external: ["@telorun/sdk", "@telorun/font"],
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  });
  bundle = (await import(pathToFileURL(outfile).href)) as Bundle;
}, 60_000);

afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

afterAll(() => rm(directory, { recursive: true, force: true }));

function threads(bounds: ConstructorParameters<Bundle["RenderThreads"]>[1] = {}, clock: Clock = HOST_CLOCK) {
  const set = new bundle.RenderThreads(clock, { threads: 1, ...bounds });
  const renderer = set.open();
  closing.push(() => renderer.close());
  return { set, renderer };
}

const options = () => ({ fonts: bundle.embeddedFonts(new Map(), "test", "test"), owner: "test" });
const run = (place: PdfPlace, name: string, header?: () => unknown) => place.run({ module: jobs, name }, {}, { ...options(), ...(header && { header }) });
const drawn = async (place: PdfPlace) => Buffer.from((await place.render({ content: ["next"] }, options())).bytes.subarray(0, 4)).toString();

/** A call that holds its thread, and the promise of the thread being in it. */
function holding(renderer: ReturnType<typeof threads>["renderer"]) {
  const source = createCancellationSource(HOST_CLOCK);
  let entered!: () => void;
  const running = new Promise<void>((resolve) => (entered = resolve));
  const call = renderer.reserve({ cancellation: source.token }, (place) => run(place, "hold", () => (entered(), [])));
  return { call, running, source };
}

it("ends a thread past the time limit, and draws the next PDF", async () => {
  const clock = new ManualClock(0);
  const { set, renderer } = threads({}, clock);
  const { call, running } = holding(renderer);
  await running;
  clock.advance(300_000);
  await expect(call).rejects.toMatchObject({ code: "ERR_RENDER_LIMIT_EXCEEDED", data: { limit: "time", maximum: 300 } });
  expect(set.live).toBe(0);
  expect(await renderer.reserve(undefined, drawn)).toBe("%PDF");
});

it("answers a thread out of memory, and draws the next PDF", async () => {
  const { renderer } = threads({ memoryMb: 64 });
  const call = renderer.reserve(undefined, (place) => run(place, "allocate"));
  await expect(call).rejects.toMatchObject({ code: "ERR_RENDER_LIMIT_EXCEEDED", data: { limit: "memory", maximum: 64 } });
  expect(await renderer.reserve(undefined, drawn)).toBe("%PDF");
}, 60_000);

it("refuses a call past the queue, and lets a cancelled one leave it or end its thread", async () => {
  const { set, renderer } = threads({ waiting: 1 });
  const first = holding(renderer);
  await first.running;
  const source = createCancellationSource(HOST_CLOCK);
  const queued = renderer.reserve({ cancellation: source.token }, drawn);
  await expect(renderer.reserve(undefined, drawn)).rejects.toMatchObject({ code: "ERR_RENDER_OVERLOADED", data: { maximum: 1 } });
  source.cancel("gone");
  await expect(queued).rejects.toMatchObject({ code: "ERR_INVOKE_CANCELLED" });

  first.source.cancel("gone");
  await expect(first.call).rejects.toMatchObject({ code: "ERR_INVOKE_CANCELLED" });
  expect(set.live).toBe(0);
  expect(await renderer.reserve(undefined, drawn)).toBe("%PDF");
});

it("ends the thread of a call cancelled while its footer is evaluated", async () => {
  const { set, renderer } = threads();
  const source = createCancellationSource(HOST_CLOCK);
  const call = renderer.reserve({ cancellation: source.token }, (place) =>
    place.render({ content: ["page"] }, { ...options(), footer: () => (source.cancel("gone"), ["foot"]) }),
  );
  await expect(call).rejects.toMatchObject({ code: "ERR_INVOKE_CANCELLED" });
  expect(set.live).toBe(0);
  expect(await renderer.reserve(undefined, drawn)).toBe("%PDF");
});

it("ends a resource's calls with it, and every thread with the last resource", async () => {
  const { set, renderer } = threads();
  const other = set.open();
  closing.push(() => other.close());
  const { call, running } = holding(renderer);
  await running;
  const ended = expect(call).rejects.toMatchObject({ code: "ERR_INVOKE_CANCELLED" });
  await renderer.close();
  await ended;
  expect(await other.reserve(undefined, drawn)).toBe("%PDF");
  expect(set.live).toBe(1);
  await other.close();
  expect(set.live).toBe(0);
});

it("gives no ending thread to a resource that opens while the last one is closing", async () => {
  const { set, renderer } = threads();
  await renderer.reserve(undefined, drawn);
  const closed = renderer.close();
  // Every pending microtask has run and no turn of the event loop: the thread is ending and has not exited.
  await new Promise<void>((resolve) => process.nextTick(resolve));
  expect(set.live).toBe(1);
  const next = set.open();
  closing.push(() => next.close());
  expect(await next.reserve(undefined, drawn)).toBe("%PDF");
  await closed;
});

it("keeps an idle thread for the next PDF, and ends it after a minute", async () => {
  const clock = new ManualClock(0);
  const { set, renderer } = threads({}, clock);
  await renderer.reserve(undefined, drawn);
  clock.advance(59_999);
  expect(set.live).toBe(1);
  await renderer.reserve(undefined, drawn);
  clock.advance(60_000);
  await expect.poll(() => set.live).toBe(0);
});
