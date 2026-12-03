import { endpointUrl, OciDigestMismatchError } from "@telorun/oci-client";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseSourceMirror } from "../src/bundle/source-mirror.js";
import { parseOciMirrors } from "../src/transports/oci/oci-mirrors.js";
import { MirroredPullError, OciPullClient, pullInOrder, type PullPlace } from "../src/transports/oci/oci-pull-client.js";

type Answer = number | "unreachable" | "altered";

const { mirrors, sources } = JSON.parse(
  readFileSync(new URL("../../registry-mirror-conformance/vectors.json", import.meta.url), "utf8"),
) as {
  mirrors: {
    places: { id: string; value: string | null; registry: string; places: { address: string; mirror: boolean; url: string }[] }[];
    refusals: { id: string; value: string; message: string }[];
    fallback: {
      id: string;
      value: string;
      registry: string;
      answers: Answer[];
      asked: string[];
      servedBy?: string;
      failedAt?: string;
    }[];
  };
  sources: {
    requests: { id: string; value: string | null; url: string; request: string | null }[];
    refusals: { id: string; value: string; message: string }[];
  };
};

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.DOCKER_CONFIG;
});

const addressOf = (e: { origin: string; prefix?: string }) => (e.prefix ? `${e.origin}/${e.prefix}` : e.origin);

describe("TELO_OCI_MIRRORS", () => {
  it.each(mirrors.places)("places: $id", ({ value, registry, places }) => {
    const endpoints = parseOciMirrors(value ?? undefined).endpointsOf(registry);
    expect(
      endpoints.map((endpoint) => ({
        address: addressOf(endpoint),
        mirror: endpoint.namespace !== undefined,
        url: endpointUrl(endpoint, "acme/tool", "manifests/1.0.0"),
      })),
    ).toEqual(places);
  });

  it.each(mirrors.refusals)("refuses: $id", ({ value, message }) => {
    expect(() => parseOciMirrors(value)).toThrow(expect.objectContaining({ code: "ERR_OCI_MIRRORS_INVALID", message }));
  });

  it.each(mirrors.fallback)("fallback: $id", async ({ value, registry, answers, asked, servedBy, failedAt }) => {
    process.env.DOCKER_CONFIG = "/nonexistent/telo-oci-test";
    const endpoints = parseOciMirrors(value).endpointsOf(registry);
    const seen: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const answer = answers[seen.length];
      const origin = new URL(String(input)).origin;
      seen.push(endpoints.map(addressOf).find((address) => address.startsWith(origin))!);
      if (answer === "unreachable") throw new TypeError("fetch failed");
      if (answer === "altered" || answer === 200) return new Response("{}");
      return new Response(null, { status: answer });
    });
    // The digest of `{}`, or one those bytes are not.
    const digest = answers.includes("altered")
      ? `sha256:${"0".repeat(64)}`
      : "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a";
    const client = new OciPullClient(registry, "acme/tool", parseOciMirrors(value));
    for (const read of [() => client.pullManifestDigested(digest), () => client.pullBlob(digest)]) {
      seen.length = 0;
      const pulled = await read().catch((error: unknown) => error);
      expect(seen).toEqual(asked);
      if (failedAt !== undefined) {
        expect(pulled).toMatchObject({ askedOf: asked });
        const failed = pulled as MirroredPullError;
        expect(failed.mirror ?? `https://${registry}`).toBe(failedAt);
        if (answers.includes("altered")) expect(failed.cause).toBeInstanceOf(OciDigestMismatchError);
      } else {
        expect((pulled as { mirror?: string }).mirror ?? `https://${registry}`).toBe(servedBy);
      }
    }
  });

  it("asks the next place for a digest or tags a mirror has none of, and keeps a mirror's empty tag list", async () => {
    process.env.DOCKER_CONFIG = "/nonexistent/telo-oci-test";
    const seen: string[] = [];
    let first: Response;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      seen.push(url.origin);
      if (url.origin === "http://one:5000") return first;
      return init?.method === "HEAD"
        ? new Response(null, { headers: { "docker-content-digest": "sha256:abc" } })
        : new Response(JSON.stringify({ tags: ["1.0.0"] }));
    });
    const client = new OciPullClient("ghcr.example", "acme/tool", parseOciMirrors("*=http://one:5000,https://two.example"));
    first = new Response(null, { status: 404 });
    expect(await client.headManifest("1.0.0")).toBe("sha256:abc");
    first = new Response(null, { status: 410 });
    expect(await client.listTags()).toEqual(["1.0.0"]);
    first = new Response(JSON.stringify({ tags: null }));
    expect(await client.listTags()).toEqual([]);
    expect(seen).toEqual(["http://one:5000", "https://two.example", "http://one:5000", "https://two.example", "http://one:5000"]);
  });

  it("fails a registry asked with no mirrors with its own error unchanged", async () => {
    const failure = new Error("the registry's own");
    const place: PullPlace<null> = { client: null, address: "https://ghcr.example", mirror: false };
    await expect(pullInOrder([place], () => Promise.reject(failure))).rejects.toBe(failure);
  });
});

describe("TELO_SOURCE_MIRROR", () => {
  it.each(sources.requests)("requests: $id", ({ value, url, request }) => {
    expect(parseSourceMirror(value ?? undefined)?.requestFor(url) ?? null).toBe(request);
  });

  it.each(sources.refusals)("refuses: $id", ({ value, message }) => {
    expect(() => parseSourceMirror(value)).toThrow(
      expect.objectContaining({ code: "ERR_SOURCE_MIRROR_INVALID", message }),
    );
  });
});
