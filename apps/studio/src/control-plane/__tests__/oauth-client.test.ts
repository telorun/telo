import { describe, expect, it, vi } from "vitest";

import { createDpopKey } from "../../run/dpop-proof";
import { pkceChallenge } from "../pkce";
import { OAuthError, tokenRequest, type AuthorizationServer } from "../oauth-client";

const SERVER: AuthorizationServer = {
  issuer: "https://telo.apps.test",
  authorizationEndpoint: "https://telo.apps.test/oauth/authorize",
  tokenEndpoint: "https://telo.apps.test/oauth/token",
  revocationEndpoint: "https://telo.apps.test/oauth/revoke",
};

function payloadOf(proof: string): Record<string, unknown> {
  const part = proof.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(part + "=".repeat((4 - (part.length % 4)) % 4))) as Record<string, unknown>;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

describe("PKCE", () => {
  it("derives the S256 challenge of RFC 7636's example", async () => {
    expect(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
});

describe("a token request", () => {
  it("is signed again with the nonce the server hands out, once, and keeps it for the next", async () => {
    const key = await createDpopKey();
    const proofs = { key: async () => key, nonce: {} as { value?: string } };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(400, { error: "use_dpop_nonce", error_description: "nonce" }, { "dpop-nonce": "n-1" }))
      .mockResolvedValueOnce(json(200, { access_token: "at", token_type: "DPoP", expires_in: 300 }, { "dpop-nonce": "n-2" }));

    const answer = await tokenRequest(SERVER, { grant_type: "refresh_token", refresh_token: "trt_x", resource: "https://s1.apps.test" }, proofs, fetchMock);

    expect(answer).toEqual({ accessToken: "at", expiresIn: 300 });
    const [first, second] = fetchMock.mock.calls.map(([, init]) => (init!.headers as Record<string, string>).dpop!);
    expect(payloadOf(first!)).not.toHaveProperty("nonce");
    expect(payloadOf(second!)).toMatchObject({ htm: "POST", htu: SERVER.tokenEndpoint, nonce: "n-1" });
    expect(String(fetchMock.mock.calls[1]![1]!.body)).toBe(
      "grant_type=refresh_token&refresh_token=trt_x&resource=https%3A%2F%2Fs1.apps.test&client_id=studio",
    );
    expect(proofs.nonce.value).toBe("n-2");
  });

  it("is refused in the server's words, and a token not bound to the key is not taken", async () => {
    const key = await createDpopKey();
    const proofs = { key: async () => key, nonce: {} };
    const refusing = vi.fn<typeof fetch>().mockResolvedValue(json(400, { error: "invalid_grant", error_description: "The refresh token is not valid." }));
    const refusal = await tokenRequest(SERVER, {}, proofs, refusing).catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(OAuthError);
    expect(refusal).toMatchObject({ error: "invalid_grant", message: "The refresh token is not valid." });
    expect(refusing).toHaveBeenCalledTimes(1);

    const bearer = vi.fn<typeof fetch>().mockResolvedValue(json(200, { access_token: "at", token_type: "Bearer", expires_in: 300 }));
    await expect(tokenRequest(SERVER, {}, proofs, bearer)).rejects.toThrow(/not bound to Studio's key/);
  });
});
