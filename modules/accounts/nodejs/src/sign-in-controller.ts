import type { Client } from "./account-sessions.js";
import { realmOperation } from "./realm-operation.js";
import { assertInputs } from "./refused-input.js";

interface SignInInputs extends Client {
  identifier: string;
  password: string;
  persistent?: boolean | null;
}

const refused = (reason: "invalidCredentials" | "disabled" | "throttled") => ({ signedIn: false as const, reason });

/** Accounts.SignIn — a password sign-in that outlives neither a disabled account nor a changed password. */
export const create = realmOperation("SignIn", [], async ({ realm, describe, invokeCtx }, inputs: SignInInputs) => {
  const { identifier, password } = inputs;
  const persistent = inputs.persistent === true;
  assertInputs(describe, [realm.sessions.refusePersistent(persistent)]);

  const before = await realm.users.find(identifier, invokeCtx);
  const verdict = await realm.passwords.judge(identifier, password, invokeCtx);
  if (!("principal" in verdict)) {
    return refused(verdict.reason === "disabled" || verdict.reason === "throttled" ? verdict.reason : "invalidCredentials");
  }

  const answer = await realm.signIn(
    verdict.principal,
    inputs,
    {
      persistent,
      mayStay: realm.whileUnchanged(password, before?.passwordHash, invokeCtx),
    },
    invokeCtx,
  );
  return "session" in answer ? answer.session : refused(answer.lost === "disabled" ? "disabled" : "invalidCredentials");
});

export function register(): void {}
