import { InvokeError, integerInput, resolveInvocableDispatcher, timestampMillis, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { instantMs, timestampOf } from "./instants.js";
import {
  ACKNOWLEDGEMENT_UNSUPPORTED,
  ALERT_NOT_FOUND,
  hasNotificationLog,
  isAlertingManager,
  SILENCE_INVALID,
  SILENCE_NOT_FOUND,
  type AcknowledgementOutcome,
  type AcknowledgementRequest,
  type AlertingEvent,
  type AlertingManager,
  type AlertView,
  type ManagerSession,
  type NotificationLog,
} from "./manager-contract.js";
import type { Actor, Matcher } from "./store-contract.js";

type Emit = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

interface OperationManifest {
  kind: string;
  metadata: { name: string };
  manager: unknown;
  [slot: string]: unknown;
}

const INSTANT_FIELDS = new Set(["startsAt", "endsAt", "at"]);

/** An event's payload as its schema types it: every instant a timestamp. */
export function eventInputs(event: AlertingEvent): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(event.payload)) out[key] = INSTANT_FIELDS.has(key) && typeof value === "number" ? timestampOf(value) : value;
  return out;
}

/** The emitters a kind holds, one per event slot it declares. */
export function emitters(resource: OperationManifest, ctx: ResourceContext, describe: string, slots: readonly AlertingEvent["type"][]) {
  const emit = new Map<string, Emit>();
  for (const slot of slots) emit.set(slot, resolveInvocableDispatcher(resource[slot], ctx, () => `${describe}: '${slot}'`));
  return (zoneCtx: InvokeContext) => async (event: AlertingEvent) => {
    const target = emit.get(event.type);
    if (!target) throw new Error(`${describe} holds no emitter for '${event.type}'`);
    await target(eventInputs(event), zoneCtx);
  };
}

function managerOf(resource: OperationManifest, ctx: ResourceContext, describe: string): AlertingManager {
  return ctx.resolveRef(resource.manager, isAlertingManager, () => `${describe}: 'manager'`, "Alerting.Manager");
}

function nowOf(ctx: ResourceContext): number {
  return timestampMillis(ctx.now());
}

function alertOut(view: AlertView): Record<string, unknown> {
  return {
    ...view,
    startsAt: timestampOf(view.startsAt),
    endsAt: timestampOf(view.endsAt),
    updatedAt: timestampOf(view.updatedAt),
    status: {
      ...view.status,
      acknowledged: view.status.acknowledged ? { ...view.status.acknowledged, at: timestampOf(view.status.acknowledged.at) } : null,
    },
  };
}

function ackOutcome(outcome: AcknowledgementOutcome, request: AcknowledgementRequest): string[] {
  if (outcome.status === "notFound") throw new InvokeError(ALERT_NOT_FOUND, `no firing alert has the id '${request.alert}'`, { alert: request.alert });
  if (outcome.status === "unsupported") throw new InvokeError(ACKNOWLEDGEMENT_UNSUPPORTED, "the manager cannot acknowledge alerts");
  return outcome.alerts;
}

function ackRequest(inputs: Record<string, unknown>): AcknowledgementRequest {
  return {
    ...(typeof inputs.alert === "string" ? { alert: inputs.alert } : {}),
    ...(Array.isArray(inputs.matchers) ? { matchers: inputs.matchers as Matcher[] } : {}),
    actor: inputs.actor as Actor,
    ...(typeof inputs.comment === "string" ? { comment: inputs.comment } : {}),
  };
}

/**
 * The controller of an operation kind: `run` answers the call over the manager. An
 * announcing kind opens the zone of its first event slot around the change, so each
 * handler runs in the change's transaction with the zone's context.
 */
function operation(
  slots: readonly AlertingEvent["type"][],
  run: (manager: AlertingManager, inputs: Record<string, unknown>, session: ManagerSession) => Promise<unknown>,
) {
  return {
    async create(resource: OperationManifest, ctx: ResourceContext): Promise<ResourceInstance & { invoke(inputs: Record<string, unknown>, invokeCtx: InvokeContext): Promise<unknown> }> {
      const describe = `${resource.kind} "${resource.metadata.name}"`;
      const manager = managerOf(resource, ctx, describe);
      const announce = slots.length > 0 ? emitters(resource, ctx, describe, slots) : undefined;
      return {
        async invoke(inputs: Record<string, unknown>, invokeCtx: InvokeContext) {
          if (!announce) return run(manager, inputs ?? {}, { now: nowOf(ctx), ctx: invokeCtx });
          return ctx.withZone(
            slots[0]!,
            (zoneCtx, zone) => run(manager, inputs ?? {}, { now: nowOf(ctx), ctx: zoneCtx, zone, announce: announce(zoneCtx) }),
            invokeCtx,
          );
        },
        snapshot: () => ({}),
      };
    },
  };
}

export const AlertPoster = operation(["alertFired", "alertResolved"], async (manager, inputs, session) => {
  const alerts = ((inputs.alerts as Record<string, unknown>[] | undefined) ?? []).map((a) => ({
    labels: a.labels as Record<string, string>,
    ...(a.annotations ? { annotations: a.annotations as Record<string, string> } : {}),
    ...(a.startsAt !== undefined ? { startsAt: instantMs(a.startsAt) } : {}),
    ...(a.endsAt !== undefined ? { endsAt: instantMs(a.endsAt) } : {}),
    ...(typeof a.generatorURL === "string" ? { generatorURL: a.generatorURL } : {}),
  }));
  return { alerts: await manager.postAlerts(alerts, session) };
});

export const ListAlerts = operation([], async (manager, inputs, session) => {
  const views = await manager.listAlerts(
    {
      filter: (inputs.filter as Matcher[] | undefined) ?? [],
      active: (inputs.active as boolean | undefined) ?? true,
      silenced: (inputs.silenced as boolean | undefined) ?? true,
      inhibited: (inputs.inhibited as boolean | undefined) ?? true,
      resolved: (inputs.resolved as boolean | undefined) ?? false,
      ...(typeof inputs.receiver === "string" ? { receiver: inputs.receiver } : {}),
    },
    session,
  );
  return { alerts: views.map(alertOut) };
});

export const ListAlertGroups = operation([], async (manager, inputs, session) => {
  const groups = await manager.listAlertGroups(
    { filter: (inputs.filter as Matcher[] | undefined) ?? [], ...(typeof inputs.receiver === "string" ? { receiver: inputs.receiver } : {}) },
    session,
  );
  return { groups: groups.map((g) => ({ ...g, alerts: g.alerts.map(alertOut) })) };
});

export const SilenceCreator = operation(["silenceCreated"], async (manager, inputs, session) => {
  const outcome = await manager.createSilence(
    {
      matchers: inputs.matchers as Matcher[],
      ...(inputs.startsAt !== undefined ? { startsAt: instantMs(inputs.startsAt) } : {}),
      endsAt: instantMs(inputs.endsAt)!,
      createdBy: inputs.createdBy as string,
      comment: inputs.comment as string,
    },
    session,
  );
  if (outcome.status === "invalid") throw new InvokeError(SILENCE_INVALID, `the silence cannot be created: ${outcome.reason}`, { reason: outcome.reason });
  return { id: outcome.id };
});

export const SilenceExpirer = operation(["silenceExpired"], async (manager, inputs, session) => {
  const id = inputs.id as string;
  const outcome = await manager.expireSilence(id, session);
  if (outcome.status === "notFound") throw new InvokeError(SILENCE_NOT_FOUND, `no active or pending silence has the id '${id}'`, { silence: id });
  return {};
});

export const ListSilences = operation([], async (manager, inputs, session) => {
  const silences = await manager.listSilences({ filter: (inputs.filter as Matcher[] | undefined) ?? [] }, session);
  return {
    silences: silences.map((s) => ({ ...s, startsAt: timestampOf(s.startsAt), endsAt: timestampOf(s.endsAt), updatedAt: timestampOf(s.updatedAt) })),
  };
});

export const Acknowledger = operation(["alertAcknowledged"], async (manager, inputs, session) => {
  const request = ackRequest(inputs);
  return { acknowledged: ackOutcome(await manager.acknowledge(request, session), request) };
});

export const Unacknowledge = operation([], async (manager, inputs, session) => {
  const request = ackRequest(inputs);
  return { unacknowledged: ackOutcome(await manager.unacknowledge(request, session), request) };
});

export const ListNotifications = operation([], async (manager, inputs, session) => {
  const log = manager as AlertingManager & NotificationLog;
  if (!hasNotificationLog(log)) throw new Error("Alerting.ListNotifications: the manager keeps no notification log");
  const page = await log.listNotifications(
    {
      ...(typeof inputs.group === "string" ? { group: inputs.group } : {}),
      ...(typeof inputs.receiver === "string" ? { receiver: inputs.receiver } : {}),
      limit: integerInput(inputs.limit) ?? 100,
      ...(typeof inputs.cursor === "string" ? { cursor: inputs.cursor } : {}),
    },
    session,
  );
  if ("status" in page) throw new InvokeError("ERR_INPUT_INVALID", "the cursor was not issued by this listing", null, { inputPointer: "/cursor" });
  return {
    notifications: page.notifications.map((n) => ({
      ...n,
      createdAt: timestampOf(n.createdAt),
      updatedAt: timestampOf(n.updatedAt),
      sentAt: n.sentAt === null ? null : timestampOf(n.sentAt),
    })),
    ...(page.next !== undefined ? { next: page.next } : {}),
  };
});
