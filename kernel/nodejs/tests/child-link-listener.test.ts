import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { describe, expect, it } from "vitest";
import { openLinkListener } from "../src/child-link-listener.js";
import { linkAddressPath } from "../src/runtime-link-address.js";

/**
 * The parent's listener for a child's runtime link (`kernel/specs/runtime-seam.md`
 * §2). Its address and token exist only in the child's environment, so no public
 * input reaches a connection to it: the listener is driven directly. What each
 * connection is answered is pinned by the transport vectors; this pins what the
 * parent reports, and where the link lives.
 */
function stranger(path: string, sends: Buffer): Promise<void> {
  return new Promise((resolve) => {
    const client = connect({ path }, () => client.write(sends));
    client.on("error", () => undefined);
    client.on("close", () => resolve());
  });
}

describe("a child's link listener", () => {
  it("reports only the first connection it refuses", async () => {
    const refusals: string[] = [];
    const failures: Error[] = [];
    const listener = await openLinkListener({
      verified: (socket) => socket.destroy(),
      refused: (reason) => refusals.push(reason),
      failed: (error) => failures.push(error),
    });
    try {
      const path = linkAddressPath(listener.address);
      await stranger(path, Buffer.alloc(32, 1));
      // Closed only once the listener decided, which reports before it closes.
      await stranger(path, Buffer.alloc(32, 2));
      expect({ refusals, failures }).toEqual({ refusals: ["it presented another token"], failures: [] });
    } finally {
      listener.close();
    }
  });

  it.skipIf(process.platform !== "linux")("lives in the abstract namespace on Linux, nothing on disk", async () => {
    const listener = await openLinkListener({ verified: () => undefined, refused: () => undefined, failed: () => undefined });
    try {
      const name = /^unix-abstract:(telo-[0-9a-f]{32})$/.exec(listener.address)?.[1];
      expect(name, listener.address).toBeDefined();
      // The kernel lists an abstract socket's name with a leading `@`, a socket file by its path.
      const sockets = readFileSync("/proc/net/unix", "utf8").split("\n").map((line) => line.split(/\s+/)[7]);
      expect(sockets).toContain(`@${name}`);
    } finally {
      listener.close();
    }
  });
});
