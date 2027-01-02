import { normalizeIdentifier } from "@telorun/auth";
import { speaksFor } from "./mailed-links.js";
import { realmOperation } from "./realm-operation.js";
import { assertInputs } from "./refused-input.js";

interface RequestPasswordResetInputs {
  email: string;
  lang?: string | null;
}

/** Accounts.RequestPasswordReset — mails a link to set a new password, telling nobody whether there is an account. */
export const create = realmOperation(
  "RequestPasswordReset",
  ["email"],
  async ({ realm, blocks, describe, invokeCtx }, { email: typed, lang }: RequestPasswordResetInputs) => {
    assertInputs(describe, [realm.identifiers.refuseEmail("/email", typed)]);
    const email = normalizeIdentifier(typed);
    const held = await realm.users.find(email, invokeCtx);
    // Issued for every address asked about, so an outage and a repeat answer alike too;
    // one nobody holds speaks for nobody and is never mailed.
    const link = { subject: held?.subject ?? null, identifier: email };
    const { links, mail } = blocks.email;
    const issued = await links.issue("passwordReset", email, link);
    if (issued !== null && held !== null) {
      mail.sendAfterAnswer(
        "passwordReset",
        async () => {
          const user = await realm.users.get(held.subject);
          if (!speaksFor(link, user)) return null;
          return { purpose: "passwordReset", to: email, name: user.name, link: issued.url, expiresAt: issued.expiresAt, lang };
        },
        invokeCtx,
      );
    }
    return { accepted: true };
  },
);

export function register(): void {}
