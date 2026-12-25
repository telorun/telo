import { Loader, moduleIdentitiesOf, sha256Base64Url, type LoadedGraph } from "@telorun/analyzer";
import {
  Kernel,
  LocalFileSource,
  LocalManifestCacheSource,
  OciTransport,
  defaultTransportRegistry,
} from "@telorun/kernel";
import { startInMemoryRegistry, type InMemoryRegistry } from "@telorun/oci-client/in-memory-registry";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cacheTargetFor, openSession } from "../src/check-session.js";
import { checkOne } from "../src/commands/check.js";
import { install } from "../src/commands/install.js";
import { createLogger } from "../src/logger.js";
import { Output, installOutput } from "../src/output.js";
import { buildApplicationClosure } from "../src/bill-of-materials/module-closure.js";
import { loadChildApplications } from "../src/package/application-closure.js";
import { unpackPayload } from "../src/package/app-payload.js";
import { buildAppPayload } from "../src/package/build-app-payload.js";

/**
 * An application reaching several versions of one library: it loads one of
 * them, and what the others say is kept, since the choice is made from it.
 */

let registry: InMemoryRegistry;
let dir: string;
let restoreOutput: () => void;
let stdout: string[];
const savedCache = process.env.TELO_CACHE_DIR;

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-two-versions-")));
  registry = await startInMemoryRegistry();
  delete process.env.TELO_CACHE_DIR;
  stdout = [];
  restoreOutput = installOutput(
    new Output({
      format: "json",
      stdout: { write: (chunk) => stdout.push(chunk) },
      stderr: { write: () => true },
      env: { NO_COLOR: "1" },
    }),
  );
});

afterEach(async () => {
  restoreOutput();
  process.exitCode = undefined;
  if (savedCache !== undefined) process.env.TELO_CACHE_DIR = savedCache;
  await registry.close();
  await fs.rm(dir, { recursive: true, force: true });
});

const pinOf = async (text: string) => `sha256-${await sha256Base64Url(new TextEncoder().encode(text))}`;
const refOf = (version: string) => `oci://${registry.host}/acme/base@${version}`;

/** Publishes the library at `version`, shipping one of its own inside it, and answers its pinned ref. */
async function publish(version: string, extra = ""): Promise<string> {
  const inner = `kind: Telo.Library\nmetadata: { name: Inner, version: ${version} }\n`;
  const manifest = `kind: Telo.Library\nmetadata: { name: Base, version: ${version} }\nimports:\n  Inner: ./inner#${await pinOf(inner)}\n${extra}`;
  await new OciTransport().publish(`oci://${registry.host}/acme/base`, {
    manifest,
    layers: [],
    nested: [{ path: "inner/telo.yaml", manifest: inner, layers: [] }],
  });
  return `${refOf(version)}#${await pinOf(manifest)}`;
}

async function write(file: string, text: string): Promise<string> {
  const target = path.join(dir, file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, text);
  return target;
}

const importing = (kind: string, name: string, imports: Record<string, string>, rest = "") =>
  `kind: ${kind}\nmetadata: { name: ${name}, version: 1.0.0, license: MIT }\nimports:\n${Object.entries(imports)
    .map(([alias, source]) => `  ${alias}: ${source}\n`)
    .join("")}${rest}`;

/** An application importing the library at `own` beside a library importing it at `theirs`. */
async function application(own: string, theirs: string): Promise<string> {
  await write("lib/telo.yaml", importing("Telo.Library", "Lib", { Base: theirs }));
  return write("app/telo.yaml", importing("Telo.Application", "App", { Base: own, Lib: "../lib" }));
}

const versionsOf = (modules: LoadedGraph["modules"]) =>
  [...modules.values()].flatMap(({ owner }) => {
    const metadata = owner.manifests[0]?.metadata as { name?: string; version?: string };
    return metadata.name === "Base" || metadata.name === "Inner" ? [`${metadata.name}@${metadata.version}`] : [];
  }).sort();

/** What a load reading only the cache at `manifestsDir` loads and leaves, the registry gone. */
async function loadedOffline(app: string, manifestsDir: string) {
  await registry.close();
  const kernel = new Kernel({
    env: {},
    sources: [new LocalFileSource(), new LocalManifestCacheSource(path.dirname(app), manifestsDir)],
  });
  await kernel.load(app, { cacheDir: path.dirname(manifestsDir) });
  const graph = kernel.getLoadedGraph()!;
  return { loaded: versionsOf(graph.modules), unloaded: versionsOf(graph.unloaded!.modules) };
}

const CHOICE = { loaded: ["Base@1.1.0", "Inner@1.1.0"], unloaded: ["Base@1.0.0", "Inner@1.0.0"] };

describe("an application reaching two versions of a library", () => {
  it("chooses the same version with no registry once it is installed", async () => {
    const older = await publish("1.0.0");
    const app = await application(await publish("1.1.0"), older);

    await install({ paths: [app] });

    expect(JSON.parse(stdout.join(""))).toMatchObject({ ok: true });
    expect(await loadedOffline(app, path.join(dir, "app", ".telo", "cache", "manifests"))).toEqual(CHOICE);
  });

  it("carries both manifests when it is packaged", async () => {
    const older = await publish("1.0.0");
    const app = await application(await publish("1.1.0"), older);

    const { payload } = await buildAppPayload({
      manifestPath: app,
      platform: { os: "linux", arch: "amd64", libc: "gnu", abi: "node-137" },
      report: () => {},
    });

    const unpacked = path.join(dir, "unpacked");
    await unpackPayload(payload, unpacked);
    expect(await loadedOffline(app, path.join(unpacked, "cache", "manifests"))).toEqual(CHOICE);
  }, 60_000);

  it("follows the moved tag of the version it loads, whatever pin the replaced one carries", async () => {
    const older = await publish("1.0.0");
    await publish("1.1.0");
    const app = await application(refOf("1.1.0"), older);
    const input = { entryPath: app, cacheRoot: path.join(dir, "cache"), cacheSealed: false };
    const check = () => checkOne(input, openSession([cacheTargetFor(input)!]), true, createLogger(false));
    expect((await check()).diagnostics).toEqual([]);

    await publish("1.1.0", "---\nkind: Telo.JsonSchema\nmetadata: { name: Bad-Name }\nschema: { type: string }\n");

    expect((await check()).diagnostics.map(({ code }) => code)).toContain("INVALID_NAME");
  });
});

describe("the closure of an application running another", () => {
  it("holds a version one replaced and the other loads as loaded, each answering as itself", async () => {
    const [oldest, older, newer] = [await publish("0.9.0"), await publish("1.0.0"), await publish("1.1.0")];
    await write(
      "runner/telo.yaml",
      `kind: Telo.Library
metadata: { name: Runner, version: 1.0.0 }
exports: { kinds: [Runs] }
---
kind: Telo.Definition
metadata: { name: Runs }
extends: Telo.Task
schema:
  type: object
  properties: { source: { type: string, x-telo-application-source: {} } }
`,
    );
    await write("lib/telo.yaml", importing("Telo.Library", "Lib", { Base: older }));
    await write("child/lib/telo.yaml", importing("Telo.Library", "ChildLib", { Base: oldest }));
    await write("child/telo.yaml", importing("Telo.Application", "Child", { Base: older, Lib: "./lib" }));
    const app = await write(
      "app/telo.yaml",
      importing(
        "Telo.Application",
        "App",
        { Base: newer, Lib: "../lib", Runner: "../runner" },
        "---\nkind: Runner.Runs\nmetadata: { name: child }\nsource: ../child/telo.yaml\n",
      ),
    );
    const loader = new Loader([new LocalFileSource(), ...defaultTransportRegistry().sources()]);
    const entry = await loader.loadGraph(app, { desugarImports: true, migrate: true });

    const { graph } = await loadChildApplications(loader, entry, "app");

    expect(versionsOf(entry.unloaded!.modules)).toEqual(["Base@1.0.0", "Inner@1.0.0"]);
    expect(versionsOf(graph.modules)).toEqual(["Base@1.0.0", "Base@1.1.0", "Inner@1.0.0", "Inner@1.1.0"]);
    expect(versionsOf(graph.unloaded!.modules)).toEqual(["Base@0.9.0", "Inner@0.9.0"]);
    expect([...graph.overrides.keys()]).toEqual([refOf("0.9.0")]);
    const identities = moduleIdentitiesOf(graph);
    const [of10, of11] = [identities.identityOf(refOf("1.0.0"))!, identities.identityOf(refOf("1.1.0"))!];
    expect(of10).not.toBe(of11);
    expect([identities.nameOf(of10), identities.nameOf(of11)]).toEqual(["Base", "Base"]);
  });
});

describe("the bill of materials of an application reaching two versions", () => {
  it("lists the version it loads once, named by the pin it was loaded with", async () => {
    const older = await publish("1.0.0");
    const newer = await publish("1.1.0");
    const app = await application(newer, older);

    const outcome = await buildApplicationClosure({ manifest: app, scope: {}, log: createLogger(false), check: false });

    if (!outcome.ok) throw new Error(JSON.stringify(outcome.refusals.map((refusal) => refusal.diagnostics)));
    const bases = outcome.closure.modules.filter(({ subject }) => subject.name === "Base");
    expect(bases.map(({ ref }) => ref)).toEqual([newer.slice(newer.indexOf("#") + 1)]);
  });
});
