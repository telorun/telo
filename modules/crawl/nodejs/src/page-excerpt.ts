import { isCelRecord } from "@telorun/sdk";
import type { HtmlNode, Parsed } from "@telorun/html";
import { cut } from "./failure-records.js";
import { isHtml, isJson, isText } from "./media-types.js";

/** Items of a list, and characters of a text, an excerpt and a sampled record show. */
const LIST_SHOWN = 3;
const TEXT_SHOWN = 500;

/** The attributes CSS selectors of a site definition commonly read; every other is left out. */
const KEPT_ATTRIBUTES = ["id", "class", "itemtype", "itemprop", "role", "href", "rel"] as const;
/** Elements whose content no selector of a site reads. */
const DROPPED_ELEMENTS = new Set(["script", "style", "noscript", "template"]);

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function serialize(nodes: readonly HtmlNode[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.type === "text") {
      const text = node.text.replace(/\s+/g, " ");
      if (text.trim() !== "") out += escapeText(text);
      continue;
    }
    if (node.type !== "element" || (node.namespace === undefined && DROPPED_ELEMENTS.has(node.tag))) continue;
    const attributes = KEPT_ATTRIBUTES.filter((name) => node.attrs[name] !== undefined)
      .map((name) => ` ${name}="${escapeAttribute(node.attrs[name]!)}"`)
      .join("");
    const content = serialize(node.children);
    // An element neither a kept attribute nor any content distinguishes tells a selector nothing.
    if (attributes === "" && content === "") continue;
    out += `<${node.tag}${attributes}>${content}</${node.tag}>`;
  }
  return out;
}

// Neither is in the TypeScript library's `JSON` declaration yet.
const { rawJSON, isRawJSON } = JSON as unknown as { rawJSON(text: string): unknown; isRawJSON(value: unknown): boolean };
type SourceReviver = (key: string, value: unknown, context: { source: string }) => unknown;

/** A value with its lists cut to three items and its texts to 500 characters, each saying it was cut. */
export function shortened(value: unknown): unknown {
  if (typeof value === "string") return value.length <= TEXT_SHOWN ? value : withEllipsis(value);
  if (Array.isArray(value)) {
    const shown = value.slice(0, LIST_SHOWN).map(shortened);
    return value.length > LIST_SHOWN ? [...shown, `… ${value.length - LIST_SHOWN} more`] : shown;
  }
  if (isRawJSON(value) || !isCelRecord(value)) return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, member]) => [key, shortened(member)]));
}

function withEllipsis(text: string): string {
  const shown = cut(text, TEXT_SHOWN);
  return shown.length === text.length ? text : `${shown}…`;
}

/** JSON text printed again with long lists and texts cut, every number as written; undefined for text that is no JSON. */
function shortenedJson(text: string): string | undefined {
  // A number keeps its source text, so an id past 2^53 is shown as the document wrote it.
  const keepSource: SourceReviver = (_key, value, context) => (typeof value === "number" ? rawJSON(context.source) : value);
  try {
    return JSON.stringify(shortened(JSON.parse(text, keepSource as (key: string, value: unknown) => unknown)));
  } catch (error) {
    // Not JSON, or nested past the stack: it is shown as the text it is.
    if (error instanceof SyntaxError || error instanceof RangeError) return undefined;
    throw error;
  }
}

/** Bytes a prolog naming its encoding is looked for in. */
const PROLOG_BYTES = 256;

/**
 * The text of a body, decoded as the extractions read one: by its byte-order mark,
 * else the declared charset, else what an XML document says of itself, else UTF-8.
 * A byte its encoding does not allow is shown as a replacement character.
 */
function textOf(body: Uint8Array, charset: string | undefined): string {
  let label = charset ?? "utf-8";
  if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) label = "utf-8";
  else if (body[0] === 0xfe && body[1] === 0xff) label = "utf-16be";
  else if (body[0] === 0xff && body[1] === 0xfe) label = "utf-16le";
  else if (charset === undefined) {
    if (body[0] === 0x00 && body[1] === 0x3c) label = "utf-16be";
    else if (body[0] === 0x3c && body[1] === 0x00) label = "utf-16le";
    else {
      const prolog = /^<\?xml[^>]*?encoding\s*=\s*["']([A-Za-z][\w.-]*)["']/.exec(
        new TextDecoder("latin1").decode(body.subarray(0, PROLOG_BYTES)),
      );
      if (prolog) label = prolog[1]!;
    }
  }
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(label);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    // A prolog naming an encoding nothing decodes is its extraction's failure; the text is still shown.
    decoder = new TextDecoder();
  }
  return decoder.decode(body);
}

/**
 * A response as a reader of it is shown it, cut at `maxLength` code points: an
 * HTML page reduced to its elements, their text and the attributes `id`, `class`,
 * `itemtype`, `itemprop`, `role`, `href` and `rel`, without scripts, styles,
 * comments or elements that carry none of it; JSON printed again with its lists
 * and texts shortened; any other text as it is; null for what is no text.
 */
export function excerptOf(
  { mediaType, charset }: { readonly mediaType: string; readonly charset: string | undefined },
  body: Uint8Array,
  document: Parsed | undefined,
  maxLength: number,
): string | null {
  if (isHtml(mediaType) && document) return cut(serialize(document.nodes), maxLength);
  if (!isText(mediaType)) return null;
  const text = textOf(body, charset);
  return cut((isJson(mediaType) ? shortenedJson(text) : undefined) ?? text, maxLength);
}
