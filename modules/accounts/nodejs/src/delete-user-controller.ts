import type { Actor } from "@telorun/authz";
import { actorOf, refuseBeyondActor, refuseSelfLockout } from "./administered-users.js";
import { realmOperation } from "./realm-operation.js";
import { StoredAssignments } from "./stored-assignments.js";

interface DeleteUserInputs {
  subject: string;
  by: Actor;
}

/** Accounts.DeleteUser — a user's stored roles, then the user, then their sessions. */
export const create = realmOperation(
  "DeleteUser",
  ["administration"],
  async ({ realm, blocks, describe, invokeCtx }, { subject, by }: DeleteUserInputs) => {
    refuseSelfLockout(describe, by, subject);
    const { policy } = blocks.administration;
    await refuseBeyondActor(describe, policy, by, subject, invokeCtx);

    let deleted = false;
    // Roles first: a call cut short leaves somebody still listed, who can be deleted again.
    // A subject the store does not hold may be somebody else's, whose roles stay.
    if ((await realm.users.get(subject, invokeCtx)) !== null) {
      await new StoredAssignments(policy, describe).removeAll(subject, invokeCtx);
      ({ deleted } = (await realm.records.delete({ subject }, invokeCtx)) as { deleted: boolean });
    }
    if (deleted) realm.changes.record("deleteUser", { subject, by: actorOf(by) });
    await realm.sessions.endAll(subject, null, invokeCtx);
    return { deleted };
  },
);

export function register(): void {}
