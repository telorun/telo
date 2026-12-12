import { FrameRefusal } from "@telorun/sdk";
import type { RuntimeLink } from "./runtime-link.js";

/** The bytes a receiver lets its peer send ahead of what it has consumed —
 *  at least the 65535 a datagram channel's first grant must hold. */
const CHANNEL_WINDOW = 65536;

export type ChannelPurpose = "connection" | "datagram";

/** Where a channel's chunks go, in order; a chunk is consumed once `chunk` resolves. */
export interface ChannelSink {
  chunk(data: Uint8Array, peer: string | undefined): void | Promise<void>;
  end(error?: { code: string; message: string }): void;
  /** `chunk` refused: the sink reports it. A datagram is dropped; a connection is reset toward the peer. */
  failed(error: unknown): void;
}

interface Receiver {
  readonly purpose: ChannelPurpose;
  readonly sink: ChannelSink;
  opened: boolean;
  seq: number;
  /** Credit granted and not yet used. */
  outstanding: number;
  /** Chunks are handed to the sink one after the other. */
  queue: Promise<void>;
  /** The channel this end opens back to the peer, where a failed chunk is reported. */
  readonly reply: (() => ChannelSender | undefined) | undefined;
  /** A chunk failed: what the peer still sends is dropped. */
  failed: boolean;
}

/** One channel this end sends on. */
export class ChannelSender {
  private credit = 0;
  private seq = 0;
  private closed = false;
  private failure: Error | undefined;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly link: RuntimeLink,
    readonly id: string,
    private readonly purpose: ChannelPurpose,
    private readonly ended: () => void,
  ) {}

  /** Closed by this end, or failed with the link. */
  get finished(): boolean {
    return this.closed || this.failure !== undefined;
  }

  grant(bytes: number): void {
    this.credit += bytes;
    for (const wake of this.waiters.splice(0)) wake();
  }

  fail(error: Error): void {
    this.failure ??= error;
    for (const wake of this.waiters.splice(0)) wake();
    this.ended();
  }

  /** Sends `data` within the credit granted, waiting for more where it falls
   *  short; a stream chunk larger than the window is split. */
  async send(data: Uint8Array, peer?: string): Promise<void> {
    const step = this.purpose === "datagram" ? Math.max(1, data.length) : CHANNEL_WINDOW;
    for (let at = 0; at < data.length || (at === 0 && this.purpose === "datagram"); at += step) {
      const piece = data.subarray(at, Math.min(data.length, at + step));
      while (this.credit < piece.length && !this.failure && !this.closed) {
        await new Promise<void>((resolve) => this.waiters.push(resolve));
      }
      if (this.failure) throw this.failure;
      if (this.closed) throw new Error(`channel ${this.id} is closed`);
      this.credit -= piece.length;
      this.link.notify(
        "Channel.Data",
        {
          session: this.link.session,
          channelId: this.id,
          seq: this.seq++,
          byteLength: piece.length,
          ...(peer !== undefined ? { peer } : {}),
        },
        piece,
      );
    }
  }

  close(error?: { code: string; message: string }): void {
    if (this.closed || this.failure) return;
    this.closed = true;
    for (const wake of this.waiters.splice(0)) wake();
    this.ended();
    this.link.notify("Channel.Close", {
      session: this.link.session,
      channelId: this.id,
      ...(error ? { error } : {}),
    });
  }
}

/**
 * The `connection` and `datagram` channels of one runtime link (controller
 * protocol §8): credit in bytes, granted by the receiver as it consumes,
 * chunks in `seq` order between a channel's `Channel.Open` and `Channel.Close`.
 */
export class LinkChannels {
  private readonly receivers = new Map<string, Receiver>();
  private readonly senders = new Map<string, ChannelSender>();
  private nextId = 1;

  constructor(
    private readonly link: RuntimeLink,
    private readonly prefix: string,
  ) {}

  /** A channel id this end mints. */
  mint(): string {
    return `${this.prefix}${this.nextId++}`;
  }

  /** The peer will open `id`; what arrives on it reaches `sink`. A `connection`
   *  chunk the sink refuses closes `reply`'s channel back to the peer with the error. */
  expect(id: string, purpose: ChannelPurpose, sink: ChannelSink, reply?: () => ChannelSender | undefined): void {
    this.receivers.set(id, { purpose, sink, opened: false, seq: 0, outstanding: 0, queue: Promise.resolve(), reply, failed: false });
  }

  /** Opens `id` toward the peer. */
  open(id: string, purpose: ChannelPurpose): ChannelSender {
    const sender = new ChannelSender(this.link, id, purpose, () => {
      if (this.senders.get(id) === sender) this.senders.delete(id);
    });
    this.senders.set(id, sender);
    this.link.notify("Channel.Open", {
      session: this.link.session,
      channelId: id,
      purpose,
      credit: 0,
      encoding: "bytes",
    });
    return sender;
  }

  /** A `Channel.*` notification the peer sent. */
  receive(type: string, payload: Record<string, unknown>, data: Uint8Array): void {
    const id = String(payload.channelId);
    switch (type) {
      case "Channel.Open": {
        const receiver = this.receivers.get(id);
        if (!receiver || receiver.opened) throw new FrameRefusal(`channel ${id} was opened without being named`);
        if (payload.purpose !== receiver.purpose) {
          throw new FrameRefusal(`channel ${id} opened as ${String(payload.purpose)}, named as ${receiver.purpose}`);
        }
        receiver.opened = true;
        this.grant(id, receiver, CHANNEL_WINDOW);
        return;
      }
      case "Channel.Data": {
        const receiver = this.receivers.get(id);
        if (!receiver?.opened) throw new FrameRefusal(`a chunk on channel ${id}, which is not open`);
        if (payload.seq !== receiver.seq) throw new FrameRefusal(`chunk ${String(payload.seq)} on channel ${id} is out of order`);
        if (data.length > receiver.outstanding) throw new FrameRefusal(`a chunk on channel ${id} exceeds its credit`);
        const peer = payload.peer as string | undefined;
        if ((peer !== undefined) !== (receiver.purpose === "datagram")) {
          throw new FrameRefusal(`a chunk names a peer exactly when its channel carries datagrams (${id})`);
        }
        receiver.seq++;
        receiver.outstanding -= data.length;
        receiver.queue = receiver.queue.then(async () => {
          if (receiver.failed) return;
          try {
            await receiver.sink.chunk(data, peer);
          } catch (error) {
            receiver.sink.failed(error);
            if (receiver.purpose === "connection") {
              receiver.failed = true;
              receiver.reply?.()?.close({
                code: "ERR_CONNECTION_RESET",
                message: error instanceof Error ? error.message : String(error),
              });
              return;
            }
          }
          if (this.receivers.get(id) === receiver) this.grant(id, receiver, data.length);
        });
        return;
      }
      case "Channel.Credit": {
        this.senders.get(id)?.grant(Number(payload.bytes));
        return;
      }
      case "Channel.Close": {
        const receiver = this.receivers.get(id);
        if (!receiver) throw new FrameRefusal(`channel ${id} closed without being open`);
        this.receivers.delete(id);
        const error = payload.error as { code: string; message: string } | undefined;
        void receiver.queue.then(() => receiver.sink.end(error));
        return;
      }
    }
  }

  private grant(id: string, receiver: Receiver, bytes: number): void {
    if (bytes <= 0) return;
    receiver.outstanding += bytes;
    this.link.notify("Channel.Credit", { session: this.link.session, channelId: id, bytes });
  }

  /** The link is gone: every receiver ends abnormally, every sender fails. */
  closeAll(error: Error): void {
    const reason = { code: "ERR_CHILD_PROCESS_EXITED", message: error.message };
    for (const receiver of this.receivers.values()) void receiver.queue.then(() => receiver.sink.end(reason));
    this.receivers.clear();
    for (const sender of [...this.senders.values()]) sender.fail(error);
    this.senders.clear();
  }
}
