import { createHash, randomBytes } from "node:crypto";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** A fresh public id: the prefix and 22 random base-62 characters (131 bits). */
export function newPublicId(prefix: "sit_" | "run_" | "prv_" | "prp_"): string {
  let value = BigInt(`0x${randomBytes(17).toString("hex")}`);
  let text = "";
  for (let i = 0; i < 22; i++) {
    text += BASE62[Number(value % 62n)];
    value /= 62n;
  }
  return prefix + text;
}

/** A normalized URL's key: the unpadded base64url SHA-256 of its text. */
export function urlKeyOf(url: string): string {
  return createHash("sha256").update(url, "utf8").digest("base64url");
}

/** The prefix every frontier entry of one run has. */
export function runPrefix(site: string, run: string): string {
  return `${site}/${run}/`;
}

/** The frontier id of a URL in a run, so one URL is one entry per run. */
export function entryId(site: string, run: string, urlKey: string): string {
  return `${runPrefix(site, run)}${urlKey}`;
}
