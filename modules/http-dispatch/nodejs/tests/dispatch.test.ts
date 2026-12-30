import { createCancellationSource, ManualClock } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { dispatchCatches, dispatchReturns } from "../src/dispatch.js";
import type { ModuleLikeContext, ValidateSchema } from "../src/dispatch.js";
import type { ResponseSink } from "../src/sink.js";
import type { CatchEntry, ReturnEntry } from "../src/schema.js";
import * as HostCookieController from "../src/host-cookie-controller.js";
import * as UnprefixedCookieController from "../src/unprefixed-cookie-controller.js";

/** Minimal `ModuleLikeContext` that evaluates CEL-like templates:
 *  - `$path.to.value` looks up the context (returns raw value)
 *  - `?path.to.value` looks up the context and coerces to a boolean (truthy)
 *  - nested objects/arrays are recursed
 *  Sufficient for dispatcher-shape tests — full CEL is exercised via
 *  http-server's YAML test suite. The dispatcher's `matchEntry` requires
 *  `when:` to evaluate to strict `=== true`, mirroring real CEL boolean
 *  predicates. */
function makeModuleContext(): ModuleLikeContext {
  const lookup = (path: string, ctx: Record<string, unknown>): unknown => {
    const parts = path.split(".");
    let cur: any = ctx;
    for (const p of parts) {
      if (cur == null) return undefined;
      cur = cur[p];
    }
    return cur;
  };
  const expand = (v: unknown, ctx: Record<string, unknown>): unknown => {
    if (typeof v === "string") {
      if (v.startsWith("$")) return lookup(v.slice(1), ctx);
      if (v.startsWith("?")) return !!lookup(v.slice(1), ctx);
    }
    if (Array.isArray(v)) return v.map((x) => expand(x, ctx));
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) out[k] = expand(val, ctx);
      return out;
    }
    return v;
  };
  return { expandWith: expand };
}

interface CapturedResponse {
  status: number;
  headers: Record<string, string | readonly string[]>;
  body: Uint8Array;
  isStream: boolean;
}

interface SinkHandle {
  sink: ResponseSink;
  result: Promise<CapturedResponse>;
}

function makeInMemorySink(): SinkHandle {
  let status = 200;
  const headers: Record<string, string | readonly string[]> = {};
  const chunks: Uint8Array[] = [];
  let sent = false;
  let isStream = false;
  let resolveResult!: (v: CapturedResponse) => void;
  const result = new Promise<CapturedResponse>((res) => (resolveResult = res));

  function commit(): Uint8Array {
    let total = 0;
    for (const c of chunks) total += c.byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }

  const sink: ResponseSink = {
    setStatus(code) {
      if (sent) throw new Error("setStatus after send");
      status = code;
    },
    setHeader(name, value) {
      if (sent) throw new Error("setHeader after send");
      headers[name.toLowerCase()] = value;
    },
    async send(body) {
      if (sent) throw new Error("double send");
      sent = true;
      if (body !== undefined) {
        chunks.push(new TextEncoder().encode(JSON.stringify(body)));
      }
      resolveResult({ status, headers, body: commit(), isStream });
    },
    async stream(iter) {
      if (sent) throw new Error("stream after send");
      sent = true;
      isStream = true;
      try {
        for await (const chunk of iter) chunks.push(chunk);
      } finally {
        resolveResult({ status, headers, body: commit(), isStream });
      }
    },
  };

  return { sink, result };
}

const noopValidate: ValidateSchema = () => {};

/** A request's context and the reports made to it. */
function requestTrace() {
  const cancellation = createCancellationSource(new ManualClock(0));
  const reported: Array<{ error: unknown; options: { unclaimed?: boolean } | undefined }> = [];
  return {
    cancellation,
    reported,
    context: cancellation.context,
    reject: (error: unknown, options?: { unclaimed?: boolean }) => void reported.push({ error, options }),
  };
}

describe("dispatchReturns", () => {
  it("renders a 204-style empty response when entry has no content", async () => {
    const returns: ReturnEntry[] = [{ status: 204 }];
    const { sink, result } = makeInMemorySink();
    await dispatchReturns(
      returns,
      undefined,
      {},
      undefined,
      makeModuleContext(),
      noopValidate,
      sink, requestTrace(),
    );
    const captured = await result;
    expect(captured.status).toBe(204);
    expect(captured.body.byteLength).toBe(0);
  });

  it("writes an entry's cookies as its Set-Cookie lines, in written order", async () => {
    const session = await HostCookieController.create({ name: "session" });
    const theme = await UnprefixedCookieController.create({ name: "theme", httpOnly: false });
    const returns = [
      {
        status: 204,
        cookies: [
          { cookie: session, value: "abc" },
          { cookie: theme, value: "$result.theme", maxAge: "3600s" },
          { cookie: session, maxAge: "0s" },
        ],
      },
    ] as unknown as ReturnEntry[];
    const { sink, result } = makeInMemorySink();
    await dispatchReturns(returns, { theme: "dark" }, {}, undefined, makeModuleContext(), noopValidate, sink, requestTrace());
    const captured = await result;
    expect(captured.headers["set-cookie"]).toEqual([
      "__Host-session=abc; Path=/; Secure; HttpOnly; SameSite=Lax",
      "theme=dark; Path=/; Max-Age=3600; Secure; SameSite=Lax",
      "__Host-session=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=Lax",
    ]);
  });

  it("expands an entry's headers, cookies and body in one pass", async () => {
    const session = await HostCookieController.create({ name: "session" });
    const returns = [
      {
        status: 200,
        headers: { "X-Seen": "$result.seen" },
        cookies: [{ cookie: session, value: "$result.seen" }],
        content: { "application/json": { headers: { "X-Mime": "$result.seen" }, body: { seen: "$result.seen" } } },
      },
    ] as unknown as ReturnEntry[];
    const { expandWith } = makeModuleContext();
    let expansions = 0;
    const counting: ModuleLikeContext = {
      expandWith: (value, ctx) => {
        expansions++;
        return expandWith(value, ctx);
      },
    };
    const { sink, result } = makeInMemorySink();
    await dispatchReturns(returns, { seen: "t" }, {}, undefined, counting, noopValidate, sink, requestTrace());
    const captured = await result;
    expect(expansions).toBe(1);
    expect(captured.headers["x-seen"]).toBe("t");
    expect(captured.headers["x-mime"]).toBe("t");
    expect(JSON.parse(new TextDecoder().decode(captured.body))).toEqual({ seen: "t" });
  });

  it("writes no Expires or Max-Age for a null expiry, a browser-session cookie", async () => {
    const session = await HostCookieController.create({ name: "session" });
    const returns = [
      { status: 204, cookies: [{ cookie: session, value: "abc", expires: null }] },
    ] as unknown as ReturnEntry[];
    const { sink, result } = makeInMemorySink();
    await dispatchReturns(returns, {}, {}, undefined, makeModuleContext(), noopValidate, sink, requestTrace());
    expect((await result).headers["set-cookie"]).toEqual(["__Host-session=abc; Path=/; Secure; HttpOnly; SameSite=Lax"]);
  });

  it("renders a buffered body and sets Content-Type from the matched mime", async () => {
    const returns: ReturnEntry[] = [
      {
        status: 200,
        content: { "application/json": { body: "$result" } },
      },
    ];
    const { sink, result } = makeInMemorySink();
    await dispatchReturns(
      returns,
      { ok: true },
      {},
      undefined,
      makeModuleContext(),
      noopValidate,
      sink, requestTrace(),
    );
    const captured = await result;
    expect(captured.status).toBe(200);
    expect(captured.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(new TextDecoder().decode(captured.body))).toEqual({ ok: true });
  });

  it("renders a 406 problem when no content[mime] matches Accept", async () => {
    const returns: ReturnEntry[] = [
      { status: 200, content: { "text/html": { body: "<p>hi</p>" } } },
    ];
    const { sink, result } = makeInMemorySink();
    await dispatchReturns(
      returns,
      {},
      {},
      "application/json",
      makeModuleContext(),
      noopValidate,
      sink, requestTrace(),
    );
    const captured = await result;
    expect(captured.status).toBe(406);
    expect(captured.headers["content-type"]).toBe("application/problem+json");
    expect(JSON.parse(new TextDecoder().decode(captured.body))).toEqual({
      type: "about:blank",
      title: "Not Acceptable",
      status: 406,
      code: "ERR_NOT_ACCEPTABLE",
      data: { available: ["text/html"] },
    });
  });

  it("picks the first entry whose `when:` evaluates truthy", async () => {
    const returns: ReturnEntry[] = [
      { status: 404, when: "?missing", content: { "application/json": { body: { route: "fallback" } } } },
      { status: 200, content: { "application/json": { body: "$result" } } },
    ];
    const { sink, result } = makeInMemorySink();
    await dispatchReturns(
      returns,
      { ok: true },
      {},
      undefined,
      makeModuleContext(),
      noopValidate,
      sink, requestTrace(),
    );
    const captured = await result;
    expect(captured.status).toBe(200);
    expect(JSON.parse(new TextDecoder().decode(captured.body))).toEqual({ ok: true });
  });

  it("treats `when: false` as a non-matching predicate, not as the catch-all", async () => {
    // Regression: a truthiness check on `entry.when` would record this entry
    // as the fallback (because `!false` is true) and then return it when
    // nothing matched, even though its `when:` explicitly says "do not fire".
    // matchEntry must distinguish absence (`undefined`) from a literal false.
    const returns: ReturnEntry[] = [
      {
        status: 418,
        when: false as unknown as string,
        content: { "application/json": { body: { teapot: true } } },
      },
      { status: 200, content: { "application/json": { body: "$result" } } },
    ];
    const { sink, result } = makeInMemorySink();
    await dispatchReturns(
      returns,
      { ok: true },
      {},
      undefined,
      makeModuleContext(),
      noopValidate,
      sink, requestTrace(),
    );
    const captured = await result;
    expect(captured.status).toBe(200);
    expect(JSON.parse(new TextDecoder().decode(captured.body))).toEqual({ ok: true });
  });

  it("honors q=0 on a more specific Accept media range over a wildcard match", async () => {
    // RFC 9110 §12.5.1: `application/json;q=0, */*;q=1` excludes
    // application/json — the exact-match q=0 outranks the wildcard q=1.
    // A naive "max q across matches" would still pick application/json
    // via the wildcard and serve a representation the client said it didn't
    // want.
    const returns: ReturnEntry[] = [
      {
        status: 200,
        content: {
          "application/json": { body: { kind: "json" } },
          "text/plain": { body: "plain" },
        },
      },
    ];
    const { sink, result } = makeInMemorySink();
    await dispatchReturns(
      returns,
      {},
      {},
      "application/json;q=0, */*;q=1",
      makeModuleContext(),
      noopValidate,
      sink, requestTrace(),
    );
    const captured = await result;
    expect(captured.status).toBe(200);
    expect(captured.headers["content-type"]).toBe("text/plain");
  });

  it("streams encoded bytes via sink.stream and calls the streamError hook on iterator failure", async () => {
    const failure = new Error("encoder pipeline burst");
    const encoder = {
      async invoke(_input: { input: AsyncIterable<unknown> }) {
        async function* gen(): AsyncIterable<Uint8Array> {
          yield new TextEncoder().encode("part-1\n");
          throw failure;
        }
        return { output: gen() };
      },
    };
    const returns: ReturnEntry[] = [
      {
        status: 200,
        mode: "stream",
        content: {
          "text/event-stream": { encoder: encoder as any },
        },
      },
    ];
    const observed: Array<{ err: unknown; ctx: { status: number; mime: string } }> = [];
    const { sink, result } = makeInMemorySink();
    async function* upstream(): AsyncIterable<string> {
      yield "row-1";
    }
    await dispatchReturns(
      returns,
      { output: upstream() },
      {},
      undefined,
      makeModuleContext(),
      noopValidate,
      sink,
      requestTrace(),
      (err, ctx) => {
        observed.push({ err, ctx });
      },
    );
    const captured = await result;
    expect(captured.status).toBe(200);
    expect(captured.headers["content-type"]).toBe("text/event-stream");
    expect(captured.isStream).toBe(true);
    expect(new TextDecoder().decode(captured.body)).toBe("part-1\n");
    expect(observed).toHaveLength(1);
    expect(observed[0]!.err).toBe(failure);
    expect(observed[0]!.ctx).toEqual({ status: 200, mime: "text/event-stream" });
  });

  /** An encoder that ends its reply cleanly, with a frame of its own, when its input throws. */
  const framing = {
    async invoke({ input }: { input: AsyncIterable<string> }) {
      async function* encode(): AsyncIterable<Uint8Array> {
        try {
          for await (const item of input) yield new TextEncoder().encode(item);
        } catch {
          yield new TextEncoder().encode("error-frame");
        }
      }
      return { output: encode() };
    },
  };

  async function streamed(failure: Error, cancelled: boolean) {
    const request = requestTrace();
    async function* upstream(): AsyncIterable<string> {
      yield "row";
      if (cancelled) request.cancellation.cancel("client-disconnect");
      throw failure;
    }
    const { sink, result } = makeInMemorySink();
    await dispatchReturns(
      [{ status: 200, mode: "stream", content: { "text/plain": { encoder: framing as any } } }],
      { output: upstream() },
      {},
      undefined,
      makeModuleContext(),
      noopValidate,
      sink,
      request,
    );
    return { body: new TextDecoder().decode((await result).body), reported: request.reported };
  }

  it("reports a handler stream's failure as unclaimed, though the encoder ends the reply cleanly", async () => {
    const failure = new Error("upstream dropped");
    expect(await streamed(failure, false)).toEqual({
      body: "rowerror-frame",
      reported: [{ error: failure, options: { unclaimed: true } }],
    });
  });

  it("reports a source that fails when it is opened", async () => {
    const source = new ReadableStream<string>();
    source.getReader();
    const request = requestTrace();
    const { sink, result } = makeInMemorySink();
    await dispatchReturns(
      [{ status: 200, mode: "stream", content: { "text/plain": { encoder: framing as any } } }],
      { output: source },
      {},
      undefined,
      makeModuleContext(),
      noopValidate,
      sink,
      request,
    );
    await result;
    expect(request.reported).toEqual([{ error: expect.any(TypeError), options: { unclaimed: true } }]);
  });

  it("reports nothing once the request is cancelled", async () => {
    expect((await streamed(new Error("torn down"), true)).reported).toEqual([]);
  });
});

describe("dispatchCatches", () => {
  it("declines, writing nothing, when no entry matches", async () => {
    // The caller owns what an unmatched throw means — try the next rung of the
    // scope ladder, or render the last-resort envelope. Answering it here made
    // every outer rung unreachable, because nothing ever escaped the innermost.
    const { sink } = makeInMemorySink();
    const rendered = await dispatchCatches(
      undefined,
      { code: "Internal", message: "boom" },
      {},
      undefined,
      makeModuleContext(),
      noopValidate,
      sink,
    );
    expect(rendered).toBe(false);
  });

  it("reports that it rendered when an entry matches", async () => {
    const { sink } = makeInMemorySink();
    const rendered = await dispatchCatches(
      [{ status: 503, content: {} }],
      { code: "Internal", message: "boom" },
      {},
      undefined,
      makeModuleContext(),
      noopValidate,
      sink,
    );
    expect(rendered).toBe(true);
  });

  it("renders a matched catch with its content body", async () => {
    const catches: CatchEntry[] = [
      {
        status: 400,
        when: "?error.code",
        content: { "application/json": { body: { code: "$error.code" } } },
      },
    ];
    const { sink, result } = makeInMemorySink();
    await dispatchCatches(
      catches,
      { code: "Validation", message: "bad input" },
      {},
      undefined,
      makeModuleContext(),
      noopValidate,
      sink,
    );
    const captured = await result;
    expect(captured.status).toBe(400);
    expect(JSON.parse(new TextDecoder().decode(captured.body))).toEqual({ code: "Validation" });
  });

  const notFound = {
    code: "ORDER_NOT_FOUND",
    message: "order 42 is not in the table",
    data: { id: "42" },
    displayMessage: { text: "Order {$id} does not exist.", context: null, lang: "en", computed: false },
  };

  it("renders an entry with no body as its default problem, whatever Accept says", async () => {
    const catches: CatchEntry[] = [{ status: 404, content: { "application/problem+json": {} } }];
    const { sink, result } = makeInMemorySink();
    await dispatchCatches(catches, notFound, {}, "text/html", makeModuleContext(), noopValidate, sink);
    const captured = await result;
    expect(captured.status).toBe(404);
    expect(captured.headers["content-type"]).toBe("application/problem+json");
    expect(JSON.parse(new TextDecoder().decode(captured.body))).toEqual({
      type: "about:blank",
      title: "Not Found",
      status: 404,
      detail: "Order 42 does not exist.",
      code: "ORDER_NOT_FOUND",
      data: { id: "42" },
    });
  });

  it("binds the entry's own default problem in its when: and its body", async () => {
    const catches: CatchEntry[] = [
      { status: 410, when: "?problem.missing", content: { "application/json": { body: "$problem" } } },
      { status: 404, when: "?problem.detail", content: { "application/json": { body: { message: "$problem.detail" } } } },
    ];
    const { sink, result } = makeInMemorySink();
    await dispatchCatches(catches, notFound, {}, undefined, makeModuleContext(), noopValidate, sink);
    const captured = await result;
    expect(captured.status).toBe(404);
    expect(JSON.parse(new TextDecoder().decode(captured.body))).toEqual({ message: "Order 42 does not exist." });
  });
});
