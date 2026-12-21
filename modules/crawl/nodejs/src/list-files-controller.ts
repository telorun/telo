import {
  celTimestamp,
  integerInput,
  isCelTimestamp,
  readUrlText,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { decodeCursor, encodeCursor } from "./listing-cursor.js";
import { cursorInvalid } from "./run-view.js";
import { isSiteRegistry, type SiteRegistry } from "./site-registry.js";
import { inTransaction } from "./site-store-guard.js";
import { refusalError } from "./site-runs.js";
import type { FileLink, StoredFile } from "./site-store-contract.js";

const DEFAULT_LIMIT = 25;

interface ListFilesManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
}

interface ListFilesInputs {
  name: string;
  mediaTypes?: string[];
  gone?: boolean;
  cursor?: string;
  limit?: unknown;
}

interface FilePosition {
  firstSeenAt: CelTimestamp;
  urlKey: string;
}

/** A link as `Crawl.Link` answers it; its URL text was normalized when it was recorded. */
function linkView(link: FileLink | null): Record<string, unknown> | null {
  if (!link) return null;
  const reading = readUrlText(link.url);
  if (!("value" in reading)) return null;
  return { url: reading.value, text: link.text, rel: link.rel, nofollow: link.nofollow };
}

function fileView(file: StoredFile): Record<string, unknown> {
  return {
    url: file.url,
    mediaType: file.mediaType,
    size: file.size,
    fileName: file.fileName,
    lastModified: file.lastModified,
    referrer: file.referrer,
    link: linkView(file.link),
    firstSeenAt: file.firstSeenAt,
    lastSeenAt: file.lastSeenAt,
    lastRun: file.lastRun,
    changedAt: file.changedAt,
    goneAt: file.goneAt,
  };
}

/** A page of the files one site links to, newest first seen first, of the media types and the presence asked for. */
class ListFiles implements ResourceInstance<ListFilesInputs, Record<string, unknown>> {
  constructor(private readonly registry: SiteRegistry) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: ListFilesInputs, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    const registry = this.registry;
    const name = inputs.name;
    const mediaTypes = inputs.mediaTypes === undefined ? undefined : [...new Set(inputs.mediaTypes)].sort();
    const limit = integerInput(inputs.limit) ?? DEFAULT_LIMIT;
    const gone = inputs.gone;
    // A cursor holds a position in one listing: one site under one set of filters.
    const subject = ["Crawl.ListFiles", registry.registryName, name, mediaTypes ?? null, gone ?? null];
    let before: FilePosition | undefined;
    if (inputs.cursor !== undefined) {
      before = positionOf(decodeCursor(subject, inputs.cursor));
      if (!before) throw cursorInvalid(registry, `a listing of site '${name}''s files`);
    }
    const page = await inTransaction(
      registry.sites,
      async (tx) => {
        const row = await tx.site({ crawler: registry.registryName, name });
        if (!row) return undefined;
        const filter = { crawler: registry.registryName, site: row.id, ...(mediaTypes ? { mediaTypes } : {}), ...(gone !== undefined ? { gone } : {}) };
        const files = await tx.files({ ...filter, ...(before ? { before } : {}), limit: limit + 1 });
        const shown = files.slice(0, limit);
        const last = shown[shown.length - 1];
        return {
          files: shown.map(fileView),
          total: await tx.countFiles(filter),
          ...(files.length > limit && last
            ? {
                next: encodeCursor(subject, {
                  s: last.firstSeenAt.seconds.toString(),
                  n: last.firstSeenAt.nanos,
                  k: last.urlKey,
                }),
              }
            : {}),
        };
      },
      invokeCtx,
    );
    if (!page) throw refusalError(registry, { code: "ERR_CRAWL_SITE_NOT_FOUND", data: { name } });
    return page;
  }
}

function positionOf(tail: Record<string, unknown> | undefined): FilePosition | undefined {
  if (!tail) return undefined;
  const { s, n, k } = tail;
  if (typeof s !== "string" || !/^-?\d+$/.test(s) || typeof n !== "number" || !Number.isInteger(n) || typeof k !== "string") {
    return undefined;
  }
  const firstSeenAt = celTimestamp(BigInt(s), n);
  return isCelTimestamp(firstSeenAt) ? { firstSeenAt, urlKey: k } : undefined;
}

/** Crawl.ListFiles. */
export async function create(resource: ListFilesManifest, ctx: ResourceContext): Promise<ListFiles> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new ListFiles(ctx.resolveRef(resource.crawler, isSiteRegistry, () => `${describe}: 'crawler'`, "Crawl.SiteRegistry"));
}
