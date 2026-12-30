import { InvokeError, type InvokeContext, type ResourceInstance } from "@telorun/sdk";
import { setCookieLine, type CookieAttributes } from "./cookie.js";
import { PROBLEM_MEDIA_TYPE, problemDetails, type CodedFailure, type ProblemDetails } from "./problem-details.js";
import type { CatchEntry, ContentEntry, CookieEntry, ReturnEntry } from "./schema.js";
import type { RequestTrace } from "./request-scope.js";
import { watchedReply } from "./reply-watch.js";
import type { ResponseSink, StreamErrorHook } from "./sink.js";

/** Subset of `ModuleContext` the dispatcher uses — kept narrow so the
 *  dispatcher does not pull the kernel/SDK module-context type, and to keep
 *  the package's surface easy to mock in tests. */
export type ModuleLikeContext = {
  expandWith: (v: unknown, ctx: Record<string, unknown>) => unknown;
};

export type ValidateSchema = (value: unknown, schema: unknown) => void;

/** Pick the first entry whose `when:` evaluates strictly to `true`, falling
 *  back to the first entry whose `when:` is omitted (the list's catch-all).
 *
 *  Absence is checked with `=== undefined`, not truthiness: the manifest
 *  schema declares `when` as a boolean, so after CEL compilation the value is
 *  either a CompiledValue (for `${{ ... }}`) or a literal boolean (for
 *  `when: true` / `when: false`). A truthiness check would mis-classify the
 *  literal `false` case as "no when field" and let it become the fallback —
 *  see modules/mcp-server/nodejs/src/outcome.ts for the same precaution. */
function matchEntry<T extends { when?: unknown }>(
  entries: T[],
  celCtxOf: (entry: T) => Record<string, unknown>,
  moduleContext: ModuleLikeContext,
): T | undefined {
  let fallback: T | undefined;
  for (const entry of entries) {
    if (entry.when === undefined) {
      fallback ??= entry;
      continue;
    }
    if (moduleContext.expandWith(entry.when, celCtxOf(entry)) === true) return entry;
  }
  return fallback;
}

/** Parse an `Accept` header into an array of `{type, q}` entries. Missing or
 *  empty headers default to `*\/*; q=1`. */
function parseAccept(header: string | undefined): Array<{ type: string; q: number }> {
  if (!header || !header.trim()) return [{ type: "*/*", q: 1 }];
  return header.split(",").map((part) => {
    const [mediaType, ...params] = part.trim().split(";").map((s) => s.trim());
    let q = 1;
    for (const p of params) {
      if (p.toLowerCase().startsWith("q=")) {
        const parsed = parseFloat(p.slice(2));
        if (!Number.isNaN(parsed)) q = parsed;
      }
    }
    return { type: (mediaType ?? "").toLowerCase(), q };
  });
}

/** Returns the q-value an `Accept` header assigns to `mime` per RFC 9110
 *  §12.5.1 — most specific media range wins, ties on specificity broken by
 *  highest q. Returns `undefined` when no range matches at all OR when the
 *  most specific match has q=0 (explicit exclusion).
 *
 *  Specificity ranks: 2 = exact `type/subtype`, 1 = type-wildcard `type/*`,
 *  0 = full wildcard `*\/*`. This keeps `Accept: application/json;q=0, *\/*;q=1`
 *  from accidentally matching `application/json` via the wildcard — the
 *  client's exact-match exclusion is honored over the catch-all. */
function matchAcceptForMime(
  mime: string,
  accepts: ReadonlyArray<{ type: string; q: number }>,
): number | undefined {
  const lc = mime.toLowerCase();
  const top = lc.split(";")[0]!;
  const slash = top.indexOf("/");
  const major = slash === -1 ? top : top.slice(0, slash);
  let bestSpecificity = -1;
  let bestQ = -1;
  for (const a of accepts) {
    let specificity: number;
    if (a.type === top) specificity = 2;
    else if (a.type === `${major}/*`) specificity = 1;
    else if (a.type === "*/*") specificity = 0;
    else continue;
    if (specificity > bestSpecificity || (specificity === bestSpecificity && a.q > bestQ)) {
      bestSpecificity = specificity;
      bestQ = a.q;
    }
  }
  if (bestSpecificity === -1 || bestQ <= 0) return undefined;
  return bestQ;
}

/** Pick the best content[mime] key per RFC 9110 §12.5.1 — highest q-value wins,
 *  declaration order breaks ties, q=0 excludes. Returns `undefined` when no
 *  available key matches the Accept header at any positive q-value. */
function negotiateContent(
  contentKeys: string[],
  acceptHeader: string | undefined,
): string | undefined {
  if (contentKeys.length === 0) return undefined;
  if (contentKeys.length === 1) {
    const accepts = parseAccept(acceptHeader);
    const q = matchAcceptForMime(contentKeys[0]!, accepts);
    return q === undefined ? undefined : contentKeys[0];
  }
  const accepts = parseAccept(acceptHeader);
  let best: { mime: string; q: number; index: number } | undefined;
  for (let i = 0; i < contentKeys.length; i++) {
    const mime = contentKeys[i]!;
    const q = matchAcceptForMime(mime, accepts);
    if (q === undefined) continue;
    if (!best || q > best.q || (q === best.q && i < best.index)) {
      best = { mime, q, index: i };
    }
  }
  return best?.mime;
}

/**
 * A header value on the wire is text.
 *
 * A number is rendered, because an author writing `Retry-After: !cel "…"` over an
 * integer means the integer. Anything else is refused HERE, naming the header,
 * the status it was being sent with and what CEL actually produced — handing it
 * to Node instead fails somewhere inside the server with a message naming none
 * of the three.
 */
function headerText(name: string, value: unknown, status: number): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  throw new InvokeError(
    "ERR_HEADER_VALUE_INVALID",
    `Http response header '${name}' on the ${status} entry evaluated to ` +
      `${value === null ? "null" : typeof value}, and a header value must be text. ` +
      `Render it — \`string(…)\` — or send it in the body.`,
    { header: name, status },
  );
}

interface ResponseMapping {
  headers: Record<string, unknown>[];
  cookies: Record<string, unknown>[];
  body?: unknown;
}

/** One mapping per written entry, so the expansion walker is compiled once, not per response. */
const MAPPINGS = new WeakMap<object, WeakMap<object, ResponseMapping>>();
const NO_CONTENT = {};

function mappingOf(
  entry: { headers?: Record<string, unknown>; cookies?: CookieEntry[] },
  contentEntry: ContentEntry | undefined,
  withBody: boolean,
): ResponseMapping {
  let byContent = MAPPINGS.get(entry);
  if (!byContent) MAPPINGS.set(entry, (byContent = new WeakMap()));
  const key = contentEntry ?? NO_CONTENT;
  let mapping = byContent.get(key);
  if (!mapping) {
    mapping = {
      headers: [entry.headers, contentEntry?.headers].filter((h): h is Record<string, unknown> => !!h),
      cookies: (entry.cookies ?? []).map((cookie) => {
        const written: Record<string, unknown> = {};
        for (const field of COOKIE_WRITE_FIELDS) if (cookie[field] !== undefined) written[field] = cookie[field];
        return written;
      }),
      ...(withBody && contentEntry?.body !== undefined ? { body: contentEntry.body } : {}),
    };
    byContent.set(key, mapping);
  }
  return mapping;
}

/** Headers, cookies and body of one response are ONE expansion pass, so they read one `clock.now`. */
function expandResponse(
  entry: { headers?: Record<string, unknown>; cookies?: CookieEntry[] },
  contentEntry: ContentEntry | undefined,
  withBody: boolean,
  celCtx: Record<string, unknown>,
  moduleContext: ModuleLikeContext,
): ResponseMapping {
  return moduleContext.expandWith(mappingOf(entry, contentEntry, withBody), celCtx) as ResponseMapping;
}

/** Apply entry-level + per-MIME headers, with per-MIME winning on conflict. */
function applyHeaders(headers: Record<string, unknown>[], sink: ResponseSink, status: number): void {
  for (const expanded of headers) {
    for (const [key, value] of Object.entries(expanded)) {
      sink.setHeader(key, headerText(key, value, status));
    }
  }
}

const COOKIE_WRITE_FIELDS = ["value", "maxAge", "expires"] as const;

/** Write an entry's cookies as the response's complete set of `Set-Cookie`
 *  lines, in written order. Each declaration is read through the attribute
 *  record it publishes; only value and lifetime are expanded per response. */
async function applyCookies(
  cookies: CookieEntry[] | undefined,
  writes: Record<string, unknown>[],
  sink: ResponseSink,
  status: number,
): Promise<void> {
  if (!cookies || cookies.length === 0) return;
  const lines: string[] = [];
  for (const [index, entry] of cookies.entries()) {
    const declaration = entry.cookie as unknown as { snapshot?: () => unknown };
    if (typeof declaration?.snapshot !== "function") {
      throw new Error(
        `Cookie ref on the ${status} entry is not a live cookie declaration — Phase 5 injection may have failed.`,
      );
    }
    const attributes = (await declaration.snapshot()) as CookieAttributes;
    lines.push(setCookieLine(attributes, writes[index] as { value?: unknown; maxAge?: unknown; expires?: unknown }));
  }
  sink.setHeader("Set-Cookie", lines);
}

export async function dispatchReturns(
  returns: ReturnEntry[],
  result: unknown,
  requestContext: Record<string, unknown>,
  acceptHeader: string | undefined,
  moduleContext: ModuleLikeContext,
  validateSchema: ValidateSchema,
  sink: ResponseSink,
  request: Pick<RequestTrace, "context" | "reject">,
  streamError?: StreamErrorHook,
): Promise<void> {
  const celCtx = { result, ...requestContext };
  const entry = matchEntry(returns, () => celCtx, moduleContext);

  if (!entry) {
    // Unreachable when the analyzer has run — every route's returns: list must
    // cover its handler's return values (explicit when: or catch-all). Hitting
    // this at runtime means something bypassed analysis; surface it loudly
    // rather than quietly render a 500.
    throw new Error(
      "No matching returns entry for handler result — the route's returns: list must cover every return value (add a catch-all entry or widen a when: clause)",
    );
  }

  // Status codes with no body (204, 304, etc.) — entry has no `content:` map.
  if (!entry.content || Object.keys(entry.content).length === 0) {
    sink.setStatus(entry.status);
    const mapped = expandResponse(entry, undefined, false, celCtx, moduleContext);
    applyHeaders(mapped.headers, sink, entry.status);
    await applyCookies(entry.cookies, mapped.cookies, sink, entry.status);
    await sink.send();
    return;
  }

  const contentKeys = Object.keys(entry.content);
  const matchedMime = negotiateContent(contentKeys, acceptHeader);

  if (!matchedMime) {
    // No Accept-header match at any positive q-value — RFC 9110 §15.5.7.
    sink.setStatus(406);
    sink.setHeader("Content-Type", PROBLEM_MEDIA_TYPE);
    await sink.send(problemDetails(406, { code: ERR_NOT_ACCEPTABLE, data: { available: contentKeys } }));
    return;
  }

  const contentEntry = entry.content[matchedMime]!;

  sink.setStatus(entry.status);
  sink.setHeader("Content-Type", matchedMime);
  const mapped = expandResponse(entry, contentEntry, entry.mode !== "stream", celCtx, moduleContext);
  applyHeaders(mapped.headers, sink, entry.status);
  await applyCookies(entry.cookies, mapped.cookies, sink, entry.status);

  if (entry.mode === "stream") {
    await dispatchStream(entry.status, matchedMime, contentEntry, result, sink, request, streamError);
    return;
  }

  // Buffer mode (default).
  if (contentEntry.body !== undefined) {
    const mappedBody = mapped.body;
    if (contentEntry.schema) validateSchema(mappedBody, contentEntry.schema);
    await sink.send(mappedBody);
    return;
  }

  // No explicit body — fall through to sending the handler's result as-is.
  // Preserves the legacy "send(result)" shorthand for routes whose handler
  // already returns the right shape.
  if (contentEntry.schema) validateSchema(result, contentEntry.schema);
  await sink.send(result);
}

async function dispatchStream(
  status: number,
  matchedMime: string,
  contentEntry: ContentEntry,
  result: unknown,
  sink: ResponseSink,
  request: Pick<RequestTrace, "context" | "reject">,
  streamError: StreamErrorHook | undefined,
): Promise<void> {
  if (!contentEntry.encoder) {
    throw new Error(
      `Stream-mode return for status ${status} content[${matchedMime}] is missing an encoder.`,
    );
  }
  const encoderInstance = contentEntry.encoder as unknown as ResourceInstance;
  if (typeof (encoderInstance as { invoke?: unknown }).invoke !== "function") {
    throw new Error(
      `Encoder ref for status ${status} content[${matchedMime}] is not a live Invocable — Phase 5 injection may have failed.`,
    );
  }
  const handlerOutput = (result as { output?: AsyncIterable<unknown> } | null | undefined)?.output;
  if (!handlerOutput || typeof (handlerOutput as any)[Symbol.asyncIterator] !== "function") {
    throw new Error(
      `Stream-mode handler did not return { output: AsyncIterable<...> } for status ${status} content[${matchedMime}]; got ${typeof handlerOutput}.`,
    );
  }
  const reply = watchedReply(request, streamError && ((err) => streamError(err, { status, mime: matchedMime })));
  const encoded = await (encoderInstance as unknown as {
    invoke: (
      i: { input: AsyncIterable<unknown> },
      context: InvokeContext,
    ) => Promise<{ output: AsyncIterable<Uint8Array> }>;
  }).invoke({ input: reply.watch(handlerOutput) }, request.context);
  if (!encoded || typeof (encoded.output as any)?.[Symbol.asyncIterator] !== "function") {
    throw new Error(
      `Encoder for status ${status} content[${matchedMime}] did not return { output: AsyncIterable<Uint8Array> }.`,
    );
  }

  try {
    await sink.stream(reply.watch(encoded.output, bytesOnly));
  } catch (err) {
    // The headers are out, so the failure is reported rather than rendered.
    await reply.report(err);
  }
}

/** Refuses a chunk no transport can write, where it is pulled rather than where it is written. */
function bytesOnly(chunk: unknown): void {
  if (!(chunk instanceof Uint8Array) && typeof chunk !== "string") {
    throw new TypeError(
      `The reply stream yielded ${chunk === null ? "null" : typeof chunk}; an encoder's output holds bytes`,
    );
  }
}

/** The code a `returns:` entry is refused with when no representation it declares
 *  matches the request's `Accept` header. */
export const ERR_NOT_ACCEPTABLE = "ERR_NOT_ACCEPTABLE";

/** A caught failure as `dispatchCatches` receives it. `message` is the developer's:
 *  `error.message` reads it, and no response carries it. `error.displayMessage`
 *  reads the display message's record, null when there is none. */
export interface CaughtFailure extends CodedFailure {
  readonly message: string;
}

/** A problem as CEL reads it: its status an integer, and `title`, `detail` and
 *  `data` null where the wire body omits them. */
function problemBinding(problem: ProblemDetails): Record<string, unknown> {
  return {
    ...problem,
    title: problem.title ?? null,
    status: BigInt(problem.status),
    detail: problem.detail ?? null,
    data: problem.data ?? null,
  };
}

/** Render an InvokeError through a `catches:` list, reporting whether any entry
 *  matched. Plain (non-InvokeError) throws never reach this function — the
 *  caller re-throws them to its transport.
 *
 *  **It never invents a response.** A catch list is one rung of a scope ladder —
 *  a route's, its router's, its server's — so what an unmatched throw means is
 *  the CALLER's to decide: try the next rung, or render the last-resort problem
 *  because there is no next rung.
 *
 *  Every entry's CEL — its `when:` included — reads `error` and `problem`, the
 *  default problem that entry renders: its status, the failure's code, data and
 *  display message. An entry with no `body:` renders that problem as
 *  `application/problem+json`, whichever of its content keys was selected. **An error is never refused for `Accept`**: an
 *  entry whose content keys match nothing in it renders its first key.
 *
 *  Catches are buffer-mode only by design: by the time a catch fires the
 *  response is committed pre-stream and there's no upstream iterable to feed
 *  an encoder. */
export async function dispatchCatches(
  catches: CatchEntry[] | undefined,
  error: CaughtFailure,
  requestContext: Record<string, unknown>,
  acceptHeader: string | undefined,
  moduleContext: ModuleLikeContext,
  validateSchema: ValidateSchema,
  sink: ResponseSink,
): Promise<boolean> {
  if (!catches) return false;
  const caught = {
    code: error.code,
    message: error.message,
    data: error.data,
    displayMessage: error.displayMessage ?? null,
  };
  const problems = new Map<number, ProblemDetails>();
  const problemOf = (entry: CatchEntry): ProblemDetails => {
    const status = Number(entry.status);
    let problem = problems.get(status);
    if (!problem) {
      problem = problemDetails(status, error);
      problems.set(status, problem);
    }
    return problem;
  };
  const celCtxOf = (entry: CatchEntry) => ({
    error: caught,
    problem: problemBinding(problemOf(entry)),
    ...requestContext,
  });
  const entry = matchEntry(catches, celCtxOf, moduleContext);

  if (!entry) return false;
  const celCtx = celCtxOf(entry);

  if (!entry.content || Object.keys(entry.content).length === 0) {
    sink.setStatus(entry.status);
    const mapped = expandResponse(entry, undefined, false, celCtx, moduleContext);
    applyHeaders(mapped.headers, sink, entry.status);
    await applyCookies(entry.cookies, mapped.cookies, sink, entry.status);
    await sink.send();
    return true;
  }

  const contentKeys = Object.keys(entry.content);
  const matchedMime = negotiateContent(contentKeys, acceptHeader) ?? contentKeys[0]!;
  const contentEntry = entry.content[matchedMime]!;
  sink.setStatus(entry.status);
  // The default problem is application/problem+json whatever key selected it:
  // the catches schema refuses a bodiless entry under any other key, but
  // statically only, so a dependency's entry still reaches here.
  sink.setHeader("Content-Type", contentEntry.body !== undefined ? matchedMime : PROBLEM_MEDIA_TYPE);
  const mapped = expandResponse(entry, contentEntry, true, celCtx, moduleContext);
  applyHeaders(mapped.headers, sink, entry.status);
  await applyCookies(entry.cookies, mapped.cookies, sink, entry.status);

  const body = contentEntry.body !== undefined ? mapped.body : problemOf(entry);
  if (contentEntry.schema) validateSchema(body, contentEntry.schema);
  await sink.send(body);
  return true;
}
