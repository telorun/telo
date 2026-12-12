import { sha256Base64Url } from "@telorun/analyzer";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import {
  LocalManifestCacheSource,
  writeManifestCache,
} from "../src/manifest-sources/local-manifest-cache-source.js";
import { contentDigest, readOriginDigests } from "../src/manifest-sources/origin-digests.js";

/**
 * A module read over plain HTTP, through the manifest cache: its manifest copies
 * and its files are content entries, reached by pin or through the index, so
 * applications pinning different versions share one cache and a later load
 * reuses what an earlier one fetched.
 */

const library = (version: string) =>
  [
    "kind: Telo.Library",
    "metadata:",
    "  name: Lib",
    `  version: ${version}`,
    "---",
    "kind: Telo.JsonSchema",
    "metadata:",
    "  name: Prompt",
    "schema:",
    "  type: string",
    "  description: !include-text prompt.md",
    "",
  ].join("\n");

const VERSIONS: Record<string, { manifest: string; prompt: string }> = {
  "1.0.0": { manifest: library("1.0.0"), prompt: "be brief" },
  "2.0.0": { manifest: library("2.0.0"), prompt: "be thorough" },
};

let server: http.Server;
let origin: string;
let served = "1.0.0";
let offline = false;
const requests: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    // A ranged read is the load's check of a claimed file's head, not a fetch of it.
    requests.push(`${req.method} ${req.url}${req.headers.range ? " (ranged)" : ""}`);
    const version = VERSIONS[served]!;
    if (offline) res.writeHead(503).end();
    else if (req.url === "/lib/telo.yaml") res.writeHead(200).end(version.manifest);
    else if (req.url === "/lib/prompt.md") res.writeHead(200).end(version.prompt);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

let workdir: string;
let cacheRoot: string;
let manifestsDir: string;

beforeEach(async () => {
  workdir = await fs.mkdtemp(path.join(os.tmpdir(), "telo-http-module-cache-"));
  cacheRoot = path.join(workdir, ".telo");
  manifestsDir = path.join(cacheRoot, "manifests");
  served = "1.0.0";
  offline = false;
  requests.length = 0;
});

afterEach(async () => {
  await fs.rm(workdir, { recursive: true, force: true });
});

const libUrl = () => `${origin}/lib/telo.yaml`;
const pinOf = async (text: string) => `sha256-${await sha256Base64Url(new TextEncoder().encode(text))}`;

async function writeApp(name: string, source: string): Promise<string> {
  const file = path.join(workdir, name, "telo.yaml");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `kind: Telo.Application\nmetadata:\n  name: App\nimports:\n  Lib: ${source}\n`);
  return file;
}

/** Load and start `app`, reading through the manifest cache unless `network`,
 *  then write what it read into the cache, as `telo run` does. */
async function run(app: string, options: { network?: boolean } = {}): Promise<void> {
  const k = new Kernel({
    env: {},
    sources: [
      new LocalFileSource(),
      ...(options.network ? [] : [new LocalManifestCacheSource("", manifestsDir)]),
    ],
  });
  await k.load(app, { cacheDir: cacheRoot });
  const graph = k.getLoadedGraph()!;
  await k.start();
  expect(k.exitCode).toBe(0);
  await writeManifestCache(graph, path.dirname(app), manifestsDir);
}

/** The module's home in the cache: named by its URL. */
const home = () => path.join(manifestsDir, "url", new URL(origin).host.replaceAll(":", "%3A"), "lib");

/** Every path under the manifest cache, `/`-separated. */
async function cacheTree(): Promise<string[]> {
  return (await fs.readdir(manifestsDir, { recursive: true })).map((p) => String(p).split(path.sep).join("/"));
}

describe("a module read over HTTP through the manifest cache", () => {
  it("serves two applications pinning two versions from one cache, both offline", async () => {
    const first = await writeApp("first", `${libUrl()}#${await pinOf(VERSIONS["1.0.0"]!.manifest)}`);
    const second = await writeApp("second", `${libUrl()}#${await pinOf(VERSIONS["2.0.0"]!.manifest)}`);
    await run(first);
    served = "2.0.0";
    await run(second);
    expect(requests.filter((r) => r === "GET /lib/prompt.md")).toHaveLength(2);

    offline = true;
    requests.length = 0;
    await run(first);
    await run(second);
    expect(requests).toEqual([]);

    for (const version of Object.values(VERSIONS)) {
      const copy = path.join(home(), contentDigest(version.manifest).replaceAll(":", "-"), "telo.yaml");
      expect(await fs.readFile(copy, "utf-8")).toBe(version.manifest);
      const file = path.join(home(), ".files", contentDigest(version.prompt).replaceAll(":", "-"), "prompt.md");
      expect(await fs.readFile(file, "utf-8")).toBe(version.prompt);
    }
    expect((await cacheTree()).filter((p) => p.split("/").some((s) => s === "tags" || s.startsWith(".files-")))).toEqual([]);
  });

  it("keeps an unpinned application on its own version when another application pins an older one", async () => {
    const unpinned = await writeApp("unpinned", libUrl());
    const pinned = await writeApp("pinned", `${libUrl()}#${await pinOf(VERSIONS["1.0.0"]!.manifest)}`);
    served = "2.0.0";
    await run(unpinned);
    served = "1.0.0";
    await run(pinned);

    offline = true;
    requests.length = 0;
    await run(unpinned);
    await run(pinned);

    expect(requests).toEqual([]);
    expect((await readOriginDigests(manifestsDir)).get(libUrl())).toBe(contentDigest(VERSIONS["2.0.0"]!.manifest));
  });

  it("reuses an unpinned module's files while its manifest is unchanged, and fetches them anew once the index names another", async () => {
    const app = await writeApp("app", libUrl());
    await run(app);
    requests.length = 0;
    await run(app);
    expect(requests).toEqual([]);

    // The origin changes the manifest, and a load from the origin rewrites the
    // URL's index entry; the files are then fetched for the new manifest.
    served = "2.0.0";
    await run(app, { network: true });
    expect(requests).toContain("GET /lib/prompt.md");
    const index = await readOriginDigests(manifestsDir);
    expect(index.get(libUrl())).toBe(contentDigest(VERSIONS["2.0.0"]!.manifest));
    expect(index.get(`${contentDigest(VERSIONS["2.0.0"]!.manifest)} ${origin}/lib/prompt.md`)).toBe(
      contentDigest(VERSIONS["2.0.0"]!.prompt),
    );

    requests.length = 0;
    await run(app);
    expect(requests).toEqual([]);
    expect((await cacheTree()).filter((p) => p.split("/").some((s) => s === "tags" || s.startsWith(".files-")))).toEqual([]);
  });
});
