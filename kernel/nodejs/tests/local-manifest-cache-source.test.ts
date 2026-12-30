import * as fs from "fs/promises";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Loader, defaultSources } from "@telorun/analyzer";
import {
  LocalManifestCacheSource,
  cachePathForCanonical,
  resolveEntryDir,
  writeManifestCache,
} from "../src/manifest-sources/local-manifest-cache-source.js";
import { computeAnalysisSignature } from "../src/manifest-sources/analysis-stamp.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import {
  contentDigest,
  readOriginDigests,
  writeOriginDigests,
} from "../src/manifest-sources/origin-digests.js";

let workdir: string;

beforeEach(async () => {
  workdir = await fs.mkdtemp(path.join(os.tmpdir(), "telo-manifest-cache-"));
});

afterEach(async () => {
  await fs.rm(workdir, { recursive: true, force: true });
});

/** The entry-dir the cachePathForCanonical cases below pass in. */
const ENTRY_DIR = "/srv/app";

/** Build an expected cache path the way the production code does.
 *
 *  The layout is assembled with `path.join`, so an expectation spelled with
 *  forward slashes asserts the host separator as much as the layout and fails on
 *  Windows for a mapping that is correct. `path.join` normalizes the separators
 *  in the tail, so the readable single-string form survives. */
const cachePath = (relative: string) => path.join(ENTRY_DIR, ".telo/cache/manifests", relative);

const DIGEST = `sha256:${"ab".repeat(32)}`;
const DIGEST_DIR = DIGEST.replace(":", "-");

/** Cache `text` as `host/repo@tag` reached `DIGEST`: the copy under the
 *  digest, then the tag's index entry, as `writeManifestCache` writes them. */
async function cacheTag(manifestsDir: string, repo: string, tag: string, text: string): Promise<string> {
  const dir = path.join(manifestsDir, "oci/ghcr.io", repo, DIGEST_DIR);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "telo.yaml"), text);
  await writeOriginDigests(manifestsDir, new Map([[`oci://ghcr.io/${repo}@${tag}`, DIGEST]]));
  return dir;
}

/** Cache `text` as the manifest `url` serves: the copy under the digest of its
 *  bytes, then the URL's index entry, as `writeManifestCache` writes them. */
async function cacheUrl(manifestsDir: string, url: string, text: string): Promise<string> {
  const file = cachePathForCanonical(url, "", manifestsDir, text)!;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
  await writeOriginDigests(manifestsDir, new Map([[url, contentDigest(text)]]));
  return file;
}

const hexOf = (text: string) => contentDigest(text).replace(":", "-");

describe("cachePathForCanonical", () => {
  it("maps an oci digest ref into the oci/host/repo/sha256-<hex> layout", () => {
    const result = cachePathForCanonical(`oci://ghcr.io/telorun/type@${DIGEST}`, ENTRY_DIR);
    expect(result).toBe(cachePath(`oci/ghcr.io/telorun/type/${DIGEST_DIR}/telo.yaml`));
  });

  it("files an oci tag under the digest its index entry names, and places none while the tag is unknown", async () => {
    const manifests = path.join(workdir, "manifests");
    expect(cachePathForCanonical("oci://ghcr.io/telorun/type@1.0.5", "", manifests)).toBeNull();
    await writeOriginDigests(manifests, new Map([["oci://ghcr.io/telorun/type@1.0.5", DIGEST]]));
    expect(cachePathForCanonical("oci://ghcr.io/telorun/type@1.0.5", "", manifests)).toBe(
      path.join(manifests, `oci/ghcr.io/telorun/type/${DIGEST_DIR}/telo.yaml`),
    );
  });

  it("files an HTTP URL under the digest of its bytes, the one its pin states, or the one its index entry names", async () => {
    const text = "kind: Telo.Library\n";
    const url = "https://example.com/lib/v1/telo.yaml";
    const copy = `url/example.com/lib/v1/${hexOf(text)}/telo.yaml`;
    expect(cachePathForCanonical(url, ENTRY_DIR, undefined, text)).toBe(cachePath(copy));
    const pin = `sha256-${Buffer.from(contentDigest(text).slice("sha256:".length), "hex").toString("base64url")}`;
    expect(cachePathForCanonical(`${url}#${pin}`, ENTRY_DIR)).toBe(cachePath(copy));

    const manifests = path.join(workdir, "manifests");
    expect(cachePathForCanonical(url, "", manifests)).toBeNull();
    await writeOriginDigests(manifests, new Map([[url, contentDigest(text)]]));
    expect(cachePathForCanonical(url, "", manifests)).toBe(path.join(manifests, copy));
  });

  it("returns null for file:// sources (already on disk)", () => {
    expect(cachePathForCanonical("file:///tmp/foo/telo.yaml", ENTRY_DIR)).toBeNull();
  });

  it("returns null for memory:// sources (transient)", () => {
    expect(cachePathForCanonical("memory://app/telo.yaml", ENTRY_DIR)).toBeNull();
  });
});

describe("LocalManifestCacheSource.read", () => {
  it("refuses a cached copy that is not UTF-8, naming the copy", async () => {
    const manifests = path.join(workdir, ".telo/cache/manifests");
    const dir = await cacheTag(manifests, "telorun/type", "1.0.5", "");
    await fs.writeFile(path.join(dir, "telo.yaml"), Buffer.from("# caf\xe9\n", "latin1"));

    await expect(new LocalManifestCacheSource(workdir).read("oci://ghcr.io/telorun/type@1.0.5")).rejects.toMatchObject({
      sourceFailure: "unreadable",
      message: `${pathToFileURL(path.join(dir, "telo.yaml")).href} exists but cannot be read: the byte 0xE9 at line 1, column 6 is not UTF-8, and a manifest is UTF-8 text; save the file as UTF-8, or name the manifest if this is another file.`,
    });
  });
});

describe("LocalManifestCacheSource.supports", () => {
  it("matches an oci tag when its index entry names a cached copy", async () => {
    await cacheTag(path.join(workdir, ".telo/cache/manifests"), "telorun/type", "1.0.5", "kind: Telo.Library\n");

    const source = new LocalManifestCacheSource(workdir);
    expect(source.supports("oci://ghcr.io/telorun/type@1.0.5")).toBe(true);
  });

  it("misses a tag whose index entry names no cached copy, and one the index does not name", async () => {
    const manifests = path.join(workdir, ".telo/cache/manifests");
    await writeOriginDigests(manifests, new Map([["oci://ghcr.io/telorun/type@1.0.5", DIGEST]]));
    const unindexed = path.join(manifests, "oci/ghcr.io/telorun/type/1.0.6");
    await fs.mkdir(unindexed, { recursive: true });
    await fs.writeFile(path.join(unindexed, "telo.yaml"), "kind: Telo.Library\n");

    const source = new LocalManifestCacheSource(workdir);
    expect(source.supports("oci://ghcr.io/telorun/type@1.0.5")).toBe(false);
    expect(source.supports("oci://ghcr.io/telorun/type@1.0.6")).toBe(false);
  });

  it("returns false when the ref has no on-disk file (miss falls through)", () => {
    const source = new LocalManifestCacheSource(workdir);
    expect(source.supports("oci://ghcr.io/telorun/type@1.0.5")).toBe(false);
  });

  it("matches an HTTP URL when its index entry names a cached copy", async () => {
    await cacheUrl(path.join(workdir, ".telo/cache/manifests"), "https://example.com/lib/telo.yaml", "kind: Telo.Library\n");

    const source = new LocalManifestCacheSource(workdir);
    expect(source.supports("https://example.com/lib")).toBe(true);
    expect(source.supports("https://example.com/lib/telo.yaml")).toBe(true);
  });

  it("does not claim file:// URLs (defers to LocalFileSource)", () => {
    const source = new LocalManifestCacheSource(workdir);
    expect(source.supports("file:///tmp/foo.yaml")).toBe(false);
  });

  it("does not claim relative paths", () => {
    const source = new LocalManifestCacheSource(workdir);
    expect(source.supports("./telo.yaml")).toBe(false);
    expect(source.supports("../sibling/telo.yaml")).toBe(false);
  });

  it("does not claim memory:// URLs", () => {
    const source = new LocalManifestCacheSource(workdir);
    expect(source.supports("memory://app/telo.yaml")).toBe(false);
  });

  it("treats a directory at the cache path as a miss (not a hit)", async () => {
    // `mkdir -p .telo/cache/manifests/oci/ghcr.io/telorun/foo/1.0.0/telo.yaml` — note the
    // .yaml segment is itself a directory. existsSync would say true here; we need
    // a stricter regular-file check so reads don't blow up with EISDIR and the
    // chain still falls through to the network source.
    const manifests = path.join(workdir, ".telo/cache/manifests");
    await fs.mkdir(path.join(manifests, "oci/ghcr.io/telorun/foo", DIGEST_DIR, "telo.yaml"), {
      recursive: true,
    });
    await writeOriginDigests(manifests, new Map([["oci://ghcr.io/telorun/foo@1.0.0", DIGEST]]));

    const source = new LocalManifestCacheSource(workdir);
    expect(source.supports("oci://ghcr.io/telorun/foo@1.0.0")).toBe(false);
  });

  it("rejects an oci ref with no addressable version", () => {
    const source = new LocalManifestCacheSource(workdir);
    expect(source.supports("oci://ghcr.io/telorun/type")).toBe(false);
    expect(source.supports("oci://ghcr.io/telorun/type@sha256:deadbeef")).toBe(false);
  });
});

describe("LocalManifestCacheSource.read", () => {
  it("serves a tag from the copy under the digest its index entry names", async () => {
    const expected = "kind: Telo.Library\nmetadata:\n  name: run\n";
    const dir = await cacheTag(path.join(workdir, ".telo/cache/manifests"), "telorun/run", "0.2.4", expected);

    const source = new LocalManifestCacheSource(workdir);
    const { text, source: canonical } = await source.read("oci://ghcr.io/telorun/run@0.2.4");

    expect(text).toBe(expected);
    expect(canonical).toBe(pathToFileURL(path.join(dir, "telo.yaml")).href);
  });

  it("serves a nested module from the mirror of its artifact's manifest layer, a directory meaning its telo.yaml", async () => {
    const digest = `sha256:${"ab".repeat(32)}`;
    const mirror = path.join(workdir, ".telo/cache/manifests/oci/ghcr.io/telorun/agent", digest.replace(":", "-"));
    await fs.mkdir(path.join(mirror, "chat"), { recursive: true });
    await fs.writeFile(path.join(mirror, "chat", "telo.yaml"), "kind: Telo.Library\nmetadata:\n  name: Chat\n");
    await fs.writeFile(path.join(mirror, "ordering.yaml"), "kind: Telo.Library\nmetadata:\n  name: Ordering\n");

    const source = new LocalManifestCacheSource(workdir);
    const chat = await source.read(`oci://ghcr.io/telorun/agent@${digest}/chat`);
    const ordering = await source.read(`oci://ghcr.io/telorun/agent@${digest}/ordering.yaml`);

    expect(chat.source).toBe(pathToFileURL(path.join(mirror, "chat", "telo.yaml")).href);
    expect(ordering.source).toBe(pathToFileURL(path.join(mirror, "ordering.yaml")).href);
  });
});

describe("writeManifestCache", () => {
  it("persists every transitively-imported manifest from a graph", async () => {
    // Build a fake graph with an OCI-served import and an HTTP-served import,
    // plus the root entry which must be skipped.
    const rootSource = "file:///tmp/root/telo.yaml";
    const ociTarget = `oci://ghcr.io/telorun/type@${DIGEST}`;
    const httpTarget = "https://example.com/lib/telo.yaml";

    const fakeGraph: any = {
      rootSource,
      entry: null,
      modules: new Map<string, any>([
        [rootSource, { owner: { source: rootSource, text: "entry-text" }, partials: [] }],
        [ociTarget, { owner: { source: ociTarget, text: "oci-text" }, partials: [] }],
        [httpTarget, { owner: { source: httpTarget, text: "http-text" }, partials: [] }],
      ]),
      importEdges: new Map(),
      errors: [],
    };

    const written = await writeManifestCache(fakeGraph, workdir);

    expect(written.length).toBe(2);
    const ociFile = path.join(
      workdir,
      `.telo/cache/manifests/oci/ghcr.io/telorun/type/${DIGEST_DIR}/telo.yaml`,
    );
    const httpFile = path.join(workdir, `.telo/cache/manifests/url/example.com/lib/${hexOf("http-text")}/telo.yaml`);
    expect(await fs.readFile(ociFile, "utf-8")).toBe("oci-text");
    expect(await fs.readFile(httpFile, "utf-8")).toBe("http-text");

    // The entry itself must not be cached — it already lives on disk.
    const entryCache = path.join(workdir, ".telo/cache/manifests");
    const entries = await fs.readdir(entryCache);
    expect(entries.sort()).toEqual(["index", "oci", "url"]);
    expect(await readOriginDigests(entryCache)).toEqual(new Map([[httpTarget, contentDigest("http-text")]]));
  });

  it("keeps a registry entry's own manifest with its closure, and rewrites no copy that already holds the bytes", async () => {
    const rootSource = `oci://ghcr.io/acme/app@${DIGEST}`;
    const fakeGraph: any = {
      rootSource,
      entry: null,
      modules: new Map<string, any>([[rootSource, { owner: { source: rootSource, text: "app-text" }, partials: [] }]]),
      importEdges: new Map(),
      errors: [],
    };

    const written = await writeManifestCache(fakeGraph, "", path.join(workdir, "manifests"));
    expect(written.length).toBe(1);
    const file = path.join(workdir, `manifests/oci/ghcr.io/acme/app/${DIGEST_DIR}/telo.yaml`);
    expect(await fs.readFile(file, "utf-8")).toBe("app-text");

    // A cache on a read-only filesystem is read, never written.
    await fs.chmod(file, 0o444);
    await fs.chmod(path.dirname(file), 0o555);
    try {
      expect(await writeManifestCache(fakeGraph, "", path.join(workdir, "manifests"))).toEqual([]);
    } finally {
      await fs.chmod(path.dirname(file), 0o755);
    }
  });

  it("refuses a tagged file whose reading names no artifact, writing no index entry", async () => {
    const rootSource = "file:///tmp/root/telo.yaml";
    const tagged = "oci://ghcr.io/acme/unread@1.0.0";
    const fakeGraph: any = {
      rootSource,
      entry: null,
      modules: new Map<string, any>([
        [rootSource, { owner: { source: rootSource, text: "" }, partials: [] }],
        [tagged, { owner: { source: tagged, text: "lib-text" }, partials: [] }],
      ]),
      importEdges: new Map(),
      errors: [],
    };
    const manifests = path.join(workdir, "manifests");

    await expect(writeManifestCache(fakeGraph, "", manifests)).rejects.toThrow(
      `Cannot cache ${tagged}: its reading names no artifact, so neither the digest its ref reached nor its place in the artifact is known.`,
    );
    expect(await readOriginDigests(manifests)).toEqual(new Map());
  });

  it("dedupes when the same source is reachable through multiple paths", async () => {
    const rootSource = "file:///tmp/root/telo.yaml";
    const shared = "https://example.com/run/0.2.4/telo.yaml";
    const fakeGraph: any = {
      rootSource,
      entry: null,
      modules: new Map<string, any>([
        [rootSource, { owner: { source: rootSource, text: "entry" }, partials: [] }],
        [shared, { owner: { source: shared, text: "shared-text" }, partials: [] }],
      ]),
      importEdges: new Map(),
      errors: [],
    };

    const written = await writeManifestCache(fakeGraph, workdir);
    expect(written.length).toBe(1);
  });

  it("files freshly fetched bytes as a new copy, repoints the URL's index entry and leaves the old copy as it was", async () => {
    const manifests = path.join(workdir, ".telo/cache/manifests");
    const target = "https://example.com/foo/1.0.0/telo.yaml";
    const old = await cacheUrl(manifests, target, "stale-bytes");

    const rootSource = "file:///tmp/root/telo.yaml";
    const fakeGraph: any = {
      rootSource,
      entry: null,
      modules: new Map<string, any>([
        [rootSource, { owner: { source: rootSource, text: "" }, partials: [] }],
        [target, { owner: { source: target, text: "fresh-bytes" }, partials: [] }],
      ]),
      importEdges: new Map(),
      errors: [],
    };

    await writeManifestCache(fakeGraph, workdir);
    const fresh = path.join(manifests, `url/example.com/foo/1.0.0/${hexOf("fresh-bytes")}/telo.yaml`);
    expect(await fs.readFile(fresh, "utf-8")).toBe("fresh-bytes");
    expect(await fs.readFile(old, "utf-8")).toBe("stale-bytes");
    expect((await readOriginDigests(manifests)).get(target)).toBe(contentDigest("fresh-bytes"));
  });

  it("persists partials alongside their owner", async () => {
    const rootSource = "file:///tmp/root/telo.yaml";
    const ownerSource = "https://example.com/foo/1.0.0/telo.yaml";
    const partialSource = "https://example.com/foo/1.0.0/sub.yaml";
    const fakeGraph: any = {
      rootSource,
      entry: null,
      modules: new Map<string, any>([
        [rootSource, { owner: { source: rootSource, text: "" }, partials: [] }],
        [
          ownerSource,
          {
            owner: { source: ownerSource, text: "owner-text" },
            partials: [{ source: partialSource, text: "partial-text" }],
          },
        ],
      ]),
      importEdges: new Map(),
      errors: [],
    };

    await writeManifestCache(fakeGraph, workdir);

    const partialPath = path.join(
      workdir,
      `.telo/cache/manifests/url/example.com/foo/1.0.0/${hexOf("owner-text")}/sub.yaml`,
    );
    expect(await fs.readFile(partialPath, "utf-8")).toBe("partial-text");
    // A partial is reached through its owner's copy, never through an index entry.
    expect([...(await readOriginDigests(path.join(workdir, ".telo/cache/manifests"))).keys()]).toEqual([ownerSource]);
  });

  it("refuses a partial outside its owner's directory, which no copy of the module can hold", async () => {
    const rootSource = "file:///tmp/root/telo.yaml";
    const ownerSource = "https://example.com/foo/1.0.0/telo.yaml";
    const partialSource = "https://example.com/foo/shared.yaml";
    const fakeGraph: any = {
      rootSource,
      entry: null,
      modules: new Map<string, any>([
        [rootSource, { owner: { source: rootSource, text: "" }, partials: [] }],
        [
          ownerSource,
          {
            owner: { source: ownerSource, requestedUrl: ownerSource, text: "owner-text" },
            partials: [{ source: partialSource, requestedUrl: partialSource, text: "partial-text" }],
          },
        ],
      ]),
      importEdges: new Map(),
      errors: [],
    };

    await expect(writeManifestCache(fakeGraph, workdir)).rejects.toThrow(
      `Cannot cache ${partialSource}: it lies outside the directory of ${ownerSource}, so the copy of the module cannot hold it beside its manifest.`,
    );
  });
});

describe("Loader picks the cache source over HttpSource on hit", () => {
  it("serves an HTTP import from disk and never touches the network", async () => {
    // Seed the cache directly.
    await cacheUrl(
      path.join(workdir, ".telo/cache/manifests"),
      "https://example.invalid/foo/1.0.0/telo.yaml",
      ["kind: Telo.Library", "metadata:", "  name: foo", "  version: 1.0.0", ""].join("\n"),
    );

    // The import points at an unreachable host, so a hit is the only way this
    // resolves — which is exactly what the cache is claimed to guarantee.
    const entryPath = path.join(workdir, "telo.yaml");
    await fs.writeFile(
      entryPath,
      [
        "kind: Telo.Application",
        "metadata:",
        "  name: app",
        "  version: 1.0.0",
        "---",
        "kind: Telo.Import",
        "metadata:",
        "  name: Foo",
        "source: https://example.invalid/foo/1.0.0/telo.yaml",
        "",
      ].join("\n"),
    );

    const loader = new Loader([
      new LocalFileSource(),
      new LocalManifestCacheSource(workdir),
      ...defaultSources(),
    ]);

    const graph = await loader.loadGraph(entryPath);
    expect(graph.errors).toEqual([]);
    expect(graph.modules.size).toBe(2);
  });

  it("falls through to HttpSource on cache miss", async () => {
    // No cache file written. Same entry as above, but expect a network failure
    // because HttpSource is consulted next.
    const entryPath = path.join(workdir, "telo.yaml");
    await fs.writeFile(
      entryPath,
      [
        "kind: Telo.Application",
        "metadata:",
        "  name: app",
        "  version: 1.0.0",
        "---",
        "kind: Telo.Import",
        "metadata:",
        "  name: Foo",
        "source: https://example.invalid/foo/1.0.0/telo.yaml",
        "",
      ].join("\n"),
    );

    const loader = new Loader([
      new LocalFileSource(),
      new LocalManifestCacheSource(workdir),
      ...defaultSources(),
    ]);

    const graph = await loader.loadGraph(entryPath);
    expect(graph.errors.length).toBeGreaterThan(0);
  });
});

describe("path traversal guard", () => {
  it("returns null for a ref no transport owns", () => {
    expect(cachePathForCanonical("foo/../../escape@1.0.0", ENTRY_DIR)).toBeNull();
  });

  it("keeps an oci ref whose repo segments are `..` inside the cache root, each segment encoded", () => {
    expect(cachePathForCanonical(`oci://ghcr.io/foo/../../escape@${DIGEST}`, ENTRY_DIR)).toBe(
      cachePath(`oci/ghcr.io/foo/%2E%2E/%2E%2E/escape/${DIGEST_DIR}/telo.yaml`),
    );
  });

  it("URL parser canonicalizes .. in HTTP pathnames so they cannot escape", () => {
    // `new URL()` collapses `..` segments, so a malformed import like this is
    // already neutered before our mapping sees it: pathname becomes
    // `/escape/telo.yaml`, which lands inside the url subtree.
    const result = cachePathForCanonical("https://example.com/../../escape/telo.yaml", ENTRY_DIR, undefined, "x");
    expect(result).toBe(cachePath(`url/example.com/escape/${hexOf("x")}/telo.yaml`));
  });

  it("supports() returns false on a traversal attempt even when a file exists at the escaped path", async () => {
    // Plant a file *outside* the cache root that the bad ref would target.
    const outside = path.join(workdir, "escape", DIGEST_DIR);
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, "telo.yaml"), "kind: Telo.Library\n");

    // The cache root is workdir/.telo/cache/manifests — so the ref below would
    // otherwise resolve to <workdir>/escape/<digest>/telo.yaml (above).
    const source = new LocalManifestCacheSource(workdir);
    expect(source.supports(`oci://ghcr.io/foo/../../../../escape@${DIGEST}`)).toBe(false);
  });
});

describe("query-string disambiguation", () => {
  it("writes distinct cache paths for URLs that differ only in query string", () => {
    const a = cachePathForCanonical("https://example.com/lib/telo.yaml?a=1", ENTRY_DIR, undefined, "x");
    const b = cachePathForCanonical("https://example.com/lib/telo.yaml?a=2", ENTRY_DIR, undefined, "x");
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a).not.toBe(b);
  });

  it("writes a distinct path for a fragment", () => {
    const a = cachePathForCanonical("https://example.com/lib/telo.yaml", ENTRY_DIR, undefined, "x");
    const b = cachePathForCanonical("https://example.com/lib/telo.yaml#frag", ENTRY_DIR, undefined, "x");
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a).not.toBe(b);
  });

  it("reader and writer agree on the disambiguated path for the same query string", async () => {
    const url = "https://example.com/lib/telo.yaml?a=1";
    await cacheUrl(path.join(workdir, ".telo/cache/manifests"), url, "kind: Telo.Library\n");

    const source = new LocalManifestCacheSource(workdir);
    expect(source.supports(url)).toBe(true);
    const { text } = await source.read(url);
    expect(text).toContain("kind: Telo.Library");
  });

  it("an un-suffixed URL and its /telo.yaml form share one cache file", async () => {
    // HttpSource appends /telo.yaml; the cache mapping mirrors that
    // normalization, so both import shapes resolve to the same file.
    await cacheUrl(
      path.join(workdir, ".telo/cache/manifests"),
      "https://example.com/foo/1.0.0/telo.yaml",
      "kind: Telo.Library\n",
    );

    const source = new LocalManifestCacheSource(workdir);
    expect(source.supports("https://example.com/foo/1.0.0/telo.yaml")).toBe(true);
    expect(source.supports("https://example.com/foo/1.0.0")).toBe(true);
  });
});

describe("resolveEntryDir", () => {
  it("returns the parent dir for a file path", async () => {
    const entry = path.join(workdir, "telo.yaml");
    await fs.writeFile(entry, "");
    expect(resolveEntryDir(entry)).toBe(workdir);
  });

  it("returns the dir itself for a directory path", () => {
    expect(resolveEntryDir(workdir)).toBe(workdir);
  });

  it("returns null for HTTP URLs", () => {
    expect(resolveEntryDir("https://example.com/x/telo.yaml")).toBeNull();
  });
});

describe("analysis stamp", () => {
  function makeGraph(files: Array<{ source: string; text: string }>) {
    const modules = new Map<
      string,
      { owner: { source: string; text: string }; partials: never[] }
    >();
    for (const f of files) {
      modules.set(f.source, { owner: f, partials: [] });
    }
    return {
      rootSource: files[0]?.source ?? "",
      modules,
      importEdges: new Map(),
      errors: [],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
  }

  it("computeAnalysisSignature is stable across permutations of the same files", () => {
    const graphA = makeGraph([
      { source: "file:///a.yaml", text: "kind: Telo.Application" },
      { source: "file:///b.yaml", text: "kind: Telo.Library" },
    ]);
    const graphB = makeGraph([
      { source: "file:///b.yaml", text: "kind: Telo.Library" },
      { source: "file:///a.yaml", text: "kind: Telo.Application" },
    ]);
    expect(computeAnalysisSignature(graphA)).toBe(computeAnalysisSignature(graphB));
  });

  it("computeAnalysisSignature changes when any file text changes", () => {
    const before = computeAnalysisSignature(
      makeGraph([{ source: "file:///a.yaml", text: "kind: Telo.Application" }]),
    );
    const after = computeAnalysisSignature(
      makeGraph([
        { source: "file:///a.yaml", text: "kind: Telo.Application # edited" },
      ]),
    );
    expect(after).not.toBe(before);
  });

  it("@telorun/analyzer/package.json is reachable so its version pins the signature", () => {
    // Regression: when the analyzer's `exports` map omitted
    // `./package.json`, this require failed and `readDepVersion`
    // collapsed to "unknown" — breaking the "pnpm install of a new
    // analyzer invalidates every stamp" guarantee. Asserting the
    // require works keeps that promise enforced.
    const myRequire = createRequire(import.meta.url);
    const pkg = myRequire("@telorun/analyzer/package.json");
    expect(typeof pkg.version).toBe("string");
    expect(pkg.version).not.toBe("unknown");
    expect(pkg.name).toBe("@telorun/analyzer");
  });
});
