/**
 * What a collector's 2xx answer says about the request: `partial_success`, the
 * data points it kept out and why. Reads the JSON encoding and the one
 * protobuf field path (`partial_success.rejected_data_points` /
 * `.error_message`) the answer can hold.
 */

export interface PartialSuccess {
  rejectedDataPoints: number;
  errorMessage: string;
}

/** `undefined` when the body is not an OTLP metrics response in the encoding its content type names. */
export function readPartialSuccess(contentType: string, body: Uint8Array): PartialSuccess | undefined {
  return /json/i.test(contentType) ? fromJson(body) : fromProtobuf(body);
}

function fromJson(body: Uint8Array): PartialSuccess | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body).toString("utf8"));
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const partial = (parsed as { partialSuccess?: { rejectedDataPoints?: unknown; errorMessage?: unknown } }).partialSuccess;
  if (partial === undefined) return { rejectedDataPoints: 0, errorMessage: "" };
  const rejected = Number(partial.rejectedDataPoints ?? 0);
  if (!Number.isFinite(rejected)) return undefined;
  return { rejectedDataPoints: rejected, errorMessage: typeof partial.errorMessage === "string" ? partial.errorMessage : "" };
}

function fromProtobuf(body: Uint8Array): PartialSuccess | undefined {
  try {
    let result: PartialSuccess = { rejectedDataPoints: 0, errorMessage: "" };
    for (const field of fields(body)) {
      if (field.number === 1 && field.bytes) result = readPartial(field.bytes);
    }
    return result;
  } catch {
    return undefined;
  }
}

function readPartial(body: Uint8Array): PartialSuccess {
  const out: PartialSuccess = { rejectedDataPoints: 0, errorMessage: "" };
  for (const field of fields(body)) {
    if (field.number === 1 && field.varint !== undefined) out.rejectedDataPoints = Number(BigInt.asIntN(64, field.varint));
    if (field.number === 2 && field.bytes) out.errorMessage = Buffer.from(field.bytes).toString("utf8");
  }
  return out;
}

interface Field {
  number: number;
  varint?: bigint;
  bytes?: Uint8Array;
}

function* fields(body: Uint8Array): Generator<Field> {
  let at = 0;
  const varint = (): bigint => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      if (at >= body.length || shift > 63n) throw new Error("truncated varint");
      const byte = body[at++]!;
      value |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return value;
    }
  };
  while (at < body.length) {
    const key = Number(varint());
    const number = key >>> 3;
    const wire = key & 7;
    if (wire === 0) yield { number, varint: varint() };
    else if (wire === 2) {
      const length = Number(varint());
      if (at + length > body.length) throw new Error("truncated field");
      yield { number, bytes: body.subarray(at, at + length) };
      at += length;
    } else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else throw new Error(`unsupported wire type ${wire}`);
  }
}
