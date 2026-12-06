/**
 * `url-text` — the plain encoding of `Telo.Url`, and how a URL value is built.
 *
 * A URL value is its TEXT, kept exactly as read, and the MEMBERS the WHATWG URL Standard
 * derives from it, unescaped: `scheme`, and where present `host`, `port`, `user`,
 * `password`, `path`, `query` (each key to the list of its values, in the order read)
 * and `fragment` — the last two present exactly when the text has a `?` / `#`, empty after
 * a bare one. The text is the value's identity — `string(url)` and the typed frame
 * write it — and the members are parsed from it once, when the value is built.
 *
 * Reading is the WHATWG URL parser over an absolute URL, so a fragment, a repeated query
 * key and every spelling a browser reads are admitted; text the parser would alter by
 * stripping (a tab, a line break, a space at either end) is refused, since the kept text
 * would not be the URL it names. Building from members escapes each one by its component
 * and keeps the WHATWG serialization of the result as the text. Resolution is WHATWG
 * "parse with base". The vectors at `sdk/value-types/encodings/url-text.json` pin all
 * three, and the Rust codec runs the same file.
 *
 * Every refusal names what is wrong and never quotes the text or a member's value: a URL
 * routinely carries a password.
 */

import { CEL_VALUE_TYPE } from "@telorun/cel";

/** The type key a URL value carries — `Telo.Url`'s `binding`, in this runtime. */
export const URL_TYPE_KEY = "Telo.Url";

/** Where a URL value keeps its text: a symbol, so it is never one of its members. */
const URL_TEXT = Symbol.for("telo.url.text");

/** The members a URL value holds, unescaped. */
export interface UrlMembers {
  readonly scheme: string;
  readonly host?: string;
  readonly port?: bigint;
  readonly user?: string;
  readonly password?: string;
  readonly path?: string;
  readonly query?: Readonly<Record<string, readonly string[]>>;
  readonly fragment?: string;
}

/** A URL value: its type key, its members and the text they were read from. */
export type UrlValue = UrlMembers & {
  readonly [CEL_VALUE_TYPE]: typeof URL_TYPE_KEY;
  readonly [URL_TEXT]: string;
};

/** The member names, in the order a refusal lists them. */
export const URL_MEMBER_NAMES = ["scheme", "host", "port", "user", "password", "path", "query", "fragment"] as const;

/** What reading text or building from members answers. */
export type UrlReading = { readonly value: UrlValue } | { readonly refusal: string };

export function isUrlValue(value: unknown): value is UrlValue {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { [CEL_VALUE_TYPE]?: unknown })[CEL_VALUE_TYPE] === URL_TYPE_KEY
  );
}

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*$/;
const SCHEME_PREFIX = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const UNRESERVED = /^[A-Za-z0-9\-._~]$/;
const LONE_SURROGATE = /\p{Cs}/u;
/** What the WHATWG parser strips before it reads: a tab or line break anywhere, a C0
 *  control or space at either end. */
const STRIPPED = /[\t\n\r]|^[\u0000- ]|[\u0000- ]$/;

const UNPARSED = "the WHATWG URL Standard does not read it as a URL (a host, a port or an IPv6 address it refuses, or no host after a scheme that needs one)";

/** Whether `text` is an IPv6 address (RFC 4291 text form, no zone): eight groups of one
 *  to four hex digits, the last two of which may be a dotted IPv4 address, with at most
 *  one `::` standing for one or more zero groups. */
function isIpv6(text: string): boolean {
  const halves = text.split("::");
  if (halves.length > 2) return false;
  const groups = halves.flatMap((half) => (half === "" ? [] : half.split(":")));
  let count = 0;
  for (const [index, group] of groups.entries()) {
    if (index === groups.length - 1 && group.includes(".")) {
      if (!isIpv4(group)) return false;
      count += 2;
      continue;
    }
    if (!/^[0-9A-Fa-f]{1,4}$/.test(group)) return false;
    count += 1;
  }
  return halves.length === 2 ? count <= 7 : count === 8;
}

function isIpv4(text: string): boolean {
  const octets = text.split(".");
  return octets.length === 4 && octets.every((octet) => /^(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])$/.test(octet));
}

const isUnreserved = (ch: string) => UNRESERVED.test(ch);

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const encoder = new TextEncoder();

/** WHATWG percent-decoding, then UTF-8 decoding with each invalid sequence replaced by
 *  U+FFFD — how a member is unescaped. */
function unescape(written: string): string {
  const input = encoder.encode(written);
  const bytes: number[] = [];
  for (let at = 0; at < input.length; at += 1) {
    const byte = input[at]!;
    if (byte === 0x25 && isHex(input[at + 1]) && isHex(input[at + 2])) {
      bytes.push(parseInt(String.fromCharCode(input[at + 1]!, input[at + 2]!), 16));
      at += 2;
      continue;
    }
    bytes.push(byte);
  }
  return decoder.decode(Uint8Array.from(bytes));
}

function isHex(byte: number | undefined): boolean {
  return (
    byte !== undefined &&
    ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x46) || (byte >= 0x61 && byte <= 0x66))
  );
}

/** A component written for the parser: every byte that is not unreserved, escaped. */
function escape(text: string, keep: (ch: string) => boolean = isUnreserved): string {
  let out = "";
  for (const ch of text) {
    if (keep(ch)) {
      out += ch;
      continue;
    }
    for (const byte of encoder.encode(ch)) out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

function refused(refusal: string): UrlReading {
  return { refusal };
}

/** The members the WHATWG parser reads off a parsed URL, unescaped. */
function membersOf(url: URL): UrlMembers {
  const members: { -readonly [K in keyof UrlMembers]: UrlMembers[K] } = { scheme: url.protocol.slice(0, -1) };
  // A URL has a host exactly when its serialization writes `//` after the scheme.
  if (url.href.startsWith(`${url.protocol}//`)) {
    const hostname = url.hostname;
    members.host = hostname.startsWith("[") ? hostname.slice(1, -1) : unescape(hostname);
  }
  if (url.port !== "") members.port = BigInt(url.port);
  if (url.username !== "" || url.password !== "") members.user = unescape(url.username);
  if (url.password !== "") members.password = unescape(url.password);
  if (url.pathname !== "") members.path = unescape(url.pathname);
  // `search` and `hash` are "" for an empty query or fragment and for none alike; the
  // serialization tells them apart, since it escapes every other `#`, and every `?` before it.
  const hashAt = url.href.indexOf("#");
  if ((hashAt < 0 ? url.href : url.href.slice(0, hashAt)).includes("?")) {
    const query = Object.create(null) as Record<string, string[]>;
    for (const [key, value] of new URLSearchParams(url.search.slice(1))) {
      (query[key] ??= []).push(value);
    }
    for (const key of Object.keys(query)) Object.freeze(query[key]);
    members.query = Object.freeze(query);
  }
  if (hashAt >= 0) members.fragment = unescape(url.hash.slice(1));
  return members;
}

/** The WHATWG parse of `text` against `base`, or undefined where it names no URL: one parse. */
function parsed(text: string, base?: string): URL | undefined {
  try {
    return new URL(text, base);
  } catch {
    return undefined;
  }
}

/** A URL value of `text` and the members read from it, frozen. */
function urlValue(text: string, members: UrlMembers): UrlValue {
  return Object.freeze({ [CEL_VALUE_TYPE]: URL_TYPE_KEY, [URL_TEXT]: text, ...members }) as UrlValue;
}

/** Why `text` is no URL text, before any parse, or nothing. */
function textRefusal(text: string): string | undefined {
  if (LONE_SURROGATE.test(text)) return "it holds text that is not Unicode";
  if (!SCHEME_PREFIX.test(text)) return "it does not begin with a scheme ('postgres:', 'https:')";
  if (STRIPPED.test(text)) {
    return "it holds a tab or a line break, or begins or ends with a space or a control character";
  }
  return undefined;
}

/** The URL value of an already parsed `url`, read from its serialization. */
function valueOfParsed(url: URL): UrlReading {
  const text = url.href;
  const problem = textRefusal(text);
  return problem === undefined ? { value: urlValue(text, membersOf(url)) } : refused(problem);
}

/**
 * The URL value `text` writes, or why it writes none.
 */
export function readUrlText(text: string): UrlReading {
  const problem = textRefusal(text);
  if (problem !== undefined) return refused(problem);
  const url = parsed(text);
  if (url === undefined) return refused(UNPARSED);
  return { value: urlValue(text, membersOf(url)) };
}

/** The text of a URL value: the text it was read from. */
export function writeUrlText(value: UrlValue): string {
  const text = value[URL_TEXT];
  if (typeof text !== "string") throw new TypeError("url-text encodes a URL value built by its codec, which keeps its text");
  return text;
}

/**
 * The URL `reference` names, resolved against `base` by WHATWG "parse with base", or
 * undefined when it names none.
 */
export function resolveUrl(base: UrlValue, reference: string): UrlValue | undefined {
  const url = parsed(reference, writeUrlText(base));
  if (url === undefined) return undefined;
  const read = valueOfParsed(url);
  return "value" in read ? read.value : undefined;
}

/** Why `path` cannot stand beside an authority (or the lack of one), or nothing. */
function pathRefusal(path: string, authority: boolean): string | undefined {
  if (authority && path !== "" && !path.startsWith("/")) {
    return "its path must begin with '/' when it has a host";
  }
  if (!authority && path.startsWith("//")) {
    return "its path may not begin with '//' when it has no host";
  }
  return undefined;
}

/**
 * The URL value an object of members builds, or why it builds none. A member is a string,
 * the port an integer (a JSON number or a CEL int) and the query a map of strings to lists
 * of strings; `scheme` is required, and the members of an authority — `user`, `password`,
 * `port` — need a `host` (an empty one is `host: ""`), a password a user. Its text is the
 * WHATWG serialization of the URL the escaped members write.
 */
export function composeUrl(members: Readonly<Record<string, unknown>>): UrlReading {
  for (const name of Object.keys(members)) {
    if (!(URL_MEMBER_NAMES as readonly string[]).includes(name)) {
      return refused(`'${name}' is not one of its members (${URL_MEMBER_NAMES.join(", ")})`);
    }
  }
  for (const name of URL_MEMBER_NAMES) {
    const problem = urlMemberRefusal(name, members[name]);
    if (problem !== undefined) return refused(problem);
  }
  const scheme = members.scheme as string | undefined;
  if (scheme === undefined) return refused("it has no 'scheme' member");
  const host = members.host as string | undefined;
  for (const name of ["user", "password", "port"] as const) {
    if (members[name] !== undefined && host === undefined) {
      return refused(`its '${name}' member needs a 'host' (write host: "" for an empty one)`);
    }
  }
  if (members.password !== undefined && members.user === undefined) {
    return refused("its 'password' member needs a 'user' (write user: \"\" for an empty one)");
  }
  const path = (members.path as string | undefined) ?? "";
  const misplaced = pathRefusal(path, host !== undefined);
  if (misplaced !== undefined) return refused(misplaced);

  let text = `${scheme.toLowerCase()}:`;
  if (host !== undefined) {
    text += "//";
    if (members.user !== undefined) {
      text += escape(members.user as string);
      if (members.password !== undefined) text += `:${escape(members.password as string)}`;
      text += "@";
    }
    text += host.includes(":") ? `[${host}]` : escape(host);
    if (members.port !== undefined) text += `:${BigInt(members.port as number | bigint)}`;
  }
  text += escape(path, (ch) => isUnreserved(ch) || ch === "/");
  if (members.query !== undefined) {
    const pairs = Object.entries(members.query as Record<string, readonly string[]>).flatMap(([key, values]) =>
      values.map((value) => `${escape(key)}=${escape(value)}`),
    );
    text += `?${pairs.join("&")}`;
  }
  if (members.fragment !== undefined) text += `#${escape(members.fragment as string)}`;
  const url = parsed(text);
  if (url === undefined) {
    return refused(
      "its members do not form a URL the WHATWG URL Standard reads (a host its scheme refuses, or no host for a scheme that needs one)",
    );
  }
  return valueOfParsed(url);
}

/**
 * Why one member's value cannot stand in a URL, or nothing when it can — or is absent. A
 * value of the wrong type is named by type, never quoted.
 */
export function urlMemberRefusal(name: string, value: unknown): string | undefined {
  if (value === undefined) return undefined;
  switch (name) {
    case "port": {
      const integer =
        typeof value === "bigint" ? value : typeof value === "number" && Number.isInteger(value) ? BigInt(value) : undefined;
      if (integer === undefined || integer < 0n || integer > 65535n) {
        return "its 'port' member is not an integer from 0 to 65535";
      }
      return undefined;
    }
    case "query": {
      const notAMap = "its 'query' member is not a map of strings to lists of strings";
      if (typeof value !== "object" || value === null || Array.isArray(value)) return notAMap;
      const prototype = Object.getPrototypeOf(value) as object | null;
      if ((prototype !== Object.prototype && prototype !== null) || Object.getOwnPropertySymbols(value).length > 0) {
        return notAMap;
      }
      for (const [key, held] of Object.entries(value)) {
        if (LONE_SURROGATE.test(key) || !Array.isArray(held)) return notAMap;
        if (held.some((item) => typeof item !== "string" || LONE_SURROGATE.test(item))) return notAMap;
      }
      return undefined;
    }
    default: {
      if (!(URL_MEMBER_NAMES as readonly string[]).includes(name)) return undefined;
      if (typeof value !== "string" || LONE_SURROGATE.test(value)) return `its '${name}' member is not text`;
      if (name === "scheme" && !SCHEME.test(value)) {
        return "its 'scheme' member is not a scheme (a letter, then letters, digits, '+', '-' or '.')";
      }
      if (name === "host" && value.includes(":") && !isIpv6(value)) {
        return "its 'host' member holds ':' and is not an IPv6 address (written without brackets)";
      }
      return undefined;
    }
  }
}
