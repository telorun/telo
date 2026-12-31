import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { OciClient, OciUnreachableError, registryReplyOf } from "../src/index.js";
import {
  startInMemoryRegistry,
  type InMemoryRegistry,
  type InMemoryRegistryOptions,
} from "../src/in-memory-registry.js";
import { registryContract } from "./registry-contract.js";

let registry: InMemoryRegistry;

beforeAll(async () => {
  registry = await startInMemoryRegistry();
});
afterAll(() => registry.close());

registryContract("in-memory registry", () => registry.host);

describe("in-memory registry", () => {
  it("records each request's method and path", async () => {
    const before = registry.requests.length;
    await new OciClient(registry.host, "acme/seen", { credentials: async () => null }).headManifest("1.0.0");
    expect(registry.requests.slice(before)).toEqual([{ method: "HEAD", path: "/v2/acme/seen/manifests/1.0.0" }]);
  });

  it("pages a tag list by n and last, as the distribution spec asks", async () => {
    const client = new OciClient(registry.host, "acme/paged", { credentials: async () => null });
    const config = await client.pushEmptyConfig();
    for (const tag of ["a", "b", "c"]) await client.pushManifest(tag, { schemaVersion: 2, config, layers: [] });
    const first = await fetch(`http://${registry.host}/v2/acme/paged/tags/list?n=2`);
    expect((await first.json()).tags).toEqual(["a", "b"]);
    expect(first.headers.get("link")).toContain("last=b");
    expect(await client.listTags()).toEqual(["a", "b", "c"]);
  });

  it("answers a bearer challenge from its token route when asked to", async () => {
    const guarded = await startInMemoryRegistry({ bearer: true });
    try {
      const client = new OciClient(guarded.host, "acme/tool", { credentials: async () => null });
      await client.pushBlob(Buffer.from("x"));
      expect(guarded.requests.some((request) => request.path.startsWith("/token"))).toBe(true);
    } finally {
      await guarded.close();
    }
  });

  it.each<[string, InMemoryRegistryOptions, number]>([
    ["its denial", { denyStatus: 403 }, 403],
    ["its denial of a request carrying a token", { bearer: true, denyStatus: 401 }, 401],
    ["its token service's status", { bearer: true, tokenStatus: 503 }, 503],
  ])("answers a read with %s when told to", async (_, options, status) => {
    const denying = await startInMemoryRegistry(options);
    try {
      const client = new OciClient(denying.host, "acme/tool", { credentials: async () => null });
      const failure = await client.listTags().catch((error: unknown) => error);
      expect(registryReplyOf(failure)).toEqual({ status, read: "tags" });
    } finally {
      await denying.close();
    }
  });

  it("refuses connections once closed", async () => {
    const closed = await startInMemoryRegistry();
    await closed.close();
    await expect(
      new OciClient(closed.host, "acme/tool", { credentials: async () => null }).headManifest("1.0.0"),
    ).rejects.toBeInstanceOf(OciUnreachableError);
  });
});
