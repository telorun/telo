import type { ArtifactLayer } from "@telorun/analyzer";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { startInMemoryRegistry, type InMemoryRegistry } from "@telorun/oci-client/in-memory-registry";
import { NOOP_LOGGER, type Logger } from "@telorun/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { computeFilesIntegrity, injectLayerIndex, type PayloadFile } from "../src/bundle/files-integrity.js";
import { materializeStoredLayer, readStoredLayer, storedLayerDirectory } from "../src/bundle/layer-store.js";
import { TransportRegistry } from "../src/transports/transport-registry.js";
import { OciTransport } from "../src/transports/oci/oci-transport.js";

const PROCESS = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "build-cache", "process.mjs");

let cacheRoot: string;

beforeEach(() => {
  cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), "telo-layer-store-"));
});

afterEach(() => {
  fs.rmSync(cacheRoot, { recursive: true, force: true });
});

async function recordLayer(text: string, blobChar: string): Promise<{ layer: ArtifactLayer; files: PayloadFile[] }> {
  const files: PayloadFile[] = [{ name: "sbom.cdx.json", content: Buffer.from(text) }];
  return {
    files,
    layer: { role: "sbom", blob: `sha256:${blobChar.repeat(64)}`, integrity: await computeFilesIntegrity(files) },
  };
}

describe("the layer store", () => {
  it("keeps two modules' records apart by blob", async () => {
    // An owner and a nested file manifest share one module directory; each has
    // a record at the same in-layer path.
    const owner = await recordLayer('{"owner":true}\n', "a");
    const nested = await recordLayer('{"nested":true}\n', "b");
    const fetched: string[] = [];
    const transports = {
      fetchLayer: async (_ref: string, blob: string) => {
        fetched.push(blob);
        return blob === owner.layer.blob ? owner.files : nested.files;
      },
    };
    const store = (layer: ArtifactLayer) =>
      materializeStoredLayer({ cacheRoot, pinnedRef: "oci://registry.example/acme/app@1.0.0", layer, transports });

    const first = await store(owner.layer);
    const second = await store(nested.layer);
    expect(first.dir).toBe(storedLayerDirectory(cacheRoot, owner.layer.blob));
    expect(first.dir).toBe(path.join(cacheRoot, "layers", `sha256-${"a".repeat(64)}`));
    expect(fs.readFileSync(path.join(first.dir, "sbom.cdx.json"), "utf8")).toBe('{"owner":true}\n');
    expect(fs.readFileSync(path.join(second.dir, "sbom.cdx.json"), "utf8")).toBe('{"nested":true}\n');
    expect(fs.readdirSync(path.join(cacheRoot, "layers")).sort()).toEqual([
      `sha256-${"a".repeat(64)}`,
      `sha256-${"b".repeat(64)}`,
    ]);

    await store(owner.layer);
    expect(fetched).toEqual([owner.layer.blob, nested.layer.blob]);
  });

  it("leaves a stored copy that no longer verifies, warns, and runs on a verified copy of its own", async () => {
    const record = await recordLayer('{"owner":true}\n', "d");
    const stored = storedLayerDirectory(cacheRoot, record.layer.blob);
    fs.mkdirSync(stored, { recursive: true });
    fs.writeFileSync(path.join(stored, "sbom.cdx.json"), '{"own');
    const before = fs.statSync(path.join(stored, "sbom.cdx.json")).mtimeMs;

    const child = spawn(
      process.execPath,
      [
        PROCESS,
        "layer",
        JSON.stringify({
          cacheRoot,
          pinnedRef: "oci://registry.example/acme/app@1.0.0",
          layer: record.layer,
          files: record.files.map((file) => ({
            name: file.name,
            content: Buffer.from((file as { content: Buffer }).content).toString("base64"),
          })),
        }),
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    expect(code, stderr).toBe(0);

    const ran = JSON.parse(stdout.trim().split("\n").at(-1)!) as { dir: string; content: string };
    expect(ran.content).toBe('{"owner":true}\n');
    expect(ran.dir).not.toBe(stored);
    expect(stderr).toContain("[TELO_CACHE_ENTRY_CORRUPT]");
    expect(stderr).toContain(stored);
    // The copy of its own ended with the process; the corrupt one is as it was.
    expect(fs.existsSync(ran.dir)).toBe(false);
    expect(fs.readdirSync(stored)).toEqual(["sbom.cdx.json"]);
    expect(fs.readFileSync(path.join(stored, "sbom.cdx.json"), "utf8")).toBe('{"own');
    expect(fs.statSync(path.join(stored, "sbom.cdx.json")).mtimeMs).toBe(before);
  }, 60_000); // a Node process loading the kernel's sources, transformed on first use

  it("never writes or removes in a sealed root, and fetches into the working root instead", async () => {
    const record = await recordLayer('{"owner":true}\n', "c");
    const sealedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "telo-layer-sealed-"));
    try {
      const sealedDir = storedLayerDirectory(sealedRoot, record.layer.blob);
      fs.mkdirSync(sealedDir, { recursive: true });
      fs.writeFileSync(path.join(sealedDir, "sbom.cdx.json"), '{"edited":true}\n');

      expect(await readStoredLayer(sealedRoot, record.layer)).toBeUndefined();
      expect(fs.existsSync(sealedDir)).toBe(true);

      const fetched: string[] = [];
      const stored = await materializeStoredLayer({
        cacheRoot,
        sealedRoot,
        pinnedRef: "oci://registry.example/acme/app@1.0.0",
        layer: record.layer,
        transports: { fetchLayer: async (_ref: string, blob: string) => (fetched.push(blob), record.files) },
      });
      expect(fetched).toEqual([record.layer.blob]);
      expect(stored.dir).toBe(storedLayerDirectory(cacheRoot, record.layer.blob));
      expect(fs.readFileSync(path.join(sealedDir, "sbom.cdx.json"), "utf8")).toBe('{"edited":true}\n');
    } finally {
      fs.rmSync(sealedRoot, { recursive: true, force: true });
    }
  });

  describe("a cache root that cannot take the layer", () => {
    function recorder(): { log: Logger; infos: string[]; warns: string[] } {
      const infos: string[] = [];
      const warns: string[] = [];
      const log: Logger = {
        ...NOOP_LOGGER,
        info: (message) => void infos.push(message),
        warn: (message) => void warns.push(message),
        with: () => log,
      };
      return { log, infos, warns };
    }
    let registry: InMemoryRegistry;
    beforeEach(async () => {
      registry = await startInMemoryRegistry();
    });
    afterEach(async () => {
      await registry.close();
    });

    /** A record published to a real registry; the layer descriptor is the one its index holds. */
    async function published(text: string): Promise<{
      ref: string;
      layer: ArtifactLayer;
      files: PayloadFile[];
      transports: TransportRegistry;
    }> {
      const transport = new OciTransport();
      const layers = [{ role: "sbom" as const, files: [{ name: "sbom.cdx.json", content: Buffer.from(text) }] }];
      const index = await transport.layerIndex(layers);
      const manifest = injectLayerIndex("kind: Telo.Library\nmetadata:\n  name: recorded\n  version: 1.0.0\n", index);
      await transport.publish(`oci://${registry.host}/acme/recorded`, { manifest, layers });
      return {
        ref: `oci://${registry.host}/acme/recorded@1.0.0`,
        layer: index[0],
        files: layers[0].files,
        transports: new TransportRegistry([transport]),
      };
    }

    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("reads a read-only root, and one absent beneath it, as it is: the layer comes from memory, nothing is written, INFO is said once", async () => {
      const record = await published('{"ro":true}\n');
      const readOnly = path.join(cacheRoot, "sealed");
      fs.mkdirSync(readOnly);
      fs.chmodSync(readOnly, 0o555);
      const { log, infos, warns } = recorder();
      try {
        for (const root of [readOnly, path.join(readOnly, "missing", "cache")]) {
          const stored = await materializeStoredLayer({
            cacheRoot: root,
            pinnedRef: record.ref,
            layer: record.layer,
            transports: record.transports,
            log,
          });
          expect(stored.dir).toBeUndefined();
          expect(stored.files).toEqual(record.files);
        }
        expect(fs.readdirSync(readOnly)).toEqual([]);
        expect(infos).toHaveLength(2);
        await materializeStoredLayer({
          cacheRoot: readOnly,
          pinnedRef: record.ref,
          layer: record.layer,
          transports: record.transports,
          log,
        });
        expect(infos).toHaveLength(2);
        expect(warns).toEqual([]);
      } finally {
        fs.chmodSync(readOnly, 0o755);
      }
    });

    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("reports a write that fails on a root judged writable as TELO_CACHE_WRITE_FAILED and still returns the layer", async () => {
      const record = await published('{"full":true}\n');
      // The store's directory cannot be written although the root itself can.
      const layersDir = path.join(cacheRoot, "layers");
      fs.mkdirSync(layersDir);
      fs.chmodSync(layersDir, 0o555);
      const { log, warns } = recorder();
      let stored;
      try {
        stored = await materializeStoredLayer({
          cacheRoot,
          pinnedRef: record.ref,
          layer: record.layer,
          transports: record.transports,
          log,
        });
      } finally {
        fs.chmodSync(layersDir, 0o755);
      }
      expect(stored.dir).toBeUndefined();
      expect(stored.files).toEqual(record.files);
      expect(warns).toHaveLength(1);
      expect(warns[0]).toContain(cacheRoot);
      expect(warns[0]).toContain("TELO_CACHE_DIR");
    });
  });
});
