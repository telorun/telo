import { sha256Base64Url, type ManifestSource } from "@telorun/analyzer";
import { startInMemoryRegistry, type InMemoryRegistry } from "@telorun/oci-client/in-memory-registry";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { injectLayerIndex } from "../src/bundle/files-integrity.js";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { LocalManifestCacheSource } from "../src/manifest-sources/local-manifest-cache-source.js";
import { readOriginDigests } from "../src/manifest-sources/origin-digests.js";
import { KernelRuntimeSeam } from "../src/runtime-seam.js";
import { OciTransport } from "../src/transports/oci/oci-transport.js";
import { CHILD_COMMAND } from "./runtime-child-command.js";

/**
 * What a load read is saved to the shared manifest cache by the kernel that
 * loaded it — a child's under either isolation included — and children starting
 * at once share one download (`kernel/specs/runtime-seam.md` §7, §9). A registry
 * on loopback serves the modules and counts what it is asked.
 */

const START_CHILDREN = fileURLToPath(new URL("./__fixtures__/runtime-child/start-children.mjs", import.meta.url));

/** Raised above the runner's default: a host process starts four child processes, twice. */
const CHILD_PROCESSES_MS = 120_000;

/** Mode bits do not restrict a directory on Windows, and root writes through them. */
const MODE_BITS_IGNORED = process.platform === "win32" || process.getuid?.() === 0;

let workdir: string;
let cacheDir: string;
let manifestsDir: string;
let registry: InMemoryRegistry;

beforeEach(async () => {
  workdir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-child-cache-")));
  cacheDir = path.join(workdir, "cache");
  manifestsDir = path.join(cacheDir, "manifests");
  registry = await startInMemoryRegistry();
});

afterEach(async () => {
  await registry.close();
  await fs.rm(workdir, { recursive: true, force: true });
});

const pinOf = async (text: string) => `sha256-${await sha256Base64Url(new TextEncoder().encode(text))}`;

const library = (name: string, rest = "") => `kind: Telo.Library\nmetadata:\n  name: ${name}\n  version: 1.0.0\n${rest}`;

/** Publishes `manifest` at `1.0.0` of `repo`: its ref by tag, and the digest it was given. */
async function publish(repo: string, manifest: string): Promise<{ tag: string; pinned: string; digest: string }> {
  const { digest } = await new OciTransport().publish(`oci://${registry.host}/${repo}`, { manifest, layers: [] });
  const tag = `oci://${registry.host}/${repo}@1.0.0`;
  return { tag, pinned: `${tag}#${await pinOf(manifest)}`, digest: digest! };
}

async function writeApp(name: string, body = ""): Promise<string> {
  const file = path.join(workdir, "apps", name, "telo.yaml");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `kind: Telo.Application\nmetadata: { name: ${name}, version: 1.0.0 }\n${body}`);
  return file;
}

const manifestRequests = (repo: string) =>
  registry.requests.filter((r) => r.method === "GET" && r.path === `/v2/${repo}/manifests/1.0.0`).length;

/** Where the cache holds the manifests of the artifact `digest` names. */
const copyOf = (repo: string, digest: string, file = "telo.yaml") =>
  path.join(manifestsDir, "oci", registry.host.replaceAll(":", "%3A"), ...repo.split("/"), digest.replace(":", "-"), file);

/** Every file under `dir`, relative to it; none for a directory that does not exist. */
async function filesUnder(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return entries.filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name))).sort();
}

/** The seam of a kernel that loaded an application importing nothing. */
async function parentSeam(
  options: { sources?: ManifestSource[]; cacheDir?: string; writeCache?: boolean } = {},
): Promise<KernelRuntimeSeam> {
  const kernel = new Kernel({
    sources: options.sources ?? [new LocalFileSource(), new LocalManifestCacheSource("", manifestsDir)],
    env: {},
    childCommand: CHILD_COMMAND,
  });
  await kernel.load(await writeApp("Parent"), {
    cacheDir: options.cacheDir ?? cacheDir,
    ...(options.writeCache !== undefined ? { writeCache: options.writeCache } : {}),
  });
  return new KernelRuntimeSeam(kernel);
}

async function runToEnd(seam: KernelRuntimeSeam, app: string, isolation: "none" | "process" = "none") {
  const run = await seam.run(app, { isolation });
  let stderr = "";
  for await (const chunk of run.stderr) stderr += chunk;
  return { exitCode: await run.exitCode, stderr };
}

describe.each(["none", "process"] as const)("children under isolation: %s", (isolation) => {
  it("starting at once over an empty cache download a pinned module once, and a later process downloads nothing", async () => {
    const { pinned } = await publish("acme/tool", library("Tool"));
    const children = await Promise.all(
      ["One", "Two", "Three", "Four"].map((name) => writeApp(name, `imports: { Tool: "${pinned}" }\n`)),
    );
    const parent = await writeApp("Parent");
    /** A host process of its own, so nothing it read is remembered by the next. */
    const startAll = async () => {
      const { stdout } = await promisify(execFile)(process.execPath, [
        START_CHILDREN,
        JSON.stringify({ parent, children, isolation, cacheDir }),
      ]);
      return JSON.parse(stdout) as Array<{ exitCode: number; stderr: string }>;
    };
    const passed = children.map(() => ({ exitCode: 0, stderr: "" }));

    expect(await startAll()).toEqual(passed);
    expect(manifestRequests("acme/tool")).toBe(1);

    await registry.close();
    expect(await startAll()).toEqual(passed);
  }, CHILD_PROCESSES_MS);
});

describe("what a load saves", () => {
  it("is each copy under the digest its own read reached, when a tag moves between two children's reads", async () => {
    const first = library("Tool", "imports: { Gate: gate://slow }\n");
    const second = library("Tool", "exports: {}\n");
    const before = await publish("acme/tool", first);
    // Read by the first child once it holds the tool's text, answered when the second is done.
    let asked!: () => void;
    let release!: () => void;
    const gateAsked = new Promise<void>((resolve) => (asked = resolve));
    const gateReleased = new Promise<void>((resolve) => (release = resolve));
    const gate: ManifestSource = {
      supports: (url) => url.startsWith("gate://"),
      read: async (url) => {
        asked();
        await gateReleased;
        return { text: library("Gate"), source: url };
      },
      resolveRelative: (_base, relative) => relative,
    };
    // No cache source, so the second child asks the registry whatever the first saved.
    const seam = await parentSeam({ sources: [gate, new LocalFileSource()] });
    const app = `imports: { Tool: "${before.tag}" }\n`;

    const slow = runToEnd(seam, await writeApp("Slow", app));
    await gateAsked;
    const after = await publish("acme/tool", second);
    expect(await runToEnd(seam, await writeApp("Quick", app))).toEqual({ exitCode: 0, stderr: "" });
    release();
    expect(await slow).toEqual({ exitCode: 0, stderr: "" });

    expect(after.digest).not.toBe(before.digest);
    expect(await fs.readFile(copyOf("acme/tool", before.digest), "utf-8")).toBe(first);
    expect(await fs.readFile(copyOf("acme/tool", after.digest), "utf-8")).toBe(second);
  });

  it("is the same for a module nested in an artifact whether a root or a child process read it", async () => {
    const transport = new OciTransport();
    const layers = [{ role: "common" as const, files: [{ name: "prompt.md", content: Buffer.from("be helpful") }] }];
    const chat = injectLayerIndex(
      library("Chat", "---\nkind: Telo.JsonSchema\nmetadata: { name: Prompt }\nschema: { type: string, description: !include-text prompt.md }\n"),
      await transport.layerIndex(layers),
    );
    const ordering = library("Ordering");
    const agent = library(
      "Agent",
      `imports:\n  Chat: ./chat#${await pinOf(chat)}\n  Ordering: ./ordering.yaml#${await pinOf(ordering)}\n`,
    );
    const { digest } = await transport.publish(`oci://${registry.host}/acme/agent`, {
      manifest: agent,
      layers: [],
      nested: [
        { path: "chat/telo.yaml", manifest: chat, layers },
        { path: "ordering.yaml", manifest: ordering, layers: [] },
      ],
    });
    const app = await writeApp("App", `imports: { Agent: "oci://${registry.host}/acme/agent@1.0.0#${await pinOf(agent)}" }\n`);

    const rootCache = path.join(workdir, "root-cache");
    const root = new Kernel({ sources: [new LocalFileSource()], env: {} });
    await root.load(app, { cacheDir: rootCache });
    await root.start();
    expect(await runToEnd(await parentSeam(), app, "process")).toEqual({ exitCode: 0, stderr: "" });

    // The copies, the tag's index entry and chat's own layer tree alike.
    const saved = await filesUnder(manifestsDir);
    expect(saved).toEqual(await filesUnder(path.join(rootCache, "manifests")));
    expect(saved).toContain(path.relative(manifestsDir, copyOf("acme/agent", digest!, path.join("chat", "telo.yaml"))));
    expect(saved).toContain(path.relative(manifestsDir, copyOf("acme/agent", digest!, "ordering.yaml")));
    expect(saved.filter((file) => file.includes(path.join("1.0.0", "chat", ".trees")) && file.endsWith("prompt.md"))).toHaveLength(1);
  });

  it("is there when the load is then refused", async () => {
    const tool = library("Tool");
    const { pinned, digest } = await publish("acme/tool", tool);
    const app = await writeApp("Refused", `imports: { Tool: "${pinned}" }\n---\nkind: Tool.Missing\nmetadata: { name: broken }\n`);
    expect((await runToEnd(await parentSeam(), app)).exitCode).toBe(1);
    expect(await fs.readFile(copyOf("acme/tool", digest), "utf-8")).toBe(tool);
  });

  it("includes an import a reconcile added", async () => {
    const tool = library("Tool");
    const { pinned, digest } = await publish("acme/tool", tool);
    const app = await writeApp("Edited");
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
    await kernel.load(app, { cacheDir });
    await kernel.boot();
    await writeApp("Edited", `imports: { Tool: "${pinned}" }\n`);
    await kernel.reconcile();
    await kernel.teardown();
    expect(await fs.readFile(copyOf("acme/tool", digest), "utf-8")).toBe(tool);
  });
});

describe("a cache nothing may be written to", () => {
  /** Two children one after the other: the second finds no copy, and joins no download. */
  async function twoChildren(seam: KernelRuntimeSeam): Promise<void> {
    const { pinned } = await publish("acme/tool", library("Tool"));
    for (const name of ["One", "Two"]) {
      const app = await writeApp(name, `imports: { Tool: "${pinned}" }\n`);
      expect((await runToEnd(seam, app)).exitCode).toBe(0);
    }
    expect(manifestRequests("acme/tool")).toBe(1);
  }

  it("with cache writes off stays empty, a pinned module still being downloaded once", async () => {
    await twoChildren(await parentSeam({ writeCache: false }));
    expect(await filesUnder(cacheDir)).toEqual([]);
  });

  it.skipIf(MODE_BITS_IGNORED)("on a read-only root stays empty, a pinned module still being downloaded once", async () => {
    await fs.mkdir(cacheDir);
    await fs.chmod(cacheDir, 0o555);
    try {
      await twoChildren(await parentSeam());
      expect(await filesUnder(cacheDir)).toEqual([]);
    } finally {
      await fs.chmod(cacheDir, 0o755);
    }
  });

  it.skipIf(MODE_BITS_IGNORED)("in one subdirectory alone is one warning on the child's stderr, and the child succeeds", async () => {
    const { pinned } = await publish("acme/tool", library("Tool"));
    await fs.mkdir(manifestsDir, { recursive: true });
    await fs.chmod(manifestsDir, 0o555);
    try {
      const app = await writeApp("App", `imports: { Tool: "${pinned}" }\n`);
      const { exitCode, stderr } = await runToEnd(await parentSeam(), app);
      expect(exitCode).toBe(0);
      const warning = `The manifests this load read could not be stored under the cache ${cacheDir}: `;
      expect(stderr.split(warning)).toHaveLength(2);
      expect(stderr).toContain("TELO_CACHE_WRITE_FAILED");
      expect(stderr).toContain("Set TELO_CACHE_DIR to a directory that can be written.");
    } finally {
      await fs.chmod(manifestsDir, 0o755);
    }
  });
});

describe("a parent imported by digest", () => {
  it("gets no index entry for the modules nested in it: a digest is its own identity", async () => {
    const chat = library("Chat");
    const agent = library("Agent", `imports: { Chat: "./chat#${await pinOf(chat)}" }\n`);
    const { digest } = await new OciTransport().publish(`oci://${registry.host}/acme/agent`, {
      manifest: agent,
      layers: [],
      nested: [{ path: "chat/telo.yaml", manifest: chat, layers: [] }],
    });
    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
    await kernel.load(await writeApp("App", `imports: { Agent: "oci://${registry.host}/acme/agent@${digest}" }\n`), { cacheDir });
    expect(await fs.readFile(copyOf("acme/agent", digest!, path.join("chat", "telo.yaml")), "utf-8")).toBe(chat);
    expect(await readOriginDigests(manifestsDir)).toEqual(new Map());
  });
});
