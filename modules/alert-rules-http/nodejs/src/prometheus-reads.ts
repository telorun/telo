import { Ruler } from "@telorun/alert-rules";
import { canonicalTypeSchemaId, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { alertsData, readListing, rulesData, type RuleFilter } from "./rule-listing.js";

/**
 * The handlers of Prometheus' rules API reads (`/api/v1/rules`, `/api/v1/alerts`),
 * which Grafana reads: each answers Prometheus' envelope, a parameter it cannot
 * read included, so the route picks the status from the answer.
 */

interface ReadManifest {
  kind: string;
  metadata: { name: string };
  ruler: unknown;
}

type Answer = { status: "success"; data: unknown } | { status: "error"; errorType: "bad_data"; error: string };

const list = (value: unknown): string[] => (value === undefined ? [] : (Array.isArray(value) ? value : [value]).map(String));

/** A parameter named `name` or `name[]`, as Prometheus clients write a repeated one. */
function parameter(query: Record<string, unknown>, name: string): string[] {
  return [...list(query[name]), ...list(query[`${name}[]`])];
}

/** The filter the query asks for, or the text of the parameter it cannot read. */
function filterOf(query: Record<string, unknown>): RuleFilter | string {
  const [type] = parameter(query, "type");
  if (type !== undefined && type !== "alert" && type !== "record") return `invalid parameter "type": must be "alert" or "record"`;
  const [exclude] = parameter(query, "exclude_alerts");
  if (exclude !== undefined && exclude !== "true" && exclude !== "false") return `invalid parameter "exclude_alerts": cannot parse "${exclude}" to a boolean`;
  return {
    ...(type === undefined ? {} : { type }),
    ruleNames: parameter(query, "rule_name"),
    groupNames: parameter(query, "rule_group"),
    files: parameter(query, "file"),
    excludeAlerts: exclude === "true",
  };
}

/** The shape a saved group's definition is read back into values through, named as alert-rules declares it. */
const GROUP_DEFINITION = { $ref: canonicalTypeSchemaId("AlertRules", "GroupDefinition") };

function listingOf(ruler: Ruler.Ruler, ctx: ResourceContext, invokeCtx: InvokeContext) {
  return readListing(ruler, invokeCtx, (definition) => ctx.readPlainEncoded(definition, GROUP_DEFINITION) as typeof definition);
}

function rulerOf(resource: ReadManifest, ctx: ResourceContext): Ruler.Ruler {
  const describe = () => `${resource.kind} "${resource.metadata.name}": 'ruler'`;
  return ctx.resolveRef(resource.ruler, Ruler.isRuler, describe, "AlertRules.Ruler");
}

/** AlertRulesHttp.ListRules. */
export const ListRules = {
  async create(resource: ReadManifest, ctx: ResourceContext): Promise<ResourceInstance> {
    const ruler = rulerOf(resource, ctx);
    return {
      async invoke(inputs: { query: Record<string, unknown> }, invokeCtx: InvokeContext): Promise<Answer> {
        const filter = filterOf(inputs.query);
        if (typeof filter === "string") return { status: "error", errorType: "bad_data", error: filter };
        return { status: "success", data: rulesData(await listingOf(ruler, ctx, invokeCtx), filter) };
      },
      snapshot: () => ({}),
    };
  },
};

/** AlertRulesHttp.ListAlerts. */
export const ListAlerts = {
  async create(resource: ReadManifest, ctx: ResourceContext): Promise<ResourceInstance> {
    const ruler = rulerOf(resource, ctx);
    return {
      async invoke(inputs: unknown, invokeCtx: InvokeContext): Promise<Answer> {
        return { status: "success", data: alertsData(await readListing(ruler, invokeCtx, (definition) => definition)) };
      },
      snapshot: () => ({}),
    };
  },
};
