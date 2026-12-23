import { getRefIdentity, InvokeError, isKindRef, resolveInvocableDispatcher, RuntimeError, type InvokeContext, type KindRef, type ResourceContext } from "@telorun/sdk";

/** What an integration says about which notifications it wants. */
export interface IntegrationFlags {
  sendResolved: boolean;
  sendAcknowledged: boolean;
}

/**
 * A receiver a route or an escalation step names, as the manager uses it: its name,
 * its integrations' names and planning flags read from its declaration, and the
 * kernel dispatch that hands it one notification for one integration.
 */
export interface ReceiverBinding {
  readonly name: string;
  readonly integrations: ReadonlyMap<string, IntegrationFlags>;
  deliver(notification: Record<string, unknown>, integration: string, ctx: InvokeContext): Promise<unknown>;
}

interface DeclaredReceiver {
  integrations?: Record<string, { sendResolved?: unknown; sendAcknowledged?: unknown } | undefined>;
}

/**
 * Binds the receiver a `use: call` slot names, from the context holding the slot.
 * The integrations are read off the receiver's declaration, so nothing but its
 * declared contract is relied on.
 */
export function bindReceiver(value: unknown, ctx: ResourceContext, describe: string): ReceiverBinding {
  if (!ctx.resolveDeclaredManifest) {
    throw new RuntimeError("ERR_CONTROLLER_HOST_INCOMPATIBLE", `${describe}: this kernel cannot read a receiver's declaration; upgrade telo.`);
  }
  const ref: KindRef = ctx.ensureKindRef(value);
  const alias = typeof ref.alias === "string" ? ref.alias : undefined;
  const declared = ctx.resolveDeclaredManifest(ref.name, alias) as DeclaredReceiver | undefined;
  if (!declared) throw new RuntimeError("ERR_REF_UNRESOLVED", `${describe}: no receiver '${ref.name}' is declared.`);
  const integrations = new Map<string, IntegrationFlags>();
  for (const [name, integration] of Object.entries(declared.integrations ?? {})) {
    integrations.set(name, { sendResolved: integration?.sendResolved === true, sendAcknowledged: integration?.sendAcknowledged === true });
  }
  const held = getRefIdentity(value as object) !== undefined || isKindRef(value);
  const dispatch = resolveInvocableDispatcher(held ? value : ref, ctx, () => describe);
  return {
    name: alias ? `${alias}.${ref.name}` : ref.name,
    integrations,
    deliver: (notification, integration, invokeCtx) => dispatch({ notification, integration }, invokeCtx),
  };
}

/** An `Alerting.EscalationPolicy` instance: receivers told in turn while a group goes unacknowledged. */
export interface EscalationPolicyInstance {
  readonly escalationPolicy: true;
  readonly name: string;
  /** Ascending by `afterMs`. */
  readonly steps: readonly { afterMs: number; receivers: readonly ReceiverBinding[] }[];
  readonly repeat: number;
}

export function isEscalationPolicy(value: unknown): value is EscalationPolicyInstance {
  return (value as EscalationPolicyInstance | undefined)?.escalationPolicy === true;
}

/** A time window instance: `Alerting.TimeInterval`. */
export interface TimeWindow {
  readonly timeWindow: true;
  contains(ms: number): boolean;
}

export function isTimeWindow(value: unknown): value is TimeWindow {
  return (value as TimeWindow | undefined)?.timeWindow === true;
}

export const INTEGRATION_NOT_FOUND = "INTEGRATION_NOT_FOUND";

export function integrationNotFound(receiver: string, integration: string): InvokeError {
  return new InvokeError(INTEGRATION_NOT_FOUND, `receiver '${receiver}' declares no integration '${integration}'`, { integration });
}
