import { RuntimeError, schemaPattern, toPlainJson, type DeclarationStandIn, type ResourceContext } from "@telorun/sdk";
import { canonicalDigest } from "./canonical-json.js";
import { keySlots, type Issue, type KeyMap, type SiteDefinition } from "./site-definition.js";
import type { JsonValue, StoredCatalog } from "./site-store-contract.js";

/** The catalog format this crawl writes and reads. */
export const CATALOG_VERSION = 1;
/** A published catalog lapses this long after its last renewal… */
export const CATALOG_LEASE_MS = 30_000;
/** …and is renewed once less than this is left. */
export const CATALOG_RENEW_BELOW_MS = 15_000;

/** An operation's contract as a catalog keeps it: plain, self-contained JSON Schemas. */
export interface CatalogContract {
  inputType?: Record<string, unknown>;
  outputType?: Record<string, unknown>;
}

/** What one build of a crawler offers saved sites. */
export interface CatalogDocument {
  version: number;
  crawler: string;
  /** The crawl module version the build runs. */
  crawl: string;
  /** The digest of the `Crawl.SiteDefinition` schema it reads. */
  definitionSchema: string;
  handlers: Record<string, CatalogContract>;
  linkFilters: Record<string, CatalogContract>;
  credentials: string[];
  clients: string[];
  /** Absent from a catalog a build without renderers published. */
  renderers?: string[];
  /** The keys of `clients` naming an origin to send a credential to; absent from a catalog of a build that did not say. */
  originClients?: string[];
  /** Whether the client a site that picks none goes through names an origin; absent as `originClients` is. */
  fetchOrigins?: boolean;
  /** Whether saved sites may send request bodies; absent from a catalog of a build that sends none. */
  savedRequestBodies?: boolean;
  proposers: string[];
}

/** A catalog with its digest. */
export interface Catalog {
  readonly digest: string;
  readonly document: CatalogDocument;
}

/** Which of a crawler's live clients a credential may go through. */
export interface CredentialClients {
  /** The keys of `clients`. */
  readonly keys: string[];
  /** Whether the client a site that picks none goes through is one. */
  readonly fetch: boolean;
}

interface CrawlerMaps {
  handlers?: Record<string, unknown>;
  linkFilters?: Record<string, unknown>;
  credentials?: Record<string, unknown>;
  clients?: Record<string, unknown>;
  renderers?: Record<string, unknown>;
  proposers?: Record<string, unknown>;
  savedRequestBodies?: boolean;
}

function escape(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

function contractAt(ctx: ResourceContext, pointer: string): CatalogContract {
  const contract = ctx.resolveContract!(pointer);
  return {
    ...(contract.inputType ? { inputType: contract.inputType } : {}),
    ...(contract.outputType ? { outputType: contract.outputType } : {}),
  };
}

/** A catalog's document with its digest. */
export function catalogOf(document: CatalogDocument): Catalog {
  return { digest: canonicalDigest(document), document };
}

/**
 * The catalog of a crawler: the keys of its maps, each handler's and filter's
 * contract as `telo check` reads it, the definition schema and crawl version it
 * runs, and which of its clients take a credential. No I/O.
 */
export function crawlerCatalog(ctx: ResourceContext, crawler: string, maps: CrawlerMaps, credentialClients: CredentialClients): Catalog {
  if (typeof ctx.resolveContract !== "function") {
    throw new RuntimeError(
      "ERR_CONTROLLER_HOST_INCOMPATIBLE",
      "Crawl: this runtime cannot read the contracts of a crawler's handlers; run it on a telo that offers ctx.resolveContract.",
    );
  }
  const contracts = (map: "handlers" | "linkFilters") =>
    Object.fromEntries(Object.keys(maps[map] ?? {}).map((key) => [key, contractAt(ctx, `/${map}/${escape(key)}`)]));
  const definitionSchema = ctx.lookupSchema("SiteDefinition");
  if (!definitionSchema) throw new RuntimeError("ERR_FATAL", "Crawl: the Crawl.SiteDefinition schema is not registered.");
  return catalogOf({
    version: CATALOG_VERSION,
    crawler,
    crawl: ctx.controllerMeter.scope.version ?? "unversioned",
    definitionSchema: canonicalDigest(toPlainJson(definitionSchema)),
    handlers: contracts("handlers"),
    linkFilters: contracts("linkFilters"),
    credentials: Object.keys(maps.credentials ?? {}),
    clients: Object.keys(maps.clients ?? {}),
    renderers: Object.keys(maps.renderers ?? {}),
    originClients: credentialClients.keys,
    fetchOrigins: credentialClients.fetch,
    proposers: Object.keys(maps.proposers ?? {}),
    savedRequestBodies: maps.savedRequestBodies === true,
  });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isKeyList = (value: unknown): value is string[] => Array.isArray(value) && value.every((key) => typeof key === "string");
const isContracts = (value: unknown): value is Record<string, CatalogContract> =>
  isRecord(value) &&
  Object.values(value).every(
    (contract) =>
      isRecord(contract) &&
      (contract.inputType === undefined || isRecord(contract.inputType)) &&
      (contract.outputType === undefined || isRecord(contract.outputType)),
  );

/** A stored catalog this crawl can read, or undefined for one of another format. */
export function readCatalog(stored: StoredCatalog): Catalog | undefined {
  const document = stored.document as unknown;
  if (!isRecord(document) || document.version !== CATALOG_VERSION) return undefined;
  const { crawler, crawl, definitionSchema, handlers, linkFilters, credentials, clients, renderers, proposers } = document;
  if (typeof crawler !== "string" || typeof crawl !== "string" || typeof definitionSchema !== "string") return undefined;
  if (!isContracts(handlers) || !isContracts(linkFilters)) return undefined;
  if (!isKeyList(credentials) || !isKeyList(clients) || !isKeyList(proposers)) return undefined;
  if (renderers !== undefined && !isKeyList(renderers)) return undefined;
  if (document.originClients !== undefined && !isKeyList(document.originClients)) return undefined;
  if (document.fetchOrigins !== undefined && typeof document.fetchOrigins !== "boolean") return undefined;
  if (document.savedRequestBodies !== undefined && typeof document.savedRequestBodies !== "boolean") return undefined;
  return { digest: stored.digest, document: document as unknown as CatalogDocument };
}

/** The catalog's document as a store keeps it. */
export function catalogJson(catalog: Catalog): JsonValue {
  return catalog.document as unknown as JsonValue;
}

/** How a message names the build a catalog stands for. */
export function buildLabel(catalog: Catalog): string {
  return `build ${catalog.digest.slice(0, 12)}, crawl ${catalog.document.crawl}`;
}

/** The keys a catalog holds in one map. */
export function catalogKeys(catalog: Catalog, map: KeyMap | "proposers"): string[] {
  const held = catalog.document[map] ?? [];
  return Array.isArray(held) ? [...held] : Object.keys(held);
}

const MAP_NOUNS: Record<KeyMap, string> = {
  handlers: "handlers",
  linkFilters: "link filters",
  credentials: "credentials",
  clients: "clients",
  renderers: "renderers",
};

/** A handler or filter whose key the catalog lacks is judged against a contract that takes whatever the slot passes. */
const OPEN_HANDLER: DeclarationStandIn = { kind: "Telo.Operation", inputType: { type: "object", properties: { page: {}, record: {} } } };
const OPEN_FILTER: DeclarationStandIn = {
  kind: "Telo.Operation",
  inputType: { type: "object", properties: { links: {} } },
  outputType: { type: "object", required: ["follow"], properties: { follow: { type: "array", items: { type: "string" } } } },
};

/** A renderer's contract is crawl's own, held where the crawler declares it, so a saved site only names one. */
const RENDERER: DeclarationStandIn = {
  kind: "Telo.Operation",
  inputType: { type: "object", properties: { url: {}, userAgent: {}, timeout: {}, maxBytes: {} } },
};

/**
 * The stand-ins that fill a definition's document when it is judged against a
 * catalog: the crawler, and each key slot by the kind and contract the key names
 * there. A key the catalog lacks is an `UNRESOLVED_REFERENCE` issue naming the
 * keys it holds, its slot filled with a stand-in that accepts anything.
 */
export function standInsOf(
  definition: SiteDefinition,
  catalog: Catalog,
): { standIns: Record<string, DeclarationStandIn>; issues: Issue[] } {
  const standIns: Record<string, DeclarationStandIn> = { "/crawler": { kind: "Self.Crawler" } };
  const issues: Issue[] = [];
  for (const slot of keySlots(definition)) {
    const keys = catalogKeys(catalog, slot.map);
    const known = keys.includes(slot.key);
    if (!known) {
      issues.push({
        pointer: slot.pointer,
        code: "UNRESOLVED_REFERENCE",
        message:
          keys.length === 0
            ? `'${slot.key}' is not a key of the crawler's ${MAP_NOUNS[slot.map]}, which has none`
            : `'${slot.key}' is not a key of the crawler's ${MAP_NOUNS[slot.map]} (${keys.join(", ")})`,
      });
    }
    switch (slot.map) {
      case "handlers":
      case "linkFilters": {
        const contract = known ? catalog.document[slot.map][slot.key]! : undefined;
        standIns[slot.pointer] = contract
          ? { kind: "Telo.Operation", ...contract }
          : slot.map === "handlers"
            ? OPEN_HANDLER
            : OPEN_FILTER;
        break;
      }
      case "credentials":
        standIns[slot.pointer] = { kind: "Http.Credential" };
        if (known && !credentialHasOrigin(definition, catalog)) {
          issues.push({
            pointer: slot.pointer,
            code: CREDENTIAL_ORIGINS_MISSING,
            message:
              "the client this site is fetched through names no origin to send a credential to: " +
              "give that client a baseUrl or credentialOrigins, or choose another client for the site",
          });
        }
        break;
      case "clients":
        standIns[slot.pointer] = { kind: "Http.Client" };
        break;
      case "renderers":
        standIns[slot.pointer] = RENDERER;
        break;
    }
  }
  const requests = isRecord(definition.seeds) && Array.isArray(definition.seeds.requests) ? definition.seeds.requests : [];
  issues.push(...requestBodyIssues(requests, "/seeds/requests", catalog));
  return { standIns, issues };
}

/** The issues of the bodies `requests` write, at `pointer`, against a crawler that lets saved sites send none. */
export function requestBodyIssues(requests: readonly unknown[], pointer: string, catalog: Catalog): Issue[] {
  if (catalog.document.savedRequestBodies === true) return [];
  return requests.flatMap((request, index) =>
    isRecord(request) && request.body !== undefined
      ? [
          {
            pointer: `${pointer}/${index}/body`,
            code: "CRAWL_REQUEST_BODY_NOT_ALLOWED",
            message: "this crawler does not let saved sites send request bodies; set its savedRequestBodies to true",
          },
        ]
      : [],
  );
}

/** The rule a declared `Crawl.Site` states too; a saved site's issue at `/credential` carries the same code. */
export const CREDENTIAL_ORIGINS_MISSING = "CRAWL_CREDENTIAL_ORIGINS_MISSING";

/**
 * Whether the client a definition is fetched through names an origin, read off
 * the catalog; true for a catalog of a build that did not say or a client key it
 * lacks, which is judged elsewhere.
 */
function credentialHasOrigin(definition: SiteDefinition, catalog: Catalog): boolean {
  const { originClients, fetchOrigins, clients } = catalog.document;
  if (typeof definition.client === "string") {
    return originClients === undefined || !clients.includes(definition.client) || originClients.includes(definition.client);
  }
  return fetchOrigins === undefined || fetchOrigins;
}

/**
 * The schemas `node` declares `record` with: its own property, a
 * `patternProperties` entry matching the name, and those of the
 * reference it names and of its `allOf` / `anyOf` / `oneOf` branches. A contract
 * is self-contained, so every reference is a pointer into `document`.
 */
function recordSchemas(node: unknown, document: Record<string, unknown>, seen: Set<unknown>): Record<string, unknown>[] {
  if (!isRecord(node) || seen.has(node)) return [];
  seen.add(node);
  const found: Record<string, unknown>[] = [];
  const own = isRecord(node.properties) ? node.properties.record : undefined;
  if (isRecord(own)) found.push(own);
  if (isRecord(node.patternProperties)) {
    // A match declares the member whatever its value is, as the analyzer reads it.
    for (const [pattern, schema] of Object.entries(node.patternProperties)) {
      if (schemaPattern(pattern, "u").test("record")) found.push(isRecord(schema) ? schema : {});
    }
  }
  if (typeof node.$ref === "string" && node.$ref.startsWith("#/")) {
    let target: unknown = document;
    for (const segment of node.$ref.slice(2).split("/")) {
      target = isRecord(target) ? target[segment.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined;
    }
    found.push(...recordSchemas(target, document, seen));
  }
  for (const key of ["allOf", "anyOf", "oneOf"] as const) {
    const branches = node[key];
    if (Array.isArray(branches)) for (const branch of branches) found.push(...recordSchemas(branch, document, seen));
  }
  return found;
}

/**
 * The schema of the `record` member a handler's input contract takes, or null when
 * it declares none, so that it is given none. The one reader of that, for a
 * declared site's handler and a saved site's.
 */
export function handlerRecord(contract: CatalogContract | undefined): Record<string, unknown> | null {
  const input = contract?.inputType;
  if (!input) return null;
  const [first, ...others] = recordSchemas(input, input, new Set());
  if (!first) return null;
  const record = others.length === 0 ? first : { anyOf: [first, ...others] };
  // A record schema that names shapes of the contract carries them along.
  return isRecord(input.$defs) && JSON.stringify(record).includes("#/$defs/") ? { ...record, $defs: input.$defs } : record;
}
