import { describe, expect, it } from "vitest";
import { Store } from "../../tests/__fixtures__/memory-store/memory-store.js";
import { integrationNotFound, type ReceiverBinding } from "../src/receiver.js";
import { compileRoute } from "../src/routing.js";
import type { AlertingStore } from "../src/store-contract.js";
import { StoredManager } from "../src/stored-manager.js";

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
});
