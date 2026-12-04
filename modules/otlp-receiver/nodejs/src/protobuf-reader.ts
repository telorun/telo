import { OtlpDecodeError } from "./otlp-decode-error.js";

/**
 * The protobuf wire format's reading half, over exactly the encodings OTLP's
 * messages use. A message is read into its fields in order; the typed readers
 * below take a field's value as the schema declares it. Every length and every
 * nesting level is checked against the bytes at hand, so a hostile body costs
 * no more than its own size.
 */

export interface Field {
  number: number;
  wire: 0 | 1 | 2 | 5;
  /** A varint's value; an unsigned 64-bit number. */
  varint?: bigint;
  /** A fixed32's or fixed64's bytes, or a length-delimited field's payload. */
  bytes?: Uint8Array;
}

/** Every field of one message, in wire order. */
export function readFields(body: Uint8Array): Field[] {
  const fields: Field[] = [];
  let at = 0;
  const varint = (): bigint => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      if (at >= body.length) throw new OtlpDecodeError("protobuf body is truncated inside a varint");
      const byte = body[at++]!;
      value |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return value & 0xffff_ffff_ffff_ffffn;
    }
    throw new OtlpDecodeError("protobuf body holds a varint longer than ten bytes");
  };
  while (at < body.length) {
    const key = varint();
    const number = Number(key >> 3n);
    const wire = Number(key & 7n);
    if (number === 0) throw new OtlpDecodeError("protobuf body holds a field number 0");
    if (wire === 0) fields.push({ number, wire, varint: varint() });
    else if (wire === 1 || wire === 5) {
      const size = wire === 1 ? 8 : 4;
      if (at + size > body.length) throw new OtlpDecodeError("protobuf body is truncated inside a fixed-width field");
      fields.push({ number, wire, bytes: body.subarray(at, at + size) });
      at += size;
    } else if (wire === 2) {
      const length = varint();
      if (length > BigInt(body.length - at)) throw new OtlpDecodeError("protobuf body is truncated inside a length-delimited field");
      fields.push({ number, wire, bytes: body.subarray(at, at + Number(length)) });
      at += Number(length);
    } else {
      throw new OtlpDecodeError(`protobuf body holds the unsupported wire type ${wire}`);
    }
  }
  return fields;
}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export const asString = (field: Field): string => {
  expectWire(field, 2);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(field.bytes);
  } catch {
    throw new OtlpDecodeError(`field ${field.number} holds text that is not UTF-8`);
  }
};

export const asDouble = (field: Field): number => {
  expectWire(field, 1);
  return view(field.bytes!).getFloat64(0, true);
};

/** A `fixed64` or `uint64` as an unsigned bigint. */
export const asUint64 = (field: Field): bigint => {
  if (field.wire === 1) return view(field.bytes!).getBigUint64(0, true);
  expectWire(field, 0);
  return field.varint!;
};

/** An `sfixed64` or `int64` as a signed bigint. */
export const asInt64 = (field: Field): bigint => {
  if (field.wire === 1) return view(field.bytes!).getBigInt64(0, true);
  expectWire(field, 0);
  return BigInt.asIntN(64, field.varint!);
};

export const asInt32 = (field: Field): number => {
  expectWire(field, 0);
  return Number(BigInt.asIntN(32, field.varint!));
};

/** An `sint32`: zigzag. */
export const asSint32 = (field: Field): number => {
  expectWire(field, 0);
  const n = Number(field.varint! & 0xffff_ffffn);
  return (n >>> 1) ^ -(n & 1);
};

export const asBool = (field: Field): boolean => {
  expectWire(field, 0);
  return field.varint! !== 0n;
};

export const asBytes = (field: Field): Uint8Array => {
  expectWire(field, 2);
  return field.bytes!;
};

export const asMessage = (field: Field): Field[] => readFields(asBytes(field));

/** A repeated `fixed64` / `double`, packed or one field per element, flattened over the fields of its number. */
export function packedFixed64(fields: Field[], number: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const field of fields) {
    if (field.number !== number) continue;
    if (field.wire === 1) out.push(field.bytes!);
    else if (field.wire === 2) {
      if (field.bytes!.length % 8 !== 0) throw new OtlpDecodeError(`field ${number} is a packed list whose length is not a multiple of 8`);
      for (let at = 0; at < field.bytes!.length; at += 8) out.push(field.bytes!.subarray(at, at + 8));
    } else throw new OtlpDecodeError(`field ${number} has the wrong wire type`);
  }
  return out;
}

/** A repeated `uint64`, packed or one field per element. */
export function packedVarint(fields: Field[], number: number): bigint[] {
  const out: bigint[] = [];
  for (const field of fields) {
    if (field.number !== number) continue;
    if (field.wire === 0) out.push(field.varint!);
    else if (field.wire === 2) for (const inner of readVarints(field.bytes!)) out.push(inner);
    else throw new OtlpDecodeError(`field ${number} has the wrong wire type`);
  }
  return out;
}

function readVarints(body: Uint8Array): bigint[] {
  const out: bigint[] = [];
  let at = 0;
  while (at < body.length) {
    let value = 0n;
    let shift = 0n;
    for (;;) {
      if (at >= body.length || shift > 63n) throw new OtlpDecodeError("packed varint list is truncated");
      const byte = body[at++]!;
      value |= BigInt(byte & 0x7f) << shift;
      shift += 7n;
      if ((byte & 0x80) === 0) break;
    }
    out.push(value);
  }
  return out;
}

export const doubleOf = (bytes: Uint8Array): number => view(bytes).getFloat64(0, true);
export const uint64Of = (bytes: Uint8Array): bigint => view(bytes).getBigUint64(0, true);

function expectWire(field: Field, wire: 0 | 1 | 2): void {
  if (field.wire !== wire) throw new OtlpDecodeError(`field ${field.number} has wire type ${field.wire}, expected ${wire}`);
}

/** The unsigned bytes of a varint, for the endpoint's own small messages. */
export function varintBytes(value: bigint): number[] {
  const out: number[] = [];
  let rest = BigInt.asUintN(64, value);
  while (rest > 0x7fn) {
    out.push(Number(rest & 0x7fn) | 0x80);
    rest >>= 7n;
  }
  out.push(Number(rest));
  return out;
}
