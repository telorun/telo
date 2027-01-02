import { failedWith } from "./dispatched-failure.js";
import { speaksFor, type AccountLink } from "./mailed-links.js";
import { realmOperation } from "./realm-operation.js";
import { assertInputs } from "./refused-input.js";

interface ResetPasswordInputs {
  token: string;
  password: string;
}

const LINK_INVALID = { reset: false, reason: "linkInvalid" } as const;

/** Accounts.ResetPassword — a new password from a mailed link, and every session ended. */
export const create = realmOperation(
  "ResetPassword",
  ["email"],
  async ({ realm, blocks, describe, invokeCtx }, { token, password }: ResetPasswordInputs) => {
    assertInputs(describe, realm.passwords.refuseNew("/password", password));
    const { links } = blocks.email;
    const unfinished = `passwordReset:${token}`;
    const link =
      (await links.redeem("passwordReset", token)) ?? ((await realm.unfinished.find(unfinished)) as AccountLink | null);
    if (link === null) return LINK_INVALID;
    await realm.unfinished.begin(unfinished, link, links.lifetimeMs);

    let hash: string;
    try {
      hash = await realm.passwords.hash(password, invokeCtx);
    } catch (err) {
      // Nothing was changed and the link is spent, so there is nothing to finish.
      if (failedWith(err, "ERR_PASSWORD_TOO_LONG")) await realm.unfinished.finish(unfinished);
      throw err;
    }
    const user = link.subject === null ? null : await realm.users.get(link.subject, invokeCtx);
    const refuse = async () => {
      await realm.unfinished.finish(unfinished);
      return LINK_INVALID;
    };
    if (!speaksFor(link, user)) return refuse();
    const changed = await realm.users.setPasswordHash(user.subject, hash, invokeCtx);
    if (changed === null) return refuse();
    // Renamed between the check and the write: the link no longer speaks for them.
    if (changed.identifier !== link.identifier) {
      await realm.withdrawPassword(changed.subject, hash, user.passwordHash, invokeCtx);
      await realm.sessions.endAll(changed.subject, null, invokeCtx);
      return refuse();
    }
    realm.changes.record("resetPassword", { subject: changed.subject });
    await realm.sessions.endAll(changed.subject, null, invokeCtx);
    if (changed.emailVerifiedAt === null) {
      await realm.updateUser(changed.subject, { emailVerifiedAt: realm.now() }, invokeCtx);
    }
    await realm.unfinished.finish(unfinished);
    return { reset: true };
  },
);

export function register(): void {}
