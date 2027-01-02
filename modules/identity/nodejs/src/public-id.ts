import { randomBytes } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ID_CHARS = 22;

/** `<prefix>_` and the base-62 text of 128 random bits, 22 characters. */
export function mintPublicId(prefix: string): string {
  let rest = BigInt(`0x${randomBytes(16).toString("hex")}`);
  let out = "";
  while (rest > 0n) {
    out = ALPHABET[Number(rest % 62n)]! + out;
    rest /= 62n;
  }
  return `${prefix}_${out.padStart(ID_CHARS, "0")}`;
}
