import { normalizeIdentifier } from "@telorun/auth";
import { credentialOf } from "./mailed-links.js";
import { realmOperation } from "./realm-operation.js";
import { assertInputs } from "./refused-input.js";

interface RequestEmailChangeInputs {
  subject: string;
  email: string;
  currentPassword: string;
  lang?: string | null;
}

const refused = (reason: "mismatch" | "throttled") => ({ accepted: false as const, reason });

/** Accounts.RequestEmailChange — mails the new address a link that makes it what the person signs in with. */
export const create = realmOperation(
  "RequestEmailChange",
  ["email"],
  async ({ realm, blocks, describe, invokeCtx }, { subject, email: typed, currentPassword, lang }: RequestEmailChangeInputs) => {
    assertInputs(describe, [realm.identifiers.refuseEmail("/email", typed)]);
    const email = normalizeIdentifier(typed);
    const user = await realm.users.get(subject, invokeCtx);
    if (user === null || user.disabledAt !== null) return refused("mismatch");
    const verdict = await realm.passwords.judge(user.identifier, currentPassword, invokeCtx);
    if ("refused" in verdict && verdict.reason === "throttled") return refused("throttled");
    if (!("principal" in verdict) || verdict.principal.subject !== subject) return refused("mismatch");

    // Read again: a successful check may have re-hashed the password, and one changed meanwhile was not the one judged.
    const current = await realm.users.get(subject, invokeCtx);
    if (current === null || current.disabledAt !== null) return refused("mismatch");
    if (
      current.passwordHash !== user.passwordHash &&
      !(await realm.passwords.matches(currentPassword, current.passwordHash, invokeCtx))
    ) {
      return refused("mismatch");
    }
    const { links, mail } = blocks.email;
    const issued = await links.issue("emailChange", subject, {
      subject,
      identifier: current.identifier,
      email,
      credential: credentialOf(current.passwordHash),
      lang: lang ?? null,
    });
    if (issued !== null) {
      mail.sendAfterAnswer(
        "emailChange",
        async () => ({ purpose: "emailChange", to: email, name: current.name, link: issued.url, expiresAt: issued.expiresAt, lang }),
        invokeCtx,
      );
    }
    return { accepted: true };
  },
);

export function register(): void {}
