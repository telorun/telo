import type { ResourceManifest } from "@telorun/sdk";
import { extractFields, type Field } from "./field-extraction.js";
import { createHtmlExtraction } from "./html-extraction.js";
import type { Parsed } from "./html-node.js";

interface ExtractionResource extends ResourceManifest {
  fields: Record<string, Field>;
}

export async function create(resource: ExtractionResource) {
  const label = `${resource.kind} '${resource.metadata.name}'`;
  return {
    ...createHtmlExtraction({ fields: resource.fields }),
    async invoke({ document }: { document: Parsed }): Promise<{ fields: Record<string, unknown> }> {
      return { fields: extractFields(resource.fields, document, label) };
    },
  };
}
