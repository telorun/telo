import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ServerResponse } from "node:http";
import { Readable } from "node:stream";

export const LIVE_RELOAD_EVENTS_PATH = "/_telo/live-reload/events";
export const LIVE_RELOAD_CLIENT_PATH = "/_telo/live-reload/client.js";

const KEEPALIVE_MS = 25_000;

/** The client script a page under a watch generation loads. It talks to its own server only. */
const CLIENT_SCRIPT = `(function () {
  var script = document.currentScript;
  var generation = script && script.getAttribute("data-generation");
  var MIN_INTERVAL = 2000;
  function connect() {
    var attempted = Date.now();
    var source = new EventSource(${JSON.stringify(LIVE_RELOAD_EVENTS_PATH)});
    source.addEventListener("hello", function (event) {
      var next;
      try { next = JSON.parse(event.data).generation; } catch (error) { return; }
      if (next === generation) return;
      var changed = new CustomEvent("telo:live-reload", { cancelable: true, detail: { generation: next } });
      if (window.dispatchEvent(changed)) { source.close(); location.reload(); }
      else generation = next;
    });
    source.onerror = function () {
      source.close();
      setTimeout(connect, Math.max(0, MIN_INTERVAL - (Date.now() - attempted)));
    };
  }
  connect();
})();
`;

function pathOf(url: string): string {
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}

function headerValue(value: unknown): string | undefined {
  if (Array.isArray(value)) return value.join(", ");
  return value === undefined || value === null ? undefined : String(value);
}

/**
 * Page live reload under a watch generation: the event stream, the client
 * script, and the script tag appended to the HTML a document navigation gets.
 * Exists only for a server built under `ctx.watchGeneration`.
 */
export class LiveReload {
  private tag = "";
  /** The tag each request met on arrival: a page is stamped with the generation of the handler that rendered it. */
  private readonly tags = new WeakMap<FastifyRequest, string>();
  private readonly open = new Set<{ response: ServerResponse; keepalive: NodeJS.Timeout }>();

  constructor(private generation: string) {
    this.setGeneration(generation);
  }

  private setGeneration(generation: string): void {
    this.generation = generation;
    this.tag = `<script src="${LIVE_RELOAD_CLIENT_PATH}" data-generation="${generation.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`)}" async></script>`;
  }

  /** The generation pages rendered from now on carry. */
  get current(): string {
    return this.generation;
  }

  private tagOf(request: FastifyRequest): string {
    return this.tags.get(request) ?? this.tag;
  }

  /** Pages rendered from now on carry `generation`, and every open stream hears it as a new `hello`. */
  announce(generation: string): void {
    this.setGeneration(generation);
    const hello = `event: hello\ndata: ${JSON.stringify({ generation })}\n\n`;
    for (const entry of this.open) entry.response.write(hello);
  }

  /** Answers the two paths before any route, mount or access check, and ends open streams at close. */
  install(app: FastifyInstance): void {
    (app as unknown as { decorate(name: string, value: unknown): void }).decorate("teloLiveReload", this);
    app.addHook("onRequest", async (request, reply) => {
      this.tags.set(request, this.tag);
      const path = pathOf(request.url);
      if (path !== LIVE_RELOAD_EVENTS_PATH && path !== LIVE_RELOAD_CLIENT_PATH) return;
      if (request.method !== "GET") {
        return reply.code(405).header("Allow", "GET").header("Cache-Control", "no-store").send();
      }
      if (path === LIVE_RELOAD_CLIENT_PATH) {
        return reply
          .code(200)
          .header("Content-Type", "text/javascript; charset=utf-8")
          .header("Cache-Control", "no-store")
          .send(CLIENT_SCRIPT);
      }
      this.stream(reply);
      return reply;
    });
    app.addHook("onSend", async (request, reply, payload) => this.onSend(request, reply, payload) as never);
    app.addHook("preClose", async () => {
      for (const entry of [...this.open]) this.end(entry);
    });
  }

  private stream(reply: FastifyReply): void {
    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    response.write(`event: hello\ndata: ${JSON.stringify({ generation: this.generation })}\n\n`);
    // Real time: a keepalive answers an intermediary's idle timeout, which runs on real time.
    const entry = {
      response,
      keepalive: setInterval(() => response.write(": keepalive\n\n"), KEEPALIVE_MS),
    };
    this.open.add(entry);
    response.once("close", () => this.end(entry));
  }

  private end(entry: { response: ServerResponse; keepalive: NodeJS.Timeout }): void {
    clearInterval(entry.keepalive);
    this.open.delete(entry);
    if (!entry.response.writableEnded) entry.response.end();
  }

  /** Whether this response gets the tag: HTML, not encoded, asked for as a page. */
  injects(request: FastifyRequest, reply: FastifyReply, status: number = reply.statusCode): boolean {
    const type = headerValue(reply.getHeader("content-type"));
    if (type === undefined || !/^\s*text\/html\s*(;|$)/i.test(type)) return false;
    if (headerValue(reply.getHeader("content-encoding")) !== undefined) return false;
    if (status === 204 || status === 206 || status === 304 || status < 200) return false;
    const dest = headerValue(request.headers["sec-fetch-dest"]);
    if (dest !== undefined) return dest === "document" || dest === "iframe";
    return /text\/html/i.test(headerValue(request.headers.accept) ?? "");
  }

  /** Rewrites the headers an appended tag invalidates. */
  private rewriteHeaders(reply: FastifyReply, tag: string): void {
    const length = headerValue(reply.getHeader("content-length"));
    if (length !== undefined && /^\d+$/.test(length)) {
      reply.header("Content-Length", String(Number(length) + Buffer.byteLength(tag)));
    }
    reply.removeHeader("etag");
    reply.removeHeader("last-modified");
    reply.header("Cache-Control", "no-store");
  }

  /** `onSend`: appends the tag to a buffered or file-streamed body. */
  onSend(request: FastifyRequest, reply: FastifyReply, payload: unknown): unknown {
    const tag = this.tagOf(request);
    if (typeof payload === "string") {
      if (!this.injects(request, reply)) return payload;
      this.rewriteHeaders(reply, tag);
      return payload + tag;
    }
    if (payload instanceof Uint8Array) {
      if (!this.injects(request, reply)) return payload;
      this.rewriteHeaders(reply, tag);
      return Buffer.concat([payload, Buffer.from(tag)]);
    }
    if (payload instanceof Readable) {
      if (!this.injects(request, reply)) return payload;
      this.rewriteHeaders(reply, tag);
      return this.appended(payload, tag);
    }
    return payload;
  }

  /** A streamed body the sink writes itself: its source with the tag after the last chunk. */
  wrapStream<T>(
    request: FastifyRequest,
    reply: FastifyReply,
    status: number,
    source: AsyncIterable<T>,
  ): AsyncIterable<T | string> {
    if (!this.injects(request, reply, status)) return source;
    const tag = this.tagOf(request);
    this.rewriteHeaders(reply, tag);
    return this.followedByTag(source, tag);
  }

  private appended(source: Readable, tag: string): Readable {
    return Readable.from(this.followedByTag(source, tag), { objectMode: false });
  }

  private async *followedByTag<T>(source: AsyncIterable<T>, tag: string): AsyncGenerator<T | string> {
    for await (const chunk of source) yield chunk;
    yield tag;
  }
}

/** The server's live reload, when it is built under a watch generation. */
export function liveReloadOf(reply: FastifyReply): LiveReload | undefined {
  return (reply.server as unknown as { teloLiveReload?: LiveReload }).teloLiveReload;
}
