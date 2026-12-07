import type { Placement } from "@telorun/deploy-protocol";

import { DeployClient, DeployRefusal } from "./deploy-client";

/** What Studio says where the target keeps nothing apart from the machine. */
export const NOT_ISOLATED_NOTICE =
  "This target is not isolated: sessions and deployments there run with your own access on that machine.";

/**
 * Whether the placement's target keeps each environment and session apart from every other and from the
 * machine; null where it is not said — no target, no `targets` feature, a role that may not read it, or
 * an agent that has not reported yet.
 */
export async function isolationOf(client: DeployClient, placement: Placement | null, signal?: AbortSignal): Promise<boolean | null> {
  if (placement === null || placement.kind !== "target" || !client.supports("targets")) return null;
  try {
    const target = (await client.call("getTarget", { path: { target: placement.targetId }, signal })).body;
    return target.isolated;
  } catch (error) {
    // A deployer may not read targets; that is no failure of the deploy.
    if (error instanceof DeployRefusal && (error.code === "insufficient_role" || error.code === "not_found")) return null;
    throw error;
  }
}
