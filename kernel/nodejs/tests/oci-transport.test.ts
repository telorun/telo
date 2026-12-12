import { IntegrityError, selectorKey } from "@telorun/analyzer";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { OciClient as RegistryClient } from "@telorun/oci-client";
import { startInMemoryRegistry, type InMemoryRegistry } from "@telorun/oci-client/in-memory-registry";
import { afterEach, describe, expect, it } from "vitest";

import { startRegistryFront, type RegistryFront } from "./registry-faults.js";

import { processSetting } from "../src/host-env.js";
import { OciTransport } from "../src/transports/oci/oci-transport.js";
import type { PayloadLayer } from "../src/transports/transport.js";
import { parseOciRef, isOciRef } from "../src/transports/oci/oci-ref.js";
import { OciClient } from "../src/transports/oci/oci-client.js";
import { parseOciMirrors } from "../src/transports/oci/oci-mirrors.js";
import {
  TELO_LEGACY_LAYER_MEDIA_TYPE,
  TELO_MANIFEST_LAYER_MEDIA_TYPE,
  TELO_PAYLOAD_LAYER_MEDIA_TYPE,
} from "../src/transports/oci/telo-media-types.js";
import { makeTarGz } from "../src/bundle/tar.js";
import { computeFilesIntegrity, injectLayerIndex } from "../src/bundle/files-integrity.js";
import { readOwnerManifest } from "../src/bundle/module-manifest.js";

const MANIFEST =
  "kind: Telo.Application\nmetadata:\n  name: s3\n  namespace: aws\n  version: 1.2.0\n";

/** The registries a test started, closed after it. */
const started: InMemoryRegistry[] = [];
async function registry(options?: Parameters<typeof startInMemoryRegistry>[0]): Promise<InMemoryRegistry> {
  const reg = await startInMemoryRegistry(options);
  started.push(reg);
  return reg;
}
afterEach(async () => {
  await Promise.all(started.splice(0).map((reg) => reg.close()));
});

/** The manifest a registry holds for `repo:ref`, read through a client. */
async function manifestOf(reg: InMemoryRegistry, repo: string, ref: string) {
  return new RegistryClient(reg.host, repo, { credentials: async () => null }).pullManifest(ref);
}

describe("OCI ref parsing", () => {
  it("parses host, repo, reference and integrity", () => {
    expect(parseOciRef("oci://ghcr.io/aws/telo-s3@1.2.0#sha256-abc")).toEqual({
      host: "ghcr.io",
      repo: "aws/telo-s3",
      reference: "1.2.0",
      integrity: "sha256-abc",
    });
  });

  it("defaults the reference to latest and recognizes the scheme", () => {
    expect(parseOciRef("oci://ghcr.io/aws/telo-s3").reference).toBe("latest");
    expect(isOciRef("oci://ghcr.io/x/y@1")).toBe(true);
    expect(isOciRef("std/console@0.9.0")).toBe(false);
  });
});

describe("OciTransport pure methods", () => {
  const t = new OciTransport();

  it("claims oci:// refs and derives cache coordinates", () => {
    expect(t.supports("oci://ghcr.io/aws/telo-s3@1.2.0")).toBe(true);
    expect(t.supports("std/console@0.9.0")).toBe(false);
    expect(t.cacheCoords("oci://ghcr.io/aws/telo-s3@1.2.0")).toEqual({
      transport: "oci",
      host: "ghcr.io",
      path: "aws/telo-s3",
      version: "1.2.0",
    });
  });

  it("resolves ../lib against the repo directory base", () => {
    expect(t.resolveRelative("oci://ghcr.io/aws/my-app", "../lib")).toBe("oci://ghcr.io/aws/lib");
    expect(t.resolveRelative("oci://ghcr.io/aws/my-app", "std/console@1.0.0")).toBe(
      "std/console@1.0.0",
    );
  });

  it("reads the tag / digest reference via refVersion", () => {
    expect(t.refVersion("oci://ghcr.io/telorun/http-server@0.19.1")).toBe("0.19.1");
    expect(t.refVersion("oci://ghcr.io/telorun/http-server@0.19.1#sha256-abc")).toBe("0.19.1");
    // A digest reference flows through raw — the caller's SemVer check skips it.
    expect(t.refVersion("oci://ghcr.io/aws/telo-s3@sha256:deadbeef")).toBe("sha256:deadbeef");
    // No explicit reference → not an upgradeable pin.
    expect(t.refVersion("oci://ghcr.io/aws/telo-s3")).toBeNull();
    expect(t.refVersion("std/console@0.9.0")).toBeNull();
  });

  it("rebuilds the ref at a new version via withVersion", () => {
    expect(t.withVersion("oci://ghcr.io/telorun/http-server@0.19.1", "0.20.0")).toBe(
      "oci://ghcr.io/telorun/http-server@0.20.0",
    );
    // Multi-segment repos and integrity fragments are preserved / dropped.
    expect(t.withVersion("oci://ghcr.io/aws/telo-s3@1.2.0#sha256-abc", "1.3.0")).toBe(
      "oci://ghcr.io/aws/telo-s3@1.3.0",
    );
  });
});

/**
 * What the payload builder hands the transport: the `layers:` index is already
 * in the manifest, because that text is what a dependent hashes to derive its
 * import pin. A bundle whose manifest omits it is refused at publish — the
 * transport no longer rewrites the bytes it was given.
 */
async function bundleFor(manifest: string, layers: PayloadLayer[]) {
  const index = await new OciTransport().layerIndex(layers);
  return {
    manifest: index.length > 0 ? injectLayerIndex(manifest, index) : manifest,
    layers,
  };
}

describe("OciTransport layer framing", () => {
  // Captured from the framing and integrity code before executable and link
  // entries existed: a layer of regular files must keep its tar bytes and its
  // integrity, or every published index stops verifying. The tar is what framing
  // decides; the gzip stream around it varies with the zlib build and the CPU it
  // runs on, so the blob is checked against this host's own framing.
  it("frames and digests a layer of regular files exactly as before", async () => {
    const files = [
      { name: "nodejs/b.mjs", content: Buffer.from("export const b = 2;\n") },
      { name: "a.bin", content: new Uint8Array([0, 1, 2, 255]) },
    ];
    const [layer] = await new OciTransport().layerIndex([
      { role: "controller", selector: { format: "js" }, files },
    ]);
    const framed = await makeTarGz(files);
    const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    expect(sha256(gunzipSync(framed))).toBe(
      "0b872a0463627dc0996a1edf37368906ceba384a1b4b4c6e1154c9108a221587",
    );
    expect(layer).toEqual({
      role: "controller",
      selector: { format: "js" },
      blob: `sha256:${sha256(framed)}`,
      integrity: "sha256-R9FFIYRw1NxyEPJ0x5WnFhjIVZHSIzCToAvfF_Fs-ew",
    });
  });
});

describe("OciTransport round-trip against an in-memory registry", () => {
  it("publishes, then reads and fetches the artifact back", async () => {
    const reg = await registry();
    const t = new OciTransport();

    const bundle = await bundleFor(MANIFEST, [
      { role: "assets", files: [{ name: "public/x.txt", content: Buffer.from("hi") }] },
    ]);
    const result = await t.publish(`oci://${reg.host}/aws/telo-s3`, bundle);
    expect(result.url).toBe(`oci://${reg.host}/aws/telo-s3@1.2.0`);
    // What the registry addresses the pushed artifact by.
    expect(result.digest).toMatch(/^sha256:[0-9a-f]{64}$/);

    // Reading a manifest pulls the manifest layer alone — the payload is a
    // separate blob, so nothing downloads it here.
    const read = await t.source.read(`oci://${reg.host}/aws/telo-s3@1.2.0`);
    expect(read.text).toContain("name: s3");
    expect(read.source).toBe(`oci://${reg.host}/aws/telo-s3@1.2.0`);

    // The index in the manifest is what addresses the payload.
    const layers = readOwnerManifest(read.text).layers!;
    expect(layers).toHaveLength(1);
    expect(layers[0].role).toBe("assets");
    expect(layers[0].blob).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(layers[0].integrity).toMatch(/^sha256-[A-Za-z0-9_-]{43}$/);

    const files = await t.fetchLayer(`oci://${reg.host}/aws/telo-s3@1.2.0`, layers[0].blob);
    expect(files.find((f) => f.name === "public/x.txt")?.content.toString()).toBe("hi");
    // The layer's own content digest re-derives from what was extracted.
    expect(await computeFilesIntegrity(files)).toBe(layers[0].integrity);

    expect(await t.listVersions(`oci://${reg.host}/aws/telo-s3@1.2.0`)).toEqual(["1.2.0"]);
  });

  it("publishes the manifest bytes it was handed, verbatim", async () => {
    const reg = await registry();
    const t = new OciTransport();

    const bundle = await bundleFor(MANIFEST, [
      { role: "assets", files: [{ name: "public/x.txt", content: Buffer.from("hi") }] },
    ]);
    await t.publish(`oci://${reg.host}/aws/telo-s3`, bundle);

    // The whole point. A dependent derives its pin by hashing the manifest its
    // dependency's payload builder produced, so any rewrite between there and
    // the registry makes that pin name bytes nobody serves — which is what
    // injecting the index at push time did to 18 standard-library modules.
    const read = await t.source.read(`oci://${reg.host}/aws/telo-s3@1.2.0`);
    expect(read.text).toBe(bundle.manifest);
  });

  it("refuses to publish when a pushed layer contradicts the manifest's index", async () => {
    const reg = await registry();
    const t = new OciTransport();

    // An index built for different files: the manifest promises a digest the
    // layer being pushed does not have. Correcting it here is not available —
    // the manifest is already pinned by whoever hashed it — so publish fails.
    const bundle = await bundleFor(MANIFEST, [
      { role: "assets", files: [{ name: "a.txt", content: Buffer.from("declared") }] },
    ]);
    await expect(
      t.publish(`oci://${reg.host}/aws/telo-s3`, {
        manifest: bundle.manifest,
        layers: [{ role: "assets", files: [{ name: "a.txt", content: Buffer.from("actual") }] }],
      }),
    ).rejects.toThrow(/'layers:' index claims/);
  });

  it("gives each controller selector its own layer and leaves telo.yaml alone in its own", async () => {
    const reg = await registry();
    const t = new OciTransport();

    await t.publish(
      `oci://${reg.host}/aws/telo-s3`,
      await bundleFor(MANIFEST, [
        {
          role: "controller",
          selector: { format: "js" },
          files: [{ name: "nodejs/c.mjs", content: Buffer.from("export const x=1") }],
        },
        {
          role: "controller",
          selector: { format: "napi", os: "linux", arch: "amd64", libc: "gnu" },
          files: [{ name: "rust/c.node", content: Buffer.from("binary") }],
        },
        { role: "common", files: [{ name: "rust/lib.so", content: Buffer.from("sidecar") }] },
      ]),
    );

    const ociManifest = await manifestOf(reg, "aws/telo-s3", "1.2.0");
    // The manifest layer comes first and is the only one located by media type.
    expect(ociManifest.layers[0].mediaType).toBe(TELO_MANIFEST_LAYER_MEDIA_TYPE);
    expect(ociManifest.layers).toHaveLength(4);
    expect(ociManifest.layers.slice(1).map((l: any) => l.mediaType)).toEqual([
      TELO_PAYLOAD_LAYER_MEDIA_TYPE,
      TELO_PAYLOAD_LAYER_MEDIA_TYPE,
      TELO_PAYLOAD_LAYER_MEDIA_TYPE,
    ]);

    const index = readOwnerManifest((await t.source.read(`oci://${reg.host}/aws/telo-s3@1.2.0`)).text)
      .layers!;
    expect(index.map((l) => (l.selector ? selectorKey(l.selector) : l.role))).toEqual([
      "format=js",
      "arch=amd64;format=napi;libc=gnu;os=linux",
      "common",
    ]);

    // A host fetches exactly one controller layer: the js one carries only its
    // own file, so the napi binary is never transferred.
    const js = await t.fetchLayer(`oci://${reg.host}/aws/telo-s3@1.2.0`, index[0].blob);
    expect(js.map((f) => f.name)).toEqual(["nodejs/c.mjs"]);
  });

  it("ships a nested library's manifest in the manifest layer and its layers beside the root's", async () => {
    const reg = await registry();
    const t = new OciTransport();
    const chatLayers: PayloadLayer[] = [
      { role: "common", files: [{ name: "prompt.md", content: Buffer.from("be helpful") }] },
    ];
    const chat = await bundleFor("kind: Telo.Library\nmetadata:\n  name: Chat\n", chatLayers);

    await t.publish(`oci://${reg.host}/aws/telo-s3`, {
      manifest: MANIFEST,
      layers: [],
      nested: [{ path: "chat/telo.yaml", manifest: chat.manifest, layers: chatLayers }],
    });

    const ociManifest = await manifestOf(reg, "aws/telo-s3", "1.2.0");
    expect(ociManifest.layers).toHaveLength(2);
    expect(ociManifest.layers[1].annotations["run.telo.layer.module"]).toBe("chat/telo.yaml");

    const manifestLayer = await t.fetchLayer(
      `oci://${reg.host}/aws/telo-s3@1.2.0`,
      ociManifest.layers[0].digest,
    );
    expect(manifestLayer.map((f) => f.name)).toEqual(["telo.yaml", "chat/telo.yaml"]);

    const index = readOwnerManifest(chat.manifest).layers!;
    const prompt = await t.fetchLayer(`oci://${reg.host}/aws/telo-s3@1.2.0`, index[0].blob);
    expect(prompt.map((f) => f.name)).toEqual(["prompt.md"]);
  });

  // Every module published before layers existed is one blob carrying telo.yaml
  // plus its whole payload. The read path only ever wants telo.yaml, which that
  // blob has — so an already-published module keeps resolving, and the npm-backed
  // majority (no payload at all) is entirely unaffected by the format change.
  it("still reads telo.yaml out of a pre-layers single-blob artifact", async () => {
    const reg = await registry();
    const t = new OciTransport();

    // Hand-build the legacy shape: one layer, telo.yaml inside it.
    const tar = await makeTarGz([{ name: "telo.yaml", content: MANIFEST }]);
    const client = new OciClient(reg.host, "aws/telo-s3");
    const digest = await client.pushBlob(tar);
    await client.pushManifest("1.2.0", {
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: await client.pushEmptyConfig(),
      layers: [
        { mediaType: TELO_LEGACY_LAYER_MEDIA_TYPE, digest, size: tar.length },
      ],
    });

    const read = await t.source.read(`oci://${reg.host}/aws/telo-s3@1.2.0`);
    expect(read.text).toContain("name: s3");
    // No index, so nothing claims a payload — a bundled controller in such a
    // module fails at the loader with an actionable "republish" error instead.
    expect(readOwnerManifest(read.text).layers).toBeUndefined();
  });

  it("rejects a layer fetch whose bytes do not match the digest that addressed it", async () => {
    const reg = await registry();
    const t = new OciTransport();

    await t.publish(
      `oci://${reg.host}/aws/telo-s3`,
      await bundleFor(MANIFEST, [
        { role: "assets", files: [{ name: "a.txt", content: Buffer.from("a") }] },
      ]),
    );
    const index = readOwnerManifest((await t.source.read(`oci://${reg.host}/aws/telo-s3@1.2.0`)).text)
      .layers!;

    // Ask for a digest the registry will answer with different bytes for.
    const wrong = `sha256:${"0".repeat(64)}`;
    await expect(
      t.fetchLayer(`oci://${reg.host}/aws/telo-s3@1.2.0`, wrong),
    ).rejects.toThrow();
    // The honest digest still works, so the rejection was the check and not the mock.
    await expect(
      t.fetchLayer(`oci://${reg.host}/aws/telo-s3@1.2.0`, index[0].blob),
    ).resolves.toHaveLength(1);
  });

  it("projects declared provenance onto org.opencontainers.image.* annotations", async () => {
    const reg = await registry();
    const t = new OciTransport();

    const manifest =
      "kind: Telo.Library\nmetadata:\n  name: s3\n  version: 1.2.0\n" +
      "  description: Object storage\n  repository: https://github.com/aws/telo-s3\n" +
      "  license: Apache-2.0\n  documentation: https://example.test/docs\n";
    await t.publish(`oci://${reg.host}/aws/telo-s3`, { manifest, layers: [] });

    expect((await manifestOf(reg, "aws/telo-s3", "1.2.0")).annotations).toEqual({
      "org.opencontainers.image.title": "s3",
      "org.opencontainers.image.version": "1.2.0",
      "org.opencontainers.image.description": "Object storage",
      "org.opencontainers.image.source": "https://github.com/aws/telo-s3",
      "org.opencontainers.image.licenses": "Apache-2.0",
      "org.opencontainers.image.documentation": "https://example.test/docs",
    });
  });

  it("omits annotations a module did not declare", async () => {
    const reg = await registry();
    const t = new OciTransport();

    // MANIFEST declares only name/namespace/version — no provenance fields.
    await t.publish(`oci://${reg.host}/aws/telo-s3`, { manifest: MANIFEST, layers: [] });

    expect((await manifestOf(reg, "aws/telo-s3", "1.2.0")).annotations).toEqual({
      "org.opencontainers.image.title": "s3",
      "org.opencontainers.image.version": "1.2.0",
    });
  });

  it("writes author annotations beside the derived ones, replacing the published set", async () => {
    const reg = await registry();
    const t = new OciTransport();

    await t.publish(`oci://${reg.host}/aws/telo-s3`, { manifest: MANIFEST, layers: [] }, {
      annotations: { "com.example.note": "first" },
    });
    await t.publish(`oci://${reg.host}/aws/telo-s3`, { manifest: MANIFEST, layers: [] }, {
      annotations: { "com.example.other": "second" },
    });

    expect((await manifestOf(reg, "aws/telo-s3", "1.2.0")).annotations).toEqual({
      "org.opencontainers.image.title": "s3",
      "org.opencontainers.image.version": "1.2.0",
      "com.example.other": "second",
    });
  });

  it("refuses an author annotation on a derived key before pushing anything", async () => {
    const reg = await registry();
    const t = new OciTransport();

    // MANIFEST declares no license: the key is still the metadata's to write.
    await expect(
      t.publish(`oci://${reg.host}/aws/telo-s3`, { manifest: MANIFEST, layers: [] }, {
        annotations: { "org.opencontainers.image.licenses": "MIT" },
      }),
    ).rejects.toThrow(/set metadata\.license in telo\.yaml/);
    expect(reg.requests).toEqual([]);
  });

  it("rejects a host-only destination instead of deriving the repo from metadata", async () => {
    const reg = await registry();
    const t = new OciTransport();

    // MANIFEST declares namespace/name, which the old default would have turned
    // into `reg.test/aws/s3` — a namespace the publisher may not own.
    await expect(t.publish(`oci://${reg.host}`, { manifest: MANIFEST, layers: [] })).rejects.toThrow(
      /host-only/,
    );
    expect(reg.requests).toEqual([]);
  });

  it("performs the WWW-Authenticate token handshake", async () => {
    const reg = await registry({ bearer: true });
    const t = new OciTransport();

    await t.publish(`oci://${reg.host}/aws/telo-s3`, { manifest: MANIFEST, layers: [] });
    const read = await t.source.read(`oci://${reg.host}/aws/telo-s3@1.2.0`);
    expect(read.text).toContain("name: s3");
    expect(reg.requests.some((request) => request.path.startsWith("/token"))).toBe(true);
  });

  it("reports a version's content digest via HEAD, null when missing", async () => {
    const reg = await registry();
    const t = new OciTransport();

    await t.publish(`oci://${reg.host}/aws/telo-s3`, { manifest: MANIFEST, layers: [] });
    const digest = await t.digest(`oci://${reg.host}/aws/telo-s3@1.2.0`);
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    // Stable across reads — the tracker compares it for equality on every track.
    expect(await t.digest(`oci://${reg.host}/aws/telo-s3@1.2.0`)).toBe(digest);
    expect(await t.digest(`oci://${reg.host}/aws/telo-s3@9.9.9`)).toBeNull();
  });

  it("hard-fails a pinned read when the inline hash does not match", async () => {
    const reg = await registry();
    const t = new OciTransport();

    await t.publish(`oci://${reg.host}/aws/telo-s3`, { manifest: MANIFEST, layers: [] });
    await expect(
      t.source.read(`oci://${reg.host}/aws/telo-s3@1.2.0#sha256-deadbeefdeadbeefdeadbeefdeadbeef`),
    ).rejects.toBeInstanceOf(IntegrityError);
  });
});

describe("OciTransport through a mirror", () => {
  const PARENT = "kind: Telo.Library\nmetadata:\n  name: Lib\n  version: 1.0.0\n";
  const CHILD = "kind: Telo.Library\nmetadata:\n  name: Child\n  version: 1.0.0\n";

  async function front(upstream: InMemoryRegistry, answer: (url: URL) => Response | undefined): Promise<string> {
    const started = await startRegistryFront(upstream, answer);
    fronts.push(started);
    return started.host;
  }
  const fronts: RegistryFront[] = [];
  afterEach(async () => {
    await Promise.all(fronts.splice(0).map((started) => started.close()));
  });

  /** `acme/lib@1.0.0` as a mirror holds it, named by the origin it mirrors: a registry that was
   *  started and closed, so a request reaching it is refused. */
  async function mirrored() {
    const origin = await registry();
    await origin.close();
    const mirror = await registry();
    const lib = `oci://${origin.host}/acme/lib`;
    const bundle = await bundleFor(PARENT, [
      { role: "assets", files: [{ name: "a.txt", content: Buffer.from("a") }] },
    ]);
    await new OciTransport().publish(`oci://${mirror.host}/acme/lib`, {
      ...bundle,
      nested: [{ path: "child/telo.yaml", manifest: CHILD, layers: [] }],
    });
    const through = (host: string) => new OciTransport(() => parseOciMirrors(`*=http://${host}`));
    return { origin, mirror, lib, ref: `${lib}@1.0.0`, through, blob: readOwnerManifest(bundle.manifest).layers![0].blob };
  }

  it("reads the manifest, a nested library, a layer, the tags and the digest there alone, under its own identity", async () => {
    const { origin, mirror, lib, ref, through, blob } = await mirrored();
    const transport = through(mirror.host);
    const asked = mirror.requests.length;
    const read = await transport.source.read(ref);
    expect(read).toMatchObject({ source: ref });
    const nested = await transport.source.resolveRelativeImport!(ref, "./child");
    expect(nested).toMatch(/^oci:\/\/127\.0\.0\.1:\d+\/acme\/lib@sha256:[0-9a-f]{64}\/child$/);
    expect(nested!.startsWith(`oci://${origin.host}/acme/lib@`)).toBe(true);
    expect((await transport.source.read(nested!)).text).toBe(CHILD);
    expect((await transport.fetchLayer(ref, blob)).map((f) => f.name)).toEqual(["a.txt"]);
    expect(await transport.listVersions(lib)).toEqual(["1.0.0"]);
    expect(await transport.digest(ref)).toMatch(/^sha256:/);
    expect(await transport.manifestHash(ref)).toMatch(/^sha256-/);
    const requests = mirror.requests.slice(asked);
    expect(requests.length).toBeGreaterThan(5);
    for (const request of requests) {
      expect(new URL(request.path, "http://mirror").searchParams.get("ns")).toBe(origin.host);
    }
  });

  it("names the mirror that answered a missing module", async () => {
    const origin = await registry();
    await origin.close();
    const mirror = await registry();
    const ref = `oci://${origin.host}/acme/lib@1.0.0`;
    await expect(
      new OciTransport(() => parseOciMirrors(`*=http://${mirror.host}`)).source.read(ref),
    ).rejects.toMatchObject({
      sourceFailure: "not-found",
      message: `nothing exists at ${ref} (asked of http://${mirror.host}).`,
    });
  });

  it("names the mirror that refused a request", async () => {
    const { mirror, ref, through } = await mirrored();
    const host = await front(mirror, () => new Response(null, { status: 503 }));
    await expect(through(host).source.read(ref)).rejects.toMatchObject({
      sourceFailure: "refused",
      status: 503,
      message: `the host refused the request for ${ref} (asked of http://${host}) (HTTP 503).`,
    });
  });

  it("names the mirror nothing could reach", async () => {
    const { mirror, ref, through } = await mirrored();
    await mirror.close();
    await expect(through(mirror.host).source.read(ref)).rejects.toMatchObject({
      sourceFailure: "unreachable",
      message: `${ref} (asked of http://${mirror.host}) cannot be reached: no connection to its host could be made.`,
    });
  });

  it("refuses altered bytes as an integrity failure naming the mirror", async () => {
    const { mirror, ref, through, blob } = await mirrored();
    const host = await front(mirror, (url) => (url.pathname.includes("/blobs/") ? new Response("altered") : undefined));
    const transport = through(host);
    const read = transport.source.read(ref);
    await expect(read).rejects.toBeInstanceOf(IntegrityError);
    await expect(read).rejects.toThrow(`The mirror http://${host} returned different bytes than were addressed.`);
    await expect(transport.fetchLayer(ref, blob)).rejects.toThrow(`The mirror http://${host} returned different bytes`);
  });

  it("refuses a module that is not the pin's, naming the mirror", async () => {
    const { mirror, ref, through } = await mirrored();
    const read = through(mirror.host).source.read(`${ref}#sha256-deadbeefdeadbeefdeadbeefdeadbeef`);
    await expect(read).rejects.toBeInstanceOf(IntegrityError);
    await expect(read).rejects.toThrow(`served by the mirror http://${mirror.host}`);
  });

  it("publishes to the registry itself, and reads what is published there", async () => {
    const origin = await registry();
    const mirror = await registry();
    const lib = `oci://${origin.host}/acme/lib`;
    const transport = new OciTransport(() => parseOciMirrors(`*=http://${mirror.host}`));
    await transport.publish(lib, { manifest: PARENT, layers: [] });
    expect(await transport.readPublished(`${lib}@1.0.0`)).toBe(PARENT);
    expect(mirror.requests).toEqual([]);
    expect(origin.requests.length).toBeGreaterThan(0);
  });
});

describe("process settings", () => {
  it("are the ones the process started with, whatever an env file sets later", () => {
    process.env.TELO_OCI_MIRRORS = "*=late.example";
    try {
      expect(processSetting("TELO_OCI_MIRRORS")).toBeUndefined();
    } finally {
      delete process.env.TELO_OCI_MIRRORS;
    }
  });
});
