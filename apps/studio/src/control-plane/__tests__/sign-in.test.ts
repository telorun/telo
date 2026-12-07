import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";

import { base64Url, jwkThumbprint } from "../../run/dpop-proof";
import type { ControlPlane } from "../discovery";
import { pkceChallenge } from "../pkce";
import { ControlPlaneSignIn, SignInRequiredError, type PendingSignIn } from "../sign-in";
import { indexedDbSignInStore } from "../sign-in-store";

const ADDRESS = "http://127.0.0.1:7600";
const CONTROL_PLANE: ControlPlane = {
  address: ADDRESS,
  name: "This computer",
  runner: `${ADDRESS}/runner/v1/`,
  oauth: { issuer: ADDRESS, clientId: "studio", resource: ADDRESS },
  deploy: null,
};
const METADATA = {
  issuer: ADDRESS,
  authorization_endpoint: `${ADDRESS}/oauth/authorize`,
  token_endpoint: `${ADDRESS}/oauth/token`,
  revocation_endpoint: `${ADDRESS}/oauth/revoke`,
  code_challenge_methods_supported: ["S256"],
};

function token(prefix: string, address: string, secret = "c2VjcmV0"): string {
  return prefix + base64Url(new TextEncoder().encode(JSON.stringify({ address, secret })));
}
const REFRESH = token("trt_", ADDRESS);

function json(status: number, body: unknown, url = ""): Response {
  const response = new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

function landedAt(url: string): Response {
  const response = new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

/** A control plane: metadata, an authorization that waits at the sign-in
 *  page, a sign-in page that takes one code, and a token endpoint. */
function controlPlaneServer() {
  const forms: Array<Record<string, string>> = [];
  let authorize: URL | null = null;
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (url.pathname === "/.well-known/oauth-authorization-server") return json(200, METADATA);
    if (url.pathname === "/oauth/authorize") {
      authorize = url;
      return landedAt(`${ADDRESS}/sign-in?request=r-1`);
    }
    const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
    if (url.pathname === "/sign-in" && method === "POST") {
      forms.push(form);
      if (form.request !== "r-1" || form.code !== "tsc_good") return landedAt(`${ADDRESS}/sign-in`);
      return landedAt(`${ADDRESS}/?code=oac-1&state=${authorize!.searchParams.get("state")}&iss=${encodeURIComponent(ADDRESS)}`);
    }
    if (url.pathname === "/oauth/token") {
      forms.push(form);
      if (form.grant_type === "authorization_code") {
        return json(200, { access_token: "at-sign-in", token_type: "DPoP", expires_in: 300, refresh_token: REFRESH });
      }
      if (form.refresh_token !== REFRESH) return json(400, { error: "invalid_grant", error_description: "The refresh token is not valid." });
      return json(200, { access_token: `at-${form.resource}`, token_type: "DPoP", expires_in: 300 });
    }
    if (url.pathname === "/oauth/revoke") {
      forms.push(form);
      return new Response(null, { status: 200 });
    }
    throw new Error(`unexpected ${method} ${url}`);
  });
  return { fetchMock, forms, authorizeUrl: () => authorize };
}

function signInWith(fetchMock: typeof fetch) {
  let pending: PendingSignIn | null = null;
  const navigated: string[] = [];
  const store = indexedDbSignInStore(() => new IDBFactory());
  const signIn = new ControlPlaneSignIn(CONTROL_PLANE, store, {
    fetch: fetchMock,
    now: () => 1_700_000_000_000,
    origin: ADDRESS,
    navigate: (url) => navigated.push(url),
    pending: { read: () => pending, write: (value) => (pending = value) },
  });
  return { signIn, store, navigated, pending: () => pending };
}

describe("signing in to a control plane", () => {
  it("leaves for its authorization with PKCE S256, the page key's thumbprint and the control plane as resource, and redeems the code it answers", async () => {
    const server = controlPlaneServer();
    const { signIn, store, navigated, pending } = signInWith(server.fetchMock);

    await signIn.begin();
    const authorize = new URL(navigated[0]!);
    const kept = pending()!;
    expect(Object.fromEntries(authorize.searchParams)).toEqual({
      response_type: "code",
      client_id: "studio",
      redirect_uri: `${ADDRESS}/`,
      state: kept.state,
      code_challenge: await pkceChallenge(kept.verifier),
      code_challenge_method: "S256",
      resource: ADDRESS,
      dpop_jkt: await jwkThumbprint((await store.key(ADDRESS)).publicJwk),
    });

    // Another tab's answer, or none of ours, is left alone.
    expect(await signIn.completeRedirect(new URLSearchParams({ code: "c", state: "other" }))).toBe(false);
    expect(await signIn.completeRedirect(new URLSearchParams({ code: "oac-1", state: kept.state, iss: ADDRESS }))).toBe(true);

    expect(server.forms.at(-1)).toEqual({
      grant_type: "authorization_code",
      code: "oac-1",
      redirect_uri: `${ADDRESS}/`,
      code_verifier: kept.verifier,
      resource: ADDRESS,
      client_id: "studio",
    });
    expect(await store.refreshToken(ADDRESS)).toBe(REFRESH);
    expect(pending()).toBeNull();
  });

  it("takes a sign-in code from the fragment hand-off with no click: the code is posted to the sign-in page the authorization waits at", async () => {
    const server = controlPlaneServer();
    const { signIn, store } = signInWith(server.fetchMock);

    await signIn.redeemSignInCode("tsc_good");

    expect(server.forms[0]).toEqual({ request: "r-1", code: "tsc_good" });
    expect(server.forms[1]).toMatchObject({ grant_type: "authorization_code", code: "oac-1" });
    expect(await signIn.isSignedIn()).toBe(true);
    expect(await store.refreshToken(ADDRESS)).toBe(REFRESH);

    const used = signInWith(controlPlaneServer().fetchMock);
    await expect(used.signIn.redeemSignInCode("tsc_used")).rejects.toThrow(/used or over/);
    expect(await used.signIn.isSignedIn()).toBe(false);
  });

  it("hands out the sign-in's own token once, then refreshes one audience at a time", async () => {
    const server = controlPlaneServer();
    const { signIn } = signInWith(server.fetchMock);
    await signIn.redeemSignInCode("tsc_good");

    expect((await signIn.token(ADDRESS)).accessToken).toBe("at-sign-in");
    expect((await signIn.token("http://k3x9q2.localhost:7700")).accessToken).toBe("at-http://k3x9q2.localhost:7700");
    expect(server.forms.at(-1)).toEqual({
      grant_type: "refresh_token",
      refresh_token: REFRESH,
      resource: "http://k3x9q2.localhost:7700",
      client_id: "studio",
    });
    expect((await signIn.token(ADDRESS)).accessToken).toBe(`at-${ADDRESS}`);
  });

  it("is signed out when the control plane refuses the refresh token, and never sends one naming another host", async () => {
    const server = controlPlaneServer();
    const { signIn, store } = signInWith(server.fetchMock);
    await store.key(ADDRESS);
    await store.setRefreshToken(ADDRESS, token("trt_", ADDRESS, "cmV2b2tlZA"));
    const changes = vi.fn();
    signIn.subscribe(changes);

    await expect(signIn.token(ADDRESS)).rejects.toThrow(/Your sign-in to This computer has ended/);
    expect(await signIn.isSignedIn()).toBe(false);
    expect(changes).toHaveBeenCalled();

    await store.setRefreshToken(ADDRESS, token("trt_", "https://elsewhere.test"));
    const asked = server.fetchMock.mock.calls.length;
    await expect(signIn.token(ADDRESS)).rejects.toBeInstanceOf(SignInRequiredError);
    expect(server.fetchMock.mock.calls.length).toBe(asked);
  });

  it("signs out by revoking the refresh token and forgetting it with the key", async () => {
    const server = controlPlaneServer();
    const { signIn, store } = signInWith(server.fetchMock);
    await signIn.redeemSignInCode("tsc_good");
    const key = await store.key(ADDRESS);

    await signIn.signOut();

    expect(server.forms.at(-1)).toEqual({ token: REFRESH, client_id: "studio" });
    expect(await signIn.isSignedIn()).toBe(false);
    expect((await store.key(ADDRESS)).publicJwk).not.toEqual(key.publicJwk);
  });
});
