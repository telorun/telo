import type { InvokeContext } from "@telorun/sdk";
import type { Sort } from "./value-order.js";

/** A value of a dimension or measure; a time is its instant in milliseconds since 1970 UTC,
 *  a day that of its midnight in UTC. */
export type FieldValue = string | number | bigint | boolean | null;

/** What a dimension or measure holds, read off its property in `model`. */
export type FieldType = "text" | "integer" | "number" | "boolean" | "date" | "instant";

/** Keeps the records whose dimension compares with a value; `in` takes a list, `absent` no value. */
export type DatasetFilter =
  | { dimension: string; operator: "eq" | "contains" | "gt" | "gte" | "lt" | "lte"; value: FieldValue }
  | { dimension: string; operator: "in"; value: readonly FieldValue[] }
  | { dimension: string; operator: "absent" };

/** A filter as an author or a caller writes it: any value, a time as text or a timestamp. */
export interface WrittenFilter {
  dimension: string;
  operator: DatasetFilter["operator"];
  value?: unknown;
}

export interface DatasetField {
  type: FieldType;
  /** The property is typed `Telo.Timestamp`: a row holds a timestamp, not text. */
  timestamp?: true;
}

/** `parent` is the dimension this one divides further. */
export type DatasetDimension = DatasetField & { parent?: string };

/**
 * How a measure is computed. The dataset computes `source` ones; the others are worked out from
 * them by whoever reads the dataset, and never named in a {@link DatasetReadRequest}. `format`
 * is the number format the declaration gives.
 */
export type DatasetMeasure = DatasetField & { format?: Readonly<Record<string, unknown>> } & (
    | /** `empty` is what a group with no records has: 0 for a count, null for anything else. */
      { computed: "source"; empty: 0 | null }
    | { computed: "ratio"; numerator: string; denominator: string }
    | { computed: "cumulative"; measure: string; over: string }
  );

/** The dataset's declaration as its reader needs it, answered by `declareDataset`. */
export interface DatasetSettings {
  /** What messages call the dataset. */
  name: string;
  timeDimension?: string;
  dimensions: Readonly<Record<string, DatasetDimension>>;
  measures: Readonly<Record<string, DatasetMeasure>>;
  limits: {
    rows: number;
    timeBuckets: number;
    dimensions: number;
    measures: number;
    durationMs: number;
  };
  /** `store` is the instance the declaration's `cache.store` names; answers are kept under
   *  `identity`, which only datasets reading the same records may have in common. `keep` writes
   *  one for the declared time, and nobody waits for it but the dataset as it ends. */
  cache?: { store: unknown; identity: string; keep(key: string, answer: string): void };
}

export interface DatasetReadRequest {
  /**
   * What the records are grouped by. A time with `buckets` is grouped by the bucket it falls in:
   * ascending instants, each bucket reaching from one to the next, the last instant ending the
   * last bucket. A record outside them is left out.
   */
  dimensions: readonly { name: string; buckets?: readonly number[] }[];
  /** `source` measures only. Empty, the distinct dimension values. */
  measures: readonly string[];
  /** All must hold; the restriction is among them already. */
  filters: readonly DatasetFilter[];
  /** The order the `limit` applies in; every other dimension asked for follows, ascending. */
  sort: readonly Sort[];
  /** The most rows wanted. */
  limit?: number;
  /** The most records or rows it may read or answer; one more is `exceeded`. */
  maxRows: number;
  /** How long the read may take before it must have ended, whether or not its caller still waits. */
  timeoutMs: number;
}

/** A row by name; a bucketed time is its bucket's start. */
export type DatasetRow = Readonly<Record<string, FieldValue>>;

/**
 * The bound a read stopped at: the rows asked for, its time, or a limit of the source's own,
 * which `limits` does not name.
 */
export type DatasetExceeded = "rows" | "duration" | "source";

/** A read; with `exceeded` the rows are none, never a part. */
export interface DatasetReadResult {
  rows: readonly DatasetRow[];
  exceeded?: DatasetExceeded;
  /** With `exceeded: "source"`, the source's own error. */
  cause?: unknown;
}

/** The first and last instant found, none where no record holds one. */
export interface DatasetRangeResult {
  range?: { minimum: number; maximum: number };
  exceeded?: DatasetExceeded;
  /** With `exceeded: "source"`, the source's own error. */
  cause?: unknown;
}

/** A dataset, recognised by these methods alone. */
export interface Dataset {
  settings(): DatasetSettings;
  /** The filters its declaration adds for `principal`, null for an anonymous caller. */
  restriction(principal: Readonly<Record<string, unknown>> | null): readonly WrittenFilter[];
  read(request: DatasetReadRequest, ctx?: InvokeContext): Promise<DatasetReadResult>;
  /** The first and last instant of a time dimension among the records that pass `filters`. */
  range(
    request: { dimension: string; filters: readonly DatasetFilter[]; maxRows: number; timeoutMs: number },
    ctx?: InvokeContext,
  ): Promise<DatasetRangeResult>;
}

export function isDataset(value: unknown): value is Dataset {
  const candidate = value as Dataset | null;
  return (
    typeof candidate === "object" &&
    candidate !== null &&
    typeof candidate.settings === "function" &&
    typeof candidate.restriction === "function" &&
    typeof candidate.read === "function" &&
    typeof candidate.range === "function"
  );
}
