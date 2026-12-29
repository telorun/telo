import {
  deriveContext,
  ERR_INVOKE_CANCELLED,
  InvokeError,
  isParameterizedSql,
  resolveInvocableDispatcher,
  UNCANCELLABLE_CONTEXT,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { declareDataset, type DatasetResource, type DeclaredDataset } from "./declared-dataset.js";
import type { Dataset, DatasetRangeResult, DatasetReadRequest, DatasetReadResult, FieldValue } from "./dataset-contract.js";
import { isAggregateMeasure } from "./measure-declaration.js";
import { groupRecords, passes, readRecordValue } from "./record-groups.js";
import { writtenDeclaration } from "./source-declaration.js";

interface RowsDatasetResource extends DatasetResource {
  source: unknown;
  inputs?: Record<string, unknown> | null;
  rows: unknown;
}

type Rows = readonly Readonly<Record<string, unknown>>[];
type RowsRead = { rows: Rows; exceeded?: undefined } | { rows?: undefined; exceeded: "rows" | "duration" };
type Bounds = Pick<DatasetReadRequest, "maxRows" | "timeoutMs">;

/** A dataset over the rows an operation answers, grouped in memory. */
class RowsDatasetInstance implements ResourceInstance, Dataset {
  readonly init: DeclaredDataset["init"];
  readonly restriction: DeclaredDataset["restriction"];
  readonly #declared: DeclaredDataset;
  readonly #owner: string;
  readonly #source: ReturnType<typeof resolveInvocableDispatcher>;
  readonly #measureFields: ReadonlyMap<string, string | undefined>;

  constructor(
    private readonly resource: RowsDatasetResource,
    private readonly ctx: ResourceContext,
  ) {
    this.#owner = `SemanticLayer.RowsDataset "${resource.metadata.name}"`;
    const { source, inputs, rows, cache } = resource;
    this.#declared = declareDataset(resource, ctx, cache?.name == null ? null : writtenDeclaration({ source, inputs, rows }, ctx));
    this.init = this.#declared.init;
    this.restriction = this.#declared.restriction;
    this.#source = resolveInvocableDispatcher(resource.source, ctx, () => `${this.#owner}: 'source'`);
    for (const [name, field] of Object.entries(this.#declared.dimensionFields)) this.#propertyName(field, "dimensions", name);
    this.#measureFields = new Map(
      Object.entries(this.#declared.measures).flatMap(([name, measure]) => {
        if (measure.computed !== "source") return [];
        if (!isAggregateMeasure(measure)) {
          throw new InvokeError("ERR_INVALID_VALUE", `${this.#owner}: the measure '${name}' is of no kind rows can be asked for.`);
        }
        const field = measure.field ?? (measure.aggregate === "count" ? undefined : name);
        return [[name, field === undefined ? undefined : this.#propertyName(field, "measures", name)]];
      }),
    );
  }

  settings() {
    return this.#declared.settings;
  }

  async read(request: DatasetReadRequest, ctx?: InvokeContext): Promise<DatasetReadResult> {
    const { rows, exceeded } = await this.#rows(request, ctx);
    if (exceeded) return { rows: [], exceeded };
    const measures = Object.fromEntries(
      request.measures.map((name) => {
        const measure = this.#declared.measures[name];
        if (!isAggregateMeasure(measure)) throw new Error(`${this.#owner} is asked for '${name}', which it does not compute.`);
        const property = this.#measureFields.get(name);
        const field = this.settings().measures[name];
        // An average of whole numbers is one of numbers, and a count takes any value.
        const type = measure.aggregate === "avg" ? "number" : field.type;
        const value = (row: Rows[number]): FieldValue => {
          const held = property === undefined ? null : own(row, property);
          if (measure.aggregate === "count") return held == null ? null : true;
          return readRecordValue(held, type, `${this.#owner}: '${property}'`);
        };
        return [name, { aggregate: measure.aggregate, field, ...(property === undefined ? {} : { value }) }];
      }),
    );
    return { rows: groupRecords(rows, request, this.#dimension, measures) };
  }

  async range(request: Parameters<Dataset["range"]>[0], ctx?: InvokeContext): Promise<DatasetRangeResult> {
    const { rows, exceeded } = await this.#rows(request, ctx);
    if (exceeded) return { exceeded };
    let range: DatasetRangeResult["range"];
    for (const row of rows) {
      if (!request.filters.every((filter) => passes(this.#dimension(row, filter.dimension), filter))) continue;
      const value = this.#dimension(row, request.dimension);
      if (value === null) continue;
      const instant = Number(value);
      range = range
        ? { minimum: Math.min(range.minimum, instant), maximum: Math.max(range.maximum, instant) }
        : { minimum: instant, maximum: instant };
    }
    return range ? { range } : {};
  }

  readonly #dimension = (row: Rows[number], name: string): FieldValue => {
    const property = this.#declared.dimensionFields[name] as string;
    return readRecordValue(own(row, property), this.settings().dimensions[name].type, `${this.#owner}: '${property}'`);
  };

  /** The twin of the two `…_FIELD_INVALID` rules, for what no rule sees. */
  #propertyName(field: unknown, list: "dimensions" | "measures", name: string): string {
    if (typeof field === "string") return field;
    const written = isParameterizedSql(field) ? "SQL, and rows are read without a database" : "no text";
    throw new InvokeError(
      list === "dimensions" ? "ERR_SEMANTIC_LAYER_DIMENSION_FIELD_INVALID" : "ERR_SEMANTIC_LAYER_MEASURE_FIELD_INVALID",
      `${this.#owner}: '${list}.${name}.field' is ${written}. Name a property of the rows.`,
    );
  }

  /** Calls the source and takes its rows, ending both at the limit or once the caller leaves. */
  #rows({ maxRows, timeoutMs }: Bounds, ctx?: InvokeContext): Promise<RowsRead> {
    return new Promise((resolve, reject) => {
      if (ctx?.cancellation.isCancelled) return reject(new InvokeError(ERR_INVOKE_CANCELLED, ctx.cancellation.reason ?? "Invoke cancelled"));
      const reading = this.ctx.createCancellationSource();
      let open = true;
      const end = (settle: () => void) => {
        if (!open) return;
        open = false;
        disarm();
        unlink?.();
        settle();
      };
      const disarm = this.ctx.clock.schedule(timeoutMs, () => {
        end(() => resolve({ exceeded: "duration" }));
        reading.cancel("the question passed its dataset's time limit");
      });
      const unlink = ctx?.cancellation.onCancelled((reason) => {
        end(() => reject(new InvokeError(ERR_INVOKE_CANCELLED, reason ?? "Invoke cancelled")));
        reading.cancel(reason);
      });
      this.#collect(maxRows, () => open, deriveContext(ctx ?? UNCANCELLABLE_CONTEXT, { cancellation: reading.token }))
        .then(
          (read) => end(() => resolve(read)),
          (error: unknown) => {
            if (open) return end(() => reject(error));
            if ((error as { code?: unknown } | null)?.code === ERR_INVOKE_CANCELLED) return;
            this.ctx.log.warn(`${this.#owner}: the source failed after its question had ended`, {}, { error });
          },
        )
        .finally(() => reading.dispose());
    });
  }

  async #collect(maxRows: number, wanted: () => boolean, ctx: InvokeContext): Promise<RowsRead> {
    const inputs = (this.ctx.expandValue(this.resource.inputs ?? {}, {}) ?? {}) as Record<string, unknown>;
    const result = await this.#source(inputs, ctx);
    const answered: unknown = this.ctx.expandValue(this.resource.rows, { result });
    if (!isIterable(answered)) {
      throw new InvokeError("ERR_INVALID_VALUE", `${this.#owner}: 'rows' is neither a list nor a stream of rows.`);
    }
    const rows: Rows[number][] = [];
    for await (const row of answered) {
      if (!wanted()) break;
      if (rows.length === maxRows) return { exceeded: "rows" };
      if (row === null || typeof row !== "object" || Array.isArray(row)) {
        throw new InvokeError("ERR_INVALID_VALUE", `${this.#owner}: row ${rows.length + 1} of 'rows' is no object.`);
      }
      rows.push(row as Rows[number]);
    }
    return { rows };
  }
}

const own = (row: Rows[number], property: string): unknown => (Object.hasOwn(row, property) ? row[property] : undefined);

const isIterable = (value: unknown): value is Iterable<unknown> | AsyncIterable<unknown> =>
  typeof value === "object" && value !== null && (Symbol.iterator in value || Symbol.asyncIterator in value);

export async function create(resource: RowsDatasetResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new RowsDatasetInstance(resource, ctx);
}
