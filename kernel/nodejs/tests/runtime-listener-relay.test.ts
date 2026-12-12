import { FrameRefusal, type HandedConnection, type Logger } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import type { KernelListeners } from "../src/held-listeners.js";
import { LinkChannels } from "../src/runtime-link-channels.js";
import { ListenerRelay, RemoteListeners } from "../src/runtime-listener-relay.js";
import { RuntimeLink } from "../src/runtime-link.js";

/**
 * The relay is driven directly, over two link ends joined in memory: a leaked
 * channel is state inside a link's channel table, which no public surface of a
 * kernel exposes, so it is observed on the link itself — each channel a
 * connection used opened and closed on the wire, and a second close of it
 * refused as one the receiver no longer holds.
 */
const PORT = 7000;

/** A parent and a child link joined end to end, the parent relaying `source`'s connections to a server of the child. */
async function relayed(handle: (connection: HandedConnection) => void) {
  const warnings: string[] = [];
  const log = { warn: (_message: string, _attrs: unknown, options: { eventName: string }) => warnings.push(options.eventName) } as unknown as Logger;
  let accepted!: (connection: HandedConnection) => void;
  const source = {
    claim: async (_port: number, accept: (connection: HandedConnection) => void) => {
      accepted = accept;
      return { address: "127.0.0.1", suppliedBy: "host", release: async () => undefined };
    },
  } as unknown as KernelListeners;

  /** Each channel a Listener.Accept named, and the channels each end saw opened and closed. */
  const wire = { accepted: [] as string[], opened: new Set<string>(), closed: new Set<string>() };
  const seen = (type: string, payload: Record<string, unknown>) => {
    if (type === "Channel.Open") wire.opened.add(String(payload.channelId));
    if (type === "Channel.Close") wire.closed.add(String(payload.channelId));
    if (type === "Listener.Accept") wire.accepted.push(String(payload.inbound), String(payload.outbound));
  };
  const parentLink: RuntimeLink = new RuntimeLink(
    "parent",
    { send: (frame) => void queueMicrotask(() => childLink.receive(frame)), close: async () => undefined },
    {
      request: (type, payload) => (type === "Listener.Claim" ? relay.claim(payload) : relay.release(payload)),
      notify: (type, payload, data) => {
        seen(type, payload);
        parentChannels.receive(type, payload, data);
      },
      closed: () => undefined,
    },
  );
  const childLink: RuntimeLink = new RuntimeLink(
    "child",
    { send: (frame) => void queueMicrotask(() => parentLink.receive(frame)), close: async () => undefined },
    {
      request: async () => ({}),
      notify: (type, payload, data) => {
        seen(type, payload);
        if (type === "Listener.Accept") void remote.accept(payload);
        else childChannels.receive(type, payload, data);
      },
      closed: () => undefined,
    },
  );
  parentLink.session = childLink.session = "s1";
  const parentChannels = new LinkChannels(parentLink, "p");
  const childChannels = new LinkChannels(childLink, "c");
  const relay = new ListenerRelay(parentLink, parentChannels, [source], log);
  const remote = new RemoteListeners(childLink, childChannels, "host", [{ port: PORT, transport: "tcp", address: "127.0.0.1", suppliedBy: "host" } as never]);
  await remote.attach().claim(PORT, handle, "server", log);
  return { accept: (connection: HandedConnection) => accepted(connection), parentChannels, childChannels, wire, warnings };
}

/** A client end whose inbound is fed by `push` and ended by `finish`. */
function client(options: { writeFails?: boolean } = {}) {
  const queue: Uint8Array[] = [];
  let wake: (() => void) | undefined;
  let finished = false;
  const written: Uint8Array[] = [];
  const { promise: closed, resolve: close } = Promise.withResolvers<unknown>();
  const connection: HandedConnection = {
    peer: "127.0.0.1:5000",
    inbound: (async function* () {
      for (;;) {
        const next = queue.shift();
        if (next) yield next;
        else if (finished) return;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    })(),
    write: async (chunk) => {
      if (options.writeFails) throw new Error("socket reset by peer");
      written.push(chunk);
    },
    close: async (error) => close(error),
  };
  return {
    connection,
    written,
    closed,
    push: (chunk: Uint8Array) => (queue.push(chunk), wake?.()),
    finish: () => ((finished = true), wake?.()),
  };
}

describe("held-port relay", () => {
  it("leaves no channel behind once its connections are done", async () => {
    const echo = (connection: HandedConnection) =>
      void (async () => {
        for await (const chunk of connection.inbound) await connection.write(chunk);
        await connection.close();
      })();
    const relay = await relayed(echo);

    const clients = Array.from({ length: 5 }, () => client());
    for (const c of clients) {
      relay.accept(c.connection);
      c.push(new Uint8Array([1, 2, 3]));
      c.finish();
    }

    expect(await Promise.all(clients.map((c) => c.closed))).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(clients.map((c) => c.written.length)).toEqual([1, 1, 1, 1, 1]);
    // Both links carry their frames as microtasks, so one macrotask later nothing is in flight.
    await new Promise((resolve) => setImmediate(resolve));
    expect(relay.wire.accepted).toHaveLength(10);
    expect(relay.wire.accepted.filter((id) => !relay.wire.opened.has(id) || !relay.wire.closed.has(id))).toEqual([]);
    // A receiver keeps no channel its peer closed: closing one again is a frame it refuses.
    const [inbound, outbound] = [relay.wire.accepted.filter((_, at) => at % 2 === 0), relay.wire.accepted.filter((_, at) => at % 2 === 1)];
    const closeAgain = (channels: typeof relay.parentChannels, channelId: string) => () =>
      channels.receive("Channel.Close", { session: "s1", channelId }, new Uint8Array(0));
    for (const id of inbound) expect(closeAgain(relay.childChannels, id)).toThrow(FrameRefusal);
    for (const id of outbound) expect(closeAgain(relay.parentChannels, id)).toThrow(FrameRefusal);
  });

  it("closes the channel to the application when the client's socket refuses a write", async () => {
    const seen = Promise.withResolvers<unknown>();
    const relay = await relayed((connection) => {
      void (async () => {
        await connection.write(new Uint8Array([9]));
        try {
          for await (const _chunk of connection.inbound);
          seen.resolve(undefined);
        } catch (error) {
          seen.resolve((error as { code?: string }).code);
        }
      })();
    });
    const reset = client({ writeFails: true });

    relay.accept(reset.connection);

    await expect(seen.promise).resolves.toBe("ERR_CONNECTION_RESET");
    expect(relay.warnings).toEqual(["telo.listener.write_failed"]);
  });
});
