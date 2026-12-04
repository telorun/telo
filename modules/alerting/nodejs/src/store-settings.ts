import { durationMs } from "./instants.js";
import type { StoreSettings } from "./store-contract.js";

const DEFAULT_RETENTION_MS = 120 * 3_600_000;

interface StoreDeclaration {
  retention?: { resolvedAlerts?: unknown; silences?: unknown; notifications?: unknown };
}

/** An `Alerting.Store`'s retention as its declaration states it, 120 h for what it leaves out. */
export function storeSettingsOf(resource: StoreDeclaration): StoreSettings {
  const r = resource.retention ?? {};
  const read = (value: unknown, field: string) => (value === undefined ? DEFAULT_RETENTION_MS : durationMs(value, `Store 'retention.${field}'`));
  return {
    resolvedAlertsMs: read(r.resolvedAlerts, "resolvedAlerts"),
    silencesMs: read(r.silences, "silences"),
    notificationsMs: read(r.notifications, "notifications"),
  };
}
