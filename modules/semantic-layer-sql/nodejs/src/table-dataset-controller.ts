import { InvokeError, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { isSqlSchema, SqlFragments, type DeclaredTable } from "@telorun/sql";
import { SqlDataset, type SqlDatasetResource } from "./sql-dataset.js";

interface TableDatasetResource extends SqlDatasetResource {
  schema: unknown;
  table: unknown;
}

/** A table resource as every engine's `Table` kind exposes it. */
interface DeclaredTableHolder {
  readonly declaration: DeclaredTable;
}

const isDeclaredTable = (value: unknown): value is DeclaredTableHolder =>
  typeof (value as Partial<DeclaredTableHolder> | null)?.declaration?.name === "string";

/** The table as its schema addresses it, with the columns it offers its readers. */
export async function create(resource: TableDatasetResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new SqlDataset(resource, ctx, (connection, owner) => {
    const schema = ctx.resolveRef(resource.schema, isSqlSchema, () => `${owner}: 'schema'`, "Sql.Schema");
    // The twin of `SEMANTIC_LAYER_SCHEMA_CONNECTION_MISMATCH`, for what no rule sees.
    if (schema.connection !== connection) {
      throw new InvokeError(
        "ERR_SEMANTIC_LAYER_SCHEMA_CONNECTION_MISMATCH",
        `${owner}: 'schema' runs on another connection than 'connection', so the dataset would look for its table in another database. ` +
          "Name the schema's connection, or the schema on this one.",
      );
    }
    const { declaration } = ctx.resolveRef(resource.table, isDeclaredTable, () => `${owner}: 'table'`, "Sql.Table");
    const internal = new Set(declaration.internalColumns);
    return {
      from: new SqlFragments().text(schema.qualifiedTableName(declaration)),
      columns: new Map(declaration.columns.filter(({ name }) => !internal.has(name)).map(({ name, type }) => [name, type])),
    };
  });
}
