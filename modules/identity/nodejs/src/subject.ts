import { randomBytes } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const SUBJECT_CHARS = 22;

/** `usr_` and the base-62 text of 128 random bits, 22 characters. Never reused. */
export function mintSubject(): string {
  let rest = BigInt(`0x${randomBytes(16).toString("hex")}`);
  let out = "";
  while (rest > 0n) {
    out = ALPHABET[Number(rest % 62n)]! + out;
    rest /= 62n;
  }
  return `usr_${out.padStart(SUBJECT_CHARS, "0")}`;
}
