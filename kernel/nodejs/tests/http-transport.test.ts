import { sha256Base64Url } from "@telorun/analyzer";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { HttpTransport } from "../src/transports/http-transport.js";

const MANIFEST = "kind: Telo.Library\nmetadata:\n  name: Greeter\n  version: 0.9.0\n";

const servers: http.Server[] = [];

/** A loopback HTTP server answering every request with `answer`; returns its origin. */
async function serving(answer: (url: string) => { status: number; body?: string }): Promise<string> {
  const server = http.createServer((req, res) => {
    const { status, body } = answer(req.url ?? "");
    res.writeHead(status).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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

describe("HttpTransport.supports", () => {
  const t = new HttpTransport();

  it("claims http(s) URLs and nothing else", () => {
    expect(t.supports("https://example.com/acme/greeter")).toBe(true);
    expect(t.supports("http://example.com/telo.yaml#sha256-abc")).toBe(true);
    expect(t.supports("oci://ghcr.io/acme/greeter@0.9.0")).toBe(false);
    expect(t.supports("../sibling")).toBe(false);
  });
});

describe("HttpTransport.refVersion / withVersion", () => {
  const t = new HttpTransport();

  it("returns null — a URL addresses one file and names no version", () => {
    expect(t.refVersion()).toBeNull();
  });

  it("refuses to fabricate a version segment", () => {
    expect(() => t.withVersion("https://example.com/acme/greeter")).toThrow(
      /carries no version segment/,
    );
  });
});

describe("HttpTransport.listVersions", () => {
  it("enumerates nothing — a URL has no version-list endpoint", async () => {
    expect(await new HttpTransport().listVersions()).toBeNull();
  });
});

describe("HttpTransport.canonicalizeSiblingRef", () => {
  it("refuses, because nothing it computes could ever be published", () => {
    // An `https://host/` destination has no path to resolve `../lib` beside, so
    // joining anyway yields a ref one segment short with no error at all.
    expect(() =>
      new HttpTransport().canonicalizeSiblingRef("https://example.com/", "../lib", "1.0.0"),
    ).toThrow(/publishing over plain HTTP has been removed/i);
  });
});

describe("HttpTransport.checkAuthoredAnnotations", () => {
  it("refuses an annotation it has no artifact to write onto", () => {
    expect(() =>
      new HttpTransport().checkAuthoredAnnotations({ "com.example.note": "x" }),
    ).toThrow(/cannot be written/);
  });
});

describe("HttpTransport.digest", () => {
  it("derives the fetch URL and hashes the telo.yaml bytes", async () => {
    const paths: string[] = [];
    const origin = await serving((url) => {
      paths.push(url);
      return { status: 200, body: MANIFEST };
    });
    const t = new HttpTransport();

    const digest = await t.digest(`${origin}/acme/greeter`);
    await t.digest(`${origin}/acme/greeter/telo.yaml#sha256-abc`);
    expect(paths).toEqual(["/acme/greeter/telo.yaml", "/acme/greeter/telo.yaml"]);
    expect(digest).toBe(`sha256-${await sha256Base64Url(new TextEncoder().encode(MANIFEST))}`);
  });

  it("returns null for a missing manifest", async () => {
    const origin = await serving(() => ({ status: 404 }));
    expect(await new HttpTransport().digest(`${origin}/acme/gone`)).toBeNull();
  });
});
