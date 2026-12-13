import type { ScheduleOptions, VirtualClock } from "@telorun/sdk";
import type { RuntimeLink } from "./runtime-link.js";

/**
 * A served clock across the runtime link (`kernel/specs/runtime-seam.md` §4): the parent
 * pushes its readings on every move its clock announces (`Clock.Moved`) and arms the
 * child's timers on its own clock (`Clock.Schedule`, `Clock.Disarm`, `Clock.Fired`), so a
 * child reads a clock that is not the host's real time exactly as its parent does.
 */

/** What `Runtime.Run`'s `context.clock` hands a child: the host's real time shifted by
 *  `offsetMs`, or the parent's readings when it wrote the run, served from then on. */
export type ChildClock =
  | { mode: "host"; offsetMs: number }
  | { mode: "served"; now: number; monotonicNow: number };

/** A clock's two readings, as `Clock.Moved` and a served `context.clock` carry them. */
export function readingOf(clock: VirtualClock): { now: number; monotonicNow: number } {
  return { now: clock.now(), monotonicNow: clock.monotonicNow() };
}

const isTimer = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

/** The parent's end: serves `clock` to the child at the other end of `link` until {@link close}. */
export class ClockServer {
  private readonly armed = new Map<number, () => void>();
  private readonly unsubscribe: () => void;
  private closed = false;

  constructor(
    private readonly link: RuntimeLink,
    private readonly clock: VirtualClock,
  ) {
    this.unsubscribe = clock.onMoved(() => {
      if (this.live()) link.notify("Clock.Moved", readingOf(clock));
    });
  }

  /** A `Clock.Schedule` or `Clock.Disarm` the child sent. */
  receive(type: string, payload: Record<string, unknown>): void {
    if (!this.live()) return;
    const timer = payload.timer;
    if (!isTimer(timer)) {
      this.link.refuse(`${type} names timer ${JSON.stringify(timer)}, which is no non-negative integer`);
      return;
    }
    if (type === "Clock.Disarm") {
      // One that already fired or was disarmed is the child's race with this end, not a fault.
      this.armed.get(timer)?.();
      this.armed.delete(timer);
      return;
    }
    if (this.armed.has(timer)) {
      this.link.refuse(`Clock.Schedule names timer ${timer}, which is still armed`);
      return;
    }
    const due = payload.due;
    if (typeof due !== "number" || !Number.isFinite(due)) {
      this.link.refuse(`Clock.Schedule's due is ${JSON.stringify(due)}, which is no finite number`);
      return;
    }
    const background = payload.background;
    if (background !== undefined && typeof background !== "boolean") {
      this.link.refuse(`Clock.Schedule's background is ${JSON.stringify(background)}, which is no boolean`);
      return;
    }
    // Due on the child's mirror, which may trail this clock: an overdue timer fires at once.
    const disarm = this.clock.schedule(
      Math.max(0, due - this.clock.monotonicNow()),
      () => {
        this.armed.delete(timer);
        if (this.live()) this.link.notify("Clock.Fired", { timer });
      },
      { background: background === true },
    );
    this.armed.set(timer, disarm);
  }

  /** The link ended: every timer it armed is disarmed, and no move is pushed again. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe();
    for (const disarm of this.armed.values()) disarm();
    this.armed.clear();
  }

  private live(): boolean {
    if (!this.closed && this.link.endedWith) this.close();
    return !this.closed;
  }
}

/**
 * The child's end: a {@link VirtualClock} reading a mirror of its parent's clock, moved by
 * `Clock.Moved`, its timers armed on the parent's. A child kernel built over it serves it
 * to its own children in turn. Once the link has ended it stands still and fires nothing.
 */
export class ServedClock implements VirtualClock {
  private mirror: { now: number; monotonicNow: number };
  private nextTimer = 0;
  private readonly timers = new Map<number, { fire: () => void; background: boolean }>();
  private pending = 0;
  /** Holds this process's event loop while a pending timer is armed, since its timer runs in the parent. */
  private hold: ReturnType<typeof setInterval> | undefined;
  private readonly listeners = new Set<{ listener: () => void }>();

  constructor(
    private readonly link: RuntimeLink,
    reading: { now: number; monotonicNow: number },
  ) {
    this.mirror = { now: reading.now, monotonicNow: reading.monotonicNow };
  }

  now(): number {
    return this.mirror.now;
  }

  monotonicNow(): number {
    return this.mirror.monotonicNow;
  }

  schedule(ms: number, fire: () => void, options?: ScheduleOptions): () => void {
    const timer = this.nextTimer++;
    const background = options?.background === true;
    this.timers.set(timer, { fire, background });
    if (!background) this.count(1);
    this.send("Clock.Schedule", {
      timer,
      due: this.mirror.monotonicNow + Math.max(0, ms),
      ...(background ? { background } : {}),
    });
    return () => {
      if (this.take(timer)) this.send("Clock.Disarm", { timer });
    };
  }

  onMoved(listener: () => void): () => void {
    const entry = { listener };
    this.listeners.add(entry);
    return () => void this.listeners.delete(entry);
  }

  /** A `Clock.Moved` the parent sent. */
  moved(payload: Record<string, unknown>): void {
    const { now, monotonicNow } = payload;
    if (typeof now !== "number" || typeof monotonicNow !== "number" || monotonicNow < this.mirror.monotonicNow) {
      this.link.refuse(`Clock.Moved carries ${JSON.stringify({ now, monotonicNow })}, which is no later reading of the clock`);
      return;
    }
    this.mirror = { now, monotonicNow };
    for (const entry of [...this.listeners]) if (this.listeners.has(entry)) outsideTheLink(entry.listener);
  }

  /** A `Clock.Fired` the parent sent; a timer this end disarmed meanwhile is dropped. */
  fired(payload: Record<string, unknown>): void {
    const timer = payload.timer;
    if (!isTimer(timer)) {
      this.link.refuse(`Clock.Fired names timer ${JSON.stringify(timer)}, which is no non-negative integer`);
      return;
    }
    const fire = this.take(timer);
    if (!fire) return;
    outsideTheLink(fire);
  }

  private take(timer: number): (() => void) | undefined {
    const armed = this.timers.get(timer);
    if (!armed) return undefined;
    this.timers.delete(timer);
    if (!armed.background) this.count(-1);
    return armed.fire;
  }

  private count(by: number): void {
    this.pending += by;
    // Host time only as a handle: the interval never fires within any run's life.
    if (this.pending > 0) this.hold ??= setInterval(() => {}, 2 ** 30);
    else if (this.hold) {
      clearInterval(this.hold);
      this.hold = undefined;
    }
  }

  private send(type: string, payload: Record<string, unknown>): void {
    if (!this.link.endedWith) this.link.notify(type, payload);
  }
}

/** Runs a timer's or a listener's code; what it throws leaves as a host timer's throw
 *  does, never as a refusal of the frame that moved the clock. */
function outsideTheLink(run: () => void): void {
  try {
    run();
  } catch (error) {
    queueMicrotask(() => {
      throw error;
    });
  }
}
