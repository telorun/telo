import { endpointUrl, OciDigestMismatchError } from "@telorun/oci-client";
import { readFileSync } from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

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

const servers: http.Server[] = [];

/** A server answering as `handle` says, on a port of its own: the replies a registry gives only when it
 *  fails, which no working registry can be made to give. */
async function serving(handle: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<string> {
  const server = http.createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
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

  // The vectors name three places; each is served here by a loopback server, so every one is asked over HTTP.
  it.each(mirrors.fallback)("fallback: $id", async ({ value, registry, answers, asked, servedBy, failedAt }) => {
    const seen: string[] = [];
    const place = (name: string) =>
      serving((req, res) => {
        const answer = answers[seen.length];
        seen.push(name);
        if (answer === "unreachable") return void req.socket.destroy();
        res.writeHead(answer === "altered" ? 200 : answer).end(answer === "altered" || answer === 200 ? "{}" : undefined);
      });
    const hosts = {
      "http://one:5000": await place("http://one:5000"),
      "https://two.example": await place("https://two.example"),
      [`https://${registry}`]: await place(`https://${registry}`),
    };
    const local = (text: string) =>
      Object.entries(hosts).reduce(
        (rewritten, [address, host]) =>
          rewritten.replaceAll(address, `http://${host}`).replaceAll(address.replace(/^https?:\/\//, ""), host),
        text,
      );
    const named = (host: string) => Object.entries(hosts).find(([, local]) => `http://${local}` === host)![0];
    const registryHost = hosts[`https://${registry}`];
    // The digest of `{}`, or one those bytes are not.
    const digest = answers.includes("altered")
      ? `sha256:${"0".repeat(64)}`
      : "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a";
    const client = new OciPullClient(registryHost, "acme/tool", parseOciMirrors(local(value)));
    for (const read of [() => client.pullManifestDigested(digest), () => client.pullBlob(digest)]) {
      seen.length = 0;
      const pulled = await read().catch((error: unknown) => error);
      expect(seen).toEqual(asked);
      const by = (mirror?: string) => (mirror === undefined ? `https://${registry}` : named(mirror));
      if (failedAt !== undefined) {
        expect(pulled).toMatchObject({ askedOf: asked.map((address) => `http://${hosts[address]}`) });
        const failed = pulled as MirroredPullError;
        expect(by(failed.mirror)).toBe(failedAt);
        if (answers.includes("altered")) expect(failed.cause).toBeInstanceOf(OciDigestMismatchError);
      } else {
        expect(by((pulled as { mirror?: string }).mirror)).toBe(servedBy);
      }
    }
  });

  it("asks the next place for a digest or tags a mirror has none of, and keeps a mirror's empty tag list", async () => {
    let first: { status: number; body?: string } = { status: 404 };
    const seen: string[] = [];
    const one = await serving((_, res) => {
      seen.push("one");
      res.writeHead(first.status).end(first.body);
    });
    const two = await serving((req, res) => {
      seen.push("two");
      if (req.method === "HEAD") res.writeHead(200, { "docker-content-digest": "sha256:abc" }).end();
      else res.writeHead(200).end(JSON.stringify({ tags: ["1.0.0"] }));
    });
    const client = new OciPullClient("ghcr.example", "acme/tool", parseOciMirrors(`*=http://${one},http://${two}`));
    expect(await client.headManifest("1.0.0")).toBe("sha256:abc");
    first = { status: 410 };
    expect(await client.listTags()).toEqual(["1.0.0"]);
    first = { status: 200, body: JSON.stringify({ tags: null }) };
    expect(await client.listTags()).toEqual([]);
    expect(seen).toEqual(["one", "two", "one", "two", "one"]);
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
