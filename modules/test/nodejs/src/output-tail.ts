/** The most output one test keeps, in bytes: its last stdout and stderr in arrival order. */
export const RETAINED_OUTPUT_BYTES = 64 * 1024;

export interface RetainedOutput {
  text: string;
  /** Bytes cut from the front; `0` when nothing was cut. */
  droppedBytes: number;
}

/** The last {@link RETAINED_OUTPUT_BYTES} bytes written to it, memory bounded by that size. */
export class OutputTail {
  readonly #limit: number;
  #chunks: Buffer[] = [];
  #bytes = 0;
  #dropped = 0;

  constructor(limit: number = RETAINED_OUTPUT_BYTES) {
    this.#limit = limit;
  }

  push(text: string): void {
    let chunk = Buffer.from(text, "utf8");
    if (chunk.length >= this.#limit) {
      this.#dropped += this.#bytes + chunk.length - this.#limit;
      this.#chunks = [];
      this.#bytes = 0;
      chunk = chunk.subarray(chunk.length - this.#limit);
    }
    this.#chunks.push(chunk);
    this.#bytes += chunk.length;
    while (this.#bytes > this.#limit) {
      const over = this.#bytes - this.#limit;
      const first = this.#chunks[0]!;
      if (first.length <= over) {
        this.#chunks.shift();
        this.#bytes -= first.length;
        this.#dropped += first.length;
      } else {
        this.#chunks[0] = first.subarray(over);
        this.#bytes -= over;
        this.#dropped += over;
      }
    }
  }

  /** What is retained so far; a cut never starts inside a multi-byte character. */
  snapshot(): RetainedOutput {
    let bytes = Buffer.concat(this.#chunks);
    let dropped = this.#dropped;
    if (dropped > 0) {
      let skip = 0;
      while (skip < bytes.length && (bytes[skip]! & 0xc0) === 0x80) skip++;
      bytes = bytes.subarray(skip);
      dropped += skip;
    }
    return { text: bytes.toString("utf8"), droppedBytes: dropped };
  }
}

/** The leading marker a consumer writes before a cut tail. */
export function droppedMarker(droppedBytes: number): string {
  return `[… ${droppedBytes} earlier bytes dropped …]\n`;
}
