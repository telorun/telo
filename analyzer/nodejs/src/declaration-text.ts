/**
 * What the text of a document a user stored holds, unjudged — the one reader of
 * an untrusted document, for the runtime that judges it (`readPreparedDocument`)
 * and for a controller that asks what is in it (`ctx.readDeclaration`).
 *
 * Every step is linear in the text or stops at a bound: its raw length before
 * anything reads it, its open collections while it is read, and what it holds as
 * it is converted, an alias counted at each place it stands.
 *
 * Browser-safe.
 */
import type { Document } from "yaml";
import { aliasError, documentErrors, NESTED_TOO_DEEP } from "./parse-loaded-file.js";
import type { ParseError } from "./loaded-types.js";
import { lazyLineOffsets } from "./position-metadata.js";
import { SCHEMA_NESTING_EXCEEDED } from "./schema-validation.js";
import { parseManifestDocuments } from "./yaml-ast.js";
import { isStoredTag, STORED_ENGINES, storedValueOf, utf8Length, type StoredBounds, type StoredTag } from "./yaml-document-value.js";

export const PREPARED_LIMIT_EXCEEDED = "PREPARED_LIMIT_EXCEEDED";

/** What a stored document, or a rule judging one, passed. */
export type PreparedLimitName = "bytes" | "values" | "expressions" | "declarations" | "rules";

/** What a finding under `PREPARED_LIMIT_EXCEEDED` says beside its sentence. */
export interface PreparedLimit {
  readonly limit: PreparedLimitName;
  readonly maximum: number;
  /** How much there was, where all of it was measured: a text's own length. */
  readonly actual?: number;
}

/** The most one stored document may hold of each. */
export const PREPARED_LIMITS = {
  /** Its keys, texts and expressions in UTF-8, and its text as handed over. */
  bytes: 262_144,
  /** Every item of a list and member of a mapping, at every depth. */
  values: 30_000,
  /** Each `!cel`, and each hole of an `!interpolate`. */
  expressions: 5_000,
  /** Itself and every declaration it writes inline. */
  declarations: 1_000,
} as const satisfies StoredBounds & Partial<Record<PreparedLimitName, number>>;

const PAST: Readonly<Record<keyof typeof PREPARED_LIMITS, string>> = {
  bytes: "The document holds more than 256 KiB, an alias counted at each place it stands.",
  values: "The document holds more than 30,000 values, an alias counted at each place it stands.",
  expressions: "The document holds more than 5,000 expressions, an alias counted at each place it stands.",
  declarations: "The document declares more than 1,000 parts with a `kind`, itself counted, an alias at each place it stands.",
};

/** One refusal of a stored document. */
export interface PreparedDocumentFinding {
  /** A JSON Pointer into the document, `""` for the whole of it. */
  readonly pointer: string;
  readonly code: string;
  readonly message: string;
  /** Which bound was passed, under `PREPARED_LIMIT_EXCEEDED`. */
  readonly data?: PreparedLimit;
}

/** The document past `limit`. */
export function pastPreparedLimit(limit: keyof typeof PREPARED_LIMITS, actual?: number): PreparedDocumentFinding {
  return {
    pointer: "",
    code: PREPARED_LIMIT_EXCEEDED,
    message: PAST[limit],
    data: { limit, maximum: PREPARED_LIMITS[limit], ...(actual === undefined ? {} : { actual }) },
  };
}

/** What a stored document's text holds, or why it cannot be read. */
export interface DeclarationReading {
  /** What keeps the text from being read, each at `""`. */
  readonly findings: readonly PreparedDocumentFinding[];
  /** The mapping it writes: plain JSON data, no two places sharing an object, a
   *  value behind a tag a {@link StoredTag}. Present exactly when `findings` is
   *  empty. */
  readonly document?: Record<string, unknown>;
}

/** {@link DeclarationReading} with the composed document it was read from. */
export type ComposedReading =
  | { readonly findings: readonly PreparedDocumentFinding[]; readonly document?: undefined }
  | { readonly findings: readonly []; readonly document: Record<string, unknown>; readonly composed: Document };

/** What `text` holds as a stored declaration: nothing of it judged. */
export function readDeclaration(text: string): DeclarationReading {
  const { findings, document } = readDeclarationText(text);
  return document ? { findings, document } : { findings };
}

export function readDeclarationText(text: string): ComposedReading {
  const bytes = utf8Length(text);
  if (bytes > PREPARED_LIMITS.bytes) return { findings: [pastPreparedLimit("bytes", bytes)] };
  const documents = parseManifestDocuments(text);
  const linesOf = lazyLineOffsets(text);
  const errors = documents.flatMap((doc, index) => documentErrors(doc, index, text, linesOf).errors);
  if (errors.length > 0) return { findings: errors.map(asWholeDocumentFinding) };
  const [composed] = documents;
  if (!composed || documents.length > 1) {
    return refused("MANIFEST_PARSE_FAILED", `The text holds ${documents.length} YAML documents; a stored declaration is exactly one.`);
  }
  const read = storedValueOf(composed, PREPARED_LIMITS);
  if ("failure" in read) return { findings: [asWholeDocumentFinding(aliasError(read.failure, 0, text))] };
  if ("past" in read) {
    return read.past === "levels" ? refused(SCHEMA_NESTING_EXCEEDED, NESTED_TOO_DEEP) : { findings: [pastPreparedLimit(read.past)] };
  }
  const { value } = read;
  if (isStoredTag(value)) return { findings: [unsupportedTag("", value)] };
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return refused("SCHEMA_VIOLATION", "The document is not a mapping; a stored declaration is a resource declaration.");
  }
  return { findings: [], document: value as Record<string, unknown>, composed };
}

const refused = (code: string, message: string): ComposedReading => ({ findings: [{ pointer: "", code, message }] });

/** A finding about the text, told at the document with its line in the sentence. */
export function asWholeDocumentFinding(error: ParseError): PreparedDocumentFinding {
  return {
    pointer: "",
    code: error.code ?? "MANIFEST_PARSE_FAILED",
    message: error.range
      ? `line ${error.range.start.line + 1}, column ${error.range.start.character + 1}: ${error.message}`
      : error.message,
  };
}

/** The value at `pointer` standing behind a tag a stored document cannot hold. */
export function unsupportedTag(pointer: string, tag: StoredTag): PreparedDocumentFinding {
  const written = tag.engine.includes(":") ? `!<${tag.engine}>` : `!${tag.engine}`;
  const onText = STORED_ENGINES.has(tag.engine) && tag.source === undefined;
  return {
    pointer,
    code: "PREPARED_TAG_UNSUPPORTED",
    message:
      `'${pointer || "/"}' is tagged ${written}${onText ? " on a key, a list or a mapping" : ""}, which a stored document cannot hold: ` +
      `it may hold only !cel, !interpolate and !literal${onText ? ", each on a text value" : ""}.`,
  };
}
