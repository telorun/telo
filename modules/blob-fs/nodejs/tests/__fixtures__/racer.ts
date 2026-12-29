import { HOST_CLOCK, NOOP_LOGGER, type ResourceContext } from "@telorun/sdk";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { create } from "../../src/store-controller.js";

/** One thing a racer does when it is told to; it prints what came of it. */
export type RacerCall =
  /** Makes a claim named `name` in `state`, as `docs/store.md` has a writer make one. */
  | { claim: string; state: string }
  /** Renames that claim to the state's `next`. */
  | { place: string; state: string }
  | { put: string; key: string; ifMatch: string }
  /** Deletes `key`, after so many look-ups of it. */
  | { deleteAfter: number; key: string };

const root = process.argv[2];
const ctx = { clock: HOST_CLOCK, log: NOOP_LOGGER } as unknown as ResourceContext;
const store = await create({ metadata: { name: "racer" }, root }, ctx);

async function answer(call: RacerCall): Promise<string> {
  if ("claim" in call) {
    const claim = path.join(call.state, call.claim);
    await mkdir(claim);
    await writeFile(path.join(claim, call.claim), "");
    return "claimed";
  }
  if ("place" in call) {
    await rename(path.join(call.state, call.place), path.join(call.state, "next"));
    return "placed";
  }
  if ("put" in call) {
    async function* source(text: string) {
      yield new TextEncoder().encode(text);
    }
    const outcome = await store.put(call.key, source(call.put), { contentType: "text/plain", ifMatch: call.ifMatch });
    return outcome.status === "stored" ? `stored ${outcome.etag}` : outcome.status;
  }
  for (let i = 0; i < call.deleteAfter; i++) await store.head(call.key);
  await store.delete(call.key);
  return "deleted";
}

for await (const line of createInterface({ input: process.stdin })) {
  console.log(await answer(JSON.parse(line)).catch((err: Error) => err.message));
}
