import { isAdministeredPolicy, isAssignmentStore } from "@telorun/authz";
import { resolveInvitationStore, resolveUserStore, StoredInvitations, StoredUsers } from "@telorun/identity";
import type { KvStore } from "@telorun/kv-store";
import { GuardedStore } from "@telorun/one-time";
import {
  durationMs,
  integerInput,
  resolveInvocableDispatcher,
  RuntimeError,
  timestampMillis,
  type ResourceContext,
} from "@telorun/sdk";
import { AccountMail } from "./account-mail.js";
import { AccountSessions } from "./account-sessions.js";
import { ChangeLog } from "./change-log.js";
import { ExclusiveTurns } from "./exclusive-turns.js";
import { Invitations } from "./invitations.js";
import { MailedLinks } from "./mailed-links.js";
import { Passwords, type CharacterClass } from "./passwords.js";
import { Realm, type RealmBlocks } from "./realm.js";
import { TypedIdentifiers } from "./typed-identifiers.js";
import { UnfinishedChanges } from "./unfinished-changes.js";

const DEFAULT_MIN_LENGTH = 15;
const DEFAULT_LINK_MS = 60 * 60 * 1000;
const DEFAULT_INVITATION_MS = 7 * 24 * 60 * 60 * 1000;

interface RealmResource {
  metadata: { name: string };
  name: string;
  users: unknown;
  sessions: unknown;
  store: unknown;
  hasher: unknown;
  minLength?: unknown;
  requiredCharacters?: CharacterClass[];
  passwordCheck: unknown;
  createUser: unknown;
  getUser: unknown;
  updateUser: unknown;
  setPassword: unknown;
  deleteUser: unknown;
  startSession: unknown;
  endSession: unknown;
  endSessions: unknown;
  email?: {
    transport: unknown;
    linkBaseUrl: string;
    composer?: unknown;
    linkExpiresIn?: unknown;
    invitations?: { store: unknown; expiresIn?: unknown };
  };
  signUp?: { admit?: unknown };
  administration?: { policy: unknown; setup?: { role: string; firstRun?: { token?: unknown } } };
}

function isKvStore(value: unknown): value is KvStore {
  const v = value as Record<string, unknown> | null;
  return (
    typeof v === "object" &&
    v !== null &&
    ["get", "putIfAbsent", "compareAndSet", "compareAndDelete"].every((method) => typeof v[method] === "function")
  );
}

/** What a session set publishes of itself; whether it remembers people is part of it. */
function isReadable(value: unknown): value is { snapshot(): Record<string, unknown> } {
  return typeof (value as { snapshot?: unknown } | null)?.snapshot === "function";
}

export async function create(resource: RealmResource, ctx: ResourceContext): Promise<Realm> {
  const resourceName = String(resource.metadata.name);
  const describe = `Accounts.Realm '${resourceName}'`;
  const { name } = resource;
  const clock = () => timestampMillis(ctx.now());
  const calls = (field: unknown, slot: string) => resolveInvocableDispatcher(field, ctx, () => `${describe}: '${slot}'`);
  const lifetime = (value: unknown, fallback: number, key: string): number => {
    const ms = value === undefined ? fallback : durationMs(value);
    if (ms === undefined || ms <= 0) {
      throw new RuntimeError("ERR_INVALID_VALUE", `${describe}: 'email.${key}' must be a positive duration.`);
    }
    return ms;
  };

  const store = ctx.resolveRef(resource.store, isKvStore, () => `${describe}: 'store'`, "KvStore.Store");
  const sessions = ctx.resolveRef(resource.sessions, isReadable, () => `${describe}: 'sessions'`, "Session.Sessions");

  const guarded = new GuardedStore(store, describe);
  const turns = new ExclusiveTurns(guarded, name, describe, ctx, clock);

  const blocks: { -readonly [B in keyof RealmBlocks]?: RealmBlocks[B] } = {};
  const { email, signUp, administration } = resource;
  if (email) {
    const baseUrl = email.linkBaseUrl.replace(/\/+$/, "");
    const mail = new AccountMail(
      describe,
      name,
      ctx,
      baseUrl,
      calls(email.transport, "email.transport"),
      email.composer == null ? null : calls(email.composer, "email.composer"),
    );
    blocks.email = {
      links: new MailedLinks(store, name, baseUrl, lifetime(email.linkExpiresIn, DEFAULT_LINK_MS, "linkExpiresIn"), describe, clock),
      mail,
    };
    const { invitations } = email;
    if (invitations) {
      const kept = resolveInvitationStore(ctx, invitations.store, () => `${describe}: 'email.invitations.store'`);
      const expiresInMs = lifetime(invitations.expiresIn, DEFAULT_INVITATION_MS, "invitations.expiresIn");
      blocks.invitations = {
        store: kept,
        pending: new Invitations(new StoredInvitations(kept, name, describe), name, baseUrl, expiresInMs, turns, () => ctx.now()),
        mail,
      };
    }
  }
  if (signUp) {
    const { admit } = signUp;
    blocks.signUp = {
      admits: (address) => admit === undefined || ctx.expandValue(admit, { email: address }) === true,
    };
  }
  if (administration) blocks.administration = administrationOf(administration, ctx);

  return new Realm(
    resourceName,
    {
      name,
      users: new StoredUsers(resolveUserStore(ctx, resource.users, () => `${describe}: 'users'`), describe),
      identifiers: new TypedIdentifiers(ctx.createSchemaValidator({ type: "string", format: "email" })),
      passwords: new Passwords(
        describe,
        calls(resource.hasher, "passwords.hasher"),
        calls(resource.passwordCheck, "passwords"),
        {
          minLength: integerInput(resource.minLength) ?? DEFAULT_MIN_LENGTH,
          requiredCharacters: resource.requiredCharacters ?? [],
        },
      ),
      sessions: new AccountSessions(
        {
          start: calls(resource.startSession, "sessions"),
          end: calls(resource.endSession, "sessions"),
          endAll: calls(resource.endSessions, "sessions"),
        },
        () => sessions.snapshot().persistent === true,
      ),
      changes: new ChangeLog(ctx.log, name),
      unfinished: new UnfinishedChanges(guarded, name),
      turns,
      records: {
        create: calls(resource.createUser, "users"),
        get: calls(resource.getUser, "users"),
        update: calls(resource.updateUser, "users"),
        setPassword: calls(resource.setPassword, "users"),
        delete: calls(resource.deleteUser, "users"),
      },
      blocks,
    },
    ctx,
  );

  /** The administration block, held to the twins of the realm's two setup rules. */
  function administrationOf(
    written: NonNullable<RealmResource["administration"]>,
    ctx: ResourceContext,
  ): RealmBlocks["administration"] {
    const policy = ctx.resolveRef(
      written.policy,
      isAdministeredPolicy,
      () => `${describe}: 'administration.policy'`,
      "Authz.RbacPolicy",
    );
    const { setup } = written;
    if (!setup) return { policy, setup: null };
    const declared = policy.roleLookups().flatMap((lookup) => lookup.declaredRoles?.() ?? []).map((role) => role.name);
    if (!declared.includes(setup.role)) {
      throw new RuntimeError(
        "ERR_ACCOUNTS_SETUP_ROLE_UNKNOWN",
        `${describe}: \`administration.setup.role\` names '${setup.role}', which the manifest does not declare. ` +
          (declared.length > 0
            ? `Declared: ${declared.join(", ")}`
            : `The policy's \`roles\` declare no role: add an Authz.DeclaredRoles with '${setup.role}'. A role kept in a store does not count.`),
      );
    }
    if (!policy.assignmentLookups().some(isAssignmentStore)) {
      throw new RuntimeError(
        "ERR_ACCOUNTS_SETUP_STORE_MISSING",
        `${describe}: \`administration.setup\` needs an assignment store in the \`assignments\` of its policy, to write the first assignment to.`,
      );
    }
    return { policy, setup: { role: setup.role, token: setupTokenOf(setup.firstRun) } };
  }

  /** None only where the key is absent: a token that is written and empty must never open setup to anybody. */
  function setupTokenOf(firstRun: { token?: unknown } | undefined): string | null {
    if (firstRun === undefined || !("token" in firstRun)) return null;
    const { token } = firstRun;
    if (typeof token !== "string") {
      throw new RuntimeError("ERR_INVALID_VALUE", `${describe}: 'administration.setup.firstRun.token' must be a string.`);
    }
    return token;
  }
}

export function register(): void {}
