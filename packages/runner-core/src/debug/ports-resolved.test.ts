import { describe, expect, it } from "vitest";

import type { DebugFrame } from "@telorun/debug-wire";
import { portKey, portsResolvedFrom, PORTS_RESOLVED_EVENT } from "./ports-resolved.js";

const frame = (event: string, payload?: unknown): DebugFrame => ({
  kind: "event",
  timestamp: "2026-01-01T00:00:00.000Z",
  event,
  payload,
});

const NET = { exposure: "network" } as const;

describe("portsResolvedFrom", () => {
  it("reads the declared port set with its application protocol, transport and exposure", () => {
    expect(
      portsResolvedFrom(
        frame(PORTS_RESOLVED_EVENT, {
          ports: [
            { name: "http", port: 3000, protocol: "http", transport: "tcp", exposure: "network" },
            { name: "dns", port: 5353, protocol: "dns", transport: "udp", exposure: "network" },
            { name: "admin", port: 9090, protocol: "http", transport: "tcp", exposure: "local" },
          ],
        }),
      ),
    ).toEqual([
      { port: 3000, protocol: "http", transport: "tcp", ...NET },
      { port: 5353, protocol: "dns", transport: "udp", ...NET },
      { port: 9090, protocol: "http", transport: "tcp", exposure: "local" },
    ]);
  });

  it("reads an entry from before the application protocol with its protocol as the transport", () => {
    expect(
      portsResolvedFrom(
        frame(PORTS_RESOLVED_EVENT, {
          ports: [
            { name: "http", port: 3000, protocol: "tcp" },
            { name: "metrics", port: 9100, protocol: "udp" },
          ],
        }),
      ),
    ).toEqual([
      { port: 3000, protocol: "http", transport: "tcp", ...NET },
      { port: 9100, protocol: "udp", transport: "udp", ...NET },
    ]);
  });

  it("reads the hosts of each port's announced public addresses", () => {
    expect(
      portsResolvedFrom(
        frame(PORTS_RESOLVED_EVENT, {
          ports: [
            {
              name: "http",
              port: 3000,
              protocol: "http",
              transport: "tcp",
              exposure: "network",
              publicUrls: [
                { need: "site", host: "3000-s1.example.dev" },
                { need: "admin", host: "admin--3000-s1.example.dev" },
                { need: "broken" },
              ],
            },
          ],
        }),
      ),
    ).toEqual([
      {
        port: 3000,
        protocol: "http",
        transport: "tcp",
        ...NET,
        publicHosts: ["3000-s1.example.dev", "admin--3000-s1.example.dev"],
      },
    ]);
  });

  it("reads an empty set as an empty set, not as 'no information'", () => {
    // An app that dropped its last `ports:` entry has to un-route it, so the
    // difference between [] and undefined is load-bearing.
    expect(portsResolvedFrom(frame(PORTS_RESOLVED_EVENT, { ports: [] }))).toEqual([]);
  });

  it("ignores every other frame", () => {
    expect(portsResolvedFrom(frame("Kernel.Started"))).toBeUndefined();
    expect(
      portsResolvedFrom({ kind: "log", timestamp: "", stream: "stdout", line: "x" }),
    ).toBeUndefined();
  });

  it("ignores a payload it cannot make sense of", () => {
    // The runner reads a stream from a kernel it is not versioned with, so an
    // unrecognizable frame is one to skip, never one to fail the session on.
    expect(portsResolvedFrom(frame(PORTS_RESOLVED_EVENT))).toBeUndefined();
    expect(portsResolvedFrom(frame(PORTS_RESOLVED_EVENT, { ports: "3000" }))).toBeUndefined();
    expect(
      portsResolvedFrom(frame(PORTS_RESOLVED_EVENT, { ports: [{ port: "3000" }, { port: 80 }] })),
    ).toEqual([{ port: 80, protocol: "http", transport: "tcp", ...NET }]);
  });
});

describe("portKey", () => {
  it("separates the two transports on one number", () => {
    expect(portKey({ port: 3000, transport: "tcp" })).not.toBe(portKey({ port: 3000, transport: "udp" }));
  });
});
