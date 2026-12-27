import type { ResourceContext, ResourceInstance } from "@telorun/sdk";
import { InvokeError, Stream } from "@telorun/sdk";
import {
  CSV_WRITE_DEFAULTS,
  headerLine,
  normalizeColumns,
  recordLine,
  type CsvColumn,
  type CsvWriteOptions,
} from "./csv-writer.js";

interface EncoderResource extends Partial<CsvWriteOptions> {
  metadata: { name: string; module?: string };
  columns: unknown[];
}

interface EncoderInputs {
  input?: unknown;
}

interface EncoderOutputs {
  output: Stream<Uint8Array>;
}

/**
 * One chunk per record, pulled only when the consumer asks. A failure rejects
 * the stream, never ends it: a short file that parses is worse than a failure.
 */
export async function* encodeCsv(
  input: AsyncIterable<unknown>,
  columns: readonly CsvColumn[],
  options: CsvWriteOptions,
): AsyncGenerator<Uint8Array> {
  const head = (options.byteOrderMark ? "\uFEFF" : "") + headerLine(columns, options);
  if (head !== "") yield Buffer.from(head, "utf8");
  for await (const record of input) yield Buffer.from(recordLine(record, columns, options), "utf8");
}

class CsvEncoder implements ResourceInstance<EncoderInputs, EncoderOutputs> {
  private readonly columns: CsvColumn[];
  private readonly options: CsvWriteOptions;

  constructor(private readonly resource: EncoderResource) {
    this.columns = normalizeColumns(resource.columns);
    this.options = {
      delimiter: resource.delimiter ?? CSV_WRITE_DEFAULTS.delimiter,
      header: resource.header ?? CSV_WRITE_DEFAULTS.header,
      quoting: resource.quoting ?? CSV_WRITE_DEFAULTS.quoting,
      byteOrderMark: resource.byteOrderMark ?? CSV_WRITE_DEFAULTS.byteOrderMark,
      neutralizeFormulas: resource.neutralizeFormulas ?? CSV_WRITE_DEFAULTS.neutralizeFormulas,
    };
  }

  async invoke(inputs: EncoderInputs): Promise<EncoderOutputs> {
    const input = inputs?.input;
    if (!input || typeof (input as Record<symbol, unknown>)[Symbol.asyncIterator] !== "function") {
      throw new InvokeError(
        "ERR_INVALID_INPUT",
        `Csv.Encoder "${this.resource.metadata.name}": 'input' must be an AsyncIterable.`,
      );
    }
    return { output: new Stream(encodeCsv(input as AsyncIterable<unknown>, this.columns, this.options)) };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: EncoderResource, _ctx: ResourceContext): Promise<CsvEncoder> {
  return new CsvEncoder(resource);
}
