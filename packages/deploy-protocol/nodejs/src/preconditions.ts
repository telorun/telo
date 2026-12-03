/** `"7"`: the `ETag` of a version, and what `If-Match` carries. */
export function etagOf(version: number): string {
  return `"${version}"`;
}

/** The version a tag names, the weak form included; `null` for anything else, `*` included. */
export function versionOfEtag(tag: string): number | null {
  const version = /^(?:W\/)?"(0|[1-9]\d{0,14})"$/.exec(tag.trim())?.[1];
  return version === undefined ? null : Number(version);
}

/** 1 to 255 printable ASCII characters. */
export function isIdempotencyKey(key: string): boolean {
  return /^[\x20-\x7e]{1,255}$/.test(key);
}
