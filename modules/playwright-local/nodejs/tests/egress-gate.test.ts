import { expect, it } from "vitest";
import { EgressGate } from "../src/egress-gate.js";

// What a manifest cannot read: the host's own log records.

it("records the address a refused name led to, where the failure of the page does not", async () => {
  const warned: unknown[] = [];
  const gate = new EgressGate(["public"], { warn: (_message, attributes) => void warned.push(attributes) });
  await expect(gate.connect({ host: "localhost", port: 5432 }, new AbortController().signal)).rejects.toThrow();
  expect(warned).toEqual([
    { "error.type": "ERR_PLAYWRIGHT_EGRESS_DENIED", "server.address": "localhost", "server.port": 5432, "network.peer.address": "127.0.0.1" },
  ]);
});
