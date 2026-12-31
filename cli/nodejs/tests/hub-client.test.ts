import { afterEach, describe, expect, it } from "vitest";

import { parseHubAddress, selectHubAddress } from "../src/hub/hub-address.js";
import { HubClient } from "../src/hub/hub-client.js";
import { HubRequestFailure } from "../src/hub/hub-request-failure.js";
import { FakeHub, type FakeHubAnswer } from "./__fixtures__/hub/fake-hub.js";

const hubs: FakeHub[] = [];
afterEach(async () => {
  await Promise.all(hubs.splice(0).map((each) => each.close()));
});

async function hub(options: Parameters<typeof FakeHub.start>[0] = {}): Promise<FakeHub> {
  const started = await FakeHub.start(options);
  hubs.push(started);
  return started;
}

const failureOf = (request: Promise<unknown>): Promise<HubRequestFailure> =>
  request.then(
    () => Promise.reject(new Error("the request succeeded")),
    (error: unknown) => {
      if (!(error instanceof HubRequestFailure)) throw error;
      return error;
    },
  );

describe("hub addresses", () => {
  it("takes the address given, else TELO_HUB_URL, else https://telo.sh, an empty one counting as unset", () => {
    expect(selectHubAddress("https://a.acme.test/", { TELO_HUB_URL: "https://b.acme.test" })).toBe("https://a.acme.test/");
    expect(selectHubAddress(undefined, { TELO_HUB_URL: "https://b.acme.test/" })).toBe("https://b.acme.test/");
    expect(selectHubAddress(undefined, { TELO_HUB_URL: "" })).toBe("https://telo.sh");
  });

  it("takes plain http off this machine for an anonymous hub only", () => {
    expect(parseHubAddress("http://hub.acme.test:8040/")).toEqual({ address: "http://hub.acme.test:8040", takesKey: false });
    expect(parseHubAddress("http://localhost:8040")).toEqual({ address: "http://localhost:8040", takesKey: true });
    expect(() => parseHubAddress("http://user:secret@hub.acme.test")).toThrow("credentials");
    expect(() => parseHubAddress("https://hub.acme.test//")).toThrow();
  });
});

describe("HubClient registration", () => {
  it("reads a status and registers, anonymously or with a key", async () => {
    const own = await hub({ keys: { k1: { id: "acme", keyId: "apk_1" } } });
    const client = new HubClient(own.url);
    const ref = "oci://ghcr.io/acme/sql";

    expect((await client.registrationStatus(ref)).status).toBe("unknown");
    expect(await client.register(ref)).toEqual({ ref, status: "pending" });
    await client.register(ref, { key: "k1" });
    expect((await client.registrationStatus(ref)).status).toBe("pending");

    expect(own.requests.map((request) => request.authorization)).toEqual([undefined, undefined, "Bearer k1", undefined]);
  });

  it.each<[string, FakeHubAnswer, Partial<HubRequestFailure>]>([
    ["a refused ref", { status: 400, body: { error: "no such module" } }, { failure: "refused", refused: "ref", temporary: false }],
    ["a refused key", { status: 401, body: { error: "refused" } }, { failure: "refused", refused: "key", temporary: false }],
    ["a rate limit", { status: 429, headers: { "retry-after": "600" }, body: { error: "slow down" } }, { failure: "temporary", retryAfterSeconds: 600 }],
    ["a rate limit until a date", { status: 429, headers: { "retry-after": "Wed, 21 Oct 2015 07:28:00 GMT" } }, { failure: "temporary", retryAfterSeconds: 0 }],
    ["an outage", { status: 503, body: { error: "registry down" } }, { failure: "temporary", temporary: true }],
    ["another server's answer", { status: 200, body: { hello: true } }, { failure: "unexpected", temporary: false }],
  ])("classifies %s", async (_what, answer, expected) => {
    const own = await hub({ respond: () => answer });
    const failure = await failureOf(new HubClient(own.url).register("oci://ghcr.io/acme/sql", { key: "k1" }));
    expect(failure).toMatchObject(expected);
  });

  it("follows no redirect, so a key reaches no other address", async () => {
    const elsewhere = await hub();
    const own = await hub({ respond: () => ({ status: 307, headers: { location: `${elsewhere.url}/register` } }) });

    const failure = await failureOf(new HubClient(own.url).register("oci://ghcr.io/acme/sql", { key: "k1" }));

    expect(failure.failure).toBe("unexpected");
    expect(elsewhere.requests).toEqual([]);
  });

  it("never prints the key a hub echoes", async () => {
    const own = await hub({ respond: () => ({ status: 401, body: { error: "bad key sk_secret_1" } }) });
    const failure = await failureOf(new HubClient(own.url).getAccess("sk_secret_1"));
    expect(failure.message).not.toContain("sk_secret_1");

    const echo = "you sent sk_secret_1";
    const friendly = await hub({
      respond: (request) =>
        request.method === "POST"
          ? { status: 202, body: { ref: echo, status: echo } }
          : {
              status: 200,
              body: { principal: { type: echo, id: echo }, keyId: echo, scopes: [echo], expiresAt: echo },
            },
    });
    const client = new HubClient(friendly.url);
    const answers = [
      await client.getAccess("sk_secret_1"),
      await client.register("oci://ghcr.io/acme/sql", { key: "sk_secret_1" }),
    ];
    expect(JSON.stringify(answers)).not.toContain("sk_secret_1");
  });

  it("obeys TELO_EGRESS", async () => {
    const own = await hub();
    const before = process.env.TELO_EGRESS;
    process.env.TELO_EGRESS = "public-only";
    try {
      const failure = await failureOf(new HubClient(own.url).discover());
      expect(failure).toMatchObject({ failure: "unreachable", temporary: false });
      expect(own.requests).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.TELO_EGRESS;
      else process.env.TELO_EGRESS = before;
    }
  });

  it("reports an unanswered request as unreachable and temporary, and a cancelled one as the caller's reason", async () => {
    const own = await hub();
    const reason = new Error("cancelled by the caller");
    await expect(new HubClient(own.url).discover({ signal: AbortSignal.abort(reason) })).rejects.toBe(reason);

    const { url } = own;
    await own.close();
    hubs.length = 0;
    expect(await failureOf(new HubClient(url).discover())).toMatchObject({ failure: "unreachable", temporary: true });
  });
});
