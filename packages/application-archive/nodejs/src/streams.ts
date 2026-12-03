import { malformed } from "./errors.js";

/** Bytes arriving over time: a web stream, or anything async-iterable (a Node `Readable`). */
export type ByteStream = ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>;

function isWebStream(source: ByteStream): source is ReadableStream<Uint8Array> {
  return typeof (source as ReadableStream<Uint8Array>).getReader === "function";
}

/** The chunks of a source in order; leaving the loop early cancels the source. */
export async function* chunksOf(source: ByteStream): AsyncGenerator<Uint8Array, void, undefined> {
  if (!isWebStream(source)) {
    yield* source;
    return;
  }
  const reader = source.getReader();
  let done = false;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) {
        done = true;
        return;
      }
      yield next.value;
    }
  } finally {
    if (!done) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** A web stream over an async generator; cancelling it runs the generator's `finally`. */
export function streamOf(generator: AsyncGenerator<Uint8Array, void, undefined>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await generator.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await generator.return();
    },
  });
}

/** Passes bytes through, calling `onChunk` for each; throwing from it errors the stream. */
export function observing(source: ByteStream, onChunk: (chunk: Uint8Array) => void): ReadableStream<Uint8Array> {
  const iterator = chunksOf(source);
  return streamOf(
    (async function* () {
      try {
        for await (const chunk of iterator) {
          onChunk(chunk);
          yield chunk;
        }
      } finally {
        await iterator.return();
      }
    })(),
  );
}

export function gzipped(source: ByteStream): ReadableStream<Uint8Array> {
  const input = isWebStream(source) ? source : streamOf(chunksOf(source));
  return input.pipeThrough(new CompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>);
}

export function gunzipped(source: ByteStream): ReadableStream<Uint8Array> {
  const input = isWebStream(source) ? source : streamOf(chunksOf(source));
  return input.pipeThrough(new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>);
}

/** Reads a stream by exact sizes without holding more than the chunk in hand. */
export class ByteCursor {
  private readonly chunks: AsyncGenerator<Uint8Array, void, undefined>;
  private current: Uint8Array = new Uint8Array(0);
  private at = 0;
  private finished = false;

  constructor(source: ByteStream) {
    this.chunks = chunksOf(source);
  }

  private async fill(): Promise<boolean> {
    while (this.at >= this.current.length) {
      if (this.finished) return false;
      const next = await this.chunks.next();
      if (next.done) {
        this.finished = true;
        return false;
      }
      this.current = next.value;
      this.at = 0;
    }
    return true;
  }

  /** Up to `limit` of the bytes in hand, pulling a chunk when none is; `null` at the end. */
  async take(limit: number): Promise<Uint8Array | null> {
    if (!(await this.fill())) return null;
    const piece = this.current.subarray(this.at, this.at + limit);
    this.at += piece.length;
    return piece;
  }

  /** Exactly `size` bytes, copied; the end before then is a truncated archive. */
  async exact(size: number): Promise<Uint8Array> {
    const out = new Uint8Array(size);
    let filled = 0;
    while (filled < size) {
      const piece = await this.take(size - filled);
      if (piece === null) throw malformed("truncated", "The archive ends inside an entry.");
      out.set(piece, filled);
      filled += piece.length;
    }
    return out;
  }

  /** Like `exact`, but `null` when the stream ends before the first byte. */
  async exactOrEnd(size: number): Promise<Uint8Array | null> {
    if (!(await this.fill())) return null;
    return this.exact(size);
  }

  async atEnd(): Promise<boolean> {
    return !(await this.fill());
  }

  async close(): Promise<void> {
    await this.chunks.return();
  }
}
