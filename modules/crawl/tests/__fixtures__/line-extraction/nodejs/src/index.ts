import type { Extraction as ExtractionContract, ExtractionDocument, ExtractionOutcome } from "@telorun/codec";
import { InvokeError, type ResourceManifest } from "@telorun/sdk";

interface Field {
  line: string;
  type: "text" | "integer";
}

interface ExtractionResource extends ResourceManifest {
  fields: Record<string, Field>;
}

function read(fields: Record<string, Field>, content: Uint8Array): ExtractionOutcome {
  const lines = new Map<string, string>();
  for (const line of new TextDecoder().decode(content).split("\n").filter(Boolean)) {
    const at = line.indexOf(": ");
    if (at === -1) return { outcome: "malformed", message: `'${line}' is no 'name: value' line.` };
    lines.set(line.slice(0, at), line.slice(at + 2));
  }
  const record: Record<string, unknown> = {};
  for (const [field, { line, type }] of Object.entries(fields)) {
    const text = lines.get(line);
    const value = type === "integer" ? Number(text) : text;
    if (value === undefined || Number.isNaN(value)) {
      return { outcome: "fieldFailed", field, selector: line, message: `'${field}' has no ${type} at '${line}'.` };
    }
    record[field] = value;
  }
  return { outcome: "extracted", fields: record };
}

export const Extraction = {
  async create({ fields }: ExtractionResource): Promise<ExtractionContract & { invoke(inputs: { content: Uint8Array }): Promise<unknown> }> {
    return {
      mediaTypes: () => ["application/x-acme-lines"],
      settings: () => ({ fields }),
      extract: async ({ content }: ExtractionDocument) => read(fields, content),
      async invoke({ content }) {
        const outcome = read(fields, content);
        if (outcome.outcome !== "extracted") throw new InvokeError("ERR_LINES_UNREADABLE", outcome.message);
        return { fields: outcome.fields };
      },
    };
  },
};
