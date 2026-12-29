import { sha256Base64Url } from "@telorun/analyzer";
import { startInMemoryRegistry, type InMemoryRegistry } from "@telorun/oci-client/in-memory-registry";
import { afterEach, describe, expect, it } from "vitest";

import { makeTarGz } from "../src/bundle/tar.js";
import { OciClient } from "../src/transports/oci/oci-client.js";
import { OciTransport } from "../src/transports/oci/oci-transport.js";
import { TELO_MANIFEST_LAYER_MEDIA_TYPE } from "../src/transports/oci/telo-media-types.js";
import { startRegistryFront, type RegistryFront } from "./registry-faults.js";

const MANIFEST = "kind: Telo.Library\nmetadata:\n  name: Lib\n  version: 1.0.0\n";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** `acme/lib@1.0.0` published to a registry, and what `answer` replaces of its replies once published. */
async function publishedRegistry(answer?: (url: URL) => Response | undefined) {
  const reg: InMemoryRegistry = await startInMemoryRegistry();
  closers.push(() => reg.close());
  await new OciTransport().publish(`oci://${reg.host}/acme/lib`, { manifest: MANIFEST, layers: [] });
  let front: RegistryFront | undefined;
  if (answer) {
    front = await startRegistryFront(reg, answer);
    closers.push(() => front!.close());
  }
  const host = front?.host ?? reg.host;
  return { reg, host, ref: `oci://${host}/acme/lib@1.0.0`, transport: new OciTransport() };
}

describe("OciTransport read failures", () => {
  it("reads a manifest the registry answers 404 for as nothing at the ref", async () => {
    const { host, transport } = await publishedRegistry();
    await expect(transport.source.read(`oci://${host}/acme/lib@9.9.9`)).rejects.toMatchObject({
      sourceFailure: "not-found",
      message: `nothing exists at oci://${host}/acme/lib@9.9.9.`,
    });
  });

  // The pin is checked over the layer's own bytes, so bytes that are no text are
  // refused as that, not as tampering.
  it("refuses a pinned telo.yaml that is not UTF-8 as unreadable, not as tampered", async () => {
    const reg = await startInMemoryRegistry();
    closers.push(() => reg.close());
    const manifest = Buffer.from("# caf\xe9\n", "latin1");
    const layer = await makeTarGz([{ name: "telo.yaml", content: manifest }]);
    const client = new OciClient(reg.host, "acme/lib");
    const digest = await client.pushBlob(layer);
    await client.pushManifest("1.0.0", {
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: await client.pushEmptyConfig(),
      layers: [{ mediaType: TELO_MANIFEST_LAYER_MEDIA_TYPE, digest, size: layer.length }],
    });
    const ref = `oci://${reg.host}/acme/lib@1.0.0`;

    await expect(new OciTransport().source.read(`${ref}#sha256-${await sha256Base64Url(manifest)}`)).rejects.toMatchObject({
      sourceFailure: "unreadable",
      message: `${ref} exists but cannot be read: the byte 0xE9 at line 1, column 6 is not UTF-8, and a manifest is UTF-8 text; save the file as UTF-8, or name the manifest if this is another file.`,
    });
  });

  it("reads any other non-2xx reply as a refusal carrying its status", async () => {
    const { ref, transport } = await publishedRegistry((url) =>
      url.pathname.includes("/manifests/") ? new Response("denied", { status: 403 }) : undefined,
    );
    await expect(transport.source.read(ref)).rejects.toMatchObject({
      sourceFailure: "refused",
      status: 403,
      message: `the host refused the request for ${ref} (HTTP 403).`,
    });
  });

  it("reads a missing manifest-layer blob as a refusal, not as a missing module", async () => {
    const { ref, transport } = await publishedRegistry((url) =>
      url.pathname.includes("/blobs/sha256:") ? new Response(null, { status: 404 }) : undefined,
    );
    await expect(transport.source.read(ref)).rejects.toMatchObject({ sourceFailure: "refused", status: 404 });
  });

  it("reads a registry that cannot be reached as unreachable, the transport's code only on the cause", async () => {
    const { reg, ref, transport } = await publishedRegistry();
    await reg.close();
    const failure = await transport.source.read(ref).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      sourceFailure: "unreachable",
      message: `${ref} cannot be reached: no connection to its host could be made.`,
    });
    expect((failure as { code?: unknown }).code).toBeUndefined();
    expect((failure as Error & { cause?: { code?: string } }).cause?.code).toBe("ERR_NETWORK_UNREACHABLE");
  });
});
