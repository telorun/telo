/** One strong entity-tag: quoted, printable ASCII, holding no quote or space. */
const STRONG_TAG = /^"[!#-~]*"$/;

/**
 * The elements of an `If-Match` field value, read as `Crud.Api` reads one:
 * separated by commas, trimmed, compared as written. A comma inside a quoted
 * tag belongs to it — how a store mints its tags is its own.
 */
function elements(ifMatch: string): string[] {
  return (ifMatch.match(/(?:"[^"]*"|[^,])+/g) ?? []).map((element) => element.trim());
}

/** The one strong tag a field value is, or nothing when it is `*`, a list or
 *  anything else a store is never handed. */
export function singleStrongTag(ifMatch: string): string | undefined {
  const [tag, ...rest] = elements(ifMatch);
  return tag !== undefined && rest.length === 0 && STRONG_TAG.test(tag) ? tag : undefined;
}

/** Whether a blob whose strong entity-tag is `etag` satisfies the field value: a
 *  listed tag equal to it, or `*`. A weak tag (`W/"…"`) equals no strong one. */
export function satisfies(ifMatch: string, etag: string): boolean {
  return elements(ifMatch).some((element) => element === "*" || element === etag);
}
