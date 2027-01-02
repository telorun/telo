import type { Actor } from "@telorun/authz";
import { actorOf, refuseBeyondActor } from "./administered-users.js";
import { realmOperation } from "./realm-operation.js";
import type { UserRecord } from "./realm.js";
import { assertInputs } from "./refused-input.js";

interface SetUserPasswordInputs {
  subject: string;
  password: string;
  by: Actor;
}

/** Accounts.SetUserPassword — a password an administrator sets, and every session ended. */
export const create = realmOperation(
  "SetUserPassword",
  ["administration"],
  async ({ realm, blocks, describe, invokeCtx }, { subject, password, by }: SetUserPasswordInputs) => {
    assertInputs(describe, realm.passwords.refuseNew("/password", password));
    await refuseBeyondActor(describe, blocks.administration.policy, by, subject, invokeCtx);
    const user = (await realm.records.setPassword({ subject, password }, invokeCtx)) as UserRecord;
    realm.changes.record("setUserPassword", { subject, by: actorOf(by) });
    await realm.sessions.endAll(subject, null, invokeCtx);
    return user;
  },
);

export function register(): void {}
