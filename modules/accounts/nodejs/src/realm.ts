import type { AdministeredPolicy } from "@telorun/authz";
import type { StoredUser, StoredUsers } from "@telorun/identity";
import { normalizeIdentifier } from "@telorun/auth";
import {
  isCancellationError,
  isInvokeError,
  isSuspension,
  RuntimeError,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import type { AccountMail } from "./account-mail.js";
import type { AccountSessions, Client, SignedIn } from "./account-sessions.js";
import type { ChangeLog } from "./change-log.js";
import { failureText, withoutSecrets } from "./mail-redaction.js";
import { failedWith } from "./dispatched-failure.js";
import type { Invitations } from "./invitations.js";
import { claimRealmName } from "./realm-name-claims.js";
import type { MailedLinks } from "./mailed-links.js";
import type { ExclusiveTurns } from "./exclusive-turns.js";
import type { Dispatch, Passwords, Principal } from "./passwords.js";
import type { TypedIdentifiers } from "./typed-identifiers.js";
import type { UnfinishedChanges } from "./unfinished-changes.js";

/** The optional blocks of a realm an operation may need. */
export interface RealmBlocks {
  readonly email: { readonly links: MailedLinks; readonly mail: AccountMail };
  /** Nested in `email`, whose mail it sends by. */
  readonly invitations: {
    /** The store instance `pending` reads, on which the realm claims its name. */
    readonly store: object;
    readonly pending: Invitations;
    readonly mail: AccountMail;
  };
  readonly signUp: {
    /** Whether somebody signing up is let in; `email` is null for somebody choosing a username. */
    admits(email: string | null): boolean;
  };
  readonly administration: {
    readonly policy: AdministeredPolicy;
    readonly setup: { readonly role: string; readonly token: string | null } | null;
  };
}

export type BlockName = keyof RealmBlocks;

/** Where an author writes each block, as both refusals name it. */
const WRITTEN_AS: Readonly<Record<BlockName, string>> = {
  email: "email",
  invitations: "email.invitations",
  signUp: "signUp",
  administration: "administration",
};

/** Judges the user as they are once their session has started. */
export type MayStay = (user: StoredUser) => Promise<boolean>;

/** A user as the operations of `identity` report one. */
export type UserRecord = Omit<StoredUser, "passwordHash"> & { readonly hasPassword: boolean };

export interface NewUser {
  readonly identifier: string;
  readonly password: string | null;
  readonly name?: string | null;
  readonly emailVerifiedAt?: CelTimestamp | null;
}

export interface UserChange {
  readonly identifier?: string;
  readonly name?: string | null;
  readonly emailVerifiedAt?: CelTimestamp | null;
  readonly disabled?: boolean;
}

/** The operations of `identity` over the realm's store; their codes are raised as they are. */
export interface UserOperations {
  readonly create: Dispatch;
  readonly get: Dispatch;
  readonly update: Dispatch;
  readonly setPassword: Dispatch;
  readonly delete: Dispatch;
}

export interface RealmParts {
  readonly name: string;
  readonly users: StoredUsers;
  readonly identifiers: TypedIdentifiers;
  readonly passwords: Passwords;
  readonly sessions: AccountSessions;
  readonly changes: ChangeLog;
  readonly unfinished: UnfinishedChanges;
  readonly turns: ExclusiveTurns;
  readonly records: UserOperations;
  readonly blocks: Partial<RealmBlocks>;
}

/** Accounts.Realm — one set of accounts, wired: what every operation of the module works through. */
export class Realm implements ResourceInstance {
  readonly name: string;
  /** Reads of the user store, hashes included. */
  readonly users: StoredUsers;
  readonly identifiers: TypedIdentifiers;
  readonly passwords: Passwords;
  readonly sessions: AccountSessions;
  readonly changes: ChangeLog;
  readonly unfinished: UnfinishedChanges;
  /** What one caller at a time does, across every replica. */
  readonly turns: ExclusiveTurns;
  /** The operations of `identity`, for a caller that lets their codes pass. */
  readonly records: UserOperations;
  readonly blocks: Partial<RealmBlocks>;

  constructor(
    readonly resourceName: string,
    private readonly parts: RealmParts,
    private readonly ctx: ResourceContext,
  ) {
    this.name = parts.name;
    this.users = parts.users;
    this.identifiers = parts.identifiers;
    this.passwords = parts.passwords;
    this.sessions = parts.sessions;
    this.changes = parts.changes;
    this.unfinished = parts.unfinished;
    this.turns = parts.turns;
    this.records = parts.records;
    this.blocks = parts.blocks;
  }

  async init(): Promise<void> {
    await this.blocks.email?.links.claimNames(this.ctx);
    const { invitations } = this.blocks;
    if (!invitations) return;
    const describe = `Accounts.Realm '${this.resourceName}'`;
    await this.ctx
      .effect("invitation realm name claim", async () => ({
        result: undefined,
        inverse: claimRealmName(invitations.store, this.name, this, describe),
      }))
      .perform();
  }

  now(): CelTimestamp {
    return this.ctx.now();
  }

  /** The creation-time twin of `ACCOUNTS_CAPABILITY_MISSING`, for a realm a library is handed. */
  require<B extends BlockName>(operation: string, needed: readonly B[]): Pick<RealmBlocks, B> {
    const missing = needed.filter((block) => this.blocks[block] === undefined);
    if (missing.length > 0) {
      throw new RuntimeError(
        "ERR_ACCOUNTS_CAPABILITY_MISSING",
        `${operation} needs ${missing.map((block) => `\`${WRITTEN_AS[block]}\``).join(" and ")} on the realm '${this.resourceName}', ` +
          `which has ${missing.length > 1 ? "neither" : "none"}.`,
      );
    }
    return this.blocks as Pick<RealmBlocks, B>;
  }

  /** Takes back a password just stored for somebody whose identifier had moved on; one set by somebody else since stays. */
  async withdrawPassword(subject: string, hash: string, previous: string | null, invokeCtx?: InvokeContext): Promise<void> {
    if (previous !== null) {
      await this.users.replacePasswordHash(subject, hash, previous, invokeCtx);
      return;
    }
    // The contract has no conditional write that removes a password.
    const user = await this.users.get(subject, invokeCtx);
    if (user?.passwordHash === hash) await this.users.setPasswordHash(subject, null, invokeCtx);
  }

  /** Creates a user through `Identity.CreateUser`; null when somebody holds the identifier. */
  async createUser(user: NewUser, invokeCtx?: InvokeContext): Promise<UserRecord | null> {
    try {
      return (await this.records.create({ ...user }, invokeCtx)) as UserRecord;
    } catch (err) {
      if (failedWith(err, "ERR_IDENTITY_IDENTIFIER_EXISTS")) return null;
      throw err;
    }
  }

  /** Changes a user through `Identity.UpdateUser`. */
  async updateUser(
    subject: string,
    change: UserChange,
    invokeCtx?: InvokeContext,
  ): Promise<{ readonly user: UserRecord } | { readonly refused: "absent" | "taken" }> {
    try {
      return { user: (await this.records.update({ subject, ...change }, invokeCtx)) as UserRecord };
    } catch (err) {
      if (failedWith(err, "ERR_IDENTITY_USER_NOT_FOUND")) return { refused: "absent" };
      if (failedWith(err, "ERR_IDENTITY_IDENTIFIER_EXISTS")) return { refused: "taken" };
      throw err;
    }
  }

  /**
   * Starts a session and then reads the person again: whoever lost their access
   * in between is signed out at once. `mayStay` judges the user as they are now;
   * null answers that they may not.
   */
  async signIn(
    principal: Principal,
    client: Client,
    options: { readonly persistent?: boolean; readonly mayStay?: MayStay },
    invokeCtx?: InvokeContext,
  ): Promise<{ readonly session: SignedIn } | { readonly lost: "disabled" | "changed" }> {
    const session = await this.sessions.start(principal, client, options.persistent === true, invokeCtx);
    const user = await this.users.get(principal.subject, invokeCtx);
    const disabled = user !== null && user.disabledAt !== null;
    if (user !== null && !disabled && (options.mayStay === undefined || (await options.mayStay(user)))) return { session };
    await this.sessions.end(principal.subject, session.sessionId, invokeCtx);
    return { lost: disabled ? "disabled" : "changed" };
  }

  /**
   * Whether the password is still the one just judged. Another hash than before
   * the check was upgraded by the check itself, or is of a password changed
   * meanwhile, whose sessions were ended before this one began.
   */
  whileUnchanged(password: string, judged: string | null | undefined, invokeCtx?: InvokeContext): MayStay {
    return async (user) => user.passwordHash === judged || this.passwords.matches(password, user.passwordHash, invokeCtx);
  }

  /**
   * Removes the invitation of an address somebody now signs in with. The user is
   * stored by then, so a failure is logged, naming nobody: the next send or
   * accept removes what is left.
   */
  async endInvitation(identifier: string, invokeCtx?: InvokeContext): Promise<void> {
    const pending = this.blocks.invitations?.pending;
    if (!pending || !normalizeIdentifier(identifier).includes("@")) return;
    try {
      await pending.removeFor(identifier, invokeCtx);
    } catch (err) {
      if (isCancellationError(err) || isSuspension(err)) throw err;
      this.ctx.log.warn(
        "An invitation to an address that now has an account was not removed. The next time it is sent or accepted, it is.",
        {
          "accounts.realm": this.name,
          "error.type": isInvokeError(err) ? err.code : "ERR_EXECUTION_FAILED",
          reason: withoutSecrets(failureText(err)),
        },
        { context: invokeCtx },
      );
    }
  }

  /** The caller somebody becomes who just chose their password, as a password check would answer them. */
  principalOf(user: Pick<UserRecord, "subject" | "claims">): Principal {
    return {
      subject: user.subject,
      issuer: null,
      kind: "user",
      claims: { ...user.claims },
      scopes: [],
      roles: [],
      permissions: [],
      org: null,
      amr: ["pwd"],
      acr: null,
      sessionId: null,
      authenticatedAt: this.ctx.now(),
      via: this.resourceName,
    };
  }

  /** The one record of a declared administrator who could not be made; the start goes on. */
  warnSetupIdentifierTaken(role: string, invokeCtx?: InvokeContext): void {
    this.ctx.log.warn(
      `'${role}' was granted to nobody: the identifier given to CreateFirstAdministrator already belongs to a user. Give another one.`,
      { "accounts.realm": this.name },
      { context: invokeCtx, eventName: "accounts.setup.identifier_taken" },
    );
  }

  snapshot(): Record<string, unknown> {
    return { name: this.name };
  }
}

/** Whether a resolved reference is a realm, by what it can do rather than by class. */
export function isRealm(value: unknown): value is Realm {
  const v = value as Record<string, unknown> | null;
  return typeof v === "object" && v !== null && ["require", "createUser", "updateUser", "signIn"].every((m) => typeof v[m] === "function");
}
