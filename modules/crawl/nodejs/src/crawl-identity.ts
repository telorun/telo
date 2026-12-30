import { createHash, randomBytes } from "node:crypto";
import { writeUrlText, type UrlValue } from "@telorun/sdk";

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

/** What a page of a run is asked for with, normalized; with a `body` it is a POST. */
export interface CrawlRequest {
  readonly url: UrlValue;
  readonly body?: string;
  readonly contentType?: string;
}

/**
 * The key two requests share exactly when they are one page: the unpadded
 * base64url SHA-256 of the URL's text, and of its content type and body when it
 * has one. No URL text holds a line break, so the two never meet.
 */
export function requestKeyOf(request: CrawlRequest): string {
  const url = writeUrlText(request.url);
  const identity = request.body === undefined ? url : `${url}\n${JSON.stringify([request.contentType, request.body])}`;
  return createHash("sha256").update(identity, "utf8").digest("base64url");
}

/** The prefix every frontier entry of one run has. */
export function runPrefix(site: string, run: string): string {
  return `${site}/${run}/`;
}

/** The frontier id of a request in a run, so one request is one entry per run. */
export function entryId(site: string, run: string, requestKey: string): string {
  return `${runPrefix(site, run)}${requestKey}`;
}
