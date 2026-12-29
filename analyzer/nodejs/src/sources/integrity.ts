/** Inline module integrity — the `#sha256-<base64url>` fragment carried on a
 *  remote import ref. Browser-safe: uses Web Crypto (`crypto.subtle`) and
 *  `btoa`, both globals in Node and the browser. No Node built-ins.
 *
 *  The fragment is authoritative across every transport: a source's `read()`
 *  hashes the fetched bytes and compares against it before the manifest is
 *  parsed or cached. A mismatch is a terminal error — never a cache miss. */

import { manifestTextOf } from "./manifest-text.js";

/** Only a `#<alg>-<base64url>` suffix is treated as integrity; other `#`
 *  fragments (rare in module refs) pass through untouched. `sha256` is the
 *  only algorithm accepted today; the prefix leaves room to migrate. */
const INTEGRITY_FRAGMENT = /#(sha256-[A-Za-z0-9_+/=-]+)$/;

/** The canonical written form: SHA-256 as unpadded base64url, exactly what
 *  {@link sha256Base64Url} emits and what the `layers[].integrity` schema
 *  accepts. Stricter than {@link INTEGRITY_FRAGMENT}, which also tolerates the
 *  padded / standard-base64 spellings {@link verifyIntegrity} normalizes on the
 *  way in — reading is forgiving, writing is not. */
const CANONICAL_INTEGRITY = /^sha256-[A-Za-z0-9_-]{43}$/;

/** A failed integrity/tamper check — always terminal, never best-effort. A
 *  distinct type so a caller doing best-effort network handling (e.g. the
 *  bundle extractor warning-and-skipping on a fetch blip) can still let a
 *  tamper error propagate rather than swallow it. */
export class IntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrityError";
  }
}

/** One origin's not-found answer. */
export interface ManifestNotFoundAttempt {
  url: string;
  status: 404 | 410;
}

/** The origin answered that the manifest does not exist (404 / 410) — a
 *  distinct type so a caller can tell "not published there" from a transport
 *  failure without reading the message. `url` and `status` are the first
 *  origin's answer; `attempts` lists every origin asked, in order (one for a
 *  single origin). */
export class ManifestNotFoundError extends Error {
  readonly attempts: readonly ManifestNotFoundAttempt[];

  constructor(
    message: string,
    readonly url: string,
    readonly status: 404 | 410,
    attempts?: readonly ManifestNotFoundAttempt[],
  ) {
    super(message);
    this.name = "ManifestNotFoundError";
    this.attempts = attempts ?? [{ url, status }];
  }
}

/** Why `verifiedFetch` got no manifest: the request reached no host (the fetch
 *  itself rejected), or the host answered with a non-2xx status other than
 *  404 / 410. Carried beside the error's own message, which it leaves as it was. */
export type ManifestFetchFailure = { reached: false } | { reached: true; status: number };

const FETCH_FAILURE = Symbol("telo.manifestFetchFailure");

function withFetchFailure(error: unknown, failure: ManifestFetchFailure): unknown {
  if (error === null || typeof error !== "object") return error;
  return Object.assign(error, { [FETCH_FAILURE]: failure });
}

/** The fetch failure `error` reports, when `verifiedFetch` raised it. */
export function manifestFetchFailureOf(error: unknown): ManifestFetchFailure | undefined {
  return (error as { [FETCH_FAILURE]?: ManifestFetchFailure } | undefined)?.[FETCH_FAILURE];
}

/** Split a trailing integrity fragment off a ref/URL. Returns the bare ref in
 *  `base` (safe to build fetch URLs and cache paths from) and the fragment in
 *  `integrity` (e.g. `sha256-<base64url>`), or `undefined` when absent. */
export function splitIntegrity(ref: string): { base: string; integrity?: string } {
  const match = ref.match(INTEGRITY_FRAGMENT);
  if (!match) return { base: ref };
  return { base: ref.slice(0, match.index), integrity: match[1] };
}

/** Attach an integrity hash to a ref as a `#<alg>-...` fragment. No-op when the
 *  hash is absent/non-string or the ref already carries a fragment (an
 *  author-authored pin is never overwritten). Inverse of `splitIntegrity`;
 *  used to fold the object form's `integrity:` sibling into the source string. */
export function foldIntegrity(source: string, integrity: unknown): string {
  return typeof integrity === "string" && !source.includes("#")
    ? `${source}#${integrity}`
    : source;
}

/** True for a value safe to WRITE into a manifest as an integrity pin.
 *
 *  A pin arriving from outside the file — the hub's version index, a registry
 *  response — is untrusted text before it is untrusted *content*: a value
 *  carrying a quote, a `#`, or a newline corrupts the YAML it is spliced into,
 *  which no later install-time verification can catch because the manifest no
 *  longer parses. A wrong-but-well-formed hash is the case install *does*
 *  catch; this is the case it cannot. Callers writing a pin they did not
 *  compute check here first and fall back to writing none. */
export function isCanonicalIntegrity(value: unknown): value is string {
  return typeof value === "string" && CANONICAL_INTEGRITY.test(value);
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Normalize an encoded digest to unpadded base64url so a standard-base64 or
 *  padded input still compares equal to our canonical form. */
function normalizeDigest(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "=") end--;
  return value.slice(0, end).replace(/\+/g, "-").replace(/\//g, "_");
}

/** SHA-256 of `bytes` as unpadded base64url — the canonical inline-hash form. */
export async function sha256Base64Url(bytes: Uint8Array): Promise<string> {
  // Copy into a plain ArrayBuffer: a Uint8Array may be backed by a
  // SharedArrayBuffer, which `crypto.subtle.digest` does not accept.
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return toBase64Url(new Uint8Array(digest));
}

/** Hash `bytes` and compare against `integrity` (`<alg>-<digest>`). Throws a
 *  terminal error on mismatch or an unsupported algorithm. `describe` names the
 *  artifact in the error (e.g. the module ref) so the failure is actionable. */
export async function verifyIntegrity(
  bytes: Uint8Array,
  integrity: string,
  describe: string,
): Promise<void> {
  const dash = integrity.indexOf("-");
  const algorithm = dash > 0 ? integrity.slice(0, dash) : "";
  const expected = dash > 0 ? integrity.slice(dash + 1) : "";
  if (algorithm !== "sha256") {
    throw new IntegrityError(
      `Unsupported integrity algorithm '${algorithm || integrity}' for ${describe}. ` +
        `Only sha256 is supported (sha256-<base64url>).`,
    );
  }
  const actual = await sha256Base64Url(bytes);
  if (actual !== normalizeDigest(expected)) {
    throw new IntegrityError(
      `Integrity check failed for ${describe}: expected sha256-${normalizeDigest(expected)}, ` +
        `got sha256-${actual}. The fetched bytes do not match the recorded hash — ` +
        `the module may have been tampered with or republished.`,
    );
  }
}

/** Object-storage backends (Cloudflare R2, S3) surface auth and permission
 *  failures as a **200 with an XML error body**. Caught here rather than left to
 *  the loader, which would parse the XML as YAML and report a downstream
 *  `UNDEFINED_KIND` — naming the manifest's contents as the problem instead of
 *  the origin that refused to serve it. Returns the failure detail, or `null`
 *  when the body is not an XML error document. */
function objectStorageError(text: string): string | null {
  const head = text.trimStart();
  if (!head.startsWith("<?xml") && !head.startsWith("<Error")) return null;
  const code = text.match(/<Code>([^<]+)<\/Code>/);
  const message = text.match(/<Message>([^<]+)<\/Message>/);
  return code && message ? `${code[1]}: ${message[1]}` : text.slice(0, 200);
}

/** The global `fetch`, read at each call: a browser refuses it called as a method. */
export const globalFetch: typeof fetch = (...request) => fetch(...request);

/** The single verified network read for remote manifests: fetch `fetchUrl`,
 *  verify the raw bytes against `integrity` (when pinned), and return both the
 *  bytes and their text (`manifestTextOf`). The one choke point every network `ManifestSource`
 *  routes through, so verification cannot drift between them — which is also why
 *  the object-storage non-manifest check lives here rather than in each source.
 *  `describe` names the artifact in error messages; `fetchImpl` sends the
 *  request, the global `fetch` when absent. */
export async function verifiedFetch(
  fetchUrl: string,
  integrity: string | undefined,
  describe: string,
  fetchImpl: typeof fetch = globalFetch,
): Promise<{ bytes: Uint8Array; text: string }> {
  // Parsed before the request: a URL its parser refuses asked no host, so it is
  // no fetch failure.
  if (!URL.canParse(fetchUrl)) {
    throw new Error(`Cannot fetch manifest ${describe}: '${fetchUrl}' is not a well-formed URL.`);
  }
  let response: Response;
  try {
    response = await fetchImpl(fetchUrl);
  } catch (error) {
    throw withFetchFailure(error, { reached: false });
  }
  if (!response.ok) {
    const message = `Failed to fetch manifest ${describe}: ${response.status} ${response.statusText} (${fetchUrl})`;
    if (response.status === 404 || response.status === 410) {
      throw new ManifestNotFoundError(message, fetchUrl, response.status);
    }
    throw withFetchFailure(new Error(message), { reached: true, status: response.status });
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  // Before the integrity check: a bucket's error page hashes to something, and
  // reporting a pin mismatch would name the wrong cause just as the loader does.
  // Decoded leniently: the page is only looked at, never handed on.
  const storageError = objectStorageError(new TextDecoder().decode(bytes));
  if (storageError) {
    throw new Error(
      `The origin returned a non-manifest response for ${describe} ` +
        `(URL: ${fetchUrl}): ${storageError}`,
    );
  }
  if (integrity) await verifyIntegrity(bytes, integrity, describe);
  return { bytes, text: manifestTextOf(bytes, fetchUrl) };
}
