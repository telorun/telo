/**
 * The protobuf wire format's writing half — just the scalar and length-delimited
 * encodings OTLP's messages use, so an exporter needs no schema compiler and no
 * dependency. Fields are written in the order the caller names them; a message is
 * encoded to bytes first and then length-delimited into its parent.
 */

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LENGTH_DELIMITED = 2;

const UINT64_MASK = (1n << 64n) - 1n;
const textEncoder = new TextEncoder();

export class ProtobufWriter {
  #chunks: Uint8Array[] = [];
  #length = 0;

  #push(chunk: Uint8Array): void {
    this.#chunks.push(chunk);
    this.#length += chunk.length;
  }

  #varint(value: bigint): void {
    let rest = value & UINT64_MASK;
    const bytes: number[] = [];
    while (rest > 0x7fn) {
      bytes.push(Number(rest & 0x7fn) | 0x80);
      rest >>= 7n;
    }
    bytes.push(Number(rest));
    this.#push(Uint8Array.from(bytes));
  }

  #tag(field: number, wire: number): void {
    this.#varint(BigInt((field << 3) | wire));
  }

  /** An int32, int64, uint32 or uint64 field; a negative value is its 64-bit two's complement. */
  int(field: number, value: bigint | number): this {
    this.#tag(field, WIRE_VARINT);
    this.#varint(whole(value));
    return this;
  }

  bool(field: number, value: boolean): this {
    return this.int(field, value ? 1 : 0);
  }

  /** An sint32 field: zigzag, so small negative numbers stay small. */
  sint32(field: number, value: number): this {
    return this.int(field, BigInt((value << 1) ^ (value >> 31)) & 0xffffffffn);
  }

  fixed64(field: number, value: bigint | number): this {
    this.#tag(field, WIRE_FIXED64);
    this.#push(fixed64Bytes(whole(value)));
    return this;
  }

  double(field: number, value: number): this {
    this.#tag(field, WIRE_FIXED64);
    this.#push(doubleBytes(value));
    return this;
  }

  string(field: number, value: string): this {
    return this.bytes(field, textEncoder.encode(value));
  }

  bytes(field: number, value: Uint8Array): this {
    this.#tag(field, WIRE_LENGTH_DELIMITED);
    this.#varint(BigInt(value.length));
    this.#push(value);
    return this;
  }

  /** A nested message, written by `build` into a writer of its own. */
  message(field: number, build: (writer: ProtobufWriter) => void): this {
    const inner = new ProtobufWriter();
    build(inner);
    return this.bytes(field, inner.finish());
  }

  /** A packed `repeated fixed64` field; nothing is written for an empty list. */
  packedFixed64(field: number, values: readonly (bigint | number)[]): this {
    if (values.length === 0) return this;
    return this.bytes(field, concat(values.map((v) => fixed64Bytes(whole(v)))));
  }

  packedDouble(field: number, values: readonly number[]): this {
    if (values.length === 0) return this;
    return this.bytes(field, concat(values.map(doubleBytes)));
  }

  /** A packed `repeated uint64` field. */
  packedVarint(field: number, values: readonly (bigint | number)[]): this {
    if (values.length === 0) return this;
    const inner = new ProtobufWriter();
    for (const value of values) inner.#varint(whole(value));
    return this.bytes(field, inner.finish());
  }

  finish(): Uint8Array {
    return concat(this.#chunks, this.#length);
  }
}

function fixed64Bytes(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value & UINT64_MASK, true);
  return out;
}

function doubleBytes(value: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, value, true);
  return out;
}

function concat(chunks: readonly Uint8Array[], length = chunks.reduce((total, chunk) => total + chunk.length, 0)): Uint8Array {
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** A count or integer as a bigint; a fractional number is truncated, as every OTLP count is whole. */
function whole(value: bigint | number): bigint {
  return typeof value === "bigint" ? value : BigInt(Math.trunc(value));
}
