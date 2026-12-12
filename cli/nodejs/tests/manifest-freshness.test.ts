import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import nock from "nock";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { LoadedGraph } from "@telorun/analyzer";
import {
  isCacheableForCheck,
  isOciTagRef,
  isPinnedOciRef,
  originKey,
  readOriginDigests,
  revalidateMutableOciRefs,
  writeOriginDigests,
} from "../src/manifest-freshness.js";

const HOST = "https://ghcr.io";
const PIN = "#sha256-Ac-5GQaSaOs5uH4jEELH1MLOACS5g0IFK0w21YeBmXY";

beforeAll(() => {
  nock.disableNetConnect();
});

afterEach(() => {
  nock.cleanAll();
});

function tmpdir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "telo-freshness-"));
}

/** Minimal LoadedGraph — the pass reads only `modules` keys and `importEdges`. */
function graphOf(
  moduleSources: string[],
  edges: Array<{ targetRef: string; targetSource: string }> = [],
): LoadedGraph {
  const importEdges = new Map<string, Map<string, any>>();
  edges.forEach((edge, i) => {
    importEdges.set(`entry-${i}`, new Map([[`Alias${i}`, edge]]));
  });
  return {
    modules: new Map(moduleSources.map((s) => [s, {} as any])),
    importEdges,
  } as unknown as LoadedGraph;
}

/** A HEAD that answers without the bearer dance (anonymous 200). */
function headDigest(repo: string, reference: string, digest: string): nock.Scope {
  return nock(HOST)
    .head(`/v2/${repo}/manifests/${reference}`)
    .reply(200, "", { "docker-content-digest": digest });
}

describe("ref predicates", () => {
  it("treats an oci tag reference as mutable", () => {
    expect(isOciTagRef("oci://ghcr.io/acme/thing@1.2.3")).toBe(true);
    expect(isOciTagRef("oci://ghcr.io/acme/thing")).toBe(true); // implicit latest
  });

  it("treats a sha256: reference as immutable", () => {
    expect(isOciTagRef("oci://ghcr.io/acme/thing@sha256:abc")).toBe(false);
  });

  it("is not fooled by non-oci refs", () => {
    expect(isOciTagRef("std/console@1.0.0")).toBe(false);
    expect(isOciTagRef("https://example.test/telo.yaml")).toBe(false);
    expect(isOciTagRef("./sibling")).toBe(false);
  });

  it("reads the inline pin off the ref as authored", () => {
    expect(isPinnedOciRef(`oci://ghcr.io/acme/thing@1.2.3${PIN}`)).toBe(true);
    // The canonical source a resolved graph carries has the fragment stripped.
    expect(isPinnedOciRef("oci://ghcr.io/acme/thing@1.2.3")).toBe(false);
  });

  it("names a tag's index entry oci://host/repo@reference, ignoring the pin", () => {
    expect(originKey(`oci://ghcr.io/acme/thing@1.2.3${PIN}`)).toBe("oci://ghcr.io/acme/thing@1.2.3");
    expect(originKey("oci://ghcr.io/acme/thing@1.2.3")).toBe("oci://ghcr.io/acme/thing@1.2.3");
  });
});

describe("isCacheableForCheck", () => {
  it("serves oci refs from the cache", () => {
    expect(isCacheableForCheck("oci://ghcr.io/acme/thing@1.2.3")).toBe(true);
  });

  it("never serves an arbitrary HTTP(S) import from the cache", () => {
    // An unpinned import reaches whatever was cached last, regardless of what
    // the server now returns.
    expect(isCacheableForCheck("https://example.test/some/telo.yaml")).toBe(false);
    expect(isCacheableForCheck("http://example.test/other/telo.yaml")).toBe(false);
  });
});

describe("origin digest record", () => {
  it("round-trips", async () => {
    const dir = tmpdir();
    await writeOriginDigests(dir, new Map([["oci://ghcr.io/acme/thing@1.0.0", "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]]));
    expect(await readOriginDigests(dir)).toEqual(
      new Map([["oci://ghcr.io/acme/thing@1.0.0", "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]]),
    );
  });

  it("merges rather than replacing, so one entry never drops another's", async () => {
    const dir = tmpdir();
    await writeOriginDigests(dir, new Map([["oci://h/a@1", "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]]));
    await writeOriginDigests(dir, new Map([["oci://h/b@1", "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]]));
    const record = await readOriginDigests(dir);
    expect(record.get("oci://h/a@1")).toBe("sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(record.get("oci://h/b@1")).toBe("sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
  });

  it("reads a missing or corrupt index entry as unrecorded", async () => {
    const dir = tmpdir();
    expect(await readOriginDigests(dir)).toEqual(new Map());

    fs.mkdirSync(path.join(dir, "index"));
    fs.writeFileSync(path.join(dir, "index", "0123.json"), "{not json");
    expect(await readOriginDigests(dir)).toEqual(new Map());
  });

  it("writes nothing when there is nothing to record", async () => {
    const dir = tmpdir();
    await writeOriginDigests(dir, new Map());
    expect(fs.existsSync(path.join(dir, "index"))).toBe(false);
  });
});

describe("revalidateMutableOciRefs", () => {
  it("skips a pinned import entirely — no HEAD, nothing to record", async () => {
    // No nock interceptor: any request would throw.
    const source = "oci://ghcr.io/acme/thing@1.2.3";
    const result = await revalidateMutableOciRefs(
      graphOf([source], [{ targetRef: `${source}${PIN}`, targetSource: source }]),
      new Map(),
      new Map(),
    );
    expect(result).toEqual({ stale: [], digests: new Map() });
  });

  it("records a network-fetched mutable tag without ever marking it stale", async () => {
    const scope = headDigest("acme/thing", "1.2.3", "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    const result = await revalidateMutableOciRefs(
      graphOf(["oci://ghcr.io/acme/thing@1.2.3"]),
      new Map(),
      new Map(),
    );
    expect(result.stale).toEqual([]);
    expect(result.digests.get("oci://ghcr.io/acme/thing@1.2.3")).toBe("sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    scope.done();
  });

  it("marks a cache-served entry stale when the record is missing", async () => {
    const dir = tmpdir();
    const cacheFile = path.join(dir, "oci", "ghcr.io", "acme", "thing", "1.2.3", "telo.yaml");
    headDigest("acme/thing", "1.2.3", "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");

    const result = await revalidateMutableOciRefs(
      graphOf([pathToFileURL(cacheFile).href]),
      new Map([["oci://ghcr.io/acme/thing@1.2.3", cacheFile]]),
      new Map([[dir, new Map()]]),
    );
    expect(result.stale.map((s) => s.file)).toEqual([cacheFile]);
  });

  it("leaves a cache-served entry alone when the recorded digest still matches", async () => {
    const dir = tmpdir();
    const cacheFile = path.join(dir, "oci", "ghcr.io", "acme", "thing", "1.2.3", "telo.yaml");
    headDigest("acme/thing", "1.2.3", "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");

    const result = await revalidateMutableOciRefs(
      graphOf([pathToFileURL(cacheFile).href]),
      new Map([["oci://ghcr.io/acme/thing@1.2.3", cacheFile]]),
      new Map([[dir, new Map([["oci://ghcr.io/acme/thing@1.2.3", "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]])]]),
    );
    expect(result.stale).toEqual([]);
  });

  it("marks it stale when the tag has moved", async () => {
    const dir = tmpdir();
    const cacheFile = path.join(dir, "oci", "ghcr.io", "acme", "thing", "1.2.3", "telo.yaml");
    headDigest("acme/thing", "1.2.3", "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");

    const result = await revalidateMutableOciRefs(
      graphOf([pathToFileURL(cacheFile).href]),
      new Map([["oci://ghcr.io/acme/thing@1.2.3", cacheFile]]),
      new Map([[dir, new Map([["oci://ghcr.io/acme/thing@1.2.3", "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]])]]),
    );
    expect(result.stale).toEqual([{ file: cacheFile, key: "oci://ghcr.io/acme/thing@1.2.3", digest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }]);
  });

  it("marks it stale when the tag no longer resolves", async () => {
    const dir = tmpdir();
    const cacheFile = path.join(dir, "oci", "ghcr.io", "acme", "thing", "1.2.3", "telo.yaml");
    nock(HOST).head("/v2/acme/thing/manifests/1.2.3").reply(404);

    const result = await revalidateMutableOciRefs(
      graphOf([pathToFileURL(cacheFile).href]),
      new Map([["oci://ghcr.io/acme/thing@1.2.3", cacheFile]]),
      new Map([[dir, new Map([["oci://ghcr.io/acme/thing@1.2.3", "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]])]]),
    );
    expect(result.stale).toEqual([{ file: cacheFile, key: "oci://ghcr.io/acme/thing@1.2.3", digest: null }]);
  });

  it("judges a cache file against the record of the root it came from", async () => {
    // Two roots registered; the file lives under `other`, whose record matches.
    // Reading `mine`'s record instead would call it stale.
    const mine = tmpdir();
    const other = tmpdir();
    const cacheFile = path.join(other, "oci", "ghcr.io", "acme", "thing", "1.2.3", "telo.yaml");
    headDigest("acme/thing", "1.2.3", "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");

    const result = await revalidateMutableOciRefs(
      graphOf([pathToFileURL(cacheFile).href]),
      new Map([["oci://ghcr.io/acme/thing@1.2.3", cacheFile]]),
      new Map([
        [mine, new Map()],
        [other, new Map([["oci://ghcr.io/acme/thing@1.2.3", "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]])],
      ]),
    );
    expect(result.stale).toEqual([]);
  });

  it("HEADs a shared tag once per invocation, not once per path", async () => {
    const scope = headDigest("acme/thing", "1.2.3", "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    const verified = new Map<string, string>();
    const graph = graphOf(["oci://ghcr.io/acme/thing@1.2.3"]);

    const first = await revalidateMutableOciRefs(graph, new Map(), new Map(), verified);
    // A second path resolving the same tag must not issue another request —
    // only one interceptor is registered, so a second HEAD would throw.
    const second = await revalidateMutableOciRefs(graph, new Map(), new Map(), verified);

    expect(first.digests.get("oci://ghcr.io/acme/thing@1.2.3")).toBe("sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(second.digests.get("oci://ghcr.io/acme/thing@1.2.3")).toBe("sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    scope.done();
  });

  it("prefers the cache-served target when a tag is reached both ways", async () => {
    const dir = tmpdir();
    const cacheFile = path.join(dir, "oci", "ghcr.io", "acme", "thing", "1.2.3", "telo.yaml");
    headDigest("acme/thing", "1.2.3", "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");

    const result = await revalidateMutableOciRefs(
      graphOf([pathToFileURL(cacheFile).href, "oci://ghcr.io/acme/thing@1.2.3"]),
      new Map([["oci://ghcr.io/acme/thing@1.2.3", cacheFile]]),
      new Map([[dir, new Map([["oci://ghcr.io/acme/thing@1.2.3", "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]])]]),
    );
    expect(result.stale.map((s) => s.file)).toEqual([cacheFile]);
  });
});
