import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lookupHubKey, readHubApiKeys } from "../src/hub/hub-api-key.js";
import { HubCredentialsFile } from "../src/hub/hub-credentials-file.js";

let directory: string;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "telo-hub-keys-"));
});
afterEach(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("TELO_HUB_API_KEY", () => {
  it("reads pairs separated by whitespace, splitting each at the first '='", () => {
    expect([...readHubApiKeys({ TELO_HUB_API_KEY: "  https://a.acme.test/=k1==\n\thttp://localhost:8040=k2 " })]).toEqual([
      ["https://a.acme.test", "k1=="],
      ["http://localhost:8040", "k2"],
    ]);
  });

  it.each([
    ["a bare key", "sk_secret"],
    ["a bare key ending in padding", "sk_secret=="],
    ["no address", "=sk_secret"],
    ["no key", "https://a.acme.test="],
    ["plain http off this machine", "http://a.acme.test=sk_secret"],
    ["credentials in the address", "https://u:sk_secret@a.acme.test=sk_secret"],
    ["one hub twice", "https://a.acme.test=sk_secret https://a.acme.test/=sk_secret"],
  ])("refuses %s, quoting none of it", (_what, value) => {
    let refusal: { code?: string; message?: string } = {};
    try {
      readHubApiKeys({ TELO_HUB_API_KEY: value });
    } catch (error) {
      refusal = error as typeof refusal;
    }
    expect(refusal.code).toBe("ERR_HUB_API_KEY_INVALID");
    expect(refusal.message).not.toContain("sk_secret");
  });
});

describe("the key of a hub", () => {
  const signIn = { apiKey: "kept", keyId: "apk_k", expiresAt: null, signedInAt: "2026-12-31T00:00:00.000Z" };

  it("is the environment's, else the kept sign-in's, else none, by exact address", async () => {
    const store = new HubCredentialsFile(directory);
    await store.update((document) => ({ ...document, hubs: { "https://a.acme.test": signIn } }));
    const env = { TELO_HUB_API_KEY: "https://a.acme.test=given" };

    expect(await lookupHubKey("https://a.acme.test", env, store)).toEqual({ source: "environment", apiKey: "given" });
    expect(await lookupHubKey("https://a.acme.test", {}, store)).toEqual({ source: "sign-in", apiKey: "kept", signIn });
    expect(await lookupHubKey("https://a.acme.test/api", env, store)).toBeNull();
  });

  it("keeps what this telo does not know in hub-credentials.json through a rewrite", async () => {
    const store = new HubCredentialsFile(directory);
    const written = { version: 1, later: { a: 1 }, hubs: { "https://a.acme.test": { ...signIn, note: "kept" } } };
    fs.writeFileSync(store.file, JSON.stringify(written));

    await store.update((document) => ({ ...document, hubs: { ...document.hubs, "https://b.acme.test": signIn } }));

    expect(JSON.parse(fs.readFileSync(store.file, "utf8"))).toEqual({
      ...written,
      hubs: { ...written.hubs, "https://b.acme.test": signIn },
    });
  });
});
