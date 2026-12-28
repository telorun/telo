import { InvokeError, isParameterizedSql, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { SqlFragments } from "@telorun/sql";
import { SqlDataset, type SqlDatasetResource } from "./sql-dataset.js";

interface SelectDatasetResource extends SqlDatasetResource {
  select: unknown;
}

/** The SELECT as a derived table, its holes read once and bound. */
export async function create(resource: SelectDatasetResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new SqlDataset(resource, ctx, (_connection, owner) => {
    const written: unknown = ctx.expandValue(resource.select, {});
    if (typeof written !== "string" && !isParameterizedSql(written)) {
      throw new InvokeError("ERR_INVALID_VALUE", `${owner}: 'select' is no SQL text.`);
    }
    const select = typeof written === "string" ? new SqlFragments().text(written) : SqlFragments.fromTemplate(written);
    // The line break ends a comment the SELECT may end with.
    return { from: new SqlFragments().text("(").append(select).text('\n) AS "source"') };
  });
}
