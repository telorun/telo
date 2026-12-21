import { randomBytes } from "node:crypto";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** 128 random bits need 22 base-62 digits. */
const DIGITS = 22;

/** A fresh message id: `msg_` and 128 random bits in base 62, fixed width. */
export function mintMessageId(): string {
  let value = BigInt(`0x${randomBytes(16).toString("hex")}`);
  let digits = "";
  for (let i = 0; i < DIGITS; i++) {
    digits = BASE62[Number(value % 62n)] + digits;
    value /= 62n;
  }
  return `msg_${digits}`;
}

/**
 * The first string after every one starting with `prefix`, in code-point order,
 * or undefined when there is none. A store selects a prefix's ids as
 * `id >= prefix AND id < idPrefixEnd(prefix)` under a binary collation.
 */
export function idPrefixEnd(prefix: string): string | undefined {
  const points = Array.from(prefix, (char) => char.codePointAt(0)!);
  while (points.length > 0) {
    const last = points.pop()!;
    if (last === 0x10ffff) continue;
    // The surrogate range holds no code point, so it is stepped over.
    return String.fromCodePoint(...points, last === 0xd7ff ? 0xe000 : last + 1);
  }
  return undefined;
}
