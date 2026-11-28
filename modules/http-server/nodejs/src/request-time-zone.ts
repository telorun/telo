import type { FastifyReply } from "fastify";
import type { HeaderReads } from "./request-header-reads.js";
import { varyWith } from "./request-vary.js";

/** The cookie a client reports its detected zone in. */
export const TIME_ZONE_COOKIE = "telo-time-zone";

/**
 * One request's time zone: resolved once per request, handed to every context the
 * request evaluates as `request.timeZone`. Reading it is what makes the response
 * vary by `Cookie` and by the headers `preferredTimeZones` reads.
 */
export class RequestTimeZone {
  private wasRead = false;

  constructor(
    private readonly name: string,
    private readonly reply: FastifyReply,
    private readonly preferenceReads: HeaderReads,
  ) {}

  /** The zone, recording that the response now depends on it. */
  get timeZone(): string {
    this.wasRead = true;
    this.apply();
    return this.name;
  }

  /** Sets `Vary` when the response depends on the zone. Idempotent. */
  apply(): void {
    if (!this.wasRead || this.reply.raw.headersSent) return;
    this.reply.header("Vary", varyWith(this.reply, ["Cookie"], this.preferenceReads));
  }
}

/** A context's `request` carrying `timeZone`, read through `read` so an expression
 *  that never touches it records nothing; non-enumerable, as `lang` is. */
export function withTimeZone<T extends object>(request: T, read: () => string): T & { timeZone: string } {
  return Object.defineProperty(request, "timeZone", {
    get: read,
    enumerable: false,
    configurable: true,
  }) as T & { timeZone: string };
}
