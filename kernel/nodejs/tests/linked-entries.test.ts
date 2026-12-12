import type { ArtifactLayer } from "@telorun/analyzer";
import { NOOP_LOGGER, type Logger } from "@telorun/sdk";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { computeFilesIntegrity, type PayloadFile } from "../src/bundle/files-integrity.js";
import { ModuleArtifact } from "../src/bundle/module-artifact.js";
import { BundleControllerLoader } from "../src/controller-loaders/bundle-loader.js";
import type { ResolvedSiblingLibrary } from "../src/controller-loaders/sibling-libraries.js";
import type { TransportRegistry } from "../src/transports/transport-registry.js";

/**
 * Bundles a published entry holds are imported from linked entries under
 * `<cache root>/linked/` (`kernel/specs/runtime-seam.md` §9): one per strongly
 * connected set of the bundle graph, a build family with no index entries.
 */

const twoDaysAgo = () => new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
const file = (name: string, content: string): PayloadFile => ({ name, content: Buffer.from(content) });

describe("linked entries", () => {
  let dir: string;
  let cacheRoot: string;

  beforeEach(() => {
    // Long form: the test runner's loader cannot import under a Windows 8.3 short name (`RUNNER~1`).
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "telo-linked-entries-")));
    cacheRoot = path.join(dir, "cache");
  });

  afterEach(() => {
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) fs.chmodSync(path.join(entry.parentPath, entry.name), 0o755);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** A published module with a `js` library layer and a `js` controller layer. */
  async function publishedModule(name: string, library: PayloadFile[], controller: PayloadFile[]) {
    const layers: ArtifactLayer[] = [
      { role: "library", selector: { format: "js" }, blob: `sha256:${"1".repeat(63)}${name.length}`, integrity: await computeFilesIntegrity(library) },
      { role: "controller", selector: { format: "js" }, blob: `sha256:${"2".repeat(63)}${name.length}`, integrity: await computeFilesIntegrity(controller) },
    ];
    const byBlob = new Map([
      [layers[0]!.blob, library],
      [layers[1]!.blob, controller],
    ]);
    const moduleDir = path.join(dir, name);
    fs.mkdirSync(moduleDir, { recursive: true });
    return new ModuleArtifact({
      pinnedRef: `oci://reg.test/acme/${name}@1.0.0#sha256-abc`,
      layers,
      dir: moduleDir,
      transports: { fetchLayer: async (_ref: string, blob: string) => byBlob.get(blob)! } as unknown as TransportRegistry,
    });
  }

  function libraryOf(name: string, artifact: ModuleArtifact, libraries: Map<string, ResolvedSiblingLibrary>): ResolvedSiblingLibrary {
    return {
      specifier: `@acme/${name}`,
      selector: { format: "js" },
      path: `nodejs/${name}.mjs`,
      moduleDir: path.join(dir, name),
      artifact,
      moduleSource: `oci://reg.test/acme/${name}@1.0.0`,
      moduleVersion: "1.0.0",
      libraries,
    };
  }

  it("runs two libraries that import each other as one module scope each, with no warning", async () => {
    const alpha = await publishedModule(
      "alpha",
      [file("nodejs/alpha.mjs", 'import { beta } from "@acme/beta";\nlet count = 0;\nexport const bump = () => ++count;\nexport const counted = () => count;\nexport const alpha = () => beta;\n')],
      [file("nodejs/c.mjs", 'import { counted } from "@acme/alpha";\nexport const create = () => counted();\n')],
    );
    const beta = await publishedModule(
      "beta",
      [file("nodejs/beta.mjs", 'import { bump } from "@acme/alpha";\nexport const beta = "beta";\nexport const bumpFromBeta = () => bump();\n')],
      [file("nodejs/c.mjs", 'import { bumpFromBeta } from "@acme/beta";\nexport const create = () => bumpFromBeta();\n')],
    );
    const alphaLibraries = new Map<string, ResolvedSiblingLibrary>();
    const betaLibraries = new Map<string, ResolvedSiblingLibrary>();
    const alphaLibrary = libraryOf("alpha", alpha, alphaLibraries);
    const betaLibrary = libraryOf("beta", beta, betaLibraries);
    alphaLibraries.set("@acme/beta", betaLibrary);
    betaLibraries.set("@acme/alpha", alphaLibrary);

    const warnings: string[] = [];
    const log: Logger = { ...NOOP_LOGGER, warn: (message) => void warnings.push(message), with: () => log };
    const loader = new BundleControllerLoader(cacheRoot, log);
    const purl = "pkg:telo/local/js?path=./nodejs/c.mjs";
    const fromBeta = await loader.load(purl, "oci://reg.test/acme/beta@1.0.0", beta, new Map([["@acme/beta", betaLibrary]]));
    const fromAlpha = await loader.load(purl, "oci://reg.test/acme/alpha@1.0.0", alpha, new Map([["@acme/alpha", alphaLibrary]]));

    const create = (instance: unknown) => (instance as { create(): number }).create();
    expect(create(fromBeta.instance)).toBe(1);
    expect(create(fromBeta.instance)).toBe(2);
    expect(create(fromAlpha.instance)).toBe(2);
    expect(warnings).toEqual([]);
  });

  it("reclaims an unused linked entry a day old once another is published", async () => {
    const stale = path.join(cacheRoot, "linked", "f".repeat(32));
    fs.mkdirSync(stale, { recursive: true });
    fs.utimesSync(stale, twoDaysAgo(), twoDaysAgo());
    const module = await publishedModule("gamma", [file("nodejs/gamma.mjs", "export const g = 1;\n")], [
      file("nodejs/c.mjs", "export const create = () => 'gamma';\n"),
    ]);

    await new BundleControllerLoader(cacheRoot).resolve("pkg:telo/local/js?path=./nodejs/c.mjs", "oci://reg.test/acme/gamma@1.0.0", module);

    const names = fs.readdirSync(path.join(cacheRoot, "linked"));
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(names).not.toContain(path.basename(stale));
  });

  // Mode bits do not restrict a directory on Windows, and root writes through them.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("marks and removes nothing in a cache it cannot write", async () => {
    const source = path.join(dir, "working", "nodejs", "src", "index.mjs");
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, "export const create = () => 'working';\n");
    const purl = "pkg:telo/local/js?path=./nodejs/c.mjs&local_path=./nodejs/src/index.mjs";
    const baseUri = pathToFileURL(path.join(dir, "working", "telo.yaml")).href;
    const warmed = path.join(dir, "warmed");
    await new BundleControllerLoader(warmed).load(purl, baseUri);

    // The warmed cache, read where this process has not written before.
    fs.cpSync(warmed, cacheRoot, { recursive: true });
    const families = ["controller-src", "linked"].map((family) => path.join(cacheRoot, family));
    for (const family of families) fs.mkdirSync(path.join(family, "e".repeat(32)));
    const entries = families.flatMap((family) => fs.readdirSync(family).map((name) => path.join(family, name)));
    for (const entry of entries) fs.utimesSync(entry, twoDaysAgo(), twoDaysAgo());
    const before = entries.map((entry) => fs.statSync(entry).mtimeMs);
    for (const family of families) fs.chmodSync(family, 0o555);

    const loaded = await new BundleControllerLoader(cacheRoot).load(purl, baseUri);

    expect((loaded.instance as { create(): string }).create()).toBe("working");
    expect(entries.map((entry) => fs.statSync(entry).mtimeMs)).toEqual(before);
  });
});
