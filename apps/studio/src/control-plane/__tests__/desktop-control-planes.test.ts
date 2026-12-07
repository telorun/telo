import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IdentityProviderUnavailableError } from "../../run/runner-token";
import { indexedDbDesktopKeyStore, NoSignInKeyError } from "../desktop-key-store";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { ShellCommandError } from "../../run/shell-token-holder";
import { desktopControlPlaneIdentity, desktopShell, signInThroughShell } from "../desktop-control-planes";

const ADDRESS = "https://telo.lab.test";
const TOKEN_ENDPOINT = `${ADDRESS}/oauth/token`;
const PIN = "4eb996d72bb880dff819f546302b8596a3eaa73511bb6c8c5a2b750ac6f3008b";

function decoded(part: string): Record<string, unknown> {
  const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4))) as Record<string, unknown>;
}

const proofOf = (call: unknown[]) => (call[1] as { proof: string | null }).proof;
const header = (proof: string) => decoded(proof.split(".")[0]!);
const claims = (proof: string) => decoded(proof.split(".")[1]!);

describe("the desktop shell's control plane tokens", () => {
  beforeEach(() => invoke.mockReset());

  it("signs in with a new key, proving it for the token endpoint with the nonce the shell hands back, and keeps the key only once a token is answered", async () => {
    const keys = indexedDbDesktopKeyStore(() => new IDBFactory());
    invoke
      // the endpoint to sign for
      .mockResolvedValueOnce({ status: "proofRequired", tokenEndpoint: TOKEN_ENDPOINT, nonce: null })
      // the browser's authorization is done; the code waits for a fresh proof with the nonce
      .mockResolvedValueOnce({ status: "proofRequired", tokenEndpoint: TOKEN_ENDPOINT, nonce: "n-1" })
      .mockResolvedValueOnce({ status: "token", accessToken: "at", expiresIn: 300 });

    await signInThroughShell({ address: ADDRESS, title: "Lab", ca: PIN }, keys);

    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      "control_plane_sign_in",
      "control_plane_sign_in",
      "control_plane_sign_in",
    ]);
    expect(invoke.mock.calls[0]![1]).toEqual({ address: ADDRESS, title: "Lab", ca: PIN, proof: null });
    const [first, second] = [proofOf(invoke.mock.calls[1]!)!, proofOf(invoke.mock.calls[2]!)!];
    for (const proof of [first, second]) {
      expect(claims(proof)).toMatchObject({ htm: "POST", htu: TOKEN_ENDPOINT });
      expect(claims(proof).ath).toBeUndefined();
    }
    expect(claims(first).nonce).toBeUndefined();
    expect(claims(second).nonce).toBe("n-1");
    expect(header(second).jwk).toEqual(header(first).jwk);
    expect((await keys.key(ADDRESS)).publicJwk).toEqual(header(first).jwk);
  });

  it("leaves the key of the sign-in before when a sign-in fails", async () => {
    const keys = indexedDbDesktopKeyStore(() => new IDBFactory());
    const before = await keys.candidate(ADDRESS);
    await keys.commit(ADDRESS);
    invoke
      .mockResolvedValueOnce({ status: "proofRequired", tokenEndpoint: TOKEN_ENDPOINT, nonce: null })
      .mockRejectedValueOnce({ code: "authorization_denied", message: "The identity provider did not complete the sign-in: access_denied" });

    const refusal = await signInThroughShell({ address: ADDRESS, title: "Lab", ca: null }, keys).catch((err: unknown) => err);

    expect(refusal).toBeInstanceOf(ShellCommandError);
    expect((refusal as ShellCommandError).code).toBe("authorization_denied");
    expect((await keys.key(ADDRESS)).publicJwk).toEqual(before.publicJwk);
  });

  it("refreshes through the shell with a proof of the control plane's key, and binds every request to that key", async () => {
    const keys = indexedDbDesktopKeyStore(() => new IDBFactory());
    const key = await keys.candidate(ADDRESS);
    await keys.commit(ADDRESS);
    const front = "https://s-1.telo.lab.test";
    invoke
      .mockResolvedValueOnce({ status: "proofRequired", tokenEndpoint: TOKEN_ENDPOINT, nonce: null })
      .mockResolvedValueOnce({ status: "token", accessToken: "at-front", expiresIn: 300 });

    const headers = await desktopControlPlaneIdentity(ADDRESS, keys).credentials(front).headers({ method: "GET", url: `${front}/v1/x` });

    expect(invoke.mock.calls.map(([command, args]) => [command, (args as { address: string; resource: string }).resource])).toEqual([
      ["control_plane_token", front],
      ["control_plane_token", front],
    ]);
    expect((invoke.mock.calls[1]![1] as { address: string }).address).toBe(ADDRESS);
    expect(header(proofOf(invoke.mock.calls[1]!)!).jwk).toEqual(key.publicJwk);
    expect(headers.authorization).toBe("DPoP at-front");
    expect(header(headers.dpop!).jwk).toEqual(key.publicJwk);
    expect(claims(headers.dpop!)).toMatchObject({ htm: "GET", htu: `${front}/v1/x` });
  });

  it("reads the shell's refusals by their code", async () => {
    invoke.mockRejectedValueOnce({ code: "control_plane_unreachable", message: "Lab could not be reached" });
    await expect(desktopShell.list()).rejects.toBeInstanceOf(IdentityProviderUnavailableError);
    invoke.mockRejectedValueOnce({ code: "sign_in_required", message: "Sign in to Lab to deploy and run there." });
    await expect(desktopShell.signOut(ADDRESS)).rejects.toMatchObject({ code: "sign_in_required" });
  });
});

describe("the desktop webview's sign-in keys", () => {
  it("holds a candidate apart until it is committed, across page loads, and forgets both", async () => {
    const factory = new IDBFactory();
    const keys = indexedDbDesktopKeyStore(() => factory);
    await expect(keys.key(ADDRESS)).rejects.toBeInstanceOf(NoSignInKeyError);
    const candidate = await keys.candidate(ADDRESS);
    await expect(keys.key(ADDRESS)).rejects.toBeInstanceOf(NoSignInKeyError);
    await keys.commit(ADDRESS);
    expect((await indexedDbDesktopKeyStore(() => factory).key(ADDRESS)).publicJwk).toEqual(candidate.publicJwk);
    await expect(keys.commit(ADDRESS)).rejects.toThrow(/no sign-in key under way/);
    await keys.forget(ADDRESS);
    await expect(keys.key(ADDRESS)).rejects.toBeInstanceOf(NoSignInKeyError);
  });
});
