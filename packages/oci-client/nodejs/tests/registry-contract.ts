import { describe, expect, it } from "vitest";

import { blobDigest, OCI_MANIFEST_MEDIA_TYPE, OciClient, registryReplyOf, type OciManifest } from "../src/index.js";

/** What every OCI distribution registry promises a client, run by each backend that holds
 *  one: the in-memory registry and CNCF distribution. `host` is read when a case starts. */
export function registryContract(name: string, host: () => string): void {
  const client = (repository: string) => new OciClient(host(), repository, { credentials: async () => null });

  async function publish(repository: string, reference: string, layer: Buffer): Promise<{ manifest: OciManifest; digest: string }> {
    const pushing = client(repository);
    const manifest: OciManifest = {
      schemaVersion: 2,
      mediaType: OCI_MANIFEST_MEDIA_TYPE,
      config: await pushing.pushEmptyConfig(),
      layers: [
        { mediaType: "application/octet-stream", digest: await pushing.pushBlob(layer), size: layer.length },
      ],
    };
    return { manifest, digest: await pushing.pushManifest(reference, manifest) };
  }

  describe(`registry contract: ${name}`, () => {
    it("serves a pushed blob back, held to its digest, and accepts the push again", async () => {
      const bytes = Buffer.from("layer bytes");
      const repository = "contract/blobs";
      expect(await client(repository).pushBlob(bytes)).toBe(blobDigest(bytes));
      expect(await client(repository).pushBlob(bytes)).toBe(blobDigest(bytes));
      expect(await client(repository).pullBlob(blobDigest(bytes))).toEqual(bytes);
    });

    it("answers a pushed manifest by its tag and by its digest, and a missing one as absent", async () => {
      const repository = "contract/manifests";
      const { manifest, digest } = await publish(repository, "1.0.0", Buffer.from("one"));
      const reading = client(repository);
      expect(await reading.pullManifestDigested("1.0.0")).toEqual({ manifest, digest });
      expect((await reading.pullManifestDigested(digest)).digest).toBe(digest);
      expect(await reading.headManifest("1.0.0")).toBe(digest);
      expect(await reading.headManifest("9.9.9")).toBeNull();
    });

    it("moves a tag to the manifest pushed to it last", async () => {
      const repository = "contract/moved";
      const first = await publish(repository, "latest", Buffer.from("first"));
      const second = await publish(repository, "latest", Buffer.from("second"));
      expect(second.digest).not.toBe(first.digest);
      expect(await client(repository).headManifest("latest")).toBe(second.digest);
    });

    it("lists every tag of a repository, and tells a repository that does not exist", async () => {
      const repository = "contract/tags";
      await publish(repository, "1.0.0", Buffer.from("a"));
      await publish(repository, "1.1.0", Buffer.from("b"));
      expect([...(await client(repository).listTags())].sort()).toEqual(["1.0.0", "1.1.0"]);
      expect(await client("contract/absent").findTags()).toBeNull();
    });

    it("refuses a blob it does not hold as a missing one", async () => {
      const error = await client("contract/blobs")
        .pullBlob(`sha256:${"0".repeat(64)}`)
        .catch((caught: unknown) => caught);
      expect(registryReplyOf(error)).toMatchObject({ status: 404, read: "blob" });
    });
  });
}
