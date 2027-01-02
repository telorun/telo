import type { InvokeContext } from "@telorun/sdk";
import type { Client } from "./account-sessions.js";
import type { Principal } from "./passwords.js";
import { realmOperation } from "./realm-operation.js";
import type { MayStay, Realm } from "./realm.js";
import { assertInputs } from "./refused-input.js";

interface AcceptInvitationInputs extends Client {
  token: string;
  password: string;
  name?: string | null;
}

const LINK_INVALID = { signedIn: false, reason: "linkInvalid" } as const;

/** Whoever accepted, and what their session still has to hold to. */
interface Accepted {
  readonly principal: Principal;
  readonly mayStay?: MayStay;
}

/**
 * The user already holding the invited address, if the password is theirs: what
 * an accept cut short before it removed the invitation left. Judged as a sign-in
 * is, within the budget and refusing somebody disabled.
 */
async function finished(realm: Realm, email: string, password: string, invokeCtx?: InvokeContext): Promise<Accepted | null> {
  const before = await realm.users.find(email, invokeCtx);
  const verdict = await realm.passwords.judge(email, password, invokeCtx);
  if (!("principal" in verdict) || verdict.principal.subject !== before?.subject) return null;
  return { principal: verdict.principal, mayStay: realm.whileUnchanged(password, before.passwordHash, invokeCtx) };
}

/** Accounts.AcceptInvitation — an invited person becomes a user, with the address proven. */
export const create = realmOperation(
  "AcceptInvitation",
  ["administration", "invitations"],
  async ({ realm, blocks, describe, invokeCtx }, inputs: AcceptInvitationInputs) => {
    const { token, password } = inputs;
    assertInputs(describe, realm.passwords.refuseNew("/password", password));
    const { pending } = blocks.invitations;
    const seen = await pending.opened(token, invokeCtx);
    if (seen === null) return LINK_INVALID;

    const answer = await pending.inTurn<Accepted | typeof LINK_INVALID>(
      seen.email,
      async (stillOurs) => {
        const invitation = await pending.opened(token, invokeCtx);
        if (invitation === null) return LINK_INVALID;
        if (!(await stillOurs())) return null;

        const name = inputs.name != null && inputs.name.trim() !== "" ? inputs.name : invitation.name;
        // The user first: cut short here, the same link and password finish it.
        const user = await realm.createUser({ identifier: invitation.email, password, name, emailVerifiedAt: realm.now() }, invokeCtx);
        const accepted: Accepted | null =
          user === null ? await finished(realm, invitation.email, password, invokeCtx) : { principal: realm.principalOf(user) };
        if (user !== null) realm.changes.record("acceptInvitation", { subject: user.subject, invitation: invitation.id });
        await pending.remove(invitation.id, invokeCtx);
        return accepted ?? LINK_INVALID;
      },
      invokeCtx,
    );
    if (!("principal" in answer)) return answer;

    const signedIn = await realm.signIn(answer.principal, inputs, { mayStay: answer.mayStay }, invokeCtx);
    return "session" in signedIn ? signedIn.session : LINK_INVALID;
  },
);

export function register(): void {}
