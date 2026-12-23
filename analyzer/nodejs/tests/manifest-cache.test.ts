import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ManifestCacheSource,
  isHttpsModuleRef,
  manifestCacheKey,
  manifestCacheUrl,
  ociManifestCacheCoords,
  urlManifestCacheCoords,
} from "../src/sources/manifest-cache.js";
import {
  IntegrityError,
  ManifestNotFoundError,
  sha256Base64Url,
} from "../src/sources/integrity.js";

const manifest = "kind: Telo.Library\nmetadata:\n  name: s3\n  version: 1.2.0\n";

describe("manifestCacheKey digest spelling", () => {
  const hex = "ab".repeat(32);
  const base = { transport: "oci", host: "ghcr.io", path: "a/b" };

  it("spells a digest folder sha256-<hex>, with nested files beneath it", () => {
    expect(manifestCacheKey({ ...base, version: `sha256:${hex}` })).toBe(
      `oci/ghcr.io/a/b/sha256-${hex}/telo.yaml`,
    );
    expect(manifestCacheKey({ ...base, version: `sha256:${hex}`, file: "chat/telo.yaml" })).toBe(
      `oci/ghcr.io/a/b/sha256-${hex}/chat/telo.yaml`,
    );
  });

  it("refuses a tag spelled like the digest folder and keeps shorter sha256- tags", () => {
    expect(manifestCacheKey({ ...base, version: `sha256-${hex}` })).toBeNull();
    expect(manifestCacheKey({ ...base, version: "sha256-abc" })).toBe("oci/ghcr.io/a/b/sha256-abc/telo.yaml");
  });
});

describe("manifestCacheKey", () => {
  it("builds <transport>/<host>/<path…>/<version>/telo.yaml", () => {
    expect(
      manifestCacheKey({ transport: "oci", host: "ghcr.io", path: "aws/telo-s3", version: "1.2.0" }),
    ).toBe("oci/ghcr.io/aws/telo-s3/1.2.0/telo.yaml");
  });

  it("nests a multi-segment OCI repo path as prefixes", () => {
    expect(
      manifestCacheKey({
        transport: "oci",
        host: "ghcr.io",
        path: "telorun/integrations/jetbrains/youtrack",
        version: "2.1.0",
      }),
    ).toBe("oci/ghcr.io/telorun/integrations/jetbrains/youtrack/2.1.0/telo.yaml");
  });

  it("rejects traversal and empty segments", () => {
    expect(manifestCacheKey({ transport: "oci", host: "ghcr.io", path: "../etc", version: "1.0.0" })).toBeNull();
    expect(manifestCacheKey({ transport: "oci", host: "ghcr.io", path: "a//b", version: "1.0.0" })).toBeNull();
    expect(manifestCacheKey({ transport: "oci", host: "", path: "aws/s3", version: "1.0.0" })).toBeNull();
    expect(manifestCacheKey({ transport: "oci", host: "ghcr.io", path: "aws/s3", version: "." })).toBeNull();
    expect(manifestCacheKey({ transport: "oci", host: "ghcr.io", path: "aws/s3", version: "1/0" })).toBeNull();
  });
});

describe("ociManifestCacheCoords", () => {
  it("parses a tagged oci ref", () => {
    expect(ociManifestCacheCoords("oci://ghcr.io/aws/telo-s3@1.2.0")).toEqual({
      transport: "oci",
      host: "ghcr.io",
      path: "aws/telo-s3",
      version: "1.2.0",
    });
  });

  it("tolerates an inline integrity fragment", () => {
    expect(ociManifestCacheCoords("oci://ghcr.io/aws/telo-s3@1.2.0#sha256-abc123")).toEqual({
      transport: "oci",
      host: "ghcr.io",
      path: "aws/telo-s3",
      version: "1.2.0",
    });
  });

  it("returns null without an explicit tag", () => {
    // Defaulted `latest` is not addressable — the cache is keyed by enumerated tags.
    expect(ociManifestCacheCoords("oci://ghcr.io/aws/telo-s3")).toBeNull();
    // A digest reference is not a human version tag.
    expect(ociManifestCacheCoords("oci://ghcr.io/aws/telo-s3@sha256:deadbeef")).toBeNull();
    // Non-OCI refs are never claimed.
    expect(ociManifestCacheCoords("./sibling/telo.yaml")).toBeNull();
    expect(ociManifestCacheCoords("https://example.com/telo.yaml")).toBeNull();
  });

  it("accepts an explicit @latest tag", () => {
    expect(ociManifestCacheCoords("oci://ghcr.io/aws/telo-s3@latest")?.version).toBe("latest");
  });
});

describe("manifestCacheUrl", () => {
  it("builds the full URL from a ref", () => {
    expect(manifestCacheUrl("oci://ghcr.io/aws/telo-s3@1.2.0", "https://cache.test")).toBe(
      "https://cache.test/oci/ghcr.io/aws/telo-s3/1.2.0/telo.yaml",
    );
  });

  it("respects a custom base URL and trims trailing slashes", () => {
    expect(manifestCacheUrl("oci://ghcr.io/aws/telo-s3@1.2.0", "http://localhost:8080/")).toBe(
      "http://localhost:8080/oci/ghcr.io/aws/telo-s3/1.2.0/telo.yaml",
    );
  });

  it("returns null for an unaddressable ref", () => {
    expect(manifestCacheUrl("oci://ghcr.io/aws/telo-s3", "https://cache.test")).toBeNull();
  });
});

describe("ManifestCacheSource", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubFetch(text: string, ok = true, status = ok ? 200 : 404, statusText = ok ? "OK" : "Not Found") {
    const fetchMock = vi.fn(async () => ({
      ok,
      status,
      statusText,
      arrayBuffer: async () => new TextEncoder().encode(text).buffer,
    }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("claims every oci ref (unaddressable ones get read()'s actionable error), nothing else", () => {
    const source = new ManifestCacheSource(["http://cache.test"]);
    expect(source.supports("oci://ghcr.io/aws/telo-s3@1.2.0")).toBe(true);
    expect(source.supports("oci://ghcr.io/aws/telo-s3")).toBe(true);
    expect(source.supports("oci://ghcr.io/aws/telo-s3@sha256:deadbeef")).toBe(true);
    expect(source.supports("./sibling/telo.yaml")).toBe(false);
    expect(source.supports("https://example.com/telo.yaml")).toBe(false);
  });

  it("reads from the deterministic cache key and returns the canonical oci source", async () => {
    const fetchMock = stubFetch(manifest);
    const source = new ManifestCacheSource(["http://cache.test"]);
    const result = await source.read("oci://ghcr.io/aws/telo-s3@1.2.0");
    expect(fetchMock).toHaveBeenCalledWith("http://cache.test/oci/ghcr.io/aws/telo-s3/1.2.0/telo.yaml");
    expect(result.text).toBe(manifest);
    expect(result.source).toBe("oci://ghcr.io/aws/telo-s3@1.2.0");
  });

  it("verifies a pinned ref against the fetched bytes", async () => {
    stubFetch(manifest);
    const source = new ManifestCacheSource(["http://cache.test"]);
    const hash = await sha256Base64Url(new TextEncoder().encode(manifest));
    const result = await source.read(`oci://ghcr.io/aws/telo-s3@1.2.0#sha256-${hash}`);
    expect(result.text).toBe(manifest);
  });

  it("throws IntegrityError when a pinned ref's bytes moved", async () => {
    stubFetch("kind: Telo.Library\nmetadata: { name: tampered }\n");
    const source = new ManifestCacheSource(["http://cache.test"]);
    const hash = await sha256Base64Url(new TextEncoder().encode(manifest));
    const error = await source.read(`oci://ghcr.io/aws/telo-s3@1.2.0#sha256-${hash}`).catch((e) => e);
    expect(error).toBeInstanceOf(IntegrityError);
    expect(error).not.toBeInstanceOf(ManifestNotFoundError);
  });

  it("surfaces a fetch failure with the cache URL", async () => {
    stubFetch("", false);
    const source = new ManifestCacheSource(["http://cache.test"]);
    await expect(source.read("oci://ghcr.io/aws/telo-s3@1.2.0")).rejects.toThrow(
      /404.*http:\/\/cache\.test\/oci\/ghcr\.io\/aws\/telo-s3\/1\.2\.0\/telo\.yaml/,
    );
  });

  it.each([
    [404, "Not Found"],
    [410, "Gone"],
  ] as const)("throws ManifestNotFoundError on %i, naming the fetched URL", async (status, statusText) => {
    stubFetch("", false, status, statusText);
    const source = new ManifestCacheSource(["http://cache.test"]);
    const error = await source.read("oci://ghcr.io/aws/telo-s3@1.2.0").catch((e) => e);
    expect(error).toBeInstanceOf(ManifestNotFoundError);
    expect(error).toMatchObject({
      url: "http://cache.test/oci/ghcr.io/aws/telo-s3/1.2.0/telo.yaml",
      status,
    });
    expect(error.message).toMatch(
      new RegExp(`${status}.*http://cache\\.test/oci/ghcr\\.io/aws/telo-s3/1\\.2\\.0/telo\\.yaml`),
    );
  });

  it("keeps any other non-OK status a plain Error", async () => {
    stubFetch("", false, 500, "Internal Server Error");
    const source = new ManifestCacheSource(["http://cache.test"]);
    const error = await source.read("oci://ghcr.io/aws/telo-s3@1.2.0").catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ManifestNotFoundError);
    expect(error.message).toMatch(/500 Internal Server Error/);
  });

  it("rejects an unaddressable ref with an actionable message", async () => {
    const source = new ManifestCacheSource(["http://cache.test"]);
    await expect(source.read("oci://ghcr.io/aws/telo-s3")).rejects.toThrow(/explicit version tag/);
  });

  it("resolves relative sibling imports against the repo path", () => {
    const source = new ManifestCacheSource(["http://cache.test"]);
    expect(source.resolveRelative("oci://ghcr.io/aws/my-app@1.0.0", "../lib")).toBe("oci://ghcr.io/aws/lib");
    expect(
      source.resolveRelative("oci://ghcr.io/aws/my-app@1.0.0", "oci://ghcr.io/telorun/console@0.9.0"),
    ).toBe("oci://ghcr.io/telorun/console@0.9.0");
  });
});

describe("isHttpsModuleRef", () => {
  it("accepts https, rejects plaintext http and other transports", () => {
    expect(isHttpsModuleRef("https://example.com/lib/telo.yaml")).toBe(true);
    expect(isHttpsModuleRef("https://example.com/lib/telo.yaml#sha256-abc")).toBe(true);
    expect(isHttpsModuleRef("http://example.com/lib/telo.yaml")).toBe(false);
    expect(isHttpsModuleRef("oci://ghcr.io/aws/telo-s3@1.2.0")).toBe(false);
    expect(isHttpsModuleRef("./sibling/telo.yaml")).toBe(false);
  });
});

describe("urlManifestCacheCoords", () => {
  it("keys off the URL path, with the version supplied by the caller", () => {
    expect(
      urlManifestCacheCoords(
        "https://raw.githubusercontent.com/telorun/telo/main/modules/console/telo.yaml",
        "0.10.0",
      ),
    ).toEqual({
      transport: "url",
      host: "raw.githubusercontent.com",
      path: "telorun/telo/main/modules/console",
      version: "0.10.0",
    });
  });

  it("drops a trailing telo.yaml so the key does not duplicate the filename", () => {
    const coords = urlManifestCacheCoords("https://example.com/lib/telo.yaml", "1.0.0");
    expect(manifestCacheKey(coords!)).toBe("url/example.com/lib/1.0.0/telo.yaml");
  });

  it("tolerates the inline integrity fragment", () => {
    expect(
      urlManifestCacheCoords("https://example.com/lib/telo.yaml#sha256-abc123", "1.0.0")?.path,
    ).toBe("lib");
  });

  it("keeps a non-default trailing filename as a path segment", () => {
    expect(urlManifestCacheCoords("https://example.com/lib/module.yaml", "1.0.0")?.path).toBe(
      "lib/module.yaml",
    );
  });

  it("rejects plaintext http", () => {
    expect(urlManifestCacheCoords("http://example.com/lib/telo.yaml", "1.0.0")).toBeNull();
  });

  it("rejects a query — two distinct URLs would collide onto one key", () => {
    expect(urlManifestCacheCoords("https://example.com/lib/telo.yaml?ref=main", "1.0.0")).toBeNull();
  });

  it("rejects userinfo — the authority is not what it appears to be", () => {
    expect(urlManifestCacheCoords("https://evil.com@internal/lib/telo.yaml", "1.0.0")).toBeNull();
  });

  it("rejects a URL with no path to key on", () => {
    expect(urlManifestCacheCoords("https://example.com/", "1.0.0")).toBeNull();
    expect(urlManifestCacheCoords("https://example.com/telo.yaml", "1.0.0")).toBeNull();
  });

  it("normalizes traversal away via URL parsing, so it cannot escape the key space", () => {
    expect(
      manifestCacheKey(urlManifestCacheCoords("https://example.com/a/../b/telo.yaml", "1.0.0")!),
    ).toBe("url/example.com/b/1.0.0/telo.yaml");
  });
});

describe("ManifestCacheSource over several caches", () => {
  const ref = "oci://ghcr.io/aws/telo-s3@1.2.0";
  const key = "oci/ghcr.io/aws/telo-s3/1.2.0/telo.yaml";
  // One server, one cache per first path segment: `hit`, or the status it answers.
  let server: http.Server;
  let origin: string;
  let asked: string[];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const cache = req.url!.split("/")[1];
      asked.push(cache);
      if (cache === "hit") res.writeHead(200).end(manifest);
      else res.writeHead(Number(cache)).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  beforeEach(() => {
    asked = [];
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const caches = (...names: string[]) => new ManifestCacheSource(names.map((name) => `${origin}/${name}`));

  it("throws without a base", () => {
    expect(() => new ManifestCacheSource([])).toThrow("a manifest cache source needs at least one base");
  });

  it.each(["404", "410"])("asks the next cache, in order, after a %s, and stops at the first hit", async (status) => {
    expect((await caches(status, "hit", "503").read(ref)).text).toBe(manifest);
    expect(asked).toEqual([status, "hit"]);
  });

  it("reports every cache's status when all answer not found", async () => {
    const error = await caches("404", "410").read(ref).catch((e) => e);
    expect(error).toBeInstanceOf(ManifestNotFoundError);
    expect(error).toMatchObject({
      url: `${origin}/404/${key}`,
      status: 404,
      attempts: [
        { url: `${origin}/404/${key}`, status: 404 },
        { url: `${origin}/410/${key}`, status: 410 },
      ],
    });
  });

  it("does not fall through on a 5xx", async () => {
    await expect(caches("503", "hit").read(ref)).rejects.toThrow(/503/);
    expect(asked).toEqual(["503"]);
  });

  it("does not fall through on a transport failure", async () => {
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const source = new ManifestCacheSource([`http://127.0.0.1:${port}`, `${origin}/hit`]);
    await expect(source.read(ref)).rejects.not.toBeInstanceOf(ManifestNotFoundError);
    expect(asked).toEqual([]);
  });

  it("does not fall through on an integrity mismatch", async () => {
    const hash = await sha256Base64Url(new TextEncoder().encode("other"));
    await expect(caches("hit", "404").read(`${ref}#sha256-${hash}`)).rejects.toBeInstanceOf(IntegrityError);
    expect(asked).toEqual(["hit"]);
  });
});
