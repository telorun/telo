import type { ReceiverBinding } from "./receiver.js";
import { routeMuted, type RouteNode } from "./routing.js";
import type { StoredAlert } from "./store-contract.js";

/** What a group remembers between flushes, kept in `StoredGroup.state`. */
export interface GroupPacing {
  /** Per `<receiver>#<integration>`: what it was last told, and when. */
  notified: Record<string, { firing: string[]; acknowledged: string[]; at: number }>;
  /** Receivers the route's escalation has reached, in order. */
  reached: string[];
  /** The running escalation; null when none runs. */
  escalation: { round: number; roundStart: number; nextStep: number } | null;
}

export function pacingOf(state: Record<string, unknown>): GroupPacing {
  return {
    notified: (state.notified as GroupPacing["notified"] | undefined) ?? {},
    reached: (state.reached as string[] | undefined) ?? [],
    escalation: (state.escalation as GroupPacing["escalation"] | undefined) ?? null,
  };
}

export interface PlannedNotification {
  receiver: ReceiverBinding;
  integration: string;
  status: "firing" | "resolved" | "acknowledged";
  alerts: StoredAlert[];
}

export interface FlushPlan {
  notifications: PlannedNotification[];
  pacing: GroupPacing;
  /** Resolved alerts that leave the group with this flush. */
  departing: StoredAlert[];
  dueAt: number;
  muted: boolean;
}

interface Target {
  receiver: ReceiverBinding;
  /** The route's own receiver: told of new alerts and again every `repeatInterval`. */
  routed: boolean;
  /** Told now by an escalation step, whatever it was told before. */
  forced: boolean;
}

/**
 * One flush of a group at `now`, as alert managers pace it. The route's receiver is
 * told, per integration, when an alert starts firing that it was not told about,
 * when one it was told about resolves (if the integration sends resolved), when one
 * it was told about is acknowledged (if it sends acknowledged), and again every
 * `repeatInterval` while an unacknowledged alert fires.
 *
 * The route's escalation starts with the flush that tells the receiver of a firing,
 * unacknowledged alert while none runs: each step's receivers are told once its
 * `after` has passed since then, and after the last step the steps run `repeat`
 * more times, each round starting `repeatInterval` after the previous one. It stops
 * at the first flush with no firing, unacknowledged alert. A receiver an escalation
 * reached is afterwards told only of resolutions and acknowledgements its
 * integrations ask for.
 *
 * A route muted at `now` tells nobody and keeps every alert for the next flush.
 * `suppressed` holds the fingerprints of silenced or inhibited alerts, which are
 * told about as if they did not fire.
 */
export function planFlush(
  route: RouteNode,
  alerts: readonly StoredAlert[],
  suppressed: ReadonlySet<string>,
  previous: GroupPacing,
  now: number,
): FlushPlan {
  const pacing: GroupPacing = {
    notified: { ...previous.notified },
    reached: [...previous.reached],
    escalation: previous.escalation ? { ...previous.escalation } : null,
  };
  if (routeMuted(route, now)) {
    return { notifications: [], pacing, departing: [], dueAt: now + route.groupIntervalMs, muted: true };
  }
  const firing = alerts.filter((a) => a.resolvedAt === null && !suppressed.has(a.fingerprint));
  const unacknowledged = firing.filter((a) => a.acknowledgement === null);
  const resolved = alerts.filter((a) => a.resolvedAt !== null);
  const firingPrints = firing.map((a) => a.fingerprint);
  const acknowledgedPrints = firing.filter((a) => a.acknowledgement !== null).map((a) => a.fingerprint);
  const resolvedPrints = new Set(resolved.map((a) => a.fingerprint));
  const status = unacknowledged.length > 0 ? "firing" : firing.length > 0 ? "acknowledged" : "resolved";
  const notifications: PlannedNotification[] = [];

  const tell = (target: Target): boolean => {
    let toldFiring = false;
    for (const [integration, flags] of target.receiver.integrations) {
      const key = `${target.receiver.name}#${integration}`;
      const told = pacing.notified[key] ?? { firing: [], acknowledged: [], at: 0 };
      const known = new Set(told.firing);
      const newlyFiring = target.routed && firing.some((a) => !known.has(a.fingerprint));
      const resolvedTold = flags.sendResolved ? resolved.filter((a) => known.has(a.fingerprint)) : [];
      const newlyAcknowledged = flags.sendAcknowledged && acknowledgedPrints.some((p) => known.has(p) && !told.acknowledged.includes(p));
      const repeatDue = target.routed && unacknowledged.length > 0 && told.at > 0 && now - told.at >= route.repeatIntervalMs;
      const included = [...firing, ...resolvedTold];
      const send = included.length > 0 && (target.forced || newlyFiring || resolvedTold.length > 0 || newlyAcknowledged || repeatDue);
      if (send) {
        notifications.push({ receiver: target.receiver, integration, status, alerts: included });
        pacing.notified[key] = { firing: firingPrints, acknowledged: acknowledgedPrints, at: now };
        if (status === "firing") toldFiring = true;
      } else {
        pacing.notified[key] = {
          firing: told.firing.filter((p) => !resolvedPrints.has(p)),
          acknowledged: told.acknowledged.filter((p) => firingPrints.includes(p)),
          at: told.at,
        };
      }
    }
    return toldFiring;
  };

  const escalation = route.escalation;
  if (unacknowledged.length === 0) pacing.escalation = null;
  const forced = new Set<string>();
  const stepsDue = (): void => {
    const running = pacing.escalation;
    if (!escalation || !running) return;
    const steps = escalation.steps;
    while (running.nextStep < steps.length && running.roundStart + steps[running.nextStep]!.afterMs <= now) {
      for (const receiver of steps[running.nextStep]!.receivers) {
        if (!pacing.reached.includes(receiver.name)) pacing.reached.push(receiver.name);
        forced.add(receiver.name);
      }
      running.nextStep++;
      if (running.nextStep === steps.length && running.round < escalation.repeat) {
        running.round++;
        running.roundStart += route.repeatIntervalMs;
        running.nextStep = 0;
      }
    }
  };

  // The route's receiver first, since telling it may start the escalation.
  stepsDue();
  const routedForced = forced.has(route.receiver.name);
  const started = tell({ receiver: route.receiver, routed: true, forced: routedForced });
  if (escalation && started && !pacing.escalation && unacknowledged.length > 0) {
    pacing.escalation = { round: 0, roundStart: now, nextStep: 0 };
    stepsDue();
  }
  const byName = new Map((escalation?.steps ?? []).flatMap((step) => step.receivers.map((r) => [r.name, r] as const)));
  for (const name of pacing.reached) {
    const receiver = byName.get(name);
    if (!receiver || name === route.receiver.name) continue;
    tell({ receiver, routed: false, forced: forced.has(name) });
  }

  const running = pacing.escalation;
  const nextStepAt = escalation && running && running.nextStep < escalation.steps.length ? running.roundStart + escalation.steps[running.nextStep]!.afterMs : undefined;
  const regularDue = now + route.groupIntervalMs;
  return {
    notifications,
    pacing,
    departing: resolved,
    dueAt: nextStepAt !== undefined ? Math.min(regularDue, Math.max(nextStepAt, now)) : regularDue,
    muted: false,
  };
}

/** The labels every alert shares with one value, or every annotation. */
export function commonEntries(maps: readonly Record<string, string>[]): Record<string, string> {
  if (maps.length === 0) return {};
  const out: Record<string, string> = { ...maps[0] };
  for (const map of maps.slice(1)) {
    for (const key of Object.keys(out)) if (map[key] !== out[key]) delete out[key];
  }
  return out;
}
