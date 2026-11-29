import { ManifestNotFoundError, type ManifestSource } from "@telorun/analyzer";
import { describe, expect, it, vi } from "vitest";
import { remoteManifestReader } from "../remote-manifest-reader";

const URI = "oci://ghcr.io/acme/lib@0.2.0";

function source(read: ManifestSource["read"]): ManifestSource {
  return { supports: () => true, read } as unknown as ManifestSource;
}

describe("remoteManifestReader", () => {
  it("asks once for a manifest the origin does not hold, until the misses are forgotten", async () => {
    const read = vi.fn().mockRejectedValue(new ManifestNotFoundError("gone", "https://x/telo.yaml", 404));
    const reader = remoteManifestReader(() => [source(read)]);

    await expect(reader(URI)).rejects.toBeInstanceOf(ManifestNotFoundError);
    await expect(reader(URI)).rejects.toBeInstanceOf(ManifestNotFoundError);
    expect(read).toHaveBeenCalledTimes(1);

    reader.forgetMisses();
    await expect(reader(URI)).rejects.toBeInstanceOf(ManifestNotFoundError);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not remember a network failure", async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ text: "kind: Telo.Library", source: URI });
    const reader = remoteManifestReader(() => [source(read)]);

    await expect(reader(URI)).rejects.toThrow("network down");
    await expect(reader(URI)).resolves.toEqual({ uri: URI, text: "kind: Telo.Library" });
  });
});
