import { describe, expect, it } from "vitest";

import { endpointOf, readIssuerEndpoints } from "../src/sign-in/issuer-metadata.js";

const issuer = "https://telo.apps.example.com";

function serving(document: Record<string, unknown>): typeof fetch {
  return (async () => new Response(JSON.stringify(document), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
}

const read = (document: Record<string, unknown>) =>
  readIssuerEndpoints(issuer, { fetch: serving(document), signal: new AbortController().signal, timeoutMs: 1000 });

describe("issuer metadata", () => {
  it("reads the device and revocation endpoints as optional, refusing only the flow that needs one", async () => {
    const endpoints = await read({ issuer, authorization_endpoint: `${issuer}/oauth/authorize`, token_endpoint: `${issuer}/oauth/token` });
    expect(endpoints).toEqual({ issuer, authorizationEndpoint: `${issuer}/oauth/authorize`, tokenEndpoint: `${issuer}/oauth/token` });
    expect(() => endpointOf(endpoints, "deviceAuthorizationEndpoint")).toThrow(`${issuer}'s metadata has no device_authorization_endpoint`);
    expect(() => endpointOf(endpoints, "revocationEndpoint")).toThrow(`${issuer}'s metadata has no revocation_endpoint`);
    const full = await read({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      device_authorization_endpoint: `${issuer}/oauth/device/code`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
    });
    expect(endpointOf(full, "deviceAuthorizationEndpoint")).toBe(`${issuer}/oauth/device/code`);
    expect(endpointOf(full, "revocationEndpoint")).toBe(`${issuer}/oauth/revoke`);
    await expect(read({ issuer, token_endpoint: `${issuer}/oauth/token` })).rejects.toThrow("has no authorization_endpoint");
    await expect(read({ issuer, authorization_endpoint: `${issuer}/a`, token_endpoint: `${issuer}/t`, revocation_endpoint: 7 })).rejects.toThrow(
      "has a revocation_endpoint that is no URL",
    );
  });
});
