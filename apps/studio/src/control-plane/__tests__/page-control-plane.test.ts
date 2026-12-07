import { describe, expect, it, vi } from "vitest";

import { classifyDiscovery, DiscoveryMismatchError } from "../discovery";
import { authorizationAnswerOf, findPageControlPlane, signInCodeOf } from "../page-control-plane";

const ADDRESS = "https://telo.apps.test";
const DISCOVERY = {
  protocol: "telo-deploy",
  address: ADDRESS,
  name: "Acme",
  generations: [{ generation: 1, url: `${ADDRESS}/v1/` }],
  runner: `${ADDRESS}/runner/v1/`,
  features: ["sessions"],
  versionTypes: ["archive"],
  authorization: [
    { type: "oauth", issuer: ADDRESS, clientId: "studio", resource: ADDRESS, scopes: [] },
    { type: "sign-in-code", url: `${ADDRESS}/v1/sign-in-code` },
    { type: "token" },
  ],
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

describe("telling a control plane by its discovery", () => {
  it("is one when it lists itself as the oauth issuer for Studio, another host otherwise, and refused for another address", () => {
    expect(classifyDiscovery(ADDRESS, DISCOVERY)).toEqual({
      kind: "control-plane",
      controlPlane: { address: ADDRESS, name: "Acme", runner: `${ADDRESS}/runner/v1/`, oauth: { issuer: ADDRESS, clientId: "studio", resource: ADDRESS }, deploy: { url: `${ADDRESS}/v1/`, features: ["sessions"], versionTypes: ["archive"] } },
    });
    const cloud = { ...DISCOVERY, authorization: [{ type: "oauth", issuer: "https://accounts.test", clientId: "cli", resource: ADDRESS }] };
    expect(classifyDiscovery(ADDRESS, cloud)).toEqual({ kind: "other-host" });
    expect(() => classifyDiscovery(ADDRESS, { ...DISCOVERY, address: "https://evil.test" })).toThrow(DiscoveryMismatchError);
  });
});

describe("the page's control plane", () => {
  it("is the controlPlaneUrl /config.json names, else the origin that served the page, else the development build's", async () => {
    const named = vi.fn<typeof fetch>().mockResolvedValue(json(DISCOVERY));
    const found = await findPageControlPlane({ config: { controlPlaneUrl: `${ADDRESS}/`, accountsUrl: null }, origin: "https://studio.example.org", fetch: named });
    expect(found?.address).toBe(ADDRESS);
    expect(String(named.mock.calls[0]![0])).toBe(`${ADDRESS}/.well-known/telo-deploy`);

    const own = vi.fn<typeof fetch>().mockResolvedValue(json(DISCOVERY));
    expect((await findPageControlPlane({ config: null, origin: ADDRESS, fetch: own }))?.name).toBe("Acme");

    const devServer = vi.fn<typeof fetch>().mockResolvedValue(new Response("<!doctype html>", { headers: { "content-type": "text/html" } }));
    expect(await findPageControlPlane({ config: null, origin: "http://localhost:5173", fetch: devServer })).toBeNull();

    const development = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("<!doctype html>", { headers: { "content-type": "text/html" } }))
      .mockResolvedValueOnce(json(DISCOVERY));
    const fromBuild = await findPageControlPlane({ config: null, origin: "http://localhost:5173", fetch: development, developmentUrl: ADDRESS });
    expect(fromBuild?.address).toBe(ADDRESS);
  });
});

describe("what the address hands over", () => {
  it("takes a sign-in code out of the fragment, keeping the rest", () => {
    expect(signInCodeOf("#sign-in-code=tsc_abc")).toEqual({ code: "tsc_abc", rest: "" });
    expect(signInCodeOf("#a=1&sign-in-code=tsc_abc")).toEqual({ code: "tsc_abc", rest: "#a=1" });
    expect(signInCodeOf("#a=1")).toBeNull();
  });

  it("takes an authorization's answer out of the query, keeping the rest", () => {
    const taken = authorizationAnswerOf("?project=p&code=oac&state=s&iss=https%3A%2F%2Ftelo.apps.test");
    expect(Object.fromEntries(taken!.answer)).toEqual({ code: "oac", state: "s", iss: ADDRESS });
    expect(taken!.rest).toBe("?project=p");
    expect(authorizationAnswerOf("?code=only")).toBeNull();
  });
});
