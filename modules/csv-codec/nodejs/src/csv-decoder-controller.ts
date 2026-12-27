import type { ResourceContext, ResourceInstance } from "@telorun/sdk";
import { InvokeError, Stream } from "@telorun/sdk";
import {
  CsvReader,
  CsvRecordAssembler,
  DEFAULT_MAX_RECORD_BYTES,
  malformed,
  type CsvRow,
} from "./csv-reader.js";

interface DecoderResource {
  metadata: { name: string; module?: string };
  delimiter?: string;
  columns?: string[];
  maxRecordBytes?: number;
}

interface DecoderInputs {
  input?: unknown;
}

interface DecoderOutputs {
  records: Stream<Record<string, string>>;
}

/** Records out as each one completes; a chunk is never held past its own parse. */
export async function* decodeCsv(
  input: AsyncIterable<unknown>,
  options: { delimiter: string; columns?: string[]; maxRecordBytes: number },
  name: string,
): AsyncGenerator<Record<string, string>> {
  const reader = new CsvReader(options.delimiter, options.maxRecordBytes);
  const assembler = new CsvRecordAssembler(options.columns);
  // `ignoreBOM` keeps the mark in the text so the reader, which also serves
  // string input, is the one place that drops it. A multi-byte sequence split
  // across chunks is carried by `stream: true`.
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const decode = (bytes: Uint8Array | undefined, last: boolean): string => {
    try {
      return bytes === undefined ? text.decode() : text.decode(bytes, { stream: !last });
    } catch {
      throw malformed(reader.currentLine, "the bytes are not valid UTF-8");
    }
  };
  function* records(rows: CsvRow[]) {
    for (const row of rows) {
      const record = assembler.accept(row);
      if (record !== undefined) yield record;
    }
  }
  for await (const chunk of input) {
    let piece: string;
    if (chunk instanceof Uint8Array) piece = decode(chunk, false);
    else if (typeof chunk === "string") piece = chunk;
    else {
      throw new InvokeError(
        "ERR_INVALID_INPUT",
        `${name}: items must be Uint8Array or string; got ${typeof chunk}.`,
      );
    }
    yield* records(reader.feed(piece));
  }
  yield* records(reader.feed(decode(undefined, true)));
  yield* records(reader.finish());
}

class CsvDecoder implements ResourceInstance<DecoderInputs, DecoderOutputs> {
  constructor(private readonly resource: DecoderResource) {}

  async invoke(inputs: DecoderInputs): Promise<DecoderOutputs> {
    const name = `Csv.Decoder "${this.resource.metadata.name}"`;
    const input = inputs?.input;
    if (!input || typeof (input as Record<symbol, unknown>)[Symbol.asyncIterator] !== "function") {
      throw new InvokeError("ERR_INVALID_INPUT", `${name}: 'input' must be an AsyncIterable.`);
    }
    return {
      records: new Stream(
        decodeCsv(
          input as AsyncIterable<unknown>,
          {
            delimiter: this.resource.delimiter ?? ",",
            columns: this.resource.columns,
            maxRecordBytes: this.resource.maxRecordBytes ?? DEFAULT_MAX_RECORD_BYTES,
          },
          name,
        ),
      ),
    };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: DecoderResource, _ctx: ResourceContext): Promise<CsvDecoder> {
  return new CsvDecoder(resource);
}
