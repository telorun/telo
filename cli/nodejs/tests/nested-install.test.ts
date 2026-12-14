import { Loader, sha256Base64Url } from "@telorun/analyzer";
import {
  Kernel,
  LocalFileSource,
  ModuleArtifact,
  LocalManifestCacheSource,
  OciTransport,
  defaultTransportRegistry,
  hostPlatformTarget,
  readOriginDigests,
  writeManifestCache,
  type PayloadLayer,
} from "@telorun/kernel";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { startInMemoryRegistry, type InMemoryRegistry } from "@telorun/oci-client/in-memory-registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { injectLayerIndex } from "../../../kernel/nodejs/src/bundle/files-integrity.js";
import { writeNestedOriginDigests } from "../src/bundle/nested-origin-digests.js";
import { buildAppPayload } from "../src/package/build-app-payload.js";
import { unpackPayload } from "../src/package/app-payload.js";
import { warmModuleLayers } from "../src/bundle/warm-layers.js";
import { cacheTargetFor, openSession } from "../src/check-session.js";
import { checkOne } from "../src/commands/check.js";
import { persistManifestCache } from "../src/commands/run.js";
import { createLogger, resolveLocation } from "../src/logger.js";
import { LocalImportPinner } from "../src/release/local-import-pins.js";

/**
 * `telo install` / `telo package` over an artifact with a nested library: the
 * cache keeps the parent's digest record and the nested library's layers, a
 * later load needs no registry, and a diagnostic names the parent as written.
 */

/** The registry's `host:port`, known once it is started. */
let HOST = "";
const REPO = "acme/agent";
const tagRef = () => `oci://${HOST}/${REPO}@1.0.0`;

let workdir: string;
let manifestsDir: string;
let reg: InMemoryRegistry;

beforeEach(async () => {
  workdir = await fs.mkdtemp(path.join(os.tmpdir(), "telo-nested-install-"));
  manifestsDir = path.join(workdir, ".telo", "manifests");
  reg = await startInMemoryRegistry();
  HOST = reg.host;
});

afterEach(async () => {
  await reg.close();
  await fs.rm(workdir, { recursive: true, force: true });
});

const pinOf = async (text: string) =>
  `sha256-${await sha256Base64Url(new TextEncoder().encode(text))}`;

async function publishAndWriteApp(
  options: { byDigest?: boolean } = {},
): Promise<{ app: string; digest: string; chatIndex: Awaited<ReturnType<OciTransport["layerIndex"]>> }> {
  const transport = new OciTransport();
  const chatLayers: PayloadLayer[] = [
    { role: "common", files: [{ name: "prompt.md", content: Buffer.from("be helpful") }] },
  ];
  const chatIndex = await transport.layerIndex(chatLayers);
  const chat = injectLayerIndex(
    "kind: Telo.Library\nmetadata:\n  name: Chat\n---\nkind: Telo.JsonSchema\nmetadata:\n  name: Prompt\nschema:\n  type: string\n",
    chatIndex,
  );
  const agent = `kind: Telo.Library\nmetadata:\n  name: Agent\n  version: 1.0.0\nimports:\n  Chat: ./chat#${await pinOf(chat)}\n`;
  const result = await transport.publish(`oci://${HOST}/${REPO}`, {
    manifest: agent,
    layers: [],
    nested: [{ path: "chat/telo.yaml", manifest: chat, layers: chatLayers }],
  });
  const app = path.join(workdir, "app", "telo.yaml");
  await fs.mkdir(path.dirname(app), { recursive: true });
  const ref = options.byDigest ? `oci://${HOST}/${REPO}@${result.digest}` : tagRef();
  await fs.writeFile(
    app,
    `kind: Telo.Application\nmetadata:\n  name: App\nimports:\n  Agent: ${ref}#${await pinOf(agent)}\n`,
  );
  return { app, digest: result.digest!, chatIndex };
}

/** The nested library's module files, read through the tree the runtime materializes. */
async function chatPrompt(digest: string, chatIndex: Awaited<ReturnType<OciTransport["layerIndex"]>>, manifests: string) {
  const files = await new ModuleArtifact({
    pinnedRef: `oci://${HOST}/${REPO}@${digest}/chat`,
    layers: chatIndex,
    dir: path.join(manifests, "oci", HOST.replaceAll(":", "%3A"), ...REPO.split("/"), "1.0.0", "chat"),
    transports: defaultTransportRegistry(),
  }).materializeModuleFiles();
  return fs.readFile(path.join(files.dir, "prompt.md"), "utf-8");
}

async function loadGraph(app: string) {
  const loader = new Loader([new LocalFileSource(), ...defaultTransportRegistry().sources()]);
  const graph = await loader.loadGraph(app, { desugarImports: true, migrate: true });
  expect(graph.errors).toEqual([]);
  return graph;
}

describe("install over an artifact with a nested library", () => {
  it("records the parent's digest, warms the nested layers, and then loads offline", async () => {
    const { app, digest, chatIndex } = await publishAndWriteApp();
    const entryDir = path.dirname(app);
    const graph = await loadGraph(app);

    await writeManifestCache(graph, entryDir, manifestsDir);
    await writeNestedOriginDigests(graph, manifestsDir);
    const warmed = await warmModuleLayers(
      graph,
      entryDir,
      manifestsDir,
      hostPlatformTarget(),
      path.dirname(manifestsDir),
      defaultTransportRegistry(),
    );
    expect(warmed.gaps).toEqual([]);

    expect((await readOriginDigests(manifestsDir)).get(`oci://${HOST}/${REPO}@1.0.0`)).toBe(digest);
    expect(await chatPrompt(digest, chatIndex, manifestsDir)).toBe("be helpful");

    await reg.close();
    const kernel = new Kernel({
      env: {},
      sources: [new LocalFileSource(), new LocalManifestCacheSource(entryDir, manifestsDir)],
    });
    await kernel.load(app, { cacheDir: path.join(workdir, ".telo") });
    expect(kernel.getLoadedGraph()).toBeDefined();
  });

  it("records nothing for a parent imported by digest, which is its own identity", async () => {
    const { app } = await publishAndWriteApp({ byDigest: true });
    const graph = await loadGraph(app);

    expect(await writeNestedOriginDigests(graph, manifestsDir)).toBe(0);
    expect((await readOriginDigests(manifestsDir)).size).toBe(0);
  });

  it("locates a diagnostic inside the nested module by its parent as written", async () => {
    const { app } = await publishAndWriteApp();
    const graph = await loadGraph(app);
    const location = resolveLocation(
      graph,
      { message: "x", data: { resource: { kind: "Telo.JsonSchema", name: "Prompt" } } },
      app,
    );
    expect(location!.startsWith(`${tagRef()}, nested module 'chat':`)).toBe(true);
    expect(location).toMatch(/:\d+:\d+$/);
  });
});

describe("telo package over an artifact with a nested library", () => {
  it("carries the parent's digest record and the nested library's layers", async () => {
    const { app, digest, chatIndex } = await publishAndWriteApp();
    const { payload } = await buildAppPayload({
      manifestPath: app,
      platform: { os: "linux", arch: "amd64", libc: "gnu", abi: "node-137" },
      report: () => {},
    });

    const unpacked = path.join(workdir, "unpacked");
    await unpackPayload(payload, unpacked);
    const manifests = path.join(unpacked, "cache", "manifests");
    expect((await readOriginDigests(manifests)).get(`oci://${HOST}/${REPO}@1.0.0`)).toBe(digest);
    expect(await chatPrompt(digest, chatIndex, manifests)).toBe("be helpful");
  }, 60_000);
});

describe("a cache any command populates loads offline", () => {
  async function loadsOffline(app: string): Promise<void> {
    await reg.close();
    const kernel = new Kernel({
      env: {},
      sources: [
        new LocalFileSource(),
        new LocalManifestCacheSource(path.dirname(app), manifestsDir),
      ],
    });
    await kernel.load(app, { cacheDir: path.join(workdir, ".telo") });
    expect(kernel.getLoadedGraph()).toBeDefined();
  }

  it("after telo run", async () => {
    const { app, digest } = await publishAndWriteApp();
    const kernel = new Kernel({
      env: {},
      sources: [new LocalFileSource(), ...defaultTransportRegistry().sources()],
    });
    await kernel.load(app, { cacheDir: path.join(workdir, ".telo") });

    await persistManifestCache(
      { cacheWrite: true, path: app } as never,
      kernel,
      createLogger(false),
      path.join(workdir, ".telo"),
    );

    expect((await readOriginDigests(manifestsDir)).get(`oci://${HOST}/${REPO}@1.0.0`)).toBe(digest);
    await loadsOffline(app);
  });

  it("after telo check", async () => {
    const { app, digest } = await publishAndWriteApp();
    const input = { entryPath: app, cacheRoot: path.join(workdir, ".telo"), cacheSealed: false };
    const target = cacheTargetFor(input)!;

    await checkOne(input, openSession([target]), true, createLogger(false));

    expect((await readOriginDigests(manifestsDir)).get(`oci://${HOST}/${REPO}@1.0.0`)).toBe(digest);
    await loadsOffline(app);
  });
});

describe("telo check after a tag moves", () => {
  const AGENT = "kind: Telo.Library\nmetadata:\n  name: Agent\n  version: 1.0.0\n";

  async function publishAgent(text: string): Promise<string> {
    return (await new OciTransport().publish(`oci://${HOST}/${REPO}`, { manifest: text, layers: [] })).digest!;
  }

  /** An application importing the agent by its tag, unpinned, so `check`
   *  revalidates the tag. */
  async function writeUnpinnedApp(): Promise<string> {
    const app = path.join(workdir, "app", "telo.yaml");
    await fs.mkdir(path.dirname(app), { recursive: true });
    await fs.writeFile(app, `kind: Telo.Application\nmetadata:\n  name: App\nimports:\n  Agent: ${tagRef()}\n`);
    return app;
  }

  const copyOf = (digest: string) =>
    path.join(manifestsDir, "oci", HOST.replaceAll(":", "%3A"), ...REPO.split("/"), digest.replaceAll(":", "-"), "telo.yaml");

  async function check(app: string) {
    const input = { entryPath: app, cacheRoot: path.join(workdir, ".telo"), cacheSealed: false };
    return checkOne(input, openSession([cacheTargetFor(input)!]), true, createLogger(false));
  }

  it("keeps the old copy, writes the new one and its index entry, and the next run reads the new one", async () => {
    const first = await publishAgent(AGENT);
    const app = await writeUnpinnedApp();
    await check(app);
    const moved = await publishAgent(AGENT.replace("version: 1.0.0\n", "version: 1.0.0\n  description: moved\n"));

    await check(app);

    expect(await fs.readFile(copyOf(first), "utf-8")).toBe(AGENT);
    expect(await fs.readFile(copyOf(moved), "utf-8")).toContain("description: moved");
    expect((await readOriginDigests(manifestsDir)).get(tagRef())).toBe(moved);

    await reg.close();
    const kernel = new Kernel({
      env: {},
      sources: [new LocalFileSource(), new LocalManifestCacheSource(path.dirname(app), manifestsDir)],
    });
    await kernel.load(app, { cacheDir: path.join(workdir, ".telo") });
    const agent = [...kernel.getLoadedGraph()!.modules.values()].find((m) =>
      m.owner.manifests.some((doc) => doc?.kind === "Telo.Library" && doc.metadata?.name === "Agent"),
    )!;
    expect(agent.owner.source).toBe(pathToFileURL(copyOf(moved)).href);
  });

  // Mode bits do not restrict a directory on Windows, and root writes through them.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("judges the moved tag on a read-only cache and writes nothing to it", async () => {
    await publishAgent(AGENT);
    const app = await writeUnpinnedApp();
    await check(app);
    await publishAgent(`${AGENT}---\nkind: Telo.JsonSchema\nmetadata:\n  name: Bad-Name\nschema:\n  type: string\n`);

    const before = await snapshot(manifestsDir);
    await setWritable(manifestsDir, false);
    try {
      const outcome = await check(app);
      expect(outcome.diagnostics.map((d) => d.code)).toContain("INVALID_NAME");
    } finally {
      await setWritable(manifestsDir, true);
    }
    expect(await snapshot(manifestsDir)).toEqual(before);
  });
});

/** Every file under `dir` with its bytes. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    out[path.relative(dir, file)] = await fs.readFile(file, "utf-8");
  }
  return out;
}

/** Make every directory under `dir`, and `dir`, writable or not. */
async function setWritable(dir: string, writable: boolean): Promise<void> {
  const dirs = [dir];
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) dirs.push(path.join(entry.parentPath, entry.name));
  }
  for (const d of writable ? dirs : dirs.reverse()) await fs.chmod(d, writable ? 0o755 : 0o555);
}

describe("--pin-local", () => {
  it("leaves an import of a library below the importer untouched, even when it is a workspace module", async () => {
    await fs.writeFile(
      path.join(workdir, "telo-workspace.yaml"),
      "release:\n  units:\n    - { path: examples/app/chat, ecosystem: telo }\n",
    );
    const chatDir = path.join(workdir, "examples", "app", "chat");
    await fs.mkdir(chatDir, { recursive: true });
    await fs.writeFile(
      path.join(chatDir, "telo.yaml"),
      "kind: Telo.Library\nmetadata:\n  name: Chat\n  version: 1.0.0\n",
    );
    const pinner = new LocalImportPinner({ rungs: {} as never });
    expect(await pinner.verdictFor(path.join(workdir, "examples", "app"), "./chat")).toEqual({
      kind: "unmanaged",
    });
  });
});
