import { createHash } from "node:crypto";
import type { Extraction } from "@telorun/codec";
import { canonicalJson } from "./canonical-json.js";
import { isHtmlDefault } from "./media-types.js";

/**
 * What a page's result depends on, as paths into a site's definition: a page
 * record is reused only while the digest of these equals the one it was decided
 * under. `client` is not among them, so changing a route refetches nothing.
 */
export const RESULT_KEYS = [
  "scope",
  "links.selector",
  "links.follow",
  "links.filter",
  "links.inputs",
  "credential",
  "pageTypes",
  "render",
] as const;

/**
 * What a page type's extraction adds to its digest: its settings as plain JSON,
 * and the media types it reads by default. HTML's own types are left out, so a
 * site reading HTML keeps the digest it had before a page type could read another.
 */
export function extractionParts(extraction: Extraction, settings: unknown): Record<string, unknown> {
  const mediaTypes = extraction.mediaTypes();
  return { extract: settings, ...(isHtmlDefault(mediaTypes) ? {} : { extractMediaTypes: [...mediaTypes] }) };
}

/** The digest of `definition`'s result keys, over plain JSON: unpadded base64url SHA-256 of its canonical text. */
export function resultDigest(definition: Readonly<Record<string, unknown>>): string {
  const picked: Record<string, unknown> = {};
  for (const key of RESULT_KEYS) {
    const value = key.split(".").reduce<unknown>(
      (at, segment) => (at !== null && typeof at === "object" ? (at as Record<string, unknown>)[segment] : undefined),
      definition,
    );
    if (value !== undefined) picked[key] = value;
  }
  return createHash("sha256").update(canonicalJson(picked), "utf8").digest("base64url");
}
