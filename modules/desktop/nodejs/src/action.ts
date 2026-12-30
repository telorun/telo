import {
  outcomeOf,
  resolveInvocableDispatcher,
  SEVERITY,
  type ResourceContext,
  type SpanOutcome,
} from "@telorun/sdk";

export interface Action {
  invoke: unknown;
  inputs?: Record<string, unknown>;
}

const MESSAGES: Record<SpanOutcome, string> = {
  ok: "Action completed",
  rejected: "Action failed",
  failed: "Action failed",
  cancelled: "Action cancelled",
  parked: "Action parked",
};

/**
 * Dispatches an action as an inbound trigger, one unit of work each: its record is
 * `desktop.action`, and a failure is `error` there while the caller carries on.
 */
export async function runAction(
  ctx: ResourceContext,
  action: Action,
  trigger: { ref: { kind: string; name: string }; describe: string },
): Promise<void> {
  const { ref, describe } = trigger;
  const unit = await ctx.openUnit({ ref, label: describe, attributes: { "desktop.action": describe } });
  let outcome: SpanOutcome = "ok";
  let failure: unknown;
  try {
    const inputs = (ctx.expandValue(action.inputs ?? {}, {}) ?? {}) as Record<string, unknown>;
    const dispatch = resolveInvocableDispatcher(action.invoke, ctx, () => describe);
    await dispatch(inputs, unit.context);
  } catch (err) {
    outcome = outcomeOf(err);
    failure = err;
  }
  await unit.settle(outcome, {
    error: failure,
    completionRecord: {
      severity: outcome === "rejected" || outcome === "failed" ? SEVERITY.error : SEVERITY.debug,
      message: MESSAGES[outcome],
      eventName: "desktop.action",
    },
  });
}
