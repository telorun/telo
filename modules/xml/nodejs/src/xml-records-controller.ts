import { Stream, type ResourceManifest, type UrlValue } from "@telorun/sdk";
import type { FieldSpec } from "./field-projection.js";
import { createRecordReader } from "./record-reader.js";

interface RecordsResource extends ResourceManifest {
  namespaces?: Record<string, string>;
  match: string;
  fields: Record<string, FieldSpec>;
  maxBytes?: number;
  maxRecordBytes?: number;
}

export async function create(resource: RecordsResource) {
  const reader = createRecordReader({
    ...resource,
    label: `${resource.kind} '${resource.metadata.name}'`,
  });
  return {
    async invoke({ content, baseUrl }: { content: unknown; baseUrl?: UrlValue | null }) {
      async function* records() {
        for await (const item of reader.read(content, { baseUrl })) {
          if ("record" in item) yield item.record;
        }
      }
      return { records: new Stream(records()) };
    },
  };
}
