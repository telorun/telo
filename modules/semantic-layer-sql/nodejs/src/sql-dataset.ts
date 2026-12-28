import { InvokeError, isParameterizedSql, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import {
  declareDataset,
  isAggregateMeasure,
  type Aggregate,
  type Dataset,
  type DatasetField,
  type DatasetRangeResult,
  type DatasetReadRequest,
  type DatasetReadResult,
  type DatasetResource,
  type DatasetRow,
  type DeclaredDataset,
} from "@telorun/semantic-layer";
import {
  boundsReads,
  isSqlConnection,
  rendersCodePointCollation,
  rendersTimeBuckets,
  SqlFragments,
  type SqlBoundedReadConnection,
} from "@telorun/sql";
import { DatasetStatements, type DatasetDialect } from "./dataset-statements.js";
import { readField, readWhole } from "./field-values.js";

export interface SqlDatasetResource extends DatasetResource {
  connection: unknown;
}

/** Where a dataset's records are. */
export interface SqlSource {
  /** What stands after FROM. */
  readonly from: SqlFragments;
  /** The columns a field may name, each with its declared type, where the declaration of the records says them. */
  readonly columns?: ReadonlyMap<string, string>;
}

/** Whether a column is of SQL's narrower approximate type, which an engine may add up and compare in as few digits. */
const isSinglePrecision = (type: string | undefined): boolean => type?.toLowerCase() === "real";

/** A dataset over a table or a SELECT; every read is one statement the database can be told to end. */
export class SqlDataset implements ResourceInstance, Dataset {
  readonly init: DeclaredDataset["init"];
  readonly restriction: DeclaredDataset["restriction"];
  readonly #declared: DeclaredDataset;
  readonly #connection: SqlBoundedReadConnection;
  readonly #statements: DatasetStatements;
  readonly #owner: string;

  constructor(resource: SqlDatasetResource, ctx: ResourceContext, sourceOf: (connection: SqlBoundedReadConnection, owner: string) => SqlSource) {
    this.#owner = `${resource.kind ?? "Dataset"} "${resource.metadata.name}"`;
    const { connection, dialect } = this.#connect(resource, ctx);
    this.#connection = connection;
    const { from, columns } = sourceOf(connection, this.#owner);
    this.#declared = declareDataset(resource, ctx, { fragments: from.fragments, values: from.boundValues });
    this.init = this.#declared.init;
    this.restriction = this.#declared.restriction;

    const { settings, dimensionFields, measures } = this.#declared;
    const fieldOf = (field: unknown, list: "dimensions" | "measures", name: string): SqlFragments => {
      if (isParameterizedSql(field)) return SqlFragments.fromTemplate(field);
      const column = String(field);
      // The twins of `SEMANTIC_LAYER_DIMENSION_UNKNOWN_COLUMN` and `SEMANTIC_LAYER_MEASURE_UNKNOWN_COLUMN`.
      if (columns && !columns.has(column)) {
        throw new InvokeError(
          list === "dimensions" ? "ERR_SEMANTIC_LAYER_DIMENSION_UNKNOWN_COLUMN" : "ERR_SEMANTIC_LAYER_MEASURE_UNKNOWN_COLUMN",
          `${this.#owner}: '${list}.${name}' reads the column '${column}', which its table does not declare in 'columns'. ` +
            "Name one it declares, or write an expression with !sql.",
        );
      }
      return new SqlFragments().text(dialect.quoteIdentifier(column));
    };
    const inSinglePrecision = (field: unknown): boolean => typeof field === "string" && isSinglePrecision(columns?.get(field));
    const dimensions = Object.fromEntries(
      Object.entries(settings.dimensions).map(([name, field]) => {
        const source = dimensionFields[name];
        return [name, { field, expression: fieldOf(source, "dimensions", name), singlePrecision: inSinglePrecision(source) }];
      }),
    );
    const aggregates: Record<string, { field: DatasetField; aggregate: Aggregate; expression?: SqlFragments; singlePrecision?: boolean }> = {};
    for (const [name, measure] of Object.entries(measures)) {
      if (measure.computed !== "source") continue;
      if (!isAggregateMeasure(measure)) {
        throw new InvokeError("ERR_INVALID_VALUE", `${this.#owner}: the measure '${name}' is of no kind a database can be asked for.`);
      }
      const { aggregate } = measure;
      const field = measure.field ?? (aggregate === "count" ? undefined : name);
      let expression = field === undefined ? undefined : fieldOf(field, "measures", name);
      const singlePrecision = aggregate !== "count" && inSinglePrecision(field);
      if (expression && (aggregate === "sum" || aggregate === "avg") && singlePrecision) {
        expression = new SqlFragments().text("CAST(").append(expression).text(" AS DOUBLE PRECISION)");
      }
      aggregates[name] = { field: settings.measures[name], aggregate, singlePrecision, ...(expression && { expression }) };
    }
    this.#statements = new DatasetStatements(dialect, from, dimensions, aggregates);
  }

  /** The connection, refused here where it could not end a read or would answer other rows than another engine. */
  #connect(resource: SqlDatasetResource, ctx: ResourceContext): { connection: SqlBoundedReadConnection; dialect: DatasetDialect } {
    const connection = ctx.resolveRef(resource.connection, isSqlConnection, () => `${this.#owner}: 'connection'`, "Sql.Connection");
    if (!boundsReads(connection)) {
      throw new Error(
        `${this.#owner}: its connection cannot end a running read here, so a question could run without limit. ` +
          "Start the application with Node.js or the telo executable, or keep the records in a database whose connection can.",
      );
    }
    const { dialect } = connection;
    if (!rendersTimeBuckets(dialect) || !rendersCodePointCollation(dialect)) {
      const lacking = rendersTimeBuckets(dialect) ? "compare text by code point" : "place times in buckets";
      throw new Error(`${this.#owner}: the engine of its connection cannot ${lacking}. Use a newer version of the module it comes from.`);
    }
    return { connection, dialect };
  }

  settings() {
    return this.#declared.settings;
  }

  async read(request: DatasetReadRequest, ctx?: InvokeContext): Promise<DatasetReadResult> {
    const { dimensions, measures, maxRows, timeoutMs } = request;
    const limit = Math.min(request.limit ?? Infinity, maxRows + 1);
    const result = await this.#connection.executeBoundedRead(this.#statements.read(request, limit), timeoutMs, ctx);
    if (result.timedOut) return { rows: [], exceeded: "duration" };
    if (result.rows.length > maxRows) return { rows: [], exceeded: "rows" };
    const settings = this.settings();
    const at = (name: string) => `${this.#owner}: '${name}'`;
    return {
      rows: result.rows.map((row): DatasetRow => {
        const read: Record<string, DatasetRow[string]> = {};
        dimensions.forEach(({ name, buckets }, index) => {
          const value = row[`r${index}`];
          read[name] = buckets ? buckets[Number(readWhole(value, at(name)))] : readField(value, settings.dimensions[name], at(name));
        });
        measures.forEach((name, index) => (read[name] = readField(row[`v${index}`], settings.measures[name], at(name))));
        return read;
      }),
    };
  }

  async range({ dimension, filters, timeoutMs }: Parameters<Dataset["range"]>[0], ctx?: InvokeContext): Promise<DatasetRangeResult> {
    const result = await this.#connection.executeBoundedRead(this.#statements.range(dimension, filters), timeoutMs, ctx);
    if (result.timedOut) return { exceeded: "duration" };
    const field = this.settings().dimensions[dimension];
    const [minimum, maximum] = [result.rows[0].first, result.rows[0].last].map((value) => readField(value, field, `${this.#owner}: '${dimension}'`));
    return minimum === null || maximum === null ? {} : { range: { minimum: Number(minimum), maximum: Number(maximum) } };
  }
}
