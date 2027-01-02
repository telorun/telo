import type { CelTimestamp, InvokeContext } from "@telorun/sdk";
import type { Dispatch, Principal } from "./passwords.js";
import { refusedInput, type RefusedInput } from "./refused-input.js";

/** The client a session is started for, as every operation starting one takes it. */
export interface Client {
  userAgent?: string | null;
  address?: string | null;
}

export interface SignedIn {
  readonly signedIn: true;
  readonly subject: string;
  readonly token: string;
  readonly sessionId: string;
  readonly cookieExpiresAt: CelTimestamp | null;
}

/** `Session.Start` refuses longer ones, and a browser's own header must never stop a sign-in. */
const MAX_USER_AGENT = 512;
const MAX_ADDRESS = 128;

const cut = (text: string | null | undefined, max: number): string | null =>
  text == null ? null : [...text].slice(0, max).join("");

/** The sessions of a realm: one started on sign-in, all but one or all of a person's ended when access is lost. */
export class AccountSessions {
  constructor(
    private readonly dispatch: { readonly start: Dispatch; readonly end: Dispatch; readonly endAll: Dispatch },
    private readonly remembers: () => boolean,
  ) {}

  /** The finding about a remembered session where the sessions have no lifetimes for one. */
  refusePersistent(persistent: boolean): RefusedInput | null {
    if (!persistent || this.remembers()) return null;
    return refusedInput("/persistent", "invalid", {}, "is true, but the realm's sessions declare no `persistent` lifetimes");
  }

  async start(principal: Principal, client: Client, persistent: boolean, invokeCtx?: InvokeContext): Promise<SignedIn> {
    const { token, sessionId, cookieExpiresAt } = (await this.dispatch.start(
      {
        principal,
        persistent,
        userAgent: cut(client.userAgent, MAX_USER_AGENT),
        address: cut(client.address, MAX_ADDRESS),
      },
      invokeCtx,
    )) as Omit<SignedIn, "signedIn" | "subject">;
    return { signedIn: true, subject: principal.subject, token, sessionId, cookieExpiresAt };
  }

  async end(subject: string, sessionId: string, invokeCtx?: InvokeContext): Promise<void> {
    await this.dispatch.end({ subject, sessionId }, invokeCtx);
  }

  /** Ends every session of a person but `except`; null keeps none. Answers how many it ended. */
  async endAll(subject: string, except: string | null, invokeCtx?: InvokeContext): Promise<number> {
    const { ended } = (await this.dispatch.endAll({ subject, except }, invokeCtx)) as { ended: readonly string[] };
    return ended.length;
  }
}
