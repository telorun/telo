import { describe, expect, it } from "vitest";
import { compileFields } from "../src/field-projection.js";
import { compileMatchPattern } from "../src/match-pattern.js";
import { recordStream, type RecordItem, type RecordStreamOptions } from "../src/record-stream.js";
import { readTimestamp } from "../src/timestamp.js";

function options(extra: Partial<RecordStreamOptions> = {}): RecordStreamOptions {
  return {
    namespaces: {},
    match: compileMatchPattern("item", {}),
    fields: compileFields({ n: { select: "@n", type: "integer" }, t: { select: "t", type: "text" } }, {}, "test"),
    maxRecordBytes: 1024,
    label: "test",
    recover: false,
    ...extra,
  };
}

async function* chunks(parts: Uint8Array[], pulled: { count: number }): AsyncGenerator<Uint8Array> {
  for (const part of parts) {
    pulled.count++;
    yield part;
  }
}

async function all(items: AsyncIterable<RecordItem>): Promise<RecordItem[]> {
  const out: RecordItem[] = [];
  for await (const item of items) out.push(item);
  return out;
}

describe("recordStream", () => {
  it("yields a record before the rest of a large byte stream is read", async () => {
    const encoder = new TextEncoder();
    const parts = [encoder.encode("<r>")];
    for (let i = 0; i < 2000; i++) parts.push(encoder.encode(`<item n="${i}"><t>${"x".repeat(200)}</t></item>`));
    parts.push(encoder.encode("</r>"));
    const pulled = { count: 0 };
    let first = 0;
    let total = 0;
    for await (const item of recordStream(chunks(parts, pulled), options())) {
      if ("failure" in item) throw item.failure;
      if (total++ === 0) first = pulled.count;
    }
    expect(total).toBe(2000);
    expect(first).toBeLessThan(parts.length);
  });

  it("reports an unreadable record and the text it came from, then goes on", async () => {
    const items = await all(
      recordStream('<r><item n="1"><t>a</t></item><item n="x"><t>b</t></item><item n="3"><t>c</t></item></r>', options({ recover: true })),
    );
    expect(items.map((i) => ("record" in i ? i.record.n : i.failure.code))).toEqual([1, "ERR_XML_FIELD_CONVERSION", 3]);
    expect((items[1] as { text: string }).text).toBe('<item n="x"><t>b</t></item>');
  });

  it("decodes the encoding the prolog declares", async () => {
    const bytes = Uint8Array.from(Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><r><item n="1"><t>café</t></item></r>', "latin1"));
    const [item] = await all(recordStream(bytes, options()));
    expect((item as { record: Record<string, unknown> }).record.t).toBe("café");
  });
});

describe("readTimestamp", () => {
  it.each([
    ["2026", "2026-01-01T00:00:00Z"],
    ["2026-01", "2026-01-01T00:00:00Z"],
    ["2026-01-05", "2026-01-05T00:00:00Z"],
    ["2026-01-05T10:00+02:00", "2026-01-05T08:00:00Z"],
    ["2026-01-05T10:00:30.5Z", "2026-01-05T10:00:30.5Z"],
  ])("reads %s", (text, iso) => {
    const read = readTimestamp(text) as { seconds: bigint; nanos: number };
    const expected = Date.parse(iso);
    expect(Number(read.seconds) * 1000 + read.nanos / 1e6).toBe(expected);
  });

  it.each(["", "yesterday", "2026-13-01", "2026-02-30", "2026-01-05T25:00Z"])("refuses %s", (text) => {
    expect(readTimestamp(text)).toBeUndefined();
  });
});
