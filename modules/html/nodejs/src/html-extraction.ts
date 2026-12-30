/** The `Codec.Extraction` over an HTML page: what `Html.Extraction` and a module
 *  building one from stored settings share. */
import type { Extraction, ExtractionDocument, ExtractionOutcome } from "@telorun/codec";
import { extractFields, fieldFailureOf, type Field } from "./field-extraction.js";
import { parsePage } from "./html-parsing.js";

export interface HtmlExtractionSettings {
  readonly fields: Readonly<Record<string, Field>>;
}

const MEDIA_TYPES: readonly string[] = ["text/html", "application/xhtml+xml"];

export function createHtmlExtraction(settings: HtmlExtractionSettings): Extraction {
  const { fields } = settings;
  return {
    mediaTypes: () => MEDIA_TYPES,
    settings: () => ({ fields }),
    async extract({ content, charset, baseUrl }: ExtractionDocument): Promise<ExtractionOutcome> {
      // Parsing never refuses a document, so there is no malformed outcome.
      const page = parsePage(
        { bytes: content, ...(charset === null ? {} : { charset }) },
        baseUrl === null ? {} : { baseUrl },
      );
      try {
        return { outcome: "extracted", fields: extractFields(fields, page) };
      } catch (error) {
        const failure = fieldFailureOf(error);
        if (!failure) throw error;
        return { outcome: "fieldFailed", ...failure, message: (error as Error).message };
      }
    },
  };
}
