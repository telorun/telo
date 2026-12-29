import { createHash } from "node:crypto";
import type { HeldSource } from "./held-source.js";

/** What a put refuses its source for, each answering the error raised. */
export interface SourceRefusals {
  notBytes(value: unknown): Error;
  tooLarge(maxBytes: number): Error;
}

/**
 * The source a store is handed: every chunk is checked to be bytes, counted,
 * hashed and held to the bound as it passes. Its `return()` changes nothing —
 * a store may call it at any time, and the source stays the operation's to
 * release — so a source a store left unfinished is still read on from there.
 */
export class MeasuredSource implements AsyncIterableIterator<Uint8Array> {
  private bytes = 0;
  private readonly hash = createHash("sha256");
  private digest: string | undefined;

  constructor(
    private readonly held: HeldSource,
    private readonly maxBytes: number | undefined,
    private readonly refuse: SourceRefusals,
  ) {}

  async next(): Promise<IteratorResult<Uint8Array>> {
    const pulled = await this.held.next();
    if (pulled.done) return { done: true, value: undefined };
    const chunk = this.byteChunk(pulled.value);
    if (this.maxBytes !== undefined && this.bytes + chunk.byteLength > this.maxBytes) {
      throw this.refuse.tooLarge(this.maxBytes);
    }
    this.bytes += chunk.byteLength;
    this.hash.update(chunk);
    return { done: false, value: chunk };
  }

  async return(): Promise<IteratorResult<Uint8Array>> {
    return { done: true, value: undefined };
  }

  [Symbol.asyncIterator](): this {
    return this;
  }

  /** Reads what is left, so `size` and `sha256` are the whole source's. */
  async finish(): Promise<void> {
    while (!(await this.next()).done);
  }

  /** Content bytes that passed so far. */
  get size(): number {
    return this.bytes;
  }

  /** Lower-case hex digest of the whole source: read once it has ended. */
  get sha256(): string {
    return (this.digest ??= this.hash.digest("hex"));
  }

  private byteChunk(value: unknown): Uint8Array {
    if (value instanceof Uint8Array) return value;
    if (ArrayBuffer.isView(value)) {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
    throw this.refuse.notBytes(value);
  }
}
