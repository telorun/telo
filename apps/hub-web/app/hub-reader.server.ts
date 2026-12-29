import {
  facetQuery,
  hiddenMatches,
  PAGE_SIZE,
  searchQuery,
  unappliedFilter,
  type CategoryFacet,
  type Dependent,
  type HiddenMatches,
  type Implementation,
  type ModuleHit,
  type ModulePage,
  type PublisherFacet,
  type SearchRequest,
} from "@/api";

/** How long the hub may stay silent — before its response headers, and between
 *  two body chunks — before the read is abandoned as unavailable. */
const SILENCE_MS = 10_000;

export type Unavailable = {
  kind: "unavailable";
  reason: "refused" | "silent" | "status" | "unreadable";
  detail: string;
};

export type ModuleRead = { kind: "found"; page: ModulePage } | { kind: "absent" } | Unavailable;

export interface CatalogueEntry {
  ref: string;
  latestVersion: string;
  seq: number;
}

export interface CataloguePage {
  modules: CatalogueEntry[];
  next: number | null;
}

export type CatalogueRead = { kind: "found"; page: CataloguePage } | Unavailable;

/** The first page of a listing, as the browser's own search would answer it. */
export interface ListingPage {
  hits: ModuleHit[];
  total: number;
  hidden: HiddenMatches;
}

/** `absent` is the hub refusing the category: no module declares it. */
export type ListingRead = { kind: "found"; page: ListingPage } | { kind: "absent" } | Unavailable;

export type CategoriesRead = { kind: "found"; categories: CategoryFacet[] } | Unavailable;

export type PublishersRead = { kind: "found"; publishers: PublisherFacet[] } | Unavailable;

export type ListRead<T> = { kind: "found"; items: T[] } | Unavailable;

/** `absent` is a version the hub holds no manifest for. */
export type ManifestRead = { kind: "found"; text: string } | { kind: "absent" } | Unavailable;

export interface HubReader {
  /** `GET /module`: everything a module page renders, in one call — keyed by
   *  ref rather than ranked, able to address a non-latest version, and carrying
   *  the full kind list. */
  readModule(ref: string, version: string): Promise<ModuleRead>;
  /** `GET /modules`: one page of the catalogue, ascending by `seq`. */
  readCatalogue(after: number, limit: number): Promise<CatalogueRead>;
  /** `GET /search/modules` with no query: the unranked first page — libraries
   *  and applications alike — of a category, of a publisher, or of everything. No query means the hub embeds
   *  nothing, so a crawler costs it one indexed read. */
  readListing(scope: { category: string; publisher: string }): Promise<ListingRead>;
  /** `GET /categories`: the facet a category page validates its slug against —
   *  of the default listing, or of one purpose's. A purpose the hub refuses has
   *  no categories. */
  readCategories(purpose?: string): Promise<CategoriesRead>;
  /** `GET /publishers`: the facet a publisher page validates its path against —
   *  of the default listing, or of one purpose's, as `readCategories`. */
  readPublishers(purpose?: string): Promise<PublishersRead>;
  /** `GET /dependents`: the modules importing a module. */
  readDependents(ref: string): Promise<ListRead<Dependent>>;
  /** `GET /implementations`: the kinds implementing a contract. */
  readImplementations(ref: string, kind: string): Promise<ListRead<Implementation>>;
  /** `GET /module/manifest`: one version's `telo.yaml`, as text. */
  readManifest(ref: string, version: string): Promise<ManifestRead>;
}

type Fetched = {
  kind: "response";
  status: number;
  /** The parsed JSON body, or why it could not be read. */
  body: () => Promise<unknown | Unavailable>;
  /** Drop a body the caller has no use for (a 404, an unexpected status). */
  cancel: () => Promise<void>;
};

function unavailable(reason: Unavailable["reason"], detail: string): Unavailable {
  return { kind: "unavailable", reason, detail };
}

function isUnavailable(value: unknown): value is Unavailable {
  return (
    typeof value === "object" && value !== null && (value as Unavailable).kind === "unavailable"
  );
}

/** One GET whose every wait — the headers, then each body chunk — is bounded by
 *  `SILENCE_MS`. The body is read only when the caller asks for it. */
async function get(url: URL): Promise<Fetched | Unavailable> {
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), SILENCE_MS);
  const target = `${url.origin}${url.pathname}`;

  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: "application/json" }, signal: controller.signal });
  } catch (err) {
    clearTimeout(timer);
    if (controller.signal.aborted) {
      return unavailable("silent", `${target}: no response headers within ${SILENCE_MS} ms`);
    }
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    return unavailable(
      "refused",
      `${target}: ${cause?.code ?? cause?.message ?? (err as Error).message}`,
    );
  }

  const body = async (): Promise<unknown | Unavailable> => {
    const chunks: Uint8Array[] = [];
    try {
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          clearTimeout(timer);
          timer = setTimeout(() => controller.abort(), SILENCE_MS);
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
        }
      }
    } catch (err) {
      if (controller.signal.aborted) {
        return unavailable("silent", `${target}: body stalled for ${SILENCE_MS} ms`);
      }
      return unavailable("unreadable", `${target}: body read failed: ${(err as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (err) {
      return unavailable("unreadable", `${target}: body is not JSON: ${(err as Error).message}`);
    }
  };

  const cancel = async (): Promise<void> => {
    clearTimeout(timer);
    await res.body?.cancel();
  };

  return { kind: "response", status: res.status, body, cancel };
}

function unexpectedStatus(url: URL, status: number): Unavailable {
  return unavailable("status", `${url.origin}${url.pathname}: answered ${status}`);
}

/** The page cannot render without the ref and version: everything else has a
 *  sensible empty rendering, but a missing ref or version would produce a
 *  broken import snippet and a version picker that navigates nowhere. */
function modulePage(url: URL, data: unknown): ModulePage | Unavailable {
  const page = (typeof data === "object" && data !== null ? data : {}) as Partial<ModulePage>;
  const module = page.module;
  if (typeof module?.ref !== "string" || typeof module?.version !== "string") {
    return unavailable("unreadable", `${url.origin}${url.pathname}: no module ref and version`);
  }
  return {
    module,
    kinds: Array.isArray(page.kinds) ? page.kinds : [],
    exportedResources: Array.isArray(page.exportedResources) ? page.exportedResources : [],
    versions: Array.isArray(page.versions)
      ? page.versions.filter((v): v is string => typeof v === "string")
      : [],
    application: page.application ?? null,
    imports: Array.isArray(page.imports) ? page.imports : [],
    dependents: typeof page.dependents === "number" ? page.dependents : 0,
  };
}

function cataloguePage(url: URL, data: unknown): CataloguePage | Unavailable {
  const page = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  const { modules, next } = page;
  const wellFormed =
    Array.isArray(modules) &&
    modules.every(
      (m) =>
        typeof m === "object" &&
        m !== null &&
        typeof (m as CatalogueEntry).ref === "string" &&
        typeof (m as CatalogueEntry).latestVersion === "string" &&
        Number.isSafeInteger((m as CatalogueEntry).seq),
    ) &&
    (next === null || Number.isSafeInteger(next));
  if (!wellFormed) {
    return unavailable("unreadable", `${url.origin}${url.pathname}: not a catalogue page`);
  }
  return { modules: modules as CatalogueEntry[], next: next as number | null };
}

export function createHubReader(origin: string): HubReader {
  /** One keyed list read: a route answering `{ <member>: [...] }`. */
  async function readList<T>(
    path: string,
    params: Record<string, string> | URLSearchParams,
    member: string,
    emptyStatuses: number[] = [],
  ): Promise<ListRead<T>> {
    const url = new URL(path, origin);
    url.search = new URLSearchParams(params).toString();
    const fetched = await get(url);
    if (isUnavailable(fetched)) return fetched;
    if (emptyStatuses.includes(fetched.status)) {
      await fetched.cancel();
      return { kind: "found", items: [] };
    }
    if (fetched.status !== 200) {
      await fetched.cancel();
      return unexpectedStatus(url, fetched.status);
    }
    const data = await fetched.body();
    if (isUnavailable(data)) return data;
    const list = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
    if (!Array.isArray(list[member])) {
      return unavailable("unreadable", `${url.origin}${url.pathname}: no ${member} list`);
    }
    return { kind: "found", items: list[member] as T[] };
  }

  return {
    readDependents: (ref) => readList("/dependents", { ref }, "dependents"),
    readImplementations: (ref, kind) => readList("/implementations", { ref, kind }, "implementations"),

    async readModule(ref, version) {
      const url = new URL("/module", origin);
      url.searchParams.set("ref", ref);
      if (version) url.searchParams.set("version", version);
      const fetched = await get(url);
      if (isUnavailable(fetched)) return fetched;
      if (fetched.status === 404) {
        await fetched.cancel();
        return { kind: "absent" };
      }
      if (fetched.status !== 200) {
        await fetched.cancel();
        return unexpectedStatus(url, fetched.status);
      }
      const data = await fetched.body();
      if (isUnavailable(data)) return data;
      const page = modulePage(url, data);
      return isUnavailable(page) ? page : { kind: "found", page };
    },

    async readCatalogue(after, limit) {
      const url = new URL("/modules", origin);
      url.searchParams.set("after", String(after));
      url.searchParams.set("limit", String(limit));
      const fetched = await get(url);
      if (isUnavailable(fetched)) return fetched;
      if (fetched.status !== 200) {
        await fetched.cancel();
        return unexpectedStatus(url, fetched.status);
      }
      const data = await fetched.body();
      if (isUnavailable(data)) return data;
      const page = cataloguePage(url, data);
      return isUnavailable(page) ? page : { kind: "found", page };
    },

    async readListing({ category, publisher }) {
      const url = new URL("/search/modules", origin);
      const request: SearchRequest = {
        query: "",
        category,
        publisher,
        sort: "relevance",
        runtime: "",
        type: "all",
        showDeprecated: false,
        hideContractOnly: false,
        purpose: "",
        offset: 0,
      };
      url.search = searchQuery(request).toString();
      const fetched = await get(url);
      if (isUnavailable(fetched)) return fetched;
      if (fetched.status === 400) {
        await fetched.cancel();
        return { kind: "absent" };
      }
      if (fetched.status !== 200) {
        await fetched.cancel();
        return unexpectedStatus(url, fetched.status);
      }
      const data = await fetched.body();
      if (isUnavailable(data)) return data;
      const unapplied = unappliedFilter(request, data);
      if (unapplied) return unavailable("status", `${url.origin}${url.pathname}: ${unapplied}`);
      const { hits, total } = (typeof data === "object" && data !== null ? data : {}) as {
        hits?: unknown;
        total?: unknown;
      };
      if (!Array.isArray(hits)) {
        return unavailable("unreadable", `${url.origin}${url.pathname}: not a listing page`);
      }
      return {
        kind: "found",
        page: {
          hits: hits.slice(0, PAGE_SIZE) as ModuleHit[],
          total: typeof total === "number" ? total : hits.length,
          hidden: hiddenMatches(data),
        },
      };
    },

    async readCategories(purpose = "") {
      const read = await readList<CategoryFacet>(
        "/categories",
        facetQuery("all", purpose),
        "categories",
        // Only a purpose can be refused here, and a refused one selects nothing.
        purpose ? [400] : [],
      );
      return read.kind === "found" ? { kind: "found", categories: read.items } : read;
    },

    async readPublishers(purpose = "") {
      const read = await readList<PublisherFacet>(
        "/publishers",
        facetQuery("all", purpose),
        "publishers",
        purpose ? [400] : [],
      );
      return read.kind === "found" ? { kind: "found", publishers: read.items } : read;
    },

    async readManifest(ref, version) {
      const url = new URL("/module/manifest", origin);
      url.searchParams.set("ref", ref);
      url.searchParams.set("version", version);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), SILENCE_MS);
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (res.status === 404) {
          await res.body?.cancel();
          return { kind: "absent" };
        }
        if (res.status !== 200) {
          await res.body?.cancel();
          return unexpectedStatus(url, res.status);
        }
        return { kind: "found", text: await res.text() };
      } catch (err) {
        return unavailable(
          controller.signal.aborted ? "silent" : "refused",
          `${url.origin}${url.pathname}: ${(err as Error).message}`,
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Logs why the hub could not be read and gives the bare 503 a route throws;
 *  the detail stays in the server log, never in the response. */
export function unavailableResponse(read: Unavailable, during: string): Response {
  console.error(`hub unavailable (${read.reason}) while ${during}: ${read.detail}`);
  return new Response(null, { status: 503 });
}
