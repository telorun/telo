import { describe, expect, it } from "vitest";
import { decodeCsv } from "../src/csv-decoder-controller.js";
import { encodeCsv } from "../src/csv-encoder-controller.js";
import { CSV_WRITE_DEFAULTS, normalizeColumns } from "../src/csv-writer.js";

async function* chunks(...parts: Array<Uint8Array | string>) {
  for (const part of parts) yield part;
}

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of source) out.push(item);
  return out;
}

const options = { delimiter: ",", maxRecordBytes: 1024 * 1024 };

describe("Csv decoder across chunk boundaries", () => {
  it("decodes a UTF-8 sequence, a CRLF and a quote pair that are each split", async () => {
    const bytes = Buffer.from('name,note\r\nZoł,"say ""hi"""\r\nb,c\r\n', "utf8");
    // Every possible split into two chunks, including inside "ł", between CR and LF and between the two quotes.
    for (let at = 1; at < bytes.length; at++) {
      const records = await collect(decodeCsv(chunks(bytes.subarray(0, at), bytes.subarray(at)), options, "test"));
      expect(records).toEqual([{ name: "Zoł", note: 'say "hi"' }, { name: "b", note: "c" }]);
    }
  });

  it("decodes one byte at a time", async () => {
    const bytes = Buffer.from('\uFEFFa,b\r\n"x\r\ny","é"\r\n', "utf8");
    const records = await collect(decodeCsv(chunks(...Array.from(bytes, (b) => Uint8Array.of(b))), options, "test"));
    expect(records).toEqual([{ a: "x\r\ny", b: "é" }]);
  });
});

describe("Csv streams are lazy", () => {
  it("encodes an endless source by pulling one record per chunk", async () => {
    let pulled = 0;
    async function* endless() {
      for (;;) yield { n: ++pulled };
    }
    const encoded = encodeCsv(endless(), normalizeColumns(["n"]), CSV_WRITE_DEFAULTS);
    for (let i = 0; i < 4; i++) await encoded.next();
    // The header is a chunk of its own, so four chunks are three records.
    expect(pulled).toBe(3);
    await encoded.return(undefined);
  });

  it("decodes an endless source by pulling one chunk per record", async () => {
    let pulled = 0;
    async function* endless() {
      yield "n\r\n";
      for (;;) yield `${++pulled}\r\n`;
    }
    const decoded = decodeCsv(endless(), options, "test");
    for (let i = 0; i < 3; i++) await decoded.next();
    expect(pulled).toBe(3);
    await decoded.return(undefined);
  });

  it("refuses a record over the bound before its end is read", async () => {
    let pulled = 0;
    async function* endlessQuote() {
      yield 'a\r\n"';
      for (;;) {
        pulled++;
        yield "0123456789";
      }
    }
    await expect(
      collect(decodeCsv(endlessQuote(), { ...options, maxRecordBytes: 25 }, "test")),
    ).rejects.toMatchObject({ code: "ERR_CSV_RECORD_TOO_LARGE" });
    expect(pulled).toBeLessThanOrEqual(3);
  });
});
