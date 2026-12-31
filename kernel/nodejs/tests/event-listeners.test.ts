import { describe, expect, it } from "vitest";
import { EventBus } from "../src/events.js";

describe("whether an event has a listener", () => {
  it("answers for exact names and patterns alike, as an emit reaches them", async () => {
    const names = ["Orders.placed", "Orders.shipped", "Billing.placed", "Orders.placed.late"];
    for (const pattern of ["*", "Orders.*", "*.placed", "Orders.placed"]) {
      const bus = new EventBus();
      const heard: string[] = [];
      bus.on(pattern, (event) => void heard.push(event.name));
      for (const name of names) await bus.emit(name);
      expect(names.filter((name) => bus.hasHandlers(name)), pattern).toEqual(heard);
      expect(heard.length, pattern).toBeGreaterThan(0);
    }
  });

  it("answers no once the last listener of a pattern is gone", () => {
    const bus = new EventBus();
    const [first, second] = [() => {}, () => {}];
    bus.on("Orders.*", first);
    bus.on("Orders.*", second);
    bus.off("Orders.*", first);
    expect(bus.hasHandlers("Orders.placed")).toBe(true);
    bus.off("Orders.*", second);
    expect(bus.hasHandlers("Orders.placed")).toBe(false);
  });
});
