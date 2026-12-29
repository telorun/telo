import { BLOB_STORE_ABI, Put } from "@telorun/blob";
import { HOST_CLOCK, type Clock, type ResourceContext } from "@telorun/sdk";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { create } from "../src/store-controller.js";

/** Real time, so a wait between two tries of a step ends, with hours that can be skipped. */
let skipped = 0;
const clock: Clock = { ...HOST_CLOCK, monotonicNow: () => HOST_CLOCK.monotonicNow() + skipped };
const ctx = { clock, log: { warn: () => {} } } as unknown as ResourceContext;

const bytes = (text: string) => new TextEncoder().encode(text);
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

async function* chunks(...parts: string[]): AsyncIterable<Uint8Array> {
  for (const part of parts) yield bytes(part);
}

async function drain(content: AsyncIterable<Uint8Array>): Promise<string> {
  let text = "";
  for await (const chunk of content) text += new TextDecoder().decode(chunk);
  return text;
}

/** Every file beneath the root, as root-relative POSIX paths. */
async function files(dir: string, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = `${prefix}${entry.name}`;
    if (entry.isDirectory()) found.push(...(await files(path.join(dir, entry.name), `${relative}/`)));
    else found.push(relative);
  }
  return found.sort();
}

function blobFile(key: string): string {
  const hash = sha256(key);
  return `${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash.slice(4)}`;
}

/** The `nth` key whose blob shares the first-level directory of `key`'s. */
function keyBeside(key: string, nth = 1): string {
  const directory = blobFile(key).slice(0, 2);
  for (let i = 0, found = 0; ; i++) {
    if (blobFile(`beside-${i}`).startsWith(directory) && (found += 1) === nth) return `beside-${i}`;
  }
}

/** The files of a blob whose current version carries `etag`, a state's random part as `<random>`. */
function versionFiles(key: string, etag: string): string[] {
  const version = etag.slice(1, -1);
  return [`${blobFile(key)}.${version}`, `${blobFile(key)}.head/states/${version}.<random>/committed`];
}

/** Every file beneath the root, the random part of a state's name as `<random>`. */
const layout = async () =>
  (await files(root)).map((file) => file.replace(/(\/states\/[^/]+\.)[0-9a-f]{32}\//g, "$1<random>/")).sort();

/** Makes the blob from before versions under `key` a state, as a process does that dies before replacing it. */
async function giveState(key: string, etag: string): Promise<void> {
  const state = path.join(root, `${blobFile(key)}.head`, "states", `${etag.slice(1, -1)}.${"a".repeat(32)}`);
  await mkdir(state, { recursive: true });
  await writeFile(path.join(state, "committed"), "");
}

let root: string;
let store: Awaited<ReturnType<typeof create>>;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "telo-blob-fs-"));
  store = await create({ metadata: { name: "store" }, root }, ctx);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function put(key: string, content: AsyncIterable<Uint8Array>, contentType = "text/plain") {
  const outcome = await store.put(key, content, { contentType });
  if (outcome.status !== "stored") throw new Error(`the put of '${key}' answered ${outcome.status}`);
  return outcome.etag;
}

/** Stores a blob the way releases before versions did: one file at the hash of its key. */
async function putUnversioned(key: string, content: string): Promise<void> {
  const file = path.join(root, blobFile(key));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `{"v":1,"key":"${key}","contentType":"text/plain"}\n${content}`);
}

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);

async function read(key: string): Promise<string> {
  const outcome = await store.get(key);
  if (outcome.status !== "found") throw new Error(`'${key}' is ${outcome.status}`);
  return drain(outcome.content);
}

it("keeps a blob as a content file at the hash of its key, named by the version its current state names", async () => {
  const etag = await put("docs/a.txt", chunks("hello ", "world"));

  expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
  const [content, state] = versionFiles("docs/a.txt", etag);
  expect(await layout()).toEqual([".tmp", content, state].sort());
  expect(await readFile(path.join(root, content), "utf8")).toBe(
    '{"v":1,"key":"docs/a.txt","contentType":"text/plain"}\nhello world',
  );
  expect(await store.head("docs/a.txt")).toEqual({
    status: "found",
    etag,
    size: 11,
    contentType: "text/plain",
  });
});

it("answers the contract generation the operations read", () => {
  expect(store.abi()).toBe(BLOB_STORE_ABI);
});

it("writes a put's content under its own version, with the old blob read until it is committed", async () => {
  const old = await put("k", chunks("old"));
  const during: { files: string[]; visible: string }[] = [];
  async function* observed(): AsyncIterable<Uint8Array> {
    yield bytes("new ");
    during.push({ files: await layout(), visible: await read("k") });
    yield bytes("content");
  }

  const etag = await put("k", observed());

  expect(during).toEqual([
    { files: [".tmp", ...versionFiles("k", old), versionFiles("k", etag)[0]].sort(), visible: "old" },
  ]);
  expect(await read("k")).toBe("new content");
});

it("gives identical content written again a new entity-tag, and leaves no file of a deleted blob", async () => {
  const first = await put("k", chunks("same"));
  const second = await put("k", chunks("same"));

  expect(second).not.toBe(first);
  expect(await layout()).toEqual([".tmp", ...versionFiles("k", second)].sort());

  await store.delete("k");
  expect(await files(root)).toEqual([".tmp"]);
});

it("refuses a conditional put on another tag without reading its source", async () => {
  const etag = await put("k", chunks("old"));
  await put("k", chunks("new"));
  let pulled = false;
  async function* unread(): AsyncIterable<Uint8Array> {
    pulled = true;
    yield bytes("x");
  }

  for (const ifMatch of [etag, '"../../escape"', '"v1-00000000000000000000000000000000"']) {
    expect(await store.put("k", unread(), { contentType: "text/plain", ifMatch })).toEqual({
      status: "preconditionFailed",
    });
  }
  expect(pulled).toBe(false);
  expect(await read("k")).toBe("new");
});

it("leaves one whole blob when two puts to one key interleave", async () => {
  const left = "L".repeat(50_000);
  const right = "R".repeat(70_000);
  async function* slowly(text: string): AsyncIterable<Uint8Array> {
    for (let at = 0; at < text.length; at += 1000) {
      yield bytes(text.slice(at, at + 1000));
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  await Promise.all([
    put("raced", slowly(left)),
    put("raced", slowly(right)),
  ]);

  expect([left, right]).toContain(await read("raced"));
  const now = await store.head("raced");
  if (now.status !== "found") throw new Error("not found");
  expect(await layout()).toEqual([".tmp", ...versionFiles("raced", now.etag)].sort());
});

it("keeps the old blob byte for byte when an overwrite's source fails, and rethrows the failure", async () => {
  const [content, state] = versionFiles("k", await put("k", chunks("previous")));
  const before = await readFile(path.join(root, content));
  const failure = new Error("upstream broke");
  async function* failing(): AsyncIterable<Uint8Array> {
    yield bytes("partial");
    throw failure;
  }

  await expect(store.put("k", failing(), { contentType: "image/png" })).rejects.toBe(failure);

  expect(await readFile(path.join(root, content))).toEqual(before);
  expect(await layout()).toEqual([".tmp", content, state].sort());
});

/** What a process leaves in the trash that dies while it empties a directory there. */
async function plantTrash(name: string): Promise<string> {
  const entry = path.join(root, ".trash", name);
  await mkdir(entry, { recursive: true });
  await writeFile(path.join(entry, "committed"), "");
  return entry;
}

it("removes content files no state names once they are 24 hours old, and never a named one", async () => {
  const etag = await put("k", chunks("kept"));
  const [named] = versionFiles("k", etag);
  const orphan = (name: string) => `${blobFile("k").slice(0, -60)}${name}`;
  // Left by a replacement that died before removing it, and by a first put that died uncommitted.
  const replaced = `${blobFile("k")}.${"a".repeat(32)}`;
  const uncommitted = orphan(`${"b".repeat(60)}.${"b".repeat(32)}`);
  const recent = orphan(`${"c".repeat(60)}.${"c".repeat(32)}`);
  // What keeps a writer that is only paused from storing the content removed under it.
  const noState = orphan(`${"b".repeat(60)}.head/states/none.<random>/committed`);
  for (const [file, age] of [[replaced, 25], [uncommitted, 25], [recent, 23]] as const) {
    await writeFile(path.join(root, file), "abandoned");
    await utimes(path.join(root, file), hoursAgo(age), hoursAgo(age));
  }
  await utimes(path.join(root, named), hoursAgo(25), hoursAgo(25));

  // Another store's first put to the blob's first-level directory sweeps it.
  store = await create({ metadata: { name: "other" }, root }, ctx);
  const neighbour = keyBeside("k");
  const beside = await put(neighbour, chunks("x"));

  expect(await layout()).toEqual(
    [".tmp", recent, ...versionFiles("k", etag), ...versionFiles(neighbour, beside), noState].sort(),
  );
  expect(await read("k")).toBe("kept");
});

it("removes the file of a blob from before versions once a replacement stands, and never one still read", async () => {
  // A replacement that died before removing the file, one that died before its commit, and a blob
  // nobody has replaced.
  const [replaced, begun, untouched] = [1, 2, 3].map((nth) => keyBeside("k", nth));
  const etag = await put(replaced, chunks("after"));
  for (const key of [replaced, begun, untouched]) {
    await putUnversioned(key, "before");
    await utimes(path.join(root, blobFile(key)), hoursAgo(25), hoursAgo(25));
  }
  const found = await store.head(begun);
  if (found.status !== "found") throw new Error("not found");
  await giveState(begun, found.etag);

  // Another store's first put to the blobs' first-level directory sweeps it.
  store = await create({ metadata: { name: "other" }, root }, ctx);
  await put("k", chunks("x"));

  const left = await files(root);
  const unversioned = [replaced, begun, untouched].map((key) => left.includes(blobFile(key)));
  expect(unversioned).toEqual([false, true, true]);
  expect(await read(replaced)).toBe("after");
  expect(await store.head(replaced)).toMatchObject({ etag });
  expect(await read(begun)).toBe("before");
  expect(await read(untouched)).toBe("before");
});

// Permissions stop neither root nor, on Windows, anybody.
it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "logs a blob whose content cannot be swept and sweeps the ones after it",
  async () => {
    // Two keys beside 'k' in different leaf directories; the sweep takes them in name order.
    const [first, second] = [1, 2, 3, 4]
      .map((nth) => blobFile(keyBeside("k", nth)))
      .sort()
      .filter((file, i, all) => i === 0 || path.dirname(file) !== path.dirname(all[i - 1]));
    const [stuck, swept] = [first, second].map((file) => `${file}.${"a".repeat(32)}`);
    for (const file of [stuck, swept]) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), "abandoned");
      await utimes(path.join(root, file), hoursAgo(25), hoursAgo(25));
    }
    const warned: unknown[] = [];
    const log = { warn: (_message: string, attributes: Record<string, unknown>) => warned.push(attributes["file.path"]) };
    store = await create({ metadata: { name: "logged" }, root }, { clock, log } as unknown as ResourceContext);

    await chmod(path.dirname(path.join(root, stuck)), 0o555);
    try {
      await put("k", chunks("x"));

      expect(existsSync(path.join(root, stuck))).toBe(true);
      expect(existsSync(path.join(root, swept))).toBe(false);
      expect(warned).toEqual([path.join(root, first)]);
    } finally {
      await chmod(path.dirname(path.join(root, stuck)), 0o755);
    }
  },
);

// Permissions stop neither root nor, on Windows, anybody.
it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "logs a leaf directory it cannot read and sweeps the blobs beside it",
  async () => {
    // Two keys beside 'k' in different leaf directories of one first-level directory.
    const [first, second] = [1, 2, 3, 4]
      .map((nth) => blobFile(keyBeside("k", nth)))
      .sort()
      .filter((file, i, all) => i === 0 || path.dirname(file) !== path.dirname(all[i - 1]));
    const swept = `${second}.${"a".repeat(32)}`;
    await mkdir(path.dirname(path.join(root, second)), { recursive: true });
    await writeFile(path.join(root, swept), "abandoned");
    await utimes(path.join(root, swept), hoursAgo(25), hoursAgo(25));
    const unreadable = path.dirname(path.join(root, first));
    await mkdir(unreadable, { recursive: true });
    await chmod(unreadable, 0o000);
    const warned: unknown[] = [];
    const log = { warn: (_message: string, attributes: Record<string, unknown>) => warned.push(attributes["file.path"]) };
    store = await create({ metadata: { name: "logged" }, root }, { clock, log } as unknown as ResourceContext);

    try {
      await put("k", chunks("x"));

      expect(existsSync(path.join(root, swept))).toBe(false);
      expect(warned).toEqual([unreadable]);
    } finally {
      await chmod(unreadable, 0o755);
    }
  },
);

// Permissions stop neither root nor, on Windows, anybody.
it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "logs every dead directory it cannot remove and sweeps the rest",
  async () => {
    const trash = path.join(root, ".trash");
    const [first, second] = [await plantTrash("1"), await plantTrash("2")];
    for (const entry of [first, second]) await chmod(entry, 0o555);
    await plantTrash("3");
    const warned: unknown[] = [];
    const log = { warn: (_message: string, attributes: Record<string, unknown>) => warned.push(attributes["file.path"]) };
    store = await create({ metadata: { name: "logged" }, root }, { clock, log } as unknown as ResourceContext);
    try {
      await put("k", chunks("x"));

      expect(warned.sort()).toEqual([first, second]);
      expect((await readdir(trash)).sort()).toEqual(["1", "2"]);
    } finally {
      for (const left of await readdir(trash)) await chmod(path.join(trash, left), 0o755);
    }
  },
);

it.each([
  ["empty", ""],
  ["without a header line", "no header here"],
  ["with a header that is not JSON", "not json\ncontent"],
])("replaces a file at the base path that is %s by a plain put only", async (_case, file) => {
  const at = path.join(root, blobFile("k"));
  await mkdir(path.dirname(at), { recursive: true });
  await writeFile(at, file);
  await utimes(at, hoursAgo(25), hoursAgo(25));

  await expect(store.head("k")).rejects.toThrow("is not a blob file");
  await expect(
    store.put("k", chunks("x"), { contentType: "text/plain", ifMatch: '"v1-00000000000000000000000000000000"' }),
  ).rejects.toThrow("is not a blob file");

  // The put's own sweep removes the file: the store's first, and the file a day old.
  const etag = await put("k", chunks("new"));

  expect(await layout()).toEqual([".tmp", ...versionFiles("k", etag)].sort());
  expect(await read("k")).toBe("new");
  expect(await store.head("k")).toMatchObject({ etag });
});

it("removes a plain file from the trash as it does a directory", async () => {
  await mkdir(path.join(root, ".trash"));
  await writeFile(path.join(root, ".trash", "a".repeat(32)), "");
  const warned: unknown[] = [];
  const log = { warn: (message: string) => warned.push(message) };
  store = await create({ metadata: { name: "logged" }, root }, { clock, log } as unknown as ResourceContext);

  await put("k", chunks("x"));

  expect(await readdir(path.join(root, ".trash"))).toEqual([]);
  expect(warned).toEqual([]);
});

it("sweeps on a store's first put and then not again until an hour has passed", async () => {
  await put("k", chunks("first"));
  await plantTrash("after-first-put");

  await put("k", chunks("second"));
  expect(await readdir(path.join(root, ".trash"))).toEqual(["after-first-put"]);

  skipped += 60 * 60 * 1000;
  await put("k", chunks("an hour on"));
  expect(await readdir(path.join(root, ".trash"))).toEqual([]);
});

it("fails a put whose content file was removed as one taken for abandoned, and keeps the old blob byte for byte", async () => {
  const [content] = versionFiles("k", await put("k", chunks("previous")));
  const before = await readFile(path.join(root, content));
  async function* swept(): AsyncIterable<Uint8Array> {
    yield bytes("partial");
    const beside = path.dirname(path.join(root, content));
    for (const name of await readdir(beside)) {
      if (/\.[0-9a-f]{32}$/.test(name) && name !== path.basename(content)) await rm(path.join(beside, name));
    }
    yield bytes(" rest");
  }

  await expect(store.put("k", swept(), { contentType: "text/plain" })).rejects.toThrow(
    "BlobFs.Store: the put of 'k' was taken for abandoned, as one that writes nothing for " +
      "24 hours is — nothing was stored.",
  );
  expect(await readFile(path.join(root, content))).toEqual(before);
  expect(await readdir(path.join(root, `${blobFile("k")}.head`, "states"))).toHaveLength(1);
});

it("reads a blob from before versions in place, under a tag every copy of the root answers", async () => {
  await putUnversioned("k", "before");
  const copy = await mkdtemp(path.join(tmpdir(), "telo-blob-fs-"));
  try {
    await cp(root, copy, { recursive: true });
    const copied = await create({ metadata: { name: "copy" }, root: copy }, ctx);
    const digest = sha256('{"v":1,"key":"k","contentType":"text/plain"}\n6').slice(0, 32);

    expect(await store.head("k")).toEqual({
      status: "found",
      etag: `"v1-${digest}"`,
      size: 6,
      contentType: "text/plain",
    });
    expect(await copied.head("k")).toEqual(await store.head("k"));
    expect(await read("k")).toBe("before");
    expect(await files(root)).toEqual([blobFile("k")]);
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
});

it("replaces a blob from before versions once under its tag, and removes its file", async () => {
  await putUnversioned("k", "before");
  const found = await store.head("k");
  if (found.status !== "found") throw new Error("not found");
  const replace = (content: string) =>
    store.put("k", chunks(content), { contentType: "text/plain", ifMatch: found.etag });

  const [one, other] = await Promise.all([replace("one"), replace("other")]);

  expect([one.status, other.status].sort()).toEqual(["preconditionFailed", "stored"]);
  const stored = one.status === "stored" ? one : other;
  if (stored.status !== "stored") throw new Error("neither was stored");
  expect(await read("k")).toBe(stored === one ? "one" : "other");
  expect(await layout()).toEqual([".tmp", ...versionFiles("k", stored.etag)].sort());
  expect(await replace("again")).toEqual({ status: "preconditionFailed" });
});

it("closes the staging directory of earlier releases with a plain file on its first put", async () => {
  await mkdir(path.join(root, ".tmp"));
  await writeFile(path.join(root, ".tmp", "upload"), "still being written by an earlier release");

  await put("k", chunks("x"));

  expect((await stat(path.join(root, ".tmp"))).isFile()).toBe(true);
  expect(await readdir(path.join(root, ".trash"))).toEqual([]);
});

it("releases a put's source once, unpulled, when the root cannot be written", async () => {
  await writeFile(path.join(root, "file"), "in the way");
  const sealed = await create({ metadata: { name: "sealed" }, root: path.join(root, "file", "store") }, ctx);
  const operationCtx = {
    log: { warn: () => {} },
    resolveRef: (value: unknown) => value,
  } as unknown as ResourceContext;
  const put = await Put.create({ metadata: { name: "put" }, store: sealed } as never, operationCtx);
  const seen = { pulls: 0, releases: 0 };
  const content: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      async next() {
        seen.pulls += 1;
        return { done: true, value: undefined };
      },
      async return() {
        seen.releases += 1;
        return { done: true, value: undefined };
      },
    }),
  };

  await expect(put.invoke({ key: "k", content, contentType: "text/plain" })).rejects.toMatchObject({
    code: "ENOTDIR",
  });
  expect(seen).toEqual({ pulls: 0, releases: 1 });
});

it.skipIf(!existsSync("/proc/self/fd"))("leaves no file open for content that is never pulled", async () => {
  await store.put("k", chunks("123456789"), { contentType: "text/plain" });
  const open = () => readdirSync("/proc/self/fd").length;
  const before = open();

  const found = [];
  for (let i = 0; i < 100; i++) found.push(await store.get("k"));

  expect(found.every((outcome) => outcome.status === "found")).toBe(true);
  expect(open()).toBe(before);
});

it.each(["1234", "123456789"])("fails the first pull, naming the key, when the blob was replaced by '%s'", async (replacement) => {
  await store.put("k", chunks("123456789"), { contentType: "text/plain" });
  const found = await store.get("k");
  if (found.status !== "found") throw new Error("not found");
  await store.put("k", chunks(replacement), { contentType: "text/plain" });

  await expect(drain(found.content)).rejects.toThrow(
    "BlobFs.Store: the blob under 'k' was replaced before its content was first read",
  );
});

it("fails the first pull, naming the key, when the blob was deleted", async () => {
  await store.put("k", chunks("123456789"), { contentType: "text/plain" });
  const found = await store.get("k");
  if (found.status !== "found") throw new Error("not found");
  await store.delete("k");

  await expect(drain(found.content)).rejects.toThrow(
    "BlobFs.Store: the blob under 'k' was deleted before its content was first read.",
  );
});

it("delivers the rest of a blob whole when it is replaced after the first pull", async () => {
  const old = "o".repeat(200_000);
  await store.put("k", chunks(old), { contentType: "text/plain" });
  const found = await store.get("k");
  if (found.status !== "found") throw new Error("not found");
  const iterator = found.content[Symbol.asyncIterator]();
  const first = await iterator.next();
  await store.put("k", chunks("n".repeat(300_000)), { contentType: "image/png" });

  let text = new TextDecoder().decode(first.value);
  for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
    text += new TextDecoder().decode(next.value);
  }
  expect(text).toBe(old);
});

it("releases a blob's content that is returned before any pull", async () => {
  await store.put("k", chunks("123456789"), { contentType: "text/plain" });
  const found = await store.get("k");
  if (found.status !== "found") throw new Error("not found");

  const iterator = found.content[Symbol.asyncIterator]();
  await iterator.return?.();

  expect(await iterator.next()).toEqual({ done: true, value: undefined });
});

it("reports a key holding nothing as absent, and deletes idempotently", async () => {
  expect(await store.get("never")).toEqual({ status: "absent" });
  expect(await store.head("never")).toEqual({ status: "absent" });
  await store.delete("never");

  await store.put("k", chunks("x"), { contentType: "text/plain" });
  await store.delete("k");
  await store.delete("k");

  expect(await store.head("k")).toEqual({ status: "absent" });
});

it("refuses a file whose header names another key", async () => {
  const file = path.join(root, blobFile("wanted"));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '{"v":1,"key":"other","contentType":"text/plain"}\ncontent');

  await expect(store.head("wanted")).rejects.toThrow(
    "holds the blob 'other', not the requested 'wanted'",
  );
  await expect(store.get("wanted")).rejects.toThrow(
    "holds the blob 'other', not the requested 'wanted'",
  );
});
