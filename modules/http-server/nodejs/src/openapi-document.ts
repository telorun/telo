/** The OpenAPI version every generated document declares; `QUERY` operations exist only from 3.2. */
export const OPENAPI_VERSION = "3.2.0";

type PathItems = Record<string, Record<string, unknown>>;

/** The extension an operation carries its declared media types under until the
 *  document is assembled: per status, each media type with the response entry
 *  holding its schema. */
const RESPONSE_MEDIA = "x-http-response-media";

/** The media types a status declares, each with the schema it declares. */
export type ResponseMedia = ReadonlyMap<string, Record<string, any> | undefined>;

/**
 * A route's schema for the document alone: a status declaring anything but one
 * schema'd `application/json` is collected as one response entry per schema, so
 * each is converted as any response schema is. {@link mergeResponseMedia}
 * brings them back together.
 */
export function documentingResponseMedia(schema: any, statuses: ReadonlyMap<number, ResponseMedia>): any {
  const response: Record<string, any> = { ...(schema?.response ?? {}) };
  const listed: Record<string, [string, string | null][]> = {};
  for (const [status, media] of statuses) {
    const headers = response[status]?.headers;
    const description = [...media.values()].find((each) => each?.description)?.description;
    response[status] = {
      type: "null",
      ...(description === undefined ? {} : { description }),
      ...(headers === undefined ? {} : { headers }),
    };
    listed[status] = [...media].map(([mediaType, declared], index) => {
      if (!declared) return [mediaType, null];
      const entry = `${status}#${index}`;
      response[entry] = declared;
      return [mediaType, entry];
    });
  }
  return { ...schema, response, [RESPONSE_MEDIA]: listed };
}

/** The collected document with each status listing the media types its route
 *  declares. */
export function mergeResponseMedia<T extends object>(document: T): T {
  const paths = (document as { paths?: PathItems }).paths ?? {};
  for (const item of Object.values(paths)) {
    for (const operation of Object.values(item)) {
      const listed = (operation as Record<string, unknown> | undefined)?.[RESPONSE_MEDIA];
      if (!listed) continue;
      const { responses } = operation as { responses: Record<string, { content?: Record<string, unknown> }> };
      for (const [status, media] of Object.entries(listed as Record<string, [string, string | null][]>)) {
        const content: Record<string, unknown> = {};
        for (const [mediaType, entry] of media) {
          content[mediaType] = (entry === null ? undefined : responses[entry]?.content?.["application/json"]) ?? {};
          if (entry !== null) delete responses[entry];
        }
        responses[status] = { ...responses[status], content };
      }
      delete (operation as Record<string, unknown>)[RESPONSE_MEDIA];
    }
  }
  return document;
}

/** The server's own document pass: the library's `normalize`d output with the
 *  version written and each `query` operation of the collected document kept,
 *  whatever the normalizer did with either. */
export function finalizeDocument(
  collected: Record<string, unknown>,
  normalized: Record<string, unknown>,
): Record<string, unknown> {
  const from = (collected.paths ?? {}) as PathItems;
  const paths: PathItems = { ...((normalized.paths ?? {}) as PathItems) };
  for (const [path, item] of Object.entries(from)) {
    if (item.query === undefined) continue;
    paths[path] = { ...(paths[path] ?? {}), query: item.query };
  }
  return { ...normalized, openapi: OPENAPI_VERSION, paths };
}
