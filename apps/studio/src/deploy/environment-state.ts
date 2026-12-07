import type { Environment } from "@telorun/deploy-protocol";

/** What an environment is doing, in words: one its user closed says so. */
export function environmentStateText(environment: Pick<Environment, "suspended" | "suspendedReason" | "health">): string {
  if (!environment.suspended) return environment.health;
  return environment.suspendedReason === "finished" ? "closed by the user" : "suspended";
}
