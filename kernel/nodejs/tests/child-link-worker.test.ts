import { once } from "node:events";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { ChildLinkTransport } from "../src/child-link-worker.js";

/**
 * A child blocks its own thread on an answer its link thread reads. The link thread
 * marks the answer ready, then wakes the child, so a child that saw the mark may
 * already wait for its next answer when that wake arrives. The timing is the
 * scheduler's, so the late wakes are sent here by a thread of the test's own.
 */
const PARENT = `
const net = require("node:net");
const { parentPort, workerData } = require("node:worker_threads");
net.createServer((socket) => {
  let read = Buffer.alloc(0);
  let token = true;
  socket.on("data", (chunk) => {
    read = Buffer.concat([read, chunk]);
    if (token) {
      if (read.length < 32) return;
      read = read.subarray(32);
      token = false;
    }
    while (read.length >= 4 && read.length >= 4 + read.readUInt32BE(0)) {
      const end = 4 + read.readUInt32BE(0);
      socket.write(read.subarray(0, end));
      read = read.subarray(end);
    }
  });
}).listen(workerData, () => parentPort.postMessage("listening"));
`;
const LATE_WAKES = `
const signal = new Int32Array(require("node:worker_threads").workerData);
for (;;) Atomics.notify(signal, 0);
`;

/** A meta-only frame: its length, its class, its meta's length and the meta. */
function frameOf(id: number): Uint8Array {
  const meta = new TextEncoder().encode(JSON.stringify({ id }));
  const frame = new Uint8Array(9 + meta.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, 5 + meta.length);
  frame[4] = 1;
  view.setUint32(5, meta.length);
  frame.set(meta, 9);
  return frame;
}

const PATH = process.platform === "win32" ? `\\\\.\\pipe\\telo-link-test-${process.pid}` : join(tmpdir(), `telo-link-test-${process.pid}.sock`);

describe("a child's blocking request", () => {
  it("answers each request with its own answer when a wake of the one before comes late", async () => {
    const parent = new Worker(PARENT, { eval: true, workerData: PATH });
    await once(parent, "message");
    const link = new ChildLinkTransport(PATH, PATH, new Uint8Array(32), 30_000, {
      frame: () => undefined,
      closed: () => undefined,
      refused: () => undefined,
    });
    const late = new Worker(LATE_WAKES, { eval: true, workerData: (link as unknown as { flag: SharedArrayBuffer }).flag });
    await once(late, "online");
    try {
      const asked = Array.from({ length: 500 }, (_, index) => index + 1);
      expect(asked.map((id) => link.sendSync(frameOf(id), id))).toEqual(asked.map(frameOf));
    } finally {
      await Promise.all([late.terminate(), parent.terminate()]);
      rmSync(PATH, { force: true });
    }
  });
});
