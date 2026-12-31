import { setImmediate as turn } from "node:timers/promises";
import { transportFetch } from "@telorun/kernel";
import type { RegistrationTiming } from "../../../src/hub/registration-timing.js";

/** A clock that moves only as it is waited on: a sleep passes once every answer
 *  under way has arrived, sleeps begun together pass together, and a request's
 *  deadline passes when the test expires it. */
export class FakeTiming implements RegistrationTiming {
  time = 0;
  private underWay = 0;
  private readonly armed: { ms: number; controller: AbortController }[] = [];

  now(): number {
    return this.time;
  }

  async sleep(ms: number, signal: AbortSignal): Promise<void> {
    const end = this.time + ms;
    // A turn after the last answer, its reader has acted on it.
    do {
      await turn();
      signal.throwIfAborted();
    } while (this.underWay > 0);
    this.time = Math.max(this.time, end);
  }

  /** What requests are sent with, so that the clock stands still while one is answered. */
  readonly fetch: typeof fetch = async (input, init) => {
    this.underWay++;
    try {
      const response = await transportFetch(input, init);
      const body = await response.arrayBuffer();
      return new Response(body.byteLength > 0 ? body : null, response);
    } finally {
      this.underWay--;
    }
  };

  random(): number {
    return 0.5;
  }

  deadline(ms: number): AbortSignal {
    const controller = new AbortController();
    this.armed.push({ ms, controller });
    return controller.signal;
  }

  /** Passes the deadline of the latest request, the one under way. */
  expire(): void {
    const latest = this.armed.pop()!;
    this.time += latest.ms;
    latest.controller.abort(new Error("deadline"));
  }
}
