import { ManualClock, type VirtualClock } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { describeVirtualClockContract } from "../../../sdk/nodejs/tests/clock-contract.js";
import { ClockServer, readingOf, ServedClock } from "../src/runtime-link-clock.js";
import { RuntimeLink } from "../src/runtime-link.js";

/**
 * The served clock's two ends over a runtime link held in memory: the link is internal
 * to the kernel, so its ends are joined directly and every frame is handed across by
 * `flush`, as a pipe would; nothing else stands in for either end.
 */
interface Served {
  parent: ManualClock;
  child: ServedClock;
  /** Hands every frame sent across, until none is left; answers how many rounds it handed. */
  flush(): Promise<number>;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function served(start = 1_000_000): Served {
  const parentClock = new ManualClock(start);
  const toChild: Uint8Array[] = [];
  const toParent: Uint8Array[] = [];
  let server: ClockServer | undefined;
  let child: ServedClock | undefined;
  const parent = new RuntimeLink(
    "parent",
    { send: (frame) => void toChild.push(frame), close: async () => undefined },
    {
      request: async () => ({}),
      notify: (type, payload) => server!.receive(type, payload),
      closed: () => server!.close(),
    },
  );
  const childLink = new RuntimeLink(
    "child",
    { send: (frame) => void toParent.push(frame), close: async () => undefined },
    {
      request: async () => ({ run: "r1", session: "s1", stdin: "stdin", stdout: "stdout", stderr: "stderr" }),
      notify: (type, payload) => (type === "Clock.Moved" ? child!.moved(payload) : child!.fired(payload)),
      closed: () => undefined,
    },
  );
  parent.session = "s1";
  // As a starting kernel writes its run: the readings, and the server subscribed in the same step.
  server = new ClockServer(parent, parentClock);
  const reading = readingOf(parentClock);
  void parent.request("Runtime.Run", {
    instance: "kernel",
    source: "memory://app",
    context: { clock: { mode: "served", ...reading }, cache: { write: false }, listeners: [] },
  });
  // As a child receives its run: the served clock is made while the frame is handled.
  childLink.receive(toChild.shift()!);
  child = new ServedClock(childLink, reading);
  const flush = async () => {
    let handed = 0;
    for (;;) {
      await tick();
      if (toChild.length === 0 && toParent.length === 0) return handed;
      for (const frame of toChild.splice(0)) childLink.receive(frame);
      for (const frame of toParent.splice(0)) parent.receive(frame);
      handed += 1;
    }
  };
  return { parent: parentClock, child, flush };
}

const pairs = new WeakMap<VirtualClock, Served>();

describeVirtualClockContract("the clock a child process is served", {
  make: () => {
    const pair = served();
    pairs.set(pair.child, pair);
    return pair.child;
  },
  pass: async (clock, ms) => {
    const pair = pairs.get(clock)!;
    await pair.flush();
    pair.parent.advance(ms);
    // A timer the child armed while the advance ran is overdue on arrival: it fires at the instant reached.
    while ((await pair.flush()) > 0) pair.parent.advance(0);
  },
});

describe("the clock a child process is served", () => {
  it("fires a timer armed on a reading the parent has passed when the parent reaches its due", async () => {
    const pair = served();
    await pair.flush();
    const start = pair.child.monotonicNow();
    // The parent moves 3 s on, and the child arms 5 s on its reading before it hears of it.
    pair.parent.advance(3_000);
    const fired: number[] = [];
    pair.child.schedule(5_000, () => fired.push(pair.child.monotonicNow() - start));
    await pair.flush();
    pair.parent.advance(1_999);
    await pair.flush();
    pair.parent.advance(1);
    await pair.flush();
    pair.parent.advance(3_000);
    await pair.flush();
    expect(fired).toEqual([5_000]);
  });

  it("counts the child's pending timer as the parent's pending work, and never its background one", async () => {
    const pair = served();
    const fired: string[] = [];
    pair.child.schedule(10, () => fired.push("background"), { background: true });
    await pair.flush();
    expect(pair.parent.timerCount()).toBe(0);
    pair.child.schedule(20, () => fired.push("pending"));
    await pair.flush();
    expect(pair.parent.timerCount()).toBe(1);
    pair.parent.advance(20);
    await pair.flush();
    expect(fired).toEqual(["background", "pending"]);
    expect(pair.parent.timerCount()).toBe(0);
  });

  it("drops a timer it disarmed while the parent fired it, and the parent drops one disarmed after it fired", async () => {
    const pair = served();
    const fired: string[] = [];
    const disarm = pair.child.schedule(10, () => fired.push("disarmed"));
    pair.child.schedule(20, () => fired.push("marker"));
    await pair.flush();
    // The parent fires it, and the child disarms it before the Fired arrives.
    pair.parent.advance(10);
    disarm();
    await pair.flush();
    pair.parent.advance(10);
    await pair.flush();
    expect(fired).toEqual(["marker"]);
  });
});
