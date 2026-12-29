import { HOST_CLOCK, NOOP_LOGGER, type ResourceContext } from "@telorun/sdk";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, open, readdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { create } from "../src/store-controller.js";
import { within } from "./__fixtures__/deadline.js";
import { PausedProcess } from "./__fixtures__/paused-process.js";
import { LIMITED_IN_PLACE, inLanes, inPlaces } from "./__fixtures__/places.js";
import { buildProgram } from "./__fixtures__/program.js";
import type { WriterCall } from "./__fixtures__/writer.js";

/**
 * What keeps the store whole when a process stops or dies in the middle of a
 * write or a sweep: the writer, a process of its own, is stopped before each
 * filesystem call it makes in turn, another process puts, deletes and sweeps,
 * and the writer is then let go; a writer killed before a call is the root as it
 * stands there. A sweeper is stopped the same way at every call of its sweep, and
 * a deleter killed before every call of its delete, against a writer about to
 * commit; so are two writers about to commit over one state.
 */

const KEY = "docs/a.txt";
const HEADER = `{"v":1,"key":"${KEY}","contentType":"text/plain"}\n`;
/** What stands at the base path of a file no store reads as a blob. */
const DAMAGED = "no header here";

/** The roots of every case are removed at once: thousands of files, slow on Windows. */
const HOOK_TIMEOUT_MS = 120_000;

const ctx = { clock: HOST_CLOCK, log: NOOP_LOGGER } as unknown as ResourceContext;
type Store = Awaited<ReturnType<typeof storeOn>>;

/** A store in this process, no call of which may hang. */
async function storeOn(name: string, root: string) {
  const store = await create({ metadata: { name }, root }, ctx);
  type Put = typeof store.put;
  return {
    get: (key: string) => within(`a get of '${key}'`, store.get(key)),
    head: (key: string) => within(`a head of '${key}'`, store.head(key)),
    put: (...args: Parameters<Put>) => within(`a put of '${args[0]}'`, store.put(...args)),
    delete: (key: string) => within(`a delete of '${key}'`, store.delete(key)),
  };
}

let directory: string;
let program: string;

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "telo-blob-fs-writer-"));
  program = await buildProgram("writer", directory);
}, HOOK_TIMEOUT_MS);

afterAll(() => rm(directory, { recursive: true, force: true }), HOOK_TIMEOUT_MS);

const hash = createHash("sha256").update(KEY).digest("hex");
const base = (root: string) => path.join(root, hash.slice(0, 2), hash.slice(2, 4), hash.slice(4));

const statesOf = (root: string) => path.join(`${base(root)}.head`, "states");

/** Everything beneath the key's head. */
const headOf = async (root: string) =>
  (await readdir(`${base(root)}.head`, { recursive: true }).catch(noneWhenMissing)).sort();

const inStates = (entry: string) => entry.split(path.sep)[0] === "states";

/** The claims to be the first state, with everything beneath them. */
const firstClaimsOf = async (root: string) => (await headOf(root)).filter((entry) => !inStates(entry));

/** What stands on disk for the key. */
async function filesOf(root: string): Promise<string[]> {
  const names = await readdir(path.dirname(base(root))).catch(noneWhenMissing);
  return names.filter((name) => name.startsWith(path.basename(base(root)))).sort();
}

/** What the key held before the writer started. */
type Before =
  | "nothing"
  | "a blob"
  | "a blob from before versions"
  /** With the state a writer gives it that died before replacing it. */
  | "a blob from before versions with a state"
  /** At its base path, where a blob from before versions stands. */
  | "a file that is no blob";

/** A blob as a reader finds it: its tag, and its content read whole. */
interface Seen {
  etag: string;
  text: string;
}

async function read(store: Store): Promise<Seen | undefined> {
  const found = await store.get(KEY);
  if (found.status === "absent") return undefined;
  const chunks: Uint8Array[] = [];
  const drain = async () => {
    for await (const chunk of found.content) chunks.push(chunk);
  };
  await within("a read of the content", drain());
  const text = Buffer.concat(chunks).toString();
  expect(found.size).toBe(text.length);
  return { etag: found.etag, text };
}

async function* content(text: string) {
  yield new TextEncoder().encode(text);
}

/** The tag the put stored under, or nothing when its precondition failed. */
async function put(store: Store, text: string, ifMatch?: string): Promise<string | undefined> {
  const outcome = await store.put(KEY, content(text), { contentType: "text/plain", ifMatch });
  return outcome.status === "stored" ? outcome.etag : undefined;
}

let roots = 0;

/** A root holding `before`, and a store on it: the other process of the case. */
async function prepared(before: Before): Promise<{ root: string; store: Store; old: Seen | undefined }> {
  const root = path.join(directory, `root-${(roots += 1)}`);
  await mkdir(root);
  const store = await storeOn("other", root);
  if (before === "a blob") await put(store, "old");
  if (before.startsWith("a blob from before versions")) {
    await mkdir(path.dirname(base(root)), { recursive: true });
    await writeFile(base(root), `${HEADER}old`);
  }
  if (before === "a file that is no blob") {
    await mkdir(path.dirname(base(root)), { recursive: true });
    await writeFile(base(root), DAMAGED);
    return { root, store, old: undefined };
  }
  const old = await read(store);
  if (before === "a blob from before versions with a state") {
    const state = path.join(statesOf(root), `${old!.etag.slice(1, -1)}.${"a".repeat(32)}`);
    await mkdir(state, { recursive: true });
    await writeFile(path.join(state, "committed"), "");
  }
  return { root, store, old };
}

interface Case {
  before: Before;
  /** The writer's call; `conditional` holds it to the blob that was there, and
   *  `head` writes nothing. */
  writer: "put" | "conditional put" | "delete" | "head";
}

const CASES: Case[] = [
  { before: "nothing", writer: "put" },
  { before: "a blob", writer: "put" },
  { before: "a blob", writer: "conditional put" },
  { before: "a blob", writer: "delete" },
  { before: "a blob from before versions", writer: "put" },
  { before: "a blob from before versions", writer: "conditional put" },
  { before: "a blob from before versions", writer: "delete" },
];

/** What is asked of the writer of a case. */
const callOf = ({ writer }: Case, root: string, old: Seen | undefined, text = "writer"): string =>
  JSON.stringify({
    root,
    key: KEY,
    ...(writer === "head" ? { head: true } : writer === "delete" ? {} : { content: text }),
    ...(writer === "conditional put" ? { ifMatch: old!.etag } : {}),
  } satisfies WriterCall);

/** Runs `interrupted` for the writer stopped at its first filesystem call, at its
 *  second, and so on until it makes no more. */
async function atEveryCall(
  scenario: Case,
  interrupted: (stopped: PausedProcess, root: string, store: Store, old: Seen | undefined) => Promise<void>,
): Promise<void> {
  // Counted on one writer, and two more for a listing read in another order.
  let calls = (await inPlaces(1, () => rootsAtEveryCall(scenario))).roots.length + 2;
  function* counting() {
    for (let nth = 1; nth <= calls; nth++) yield nth;
  }
  await inLanes(counting(), 1, async (nth) => {
    const { root, store, old } = await prepared(scenario.before);
    const stopped = await PausedProcess.stoppedAt(nth, program, callOf(scenario, root, old));
    if (!stopped) {
      calls = Math.min(calls, nth);
      return;
    }
    try {
      await interrupted(stopped, root, store, old);
    } catch (err) {
      throw new Error(`the writer stopped before its filesystem call ${nth}: ${(err as Error).message}`, { cause: err });
    } finally {
      await stopped.kill();
    }
  });
}

/** Steps one writer through its filesystem calls and copies the root as it
 *  stands before each: what a writer killed there leaves. */
async function rootsAtEveryCall(scenario: Case): Promise<{ roots: string[]; old: Seen | undefined }> {
  const { root, old } = await prepared(scenario.before);
  const stopped = (await PausedProcess.stoppedAt(1, program, callOf(scenario, root, old)))!;
  const copies: string[] = [];
  try {
    do {
      copies.push(`${root}-killed-${copies.length + 1}`);
      await cp(root, copies.at(-1)!, { recursive: true });
    } while (await stopped.next());
  } finally {
    await stopped.kill();
  }
  return { roots: copies, old };
}

/** Whichever the writer was asked for, a reader sees it done or not done. */
function expectWhole(seen: Seen | undefined, writer: Case["writer"], old: Seen | undefined): void {
  if (writer === "delete") expect([old, undefined]).toContainEqual(seen);
  else if (seen?.text !== "writer") expect(seen).toEqual(old);
}

/** What a put that a sweep took for dead fails with. */
const ABANDONED =
  /^BlobFs\.Store: the put of 'docs\/a\.txt' was taken for abandoned, as one that writes nothing for 24 hours is — nothing was stored\.$/;

/** A put that says it stored is read whole under the tag it answered; one that
 *  says it did not left what was there. */
function expectTold(outcome: string, after: Seen | undefined, left: Seen | undefined): void {
  const etag = /^stored (".*")$/.exec(outcome)?.[1];
  if (etag === undefined) expect(outcome).toMatch(ABANDONED);
  expect(after).toEqual(etag === undefined ? left : { etag, text: "writer" });
}

/** Makes everything beneath the root look untouched for longer than a day. */
async function age(root: string): Promise<void> {
  const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
  for (const entry of await readdir(root, { recursive: true })) {
    await utimes(path.join(root, entry), dayAgo, dayAgo);
  }
}

/** Has a store that never swept before sweep the root, putting under `key`. */
async function sweep(root: string, key = keyBeside()): Promise<void> {
  const sweeper = await storeOn("sweeper", root);
  await sweeper.put(key, content("swept"), { contentType: "text/plain" });
}

/** A sweep left no content but the blob's and no dead directory, whatever the
 *  writer had made. A state it replaced may wait for the next put, and a claim to
 *  be the first state waits for a delete. */
async function expectSwept(root: string, seen: Seen | undefined): Promise<void> {
  const name = path.basename(base(root));
  const version = seen?.etag.slice(1, -1);
  expect((await filesOf(root)).filter((entry) => entry !== `${name}.head`)).toEqual(
    version === undefined ? [] : [version.startsWith("v1-") ? name : `${name}.${version}`],
  );
  const head = await headOf(root);
  if (version === undefined && head.length > 0) {
    const none = path.join("states", "none");
    const names = head.filter(inStates).map((entry) => entry.replace(/\.[0-9a-f]{32}/, "")).sort();
    expect(names).toEqual(["states", none, path.join(none, "committed")]);
  }
  expect(await readdir(path.join(root, ".trash"))).toEqual([]);
}

/** The blob takes a conditional put on the tag it is read with, none on a tag it
 *  no longer has, and is gone once deleted — with no step by an operator. */
async function expectUsable(root: string, store: Store, stale: string | undefined): Promise<void> {
  const seen = await read(store);
  if (stale !== undefined && seen?.etag !== stale) expect(await put(store, "stale", stale)).toBeUndefined();
  if (seen) expect(await put(store, "next", seen.etag)).toEqual(expect.any(String));
  expect(await put(store, "last")).toEqual(expect.any(String));
  expect((await read(store))?.text).toBe("last");
  await store.delete(KEY);
  expect(await read(store)).toBeUndefined();
  if (stale !== undefined) expect(await put(store, "stale", stale)).toBeUndefined();
  expect(await read(store)).toBeUndefined();

  // Whatever the writer left goes with the first sweep a day later.
  await age(root);
  await sweep(root, KEY);
  const version = (await read(store))?.etag.slice(1, -1);
  const name = path.basename(base(root));
  expect(await filesOf(root)).toEqual([`${name}.${version}`, `${name}.head`].sort());
  expect(await readdir(`${base(root)}.head`)).toEqual(["states"]);
  expect(await readdir(statesOf(root))).toEqual([expect.stringMatching(new RegExp(`^${version}\\.[0-9a-f]{32}$`))]);
  expect(await readdir(path.join(root, ".trash"))).toEqual([]);
}

describe.concurrent.each(CASES)("a $writer over $before", (scenario) => {
  const { writer } = scenario;

  it("leaves a whole blob and a usable store when the writer is killed before any call", async () => {
    const { roots, old } = await inPlaces(1, () => rootsAtEveryCall(scenario));
    expect(roots.length).toBeGreaterThan(1);
    await inLanes(roots.entries(), 1, async ([index, root]) => {
      try {
        const store = await storeOn("copy", root);
        const seen = await read(store);
        expectWhole(seen, writer, old);
        const claims = await firstClaimsOf(root);
        await age(root);
        await sweep(root);
        expect(await read(store)).toEqual(seen);
        if (writer !== "delete") {
          await expectSwept(root, seen);
          expect(await firstClaimsOf(root)).toEqual(claims);
          const deleted = `${root}-deleted`;
          await cp(root, deleted, { recursive: true });
          await (await storeOn("other", deleted)).delete(KEY);
          expect(await filesOf(deleted)).toEqual([]);
        }
        await expectUsable(root, store, old?.etag);
      } catch (err) {
        throw new Error(`the writer killed before its filesystem call ${index + 1}: ${(err as Error).message}`, {
          cause: err,
        });
      }
    });
  }, LIMITED_IN_PLACE);

  const others = ["puts", "deletes", "deletes and puts"];
  // Over the others, a conditional put is told apart by the tag alone, as the race tests do.
  if (scenario.before === "a blob from before versions") others.push("puts conditionally");
  it.each(others)(
    "holds what both were told when another process %s while the writer is stopped",
    async (other) => {
      await atEveryCall(scenario, async (stopped, root, store, old) => {
        const seen = await read(store);
        expectWhole(seen, writer, old);
        const done = writer === "delete" ? seen === undefined : seen?.text === "writer";

        let left: Seen | undefined;
        if (other.startsWith("deletes")) {
          await store.delete(KEY);
          expect(await read(store)).toBeUndefined();
        }
        if (other.endsWith("puts") || other === "puts conditionally") {
          const ifMatch = other === "puts conditionally" ? (old?.etag ?? '"none"') : undefined;
          const etag = await put(store, "other", ifMatch);
          // Nothing moves while the writer stands still, so the tag read decides.
          expect(etag !== undefined).toBe(ifMatch === undefined || seen?.etag === ifMatch);
          left = await read(store);
          if (etag !== undefined) expect(left).toEqual({ etag, text: "other" });
        }

        const outcome = await stopped.finish();
        const after = await read(store);
        if (writer === "delete") {
          expect(outcome).toBe("deleted");
          // Not done when the other put landed, it may take that blob with it.
          if (done && scenario.before === "a blob") expect(after).toEqual(left);
          else expect([left, undefined]).toContainEqual(after);
        } else if (done || (writer === "conditional put" && left?.etag !== old?.etag)) {
          expect(outcome).toBe(done ? `stored ${seen?.etag}` : "preconditionFailed");
          expect(after).toEqual(left);
        } else {
          expect(outcome).toMatch(/^stored /);
          expectTold(outcome, after, left);
        }
        await expectUsable(root, store, old?.etag);
      });
    },
    LIMITED_IN_PLACE,
  );

  it("holds what it was told when the blob changes before any call and changes back after it", async () => {
    await atEveryCall(scenario, async (stopped, root, store, old) => {
      let committed = (await read(store))?.text === "writer";
      const fails = writer === "conditional put" && !committed;
      if (writer === "delete") await store.delete(KEY);
      else await put(store, "other");
      const again = await stopped.next();
      committed ||= (await read(store))?.text === "writer";
      if (again && writer === "delete") await put(store, "other");
      else if (again) await store.delete(KEY);
      const left = await read(store);

      const outcome = await stopped.finish();
      const after = await read(store);
      if (writer === "delete") {
        expect(outcome).toBe("deleted");
        expect([left, undefined]).toContainEqual(after);
      } else {
        expect(outcome).toMatch(fails ? /^preconditionFailed$/ : /^stored /);
        if (fails || committed) expect(after).toEqual(left);
        else expectTold(outcome, after, left);
      }
      await expectUsable(root, store, old?.etag);
    });
  }, LIMITED_IN_PLACE);

  if (writer === "delete") return;
  it.each(["first", "last"])(
    "stores by the contract when two writers are stopped before their commit and the %s goes on first",
    async (leader) => {
      await inPlaces(2, async () => {
        const { root, store, old } = await prepared(scenario.before);
        const one = await stoppedBeforeCommit(scenario, root, store, old, "one");
        let two: PausedProcess | undefined;
        try {
          two = await stoppedBeforeCommit(scenario, root, store, old, "two");
          expect(await read(store)).toEqual(old);
          const [ahead, behind] = leader === "first" ? [one, two] : [two, one];
          const [aheadText, behindText] = leader === "first" ? ["one", "two"] : ["two", "one"];

          const stored = await ahead.finish();
          const between = await read(store);
          expect({ outcome: stored, text: between?.text }).toEqual({ outcome: `stored ${between?.etag}`, text: aheadText });
          const outcome = await behind.finish();
          const after = await read(store);
          if (writer === "conditional put") {
            expect(outcome).toBe("preconditionFailed");
            expect(after).toEqual(between);
          } else {
            expect({ outcome, text: after?.text }).toEqual({ outcome: `stored ${after?.etag}`, text: behindText });
          }
          await expectUsable(root, store, old?.etag);
        } finally {
          await Promise.all([one.kill(), two?.kill()]);
        }
      });
    },
    LIMITED_IN_PLACE,
  );

  it("holds what it was told when a sweep runs before any call of a writer stopped for a day", async () => {
    let failed = 0;
    await atEveryCall(scenario, async (stopped, root, store, old) => {
      const seen = await read(store);
      await age(root);
      await sweep(root);
      expect(await read(store)).toEqual(seen);

      const outcome = await stopped.finish();
      expectTold(outcome, await read(store), old);
      if (ABANDONED.test(outcome)) failed += 1;
      await expectUsable(root, store, old?.etag);
    });
    expect(failed).toBeGreaterThan(0);
  }, LIMITED_IN_PLACE);

  describe("with a sweep stopped in its turn", () => {
    let stops: number[];
    beforeAll(async () => {
      stops = await inPlaces(2, () => stopsOfASweep(scenario));
      expect(stops.length).toBeGreaterThan(0);
    }, LIMITED_IN_PLACE);

    it.each(["finishes", "makes one call"])(
      "holds what the writer was told when it %s in the middle of the sweep",
      async (writerThen) => {
        await inLanes(stops, 2, async (sweeperAt) => {
          const { root, store, old } = await prepared(scenario.before);
          const stopped = await stoppedBeforeCommit(scenario, root, store, old);
          let sweeper: PausedProcess | undefined;
          try {
            await age(root);
            sweeper = await PausedProcess.stoppedAt(sweeperAt, program, sweepOf(root));
            // How many calls it takes to find the current version varies by one or two.
            if (!sweeper) return;
            expect(await read(store)).toEqual(old);
            if (writerThen === "makes one call") {
              await stopped.next();
              expectWhole(await read(store), writer, old);
              expect(await sweeper.finish()).toMatch(/^stored /);
              expectWhole(await read(store), writer, old);
            }
            const outcome = await stopped.finish();
            expectTold(outcome, await read(store), old);
            if (writerThen === "finishes") {
              // What a sweeper killed here leaves behind.
              const killed = `${root}-killed`;
              await cp(root, killed, { recursive: true });
              await expectUsable(killed, await storeOn("copy", killed), old?.etag);
              expect(await sweeper.finish()).toMatch(/^stored /);
              expectTold(outcome, await read(store), old);
            }
            await expectUsable(root, store, old?.etag);
          } catch (err) {
            throw new Error(`the sweeper stopped before its filesystem call ${sweeperAt}: ${(err as Error).message}`, {
              cause: err,
            });
          } finally {
            await Promise.all([stopped.kill(), sweeper?.kill()]);
          }
        });
      },
      LIMITED_IN_PLACE,
    );
  });
});

it.concurrent(
  "answers a reader with a blob, before whichever of its calls one from before versions is replaced",
  async () => {
    const scenario: Case = { before: "a blob from before versions with a state", writer: "head" };
    await atEveryCall(scenario, async (reader, _root, store, old) => {
      const etag = await put(store, "other");
      expect([`found ${old!.etag}`, `found ${etag}`]).toContain(await reader.finish());
    });
  },
  LIMITED_IN_PLACE,
);

it.concurrent(
  "refuses a writer stopped before its commit once a reader finds the blob gone, whichever call its deleter was killed before",
  async () => {
    const scenario: Case = { before: "a blob from before versions", writer: "conditional put" };
    const deletion = await inPlaces(1, () => rootsAtEveryCall({ ...scenario, writer: "delete" }));
    // The writer gave the blob a state, so its deleter makes other calls than over a bare file.
    const calls = Array.from({ length: 2 * deletion.roots.length }, (_, i) => i + 1);
    const found = new Set<boolean>();
    await inLanes(calls, 2, async (nth) => {
      const { root, store, old } = await prepared(scenario.before);
      const writer = await stoppedBeforeCommit(scenario, root, store, old);
      try {
        const deleter = await PausedProcess.stoppedAt(nth, program, callOf({ ...scenario, writer: "delete" }, root, old));
        await deleter?.kill();
        const seen = await read(store);
        found.add(seen !== undefined);
        const outcome = await writer.finish();
        const after = await read(store);
        if (seen !== undefined) expectTold(outcome, after, seen);
        else expect({ outcome, after }).toEqual({ outcome: "preconditionFailed", after: undefined });
        await expectUsable(root, store, old?.etag);
      } catch (err) {
        throw new Error(`the deleter killed before its filesystem call ${nth}: ${(err as Error).message}`, { cause: err });
      } finally {
        await writer.kill();
      }
    });
    expect(found).toEqual(new Set([true, false]));
  },
  LIMITED_IN_PLACE,
);

// Only Linux lets a process name a directory it holds open wherever it was moved.
it.skipIf(process.platform !== "linux")(
  "fails a commit that found the state's directory before it was retired, before whichever call of the retirer",
  { concurrent: true, timeout: LIMITED_IN_PLACE },
  () =>
    inPlaces(1, async () => {
      const scenario: Case = { before: "a blob", writer: "put" };
      const { root, store, old } = await prepared(scenario.before);
      const [state] = await readdir(statesOf(root));
      // Names are listed in order: one goes before `next` and one after it.
      const claims = ["0", "z"].map((digit) => digit.repeat(32));
      for (const claim of claims) {
        await mkdir(path.join(statesOf(root), state, claim));
        await writeFile(path.join(statesOf(root), state, claim, `${claim}.${claim}`), "");
      }
      const held = await open(path.join(statesOf(root), state), "r");
      const retirer = (await PausedProcess.stoppedAt(1, program, callOf(scenario, root, old)))!;
      let afterRetiring = 0;
      try {
        do {
          if ((await read(store))?.text !== "writer") continue;
          const at = `/proc/self/fd/${held.fd}`;
          for (const claim of claims) {
            const failure = await rename(`${at}/${claim}`, `${at}/next`).catch((err: NodeJS.ErrnoException) => err.code);
            expect(["ENOTEMPTY", "EEXIST", "ENOENT"]).toContain(failure);
          }
          if (!(await readdir(statesOf(root))).includes(state)) afterRetiring += 1;
        } while (await retirer.next());
      } finally {
        await Promise.all([retirer.kill(), held.close()]);
      }
      expect(afterRetiring).toBeGreaterThan(1);
    }),
);

it.concurrent("keeps the blob found when a writer clears up over one stopped right after its commit", () =>
  inPlaces(2, async () => {
    const scenario: Case = { before: "a blob", writer: "put" };
    const { root, store, old } = await prepared(scenario.before);
    const one = await stoppedBeforeCommit(scenario, root, store, old, "one");
    let two: PausedProcess | undefined;
    try {
      await one.next();
      two = await stoppedBeforeCommit(scenario, root, store, old, "two");
      await two.next();
      const committed = await read(store);
      expect(committed?.text).toBe("two");

      expect(await one.finish()).toMatch(/^stored /);
      expect(await read(store)).toEqual(committed);
      expect(await two.finish()).toBe(`stored ${committed?.etag}`);
      await expectUsable(root, store, old?.etag);
    } finally {
      await Promise.all([one.kill(), two?.kill()]);
    }
  }),
  LIMITED_IN_PLACE,
);

const FIRST_PUT: Case = { before: "nothing", writer: "put" };

/** Lets a plain put stopped before its commit finish: it is told it stored, and is read whole. */
async function expectStores(writer: PausedProcess, store: Store, text: string): Promise<Seen> {
  const outcome = await writer.finish();
  const after = await read(store);
  expect({ outcome, text: after?.text }).toEqual({ outcome: `stored ${after?.etag}`, text });
  return after!;
}

it.concurrent("leaves the claim of a first put alone when one stopped right after its own commit resumes over a head made since", () =>
  inPlaces(2, async () => {
    const { root, store } = await prepared("nothing");
    const one = await stoppedBeforeCommit(FIRST_PUT, root, store, undefined, "one");
    let two: PausedProcess | undefined;
    try {
      await one.next();
      expect((await read(store))?.text).toBe("one");
      await store.delete(KEY);
      two = await stoppedBeforeCommit(FIRST_PUT, root, store, undefined, "after a delete");
      const claimed = await headOf(root);

      expect(await one.finish()).toMatch(/^stored /);
      expect(await headOf(root)).toEqual(claimed);
      await expectStores(two, store, "after a delete");
      await expectUsable(root, store, undefined);
    } finally {
      await Promise.all([one.kill(), two?.kill()]);
    }
  }),
  LIMITED_IN_PLACE,
);

const renewed = async (root: string) => (await headOf(root)).includes("states");

it.concurrent(
  "leaves the claim of a first put alone, whichever call after its renewal a sweep was stopped before when the head was made",
  async () => {
    const stops = await inPlaces(2, () => stopsOfASweep(FIRST_PUT, renewed));
    let met = 0;
    await inLanes(stops, 3, async (sweeperAt) => {
      const { root, store } = await prepared("nothing");
      const dead = await stoppedBeforeCommit(FIRST_PUT, root, store, undefined);
      let sweeper: PausedProcess | undefined;
      let writer: PausedProcess | undefined;
      try {
        await age(root);
        sweeper = await PausedProcess.stoppedAt(sweeperAt, program, sweepOf(root));
        // How many calls it takes to find the current version varies by one or two.
        if (!sweeper || !(await renewed(root))) return;
        met += 1;
        await store.delete(KEY);
        writer = await stoppedBeforeCommit(FIRST_PUT, root, store, undefined, "after a renewal");
        const claimed = await headOf(root);

        expect(await sweeper.finish()).toMatch(/^stored /);
        expect(await headOf(root)).toEqual(claimed);
        const stored = await expectStores(writer, store, "after a renewal");
        expect(await dead.finish()).toMatch(ABANDONED);
        expect(await read(store)).toEqual(stored);
        await expectUsable(root, store, undefined);
      } catch (err) {
        throw new Error(`the sweeper stopped before its filesystem call ${sweeperAt}: ${(err as Error).message}`, {
          cause: err,
        });
      } finally {
        await Promise.all([dead.kill(), sweeper?.kill(), writer?.kill()]);
      }
    });
    expect(met).toBeGreaterThan(0);
  },
  LIMITED_IN_PLACE,
);

it.concurrent.each(["deleted and put again", "deleted"])(
  "refuses a first put a day old whose key was %s, whichever call after its renewal the sweep was stopped before",
  async (then) => {
    const stops = await inPlaces(2, () => stopsOfASweep(FIRST_PUT, renewed));
    let met = 0;
    await inLanes(stops, 2, async (sweeperAt) => {
      const { root, store } = await prepared("nothing");
      const dead = await stoppedBeforeCommit(FIRST_PUT, root, store, undefined);
      const claims = await firstClaimsOf(root);
      let sweeper: PausedProcess | undefined;
      try {
        await age(root);
        sweeper = await PausedProcess.stoppedAt(sweeperAt, program, sweepOf(root));
        // How many calls it takes to find the current version varies by one or two.
        if (!sweeper || !(await renewed(root))) return;
        met += 1;
        // Out of the head, a writer that has it open on Windows could still place it.
        expect(await firstClaimsOf(root)).toEqual(claims);
        await store.delete(KEY);
        const etag = then === "deleted" ? undefined : await put(store, "other");
        const left = etag === undefined ? undefined : { etag, text: "other" };

        expect(await dead.finish()).toMatch(ABANDONED);
        expect(await read(store)).toEqual(left);
        expect(await sweeper.finish()).toMatch(/^stored /);
        expect(await read(store)).toEqual(left);
        await expectUsable(root, store, undefined);
      } catch (err) {
        throw new Error(`the sweeper stopped before its filesystem call ${sweeperAt}: ${(err as Error).message}`, {
          cause: err,
        });
      } finally {
        await Promise.all([dead.kill(), sweeper?.kill()]);
      }
    });
    expect(met).toBeGreaterThan(0);
  },
  LIMITED_IN_PLACE,
);

it.concurrent(
  "keeps a file that is no blob when a put over it is killed before any call, until a put, a repair or a delete ends it",
  async () => {
    const { roots } = await inPlaces(1, () => rootsAtEveryCall({ before: "a file that is no blob", writer: "put" }));
    let withContent = 0;
    await inLanes(roots.entries(), 1, async ([index, root]) => {
      try {
        const store = await storeOn("copy", root);
        if ((await headOf(root)).includes("states")) {
          expect((await read(store))?.text).toBe("writer");
          return;
        }
        const failure = () => read(store).then(() => "read", (err: Error) => err.message);
        const before = await failure();
        expect(before).toMatch(/' is not a blob file — no header line/);
        if ((await contentIn(root)).length > 0) withContent += 1;
        await age(root);
        await sweep(root);
        expect(await failure()).toBe(before);
        expect(await readFile(base(root), "utf8")).toBe(DAMAGED);
        expect(await headOf(root)).not.toContain("states");

        for (const ending of ["put", "repair", "delete"] as const) {
          const ended = `${root}-${ending}`;
          await cp(root, ended, { recursive: true });
          const other = await storeOn("other", ended);
          let left: Seen | undefined;
          if (ending === "put") left = { etag: (await put(other, "next"))!, text: "next" };
          else if (ending === "delete") await other.delete(KEY);
          else {
            await writeFile(base(ended), `${HEADER}old`);
            const digest = createHash("sha256").update(`${HEADER}3`).digest("hex").slice(0, 32);
            left = { etag: `"v1-${digest}"`, text: "old" };
          }
          expect(await read(other)).toEqual(left);
          await age(ended);
          await sweep(ended);
          expect(await read(other)).toEqual(left);
          await expectSwept(ended, left);
        }
      } catch (err) {
        throw new Error(`the writer killed before its filesystem call ${index + 1}: ${(err as Error).message}`, {
          cause: err,
        });
      }
    });
    expect(withContent).toBeGreaterThan(0);
  },
  LIMITED_IN_PLACE,
);

it.concurrent.each(["killed", "stopped"])(
  "sweeps the content of a second put %s before its commit over a first one that was killed and swept",
  (end) =>
    inPlaces(1, async () => {
      const { root, store } = await prepared("nothing");
      await (await stoppedBeforeCommit(FIRST_PUT, root, store, undefined)).kill();
      await age(root);
      await sweep(root);
      expect(await readdir(statesOf(root))).toEqual([expect.stringMatching(/^none\./)]);

      const second = await stoppedBeforeCommit(FIRST_PUT, root, store, undefined, "second");
      try {
        if (end === "killed") await second.kill();
        await age(root);
        await sweep(root);
        await expectSwept(root, undefined);
        expect(await read(store)).toBeUndefined();
        if (end === "stopped") expect(await second.finish()).toMatch(ABANDONED);
        expect(await read(store)).toBeUndefined();
        await expectUsable(root, store, undefined);
      } finally {
        await second.kill();
      }
    }),
  LIMITED_IN_PLACE,
);

it.concurrent("leaves a blob that lies alone and is a day old as it is when another process sweeps", () =>
  inPlaces(1, async () => {
    const { root, store, old } = await prepared("a blob");
    await age(root);
    const sweeper = (await PausedProcess.stoppedAt(1, program, sweepOf(root)))!;
    try {
      expect(await sweeper.finish()).toMatch(/^stored /);
    } finally {
      await sweeper.kill();
    }
    expect(await read(store)).toEqual(old);
    await expectSwept(root, old);
  }),
  LIMITED_IN_PLACE,
);

/** What is asked of the sweeper: a put beside the writer's blob. */
const sweepOf = (root: string) => JSON.stringify({ root, key: keyBeside(), content: "swept" } satisfies WriterCall);

/** The call a writer of a case commits by, once one was stepped there. */
const commitsAt = new Map<string, number>();

/** A writer stepped until its claim is made and its next call is the rename that
 *  commits it. */
async function stoppedBeforeCommit(
  scenario: Case,
  root: string,
  store: Store,
  old: Seen | undefined,
  text = "writer",
): Promise<PausedProcess> {
  const initial = await contentIn(root);
  const claimed = async () => {
    const [version] = (await contentIn(root)).filter((each) => !initial.includes(each));
    if (version === undefined) return false;
    return (await headOf(root)).some((entry) => {
      const [parent, name] = entry.split(path.sep).slice(-2);
      return parent !== "states" && name?.startsWith(`${version}.`);
    });
  };
  const writing = `${scenario.writer} over ${scenario.before}: ${text}`;
  // Some calls short of it: a state listed first that is not current costs a look two more,
  // and a conditional put looks twice.
  let at = Math.max(1, (commitsAt.get(writing) ?? 1) - 8);
  const writer = (await PausedProcess.stoppedAt(at, program, callOf(scenario, root, old, text)))!;
  try {
    do {
      if (writer.before === "rename" && (await claimed()) && (await read(store))?.text !== text) {
        commitsAt.set(writing, at);
        return writer;
      }
      at += 1;
    } while (await writer.next());
    throw new Error("the writer was not met before the rename that commits it");
  } catch (err) {
    await writer.kill();
    throw err;
  }
}

/** The versions whose content is beside the key's blob. */
async function contentIn(root: string): Promise<string[]> {
  const names = await readdir(path.dirname(base(root))).catch(noneWhenMissing);
  return names.flatMap((name) => /\.([0-9a-f]{32})$/.exec(name)?.[1] ?? []);
}

function noneWhenMissing(err: NodeJS.ErrnoException): string[] {
  if (err.code !== "ENOENT") throw err;
  return [];
}

const sweeping = async (_root: string, store: Store) => (await store.head(keyBeside())).status === "found";

/** The calls a sweeper is stopped before from when `begun` holds: once its own put
 *  is done, its sweep's. */
async function stopsOfASweep(
  scenario: Case,
  begun: (root: string, store: Store) => Promise<boolean> = sweeping,
): Promise<number[]> {
  const { root, store, old } = await prepared(scenario.before);
  const writer = await stoppedBeforeCommit(scenario, root, store, old);
  let sweeper: PausedProcess | undefined;
  try {
    await age(root);
    sweeper = (await PausedProcess.stoppedAt(1, program, sweepOf(root)))!;
    const stops: number[] = [];
    let at = 1;
    do {
      if (await begun(root, store)) stops.push(at);
      at += 1;
    } while (await sweeper.next());
    return stops;
  } finally {
    await Promise.all([writer.kill(), sweeper?.kill()]);
  }
}

/** A key whose blob shares the first-level directory of `KEY`'s, so its put sweeps there. */
function keyBeside(): string {
  for (let i = 0; ; i++) {
    const digest = createHash("sha256").update(`beside-${i}`).digest("hex");
    if (digest.startsWith(hash.slice(0, 2)) && !digest.startsWith(hash.slice(0, 4))) return `beside-${i}`;
  }
}
