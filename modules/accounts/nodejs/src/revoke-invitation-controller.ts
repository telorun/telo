import type { Actor } from "@telorun/authz";
import { InvokeError } from "@telorun/sdk";
import { actorOf } from "./administered-users.js";
import { realmOperation } from "./realm-operation.js";

interface RevokeInvitationInputs {
  id: string;
  by: Actor;
}

/** Accounts.RevokeInvitation — ends a pending invitation, unless it is accepted first. */
export const create = realmOperation(
  "RevokeInvitation",
  ["administration", "invitations"],
  async ({ realm, blocks, describe, invokeCtx }, { id, by }: RevokeInvitationInputs) => {
    const { pending } = blocks.invitations;
    const notFound = () =>
      new InvokeError("ERR_ACCOUNTS_INVITATION_NOT_FOUND", `${describe}: there is no invitation '${id}'. It was accepted, revoked or removed.`);

    const seen = await pending.find(id, invokeCtx);
    if (seen === null) throw notFound();
    const revoked = await pending.inTurn(
      seen.email,
      async (stillOurs) => {
        const invitation = await pending.find(id, invokeCtx);
        if (invitation === null) throw notFound();
        if (!(await stillOurs())) return null;
        if (!(await pending.remove(id, invokeCtx))) throw notFound();
        return invitation;
      },
      invokeCtx,
    );
    realm.changes.record("revokeInvitation", { invitation: id, by: actorOf(by) });
    return revoked;
  },
);

export function register(): void {}
