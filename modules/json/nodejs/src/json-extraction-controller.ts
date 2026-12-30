import { InvokeError, type ResourceManifest, type UrlValue } from "@telorun/sdk";
import { createJsonExtraction, jsonDocumentReader } from "./json-extraction.js";
import type { Field } from "./json-fields.js";

interface ExtractionResource extends ResourceManifest {
  fields: Record<string, Field>;
}

export async function create(resource: ExtractionResource) {
  const settings = { fields: resource.fields };
  const read = jsonDocumentReader(settings, `${resource.kind} '${resource.metadata.name}'`);
  return {
    ...createJsonExtraction(settings),
    async invoke({ content, baseUrl }: { content: unknown; baseUrl?: UrlValue | null }) {
      if (typeof content !== "string" && !(content instanceof Uint8Array)) {
        throw new InvokeError("ERR_INPUT_INVALID", "`content` must be text or bytes.");
      }
      return { fields: read(content, undefined, baseUrl ?? undefined) };
    },
  };
}
