/** The `Codec.Extraction` over a JSON document: what `Json.Extraction` and a
 *  module building one from stored settings share. */
import type { Extraction, ExtractionDocument, ExtractionOutcome } from "@telorun/codec";
import { InvokeError, type UrlValue } from "@telorun/sdk";
import { readJsonDocument } from "./json-document.js";
import { ERR_JSON_MALFORMED, fieldFailureOf } from "./json-error.js";
import { compileFields, extractRecord, type Field } from "./json-fields.js";

export interface JsonExtractionSettings {
  readonly fields: Readonly<Record<string, Field>>;
}

const MEDIA_TYPES: readonly string[] = ["application/json", "application/*+json"];

/** The one read behind `invoke` and `extract`, throwing this module's codes. */
export function jsonDocumentReader(settings: JsonExtractionSettings, label: string) {
  const fields = compileFields(settings.fields, label);
  return (content: string | Uint8Array, charset: string | undefined, baseUrl: UrlValue | undefined) =>
    extractRecord(fields, readJsonDocument(content, charset), baseUrl);
}

export function createJsonExtraction(settings: JsonExtractionSettings): Extraction {
  const { fields } = settings;
  const read = jsonDocumentReader(settings, "Json extraction");
  return {
    mediaTypes: () => MEDIA_TYPES,
    settings: () => ({ fields }),
    async extract({ content, charset, baseUrl }: ExtractionDocument): Promise<ExtractionOutcome> {
      try {
        return { outcome: "extracted", fields: read(content, charset ?? undefined, baseUrl ?? undefined) };
      } catch (error) {
        const failure = fieldFailureOf(error);
        if (failure) return { outcome: "fieldFailed", ...failure, message: (error as Error).message };
        if (error instanceof InvokeError && error.code === ERR_JSON_MALFORMED) {
          return { outcome: "malformed", message: error.message };
        }
        throw error;
      }
    },
  };
}
