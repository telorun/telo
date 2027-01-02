import type { Client } from "./account-sessions.js";
import { realmOperation } from "./realm-operation.js";
import { assertInputs } from "./refused-input.js";

interface CompleteSignUpInputs extends Client {
  token: string;
  password: string;
  name?: string | null;
}

const LINK_INVALID = { signedIn: false, reason: "linkInvalid" } as const;

/** Accounts.CompleteSignUp — the account a mailed sign-up link was for. */
export const create = realmOperation(
  "CompleteSignUp",
  ["signUp", "email"],
  async ({ realm, blocks, describe, invokeCtx }, inputs: CompleteSignUpInputs) => {
    assertInputs(describe, realm.passwords.refuseNew("/password", inputs.password));
    const link = await blocks.email.links.redeem("signUp", inputs.token);
    if (link === null) return LINK_INVALID;

    const user = await realm.createUser(
      { identifier: link.email, password: inputs.password, name: inputs.name ?? null, emailVerifiedAt: realm.now() },
      invokeCtx,
    );
    if (user === null) return LINK_INVALID;
    realm.changes.record("completeSignUp", { subject: user.subject });
    await realm.endInvitation(user.identifier, invokeCtx);

    const answer = await realm.signIn(realm.principalOf(user), inputs, {}, invokeCtx);
    return "session" in answer ? answer.session : LINK_INVALID;
  },
);

export function register(): void {}
