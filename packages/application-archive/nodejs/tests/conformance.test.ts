import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  ArchiveError,
  createJsSha256,
  packArchive,
  packSource,
  unpackArchive,
  unpackSource,
  type ArchiveBounds,
  type ArchiveIndex,
  type ArchiveInput,
  type CreateSha256,
  type SourceIndex,
} from "../src/index.js";
import { MemorySink } from "./memory-sink.js";

interface VectorFile {
  path: string;
  text?: string;
  base64?: string;
  executable?: boolean;
  link?: string;
}
interface Vectors {
  valid: { name: string; links: boolean; index: ArchiveIndex | null; files: VectorFile[]; digest: string; archive: string }[];
  unpackRefusals: { name: string; links: boolean; expectedDigest: string; bounds?: Partial<ArchiveBounds>; archive: string; expect: { code: string; reason: string } }[];
  buildRefusals: { name: string; links: boolean; index: ArchiveIndex | null; files: VectorFile[]; bounds?: Partial<ArchiveBounds>; expect: { code: string; reason: string } }[];
  source: {
    valid: { name: string; index: SourceIndex; files: VectorFile[]; digest: string; archive: string }[];
    unpackRefusals: { name: string; expectedDigest: string; bounds?: Partial<ArchiveBounds>; archive: string; expect: { code: string; reason: string } }[];
    buildRefusals: { name: string; index: SourceIndex; files: VectorFile[]; bounds?: Partial<ArchiveBounds>; expect: { code: string; reason: string } }[];
  };
}

const vectors: Vectors = JSON.parse(readFileSync(new URL("../../conformance/vectors.json", import.meta.url), "utf8"));
const nodeSha256: CreateSha256 = () => {
  const hash = createHash("sha256");
  return { update: (data) => void hash.update(data), digest: () => new Uint8Array(hash.digest()) };
};

const contentOf = (file: VectorFile): Uint8Array => (file.base64 !== undefined ? Buffer.from(file.base64, "base64") : Buffer.from(file.text ?? ""));

function inputs(files: VectorFile[]): ArchiveInput[] {
  return files.map((file) =>
    file.link !== undefined
      ? { path: file.path, link: file.link }
      : { path: file.path, executable: file.executable, size: contentOf(file).length, open: () => [contentOf(file)] },
  );
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    parts.push(next.value);
  }
  return Buffer.concat(parts);
}

const bytesOf = (base64: string): Uint8Array => new Uint8Array(Buffer.from(base64, "base64"));

describe.each([
  ["the portable hasher", createJsSha256],
  ["node:crypto", nodeSha256],
])("conformance vectors with %s", (_label, createHasher) => {
  describe("valid archives", () => {
    for (const vector of vectors.valid) {
      it(`${vector.name}: unpacks to its digest and is rebuilt byte for byte`, async () => {
        const sink = new MemorySink();
        const result = await unpackArchive({ source: [bytesOf(vector.archive)], sink, expectedDigest: vector.digest, links: vector.links, createHasher });
        expect(result.digest).toBe(vector.digest);
        expect(sink.committed).toBe(true);
        const regular = vector.files.filter((file) => file.link === undefined);
        expect([...sink.files.keys()].sort()).toEqual(regular.map((file) => file.path).sort());
        for (const file of regular) {
          expect(Buffer.from(sink.files.get(file.path)!.bytes)).toEqual(Buffer.from(contentOf(file)));
          expect(sink.files.get(file.path)!.executable).toBe(file.executable === true);
        }
        expect(Object.fromEntries(sink.links)).toEqual(Object.fromEntries(vector.files.filter((f) => f.link !== undefined).map((f) => [f.path, f.link])));

        const packed = packArchive({ files: inputs(vector.files), index: vector.index ?? undefined, links: vector.links, createHasher });
        const tar = gunzipSync(await readAll(packed.stream));
        expect((await packed.result).digest).toBe(vector.digest);
        expect(tar.equals(gunzipSync(Buffer.from(vector.archive, "base64")))).toBe(true);
      });
    }
  });

  describe("unpack refusals", () => {
    for (const vector of vectors.unpackRefusals) {
      it(`${vector.name}: ${vector.expect.code} (${vector.expect.reason})`, async () => {
        const sink = new MemorySink();
        const failure = await unpackArchive({
          source: [bytesOf(vector.archive)],
          sink,
          expectedDigest: vector.expectedDigest,
          links: vector.links,
          bounds: vector.bounds,
          createHasher,
        }).then(
          () => null,
          (error: unknown) => error,
        );
        expect(failure).toBeInstanceOf(ArchiveError);
        expect({ code: (failure as ArchiveError).code, reason: (failure as ArchiveError).reason }).toEqual(vector.expect);
        expect(sink.committed).toBe(false);
        expect(sink.aborted).toBe(failure);
      });
    }
  });

  describe("build refusals", () => {
    for (const vector of vectors.buildRefusals) {
      it(`${vector.name}: ${vector.expect.code} (${vector.expect.reason})`, () => {
        let failure: unknown = null;
        try {
          packArchive({ files: inputs(vector.files), index: vector.index ?? undefined, links: vector.links, bounds: vector.bounds, createHasher });
        } catch (error) {
          failure = error;
        }
        expect(failure).toBeInstanceOf(ArchiveError);
        expect({ code: (failure as ArchiveError).code, reason: (failure as ArchiveError).reason }).toEqual(vector.expect);
      });
    }
  });

  describe("source archives", () => {
    for (const vector of vectors.source.valid) {
      it(`${vector.name}: unpacks to its digest and is rebuilt byte for byte`, async () => {
        const sink = new MemorySink();
        const result = await unpackSource({ source: [bytesOf(vector.archive)], sink, expectedDigest: vector.digest, createHasher });
        expect(result.digest).toBe(vector.digest);
        expect(result.index).toEqual(vector.index);
        expect(sink.committed).toBe(true);
        expect([...sink.files.keys()].sort()).toEqual(vector.files.map((file) => file.path).sort());
        for (const file of vector.files) {
          expect(Buffer.from(sink.files.get(file.path)!.bytes)).toEqual(Buffer.from(contentOf(file)));
          expect(sink.files.get(file.path)!.executable).toBe(file.executable === true);
        }

        const files = inputs(vector.files).filter((input): input is Extract<ArchiveInput, { size: number }> => "size" in input);
        const packed = packSource({ files, index: vector.index, createHasher });
        const tar = gunzipSync(await readAll(packed.stream));
        expect((await packed.result).digest).toBe(vector.digest);
        expect(tar.equals(gunzipSync(Buffer.from(vector.archive, "base64")))).toBe(true);
      });
    }

    for (const vector of vectors.source.unpackRefusals) {
      it(`${vector.name}: ${vector.expect.code} (${vector.expect.reason})`, async () => {
        const sink = new MemorySink();
        const failure = await unpackSource({
          source: [bytesOf(vector.archive)],
          sink,
          expectedDigest: vector.expectedDigest,
          bounds: vector.bounds,
          createHasher,
        }).then(
          () => null,
          (error: unknown) => error,
        );
        expect(failure).toBeInstanceOf(ArchiveError);
        expect({ code: (failure as ArchiveError).code, reason: (failure as ArchiveError).reason }).toEqual(vector.expect);
        expect(sink.committed).toBe(false);
        expect(sink.aborted).toBe(failure);
      });
    }

    for (const vector of vectors.source.buildRefusals) {
      it(`${vector.name}: ${vector.expect.code} (${vector.expect.reason})`, () => {
        let failure: unknown = null;
        try {
          packSource({ files: inputs(vector.files) as Extract<ArchiveInput, { size: number }>[], index: vector.index, bounds: vector.bounds, createHasher });
        } catch (error) {
          failure = error;
        }
        expect(failure).toBeInstanceOf(ArchiveError);
        expect({ code: (failure as ArchiveError).code, reason: (failure as ArchiveError).reason }).toEqual(vector.expect);
      });
    }
  });
});
