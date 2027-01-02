import { MemoryInvitationStoreController, StoredInvitations } from "@telorun/identity";
import { celTimestampFromMillis, ManualClock, type CelTimestamp, type ResourceContext } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { ExclusiveTurns } from "../src/exclusive-turns.js";
import { Invitations } from "../src/invitations.js";
import { store as memoryKvStore } from "../../../kv-store-memory/nodejs/src/store.js";

const clock = new ManualClock(Date.parse("2026-03-01T09:00:00Z"));
const now = () => celTimestampFromMillis(clock.now()) as CelTimestamp;
const ctx = { clock, now } as unknown as ResourceContext;
const turnsOf = async (realm: string) =>
  new ExclusiveTurns(await memoryKvStore.create({ metadata: { name: "records" } }, ctx), realm, `Accounts.Realm '${realm}'`, ctx, () => clock.now());

// Reached past the module's kinds: two realms sharing one store is not a manifest to rely on.
describe("an invitation's link", () => {
  it("is unknown to another realm reading the same store", async () => {
    const store = new StoredInvitations(await MemoryInvitationStoreController.create(), "the test");
    const realmOf = async (name: string) =>
      new Invitations(store, name, "https://desk.example", 60_000, await turnsOf(name), now);
    const desk = await realmOf("desk");
    const { url } = await desk.save({ email: "ada@acme.example", name: null, by: { issuer: null, subject: "root" } });
    const secret = url.slice(url.lastIndexOf("/") + 1);

    expect(await (await realmOf("shop")).opened(secret)).toBeNull();
    expect((await desk.opened(secret))?.email).toBe("ada@acme.example");
  });
});

// Reached directly: a turn held for a minute cannot be arranged through an operation.
describe("a turn somebody else holds", () => {
  it("is given up after a minute, naming nothing of what it is held for", async () => {
    const turns = await turnsOf("desk");
    let release = () => {};
    let renew = async () => false;
    const holding = turns.take("invitation/ada-digest", (stillOurs) => {
      renew = stillOurs;
      return new Promise<void>((resolve) => (release = resolve));
    });

    let outcome: unknown;
    const waiting = turns.take("invitation/ada-digest", async () => null).catch((error: unknown) => (outcome = error));
    while (outcome === undefined) {
      await new Promise((resolve) => setImmediate(resolve));
      clock.advance(100);
      // Renewed all along, as work still running does, so the claim does not lapse under it.
      await renew();
    }
    await waiting;
    release();
    await holding;

    expect(outcome).toMatchObject({
      code: "ERR_ONE_TIME_CONTENDED",
      message: "Accounts.Realm 'desk': another call held the same turn for 60 seconds. Repeat the call.",
    });
  });
});
