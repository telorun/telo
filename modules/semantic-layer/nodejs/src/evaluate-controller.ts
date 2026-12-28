import { formatTimestamp } from "@telorun/cel";
import {
  celTimestampFromMillis,
  durationMs,
  InvokeError,
  isCelTimestamp,
  timestampMillis,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { askDataset } from "./ask-dataset.js";
import { isDataset, type WrittenFilter } from "./dataset-contract.js";

interface EvaluateResource {
  metadata: { name: string };
  dataset: unknown;
  measure: string;
  dimensions?: string[] | null;
  window?: unknown;
  filters?: WrittenFilter[] | null;
  principal?: Record<string, unknown> | null;
}

interface Sample {
  labels: Record<string, string>;
  value: number;
}

export async function create(resource: EvaluateResource, ctx: ResourceContext): Promise<ResourceInstance> {
  const owner = `SemanticLayer.Evaluate "${resource.metadata.name}"`;
  const dataset = ctx.resolveRef(resource.dataset, isDataset, () => `${owner}: 'dataset'`, "SemanticLayer.Dataset");
  const { timeDimension } = dataset.settings();
  const windowMs = durationMs(resource.window);
  if (windowMs !== undefined && timeDimension === undefined) {
    throw new InvokeError(
      "ERR_SEMANTIC_LAYER_TIME_DIMENSION_INVALID",
      `${owner}: 'window' reads a period of ${dataset.settings().name}, which has no 'timeDimension'. Declare one on the dataset, or leave 'window' out.`,
    );
  }
  const dimensions = resource.dimensions ?? [];

  return {
    async invoke({ time }: { time: CelTimestamp }, invokeCtx?: InvokeContext): Promise<{ samples: Sample[] }> {
      const filters: WrittenFilter[] = [...((ctx.expandValue(resource.filters, {}) as WrittenFilter[] | undefined | null) ?? [])];
      if (timeDimension !== undefined) {
        filters.push({ dimension: timeDimension, operator: "lt", value: time });
        if (windowMs !== undefined) {
          filters.push({ dimension: timeDimension, operator: "gte", value: celTimestampFromMillis(timestampMillis(time) - windowMs) });
        }
      }
      const question = { dimensions, measures: [resource.measure], filters };
      const { rows } = await askDataset(dataset, question, { principal: resource.principal ?? null }, ctx, invokeCtx);
      return {
        samples: rows.flatMap((row) => {
          const value = row[resource.measure];
          if (value === null) return [];
          const labels = Object.fromEntries(dimensions.map((name) => [name, labelText(row[name])]));
          return [{ labels, value: Number(value) }];
        }),
      };
    },
  };
}

/** A dimension's value as a label: text, empty where a record holds none. */
const labelText = (value: unknown): string => (value === null ? "" : isCelTimestamp(value) ? formatTimestamp(value) : String(value));
