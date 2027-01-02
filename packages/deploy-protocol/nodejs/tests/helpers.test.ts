import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as protocol from "../src/index.js";
import { read } from "./vectors.js";

const tokens = read("conformance/tokens.json");
const addresses = read("conformance/addresses.json");
const headers = read("conformance/headers.json");

const roles = read("conformance/roles.json");

const named = (vectors: any[]): [string, any][] => vectors.map((vector) => [vector.name ?? vector.text, vector]);

describe("tokens", () => {
  it.each(named(tokens.valid))("%s", (_, { text, content, reencodes }: any) => {
    expect(protocol.decodeToken(text)).toEqual(content);
    if (reencodes !== false) expect(protocol.encodeToken(content)).toBe(text);
  });

  it.each(named(tokens.invalid))("refuses %s", (_, { text }) => {
    let refused: unknown;
    try {
      protocol.decodeToken(text);
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(protocol.TokenError);
    if (text.length > 8) expect((refused as Error).message).not.toContain(text.slice(4));
  });

  it.each(named(tokens.several))("several: %s", (_, { text, addresses: expected, refused }: any) => {
    if (refused) expect(() => protocol.decodeTokens(text)).toThrow(protocol.TokenError);
    else expect(protocol.decodeTokens(text).map(({ content }) => content.address)).toEqual(expected);
  });
});

describe("effective roles", () => {
  it.each(named(roles))("%s", (_, { sources, place, role }: any) => expect(protocol.effectiveRole(sources, place)).toBe(role));
});

const authorities = read("conformance/authorities.json");

describe("authorities", () => {
  it.each(named(authorities.files))("%s", (_, { pem, fingerprints }: any) => {
    const read = protocol.readCertificates(pem)?.map((der) => createHash("sha256").update(der).digest("hex")) ?? null;
    expect(read).toEqual(fingerprints);
  });

  it.each<any>(authorities.urls)("$address", ({ address, url }) => expect(protocol.certificatesUrl(address)).toBe(url));
});

describe("addresses", () => {
  it.each(named(addresses.addresses))("%s", (_, { text, normalized, discovery, refused }: any) => {
    if (refused) return void expect(() => protocol.normalizeAddress(text)).toThrow(protocol.InvalidAddressError);
    expect(protocol.normalizeAddress(text)).toBe(normalized);
    expect(protocol.discoveryUrl(text)).toBe(discovery);
  });

  it.each<any>(addresses.same)("$left and $right", ({ left, right, same }) => expect(protocol.sameAddress(left, right)).toBe(same));
  it.each<any>(addresses.origins)("$address and $url", ({ address, url, shares }) => expect(protocol.sharesOrigin(address, url)).toBe(shares));
  it.each<any>(addresses.repositories)("$text", ({ text, stored }) => expect(protocol.withoutCredentials(text)).toBe(stored));
});

describe("headers", () => {
  it.each<any>(headers.etags)("If-Match $text", ({ text, version }) => expect(protocol.versionOfEtag(text)).toBe(version));
  it.each<any>(headers.idempotencyKeys)("Idempotency-Key $text", ({ text, valid }) => expect(protocol.isIdempotencyKey(text)).toBe(valid));
  it.each<any>(headers.retryAfter)("Retry-After $text", ({ now, text, milliseconds }) => expect(protocol.retryAfter(text, new Date(now))).toBe(milliseconds));
  it.each<any>(headers.problems)("$name", ({ status, contentType, body, problem }) => expect(protocol.parseProblem({ status, contentType, body })).toEqual(problem));
});

describe("event streams", () => {
  it.each(named(read("conformance/event-stream.json")))("%s", (_, { chunks, events, lastEventId }) => {
    const bytes = new TextEncoder().encode(chunks.join(""));
    for (const parts of [chunks.map((chunk: string) => new TextEncoder().encode(chunk)), [...bytes].map((byte) => Uint8Array.of(byte))]) {
      const decoder = new protocol.EventStreamDecoder();
      expect(parts.flatMap((part: Uint8Array) => decoder.push(part))).toEqual(events);
      expect(decoder.lastEventId).toBe(lastEventId);
    }
  });

  it("reads what it writes", () => {
    const text = protocol.encodeEvent({ id: 3, data: { text: "a\nb" } }) + protocol.encodeComment();
    expect(new protocol.EventStreamDecoder().push(new TextEncoder().encode(text))).toEqual([{ id: "3", data: '{"text":"a\\nb"}' }]);
    expect(() => protocol.encodeEvent({ id: "a\nb", data: 1 })).toThrow(TypeError);
  });
});

describe("the request table", () => {
  it("has the ten required requests and advertises the rest", () => {
    expect(protocol.REQUESTS.filter(({ feature }) => feature === null).map(({ id }) => id)).toEqual(["discover", "getAccess", "lookup", "listProjects", "listStages", "listApps", "getEnvironment", "listDeployments", "createDeployment", "getDeployment"]);
    const used = new Set([...protocol.REQUESTS.map(({ feature }) => feature), ...protocol.MEMBER_FEATURES.map(({ feature }) => feature)]);
    expect(Object.keys(protocol.FEATURES).filter((feature) => !used.has(feature))).toEqual([]);
    expect(protocol.servedRequests(["promote"])).toHaveLength(11);
  });

  it("prefers a literal segment to a parameter, and reads an encoded one", () => {
    expect(protocol.matchRequest("PUT", "projects/p/stages/order")?.request.id).toBe("setStageOrder");
    expect(protocol.matchRequest("GET", "environments/e/needs/a%2Fb")?.parameters).toEqual({ environment: "e", need: "a/b" });
    for (const path of ["environments//needs/x", "environments/e/needs/%zz", "nothing", ".well-known/telo-deploy"]) expect(protocol.matchRequest("GET", path)).toBeNull();
  });

  it("builds no URL that would be another request", () => {
    const base = "https://h.example/deploy/v1";
    expect(protocol.requestUrl(base, "getNeed", { environment: "e", need: "../x" })).toBe(`${base}/environments/e/needs/..%2Fx`);
    expect(() => protocol.requestUrl(base, "getNeed", { environment: "e", need: ".." })).toThrow(TypeError);
    expect(() => protocol.requestUrl(base, "getNeed", { environment: "e" })).toThrow(TypeError);
    expect(() => protocol.requestUrl(base, "listApps", { project: "p" }, { nothing: "x" })).toThrow(TypeError);
    expect(protocol.requestUrl(base, "streamLogs", { environment: "e" }, { instance: ["a", "b"], tail: 5 })).toBe(`${base}/environments/e/logs?instance=a&instance=b&tail=5`);
  });

  it("names the features a request takes that are not served", () => {
    expect(protocol.missingFeatures("createDeployment", { body: { version: { type: "archive" } } }, [])).toEqual(["archives"]);
    expect(protocol.missingFeatures("createDeployment", { body: { version: { type: "oci" } } }, [])).toEqual([]);
    expect(protocol.missingFeatures("createStage", { body: { protected: true, placement: { kind: "subscription" } } }, ["stages.create"])).toEqual(["stages.protected", "placements.subscription"]);
    expect(protocol.missingFeatures("deleteApp", { query: { purge: true } }, ["apps.create"])).toEqual(["purge"]);
    expect(protocol.missingFeatures("deleteApp", { query: { purge: false } }, ["apps.create"])).toEqual([]);
    expect(protocol.missingFeatures("scale", { body: { scaleToZero: true } }, ["scale"])).toEqual(["scale.toZero"]);
    expect(protocol.missingFeatures("scale", { body: { replicas: 2 } }, ["scale"])).toEqual([]);
    expect(protocol.missingFeatures("setNeed", { body: { offering: "postgres" } }, ["needs"])).toEqual(["needOfferings"]);
    expect(protocol.missingFeatures("setNeed", { body: { values: { url: "x" } } }, ["needs"])).toEqual([]);
  });
});

describe("the rest", () => {
  it("orders the roles", () => {
    expect([protocol.permits("admin", "deployer"), protocol.permits("viewer", "deployer"), protocol.permits("owner", "viewer"), protocol.permits(null, "viewer")]).toEqual([true, false, false, false]);
  });

  it("makes ids of the one shape", () => {
    expect(protocol.idFrom("project", new Uint8Array(16))).toBe(`prj_${"0".repeat(22)}`);
    expect(protocol.isId(protocol.idFrom("environment", new Uint8Array(16).fill(255)))).toBe(true);
    expect(["prj_7Qk2", "project_00000000", "prj_0000-000"].some(protocol.isId)).toBe(false);
  });

  it("answers a problem with a status of its code", () => {
    expect(protocol.problem("archive_missing", "No.", { extensions: { digest: "d" } })).toMatchObject({ status: 409, code: "archive_missing", detail: "No.", digest: "d" });
    expect(() => protocol.problem("archive_missing", undefined, { status: 400 })).toThrow(TypeError);
    expect([429, 502, 503, 504, 500, 409].filter(protocol.isRetryable)).toEqual([429, 502, 503, 504]);
  });

  it("imports nothing of Node outside the fixture host's listener", () => {
    const files = readdirSync(new URL("../src", import.meta.url), { recursive: true, encoding: "utf8" }).map((path) => path.replaceAll("\\", "/")).filter((path) => path.endsWith(".ts") && path !== "fixture-host/listen.ts");
    for (const path of files) expect(readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8"), path).not.toMatch(/from "node:|\bBuffer\b|\bprocess\./);
  });
});
