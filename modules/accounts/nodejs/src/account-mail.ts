import {
  formatMessage,
  isCancellationError,
  isInvokeError,
  isSuspension,
  readMessage,
  RuntimeError,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
} from "@telorun/sdk";
import { failureText, redactedFailure, withoutSecrets } from "./mail-redaction.js";
import type { Dispatch } from "./passwords.js";

export type MailPurpose = "signUp" | "accountExists" | "invitation" | "passwordReset" | "emailChange" | "emailChanged";

/** What a composer is asked to write: the manifest's `Accounts.MailRequest`. */
export interface MailRequest {
  readonly purpose: MailPurpose;
  readonly to: string;
  readonly name: string | null;
  readonly link: string;
  readonly expiresAt: CelTimestamp | null;
  readonly lang: string;
}

/** A mail to send; `lang` is as the caller gave it. */
export type Letter = Omit<MailRequest, "lang"> & { readonly lang: string | null | undefined };

/** The one keyed set the realm's kind names. */
const TEXTS = "Accounts.Translations";

/** Writes and sends a realm's mails. */
export class AccountMail {
  private readonly host: string;

  constructor(
    private readonly describe: string,
    private readonly realm: string,
    private readonly ctx: ResourceContext,
    /** Where the sign-in page is, with no slash at its end. */
    readonly signInPage: string,
    private readonly transport: Dispatch,
    private readonly composer: Dispatch | null,
  ) {
    this.host = new URL(signInPage).host;
  }

  /**
   * Sends one mail and waits for it, for a sender who must see a failure: raised
   * under the transport's own code, naming neither the address nor the link.
   */
  async send(letter: Letter, invokeCtx?: InvokeContext): Promise<void> {
    const lang = this.ctx.translations.negotiate(letter.lang ? [letter.lang] : []);
    const request: MailRequest = { ...letter, lang };
    try {
      const message = this.composer ? await this.composer({ ...request }, invokeCtx) : this.compose(request);
      await this.transport(message as Record<string, unknown>, invokeCtx);
    } catch (err) {
      if (isCancellationError(err) || isSuspension(err)) throw err;
      // The sign-in page holds no secret; every other link ends with one.
      const secret = letter.link === this.signInPage ? "" : letter.link.slice(letter.link.lastIndexOf("/") + 1);
      throw redactedFailure(err, { link: letter.link, secret, to: letter.to });
    }
  }

  /**
   * Sends a mail once the call has answered, so the answer tells nothing by its
   * content or its time. The work is the realm's: it is finished before the realm
   * and what it uses are torn down, and a failure is logged, naming nobody.
   */
  sendAfterAnswer(purpose: MailPurpose, letter: () => Promise<Letter | null>, invokeCtx?: InvokeContext): void {
    this.ctx.runDetached(async () => {
      try {
        const written = await letter();
        if (written === null) return;
        await this.send(written);
      } catch (err) {
        this.ctx.log.error(
          "A mail of an account was not sent.",
          {
            "accounts.realm": this.realm,
            "accounts.mail.purpose": purpose,
            "error.type": isInvokeError(err) ? err.code : "ERR_EXECUTION_FAILED",
            reason: withoutSecrets(failureText(err)),
          },
          { context: invokeCtx },
        );
      }
    });
  }

  private compose(request: MailRequest) {
    const texts = this.ctx.translations.keyed()[TEXTS]?.[request.lang];
    const said = (key: string, values: Record<string, string>): string => {
      const record = texts?.[key];
      const message = record && readMessage(record.text);
      if (!message?.ok) throw new RuntimeError("ERR_INVALID_VALUE", `${this.describe}: the mail text '${key}' cannot be read.`);
      return formatMessage(message.message, record!.lang, values);
    };
    return {
      to: request.to,
      subject: said(`${request.purpose}Subject`, { host: this.host }),
      text: said(`${request.purpose}Text`, { host: this.host, link: request.link }),
    };
  }
}
