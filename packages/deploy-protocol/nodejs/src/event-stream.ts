/** One event of a stream: its cursor, and the text of its `data`. */
export interface StreamEvent {
  readonly id: string | null;
  readonly data: string;
}

/** A comment keeps a quiet stream open; a host sends one every this many milliseconds. */
export const KEEPALIVE_MS = 20_000;

export function encodeEvent(event: { readonly id?: string | number; readonly data: unknown }): string {
  const id = event.id === undefined ? "" : `id: ${event.id}\n`;
  if (/[\r\n\0]/.test(id.slice(0, -1))) throw new TypeError("an event's id holds no line break and no NUL");
  return `${id}data: ${JSON.stringify(event.data)}\n\n`;
}

export function encodeComment(text = "keepalive"): string {
  return `: ${text}\n\n`;
}

/**
 * Reads `text/event-stream` as it arrives (WHATWG): lines end in LF, CR or CRLF, a comment and an
 * unknown field are skipped, an event with no data is none, and one the stream was cut in is lost.
 * `lastEventId` is what `Last-Event-ID` resumes after; `push` returns the events completed.
 */
export class EventStreamDecoder {
  private readonly decoder = new TextDecoder();
  private rest = "";
  private data: string[] = [];
  private pendingId: string | null = null;
  lastEventId: string | null = null;

  push(chunk: Uint8Array): readonly StreamEvent[] {
    this.rest += this.decoder.decode(chunk, { stream: true });
    const events: StreamEvent[] = [];
    for (;;) {
      const at = this.rest.search(/[\r\n]/);
      // A CR that ends the text may be the first half of a CRLF.
      if (at === -1 || (this.rest[at] === "\r" && at === this.rest.length - 1)) return events;
      const line = this.rest.slice(0, at);
      this.rest = this.rest.slice(at + (this.rest.startsWith("\r\n", at) ? 2 : 1));
      const event = this.line(line);
      if (event) events.push(event);
    }
  }

  private line(line: string): StreamEvent | null {
    if (line === "") {
      const data = this.data;
      this.data = [];
      this.lastEventId = this.pendingId;
      return data.length === 0 ? null : { id: this.lastEventId, data: data.join("\n") };
    }
    const colon = line.indexOf(":");
    if (colon === 0) return null;
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "data") this.data.push(value);
    if (field === "id" && !value.includes("\0")) this.pendingId = value;
    return null;
  }
}
