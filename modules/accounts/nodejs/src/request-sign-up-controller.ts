import { normalizeIdentifier } from "@telorun/auth";
import { realmOperation } from "./realm-operation.js";
import { assertInputs } from "./refused-input.js";

interface RequestSignUpInputs {
  email: string;
  lang?: string | null;
}

/** Accounts.RequestSignUp — mails a link to sign up with, or tells an address with an account so. */
export const create = realmOperation(
  "RequestSignUp",
  ["signUp", "email"],
  async ({ realm, blocks, describe, invokeCtx }, { email: typed, lang }: RequestSignUpInputs) => {
    assertInputs(describe, [realm.identifiers.refuseEmail("/email", typed)]);
    const email = normalizeIdentifier(typed);
    if (!blocks.signUp.admits(email)) return { accepted: false, reason: "notAdmitted" };

    const held = await realm.users.find(email, invokeCtx);
    // Issued for an address with an account too, where it is never mailed: it costs the
    // call the same, and holds that address to one mail a minute as well.
    const { links, mail } = blocks.email;
    const issued = await links.issue("signUp", email, { email });
    if (issued === null) return { accepted: true };

    if (held === null) {
      mail.sendAfterAnswer(
        "signUp",
        async () => ({ purpose: "signUp", to: email, name: null, link: issued.url, expiresAt: issued.expiresAt, lang }),
        invokeCtx,
      );
    } else {
      mail.sendAfterAnswer(
        "accountExists",
        async () => {
          const user = await realm.users.get(held.subject);
          if (user === null) return null;
          return { purpose: "accountExists", to: email, name: user.name, link: mail.signInPage, expiresAt: null, lang };
        },
        invokeCtx,
      );
    }
    return { accepted: true };
  },
);

export function register(): void {}
