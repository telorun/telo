import type { Actor } from "@telorun/authz";
import { actorOf, refuseBeyondActor, refuseSelfLockout } from "./administered-users.js";
import { realmOperation } from "./realm-operation.js";
import type { UserRecord } from "./realm.js";
import { assertInputs } from "./refused-input.js";

interface UpdateUserInputs {
  subject: string;
  identifier?: string | null;
  name?: string | null;
  disabled?: boolean | null;
  by: Actor;
}

/** Accounts.UpdateUser — renames, names, disables or enables a user; a disable ends their sessions. */
export const create = realmOperation(
  "UpdateUser",
  ["administration"],
  async ({ realm, blocks, describe, invokeCtx }, { subject, identifier, name, disabled, by }: UpdateUserInputs) => {
    assertInputs(describe, [identifier == null ? null : realm.identifiers.refuseIdentifier("/identifier", identifier)]);
    if (disabled === true) refuseSelfLockout(describe, by, subject);
    await refuseBeyondActor(describe, blocks.administration.policy, by, subject, invokeCtx);

    const change = {
      ...(identifier == null ? {} : { identifier }),
      ...(name === undefined ? {} : { name }),
      ...(disabled == null ? {} : { disabled }),
    };
    if (Object.keys(change).length === 0) return realm.records.get({ subject }, invokeCtx);

    const user = (await realm.records.update({ subject, ...change }, invokeCtx)) as UserRecord;
    realm.changes.record("updateUser", { subject, by: actorOf(by) });
    // Also for one disabled already, so repeating a call cut short here finishes it.
    if (disabled === true) await realm.sessions.endAll(subject, null, invokeCtx);
    if (identifier != null) await realm.endInvitation(user.identifier, invokeCtx);
    return user;
  },
);

export function register(): void {}
