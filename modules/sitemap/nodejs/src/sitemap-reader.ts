import { createGunzip } from "node:zlib";
import { Readable } from "node:stream";
import { createRecordReader, type RecordReader } from "@telorun/xml";
import { InvokeError, readUrlText, resolveUrl, type UrlValue } from "@telorun/sdk";
import { inScope } from "./scope.js";
import { MAX_HEAD_BYTES, sniffRoot, type SitemapType } from "./root-sniff.js";
import {
  ERR_SITEMAP_LIMIT_EXCEEDED,
  ERR_SITEMAP_LOC_INVALID,
  ERR_SITEMAP_MALFORMED,
  sitemapError,
} from "./sitemap-error.js";

export const MAX_ENTRIES = 50_000;
export const MAX_BYTES = 50 * 1024 * 1024;

export interface SitemapLimits {
  maxEntries: number;
  maxBytes: number;
}

export const DEFAULT_LIMITS: SitemapLimits = { maxEntries: MAX_ENTRIES, maxBytes: MAX_BYTES };

export interface SitemapEntry {
  loc: UrlValue;
  lastmod: unknown;
  changefreq: string | null;
  priority: number | null;
  inScope: boolean;
}

export interface EntryFailure {
  error: { code: string; message: string };
  text: string;
}

export type SitemapItem = SitemapEntry | EntryFailure;

export interface ParsedSitemap {
  type: SitemapType;
  entries: AsyncGenerator<SitemapItem>;
}

const SITEMAP_NS = "http://www.sitemaps.org/schemas/sitemap/0.9";

const readers = new Map<string, RecordReader>();

function readerFor(match: "urlset" | "sitemapindex"): RecordReader {
  let reader = readers.get(match);
  if (!reader) {
    const urlset = match === "urlset";
    reader = createRecordReader({
      namespaces: { sm: SITEMAP_NS },
      match: urlset ? "/sm:urlset/sm:url" : "/sm:sitemapindex/sm:sitemap",
      fields: {
        loc: { select: "sm:loc", type: "url" },
        lastmod: { select: "sm:lastmod", type: "timestamp", nullable: true },
        ...(urlset
          ? {
              changefreq: { select: "sm:changefreq", type: "text", nullable: true },
              priority: { select: "sm:priority", type: "number", nullable: true },
            }
          : {}),
      },
      label: "Sitemap.Parse",
    });
    readers.set(match, reader);
  }
  return reader;
}

function isChunkSource(value: unknown): value is AsyncIterable<unknown> {
  return typeof value === "object" && value !== null && typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function";
}

async function* chunksOf(content: unknown): AsyncGenerator<Uint8Array> {
  if (content instanceof Uint8Array) {
    yield content;
    return;
  }
  if (!isChunkSource(content)) {
    throw sitemapError("ERR_INPUT_INVALID", "`content` must be bytes or a stream of bytes.");
  }
  for await (const chunk of content) {
    if (!(chunk instanceof Uint8Array)) {
      throw sitemapError("ERR_INPUT_INVALID", "`content` is a stream whose chunk is not bytes.");
    }
    yield chunk;
  }
}

async function* inflate(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const gunzip = createGunzip();
  const input = Readable.from(source);
  input.on("error", (error) => gunzip.destroy(error));
  input.pipe(gunzip);
  try {
    for await (const chunk of gunzip) yield chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as Buffer);
  } catch (error) {
    if (error instanceof Error && "code" in error && typeof (error as { code: unknown }).code === "string" && String((error as { code: string }).code).startsWith("Z_")) {
      throw sitemapError(ERR_SITEMAP_MALFORMED, `The gzip data is corrupt: ${error.message}.`, undefined, error);
    }
    throw error;
  } finally {
    input.destroy();
    gunzip.destroy();
  }
}

async function* bounded(source: AsyncIterable<Uint8Array>, maxBytes: number): AsyncGenerator<Uint8Array> {
  let total = 0;
  for await (const chunk of source) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw sitemapError(ERR_SITEMAP_LIMIT_EXCEEDED, `The sitemap is larger than ${maxBytes} bytes uncompressed.`, { limit: "bytes", maxBytes });
    }
    yield chunk;
  }
}

/** The bytes as a sitemap holds them: inflated when they begin with the gzip magic, and bounded. */
async function* plainBytes(content: unknown, maxBytes: number): AsyncGenerator<Uint8Array> {
  const source = chunksOf(content);
  const held: Uint8Array[] = [];
  let size = 0;
  let ended = false;
  while (size < 2) {
    const next = await source.next();
    if (next.done) {
      ended = true;
      break;
    }
    if (next.value.byteLength === 0) continue;
    held.push(next.value);
    size += next.value.byteLength;
  }
  async function* whole(): AsyncGenerator<Uint8Array> {
    yield* held;
    if (!ended) yield* source;
  }
  const first = held.length > 0 ? Buffer.concat(held) : new Uint8Array(0);
  const gzipped = first[0] === 0x1f && first[1] === 0x8b;
  yield* bounded(gzipped ? inflate(whole()) : whole(), maxBytes);
}

/** The first chunks until the root can be read, then those and the rest. */
async function peek(source: AsyncGenerator<Uint8Array>): Promise<{ type: SitemapType; bytes: AsyncGenerator<Uint8Array> }> {
  const held: Uint8Array[] = [];
  let size = 0;
  let ended = false;
  let type: SitemapType | undefined;
  while (type === undefined) {
    const next = await source.next();
    if (next.done) ended = true;
    else {
      held.push(next.value);
      size += next.value.byteLength;
    }
    type = sniffRoot(Buffer.concat(held), ended);
    if (type === undefined && size > MAX_HEAD_BYTES) {
      throw sitemapError(ERR_SITEMAP_MALFORMED, "Not a sitemap: no root element within the first 1 MiB.");
    }
  }
  async function* bytes(): AsyncGenerator<Uint8Array> {
    try {
      yield* held;
      if (!ended) yield* source;
    } finally {
      await source.return(undefined);
    }
  }
  return { type, bytes: bytes() };
}

const XML_DOCUMENT_CODES = new Set(["ERR_XML_MALFORMED", "ERR_XML_ENTITY_REFUSED", "ERR_XML_TOO_LARGE"]);

function documentFault(error: unknown): unknown {
  if (error instanceof InvokeError && XML_DOCUMENT_CODES.has(error.code)) {
    return error.code === "ERR_XML_TOO_LARGE"
      ? sitemapError(ERR_SITEMAP_LIMIT_EXCEEDED, error.message, { limit: "bytes" }, error)
      : sitemapError(ERR_SITEMAP_MALFORMED, error.message, undefined, error);
  }
  return error;
}

function exceeded(maxEntries: number): InvokeError {
  return sitemapError(ERR_SITEMAP_LIMIT_EXCEEDED, `The sitemap lists more than ${maxEntries} entries.`, { limit: "entries", maxEntries });
}

async function* markupEntries(type: "urlset" | "sitemapindex", bytes: AsyncGenerator<Uint8Array>, location: UrlValue, maxEntries: number): AsyncGenerator<SitemapItem> {
  let count = 0;
  try {
    for await (const item of readerFor(type).read(bytes, { baseUrl: location, recover: true })) {
      if (++count > maxEntries) throw exceeded(maxEntries);
      if ("failure" in item) {
        yield { error: { code: item.failure.code, message: item.failure.message }, text: item.text };
        continue;
      }
      const record = item.record as { loc: UrlValue; lastmod: unknown; changefreq?: string | null; priority?: number | null };
      yield {
        loc: record.loc,
        lastmod: record.lastmod ?? null,
        changefreq: record.changefreq ?? null,
        priority: record.priority ?? null,
        inScope: inScope(record.loc, location),
      };
    }
  } catch (error) {
    throw documentFault(error);
  } finally {
    await bytes.return(undefined);
  }
}

async function* textEntries(bytes: AsyncGenerator<Uint8Array>, location: UrlValue, maxEntries: number): AsyncGenerator<SitemapItem> {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: false });
  let count = 0;
  let pending = "";
  let first = true;
  const lines = function* (text: string, last: boolean): Generator<string> {
    pending += text;
    const parts = pending.split(/\r\n|\n|\r/);
    pending = last ? "" : parts.pop()!;
    if (last && parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
    yield* parts;
  };
  function* entriesOf(chunk: Generator<string>): Generator<SitemapItem> {
    for (let line of chunk) {
      if (first) {
        line = line.replace(/^﻿/, "");
        first = false;
      }
      const text = line.trim();
      if (text === "") continue;
      if (++count > maxEntries) throw exceeded(maxEntries);
      // A plain-text sitemap lists absolute URLs: a line is never resolved against the
      // sitemap's own address, so an error page's prose is not an in-scope page.
      const reading = readUrlText(text);
      yield "value" in reading
        ? { loc: reading.value, lastmod: null, changefreq: null, priority: null, inScope: inScope(reading.value, location) }
        : { error: { code: ERR_SITEMAP_LOC_INVALID, message: "The line is not an absolute URL." }, text };
    }
  }
  try {
    for await (const chunk of bytes) yield* entriesOf(lines(decoder.decode(chunk, { stream: true }), false));
    yield* entriesOf(lines(decoder.decode(), true));
  } finally {
    await bytes.return(undefined);
  }
}

/**
 * Reads a sitemap — urlset, index or plain text, gzipped or not — into its type
 * and a lazy stream of entries. The root is read before returning; everything
 * after it is read as the entries are pulled.
 */
export async function parseSitemap(content: unknown, location: UrlValue, limits: SitemapLimits = DEFAULT_LIMITS): Promise<ParsedSitemap> {
  const { type, bytes } = await peek(plainBytes(content, limits.maxBytes));
  return {
    type,
    entries: type === "text" ? textEntries(bytes, location, limits.maxEntries) : markupEntries(type, bytes, location, limits.maxEntries),
  };
}

