import type { ResponseSink } from "@telorun/http-dispatch";
import type { FastifyReply } from "fastify";
import type { OutgoingHttpHeaders } from "http";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { liveReloadOf } from "./live-reload.js";

/** Adapts a Fastify `FastifyReply` to the transport-neutral `ResponseSink`
 *  interface from `@telorun/http-dispatch`. Status / header accumulation maps
 *  directly onto Fastify's setters; buffered bodies go through
 *  `reply.send(body)` (so Fastify's per-status fast-json-stringify dispatch
 *  still runs); streamed bodies hijack the reply and pipe through `reply.raw`.
 *
 *  The sink owns the rule that `setStatus` / `setHeader` calls after the
 *  response is committed must throw — Fastify itself would silently no-op
 *  in some cases, so we enforce the contract here. */
export function fastifyReplySink(
  reply: FastifyReply,
  /** Binds the streamed body to the request's unit, whose stream the sink drains. */
  bind?: <T>(stream: AsyncIterable<T>) => AsyncIterable<T>,
): ResponseSink {
  let status = 200;
  let sent = false;

  function ensureOpen(method: string): void {
    if (sent) {
      throw new Error(`fastifyReplySink: ${method} called after response was sent`);
    }
  }

  return {
    setStatus(code) {
      ensureOpen("setStatus");
      status = code;
      reply.code(code);
    },
    setHeader(name, value) {
      ensureOpen("setHeader");
      // Removed first: Fastify appends to an existing `Set-Cookie` instead of
      // replacing it.
      reply.removeHeader(name);
      if (typeof value === "string") reply.header(name, value);
      else if (value.length > 0) reply.header(name, [...value]);
    },
    async send(body) {
      ensureOpen("send");
      sent = true;
      if (body === undefined) {
        reply.send();
      } else {
        reply.send(body);
      }
    },
    async stream(iter) {
      ensureOpen("stream");
      sent = true;
      reply.hijack();
      try {
        const source = liveReloadOf(reply)?.wrapStream(reply.request, reply, status, iter) ?? iter;
        reply.raw.writeHead(status, reply.getHeaders() as OutgoingHttpHeaders);
        // A HEAD has its answer at the headers: the source is closed.
        if (reply.request.method === "HEAD") {
          reply.raw.end();
          // Pulled once: a generator that never started releases nothing when it is ended.
          const body = (bind ? bind(iter) : iter)[Symbol.asyncIterator]();
          await Promise.allSettled([body.next(), body.return?.()]);
          return;
        }
        await pipeline(Readable.from(bind ? bind(source) : source), reply.raw);
      } catch (err) {
        // The response is committed or hijacked: nothing but closing it is left.
        reply.raw.destroy();
        throw err;
      }
    },
  };
}
