import { describe, expect, it } from "vitest";
import type { Clock, VirtualClock } from "../src/index.js";

/**
 * What every `Clock` promises, run by each implementation's own test: `ManualClock`,
 * `HOST_CLOCK` and the kernel's served clock.
 */
export interface ClockBackend {
  make(): Clock;
  /** Lets `ms` pass on `clock`; resolves once every timer due within it has fired. */
  pass(clock: Clock, ms: number): Promise<void>;
}

export function describeClockContract(name: string, backend: ClockBackend): void {
  describe(`Clock contract: ${name}`, () => {
    it("never moves either reading backward as time passes", async () => {
      const clock = backend.make();
      const readings = [{ wall: clock.now(), monotonic: clock.monotonicNow() }];
      for (const ms of [0, 5, 10]) {
        await backend.pass(clock, ms);
        readings.push({ wall: clock.now(), monotonic: clock.monotonicNow() });
      }
      for (let i = 1; i < readings.length; i++) {
        expect(readings[i]!.wall).toBeGreaterThanOrEqual(readings[i - 1]!.wall);
        expect(readings[i]!.monotonic).toBeGreaterThanOrEqual(readings[i - 1]!.monotonic);
      }
    });

    it("fires timers in due order, a tie in the order they were armed", async () => {
      const clock = backend.make();
      const fired: string[] = [];
      clock.schedule(30, () => fired.push("late"));
      clock.schedule(10, () => fired.push("first"));
      clock.schedule(10, () => fired.push("second"));
      await backend.pass(clock, 40);
      expect(fired).toEqual(["first", "second", "late"]);
    });

    it("never fires a disarmed timer", async () => {
      const clock = backend.make();
      const fired: string[] = [];
      const disarm = clock.schedule(10, () => fired.push("disarmed"));
      clock.schedule(20, () => fired.push("marker"));
      disarm();
      await backend.pass(clock, 30);
      expect(fired).toEqual(["marker"]);
    });

    it("fires a background timer in due order with the pending ones, and never a disarmed one", async () => {
      const clock = backend.make();
      const fired: string[] = [];
      clock.schedule(20, () => fired.push("pending"));
      clock.schedule(10, () => fired.push("background"), { background: true });
      const disarm = clock.schedule(15, () => fired.push("disarmed"), { background: true });
      disarm();
      await backend.pass(clock, 30);
      expect(fired).toEqual(["background", "pending"]);
    });

    it("fires a timer armed while another fires, when it falls due in the same pass", async () => {
      const clock = backend.make();
      const fired: string[] = [];
      clock.schedule(10, () => {
        fired.push("outer");
        clock.schedule(5, () => fired.push("inner"));
      });
      await backend.pass(clock, 30);
      expect(fired).toEqual(["outer", "inner"]);
    });
  });
}

/** A {@link VirtualClock} implementation's inputs: `pass` moves it as its owner would. */
export interface VirtualClockBackend {
  make(): VirtualClock;
  /** Lets `ms` pass on `clock`; resolves once every listener and every timer due within it was called. */
  pass(clock: VirtualClock, ms: number): Promise<void>;
}

/** What every `VirtualClock` promises, the `Clock` contract among it: `ManualClock` and the
 *  kernel's served clock. */
export function describeVirtualClockContract(name: string, backend: VirtualClockBackend): void {
  describeClockContract(name, backend);
  describe(`VirtualClock contract: ${name}`, () => {
    it("tells its listeners of each instant it stops at, with the new readings, before a timer due there fires", async () => {
      const clock = backend.make();
      const start = clock.monotonicNow();
      const at = () => clock.monotonicNow() - start;
      const events: string[] = [];
      clock.onMoved(() => events.push(`moved ${at()}`));
      clock.schedule(10, () => events.push(`a ${at()}`));
      clock.schedule(20, () => events.push(`c ${at()}`));
      clock.schedule(10, () => events.push(`b ${at()}`));
      await backend.pass(clock, 30);
      expect(events).toEqual(["moved 10", "a 10", "b 10", "moved 20", "c 20", "moved 30"]);
    });

    it("tells its listeners nothing when it does not move, firing a timer due at its instant all the same", async () => {
      const clock = backend.make();
      const events: string[] = [];
      clock.onMoved(() => events.push("moved"));
      clock.schedule(0, () => events.push("fired"));
      await backend.pass(clock, 0);
      expect(events).toEqual(["fired"]);
    });

    it("calls its listeners in the order they were added, and a removed one never, however often removed", async () => {
      const clock = backend.make();
      const events: string[] = [];
      clock.onMoved(() => events.push("first"));
      const remove = clock.onMoved(() => events.push("removed"));
      clock.onMoved(() => events.push("last"));
      remove();
      remove();
      await backend.pass(clock, 5);
      expect(events).toEqual(["first", "last"]);
    });
  });
}
