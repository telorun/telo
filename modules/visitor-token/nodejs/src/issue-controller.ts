import { randomBytes } from "node:crypto";
import { isJoseKeySet, signToken, type JoseKeySet } from "@telorun/jose";
import {
  celTimestampFromMillis,
  durationMs,
  getRefIdentity,
  integerInput,
  InvokeError,
  resolveInvocableDispatcher,
  RuntimeError,
  timestampMillis,
} from "@telorun/sdk";
import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { isVisitorVerifier, reaching, type VisitorVerifier } from "./visitor-token.js";

const ERR_VISITOR_TOKEN_THROTTLED = "ERR_VISITOR_TOKEN_THROTTLED";
const ERR_VISITOR_TOKEN_OUTLIVES_KEY = "ERR_VISITOR_TOKEN_OUTLIVES_KEY";

interface IssueResource {
  metadata: { name: string };
  verifier: unknown;
  budget: unknown;
  expiresIn: unknown;
}

interface IssueInputs {
  budgetKey: string;
  token: string | null;
}

interface Reservation {
  allowed: boolean;
  retryAfter: unknown;
}

const UNITS = [
  ["h", 3_600_000],
  ["m", 60_000],
  ["s", 1_000],
  ["ms", 1],
] as const;

/** A duration as a manifest writes one: `744h`, `720h30s`, `0s`. */
function durationText(ms: number): string {
  let rest = ms;
  let text = "";
  for (const [unit, size] of UNITS) {
    const count = Math.floor(rest / size);
    if (count > 0) text += `${count}${unit}`;
    rest -= count * size;
  }
  return text || "0s";
}

/** The verifier's keys as a signing set, refused when they only verify. */
function signingKeys(verifier: VisitorVerifier, describe: string): { name: string; keys: JoseKeySet } {
  const { name, via, keys } = verifier.credential();
  if (!isJoseKeySet(keys)) {
    const identity = getRefIdentity(keys);
    const which = identity ? `, ${identity.kind} "${identity.name}",` : "";
    throw new RuntimeError(
      "ERR_REF_UNRESOLVED",
      `${describe}: the keys of its verifier "${via}"${which} only verify tokens and cannot sign one. ` +
        "Point the verifier at a Jose.KeySet.",
    );
  }
  return { name, keys };
}

export async function create(resource: IssueResource, ctx: ResourceContext): Promise<ResourceInstance> {
  const describe = `VisitorToken.Issue "${resource.metadata.name}"`;
  const expiresInMs = durationMs(resource.expiresIn);
  if (expiresInMs === undefined) {
    throw new RuntimeError("ERR_INVALID_VALUE", `${describe}: 'expiresIn' must be a duration.`);
  }
  const budget = resolveInvocableDispatcher(resource.budget, ctx, () => `${describe}: 'budget'`);
  const verifier = () =>
    ctx.resolveRef(resource.verifier, isVisitorVerifier, () => `${describe}: 'verifier'`, "VisitorToken.Verifier");

  return {
    async init() {
      const { keys } = signingKeys(verifier(), describe);
      const { retireAfterMs, cacheTtlMs } = keys.settings();
      if (retireAfterMs !== null && expiresInMs + cacheTtlMs > retireAfterMs) {
        throw new RuntimeError(
          ERR_VISITOR_TOKEN_OUTLIVES_KEY,
          `${describe}: 'expiresIn' (${durationText(expiresInMs)}) plus the key set's 'cacheTtl' ` +
            `(${durationText(cacheTtlMs)}) is longer than its 'retireAfter' (${durationText(retireAfterMs)}): ` +
            "a token signed just after a rotation would outlive the key that signed it, and its visitor " +
            "would become a new one. Raise 'retireAfter' or shorten 'expiresIn'.",
        );
      }
    },

    async invoke(inputs: Record<string, any>, invokeCtx?: InvokeContext) {
      const { budgetKey, token: presented } = inputs as IssueInputs;
      const accepting = verifier();
      const { name, keys } = signingKeys(accepting, describe);
      const keysUnreadable = `${describe}: the keys could not be read`;

      let subject: string | undefined;
      if (presented !== null) {
        const judged = await reaching(keysUnreadable, invokeCtx, () => accepting.judge(presented, invokeCtx));
        if (judged.valid) subject = judged.subject;
      }
      // Read before the budget is charged, so a key-set outage spends none of it.
      const signer = await reaching(keysUnreadable, invokeCtx, () => keys.signingKey());

      if (subject === undefined) {
        const reservation = (await reaching(`${describe}: the budget's store failed`, invokeCtx, () =>
          budget({ op: "reserve", key: budgetKey, amount: 1 }, invokeCtx),
        )) as Reservation;
        if (!reservation.allowed) {
          const retryAfter = integerInput(reservation.retryAfter);
          throw new InvokeError(
            ERR_VISITOR_TOKEN_THROTTLED,
            `${describe}: the budget for new visitors under this key is spent; retry after ${retryAfter}s.`,
            { retryAfter },
          );
        }
        subject = randomBytes(16).toString("hex");
      }

      const issuedAt = Math.floor(timestampMillis(ctx.now()) / 1000);
      const expiresAt = issuedAt + Math.ceil(expiresInMs / 1000);
      return {
        token: await signToken(signer, { iss: name, sub: subject, iat: issuedAt, exp: expiresAt }),
        subject,
        expiresAt: celTimestampFromMillis(expiresAt * 1000),
      };
    },

    snapshot() {
      return {};
    },
  };
}

export function register(): void {}
