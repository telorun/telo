import { InvokeError, markUnretryable } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { Store } from "../../tests/__fixtures__/memory-store/memory-store.js";
import { integrationNotFound, type ReceiverBinding } from "../src/receiver.js";
import { compileRoute } from "../src/routing.js";
import type { AlertingStore } from "../src/store-contract.js";
import { MAX_DELIVERY_ATTEMPTS, StoredManager } from "../src/stored-manager.js";
import type { AlertingEvent } from "../src/manager-contract.js";

const flags = { sendResolved: false, sendAcknowledged: false };

/** A receiver as the Receiver kind behaves: an undeclared integration is INTEGRATION_NOT_FOUND. */
function receiver(names: string[], delivered: string[]): ReceiverBinding {
  const integrations = new Map(names.map((name) => [name, flags]));
  return {
    name: "oncall",
    integrations,
    deliver: async (notification, integration) => {
      if (!integrations.has(integration)) throw integrationNotFound("oncall", integration);
      delivered.push(integration);
      return null;
    },
  };
}

/** A one-integration receiver whose every call is handed to `handle`, which may throw. */
function scripted(handle: (notification: Record<string, unknown>) => void, flags = { sendResolved: false, sendAcknowledged: false }): ReceiverBinding {
  return {
    name: "oncall",
    integrations: new Map([["page", flags]]),
    deliver: async (notification) => {
      handle(notification);
      return null;
    },
  };
}

const unknownOutcome = () => {
  throw Object.assign(new Error("the connection ended before the server answered"), { code: "ERR_MAIL_UNAVAILABLE" });
};

async function freshManager(binding: ReceiverBinding) {
  const store = (await Store.create({}, { zonesFor: () => [] })) as unknown as AlertingStore;
  const m = manager(store, binding);
  await m.postAlerts([{ labels: { alertname: "Down" } }], { now: 0 });
  await m.flushDueGroups("test", 10, 0);
  return { store, m };
}

async function logOf(m: StoredManager) {
  const log = await m.listNotifications({ limit: 10 }, { now: 0 });
  if ("status" in log) throw new Error("listing refused");
  return log.notifications;
}

/** The first instant after a claim taken at `at` has lapsed (the lease is 2 minutes). */
const AFTER_LAPSE = 121_000;

function manager(store: AlertingStore, binding: ReceiverBinding): StoredManager {
  const route = compileRoute({ receiver: binding, groupWait: 0 }, "route", {
    receiver: (v) => v as ReceiverBinding,
    escalation: () => { throw new Error("no escalation"); },
    window: () => { throw new Error("no windows"); },
  });
  return new StoredManager(store, { route, inhibitRules: [], resolveTimeoutMs: 300_000, externalUrl: null });
}

async function deliverAll(m: StoredManager, now: number): Promise<void> {
  for (const delivery of await m.claimDeliveries("test", 10, now)) {
    const { entry, outcome } = await m.attemptDelivery(delivery, {} as never);
    await m.settleDelivery(delivery, entry, outcome, { now });
  }
}

describe("StoredManager delivery", () => {
  it("addresses a queued delivery by integration name across configurations", async () => {
    const store = (await Store.create({}, { zonesFor: () => [] })) as unknown as AlertingStore;
    const first = manager(store, receiver(["page", "mail"], []));
    await first.postAlerts([{ labels: { alertname: "Down" } }], { now: 0 });
    expect(await first.flushDueGroups("test", 10, 0)).toBe(1);

    // The integrations reordered, and `mail` removed, before anything was delivered.
    const delivered: string[] = [];
    const later = manager(store, receiver(["sms", "page"], delivered));
    await deliverAll(later, 1);
    expect(delivered).toEqual(["page"]);

    const log = await later.listNotifications({ limit: 10 }, { now: 1 });
    if ("status" in log) throw new Error("listing refused");
    const byIntegration = Object.fromEntries(log.notifications.map((n) => [n.integration, n]));
    expect(byIntegration.page).toMatchObject({ state: "sent", attempts: 1 });
    // No later configuration can deliver it, so it fails at once rather than retrying.
    expect(byIntegration.mail).toMatchObject({ state: "failed", attempts: 1, lastError: { code: "INTEGRATION_NOT_FOUND" } });
    expect(await later.claimDeliveries("test", 10, 10_000_000)).toEqual([]);
  });

  it("hands a notification over at most 8 times, repeating a failure whose outcome is unknown", async () => {
    let calls = 0;
    const { m } = await freshManager(scripted(() => { calls++; unknownOutcome(); }));
    for (let step = 0; step < 20; step++) await deliverAll(m, 1 + step * 400_000);
    expect(calls).toBe(MAX_DELIVERY_ATTEMPTS);
    expect(await logOf(m)).toMatchObject([{ state: "failed", attempts: 8, lastError: { code: "ERR_MAIL_UNAVAILABLE" } }]);
  });

  it("fails a notification at once where the receiver's failure is one no further call changes", async () => {
    let calls = 0;
    const refused = new InvokeError("ERR_ADDRESS_REFUSED", "never sent to");
    markUnretryable(refused);
    const { m } = await freshManager(scripted(() => { calls++; throw refused; }));
    for (let step = 0; step < 3; step++) await deliverAll(m, 1 + step * 400_000);
    expect(calls).toBe(1);
    expect(await logOf(m)).toMatchObject([{ state: "failed", attempts: 1, lastError: { code: "ERR_ADDRESS_REFUSED" } }]);
  });

  it("stops after 8 claims that lapsed unsettled and fails the ninth without a call", async () => {
    let calls = 0;
    const { m } = await freshManager(scripted(() => { calls++; }));
    for (let claim = 0; claim < MAX_DELIVERY_ATTEMPTS; claim++) {
      const claimed = await m.claimDeliveries("test", 10, claim * AFTER_LAPSE);
      await m.attemptDelivery(claimed[0]!, {} as never);
    }
    expect(calls).toBe(8);
    await deliverAll(m, 8 * AFTER_LAPSE);
    expect(calls).toBe(8);
    expect(await logOf(m)).toMatchObject([{ state: "failed", attempts: 8, lastError: { code: "ERR_DELIVERY_LEASE_EXPIRED" } }]);
    expect(await m.claimDeliveries("test", 10, 9 * AFTER_LAPSE)).toEqual([]);
  });

  it("counts a notification whose NotificationSent handler always fails at most 8 times", async () => {
    let calls = 0;
    const { m } = await freshManager(scripted(() => { calls++; }));
    const announce = async (event: AlertingEvent) => {
      if (event.type === "notificationSent") throw new Error("handler failed");
    };
    for (let claim = 0; claim <= MAX_DELIVERY_ATTEMPTS + 1; claim++) {
      const now = claim * AFTER_LAPSE;
      for (const delivery of await m.claimDeliveries("test", 10, now)) {
        const { entry, outcome } = await m.attemptDelivery(delivery, {} as never);
        await m.settleDelivery(delivery, entry, outcome, { now, announce }).catch(() => undefined);
      }
    }
    expect(calls).toBe(8);
    expect(await logOf(m)).toMatchObject([{ state: "failed", attempts: 8, lastError: { code: "ERR_DELIVERY_LEASE_EXPIRED" } }]);
  });

  it("hands every attempt of a notification its own id, the one the log lists", async () => {
    const seen: Record<string, string[]> = { page: [], mail: [] };
    let failures = 2;
    const integrations = new Map([["page", flags], ["mail", flags]]);
    const binding: ReceiverBinding = {
      name: "oncall",
      integrations,
      deliver: async (notification, integration) => {
        seen[integration]!.push(notification.id as string);
        if (integration === "page" && failures-- > 0) unknownOutcome();
        return null;
      },
    };
    const { m } = await freshManager(binding);
    for (let step = 0; step < 4; step++) await deliverAll(m, 1 + step * 10_000);
    const listed = Object.fromEntries((await logOf(m)).map((n) => [n.integration, n.id]));
    expect(seen).toEqual({ page: [listed.page, listed.page, listed.page], mail: [listed.mail] });
    expect(listed.page).not.toBe(listed.mail);
  });

  it("hands a log entry written before notifications carried an id its own id", async () => {
    const store = (await Store.create({}, { zonesFor: () => [] })) as unknown as AlertingStore;
    const seen: unknown[] = [];
    const m = manager(store, scripted((notification) => seen.push(notification.id)));
    const payload = { status: "firing", receiver: "oncall", groupLabels: {}, commonLabels: {}, commonAnnotations: {}, externalUrl: null, alerts: [] };
    await store.transaction(undefined, async (tx) => {
      await tx.putNotifications([{ id: "ntf_old", group: "agr_old", receiver: "oncall", integration: "page", status: "firing", payload, state: "pending", attempts: 0, lastError: null, createdAt: 0, updatedAt: 0, sentAt: null }]);
      await tx.enqueueDeliveries([{ id: "ntf_old", orderingKey: "agr_old/oncall/page", enqueuedAt: 0, visibleAt: 0 }]);
    });
    await deliverAll(m, 1);
    expect(seen).toEqual(["ntf_old"]);
  });

  it("holds the resolved notification back until the repeated firing one is settled", async () => {
    const told: string[] = [];
    let failures = 1;
    const { m } = await freshManager(
      scripted((notification) => {
        if (failures-- > 0) unknownOutcome();
        told.push(notification.status as string);
      }, { sendResolved: true, sendAcknowledged: false }),
    );
    await deliverAll(m, 0);
    await m.postAlerts([{ labels: { alertname: "Down" }, endsAt: 1000 }], { now: 1000 });
    expect(await m.flushDueGroups("test", 10, 301_000)).toBe(1);
    expect((await logOf(m)).map((n) => n.status).sort()).toEqual(["firing", "resolved"]);
    expect(told).toEqual([]);
    await deliverAll(m, 301_000);
    expect(told).toEqual(["firing"]);
    await deliverAll(m, 301_001);
    expect(told).toEqual(["firing", "resolved"]);
  });
});
