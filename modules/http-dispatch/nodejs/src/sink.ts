/**
 * Transport-neutral response sink. HTTP-shaped transports (Fastify-backed
 * http-server, AWS Lambda, future fetch-API / native http.Server adapters)
 * implement this interface; the dispatcher (`dispatchReturns` /
 * `dispatchCatches`) writes through it without knowing which transport is
 * underneath.
 *
 * Semantics:
 * - `setStatus` and `setHeader` are synchronous accumulators. The sink does
 *   not flush headers until `send` or `stream` is called.
 * - `setHeader` is last-write-wins: a second call for the same name replaces
 *   everything the first set (no multi-value merging). A list is the header's
 *   complete set of lines, written one line per member in order and never
 *   comma-joined; an empty list removes the header. `Set-Cookie` is always
 *   written as a list.
 * - `Content-Type` is set via `setHeader("Content-Type", mime)` like any other
 *   header — no special-case parameter.
 * - `send(body?)` flushes status + headers and ends the response. The body is
 *   passed as-is (`unknown`); each sink is responsible for serializing it per
 *   the accumulated `Content-Type`.
 * - `stream(iter)` flushes status + headers, then streams the already-encoded
 *   `AsyncIterable<Uint8Array>` to the transport.
 * - Both `send` and `stream` end the response — there is no explicit commit
 *   phase. Calling either method twice on the same sink is an error.
 * - `send` rejects only on transport-fatal errors (e.g. client socket closed
 *   before flush). `stream` rejects when the body could not be delivered whole;
 *   the response is committed by then, so the dispatcher reports the failure.
 */
export interface ResponseSink {
  setStatus(code: number): void;
  setHeader(name: string, value: string | readonly string[]): void;
  send(body?: unknown): Promise<void>;
  stream(iter: AsyncIterable<Uint8Array>): Promise<void>;
}

/**
 * Hook invoked with a streamed reply's first failure — the handler's stream or the
 * encoder's output throwing after `dispatchReturns` committed to the response — so a
 * transport can publish it (`Http.Api.streamFailed`). Never called once the request is
 * cancelled. The dispatcher bakes `entry.status` / `matchedMime` into it.
 */
export type StreamErrorHook = (
  err: unknown,
  ctx: { status: number; mime: string },
) => Promise<void> | void;
