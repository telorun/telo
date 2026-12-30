import { InvokeError, type ResourceManifest, type UrlValue } from "@telorun/sdk";
import type { FieldSpec } from "./field-projection.js";
import { createXmlExtraction, xmlDocumentReader } from "./xml-extraction.js";

interface ExtractionResource extends ResourceManifest {
  fields: Record<string, FieldSpec>;
  namespaces?: Record<string, string>;
}

export async function create(resource: ExtractionResource) {
  const settings = { fields: resource.fields, namespaces: resource.namespaces };
  const read = xmlDocumentReader(settings, `${resource.kind} '${resource.metadata.name}'`);
  return {
    ...createXmlExtraction(settings),
    async invoke({ content, baseUrl }: { content: unknown; baseUrl?: UrlValue | null }) {
      if (typeof content !== "string" && !(content instanceof Uint8Array)) {
        throw new InvokeError("ERR_INPUT_INVALID", "`content` must be text or bytes.");
      }
      return { fields: await read(content, undefined, baseUrl ?? undefined) };
    },
  };
}
