import { createHash } from "node:crypto";
import type { KvStore } from "@telorun/kv-store";
import { LinkSet } from "@telorun/one-time";
import type { StoredUser } from "@telorun/identity";
import type { CelTimestamp, ResourceContext } from "@telorun/sdk";

/** What each mailed link carries to its redemption. */
interface LinkData {
  signUp: { readonly email: string };
  passwordReset: AccountLink;
  emailChange: AccountLink & {
    readonly email: string;
    /** `credentialOf` the password the link was asked under. */
    readonly credential: string | null;
    readonly lang: string | null;
  };
}

/** A link about a user, bound to the identifier they had when it was sent. */
export interface AccountLink {
  readonly subject: string | null;
  readonly identifier: string;
}

export type LinkPurpose = keyof LinkData;

/** The page each link opens, beneath the realm's `linkBaseUrl`. */
const PAGES: Readonly<Record<LinkPurpose, string>> = {
  signUp: "sign-up",
  passwordReset: "reset-password",
  emailChange: "confirm-email",
};

const SECRET_BYTES = 32;
/** A link may be asked for again after this long. */
const REISSUE_MS = 60_000;

export interface MailedLink {
  readonly url: string;
  readonly expiresAt: CelTimestamp;
}

/** A realm's links: one set per purpose, so a link of one is unknown to every other. */
export class MailedLinks {
  private readonly sets: Readonly<Record<LinkPurpose, LinkSet>>;

  constructor(
    store: KvStore,
    realm: string,
    private readonly baseUrl: string,
    /** How long a link works. */
    readonly lifetimeMs: number,
    describe: string,
    clock: () => number,
  ) {
    const set = (purpose: LinkPurpose): LinkSet =>
      new LinkSet(
        store,
        {
          name: `${realm}/${purpose}`,
          expiresInMs: lifetimeMs,
          reissueMs: REISSUE_MS,
          dataTyped: false,
        },
        SECRET_BYTES,
        describe,
        clock,
      );
    this.sets = {
      signUp: set("signUp"),
      passwordReset: set("passwordReset"),
      emailChange: set("emailChange"),
    };
  }

  /** Claims the sets' names on the store for as long as the realm lives. */
  async claimNames(ctx: ResourceContext): Promise<void> {
    for (const set of Object.values(this.sets)) await set.init(ctx).perform();
  }

  /** A new link for `holder`, replacing their last one; null while that one is less than a minute old. */
  async issue<P extends LinkPurpose>(purpose: P, holder: string, data: LinkData[P]): Promise<MailedLink | null> {
    const answer = await this.sets[purpose].issue({ subject: holder, data });
    return answer.issued ? { url: `${this.baseUrl}/${PAGES[purpose]}/${answer.token}`, expiresAt: answer.expiresAt } : null;
  }

  /** Opens a link once; null for one that is unknown, used, replaced or expired. */
  async redeem<P extends LinkPurpose>(purpose: P, token: string): Promise<LinkData[P] | null> {
    const answer = await this.sets[purpose].redeemLink(token);
    return answer.redeemed ? (answer.data as LinkData[P]) : null;
  }
}

/** What a link keeps of a stored password hash, to tell whether the password has changed since. */
export function credentialOf(passwordHash: string | null): string | null {
  return passwordHash === null ? null : createHash("sha256").update(passwordHash, "utf8").digest("base64url");
}

/** Whether a link still speaks for a user: they are there, not disabled, and named as when it was sent. */
export function speaksFor(link: AccountLink, user: StoredUser | null): user is StoredUser {
  return user !== null && user.disabledAt === null && user.identifier === link.identifier;
}
