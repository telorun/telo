import { isJoseKeys } from "@telorun/jose";
import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { judgeVisitorToken, reaching, type VisitorCredential, type VisitorVerifier } from "./visitor-token.js";

/** The assurance of a visitor's principal; `isVisitor` in `telo.yaml` reads it. */
const VISITOR_ACR = "https://telo.run/acr/visitor";

interface VerifierResource {
  metadata: { name: string };
  name: string;
  keys: unknown;
}

interface VerifierInputs {
  presentation: { token: string };
}

export async function create(
  resource: VerifierResource,
  ctx: ResourceContext,
): Promise<ResourceInstance & VisitorVerifier> {
  const via = String(resource.metadata.name);
  const describe = `VisitorToken.Verifier "${via}"`;

  const credential = (): VisitorCredential => ({
    name: resource.name,
    via,
    keys: ctx.resolveRef(resource.keys, isJoseKeys, () => `${describe}: 'keys'`, "Jose.Keys"),
  });
  const judge = (token: string, invokeCtx?: InvokeContext) =>
    judgeVisitorToken(ctx, credential(), token, invokeCtx);

  return {
    credential,
    judge,
    async invoke(inputs: Record<string, any>, invokeCtx?: InvokeContext) {
      const { token } = (inputs as VerifierInputs).presentation;
      const judged = await reaching(`${describe}: the keys could not be read`, invokeCtx, () =>
        judge(token, invokeCtx),
      );
      if (!judged.valid) return { refused: true as const, reason: judged.reason, challenge: null };
      return {
        principal: {
          subject: judged.subject,
          issuer: resource.name,
          kind: "user",
          claims: {},
          scopes: [],
          roles: [],
          permissions: [],
          org: null,
          amr: [],
          acr: VISITOR_ACR,
          sessionId: null,
          authenticatedAt: null,
          via,
        },
      };
    },
    snapshot() {
      // The credential source names the scheme a caller is asked to send, and the
      // application is no authorization server, so it publishes no issuer.
      return { challenges: [] };
    },
  };
}

export function register(): void {}
