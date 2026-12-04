import { createHash, randomBytes } from "node:crypto";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** 22 base62 characters of a digest — 131 bits. */
function base62Of(text: string): string {
  return base62(createHash("sha256").update(text).digest());
}

/** A fresh id: the prefix and 22 random base62 characters. */
export function mintedId(prefix: string): string {
  return `${prefix}_${base62(randomBytes(17))}`;
}

function base62(bytes: Buffer): string {
  let n = BigInt(`0x${bytes.subarray(0, 17).toString("hex")}`);
  let out = "";
  for (let i = 0; i < 22; i++) {
    out = BASE62[Number(n % 62n)] + out;
    n /= 62n;
  }
  return out;
}

/** A group's id on its store, derived from its name so every replica derives the same one. */
export function groupIdOf(name: string): string {
  return `rgp_${base62Of(`group\n${name}`)}`;
}

/** A rule's id within its group, derived from the group and the rule's name. */
export function ruleIdOf(group: string, name: string): string {
  return `rul_${base62Of(`rule\n${group}\n${name}`)}`;
}
