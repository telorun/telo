import { HOST_CLOCK, NOOP_LOGGER, type ResourceContext } from "@telorun/sdk";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { create } from "../src/store-controller.js";
import { buildProgram } from "./__fixtures__/program.js";
import type { RacerCall } from "./__fixtures__/racer.js";
import { ToldProcess } from "./__fixtures__/told-process.js";

/**
 * The one guarantee of the filesystem the commit rests on, raced by processes
 * of their own: of two directories renamed to one free name, one takes it, and
 * the other is told so. Then the same race through the store, while a third
 * process deletes the blob.
 */

const TIMEOUT_MS = 300_000;
const ctx = { clock: HOST_CLOCK, log: NOOP_LOGGER } as unknown as ResourceContext;

let directory: string;
let racers: ToldProcess[];

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "telo-blob-fs-commit-race-"));
  const program = await buildProgram("racer", directory);
  racers = ["one", "two", "three"].map(
    (name) => new ToldProcess(`racer ${name}`, process.execPath, [program, path.join(directory, "root")]),
  );
}, TIMEOUT_MS);

afterAll(async () => {
  await Promise.all(racers.map((racer) => racer.end()));
  await rm(directory, { recursive: true, force: true });
}, TIMEOUT_MS);

const tell = (racer: number, call: RacerCall) => racers[racer].tell(JSON.stringify(call));

it("gives one name to exactly one of two claims placed at once", async () => {
  for (let round = 0; round < 1000; round++) {
    const state = path.join(directory, `state-${round}`);
    await mkdir(state);
    const claims = ["a", "b"];
    expect(await Promise.all(claims.map((claim, i) => tell(i, { claim, state })))).toEqual(["claimed", "claimed"]);

    // Told in turn first, so that neither has the head start.
    const order = round % 2 === 0 ? [0, 1] : [1, 0];
    const outcomes: string[] = [];
    await Promise.all(order.map(async (i) => (outcomes[i] = await tell(i, { place: claims[i], state }))));

    const placed = claims.filter((_, i) => outcomes[i] === "placed");
    expect(placed, `round ${round}: ${outcomes.join(" | ")}`).toHaveLength(1);
    expect(await readdir(path.join(state, "next"))).toEqual(placed);
  }
}, TIMEOUT_MS);

it("stores at most one of two conditional puts while a third process deletes the blob, and shows no refused one", async () => {
  const store = await create({ metadata: { name: "watching" }, root: path.join(directory, "root") }, ctx);
  async function* content(text: string) {
    yield new TextEncoder().encode(text);
  }
  for (let round = 0; round < 300; round++) {
    const key = `raced-${round % 3}`;
    const before = await store.put(key, content("before"), { contentType: "text/plain" });
    if (before.status !== "stored") throw new Error(`the put before round ${round} answered ${before.status}`);

    let racing = true;
    const seen = new Set<string>();
    const watch = async () => {
      while (racing) {
        const found = await store.head(key);
        if (found.status === "found") seen.add(found.etag);
      }
    };
    const race = Promise.all([
      tell(0, { put: "one", key, ifMatch: before.etag }),
      tell(1, { put: "two", key, ifMatch: before.etag }),
      // Later in each round of the cycle, to meet the puts at every step.
      tell(2, { deleteAfter: round % 20, key }),
    ]).finally(() => (racing = false));
    const [[one, two, deleted]] = await Promise.all([race, watch()]);

    const told = `round ${round}: ${one} | ${two} | ${deleted}`;
    const stored = [one, two].flatMap((outcome) => /^stored (".*")$/.exec(outcome)?.[1] ?? []);
    expect(stored.length, told).toBeLessThanOrEqual(1);
    expect([one, two].filter((outcome) => outcome === "preconditionFailed"), told).toHaveLength(2 - stored.length);
    expect(deleted, told).toBe("deleted");
    expect([before.etag, ...stored], told).toEqual(expect.arrayContaining([...seen]));
    // Whichever put was stored, the delete came after it: over an absent blob neither is.
    expect(await store.head(key), told).toEqual({ status: "absent" });
  }
}, TIMEOUT_MS);
