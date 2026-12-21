import type { CelDuration, CelTimestamp, InvokeContext } from "@telorun/sdk";

/**
 * The contract a `Crawl.SiteStore` implementation fulfils — normative in
 * `docs/store-contract.md`. A store stores and answers outcomes; every rule
 * about scheduling, review, preparation, codes and messages belongs to the
 * crawl's operations and worker, so two backends cannot disagree about a crawl.
 *
 * Every lease, due instant, claim, probe and expiry is judged on the store's own
 * clock: a caller hands durations in and reads instants out. A store is
 * recognised by its methods (`isCrawlSiteStore`), never by having imported this
 * module.
 */
export interface CrawlSiteStore {
  /**
   * Runs `body` in one transaction and answers what it returns. A throw rolls
   * back every write `body` made through `tx`. Every instant the transaction
   * writes or compares is one reading of the store's clock, taken at its first
   * need (`tx.now()`).
   */
  transaction<T>(body: (tx: SiteStoreTransaction) => Promise<T>, ctx?: InvokeContext): Promise<T>;
}

export function isCrawlSiteStore(value: unknown): value is CrawlSiteStore {
  return value !== null && typeof value === "object" && typeof (value as CrawlSiteStore).transaction === "function";
}

/**
 * What a store throws when its table does not exist yet, so the caller reports
 * `ERR_CRAWL_STORE_UNAVAILABLE` with `reason: tableMissing` rather than
 * `unreachable`. Recognised by its `siteStoreTableMissing` member
 * (`isSiteStoreTableMissing`), never by its class.
 */
export class SiteStoreTableMissing extends Error {
  readonly siteStoreTableMissing = true as const;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SiteStoreTableMissing";
  }
}

export function isSiteStoreTableMissing(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { siteStoreTableMissing?: unknown }).siteStoreTableMissing === true;
}

/** A value stored as JSON and answered unchanged. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface Actor {
  kind: "user" | "system";
  id: string;
}

/** One transaction's view of the store. Every write is visible to later reads in it. */
export interface SiteStoreTransaction {
  /** The transaction's instant on the store's clock: the same value on every call. */
  now(): Promise<CelTimestamp>;

  // ------------------------------------------------------------------ sites

  /** The site row, by public id or by name; `lock` holds it until the transaction ends. */
  site(query: SiteQuery): Promise<StoredSite | undefined>;
  /** Site rows in ascending `name` order (code points), after `after` when given. */
  sites(query: SitePage): Promise<StoredSite[]>;
  countSites(query: { crawler: string; names?: readonly string[] }): Promise<number>;
  /** Creates a site row: enabled as given, no revision, no due instant. Undefined when the name is taken. */
  insertSite(site: NewSite): Promise<StoredSite | undefined>;
  /** One conditional write: the patch lands only when every expectation holds. Undefined otherwise. */
  updateSite(update: SiteUpdate): Promise<StoredSite | undefined>;
  /** Claims or renews the declared claim of each name, creating rows that do not exist. */
  claimDeclared(request: DeclaredClaimRequest): Promise<DeclaredClaim[]>;
  /** Claims, under a fresh fencing token, up to `limit` sites with work this caller can do now. */
  claimDue(request: DueClaimRequest): Promise<StoredSite[]>;
  /** How long until a site `claimDue` would claim for these names has work, or undefined for none. */
  nextDue(request: { crawler: string; declaredNames: readonly string[] }): Promise<CelDuration | undefined>;
  /** Takes the probe turn of up to `limit` seeded runs whose last probe turn has lapsed. */
  probeRuns(request: ProbeRequest): Promise<StoredSite[]>;
  /** Deletes the site with its revisions, runs, failures, entries, taken fetches and files, when the expectations hold. */
  deleteSite(request: { crawler: string; id: string; expect?: SiteExpectation }): Promise<boolean>;

  // -------------------------------------------------------------- revisions

  /** Revisions newest first. */
  revisions(query: RevisionQuery): Promise<StoredRevision[]>;
  /** Writes an immutable revision; undefined when the number is taken. */
  insertRevision(revision: NewRevision): Promise<StoredRevision | undefined>;

  // ------------------------------------------------------------------- runs

  /** Records a run as started at the transaction's instant. */
  insertRun(run: NewRun): Promise<RunRecord>;
  /** Runs newest first (`startedAt`, then id), the running one included. */
  runs(query: RunPage): Promise<RunRecord[]>;
  countRuns(query: { crawler: string; site: string }): Promise<number>;
  run(query: { crawler: string; site: string; run: string }): Promise<RunRecord | undefined>;
  /** The newest finished run whose outcome is one of `outcomes` (default both). */
  lastCompletedRun(query: { crawler: string; site: string; outcomes?: readonly RunOutcome[] }): Promise<RunRecord | undefined>;
  /** A running run's counts from its entries, a finished one's from its record. */
  runTotals(query: { crawler: string; run: string }): Promise<RunCounts | undefined>;
  /** A run's failure groups, cap and examples applied; `examples: false` answers every `examples` empty. */
  runFailures(query: { crawler: string; run: string; examples: boolean }): Promise<RunFailure[]>;
  /** Finishes a running run: counts and failure groups taken from its entries. Undefined when it is not running. */
  finishRun(request: FinishRun): Promise<RunRecord | undefined>;
  /** Deletes the site's finished runs beyond the newest `keep`, with their entries and taken fetches, and the files last seen only in them. */
  pruneRuns(request: { crawler: string; site: string; keep: number }): Promise<number>;

  // ---------------------------------------------------------------- entries

  /** Upserts an entry's contribution to its run. False when its site no longer holds the run, or a later delivery's contribution stands. */
  settleEntry(entry: EntrySettlement): Promise<boolean>;
  /**
   * Takes one of the run's `max` fetches for an entry's attempt: true when the attempt holds one (already, or newly
   * taken while the run's taken count is below `max`), false when the budget is spent, undefined, writing nothing,
   * when the site no longer holds the run. A take is never handed back; a higher attempt takes again.
   */
  takeFetch(request: { crawler: string; site: string; run: string; urlKey: string; attempt: number; max: number }): Promise<boolean | undefined>;
  /** Takes one of the run's `max` link filter calls, with the answers of `takeFetch` and no marker. */
  takeFilterCall(request: { crawler: string; site: string; run: string; max: number }): Promise<boolean | undefined>;
  /** Deletes up to `limit` entries, and the fetches taken, of finished runs. */
  sweepEntries(request: { crawler: string; limit: number }): Promise<{ deleted: number; more: boolean }>;

  // ------------------------------------------------------------------ files

  /** Records a sighting; undefined, writing nothing, when the site no longer holds the sighting's run. */
  upsertFile(sighting: FileSighting): Promise<FileUpsert | undefined>;
  /** Files newest `firstSeenAt` first, then by `urlKey` descending. */
  files(query: FilePage): Promise<StoredFile[]>;
  countFiles(query: FileFilter): Promise<number>;

  // --------------------------------------------------------------- catalogs

  /** Writes or renews a catalog lease; renews only when less than `renewBelow` is left. */
  publishCatalog(request: CatalogPublication): Promise<{ catalog: StoredCatalog; written: boolean }>;
  /** Unexpired catalogs, newest `publishedAt` first. */
  liveCatalogs(query: { crawler: string }): Promise<StoredCatalog[]>;
  /** The catalog published or renewed last, live or not. */
  latestCatalog(query: { crawler: string }): Promise<StoredCatalog | undefined>;

  // --------------------------------------------------------------- requests

  insertRequest(request: NewRequest): Promise<RequestInsert>;
  request(query: { crawler: string; kind: RequestKind; id: string }): Promise<StoredRequest | undefined>;
  /** Requests newest `createdAt` first, then by id descending. */
  requests(query: RequestPage): Promise<StoredRequest[]>;
  /** How many requests `requests` lists across every page under the same `kind` and `name`. */
  countRequests(query: { crawler: string; kind: RequestKind; name?: string }): Promise<number>;
  /** Claims the oldest pending request, or a running one whose claim lapsed, under a fresh token. */
  claimRequest(request: RequestClaimRequest): Promise<StoredRequest | undefined>;
  /** Extends a held claim. False when the token no longer holds it. */
  renewRequest(request: { crawler: string; kind: RequestKind; id: string; token: number; lease: CelDuration }): Promise<boolean>;
  /** Settles a held request, kept for `retention`. False when the token no longer holds it. */
  finishRequest(request: FinishRequest): Promise<boolean>;
  /** Deletes up to `limit` finished requests past their retention. */
  purgeRequests(request: { crawler: string; kind: RequestKind; limit: number }): Promise<number>;
}

// ===================================================================== sites

export type SiteQuery = ({ crawler: string; id: string } | { crawler: string; name: string }) & { lock?: boolean };

export interface SitePage {
  crawler: string;
  /** Only these names. */
  names?: readonly string[];
  /** Strictly after this name. */
  after?: string;
  limit: number;
}

/** One site of one crawler, declared in a manifest or saved at run time. */
export interface StoredSite {
  /** Public id, `sit_…`, minted by the caller of `insertSite` / `claimDeclared`. */
  id: string;
  /** The crawler's durable `name`. */
  crawler: string;
  /** The site's identity, unique per crawler. */
  name: string;
  enabled: boolean;
  /** When the declared claim lapses; null when never claimed. */
  declaredUntil: CelTimestamp | null;
  /** Whether the declared claim is live at `observedAt`. */
  declared: boolean;
  activeRevision: number | null;
  /** The highest revision saved; 0 for none. */
  latestRevision: number;
  /** When the next run is due; null for none. */
  dueAt: CelTimestamp | null;
  /** The due claim, live or lapsed; null when none is held. */
  claim: Claim | null;
  run: SiteRun | null;
  /** Until when the current probe turn is taken. */
  probeUntil: CelTimestamp | null;
  createdAt: CelTimestamp;
  createdBy: Actor;
  updatedAt: CelTimestamp;
  updatedBy: Actor;
  /** The transaction's instant the row was read at. */
  observedAt: CelTimestamp;
}

export interface Claim {
  owner: string;
  /** The fencing token: grows with every claim of the row. */
  token: number;
  until: CelTimestamp;
}

/** The run in progress on a site row. */
export interface SiteRun {
  /** `run_…`. */
  id: string;
  /** The revision the run is pinned to; null for the declaration. */
  revision: number | null;
  startedAt: CelTimestamp;
  seeded: boolean;
  /** When a replica first found the pinned configuration unpreparable; null when none has. */
  unpreparedAt: CelTimestamp | null;
}

export interface NewSite {
  crawler: string;
  id: string;
  name: string;
  enabled: boolean;
  actor: Actor;
}

/** Every given member must hold for a conditional write to land. */
export interface SiteExpectation {
  latestRevision?: number;
  activeRevision?: number | null;
  enabled?: boolean;
  /** The declared claim is live (true) or not (false) at the transaction's instant. */
  declared?: boolean;
  /** A claim is held under this token. */
  claimToken?: number;
  /** No live claim is held. */
  claimFree?: true;
  /** The run in progress has this id; null for none. */
  runId?: string | null;
  runSeeded?: boolean;
  /** The run's unpreparable stamp is set (true) or not (false). */
  runUnprepared?: boolean;
}

/** When a site is due: an instant, or a span from the transaction's instant. */
export type DueAt = { at: CelTimestamp } | { in: CelDuration };

export interface SitePatch {
  enabled?: boolean;
  activeRevision?: number | null;
  latestRevision?: number;
  dueAt?: DueAt | null;
  /** Takes a new claim (the token grows by one), or releases the held one (the token is kept). */
  claim?: { owner: string; lease: CelDuration } | null;
  /** Extends the held claim to the transaction's instant plus this span; the token is kept. */
  claimLease?: CelDuration;
  /** Sets the run in progress, unseeded, unstamped and unprobed; null clears it. */
  run?: { id: string; revision: number | null; startedAt: CelTimestamp } | null;
  runSeeded?: true;
  /** True stamps the transaction's instant unless a stamp is set; false clears it. */
  runUnprepared?: boolean;
}

export interface SiteUpdate {
  crawler: string;
  id: string;
  expect?: SiteExpectation;
  set: SitePatch;
  actor: Actor;
}

export interface DeclaredClaimRequest {
  crawler: string;
  /** Each declared name with the public id a row created for it takes. */
  sites: readonly { name: string; id: string }[];
  lease: CelDuration;
  /** A live claim is renewed only when less than this is left. */
  renewBelow: CelDuration;
  actor: Actor;
}

export interface DeclaredClaim {
  site: StoredSite;
  /**
   * `created`: no row existed; it is enabled, due now. `taken`: the claim was not
   * live; `activeRevision` is cleared and the site is due now. `renewed`: a live
   * claim was extended. `held`: a live claim had at least `renewBelow` left.
   */
  outcome: "created" | "taken" | "renewed" | "held";
}

export interface DueClaimRequest {
  crawler: string;
  owner: string;
  lease: CelDuration;
  limit: number;
  /** The names the caller declares: the declared rows it may run. */
  declaredNames: readonly string[];
}

export interface ProbeRequest {
  crawler: string;
  /** How long the probe turn taken is held. */
  interval: CelDuration;
  limit: number;
}

// ================================================================= revisions

export interface RevisionQuery {
  crawler: string;
  site: string;
  /** Only these numbers. */
  revisions?: readonly number[];
  /** Strictly below this number. */
  before?: number;
  limit?: number;
}

/** One immutable saved configuration of a site. */
export interface StoredRevision {
  site: string;
  revision: number;
  digest: string;
  /** The `Crawl.SiteDefinition`, as plain JSON. */
  document: JsonValue;
  savedAt: CelTimestamp;
  savedBy: Actor;
}

export interface NewRevision {
  crawler: string;
  site: string;
  revision: number;
  digest: string;
  document: JsonValue;
  actor: Actor;
}

// ====================================================================== runs

export type RunOutcome = "completed" | "abandoned";

/** Every count a run records. Outcome counts are entries by outcome (`sitemaps` for `sitemap`); the rest are summed contributions. */
export interface RunCounts {
  handled: number;
  unchanged: number;
  extractionFailed: number;
  identified: number;
  redirected: number;
  httpError: number;
  failed: number;
  disallowed: number;
  limited: number;
  skipped: number;
  sitemaps: number;
  extracted: number;
  filterLimited: number;
  linksFollowed: number;
  filterCalls: number;
  filterCacheHits: number;
  newFiles: number;
}

export const RUN_COUNT_NAMES = [
  "handled",
  "unchanged",
  "extractionFailed",
  "identified",
  "redirected",
  "httpError",
  "failed",
  "disallowed",
  "limited",
  "skipped",
  "sitemaps",
  "extracted",
  "filterLimited",
  "linksFollowed",
  "filterCalls",
  "filterCacheHits",
  "newFiles",
] as const satisfies readonly (keyof RunCounts)[];

export interface RunRecord {
  /** `run_…`. */
  id: string;
  site: string;
  /** The pinned revision; null for the declaration. */
  revision: number | null;
  state: "running" | "finished";
  /** Null while running. */
  outcome: RunOutcome | null;
  /** Why a run was abandoned (`disabled`, `replaced`, `unprepared`); null otherwise. */
  reason: string | null;
  startedAt: CelTimestamp;
  finishedAt: CelTimestamp | null;
  /** Null while running: read `runTotals`. */
  counts: RunCounts | null;
}

export interface NewRun {
  crawler: string;
  site: string;
  /** `run_…`, minted by the caller. */
  id: string;
  revision: number | null;
}

export interface RunPage {
  crawler: string;
  site: string;
  /** Strictly older than this position. */
  before?: { startedAt: CelTimestamp; run: string };
  limit: number;
}

export interface FinishRun {
  crawler: string;
  site: string;
  run: string;
  outcome: RunOutcome;
  reason: string | null;
  /** Failures of the run itself (`ERR_CRAWL_RUN_EMPTY`, `ERR_CRAWL_RUN_ABANDONED`), recorded with `pages: 0`; a subject member not given is null. */
  failures: readonly RunOwnFailure[];
}

/** A failure of a run itself, not of one of its pages. */
export interface RunOwnFailure {
  code: string;
  subject?: Partial<FailureSubject>;
  data: JsonValue;
}

/** A failure's subject: each member null where the code has none. */
export interface FailureSubject {
  pageType: string | null;
  field: string | null;
  handler: string | null;
  status: number | null;
  reason: string | null;
  causeCode: string | null;
}

/** One failure group of a run: a code and a subject. */
export interface RunFailure extends FailureSubject {
  code: string;
  /** Entries in the group; 0 for a failure of the run itself. */
  pages: number;
  /** The `data` of the group's first page. */
  data: JsonValue;
  /** The group's first pages, at most 10, oldest first. */
  examples: FailureExample[];
}

export interface FailureExample {
  url: string;
  referrer: string | null;
  pageType: string | null;
  linkText: string | null;
  /** The handler's own display message, when it gave one. */
  displayMessage: string | null;
  data: JsonValue;
}

/** Subject groups a run holds at most; a page past them joins its code's group with no subject. */
export const FAILURE_GROUP_LIMIT = 50;
/** Examples a failure group keeps. */
export const FAILURE_EXAMPLE_LIMIT = 10;

// =================================================================== entries

export type EntryOutcome =
  | "handled"
  | "unchanged"
  | "extractionFailed"
  | "identified"
  | "redirected"
  | "httpError"
  | "failed"
  | "disallowed"
  | "limited"
  | "skipped"
  | "sitemap";

/** What one entry adds beside its outcome. */
export interface EntryCounts {
  extracted: number;
  filterLimited: number;
  linksFollowed: number;
  filterCalls: number;
  filterCacheHits: number;
  newFiles: number;
}

export interface EntryFailure extends FailureSubject {
  code: string;
  referrer: string | null;
  linkText: string | null;
  displayMessage: string | null;
  data: JsonValue;
}

/** One frontier entry's contribution to its run, under one delivery. */
export interface EntrySettlement {
  crawler: string;
  site: string;
  run: string;
  /** The entry's URL digest; unique within the run. */
  urlKey: string;
  /** The delivery's attempt: a contribution replaces one of an equal or lower attempt only. */
  attempt: number;
  url: string;
  outcome: EntryOutcome;
  counts: EntryCounts;
  failure: EntryFailure | null;
}

// ===================================================================== files

export interface FileLink {
  url: string;
  text: string;
  rel: string[];
  nofollow: boolean;
}

/** How a file answered this sighting. */
export type FileResponse = "fetched" | "notModified" | "gone";

export interface FileSighting {
  crawler: string;
  site: string;
  run: string;
  /** The normalized URL's digest; unique per site. */
  urlKey: string;
  url: string;
  mediaType: string;
  size: number | null;
  fileName: string | null;
  lastModified: CelTimestamp | null;
  etag: string | null;
  referrer: string | null;
  link: FileLink | null;
  /**
   * `fetched`: every member is taken, and `changedAt` moves when `etag`,
   * `lastModified` or `size` differs. `notModified`: only seen. `gone`: seen,
   * `goneAt` set unless set. A fetched or not-modified sighting clears `goneAt`.
   * A first sighting takes every member whatever the response.
   */
  response: FileResponse;
}

export interface StoredFile {
  site: string;
  urlKey: string;
  url: string;
  mediaType: string;
  size: number | null;
  fileName: string | null;
  lastModified: CelTimestamp | null;
  etag: string | null;
  referrer: string | null;
  link: FileLink | null;
  firstSeenAt: CelTimestamp;
  lastSeenAt: CelTimestamp;
  /** The run the file was last seen in. */
  lastRun: string;
  /** The run the file was first seen in. */
  firstRun: string;
  changedAt: CelTimestamp;
  goneAt: CelTimestamp | null;
}

export interface FileUpsert {
  file: StoredFile;
  /** The file was first seen in this sighting's run — the same answer for every redelivery. */
  newInRun: boolean;
}

export interface FileFilter {
  crawler: string;
  site: string;
  /** Exact types (`application/pdf`) or ranges (`application/*`, `*\/*`); absent for every type. */
  mediaTypes?: readonly string[];
  /** True for gone files only, false for present ones only; absent for both. */
  gone?: boolean;
}

export interface FilePage extends FileFilter {
  /** Strictly after this position in the listing's order. */
  before?: { firstSeenAt: CelTimestamp; urlKey: string };
  limit: number;
}

// ================================================================== catalogs

export interface CatalogPublication {
  crawler: string;
  digest: string;
  document: JsonValue;
  lease: CelDuration;
  renewBelow: CelDuration;
}

export interface StoredCatalog {
  crawler: string;
  digest: string;
  document: JsonValue;
  firstPublishedAt: CelTimestamp;
  /** The last publication or renewal. */
  publishedAt: CelTimestamp;
  expiresAt: CelTimestamp;
  live: boolean;
}

// ================================================================== requests

export type RequestKind = "preview" | "proposal";
export type RequestState = "pending" | "running" | "completed" | "failed";

export interface StoredRequest {
  kind: RequestKind;
  /** `prv_…` / `prp_…`, minted by the caller. */
  id: string;
  crawler: string;
  /** The site name it is about; null for a preview of no named site. */
  name: string | null;
  /** The digest of `input`, which tells a repeat from another request. */
  digest: string;
  input: JsonValue;
  state: RequestState;
  actor: Actor;
  createdAt: CelTimestamp;
  startedAt: CelTimestamp | null;
  finishedAt: CelTimestamp | null;
  result: JsonValue | null;
  failure: JsonValue | null;
  /** The claim of a running request, live or lapsed. */
  claim: Claim | null;
  /** When a finished request may be purged. */
  expiresAt: CelTimestamp | null;
}

export interface NewRequest {
  kind: RequestKind;
  id: string;
  crawler: string;
  name: string | null;
  digest: string;
  input: JsonValue;
  actor: Actor;
}

/**
 * `created`: the request is stored, pending. `inProgress`: a proposal for the
 * same crawler and name is pending or running; `request` is that one, and
 * nothing was stored.
 */
export type RequestInsert = { status: "created"; request: StoredRequest } | { status: "inProgress"; request: StoredRequest };

export interface RequestPage {
  crawler: string;
  kind: RequestKind;
  name?: string;
  before?: { createdAt: CelTimestamp; id: string };
  limit: number;
}

export interface RequestClaimRequest {
  crawler: string;
  kind: RequestKind;
  owner: string;
  lease: CelDuration;
}

export interface FinishRequest {
  crawler: string;
  kind: RequestKind;
  id: string;
  token: number;
  state: "completed" | "failed";
  result: JsonValue | null;
  failure: JsonValue | null;
  retention: CelDuration;
}
