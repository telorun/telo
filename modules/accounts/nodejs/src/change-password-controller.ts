import { realmOperation } from "./realm-operation.js";
import { assertInputs } from "./refused-input.js";

interface ChangePasswordInputs {
  subject: string;
  sessionId: string | null;
  currentPassword: string;
  newPassword: string;
}

/** How long a change whose sessions could not be ended may be finished by repeating it. */
const FINISH_WITHIN_MS = 60 * 60 * 1000;

const refused = (reason: "mismatch" | "throttled") => ({ changed: false as const, reason });

/** Accounts.ChangePassword — a person changes their own password, and their other sessions end. */
export const create = realmOperation(
  "ChangePassword",
  [],
  async ({ realm, describe, invokeCtx }, { subject, sessionId, currentPassword, newPassword }: ChangePasswordInputs) => {
    assertInputs(describe, realm.passwords.refuseNew("/newPassword", newPassword));
    const user = await realm.users.get(subject, invokeCtx);
    if (user === null || user.disabledAt !== null) return refused("mismatch");

    const unfinished = `changePassword:${subject}`;
    const finish = async () => {
      // The conditional write below leaves `updatedAt`; a change naming nothing moves it and can overwrite nothing.
      await realm.updateUser(subject, {}, invokeCtx);
      await realm.sessions.endAll(subject, sessionId, invokeCtx);
      await realm.unfinished.finish(unfinished);
      return { changed: true };
    };

    const verdict = await realm.passwords.judge(user.identifier, currentPassword, invokeCtx);
    if ("refused" in verdict && verdict.reason === "throttled") return refused("throttled");
    if (!("principal" in verdict) || verdict.principal.subject !== subject) {
      // A call that stored the new password and failed to end the sessions, repeated.
      const repeated =
        (await realm.unfinished.find(unfinished)) !== null &&
        (await realm.passwords.matches(newPassword, user.passwordHash, invokeCtx));
      return repeated ? finish() : refused("mismatch");
    }

    // Read again: a successful check may have re-hashed the password, and one changed meanwhile was not the one judged.
    const current = await realm.users.get(subject, invokeCtx);
    if (current === null || current.disabledAt !== null || current.passwordHash === null) return refused("mismatch");
    if (
      current.passwordHash !== user.passwordHash &&
      !(await realm.passwords.matches(currentPassword, current.passwordHash, invokeCtx))
    ) {
      return refused("mismatch");
    }

    const hash = await realm.passwords.hash(newPassword, invokeCtx);
    await realm.unfinished.begin(unfinished, {}, FINISH_WITHIN_MS);
    // Written only over the hash just read, so a password set while this one was hashed stays.
    if (!(await realm.users.replacePasswordHash(subject, current.passwordHash, hash, invokeCtx))) return refused("mismatch");
    realm.changes.record("changePassword", { subject });
    return finish();
  },
);

export function register(): void {}
