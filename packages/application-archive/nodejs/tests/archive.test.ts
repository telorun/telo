import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ArchiveError, createJsSha256, packArchive, pathViolation, unpackArchive, type ArchiveFileWriter, type ArchiveSink, type CreateSha256 } from "../src/index.js";
import { MemorySink } from "./memory-sink.js";

const nodeSha256: CreateSha256 = () => {
  const hash = createHash("sha256");
  return { update: (data) => void hash.update(data), digest: () => new Uint8Array(hash.digest()) };
};

const index = {
  format: 1 as const,
  builtBy: "0.150.0",
  application: { name: "Big" },
  entry: "app/telo.yaml",
  modules: [{ path: "app/telo.yaml", name: "Big", kind: "application" as const }],
};

describe("the portable SHA-256", () => {
  it("agrees with node:crypto across block boundaries, fed in uneven pieces", () => {
    for (let length = 0; length < 300; length += 7) {
      const data = randomBytes(length);
      const hasher = createJsSha256();
      hasher.update(data.subarray(0, length >> 1));
      hasher.update(data.subarray(length >> 1));
      expect(Buffer.from(hasher.digest()).toString("hex")).toBe(createHash("sha256").update(data).digest("hex"));
    }
  });
});

describe("the index", () => {
  it("is not built from a string holding half of a surrogate pair", () => {
    expect(() => packArchive({ index: { ...index, builtBy: "\ud800" }, files: [] })).toThrow(
      expect.objectContaining({ code: "archive_malformed", reason: "index-invalid" }),
    );
  });
});

describe("streaming", () => {
  it("packs and unpacks a file far larger than memory it holds, through bounded chunks", async () => {
    const size = 256 * 1024 * 1024;
    const chunk = new Uint8Array(1 << 20).fill(7);
    const manifest = new TextEncoder().encode("kind: Telo.Application\n");
    const pack = () =>
      packArchive({
        index,
        files: [
          { path: "app/telo.yaml", size: manifest.length, open: () => [manifest] },
          {
            path: "app/big.bin",
            size,
            open: () =>
              (async function* () {
                for (let sent = 0; sent < size; sent += chunk.length) yield chunk;
              })(),
          },
        ],
        createHasher: nodeSha256,
      });
    const first = pack();
    await first.stream.pipeTo(new WritableStream());
    const { digest } = await first.result;

    const before = process.memoryUsage();
    let peak = 0;
    let total = 0;
    const sink: ArchiveSink = {
      openFile: (): ArchiveFileWriter => ({
        write(piece) {
          total += piece.length;
          const now = process.memoryUsage();
          peak = Math.max(peak, now.heapUsed + now.arrayBuffers - before.heapUsed - before.arrayBuffers);
        },
        close: () => undefined,
        abort: () => undefined,
      }),
      commit: () => undefined,
      abort: () => undefined,
    };
    const result = await unpackArchive({ source: pack().stream, sink, expectedDigest: digest, createHasher: nodeSha256 });
    expect(total).toBe(size + manifest.length);
    expect(result.digest).toBe(digest);
    expect(peak).toBeLessThan(128 * 1024 * 1024);
  }, 120_000);
});

describe("failures that are not the archive's", () => {
  it("a source that fails is reported as it failed, not as a malformed archive", async () => {
    const boom = new Error("network down");
    const sink = new MemorySink();
    const failure = await unpackArchive({
      source: (async function* () {
        yield new Uint8Array([0x1f, 0x8b]);
        throw boom;
      })(),
      sink,
      expectedDigest: "sha256:0",
    }).catch((error: unknown) => error);
    expect(failure).toBe(boom);
    expect(sink.aborted).toBe(boom);
  });

  it("a file that is not its declared size stops the build", async () => {
    const packed = packArchive({
      index,
      files: [{ path: "app/telo.yaml", size: 10, open: () => [new Uint8Array(3)] }],
    });
    await expect(packed.stream.pipeTo(new WritableStream())).rejects.toMatchObject({ code: "archive_malformed", reason: "source-size-mismatch" });
    await expect(packed.result).rejects.toMatchObject({ reason: "source-size-mismatch" });
  });
});

describe("a fuzzed reader", () => {
  it("answers every mutation with an ArchiveError or a whole archive, and never hands a sink a refused path", async () => {
    const vectors = JSON.parse(readFileSync(new URL("../../conformance/vectors.json", import.meta.url), "utf8"));
    let seed = 20261201;
    const next = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    for (const vector of vectors.valid as { links: boolean; digest: string; archive: string }[]) {
      const tar = gunzipSync(Buffer.from(vector.archive, "base64"));
      for (let round = 0; round < 120; round++) {
        const mutated = Buffer.from(tar);
        for (let flips = 1 + next(3); flips > 0; flips--) mutated[next(mutated.length)] = next(256);
        const sink = new MemorySink();
        const outcome = await unpackArchive({ source: [gzipSync(mutated)], sink, expectedDigest: vector.digest, links: vector.links }).then(
          () => "ok",
          (error: unknown) => {
            expect(error).toBeInstanceOf(ArchiveError);
            return "refused";
          },
        );
        for (const path of sink.opened) expect(pathViolation(path)).toBeNull();
        for (const path of sink.links.keys()) expect(pathViolation(path)).toBeNull();
        expect(sink.committed).toBe(outcome === "ok");
      }
    }
  }, 60_000);
});
