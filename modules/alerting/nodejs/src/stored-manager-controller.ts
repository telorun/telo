import { toPlainJson, type ResourceContext } from "@telorun/sdk";
import { durationMs } from "./instants.js";
import { bindReceiver, isEscalationPolicy, isTimeWindow } from "./receiver.js";
import { compileRoute } from "./routing.js";
import { isAlertingStore, type Matcher } from "./store-contract.js";
import { StoredManager } from "./stored-manager.js";

interface StoredManagerManifest {
  kind: string;
  metadata: { name: string };
  store: unknown;
  route: Record<string, unknown>;
  inhibitRules?: { sourceMatchers?: Matcher[]; targetMatchers?: Matcher[]; equal?: string[] }[];
  resolveTimeout?: unknown;
  externalUrl?: unknown;
}

/** Alerting.StoredManager — an alert manager over an `Alerting.Store`. */
export async function create(resource: StoredManagerManifest, ctx: ResourceContext): Promise<StoredManager> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  const store = ctx.resolveRef(resource.store, isAlertingStore, () => `${describe}: 'store'`, "Alerting.Store");
  const route = compileRoute(resource.route, `${describe}: 'route'`, {
    receiver: (value, at) => bindReceiver(value, ctx, at),
    escalation: (value, at) => ctx.resolveRef(value, isEscalationPolicy, () => at, "Alerting.EscalationPolicy"),
    window: (value, at) => ctx.resolveRef(value, isTimeWindow, () => at, "Alerting.TimeInterval"),
  });
  return new StoredManager(store, {
    route,
    inhibitRules: (resource.inhibitRules ?? []).map((rule) => ({
      sourceMatchers: rule.sourceMatchers ?? [],
      targetMatchers: rule.targetMatchers ?? [],
      equal: rule.equal ?? [],
    })),
    resolveTimeoutMs: resource.resolveTimeout !== undefined ? durationMs(resource.resolveTimeout, `${describe}: 'resolveTimeout'`) : 300_000,
    externalUrl: urlText(resource.externalUrl),
  });
}

/** A `Telo.Url` slot's text: the instance written as its encoding, or null when unset. */
function urlText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value;
  const text = toPlainJson(value);
  if (typeof text !== "string") throw new Error(`externalUrl is not a URL`);
  return text;
}
