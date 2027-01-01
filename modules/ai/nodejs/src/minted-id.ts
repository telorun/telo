import { randomBytes } from "node:crypto";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** `prefix` and 128 random bits as 22 base-62 characters. */
export function mintId(prefix: string): string {
  let rest = BigInt(`0x${randomBytes(16).toString("hex")}`);
  let text = "";
  for (let i = 0; i < 22; i++) {
    text = BASE62[Number(rest % 62n)] + text;
    rest /= 62n;
  }
  return `${prefix}${text}`;
}
