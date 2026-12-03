import { createHash } from "node:crypto";

/**
 * `body` as it arrives, failing instead of ending when the bytes do not hash to
 * `expected`. Nothing is buffered, so a reader holds bytes before they are
 * verified and may act on them only once the stream has ended.
 */
export function verifiedBlobStream(
  body: ReadableStream<Uint8Array> | null,
  expected: string,
  mismatch: (received: string) => Error,
): ReadableStream<Uint8Array> {
  const hash = createHash("sha256");
  const reader = body?.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const chunk = await reader?.read();
        if (chunk?.value !== undefined) {
          hash.update(chunk.value);
          controller.enqueue(chunk.value);
          return;
        }
        const received = `sha256:${hash.digest("hex")}`;
        if (received === expected) controller.close();
        else controller.error(mismatch(received));
      },
      async cancel(reason) {
        await reader?.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}
