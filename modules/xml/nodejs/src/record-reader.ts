import type { UrlValue } from "@telorun/sdk";
import { compileFields, type FieldSpec } from "./field-projection.js";
import { compileMatchPattern } from "./match-pattern.js";
import { recordStream, type RecordItem } from "./record-stream.js";

export interface RecordReaderConfig {
  namespaces?: Record<string, string>;
  match: string;
  fields: Record<string, FieldSpec>;
  maxBytes?: number;
  maxRecordBytes?: number;
  /** Names the reader in a refusal. */
  label: string;
}

export interface RecordReader {
  /**
   * The records of `content` (text, bytes or a stream of bytes), pulled one at
   * a time. A record that cannot be read fails the stream, unless `recover` is
   * set: then it is an item `{ failure, text }` — the `InvokeError` and the
   * element's markup — and the stream goes on. A document that is not
   * well-formed, is too large or declares entities always fails the stream.
   */
  read(content: unknown, options?: { baseUrl?: UrlValue | null; recover?: boolean }): AsyncGenerator<RecordItem>;
}

const DEFAULT_MAX_RECORD_BYTES = 1024 * 1024;

/** Compiles the `match` pattern and every `select` once; throws `ERR_XML_SELECTOR_INVALID` / `ERR_XML_PREFIX_UNDECLARED`. */
export function createRecordReader(config: RecordReaderConfig): RecordReader {
  const namespaces = config.namespaces ?? {};
  const match = compileMatchPattern(config.match, namespaces);
  const fields = compileFields(config.fields, namespaces, config.label);
  return {
    read(content, options = {}) {
      return recordStream(content, {
        namespaces,
        match,
        fields,
        ...(config.maxBytes === undefined ? {} : { maxBytes: config.maxBytes }),
        maxRecordBytes: config.maxRecordBytes ?? DEFAULT_MAX_RECORD_BYTES,
        ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
        label: config.label,
        recover: options.recover ?? false,
      });
    },
  };
}
