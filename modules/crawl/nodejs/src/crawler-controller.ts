import {
  getRefIdentity,
  resolveInvocableDispatcher,
  RuntimeError,
  toPlainJson,
  type InvokeContext,
  type PreparedDeclaration,
  type ResourceContext,
  type ResourceInstance,
  type TextRecord,
} from "@telorun/sdk";
import { defaultClient, isHttpClient, type HttpClient, type RetryPolicy } from "@telorun/http-client";
import type { KvStore } from "@telorun/kv-store";
import { resolveQueueStore, type AddressableQueueStore } from "@telorun/queue";
import { BoundedCache } from "./bounded-cache.js";
import { CrawlState } from "./crawl-state.js";
import type { PreparedPageType, PreparedSite } from "./declared-site.js";
import { claimFrontier } from "./frontier-claims.js";
import { msOf } from "./manifest-durations.js";
import { extractionParts, resultDigest } from "./result-digest.js";
import { savedExtraction, type ExtractionDefinition } from "./saved-extraction.js";
import { takesCredential } from "./client-origins.js";
import { CATALOG_LEASE_MS, CATALOG_RENEW_BELOW_MS, catalogJson, crawlerCatalog, handlerRecord, type Catalog } from "./site-catalog.js";
import { SiteConfiguration, type Expand, type SiteManifest } from "./site-configuration.js";
import { storedDefinition, type SiteDefinition } from "./site-definition.js";
import { SiteJudge } from "./site-judge.js";
import { claimRegistryName, declaredDisplayMessage, SITE_REGISTRY, type SiteRegistry } from "./site-registry.js";
import { inTransaction } from "./site-store-guard.js";
import { isCrawlSiteStore, type CrawlSiteStore } from "./site-store-contract.js";
import { span } from "./site-runs.js";
import { productToken } from "./user-agent.js";

const DEFAULT_DELAY_MS = 1000;
const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_LINKS = 1000;
const DEFAULT_RUN_HISTORY = 100;
/** Prepared saved revisions one replica keeps. */
const PREPARED_LIMIT = 256;

const CRAWLER = Symbol.for("telo.crawl.crawler");

type Dispatch = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

interface CrawlerManifest {
  kind: string;
  metadata: { name: string };
  name: string;
  sites: unknown;
  frontier: unknown;
  state: unknown;
  userAgent: string;
  statuses?: Array<number | bigint | string>;
  conditionalRequests?: boolean;
  maxBodyBytes?: number | bigint;
  maxLinksPerPage?: number | bigint;
  politeness?: { delay?: unknown; concurrency?: number | bigint };
  timeout?: unknown;
  retry?: { nonRetryable?: string[] };
  fetch?: { client?: unknown; timeout?: number | bigint; retry?: RetryPolicy };
  runHistoryLimit?: number | bigint;
  onDead?: { invoke?: unknown; inputs?: Record<string, unknown> };
  handlers?: Record<string, unknown>;
  linkFilters?: Record<string, unknown>;
  credentials?: Record<string, unknown>;
  clients?: Record<string, unknown>;
  renderers?: Record<string, unknown>;
  proposers?: Record<string, unknown>;
  savedRequestBodies?: boolean;
}

/** What every site of one crawler shares when its entries are worked. */
export interface CrawlerSettings {
  readonly userAgent: string;
  /** The robots.txt product token of `userAgent`. */
  readonly token: string;
  readonly floorDelayMs: number;
  readonly floorConcurrency: number;
  /** How long one attempt may hold a host lane: the crawler's `timeout`. */
  readonly leaseMs: number;
  readonly maxBodyBytes: number;
  readonly maxLinks: number;
  readonly statuses: ReadonlyArray<number | bigint | string>;
  readonly conditional: boolean;
  readonly runHistoryLimit: number;
  /** `fetch.timeout` in milliseconds; undefined leaves the client's. */
  readonly fetchTimeout: number | undefined;
  /** `fetch.retry`; undefined leaves the client's. */
  readonly fetchRetry: RetryPolicy | undefined;
}

/** The client a request goes through, and its name as a failure gives it. */
export interface ChosenClient {
  readonly client: HttpClient;
  readonly name: string;
}

export { msOf };

/** A saved revision as this replica prepared it: the configuration and its handle, or nothing it could run. */
interface PreparedRevision {
  site?: PreparedSite;
  declaration?: PreparedDeclaration;
}

function isKvStore(value: unknown): value is KvStore {
  const store = value as KvStore | undefined;
  return (
    !!store &&
    typeof store.get === "function" &&
    typeof store.putIfAbsent === "function" &&
    typeof store.compareAndSet === "function" &&
    typeof store.compareAndDelete === "function"
  );
}

/** Two plain-JSON values are the same shape. */
export function sameShape(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a).filter((key) => (a as Record<string, unknown>)[key] !== undefined);
  const keysB = Object.keys(b).filter((key) => (b as Record<string, unknown>)[key] !== undefined);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => sameShape((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/**
 * One `Crawl.Crawler`: the wiring every site of it shares — its site store,
 * frontier, state and settings — the sites declared on it in this application,
 * and the saved sites it can run, judged against its own catalog. It performs no
 * I/O until a worker or a site crawl calls it.
 */
export class Crawler implements ResourceInstance, SiteRegistry {
  readonly [SITE_REGISTRY] = true as const;
  readonly [CRAWLER] = true as const;
  readonly judge: SiteJudge;
  private readonly identity = Symbol("crawler");
  private readonly declared = new Map<string, PreparedSite>();
  private readonly handlerDispatch = new Map<string, Dispatch>();
  private readonly keyedDispatch = new Map<string, Dispatch>();
  private readonly keyedClients = new Map<string, HttpClient>();
  private crawlerClient: ChosenClient | undefined;
  private readonly prepared = new BoundedCache<string, PreparedRevision>(PREPARED_LIMIT, (dropped) => this.release(dropped));
  private readonly preparing = new Map<string, Promise<PreparedRevision>>();
  private catalog: Catalog | undefined;
  private onDeadDispatch: Dispatch | undefined;

  constructor(
    readonly describe: string,
    private readonly resource: CrawlerManifest,
    private readonly ctx: ResourceContext,
    readonly registryName: string,
    readonly sites: CrawlSiteStore,
    readonly frontier: AddressableQueueStore,
    readonly state: CrawlState,
    readonly settings: CrawlerSettings,
  ) {
    this.judge = new SiteJudge(ctx, describe, registryName, sites, () => this.catalog);
  }

  init() {
    return this.ctx.effect("crawler claims", async () => {
      const expected = this.ctx.lookupSchema("FrontierEntry");
      if (!expected || !sameShape(toPlainJson(this.frontier.settings().messageType), toPlainJson(expected))) {
        throw new RuntimeError(
          "ERR_CRAWL_FRONTIER_MESSAGE_TYPE_MISMATCH",
          `${this.describe}: the frontier's message type is not Crawl.FrontierEntry.`,
        );
      }
      this.catalog = crawlerCatalog(this.ctx, this.registryName, this.resource, {
        keys: Object.keys(this.resource.clients ?? {}).filter((key) => takesCredential(this.clientFor(key))),
        fetch: takesCredential(this.fetchClient().client),
      });
      const releaseFrontier = claimFrontier(this.ctx.kernelInstanceId, this.frontier, this.identity);
      if (!releaseFrontier) {
        throw new RuntimeError(
          "ERR_CRAWL_FRONTIER_SHARED",
          `${this.describe}: another crawler already works this frontier; give each crawler a frontier of its own.`,
        );
      }
      let releaseName: () => void;
      try {
        releaseName = claimRegistryName(this.sites, this.registryName, this.identity, this.describe);
      } catch (err) {
        releaseFrontier();
        throw err;
      }
      return {
        result: undefined,
        inverse: () => {
          this.prepared.clear();
          releaseName();
          releaseFrontier();
        },
      };
    });
  }

  /** The retry codes a worker's consumer holds terminal, read by the templates that run the crawler. */
  snapshot(): Record<string, unknown> {
    return { retry: { nonRetryable: [...(this.resource.retry?.nonRetryable ?? [])] } };
  }

  /**
   * Registers a site declared on this crawler; answers the release. A second site
   * of one name is `ERR_CRAWL_SITE_NAME_DUPLICATE`, the twin of `CRAWL_SITE_NAME_DUPLICATE`.
   */
  registerSite(site: PreparedSite, describe: string): () => void {
    const held = this.declared.get(site.name);
    if (held && held !== site) {
      throw new RuntimeError(
        "ERR_CRAWL_SITE_NAME_DUPLICATE",
        `${describe}: another site of ${this.describe} is named '${site.name}'; give each a name of its own.`,
      );
    }
    this.declared.set(site.name, site);
    return () => {
      if (this.declared.get(site.name) === site) this.declared.delete(site.name);
    };
  }

  declaredSite(name: string): PreparedSite | undefined {
    return this.declared.get(name);
  }

  declaredNames(): string[] {
    return [...this.declared.keys()];
  }

  ownCatalog(): Catalog | undefined {
    return this.catalog;
  }

  displayMessage(code: string, data: unknown): TextRecord {
    return declaredDisplayMessage(this.ctx, this.describe, code, data);
  }

  /** Publishes, or renews past half its lease, this build's catalog in the site store. */
  async publishCatalog(invokeCtx?: InvokeContext): Promise<void> {
    const catalog = this.catalog!;
    await inTransaction(
      this.sites,
      (tx) =>
        tx.publishCatalog({
          crawler: this.registryName,
          digest: catalog.digest,
          document: catalogJson(catalog),
          lease: span(CATALOG_LEASE_MS),
          renewBelow: span(CATALOG_RENEW_BELOW_MS),
        }),
      invokeCtx,
    );
  }

  /**
   * A definition as this build would run it, for a preview: prepared against its
   * own catalog, never cached; undefined when this build cannot prepare it. The
   * caller releases it.
   */
  async previewSite(definition: SiteDefinition): Promise<{ site: PreparedSite; release(): Promise<void> } | undefined> {
    const { declaration } = await this.judge.prepare(definition, this.catalog!);
    if (!declaration) return undefined;
    try {
      return { site: this.savedConfiguration(definition, declaration), release: () => declaration.release() };
    } catch (err) {
      await declaration.release();
      throw err;
    }
  }

  /** A stored definition as its schema types it — durations and URLs as values — for a call holding it to its contract. */
  typedDefinition(definition: SiteDefinition): Record<string, unknown> {
    const schema = this.ctx.lookupSchema("SiteDefinition");
    if (!schema) throw new RuntimeError("ERR_FATAL", "Crawl: the Crawl.SiteDefinition schema is not registered.");
    return this.ctx.readPlainEncoded(structuredClone(definition), schema as Record<string, unknown>) as Record<string, unknown>;
  }

  /** The dispatcher of the proposer at `key` of this crawler's `proposers`; undefined for a key it lacks. */
  proposerFor(key: string): Dispatch | undefined {
    const id = `proposers/${key}`;
    let dispatch = this.keyedDispatch.get(id);
    if (!dispatch) {
      const slot = this.resource.proposers?.[key];
      if (slot === undefined) return undefined;
      dispatch = resolveInvocableDispatcher(slot, this.ctx, () => `${this.describe}: 'proposers.${key}'`);
      this.keyedDispatch.set(id, dispatch);
    }
    return dispatch;
  }

  /**
   * A saved revision of a site as this replica runs it, prepared against its own
   * catalog and kept while recently used; undefined when this build cannot
   * prepare it or the revision is gone.
   */
  async savedSite(siteId: string, revision: number): Promise<PreparedSite | undefined> {
    const key = `${siteId}/${revision}/${this.catalog!.digest}`;
    const cached = this.prepared.get(key);
    if (cached) return cached.site;
    let pending = this.preparing.get(key);
    if (!pending) {
      // A revision is immutable and the key names this build, so a verdict either way is kept.
      // Shared by every delivery waiting on it, so no one delivery's cancellation reaches it.
      pending = this.prepareRevision(siteId, revision)
        .then((prepared) => {
          this.prepared.set(key, prepared);
          return prepared;
        })
        .finally(() => this.preparing.delete(key));
      this.preparing.set(key, pending);
    }
    return (await pending).site;
  }

  private async prepareRevision(siteId: string, revision: number): Promise<PreparedRevision> {
    const [stored] = await inTransaction(this.sites, (tx) =>
      tx.revisions({ crawler: this.registryName, site: siteId, revisions: [revision], limit: 1 }),
    );
    if (!stored) return {};
    const definition = storedDefinition(stored.document);
    const { declaration, issues } = await this.judge.prepare(definition, this.catalog!);
    if (!declaration) {
      this.ctx.log.warn(`${this.describe}: revision ${revision} of site '${definition.name}' cannot be prepared by this build`, {
        "telo.crawl.site": siteId,
        "telo.crawl.issues": issues.map((issue) => `${issue.pointer}: ${issue.code}`).join("; "),
      });
      return {};
    }
    try {
      return { site: this.savedConfiguration(definition, declaration), declaration };
    } catch (err) {
      await declaration.release();
      throw err;
    }
  }

  /** A prepared saved revision as a run works it: each page type's handler dispatched by its key through this crawler's own slot. */
  private savedConfiguration(definition: SiteDefinition, declaration: PreparedDeclaration): PreparedSite {
    const describe = `${this.describe}: saved site '${definition.name}'`;
    const expand: Expand = (value, bindings, cost) => declaration.expandValue(value, bindings, cost.budget);
    const written = definition.pageTypes as Array<{ extract?: ExtractionDefinition; handler?: string }> | undefined;
    const links = (definition.links ?? {}) as { filter?: string };
    const clientKey = typeof definition.client === "string" ? definition.client : undefined;
    const credentialKey = typeof definition.credential === "string" ? definition.credential : undefined;
    const rendererKey = (definition.render as { renderer?: string } | undefined)?.renderer;
    return new SiteConfiguration(describe, declaration.manifest as unknown as SiteManifest, expand)
      .withRouting(
        {
          client: clientKey === undefined ? undefined : this.clientFor(clientKey),
          clientName: clientKey,
          key: clientKey === undefined ? undefined : `client:${clientKey}`,
          credential: credentialKey === undefined ? undefined : this.dispatchFor("credentials", credentialKey),
        },
        links.filter === undefined ? undefined : { id: `key:${links.filter}`, call: this.dispatchFor("linkFilters", links.filter) },
      )
      .withPostsToSeedsOnly()
      .withRendering(rendererKey === undefined ? undefined : this.dispatchFor("renderers", rendererKey))
      .withPageTypes((index, pageType) => {
        const { extract, handler: key } = written![index]!;
        const target = extract ? savedExtraction(extract, pageType.extract as Record<string, unknown>) : {};
        return key === undefined
          ? target
          : { ...target, handlerName: key, handle: this.handlerFor(key), takesRecord: handlerRecord(this.ownCatalog()!.document.handlers[key]) !== null };
      }, (pageTypes) => resultDigest({ ...definition, pageTypes: written?.map((pageType, index) => digestedPageType(pageType, pageTypes[index]!)) }));
  }

  /** The client the crawler's `fetch.client` names, else the default one. */
  fetchClient(): ChosenClient {
    if (!this.crawlerClient) {
      const slot = this.resource.fetch?.client;
      if (slot === undefined || slot === null) {
        this.crawlerClient = { client: defaultClient(this.ctx), name: "default" };
      } else {
        const client = this.ctx.resolveRef(slot, isHttpClient, () => `${this.describe}: 'fetch.client'`, "Http.Client");
        this.crawlerClient = { client, name: getRefIdentity(client)?.name ?? "fetch.client" };
      }
    }
    return this.crawlerClient;
  }

  /** The client at `key` of this crawler's `clients`. */
  private clientFor(key: string): HttpClient {
    let client = this.keyedClients.get(key);
    if (!client) {
      const slot = this.resource.clients?.[key];
      if (slot === undefined) throw new RuntimeError("ERR_FATAL", `${this.describe}: 'clients' holds no '${key}'.`);
      client = this.ctx.resolveRef(slot, isHttpClient, () => `${this.describe}: 'clients.${key}'`, "Http.Client");
      this.keyedClients.set(key, client);
    }
    return client;
  }

  /** The dispatcher of the credential, link filter or renderer at `key` of this crawler's `map`. */
  private dispatchFor(map: "credentials" | "linkFilters" | "renderers", key: string): Dispatch {
    const id = `${map}/${key}`;
    let dispatch = this.keyedDispatch.get(id);
    if (!dispatch) {
      const slot = this.resource[map]?.[key];
      if (slot === undefined) throw new RuntimeError("ERR_FATAL", `${this.describe}: '${map}' holds no '${key}'.`);
      dispatch = resolveInvocableDispatcher(slot, this.ctx, () => `${this.describe}: '${map}.${key}'`);
      this.keyedDispatch.set(id, dispatch);
    }
    return dispatch;
  }

  /** The dispatcher of the handler at `key` of this crawler's `handlers`. */
  private handlerFor(key: string): Dispatch {
    let dispatch = this.handlerDispatch.get(key);
    if (!dispatch) {
      const slot = this.resource.handlers?.[key];
      if (slot === undefined) throw new RuntimeError("ERR_FATAL", `${this.describe}: 'handlers' holds no '${key}'.`);
      dispatch = resolveInvocableDispatcher(slot, this.ctx, () => `${this.describe}: 'handlers.${key}'`);
      this.handlerDispatch.set(key, dispatch);
    }
    return dispatch;
  }

  private release(prepared: PreparedRevision): void {
    prepared.declaration?.release().catch((error) => {
      this.ctx.log.warn(`${this.describe}: a prepared saved site could not be released`, {}, { error });
    });
  }

  /** Runs `onDead` for an entry about to be dead-lettered, when the crawler declares one. */
  async onDead(message: unknown, delivery: unknown, error: unknown, invokeCtx?: InvokeContext): Promise<void> {
    const onDead = this.resource.onDead;
    if (onDead?.invoke === undefined) return;
    this.onDeadDispatch ??= resolveInvocableDispatcher(onDead.invoke, this.ctx, () => `${this.describe}: 'onDead'`);
    const inputs = this.ctx.expandValue(onDead.inputs ?? {}, { message, delivery, error });
    await this.onDeadDispatch((inputs ?? {}) as Record<string, unknown>, invokeCtx);
  }
}

/** A saved page type as the result digest reads it: its extraction as what it reads, never by its kind. */
function digestedPageType(written: { extract?: ExtractionDefinition }, prepared: PreparedPageType): Record<string, unknown> {
  if (!written.extract) return written;
  const { kind: _kind, ...settings } = written.extract;
  return { ...written, ...extractionParts(prepared.extraction!, settings) };
}

export function isCrawler(value: unknown): value is Crawler {
  return !!value && typeof value === "object" && (value as Record<symbol, unknown>)[CRAWLER] === true;
}

/** Crawl.Crawler. */
export async function create(resource: CrawlerManifest, ctx: ResourceContext): Promise<Crawler> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  const token = productToken(resource.userAgent);
  if (token === undefined) {
    throw new RuntimeError(
      "ERR_CRAWL_USER_AGENT_TOKEN_INVALID",
      `${describe}: the user agent '${resource.userAgent}' does not start with a robots.txt product token ` +
        "(letters, '-' and '_'), so no robots.txt group could name it.",
    );
  }
  const slot = (name: string) => () => `${describe}: '${name}'`;
  const sites = ctx.resolveRef(resource.sites, isCrawlSiteStore, slot("sites"), "Crawl.SiteStore");
  const frontier = resolveQueueStore(ctx, resource.frontier, slot("frontier"), "Queue.AddressableQueue");
  const store = ctx.resolveRef(resource.state, isKvStore, slot("state"), "KvStore.Store");
  const settings: CrawlerSettings = {
    userAgent: resource.userAgent,
    token,
    floorDelayMs: msOf(resource.politeness?.delay, DEFAULT_DELAY_MS),
    floorConcurrency: Number(resource.politeness?.concurrency ?? 1),
    leaseMs: msOf(resource.timeout, 60_000),
    maxBodyBytes: Number(resource.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES),
    maxLinks: Number(resource.maxLinksPerPage ?? DEFAULT_MAX_LINKS),
    statuses: resource.statuses ?? ["2xx"],
    conditional: resource.conditionalRequests ?? true,
    runHistoryLimit: Number(resource.runHistoryLimit ?? DEFAULT_RUN_HISTORY),
    fetchTimeout: resource.fetch?.timeout === undefined ? undefined : Number(resource.fetch.timeout),
    fetchRetry: resource.fetch?.retry,
  };
  const state = new CrawlState(store, `crawl/${resource.name}`, ctx.clock);
  return new Crawler(describe, resource, ctx, resource.name, sites, frontier, state, settings);
}
