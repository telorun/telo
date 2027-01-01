import { startInMemoryRegistry, type InMemoryRegistry } from "@telorun/oci-client/in-memory-registry";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { injectLayerIndex } from "../src/bundle/files-integrity.js";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { LocalManifestCacheSource } from "../src/manifest-sources/local-manifest-cache-source.js";
import { OciTransport } from "../src/transports/oci/oci-transport.js";

let cacheDir: string;
let registry: InMemoryRegistry;

beforeEach(async () => {
  cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "telo-published-app-"));
  registry = await startInMemoryRegistry();
});

afterEach(async () => {
  await registry.close();
  await fs.rm(cacheDir, { recursive: true, force: true });
});

const APP = `kind: Telo.Application
metadata: { name: Desk, version: 1.0.0 }
---
kind: Telo.Value
metadata: { name: greeting }
value: !include-text ./greeting.txt
`;

/** Publishes `manifest` at `1.0.0` with the file it embeds, and answers its ref. */
async function publish(manifest: string): Promise<string> {
  const transport = new OciTransport();
  const layers = [{ role: "assets" as const, files: [{ name: "greeting.txt", content: Buffer.from("hello") }] }];
  await transport.publish(`oci://${registry.host}/acme/desk`, {
    manifest: injectLayerIndex(manifest, await transport.layerIndex(layers)),
    layers,
  });
  return `oci://${registry.host}/acme/desk@1.0.0`;
}

/** The application at `ref` started as a new kernel over the shared cache. */
async function started(ref: string): Promise<Kernel> {
  const kernel = new Kernel({
    sources: [new LocalFileSource(), new LocalManifestCacheSource("", path.join(cacheDir, "manifests"))],
    env: {},
  });
  await kernel.load(ref, { cacheDir });
  await kernel.boot();
  return kernel;
}

/** The embedded text of the application at `ref`, as it starts and once it is reconciled. */
async function greetingsOf(ref: string): Promise<unknown[]> {
  const kernel = await started(ref);
  try {
    const first = await kernel.invoke("Telo.Value.greeting", {});
    await kernel.reconcile();
    return [first, await kernel.invoke("Telo.Value.greeting", {})];
  } finally {
    await kernel.teardown();
  }
}

describe("an application run from a registry", () => {
  it("reads a file it embeds from its artifact on the first start and from the cache alone on the next", async () => {
    const ref = await publish(APP);

    expect(await greetingsOf(ref)).toEqual(["hello", "hello"]);
    await registry.close();
    expect(await greetingsOf(ref)).toEqual(["hello", "hello"]);
  });

  it("asks for a restart, and goes on serving, when its tag moved to another copy", async () => {
    const ref = await publish(APP);
    await greetingsOf(ref);
    const kernel = await started(ref);
    try {
      await publish(APP.replace("name: greeting }", "name: greeting, description: Edited. }"));
      // A load asking the registry rather than the cache records where the tag points now.
      await new Kernel({ sources: [new LocalFileSource()], env: {} }).load(ref, { cacheDir, analyzeOnly: true });

      expect(await kernel.reconcile()).toMatchObject({ restartRequired: "the application document changed" });
      expect(await kernel.invoke("Telo.Value.greeting", {})).toBe("hello");
    } finally {
      await kernel.teardown();
    }
  });
});
