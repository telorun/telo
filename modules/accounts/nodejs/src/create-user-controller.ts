import type { Actor } from "@telorun/authz";
import { actorOf } from "./administered-users.js";
import { realmOperation } from "./realm-operation.js";
import type { UserRecord } from "./realm.js";
import { assertInputs } from "./refused-input.js";

interface CreateUserInputs {
  identifier: string;
  password: string;
  name?: string | null;
  by: Actor;
}

/** Accounts.CreateUser — a user an administrator gives a password. */
export const create = realmOperation(
  "CreateUser",
  ["administration"],
  async ({ realm, describe, invokeCtx }, { identifier, password, name, by }: CreateUserInputs) => {
    assertInputs(describe, [
      realm.identifiers.refuseIdentifier("/identifier", identifier),
      ...realm.passwords.refuseNew("/password", password),
    ]);
    const user = (await realm.records.create({ identifier, password, name: name ?? null }, invokeCtx)) as UserRecord;
    realm.changes.record("createUser", { subject: user.subject, by: actorOf(by) });
    await realm.endInvitation(user.identifier, invokeCtx);
    return user;
  },
);

export function register(): void {}
