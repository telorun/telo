import { varintBytes } from "./protobuf-reader.js";

/**
 * The bodies the endpoint answers with, in the encoding the request used:
 * `ExportMetricsServiceResponse` (with `partial_success` when data points were
 * kept out) and `google.rpc.Status` for a failure (OTLP/HTTP).
 */

export type Encoding = "protobuf" | "json";

export const CONTENT_TYPE: Record<Encoding, string> = {
  protobuf: "application/x-protobuf",
  json: "application/json",
};

/** `google.rpc.Code` values the endpoint reports. */
export const RPC_INVALID_ARGUMENT = 3;
export const RPC_RESOURCE_EXHAUSTED = 8;
export const RPC_INTERNAL = 13;
export const RPC_UNAVAILABLE = 14;

const text = new TextEncoder();

function field(number: number, wire: number, payload: Uint8Array | number[]): number[] {
  return [...varintBytes(BigInt((number << 3) | wire)), ...payload];
}

function lengthDelimited(number: number, payload: Uint8Array | number[]): number[] {
  return field(number, 2, [...varintBytes(BigInt(payload.length)), ...payload]);
}

export function successBody(encoding: Encoding, rejectedDataPoints: number, errorMessage: string): Buffer {
  if (rejectedDataPoints === 0) return encoding === "json" ? Buffer.from("{}") : Buffer.alloc(0);
  if (encoding === "json") {
    return Buffer.from(JSON.stringify({ partialSuccess: { rejectedDataPoints: String(rejectedDataPoints), errorMessage } }));
  }
  const partial = [...field(1, 0, varintBytes(BigInt(rejectedDataPoints))), ...lengthDelimited(2, text.encode(errorMessage))];
  return Buffer.from(lengthDelimited(1, partial));
}

export function statusBody(encoding: Encoding, code: number, message: string): Buffer {
  if (encoding === "json") return Buffer.from(JSON.stringify({ code, message }));
  return Buffer.from([...field(1, 0, varintBytes(BigInt(code))), ...lengthDelimited(2, text.encode(message))]);
}
