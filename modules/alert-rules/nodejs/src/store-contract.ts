import type { InvokeContext, ZoneEntry } from "@telorun/sdk";

/**
 * The contract an `AlertRules.Store` implementation fulfils — normative in
 * `docs/store-contract.md`. A store stores and answers; every rule about
 * scheduling, leases, alert state, versions and codes belongs to the evaluator
 * and the operations, so two backends cannot disagree about evaluation.
 *
 * A store reads no clock: every instant it compares arrives in a request, in
 * milliseconds since the epoch.
 *
 * A store is recognised by its methods (`isAlertRulesStore`), never by having
 * imported this module.
 */
export interface AlertRulesStore {
  /**
   * Runs `body` in one transaction and answers what it returns. A throw rolls back
   * every write `body` made through `tx`.
   *
   * `zone` is the zone the caller opened around the change (absent outside one).
   * A store whose writes ride a connection binds the transaction to it, so a
   * handler the caller announces from inside `body` — through the zone's context —
   * runs its own statements in the same transaction. A call made while a zone this
   * store bound is ambient in `ctx` joins that transaction instead of opening one.
   *
   * Rows read with `lock: true` are held until the transaction ends: another
   * transaction reading them locked waits, which is what makes a lease's fenced
   * commit and an optimistic save each happen once across replicas.
   */
  transaction<T>(zone: ZoneEntry | undefined, body: (tx: AlertRulesTransaction) => Promise<T>, ctx?: InvokeContext): Promise<T>;
}

/** One transaction's view of the store. Every write is visible to later reads in it. */
export interface AlertRulesTransaction {
  /** Groups matching every given criterion; no criterion answers every group. */
  groups(query: GroupQuery): Promise<StoredGroup[]>;
  /** Writes each group whole, replacing the row of the same id. */
  putGroups(groups: StoredGroup[]): Promise<void>;
  /**
   * Writes each group whole only when no row of its `id` exists; an existing row is
   * left untouched, without error. A row read absent under `lock: true` is not held
   * (there is nothing to lock), so a write of one is this, never `putGroups`.
   */
  insertGroups(groups: StoredGroup[]): Promise<void>;
  /** Deletes the groups, their versions and their series. */
  deleteGroups(ids: string[]): Promise<void>;
  /**
   * Leases up to `limit` eligible groups due at `now` — `dueAt <= now` and no lease
   * or one that expired at or before `now` — earliest `dueAt` first, then by id.
   * Every saved row is eligible, and a declared row only when its `name` is in
   * `declaredNames`. Each leased row's `lease` becomes `{ owner, token: previous
   * token + 1 (1 for none), expiresAt: now + leaseMs }` and the rows are answered as
   * leased. A row another transaction holds locked is passed over.
   */
  leaseGroups(request: LeaseRequest): Promise<StoredGroup[]>;
  /**
   * The earliest instant an eligible group (as `leaseGroups` judges it) becomes due
   * or its lease expires, or undefined for none.
   */
  nextDueAt(request: { declaredNames: string[] }): Promise<number | undefined>;
  /** Versions of a saved group, ascending; `versions` limits them to those numbers. */
  groupVersions(query: { group: string; versions?: number[] }): Promise<GroupVersion[]>;
  /** Writes each version; a version is written once and never changed. */
  putGroupVersions(versions: GroupVersion[]): Promise<void>;
  /** The series state of a group, optionally of some of its rules only. */
  series(query: { group: string; rules?: string[] }): Promise<SeriesState[]>;
  /** Writes each series state whole, replacing the one with the same group, rule and fingerprint. */
  putSeries(series: SeriesState[]): Promise<void>;
  /** Deletes the series states named. */
  deleteSeries(keys: SeriesKey[]): Promise<void>;
}

export interface GroupQuery {
  ids?: string[];
  names?: string[];
  /** Hold the rows answered until the transaction ends. */
  lock?: boolean;
}

export interface LeaseRequest {
  owner: string;
  now: number;
  leaseMs: number;
  limit: number;
  /** The names of the groups the caller's ruler declares: the declared rows it may lease. */
  declaredNames: string[];
}

/** One rule group on a store — declared in a manifest or saved at runtime. */
export interface StoredGroup {
  /** Public id, `rgp_…`. */
  id: string;
  /** The group's identity on the store; unique. */
  name: string;
  /**
   * Declared in a manifest — read-only at runtime, versioned by digest alone — and
   * held for the rulers declaring it, one hold per declaration digest, each renewed
   * by the running evaluators of that declaration; null for a saved group, and null
   * exactly when `version` is not. A declared row with no unexpired hold that the
   * reading ruler does not declare reads as absent, and only such a row is deleted.
   */
  declaration: { holds: DeclarationHold[] } | null;
  /** A saved group's version, from 1; null for a declared group, and null exactly when `declaration` is not. */
  version: number | null;
  /**
   * The digest of what the group says (its rules and settings, not whether a rule is
   * enabled); for a declared group, the newest live declaration's.
   */
  digest: string;
  /** A saved group's definition; null for a declared group. */
  definition: GroupDefinition | null;
  intervalMs: number;
  /** The next evaluation instant; a group is due once it has passed. */
  dueAt: number;
  lease: Lease | null;
  lastEvaluation: { at: number; durationMs: number } | null;
  /** One entry per rule, in the group's order. */
  rules: RuleRecord[];
  createdAt: number;
  updatedAt: number;
}

/** One declaration of a declared group, held on its row by the evaluators running it. */
export interface DeclarationHold {
  /** The declaration's digest. */
  digest: string;
  /** Orders declarations: one more than the highest on the row when its digest first held it. */
  generation: number;
  expiresAt: number;
}

export interface Lease {
  owner: string;
  /** The fencing token; it grows with every lease of the row. */
  token: number;
  expiresAt: number;
}

/** A rule's identity, whether it is evaluated, and how its last evaluation went. */
export interface RuleRecord {
  name: string;
  /** Public id, `rul_…`, minted when the name first appears in the group. */
  id: string;
  enabled: boolean;
  health: "unknown" | "ok" | "error";
  lastError: string | null;
  lastEvaluatedAt: number | null;
  durationMs: number | null;
}

/** A saved group as `AlertRules.SaveGroup` takes it. */
export interface GroupDefinition {
  name: string;
  interval: string;
  queryOffset: string;
  limit: number;
  rules: RuleDefinition[];
}

export type RuleDefinition = AlertingRuleDefinition | RecordingRuleDefinition;

export interface AlertingRuleDefinition {
  type: "alerting";
  name: string;
  /** A key of the ruler's `sources`. */
  source: string;
  inputs: Record<string, unknown>;
  /** CEL over `sample`, or absent. */
  condition?: string;
  for: string;
  keepFiringFor: string;
  /** Each value a text with `${{ }}` holes over `sample`. */
  labels: Record<string, string>;
  /** Each value a `Text`. */
  annotations: Record<string, unknown>;
  onNoData: "noData" | "alerting" | "ok" | "keepLast";
  onError: "error" | "alerting" | "ok" | "keepLast";
}

export interface RecordingRuleDefinition {
  type: "recording";
  name: string;
  source: string;
  inputs: Record<string, unknown>;
  /** A key of the ruler's `recordTargets`. */
  record: string;
}

/** One saved version of a group, kept for `AlertRules.GetRuleVersion`. */
export interface GroupVersion {
  group: string;
  version: number;
  digest: string;
  definition: GroupDefinition;
  savedAt: number;
  actor: Actor;
}

export interface Actor {
  kind: "user" | "system";
  id: string;
}

export interface SeriesKey {
  group: string;
  /** The rule's name. */
  rule: string;
  fingerprint: string;
}

/** The pending or firing state of one alert of one rule. */
export interface SeriesState extends SeriesKey {
  labels: Record<string, string>;
  annotations: Record<string, string>;
  /** The sample's value at its last active evaluation; a non-finite one as `NaN`, `+Inf` or `-Inf`. */
  value: number | string;
  state: "pending" | "firing";
  /** When the series first became active. */
  activeAt: number;
  /** When its alert started firing; null while pending. */
  firedAt: number | null;
  /** The last evaluation it was active at. */
  lastActiveAt: number;
  /** When its alert was last posted; null before. */
  lastSentAt: number | null;
  /** The saved version, or null, and the digest it was last evaluated under. */
  version: number | null;
  digest: string;
}

export function isAlertRulesStore(value: unknown): value is AlertRulesStore {
  return value !== null && typeof value === "object" && typeof (value as AlertRulesStore).transaction === "function";
}
