import {
  isCancellationError,
  isSuspension,
  resolveInvocableDispatcher,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { normalizeIdentifier } from "@telorun/auth";
import { randomBytes } from "node:crypto";
import { isValidIdentifier } from "./identifier-validity.js";
import { decide, hashToVerify, type Lookup, type Verdict } from "./password-decision.js";
import { lookupFailure, readLookupAnswer } from "./store-answers.js";
import { isUserLookup, type UserLookup } from "./user-contract.js";

type Hasher = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

interface VerifierResource {
  metadata: { name: string };
  hasher: unknown;
  lookups: unknown[];
}

/**
 * Identity.PasswordVerifier — asks its lookups in order and stops at the first
 * that knows the identifier. Every login costs exactly one hasher verification,
 * against a hash made at creation when no user, or no hash, answers.
 */
class PasswordVerifier implements ResourceInstance {
  constructor(
    private readonly describe: string,
    private readonly via: string,
    private readonly lookups: readonly UserLookup[],
    private readonly hash: Hasher,
    private readonly dummyHash: string,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke(inputs: { identifier: string; password: string }, invokeCtx?: InvokeContext) {
    const { lookup, source } = isValidIdentifier(inputs.identifier)
      ? await this.find(normalizeIdentifier(inputs.identifier), invokeCtx)
      : { lookup: { kind: "invalid" } as Lookup, source: undefined };

    const verdict = (await this.hash(
      { op: "verify", password: inputs.password, hash: hashToVerify(lookup, this.dummyHash) },
      invokeCtx,
    )) as Verdict;
    const decision = decide(lookup, verdict);

    if (decision.rehash !== undefined && lookup.kind === "found") {
      await this.rehash(source!, lookup.user.subject, decision.rehash.from, inputs.password, invokeCtx);
    }
    if (!("user" in decision.answer)) return decision.answer;
    const user = decision.answer.user;
    return {
      principal: {
        subject: user.subject,
        issuer: null,
        kind: "user" as const,
        claims: { ...user.claims },
        scopes: [] as string[],
        roles: [] as string[],
        permissions: [] as string[],
        org: null,
        amr: ["pwd"],
        acr: null,
        sessionId: null,
        authenticatedAt: this.ctx.now(),
        via: this.via,
      },
    };
  }

  /** The first lookup that knows the identifier; the ones after it are never asked. */
  private async find(identifier: string, invokeCtx?: InvokeContext): Promise<{ lookup: Lookup; source?: UserLookup }> {
    for (const source of this.lookups) {
      let answer: unknown;
      try {
        answer = await source.findUser(identifier, invokeCtx);
      } catch (err) {
        throw lookupFailure(this.describe, err);
      }
      const read = readLookupAnswer(this.describe, answer);
      if (read.outcome === "absent") continue;
      return { lookup: { kind: "found", user: read.user, canReplace: typeof source.replacePasswordHash === "function" }, source };
    }
    return { lookup: { kind: "absent" } };
  }

  /** One conditional write, awaited in the login's dispatch; a failure never fails the login: it is logged with its cause and the old hash stays. */
  private async rehash(
    source: UserLookup,
    subject: string,
    from: string,
    password: string,
    invokeCtx?: InvokeContext,
  ): Promise<void> {
    try {
      const { hash: to } = (await this.hash({ op: "hash", password }, invokeCtx)) as { hash: string };
      await source.replacePasswordHash!(subject, { from, to }, invokeCtx);
    } catch (error) {
      if (isCancellationError(error) || isSuspension(error)) throw error;
      this.ctx.log.warn(
        `${this.describe}: the password hash of a user could not be upgraded; the old hash stays and the next login tries again`,
        { subject },
        { error, eventName: "identity.password_rehash.failed" },
      );
    }
  }

  snapshot(): Record<string, unknown> {
    return { lookups: this.lookups.length };
  }
}

export async function create(resource: VerifierResource, ctx: ResourceContext): Promise<PasswordVerifier> {
  const describe = `Identity.PasswordVerifier "${resource.metadata.name}"`;
  const hash = resolveInvocableDispatcher(resource.hasher, ctx, () => `${describe}: 'hasher'`) as Hasher;
  const lookups = resource.lookups.map((ref, index) =>
    ctx.resolveRef(ref, isUserLookup, () => `${describe}: 'lookups[${index}]'`, "Identity.UserLookup"),
  );
  const dummy = (await hash({ op: "hash", password: randomBytes(24).toString("base64url") })) as { hash: string };
  return new PasswordVerifier(describe, String(resource.metadata.name), lookups, hash, dummy.hash, ctx);
}

export function register(): void {}
