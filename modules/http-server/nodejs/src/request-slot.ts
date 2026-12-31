import type { FastifyRequest } from "fastify";

/**
 * A value the server holds for one request, kept on the request itself: a `WeakMap` keyed by
 * the request costs a hash insert per request and its table's upkeep by the garbage collector.
 */
export class RequestSlot<T> {
  readonly #key = Symbol("telo.http-server.request");

  get(request: FastifyRequest): T | undefined {
    return (request as unknown as Record<symbol, T | undefined>)[this.#key];
  }

  set(request: FastifyRequest, value: T): void {
    (request as unknown as Record<symbol, T | undefined>)[this.#key] = value;
  }
}
