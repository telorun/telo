import type { ResourceManifest } from "@telorun/sdk";
import { extractFields, type ExtractionInstance, type Field } from "./field-extraction.js";
import type { Parsed } from "./html-node.js";

interface ExtractionResource extends ResourceManifest {
  fields: Record<string, Field>;
}

export async function create(resource: ExtractionResource): Promise<
  ExtractionInstance & { invoke(inputs: { document: Parsed }): Promise<{ fields: Record<string, unknown> }> }
> {
  const label = `${resource.kind} '${resource.metadata.name}'`;
  return {
    // The evaluated fields, read by a holder extracting through `@telorun/html`.
    fields: resource.fields,
    async invoke({ document }) {
      return { fields: extractFields(resource.fields, document, label) };
    },
  };
}
