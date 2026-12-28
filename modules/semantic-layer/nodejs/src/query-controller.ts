import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { askDataset, type AnswerRow, type DatasetCaller, type DatasetQuestion } from "./ask-dataset.js";
import { isDataset } from "./dataset-contract.js";

interface QueryResource extends DatasetQuestion {
  metadata: { name: string };
  dataset: unknown;
}

export async function create(resource: QueryResource, ctx: ResourceContext): Promise<ResourceInstance> {
  const dataset = ctx.resolveRef(
    resource.dataset,
    isDataset,
    () => `SemanticLayer.Query "${resource.metadata.name}": 'dataset'`,
    "SemanticLayer.Dataset",
  );
  return {
    async invoke(inputs: DatasetCaller, invokeCtx?: InvokeContext): Promise<{ rows: AnswerRow[]; previous?: (AnswerRow | null)[] }> {
      const question: DatasetQuestion = {
        ...resource,
        grains: ctx.expandValue(resource.grains, {}),
        filters: ctx.expandValue(resource.filters, {}),
        limit: ctx.expandValue(resource.limit, {}),
      };
      const { rows, previous } = await askDataset(dataset, question, inputs, ctx, invokeCtx);
      return { rows, ...(previous && { previous }) };
    },
  };
}
