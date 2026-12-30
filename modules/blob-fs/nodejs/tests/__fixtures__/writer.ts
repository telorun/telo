import { HOST_CLOCK, NOOP_LOGGER, type ResourceContext } from "@telorun/sdk";
import { once } from "node:events";
import { create } from "../../src/store-controller.js";

/** One call on a store of its own, in a process of its own, made once it is told to go; prints
 *  that it is ready for that, then what came of it. */
export interface WriterCall {
  root: string;
  key: string;
  /** What to store; with neither this nor `head`, a delete. */
  content?: string;
  head?: true;
  ifMatch?: string;
}

const told = once(process.stdin, "data");
console.log("ready");
await told;
process.stdin.destroy();

const { root, key, content, head, ifMatch } = JSON.parse(process.argv[2]) as WriterCall;
const ctx = { clock: HOST_CLOCK, log: NOOP_LOGGER } as unknown as ResourceContext;
const store = await create({ metadata: { name: "writer" }, root }, ctx);

async function call(): Promise<string> {
  if (head) {
    const found = await store.head(key);
    return found.status === "found" ? `found ${found.etag}` : found.status;
  }
  if (content === undefined) {
    await store.delete(key);
    return "deleted";
  }
  async function* source() {
    yield new TextEncoder().encode(content);
  }
  const outcome = await store.put(key, source(), { contentType: "text/plain", ifMatch });
  return outcome.status === "stored" ? `stored ${outcome.etag}` : outcome.status;
}

console.log(await call().catch((err: Error) => err.message));
