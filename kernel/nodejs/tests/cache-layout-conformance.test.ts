import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BROWSER_TREE_LAYOUT, layerTreeName } from "../src/bundle/module-artifact.js";
import { encodeCachePathSegment } from "../src/cache-path-segment.js";
import { linkedEntryName } from "../src/controller-loaders/linked-entries.js";
import { napiLibraryIndexName, napiLibraryIndexText } from "../src/controller-loaders/napi-loader.js";
import {
  LocalManifestCacheSource,
  cachePathForCanonical,
  moduleHomeForCanonical,
  writeManifestCache,
} from "../src/manifest-sources/local-manifest-cache-source.js";
import {
  contentDigest,
  moduleFileIndexName,
  taggedRef,
  urlIndexName,
  writeOriginDigests,
} from "../src/manifest-sources/origin-digests.js";
import { RemoteModuleFiles } from "../src/remote-module-files.js";

/** `kernel/cache-layout-conformance/vectors.json`, run against the functions
 *  every cache reader and writer of this kernel goes through. */

interface Vectors {
  index: Array<{
    id: string;
    kind: "oci-tag" | "url" | "module-file" | "name";
    ref?: string;
    manifestText?: string;
    fileUrl?: string;
    name: string;
    digest: string;
    file: string;
    text: string;
  }>;
  manifestCopies: Array<{ id: string; ref: string; text?: string; index: Record<string, string>; path: string | null }>;
  partials: Array<{ id: string; owner: string; ownerText: string; partial: string; path: string }>;
  moduleHomes: Array<{ id: string; ref: string; home: string }>;
  segments: Array<{ id: string; segment: string; encoded: string }>;
  layerTrees: Array<{ id: string; pinnedRef: string; blobs: string[]; input: string; name: string }>;
  browserTrees: Array<{ id: string; pinnedRef: string; blobs: string[]; layout: number; input: string; name: string }>;
  moduleFiles: Array<{
    id: string;
    manifestUrl: string;
    manifestText: string;
    relative: string;
    fileText: string;
    name: string;
    entry: string;
  }>;
  napiLibraries: Array<{ id: string; cratePath: string; libraryText: string; key: string; file: string; text: string }>;
  linked: Array<{ id: string; members: string[]; files: Array<{ path: string; content: string }>; input: string; name: string }>;
}

const vectors: Vectors = JSON.parse(
  await fs.readFile(
    fileURLToPath(new URL("../../cache-layout-conformance/vectors.json", import.meta.url)),
    "utf-8",
  ),
);

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "telo-cache-layout-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const relative = (file: string | null) => (file === null ? null : path.relative(dir, file).split(path.sep).join("/"));

describe("index entries", () => {
  it.each(vectors.index)("$id", async (row) => {
    const name =
      row.kind === "oci-tag"
        ? taggedRef(row.ref!)?.key
        : row.kind === "url"
          ? urlIndexName(row.ref!)
          : row.kind === "module-file"
            ? moduleFileIndexName(contentDigest(row.manifestText!), row.fileUrl!)
            : row.name;
    expect(name).toBe(row.name);
    await writeOriginDigests(dir, new Map([[row.name, row.digest]]));
    expect(await fs.readFile(path.join(dir, ...row.file.split("/")), "utf-8")).toBe(row.text);
  });
});

describe("manifest copies", () => {
  it.each(vectors.manifestCopies)("$id", async (row) => {
    await writeOriginDigests(dir, new Map(Object.entries(row.index)));
    expect(relative(cachePathForCanonical(row.ref, "", dir, row.text))).toBe(row.path);
    if (row.path === null || row.text !== undefined) return;
    // The reader reaches the same file.
    const file = path.join(dir, ...row.path.split("/"));
    await fs.mkdir(path.extname(file) === "" ? file : path.dirname(file), { recursive: true });
    await fs.writeFile(path.extname(file) === "" ? path.join(file, "telo.yaml") : file, "kind: Telo.Library\n");
    expect(new LocalManifestCacheSource("", dir).supports(row.ref)).toBe(true);
  });
});

describe("partials", () => {
  it.each(vectors.partials)("$id", async (row) => {
    const graph: any = {
      rootSource: "file:///app/telo.yaml",
      modules: new Map([
        [
          row.owner,
          {
            owner: { source: row.owner, requestedUrl: row.owner, text: row.ownerText },
            partials: [{ source: row.partial, requestedUrl: row.partial, text: "kind: Telo.Definition\n" }],
          },
        ],
      ]),
      importEdges: new Map(),
    };
    const written = await writeManifestCache(graph, "", dir);
    expect(written.map(relative)).toContain(row.path);
  });
});

describe("module homes", () => {
  it.each(vectors.moduleHomes)("$id", (row) => {
    expect(relative(moduleHomeForCanonical(row.ref.split("#")[0]!, "", dir))).toBe(row.home);
  });
});

describe("path segments", () => {
  it.each(vectors.segments)("$id", (row) => {
    expect(encodeCachePathSegment(row.segment)).toBe(row.encoded);
  });
});

describe("layer trees", () => {
  it.each(vectors.layerTrees)("$id", (row) => {
    expect(layerTreeName(row.pinnedRef, row.blobs)).toBe(row.name);
    // The vector's `input` is the text the name hashes.
    expect(contentDigest(row.input).slice("sha256:".length, "sha256:".length + 32)).toBe(row.name);
  });
});

describe("browser layer trees", () => {
  it.each(vectors.browserTrees)("$id", (row) => {
    expect(row.layout).toBe(BROWSER_TREE_LAYOUT);
    expect(layerTreeName(row.pinnedRef, row.blobs, row.layout)).toBe(row.name);
    expect(contentDigest(row.input).slice("sha256:".length, "sha256:".length + 32)).toBe(row.name);
  });
});

describe("module files", () => {
  it.each(vectors.moduleFiles)("$id", async (row) => {
    const manifestDigest = contentDigest(row.manifestText);
    expect(moduleFileIndexName(manifestDigest, new URL(row.relative, row.manifestUrl).href)).toBe(row.name);
    // A file already fetched is found where the vector places it, with no request.
    const home = path.join(dir, "home");
    const entry = path.join(home, ...row.entry.split("/"));
    await fs.mkdir(path.dirname(entry), { recursive: true });
    await fs.writeFile(entry, row.fileText);
    await writeOriginDigests(dir, new Map([[row.name, contentDigest(row.fileText)]]));
    const files = new RemoteModuleFiles();
    files.register(row.manifestUrl, { manifestUrl: row.manifestUrl, manifestDigest, home, indexRoot: dir });
    expect(fileURLToPath(await files.resolve(row.manifestUrl, row.relative))).toBe(entry);
  });
});

describe("napi library index entries", () => {
  it.each(vectors.napiLibraries)("$id", (row) => {
    expect(`sha256-${contentDigest(row.libraryText).slice("sha256:".length)}`).toBe(row.key);
    expect(napiLibraryIndexName(row.cratePath)).toBe(row.file);
    expect(napiLibraryIndexText(row.key)).toBe(row.text);
  });
});

describe("linked entries", () => {
  it.each(vectors.linked)("$id", (row) => {
    expect(linkedEntryName(row.members, row.files)).toBe(row.name);
    // The vector's `input` is the text the name hashes.
    expect(contentDigest(row.input).slice("sha256:".length, "sha256:".length + 32)).toBe(row.name);
  });
});
