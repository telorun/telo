import type { Actor } from "@telorun/authz";
import type { Logger } from "@telorun/sdk";

/** What a change was made to, and who made it; of an account, the person themself unless an administrator acted. */
export type Changed =
  | { readonly subject: string; readonly invitation?: string; readonly by?: Actor }
  | { readonly subject?: undefined; readonly invitation: string; readonly by: Actor };

/** What the records of an invitation nobody has accepted say. */
const MESSAGES: Readonly<Record<string, string>> = { sendInvitation: "Invitation sent", revokeInvitation: "Invitation revoked" };

/** Writes the one record each change leaves: who changed what and how, never an address or a secret. */
export class ChangeLog {
  constructor(
    private readonly log: Logger,
    private readonly realm: string,
  ) {}

  /** `operation` is the kind in camel case. */
  record(operation: string, { subject, invitation, by }: Changed): void {
    this.log.info(
      MESSAGES[operation] ?? "Account changed",
      {
        "accounts.realm": this.realm,
        "accounts.operation": operation,
        ...(subject === undefined ? {} : { "accounts.subject": subject }),
        ...(invitation === undefined ? {} : { "accounts.invitation": invitation }),
        "accounts.actor.issuer": by?.issuer ?? null,
        "accounts.actor.subject": by?.subject ?? subject!,
      },
      { eventName: "accounts.change" },
    );
  }
}
