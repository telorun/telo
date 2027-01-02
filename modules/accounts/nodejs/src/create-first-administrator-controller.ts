import { createHash, timingSafeEqual } from "node:crypto";
import type { InvokeContext } from "@telorun/sdk";
import { failedWith } from "./dispatched-failure.js";
import { realmOperation, requireSetup } from "./realm-operation.js";
import type { Realm, UserRecord } from "./realm.js";
import { assertInputs, refusedInput } from "./refused-input.js";
import { StoredAssignments } from "./stored-assignments.js";

interface CreateFirstAdministratorInputs {
  identifier: string;
  password: string;
  name?: string | null;
  token?: string | null;
}

const refused = (reason: "roleHeld" | "tokenMismatch" | "identifierTaken") => ({ created: false as const, reason });

/** Compared as digests, which have one length, so the time tells nothing of the token. */
function sameToken(given: string, token: string): boolean {
  const digest = (text: string) => createHash("sha256").update(text, "utf8").digest();
  return timingSafeEqual(digest(given), digest(token));
}

/**
 * The user the role goes to: a new one, or the holder of the identifier whose
 * password is the one given, which finishes a call cut short. Null for a
 * stranger's. The password is judged within the realm's budget, so this is no
 * way to guess one without limit.
 */
async function claimant(
  realm: Realm,
  { identifier, password, name }: CreateFirstAdministratorInputs,
  invokeCtx?: InvokeContext,
): Promise<string | null> {
  try {
    const user = (await realm.records.create({ identifier, password, name: name ?? null }, invokeCtx)) as UserRecord;
    return user.subject;
  } catch (err) {
    if (!failedWith(err, "ERR_IDENTITY_IDENTIFIER_EXISTS")) throw err;
  }
  const held = await realm.users.find(identifier, invokeCtx);
  if (held === null) return null;
  const verdict = await realm.passwords.judge(identifier, password, invokeCtx);
  return "principal" in verdict && verdict.principal.subject === held.subject ? held.subject : null;
}

/** Accounts.CreateFirstAdministrator — open only while no store holds the setup role. */
export const create = realmOperation(
  "CreateFirstAdministrator",
  [],
  async ({ realm, describe, invokeCtx }, inputs: CreateFirstAdministratorInputs) => {
    const { policy, setup } = realm.blocks.administration!;
    const { role, token } = setup!;
    // Named by the kind alone: a boot step's resource has no name its author gave it.
    assertInputs("Accounts.CreateFirstAdministrator", [
      realm.identifiers.refuseIdentifier("/identifier", inputs.identifier),
      token !== null && inputs.token == null
        ? refusedInput(
            "/token",
            "required",
            { missingProperty: "token" },
            `is required, because the realm '${realm.resourceName}' has \`administration.setup.firstRun.token\``,
          )
        : null,
      // Accepted and ignored, it would let an author believe setup is guarded.
      token === null && inputs.token != null
        ? refusedInput("/token", "invalid", {}, `is given, but the realm '${realm.resourceName}' asks for none`)
        : null,
    ]);
    if (token !== null && !sameToken(inputs.token!, token)) return refused("tokenMismatch");

    const assignments = new StoredAssignments(policy, describe);
    // Judged again in the turn, so that of two callers at once only one makes somebody.
    for (;;) {
      if (await assignments.holds(role, invokeCtx)) return refused("roleHeld");
      const answer = await realm.turns.take(
        "first-administrator",
        async (stillOurs) => {
          if (await assignments.holds(role, invokeCtx)) return refused("roleHeld");
          assertInputs(describe, realm.passwords.refuseNew("/password", inputs.password));

          const subject = await claimant(realm, inputs, invokeCtx);
          if (subject === null) {
            realm.warnSetupIdentifierTaken(role, invokeCtx);
            return refused("identifierTaken");
          }
          await realm.endInvitation(inputs.identifier, invokeCtx);
          if (!(await stillOurs())) return null;
          // Held already: the role was given by another way meanwhile.
          if (!(await assignments.grant(subject, role, { issuer: null, subject }, invokeCtx))) return refused("roleHeld");
          realm.changes.record("createFirstAdministrator", { subject });
          return { created: true };
        },
        invokeCtx,
      );
      if (answer !== null) return answer;
    }
  },
  requireSetup,
);

export function register(): void {}
