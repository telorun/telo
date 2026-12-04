import { decodeTypedFrame, encodeTypedFrame, type AnyValue } from "@telorun/sdk";
import type { SeriesDescriptor, StoredPoint } from "@telorun/metrics";

/** Drops members holding `undefined` (an optional `min`), which a frame refuses. */
function defined<T>(value: T): T {
  if (Array.isArray(value)) return value.map(defined) as T;
  if (value === null || typeof value !== "object" || value instanceof Uint8Array) return value;
  const out: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(value as Record<string, unknown>)) {
    if (member !== undefined) out[key] = defined(member);
  }
  return out as T;
}

export function encodeAttributes(attributes: Record<string, AnyValue>): string {
  return encodeTypedFrame(defined(attributes));
}

export function decodeAttributes(text: unknown): Record<string, AnyValue> {
  if (typeof text !== "string") throw new Error(`A stored series' attributes are ${typeof text}, not frame text.`);
  return decodeTypedFrame(text) as Record<string, AnyValue>;
}

/** The point as stored: everything but its attributes, which its series holds. */
export type StoredPointBody = Omit<StoredPoint, "attributes"> & { lastTimeUnixNano?: bigint };

export function encodePoint(point: StoredPoint | StoredPointBody): string {
  const body: Record<string, unknown> = { ...point };
  delete body.attributes;
  return encodeTypedFrame(defined(body));
}

export function decodePoint(text: unknown): StoredPointBody {
  if (typeof text !== "string") throw new Error(`A stored point is ${typeof text}, not frame text.`);
  return decodeTypedFrame(text) as StoredPointBody;
}

export type SeriesRowDescriptor = SeriesDescriptor;
