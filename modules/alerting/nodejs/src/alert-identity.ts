import { createHash } from "node:crypto";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** A label set's canonical text: keys sorted, as JSON. One identity, one text. */
export function canonicalLabels(labels: Record<string, string>): string {
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(labels).sort()) sorted[key] = labels[key]!;
  return JSON.stringify(sorted);
}

function digest(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}

/** 22 base62 characters of a digest — 131 bits, the width of every public id here. */
function base62Of(bytes: Buffer): string {
  let n = BigInt(`0x${bytes.subarray(0, 17).toString("hex")}`);
  let out = "";
  for (let i = 0; i < 22; i++) {
    out = BASE62[Number(n % 62n)] + out;
    n /= 62n;
  }
  return out;
}

/** The label set's fingerprint: 16 hex characters, as alert managers show it. */
export function fingerprintOf(labels: Record<string, string>): string {
  return digest(canonicalLabels(labels)).subarray(0, 8).toString("hex");
}

/** An alert's id: one per label set, the same for every episode. */
export function alertIdOf(labels: Record<string, string>): string {
  return `alt_${base62Of(digest(`alert\n${canonicalLabels(labels)}`))}`;
}

/** A group's id, from the route it was made for and its group labels. */
export function groupIdOf(route: string, labels: Record<string, string>): string {
  return `agr_${base62Of(digest(`group\n${route}\n${canonicalLabels(labels)}`))}`;
}

/** A notification's id: the same for a flush replayed after a rollback, so enqueueing it twice stores it once. */
export function notificationIdOf(group: string, flush: number, receiver: string, integration: string): string {
  return `ntf_${base62Of(digest(`notification\n${group}\n${flush}\n${receiver}\n${integration}`))}`;
}

/** A fresh silence id, made at the instant `now` (epoch milliseconds, read through `ctx.now()`). */
export function newSilenceId(now: number): string {
  return `sil_${base62Of(digest(`silence\n${crypto.randomUUID()}\n${now}`))}`;
}
