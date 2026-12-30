/** The `Codec.Extraction` over a whole XML document: what `Xml.Extraction` and a
 *  module building one from stored settings share. */
import type { Extraction, ExtractionDocument, ExtractionOutcome } from "@telorun/codec";
import { InvokeError, type UrlValue } from "@telorun/sdk";
import { readDocumentElement } from "./document-tree.js";
import { compileFields, extractRecord, fieldFailureOf, type FieldSpec } from "./field-projection.js";
import { XML_NS } from "./sax-session.js";
import { ERR_XML_ENTITY_REFUSED, ERR_XML_MALFORMED } from "./xml-error.js";

export interface XmlExtractionSettings {
  readonly fields: Readonly<Record<string, FieldSpec>>;
  readonly namespaces?: Readonly<Record<string, string>>;
}

const MEDIA_TYPES: readonly string[] = ["application/xml", "text/xml", "application/*+xml"];

/**
 * The one read behind `invoke` and `extract`, throwing this module's codes; the
 * selects are compiled here, so `ERR_XML_SELECTOR_INVALID` and
 * `ERR_XML_PREFIX_UNDECLARED` are thrown when it is made.
 */
export function xmlDocumentReader(settings: XmlExtractionSettings, label: string) {
  const namespaces: Record<string, string> = { ...settings.namespaces, xml: XML_NS };
  const fields = compileFields(settings.fields, namespaces, label);
  return async (content: string | Uint8Array, charset: string | undefined, baseUrl: UrlValue | undefined) =>
    extractRecord(fields, await readDocumentElement(content, charset), namespaces, { base: baseUrl }, label);
}

export function createXmlExtraction(settings: XmlExtractionSettings): Extraction {
  const { fields, namespaces } = settings;
  const read = xmlDocumentReader(settings, "Xml extraction");
  return {
    mediaTypes: () => MEDIA_TYPES,
    settings: () => ({ fields, ...(namespaces === undefined ? {} : { namespaces }) }),
    async extract({ content, charset, baseUrl }: ExtractionDocument): Promise<ExtractionOutcome> {
      try {
        return { outcome: "extracted", fields: await read(content, charset ?? undefined, baseUrl ?? undefined) };
      } catch (error) {
        const failure = fieldFailureOf(error);
        if (failure) return { outcome: "fieldFailed", ...failure, message: (error as Error).message };
        if (error instanceof InvokeError && (error.code === ERR_XML_MALFORMED || error.code === ERR_XML_ENTITY_REFUSED)) {
          return { outcome: "malformed", message: error.message };
        }
        throw error;
      }
    },
  };
}
