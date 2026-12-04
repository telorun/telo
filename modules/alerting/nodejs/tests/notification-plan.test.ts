import { describe, expect, it } from "vitest";
import { pacingOf, planFlush, type GroupPacing } from "../src/notification-plan.js";
import type { EscalationPolicyInstance, IntegrationFlags, ReceiverBinding } from "../src/receiver.js";
import { compileRoute } from "../src/routing.js";
import type { StoredAlert } from "../src/store-contract.js";

function receiver(name: string, flags: Partial<IntegrationFlags> = {}): ReceiverBinding {
  const integration = { sendResolved: false, sendAcknowledged: false, ...flags };
  return { name, integrations: new Map([["page", integration]]), deliver: async () => null };
}

function alert(id: string, change: Partial<StoredAlert> = {}): StoredAlert {
  return {
    id,
    fingerprint: id,
    labels: { alertname: id },
    annotations: {},
    generatorURL: "",
    startsAt: 0,
    endsAt: 1e12,
    updatedAt: 0,
    resolvedAt: null,
    acknowledgement: null,
    groups: [],
    ...change,
  };
}

const acknowledged = { actor: { kind: "user" as const, id: "ada" }, comment: null, at: 0 };

function route(main: ReceiverBinding, escalation?: EscalationPolicyInstance) {
  return compileRoute(
    { receiver: main, escalation, groupInterval: 100, repeatInterval: 1000 },
    "route",
    { receiver: (v) => v as ReceiverBinding, escalation: (v) => v as EscalationPolicyInstance, window: () => { throw new Error("no windows"); } },
  );
}

const sent = (plan: ReturnType<typeof planFlush>) => plan.notifications.map((n) => `${n.receiver.name}:${n.status}:${n.alerts.map((a) => a.id).join(",")}`);

describe("planFlush", () => {
  it("tells of an acknowledgement and a resolution only to an integration that asks", () => {
    const quiet = route(receiver("oncall"));
    const told = planFlush(quiet, [alert("a")], new Set(), pacingOf({}), 0);
    expect(sent(told)).toEqual(["oncall:firing:a"]);
    expect(sent(planFlush(quiet, [alert("a", { acknowledgement: acknowledged })], new Set(), told.pacing, 100))).toEqual([]);
    expect(sent(planFlush(quiet, [alert("a", { resolvedAt: 100 })], new Set(), told.pacing, 100))).toEqual([]);

    const chatty = route(receiver("oncall", { sendResolved: true, sendAcknowledged: true }));
    const first = planFlush(chatty, [alert("a")], new Set(), pacingOf({}), 0);
    expect(sent(planFlush(chatty, [alert("a", { acknowledgement: acknowledged })], new Set(), first.pacing, 100))).toEqual(["oncall:acknowledged:a"]);
    expect(sent(planFlush(chatty, [alert("a", { resolvedAt: 100 })], new Set(), first.pacing, 100))).toEqual(["oncall:resolved:a"]);
  });

  it("never tells a resolution of an alert the integration was not told of", () => {
    const chatty = route(receiver("oncall", { sendResolved: true }));
    expect(sent(planFlush(chatty, [alert("a", { resolvedAt: 0 })], new Set(), pacingOf({}), 0))).toEqual([]);
  });

  it("treats a suppressed alert as not firing", () => {
    const r = route(receiver("oncall"));
    expect(sent(planFlush(r, [alert("a"), alert("b")], new Set(["b"]), pacingOf({}), 0))).toEqual(["oncall:firing:a"]);
  });

  it("restarts a stopped escalation with the next notification of a firing alert", () => {
    const lead = receiver("lead");
    const policy: EscalationPolicyInstance = { escalationPolicy: true, name: "ladder", steps: [{ afterMs: 500, receivers: [lead] }], repeat: 0 };
    const r = route(receiver("oncall"), policy);
    const started = planFlush(r, [alert("a")], new Set(), pacingOf({}), 0);
    expect(started.pacing.escalation).toEqual({ round: 0, roundStart: 0, nextStep: 0 });
    expect(started.dueAt).toBe(100);
    const stopped = planFlush(r, [alert("a", { acknowledgement: acknowledged })], new Set(), started.pacing, 100);
    expect(stopped.pacing.escalation).toBeNull();
    const restarted = planFlush(r, [alert("a", { acknowledgement: acknowledged }), alert("b")], new Set(), stopped.pacing, 200);
    expect(restarted.pacing.escalation).toEqual({ round: 0, roundStart: 200, nextStep: 0 });
    const escalated = planFlush(r, [alert("a", { acknowledgement: acknowledged }), alert("b")], new Set(), restarted.pacing, 700);
    expect(sent(escalated)).toEqual(["lead:firing:a,b"]);
  });

  it("tells each step once its after has passed, runs the steps once more per repeat a repeatInterval later, then stops", () => {
    const lead = receiver("lead");
    const director = receiver("director");
    const policy: EscalationPolicyInstance = {
      escalationPolicy: true,
      name: "ladder",
      steps: [{ afterMs: 600, receivers: [lead] }, { afterMs: 1200, receivers: [director] }],
      repeat: 1,
    };
    const r = route(receiver("oncall"), policy);
    let pacing = pacingOf({});
    const told: string[] = [];
    for (let now = 0; now <= 4000; now += 100) {
      const plan = planFlush(r, [alert("a")], new Set(), pacing, now);
      for (const line of sent(plan)) if (!line.startsWith("oncall:")) told.push(`${now} ${line}`);
      pacing = plan.pacing;
    }
    // Rounds start at 0 and 1000 (the route's repeatInterval).
    expect(told).toEqual(["600 lead:firing:a", "1200 director:firing:a", "1600 lead:firing:a", "2200 director:firing:a"]);
  });

  it("keeps everything for the next flush while muted", () => {
    const r = route(receiver("oncall"));
    r.muteTimeIntervals = [{ timeWindow: true, contains: () => true }];
    const previous: GroupPacing = pacingOf({});
    const plan = planFlush(r, [alert("a"), alert("b", { resolvedAt: 0 })], new Set(), previous, 0);
    expect(plan).toMatchObject({ notifications: [], departing: [], muted: true, dueAt: 100 });
  });
});
