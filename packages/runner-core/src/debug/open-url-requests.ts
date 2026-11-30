import { isEventFrame, type DebugFrame } from "@telorun/debug-wire";
import { openUrlPort } from "@telorun/runner-protocol";

import type { OpenUrlReach } from "../contract.js";

/** The kernel says this once per `Telo.OpenUrl` call. */
export const OPEN_URL_REQUESTED_EVENT = "Kernel.OpenUrlRequested";

/** The longest URL text accepted, in bytes. */
export const OPEN_URL_MAX_BYTES = 8 * 1024;

/** Most distinct requests published per app generation. */
export const OPEN_URL_MAX_PER_GENERATION = 16;

export interface OpenUrlRequest {
  url: string;
  reach: OpenUrlReach;
  port?: number;
}

/** What the session routes. */
export interface RoutedPorts {
  /** The tcp ports of every app of the session, as currently declared. */
  declared(): Array<{ app: string; ports: number[] }>;
  /** The session's tcp port the backend serves a whole origin on. */
  portForOrigin(origin: string): number | undefined;
}

/**
 * Turns `Kernel.OpenUrlRequested` frames into the requests a client may act on.
 *
 * The frame comes from the workload, which is untrusted: it can say anything,
 * so only an absolute http(s) URL without credentials passes, it is
 * re-serialized here, and a payload that is not that shape is ignored rather
 * than failing the relay. Per (app, generation) a URL is published once and at
 * most {@link OPEN_URL_MAX_PER_GENERATION} are; the state is one set per app,
 * replaced when the app's generation changes. Accepting (on arrival) and
 * classifying (once the routing announced before it is applied) are separate, so
 * the bound holds for the requests still waiting.
 */
export class OpenUrlRequests {
  private readonly seen = new Map<string, { generation: number; urls: Set<string> }>();
  /** Ports whose routing was refused, per app, until the app routes them. */
  private readonly rejected = new Map<string, Set<number>>();

  /** Record a routing verdict from an `endpoints` change. */
  routing(app: string, change: { added?: Array<{ port: number }>; rejected?: Array<{ port: number }> }): void {
    const refused = this.rejected.get(app) ?? new Set<number>();
    for (const { port } of change.rejected ?? []) refused.add(port);
    for (const { port } of change.added ?? []) refused.delete(port);
    if (refused.size > 0) this.rejected.set(app, refused);
    else this.rejected.delete(app);
  }

  /** The URL a frame asks for, or undefined when there is none to publish. */
  accept(app: string, generation: number, frame: DebugFrame): URL | undefined {
    if (!isEventFrame(frame) || frame.event !== OPEN_URL_REQUESTED_EVENT) return undefined;
    const raw = (frame.payload as { url?: unknown } | undefined)?.url;
    const url = parseOpenUrl(raw);
    if (!url) return undefined;

    let state = this.seen.get(app);
    if (!state || state.generation !== generation) {
      state = { generation, urls: new Set() };
      this.seen.set(app, state);
    }
    if (state.urls.has(url.href) || state.urls.size >= OPEN_URL_MAX_PER_GENERATION) return undefined;
    state.urls.add(url.href);
    return url;
  }

  /** An app left the session. */
  forget(app: string): void {
    this.seen.delete(app);
    this.rejected.delete(app);
  }

  /** An accepted URL as the request to publish, by what is routed now. */
  classify(url: URL, routed: RoutedPorts): OpenUrlRequest {
    // First: a runner may serve sessions beneath `*.localhost`.
    const served = routed.portForOrigin(url.origin);
    if (served !== undefined) return { url: url.href, reach: "public", port: served };
    const port = openUrlPort(url);
    if (port === undefined) return { url: url.href, reach: "external" };
    const isRouted = routed
      .declared()
      .some(({ app, ports }) => ports.includes(port) && !this.rejected.get(app)?.has(port));
    return { url: url.href, reach: isRouted ? "port" : "unrouted", port };
  }
}

function parseOpenUrl(raw: unknown): URL | undefined {
  if (typeof raw !== "string" || raw.length > OPEN_URL_MAX_BYTES) return undefined;
  if (new TextEncoder().encode(raw).length > OPEN_URL_MAX_BYTES) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // Not an absolute URL: the verdict is "nothing to open".
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  // The event carries `href`, which percent-encodes non-ASCII, so it is bounded itself.
  if (url.href.length > OPEN_URL_MAX_BYTES) return undefined;
  return url;
}
