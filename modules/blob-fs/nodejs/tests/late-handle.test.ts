import { HOST_CLOCK, NOOP_LOGGER, type Clock, type ResourceContext } from "@telorun/sdk";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { create } from "../src/store-controller.js";
import { ToldProcess } from "./__fixtures__/told-process.js";

/**
 * Windows renames in two steps, opening a name and then renaming what it opened,
 * whatever has become of the name between. A process of another language stands
 * still between the two, with a claim, a state or a head open, while a store puts
 * and deletes; it then finishes by its handle.
 */

const KEY = "docs/a.txt";
const TIMEOUT_MS = 120_000;
const hash = createHash("sha256").update(KEY).digest("hex");
const [CLAIM, VERSION] = ["c".repeat(32), "d".repeat(32)];
const PLACED = "0";

/** A key whose blob shares the first-level directory of `KEY`'s, so its put sweeps there. */
const BESIDE = (() => {
  for (let i = 0; ; i++) {
    const digest = createHash("sha256").update(`beside-${i}`).digest("hex");
    if (digest.startsWith(hash.slice(0, 2)) && !digest.startsWith(hash.slice(0, 4))) return `beside-${i}`;
  }
})();

const storeOn = (root: string, clock: Clock = HOST_CLOCK) =>
  create({ metadata: { name: "store" }, root }, { clock, log: NOOP_LOGGER } as unknown as ResourceContext);

describe.skipIf(process.platform !== "win32")("a rename Windows has begun", () => {
  let root: string;
  let base: string;
  let store: Awaited<ReturnType<typeof storeOn>>;
  let late: ToldProcess | undefined;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "telo-blob-fs-late-"));
    base = path.join(root, hash.slice(0, 2), hash.slice(2, 4), hash.slice(4));
    store = await storeOn(root);
  });

  afterEach(async () => {
    await late?.end();
    late = undefined;
    await rm(root, { recursive: true, force: true });
  });

  /** Opens `entry` for a rename, in a process of its own. */
  async function begin(entry: string): Promise<ToldProcess> {
    const script = fileURLToPath(new URL("./__fixtures__/late-handle.ps1", import.meta.url));
    // Read as text rather than run as a file: a file is held to the machine's execution policy.
    const command = "& ([scriptblock]::Create([IO.File]::ReadAllText($env:TELO_LATE_SCRIPT)))";
    late = new ToldProcess(
      "the late process",
      path.join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
      { TELO_LATE_SCRIPT: script, TELO_LATE_ENTRY: path.toNamespacedPath(entry) },
    );
    expect(await late.hears("the late process opening its entry")).toBe("opened");
    return late;
  }

  const finish = (process: ToldProcess, target: string) => process.tell(`rename ${path.toNamespacedPath(target)}`);

  const encode = (text: string) => new TextEncoder().encode(text);

  async function put(text: string, ifMatch?: string, during?: () => Promise<void>): Promise<string | undefined> {
    async function* content() {
      yield encode(text);
      await during?.();
    }
    const outcome = await store.put(KEY, content(), { contentType: "text/plain", ifMatch });
    return outcome.status === "stored" ? outcome.etag : undefined;
  }

  async function read(): Promise<{ etag: string; text: string } | undefined> {
    const found = await store.get(KEY);
    if (found.status === "absent") return undefined;
    const chunks: Uint8Array[] = [];
    for await (const chunk of found.content) chunks.push(chunk);
    return { etag: found.etag, text: Buffer.concat(chunks).toString() };
  }

  /** The directory of the blob's one state. */
  async function currentState(): Promise<string> {
    const [name] = await readdir(path.join(`${base}.head`, "states"));
    return path.join(`${base}.head`, "states", name);
  }

  /** Everything a writer makes before its commit over `state`; answers its claim. */
  async function claimOn(state: string): Promise<string> {
    const next = `${VERSION}.${VERSION}`;
    await writeFile(`${base}.${VERSION}`, `{"v":1,"key":"${KEY}","contentType":"text/plain"}\nlate`);
    await mkdir(path.join(path.dirname(state), next));
    const claim = path.join(state, CLAIM);
    await mkdir(claim);
    await writeFile(path.join(claim, next), "");
    return claim;
  }

  /** Everything a writer makes before it commits a blob's first state; answers its claim. */
  async function firstClaim(): Promise<string> {
    const claim = path.join(`${base}.head`, CLAIM);
    const first = path.join(claim, `${VERSION}.${VERSION}`);
    await mkdir(first, { recursive: true });
    await writeFile(path.join(first, "committed"), "");
    await writeFile(`${base}.${VERSION}`, `{"v":1,"key":"${KEY}","contentType":"text/plain"}\nlate`);
    return claim;
  }

  it("is refused once a put made the blob's first state", async () => {
    const process = await begin(await firstClaim());

    const etag = await put("new");

    expect(await finish(process, path.join(`${base}.head`, "states"))).not.toBe(PLACED);
    expect(await read()).toEqual({ etag, text: "new" });
  }, TIMEOUT_MS);

  it("is refused after a sweep ended the first put it commits, whose claim holds the head until it is let go", async () => {
    const claim = await firstClaim();
    const content = `${base}.${VERSION}`;
    const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await utimes(content, dayAgo, dayAgo);
    const process = await begin(claim);

    const beside = (async function* () {
      yield encode("swept");
    })();
    await (await storeOn(root)).put(BESIDE, beside, { contentType: "text/plain" });
    expect(await readdir(path.dirname(base))).toEqual([path.basename(`${base}.head`)]);
    const claimed = path.join(`${VERSION}.${VERSION}`, "committed");
    expect(await readdir(claim, { recursive: true })).toContain(claimed);

    await expect(store.delete(KEY)).rejects.toMatchObject({ code: expect.stringMatching(/^(EPERM|EACCES|EBUSY)$/) });
    expect(await finish(process, path.join(`${base}.head`, "states"))).not.toBe(PLACED);
    expect(await read()).toBeUndefined();

    expect(await process.tell("close")).toBe("closed");
    await store.delete(KEY);
    expect(await readdir(path.dirname(base))).toEqual([]);
    const etag = await put("new");
    expect(await read()).toEqual({ etag, text: "new" });
  }, TIMEOUT_MS);

  it("is refused once a conditional put replaced the state it claims, which a later put retires", async () => {
    const old = await put("old");
    const state = await currentState();
    const process = await begin(await claimOn(state));

    const etag = await put("new", old);
    expect(etag).toEqual(expect.any(String));
    expect(await readdir(state)).toContain(CLAIM);

    expect(await finish(process, path.join(state, "next"))).not.toBe(PLACED);
    expect(await read()).toEqual({ etag, text: "new" });

    expect(await process.tell("close")).toBe("closed");
    const last = await put("last");
    expect(await readdir(path.dirname(state))).not.toContain(path.basename(state));
    expect(await read()).toEqual({ etag: last, text: "last" });
  }, TIMEOUT_MS);

  it("commits before a conditional put over the same state, which is refused", async () => {
    const old = await put("old");
    const state = await currentState();
    const process = await begin(await claimOn(state));

    const refused = await put("new", old, async () => {
      expect(await finish(process, path.join(state, "next"))).toBe(PLACED);
    });

    expect(refused).toBeUndefined();
    expect(await read()).toEqual({ etag: `"${VERSION}"`, text: "late" });
  }, TIMEOUT_MS);

  it.each(["head", "state"] as const)("of a %s that is dead moves nothing of the blob stored since", async (entry) => {
    await put("old");
    const process = await begin(entry === "head" ? `${base}.head` : await currentState());

    if (entry === "head") await store.delete(KEY);
    const etag = await put("new");

    // Whether a dead directory can still be moved is Windows' to say.
    await finish(process, path.join(root, ".trash", CLAIM));
    expect(await read()).toEqual({ etag, text: "new" });
    expect(await put("next", etag)).toEqual(expect.any(String));
  }, TIMEOUT_MS);

  it.each([
    { claim: "on a state", make: async () => claimOn(await currentState()) },
    { claim: "to be the first state", make: firstClaim },
  ])("holds up a delete until the claim $claim is let go", async ({ make }) => {
    await put("old");
    const process = await begin(await make());
    let waits = () => {};
    const waiting = new Promise<void>((resolve) => (waits = resolve));
    let letGo = () => {};
    const closed = new Promise<void>((resolve) => (letGo = resolve));
    // Its waits start once the claim is let go, so a slow runner spends none of its tries.
    const deleter = await storeOn(root, {
      now: () => HOST_CLOCK.now(),
      monotonicNow: () => HOST_CLOCK.monotonicNow(),
      schedule: (ms, fire, options) => {
        waits();
        let disarmed = false;
        let disarm: () => void = () => (disarmed = true);
        void closed.then(() => {
          if (!disarmed) disarm = HOST_CLOCK.schedule(ms, fire, options);
        });
        return () => disarm();
      },
    });

    const deleted = deleter.delete(KEY);
    await Promise.race([waiting, deleted.then(() => Promise.reject(new Error("the delete did not wait")))]);
    expect(await read()).toMatchObject({ text: "old" });
    expect(await process.tell("close")).toBe("closed");
    letGo();
    await deleted;

    expect(await read()).toBeUndefined();
  }, TIMEOUT_MS);
});
