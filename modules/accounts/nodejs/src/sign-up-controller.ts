import type { Client } from "./account-sessions.js";
import { realmOperation } from "./realm-operation.js";
import { assertInputs } from "./refused-input.js";

interface SignUpInputs extends Client {
  username: string;
  password: string;
}

const refused = (reason: "usernameTaken" | "notAdmitted") => ({ signedIn: false as const, reason });

/** Accounts.SignUp — an account under a chosen username. */
export const create = realmOperation("SignUp", ["signUp"], async ({ realm, blocks, describe, invokeCtx }, inputs: SignUpInputs) => {
  assertInputs(describe, [
    realm.identifiers.refuseUsername("/username", inputs.username),
    ...realm.passwords.refuseNew("/password", inputs.password),
  ]);
  if (!blocks.signUp.admits(null)) return refused("notAdmitted");

  const user = await realm.createUser({ identifier: inputs.username, password: inputs.password }, invokeCtx);
  if (user === null) return refused("usernameTaken");
  realm.changes.record("signUp", { subject: user.subject });

  const answer = await realm.signIn(realm.principalOf(user), inputs, {}, invokeCtx);
  return "session" in answer ? answer.session : refused("notAdmitted");
});

export function register(): void {}
