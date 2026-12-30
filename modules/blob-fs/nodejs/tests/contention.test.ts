import { HOST_CLOCK, NOOP_LOGGER, type ResourceContext } from "@telorun/sdk";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { create } from "../src/store-controller.js";

/**
 * Puts, conditional puts, deletes and reads of one key, all at once, each caller
 * through a store of its own. Which of them wins is left to the filesystem;
 * what each is told is not: an outcome of the contract, never an error of the
 * filesystem's, and every read is one put's content whole. A second race adds
 * sweeps to which every file looks a day old, so that they take the files of
 * writers still at work.
 */

const KEY = "raced";
const ROUNDS = 200;

const ctx = { clock: HOST_CLOCK, log: NOOP_LOGGER } as unknown as ResourceContext;
type Store = Awaited<ReturnType<typeof create>>;
const storeOn = (root: string) => create({ metadata: { name: "racing" }, root }, ctx);

const directoryOf = (key: string) => {
  const hash = createHash("sha256").update(key).digest("hex");
  return { top: hash.slice(0, 2), leaf: path.join(hash.slice(0, 2), hash.slice(2, 4)) };
};

/** A key whose blob shares the first-level directory of `KEY`'s, so its put sweeps there. */
const BESIDE = (() => {
  for (let i = 0; ; i++) if (directoryOf(`beside-${i}`).top === directoryOf(KEY).top) return `beside-${i}`;
})();

/** The content of one put: its writer's mark, repeated so that a mixture shows. */
async function* content(mark: string) {
  for (let i = 0; i < 3; i++) yield new TextEncoder().encode(mark.repeat(1000));
}

const options = { contentType: "text/plain" };

/** What a get's first pull fails with when the blob it described is gone. */
const MOVED_ON = /^BlobFs\.Store: the blob under 'raced' was (replaced|deleted) before its content was first read/;

/** What a put that a sweep took for dead fails with. */
const ABANDONED = /^BlobFs\.Store: the put of '[a-z0-9-]+' was taken for abandoned/;

/** Reads the blob; its text, or nothing when it is absent or moved on first. */
async function read(store: Store): Promise<string | undefined> {
  const found = await store.get(KEY);
  if (found.status === "absent") return undefined;
  const chunks: Uint8Array[] = [];
  try {
    for await (const chunk of found.content) chunks.push(chunk);
  } catch (err) {
    if (chunks.length === 0 && MOVED_ON.test((err as Error).message)) return undefined;
    throw err;
  }
  return Buffer.concat(chunks).toString();
}

/** Makes every content file of the blob, and every write in progress, look
 *  untouched for longer than a day. */
async function age(root: string): Promise<void> {
  const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
  const leaf = path.join(root, directoryOf(KEY).leaf);
  for (const entry of (await readdir(leaf).catch(ignoreMissing)) ?? []) {
    await utimes(path.join(leaf, entry), dayAgo, dayAgo).catch(ignoreMissing);
  }
}

function ignoreMissing(err: NodeJS.ErrnoException): undefined {
  // Windows refuses a name another process holds open, as the store does.
  const heldOpen = process.platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes(err.code ?? "");
  if (err.code !== "ENOENT" && !heldOpen) throw err;
}

it.each([
  { race: "puts, deletes and reads", sweeping: false },
  { race: "puts, deletes, reads and sweeps", sweeping: true },
])("answers $race of one key by the contract, and leaves no file behind", async ({ sweeping }) => {
  const root = await mkdtemp(path.join(tmpdir(), "telo-blob-fs-contention-"));
  try {
    // One caller per character, each making its call again and again.
    const callers = (marks: string, call: (store: Store, mark: string) => Promise<void>) =>
      [...marks].map(async (mark) => {
        const store = await storeOn(root);
        for (let round = 0; round < ROUNDS; round++) await call(store, mark);
      });
    const putMark = async (store: Store, mark: string, ifMatch?: string, key = KEY): Promise<string> => {
      try {
        return (await store.put(key, content(mark), { ...options, ifMatch })).status;
      } catch (err) {
        if (sweeping && ABANDONED.test((err as Error).message)) return "stored";
        throw err;
      }
    };

    const settled = await Promise.allSettled([
      ...callers("abcd", async (store, mark) => {
        expect(await putMark(store, mark)).toBe("stored");
      }),
      ...callers("efgh", async (store, mark) => {
        const held = await store.head(KEY);
        if (held.status === "absent") return;
        expect(["stored", "preconditionFailed"]).toContain(await putMark(store, mark, held.etag));
      }),
      ...callers("....", (store) => store.delete(KEY)),
      ...callers("....", async (store) => {
        const text = await read(store);
        if (text !== undefined) expect(text).toMatch(/^([a-h])\1{2999}$/);
      }),
      ...callers(sweeping ? "-" : "", async (store, mark) => {
        await age(root);
        // A store sweeps with its first put.
        expect(await putMark(await storeOn(root), mark, undefined, BESIDE)).toBe("stored");
      }),
    ]);
    for (const caller of settled) if (caller.status === "rejected") throw caller.reason;

    const store = await storeOn(root);
    await store.put(KEY, content("z"), options);
    expect(await read(store)).toBe("z".repeat(3000));
    await store.delete(KEY);
    expect(await read(store)).toBeUndefined();
    // Content a commit placed in a head as it was deleted goes with a sweep, which leaves a state.
    await age(root);
    await (await storeOn(root)).put(BESIDE, content("-"), options);
    for (const key of [BESIDE, KEY]) await store.delete(key);
    const left = await readdir(root, { recursive: true, withFileTypes: true });
    expect(left.filter((entry) => entry.isFile()).map((entry) => entry.name)).toEqual([".tmp"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
