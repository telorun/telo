import { pipeline, Transform, type Readable } from "node:stream";

/** How much of a message is given to the connection at once. */
const PIECE_BYTES = 16 * 1024;

/**
 * How far one message got towards an SMTP server, kept for the whole send: the
 * library may move a send to another connection, so what was handed over before
 * is never forgotten. Its error does not tell — a connection dropped before the
 * message and one dropped before the final reply fail alike.
 *
 * The point of no return is the end-of-message marker, written once the encoded
 * message has been read to its end; a server holding no marker holds no message.
 */
export class HandOver {
  /** True once an end-of-message marker may have reached a server. */
  complete = false;
  /** True once the message started over after that, so a reply no longer speaks
   *  for every connection it was handed to. */
  unanswered = false;

  /**
   * Follow the encoded message as one connection reads it. Cut into pieces, since
   * an attachment arrives as one chunk, whose end would be read before the
   * connection had written any of it.
   */
  follow(encoded: Readable): Readable {
    if (this.complete) this.unanswered = true;
    const pieces = new Transform({
      transform(chunk: Buffer, encoding, done) {
        for (let at = 0; at < chunk.length; at += PIECE_BYTES) this.push(chunk.subarray(at, at + PIECE_BYTES));
        done();
      },
    });
    // Ahead of the listener that writes the marker, since nothing reads the
    // stream before this returns it.
    pieces.once("end", () => {
      this.complete = true;
    });
    // A failure reaches the connection as the returned stream's own error.
    return pipeline(encoded, pieces, () => {});
  }
}
