import { realmOperation, requireSetup } from "./realm-operation.js";
import { StoredAssignments } from "./stored-assignments.js";

/** Accounts.GetSetupStatus — whether `CreateFirstAdministrator` would still grant the role. */
export const create = realmOperation(
  "GetSetupStatus",
  [],
  async ({ realm, describe, invokeCtx }) => {
    const { policy, setup } = realm.blocks.administration!;
    return { open: !(await new StoredAssignments(policy, describe).holds(setup!.role, invokeCtx)) };
  },
  requireSetup,
);

export function register(): void {}
