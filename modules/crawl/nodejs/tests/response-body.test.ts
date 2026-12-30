import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { abandonBody, fileNameOf, ResponseBody } from "../src/response-body.js";

/** A streamed body of `chunks` chunks of `size` bytes, counting how many were pulled and whether it was ended. */
function streamed(chunks: number, size: number) {
  const seen = { pulled: 0, ended: false };
  const body = {
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<IteratorResult<Uint8Array>> {
          if (seen.pulled === chunks) return { done: true, value: undefined };
          seen.pulled++;
          return { done: false, value: new Uint8Array(size).fill(seen.pulled) };
        },
        async return(): Promise<IteratorResult<Uint8Array>> {
          seen.ended = true;
          return { done: true, value: undefined };
        },
      };
    },
  };
  return { body, seen };
}

describe("a file's leading bytes", () => {
  it("are read no further than the window, and the rest of the body is abandoned unread", async () => {
    const { body, seen } = streamed(100, 1000);
    const response = new ResponseBody(body);
    const leading = await response.leading();
    response.abandon();
    expect(leading.bytes.byteLength).toBe(4096);
    expect(leading.ended).toBe(false);
    expect(seen).toEqual({ pulled: 5, ended: true });
  });

  it("are the whole body when it ends within the window", async () => {
    const { body, seen } = streamed(3, 1000);
    const leading = await new ResponseBody(body).leading();
    expect([leading.bytes.byteLength, leading.ended, seen.ended]).toEqual([3000, true, false]);
  });
});

describe("a body read whole", () => {
  it("goes on from its leading bytes, up to its bound to the byte", async () => {
    const { body, seen } = streamed(6, 1000);
    const response = new ResponseBody(body);
    await response.leading();
    const read = await response.upTo(6000);
    expect([read.whole, read.bytes.byteLength, read.bytes[0], read.bytes[5999], seen.pulled]).toEqual([true, 6000, 1, 6, 6]);
  });

  it("is no whole body one byte past its bound, and is abandoned there", async () => {
    const { body, seen } = streamed(100, 1000);
    const read = await new ResponseBody(body).upTo(5999);
    expect([read.whole, read.bytes.byteLength, seen.ended]).toEqual([false, 5999, true]);
  });
});

// No `once(stream, "close")` below: it would listen for `error` too, and hide one nobody takes.
const closed = (stream: PassThrough) => new Promise<void>((resolve) => stream.on("close", () => resolve()));

describe("an abandoned stream", () => {
  it("is destroyed by the bytes it holds", async () => {
    const stream = new PassThrough();
    stream.write("part");
    const gone = closed(stream);
    abandonBody(stream);
    await gone;
    expect(stream.destroyed).toBe(true);
  });

  it("raises nothing when it fails before a byte arrived", async () => {
    const stream = new PassThrough();
    const gone = closed(stream);
    abandonBody(stream);
    stream.destroy(new Error("connection reset"));
    await gone;
  });
});

describe("a file's name", () => {
  it("is read from Content-Disposition, the encoded form first", () => {
    expect(fileNameOf(`attachment; filename="minutes.pdf"`)).toBe("minutes.pdf");
    expect(fileNameOf(`attachment; filename="plain.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf`)).toBe("résumé.pdf");
    expect(fileNameOf("inline")).toBeNull();
    expect(fileNameOf(undefined)).toBeNull();
  });
});
