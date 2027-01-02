import { credentialOf, speaksFor } from "./mailed-links.js";
import { realmOperation } from "./realm-operation.js";

const refused = (reason: "linkInvalid" | "emailTaken") => ({ confirmed: false as const, reason });

/** Accounts.ConfirmEmail — the address a mailed link was sent to becomes what the person signs in with. */
export const create = realmOperation(
  "ConfirmEmail",
  ["email"],
  async ({ realm, blocks, invokeCtx }, { token }: { token: string }) => {
    const { links, mail } = blocks.email;
    const link = await links.redeem("emailChange", token);
    const user = link === null || link.subject === null ? null : await realm.users.get(link.subject, invokeCtx);
    // A password changed since the link was sent voids it.
    if (link === null || !speaksFor(link, user) || credentialOf(user.passwordHash) !== link.credential) {
      return refused("linkInvalid");
    }

    const answer = await realm.updateUser(user.subject, { identifier: link.email, emailVerifiedAt: realm.now() }, invokeCtx);
    if ("refused" in answer) return refused(answer.refused === "taken" ? "emailTaken" : "linkInvalid");
    realm.changes.record("confirmEmail", { subject: user.subject });
    // An address never proven may belong to a stranger, so only a proven one is told.
    if (user.emailVerifiedAt !== null && user.identifier !== link.email) {
      mail.sendAfterAnswer(
        "emailChanged",
        async () => ({
          purpose: "emailChanged",
          to: user.identifier,
          name: user.name,
          link: mail.signInPage,
          expiresAt: null,
          lang: link.lang,
        }),
        invokeCtx,
      );
    }
    await realm.endInvitation(link.email, invokeCtx);
    return { confirmed: true };
  },
);

export function register(): void {}
