import { createHash, timingSafeEqual } from "node:crypto";
import { RuntimeError, type ResourceInstance } from "@telorun/sdk";
import { publishedChallenges, refuse } from "./refusal.js";

export const ERR_AUTH_BEARER_TOKEN_DUPLICATE = "ERR_AUTH_BEARER_TOKEN_DUPLICATE";
export const ERR_AUTH_BEARER_SUBJECT_DUPLICATE = "ERR_AUTH_BEARER_SUBJECT_DUPLICATE";

interface DeclaredEntry {
  token: string;
  subject: string;
  scopes?: string[];
}

interface DeclaredTokensResource {
  metadata: { name: string };
  tokens: DeclaredEntry[];
}

interface VerifierInputs {
  presentation: { token: string };
}

interface TokenHolder {
  digest: Buffer;
  subject: string;
  scopes: string[];
}

const digestOf = (token: string): Buffer => createHash("sha256").update(token, "utf8").digest();

/**
 * Reads the declared entries once, at creation, keeping only each token's
 * digest. No refusal repeats a token, only the entry holding it. The two
 * duplicate codes are the creation-time twins of the kind's resource rules
 * (AUTH_BEARER_TOKEN_DUPLICATE, AUTH_BEARER_SUBJECT_DUPLICATE).
 */
function readHolders(resource: DeclaredTokensResource, describe: string): TokenHolder[] {
  const byDigest = new Map<string, number>();
  const bySubject = new Map<string, number>();
  return resource.tokens.map((entry, index) => {
    const at = `${describe}: tokens[${index}]`;
    const digest = digestOf(entry.token);
    const sameToken = byDigest.get(digest.toString("hex"));
    if (sameToken !== undefined) {
      throw new RuntimeError(ERR_AUTH_BEARER_TOKEN_DUPLICATE, `${at}: declares the token of tokens[${sameToken}] again.`);
    }
    const sameSubject = bySubject.get(entry.subject);
    if (sameSubject !== undefined) {
      throw new RuntimeError(
        ERR_AUTH_BEARER_SUBJECT_DUPLICATE,
        `${at}: declares the subject "${entry.subject}" of tokens[${sameSubject}] again.`,
      );
    }
    byDigest.set(digest.toString("hex"), index);
    bySubject.set(entry.subject, index);
    return { digest, subject: entry.subject, scopes: [...(entry.scopes ?? [])] };
  });
}

export function register(): void {}

export async function create(resource: DeclaredTokensResource): Promise<ResourceInstance> {
  const via = String(resource.metadata.name);
  const holders = readHolders(resource, `AuthBearer.DeclaredTokens "${via}"`);
  return {
    async invoke(inputs: Record<string, any>) {
      const presented = digestOf((inputs as VerifierInputs).presentation.token);
      // Every entry is compared, so the time taken says nothing about which matched.
      let holder: TokenHolder | undefined;
      for (const candidate of holders) {
        if (timingSafeEqual(presented, candidate.digest)) holder = candidate;
      }
      if (!holder) return refuse("unknown", null);
      return {
        principal: {
          subject: holder.subject,
          issuer: null,
          kind: "user",
          claims: {},
          scopes: [...holder.scopes],
          roles: [],
          permissions: [],
          org: null,
          amr: [],
          acr: null,
          sessionId: null,
          authenticatedAt: null,
          via,
        },
      };
    },
    snapshot() {
      return { challenges: publishedChallenges(null) };
    },
  };
}
