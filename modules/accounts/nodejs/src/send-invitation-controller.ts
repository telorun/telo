import { normalizeIdentifier } from "@telorun/auth";
import type { Actor } from "@telorun/authz";
import { InvokeError } from "@telorun/sdk";
import { actorOf } from "./administered-users.js";
import { realmOperation } from "./realm-operation.js";
import { assertInputs } from "./refused-input.js";

interface SendInvitationInputs {
  email: string;
  name?: string | null;
  lang?: string | null;
  by: Actor;
}

/** Accounts.SendInvitation — keeps an address's one invitation and mails its link; nobody becomes a user by it. */
export const create = realmOperation(
  "SendInvitation",
  ["administration", "invitations"],
  async ({ realm, blocks, describe, invokeCtx }, { email: typed, name, lang, by }: SendInvitationInputs) => {
    assertInputs(describe, [realm.identifiers.refuseEmail("/email", typed)]);
    const email = normalizeIdentifier(typed);
    const { pending, mail } = blocks.invitations;
    const { invitation, url } = await pending.inTurn(
      email,
      async (stillOurs) => {
        const held = async () => (await realm.users.find(email, invokeCtx)) !== null;
        if (!(await held())) {
          if (!(await stillOurs())) return null;
          const saved = await pending.save({ email, name, by: actorOf(by) }, invokeCtx);
          // Asked again: whoever gained the address meanwhile looked for the invitation before it was there.
          if (!(await held())) return saved;
        }
        // Also what a call cut short left beside the user.
        await pending.removeFor(email, invokeCtx);
        throw new InvokeError("ERR_IDENTITY_IDENTIFIER_EXISTS", `${describe}: the address already has an account. Nobody was invited.`);
      },
      invokeCtx,
    );
    realm.changes.record("sendInvitation", { invitation: invitation.id, by: actorOf(by) });

    await mail.send(
      { purpose: "invitation", to: invitation.email, name: invitation.name, link: url, expiresAt: invitation.expiresAt, lang },
      invokeCtx,
    );
    return invitation;
  },
);

export function register(): void {}
