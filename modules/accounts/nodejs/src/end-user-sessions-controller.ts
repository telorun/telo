import type { Actor } from "@telorun/authz";
import { actorOf, refuseBeyondActor } from "./administered-users.js";
import { realmOperation } from "./realm-operation.js";

interface EndUserSessionsInputs {
  subject: string;
  by: Actor;
}

/** Accounts.EndUserSessions — signs a person out everywhere. */
export const create = realmOperation(
  "EndUserSessions",
  ["administration"],
  async ({ realm, blocks, describe, invokeCtx }, { subject, by }: EndUserSessionsInputs) => {
    await refuseBeyondActor(describe, blocks.administration.policy, by, subject, invokeCtx);
    const ended = await realm.sessions.endAll(subject, null, invokeCtx);
    if (ended > 0) realm.changes.record("endUserSessions", { subject, by: actorOf(by) });
    return { ended };
  },
);

export function register(): void {}
