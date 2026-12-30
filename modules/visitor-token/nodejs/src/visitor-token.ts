// The visitor credential itself: what a token must be to be accepted, and how a
// failure to judge or mint one is reported. Shared by the verifier and the issuer.
import { verifyToken, type JoseKeys, type RefusalReason } from "@telorun/jose";
import { InvokeError, isCancellationError, isSuspension, timestampMillis } from "@telorun/sdk";
import type { InvokeContext, ResourceContext } from "@telorun/sdk";

export const ERR_VISITOR_TOKEN_UNAVAILABLE = "ERR_VISITOR_TOKEN_UNAVAILABLE";

/** Every algorithm a `Jose.KeySet` signs with; `none` is never accepted. */
const ALGORITHMS = ["ES256", "RS256", "EdDSA", "HS256"];

export type Judgement = { valid: true; subject: string } | { valid: false; reason: RefusalReason };

/** What the issuer reads off the verifier it names. */
export interface VisitorCredential {
  /** The issuer a token carries and a principal reads. */
  name: string;
  /** The verifier resource's name. */
  via: string;
  keys: JoseKeys;
}

export interface VisitorVerifier {
  credential(): VisitorCredential;
  /** Rejects only when the keys cannot be read. */
  judge(token: string, invokeCtx?: InvokeContext): Promise<Judgement>;
}

export function isVisitorVerifier(value: unknown): value is VisitorVerifier {
  const candidate = value as Partial<VisitorVerifier> | null | undefined;
  return !!candidate && typeof candidate.credential === "function" && typeof candidate.judge === "function";
}

export async function judgeVisitorToken(
  ctx: ResourceContext,
  { name, keys }: VisitorCredential,
  token: string,
  invokeCtx?: InvokeContext,
): Promise<Judgement> {
  const outcome = await verifyToken(
    keys,
    token,
    {
      algorithms: ALGORITHMS,
      issuer: name,
      currentDate: new Date(timestampMillis(ctx.now())),
      requiredClaims: ["exp", "sub"],
    },
    invokeCtx?.cancellation.signal,
  );
  if (!outcome.valid) return outcome;
  const subject = outcome.payload.sub;
  if (typeof subject !== "string" || subject === "") return { valid: false, reason: "claims" };
  return { valid: true, subject };
}

/**
 * Runs `work`, which reaches the keys or the budget's store. A cancellation and a
 * durable suspension pass through unchanged; any other failure is
 * `ERR_VISITOR_TOKEN_UNAVAILABLE`, with the failure as its cause.
 */
export async function reaching<T>(
  failed: string,
  invokeCtx: InvokeContext | undefined,
  work: () => Promise<T>,
): Promise<T> {
  try {
    const result = await work();
    // The work may not watch the cancellation itself: a budget's charge does not.
    invokeCtx?.cancellation.throwIfCancelled();
    return result;
  } catch (err) {
    invokeCtx?.cancellation.throwIfCancelled();
    if (isCancellationError(err) || isSuspension(err)) throw err;
    const reason = err instanceof Error ? err.message : String(err);
    throw new InvokeError(ERR_VISITOR_TOKEN_UNAVAILABLE, `${failed} — ${reason}`, undefined, { cause: err });
  }
}
