import { RuntimeError } from "@telorun/sdk";
import type { Extraction } from "@telorun/codec";
import { createHtmlExtraction, type HtmlExtractionSettings } from "@telorun/html";
import { createJsonExtraction, type JsonExtractionSettings } from "@telorun/json";
import { createXmlExtraction, type XmlExtractionSettings } from "@telorun/xml";

/** A saved page type's `extract`: the kind it names, and that kind's settings beside it. */
export type ExtractionDefinition = { readonly kind: string } & Readonly<Record<string, unknown>>;

/** What builds each extraction a saved site may name, from the settings its kind takes. */
const BUILDERS: Readonly<Record<string, (settings: Readonly<Record<string, unknown>>) => Extraction>> = {
  "Html.Extraction": (settings) => createHtmlExtraction(settings as unknown as HtmlExtractionSettings),
  "Json.Extraction": (settings) => createJsonExtraction(settings as unknown as JsonExtractionSettings),
  "Xml.Extraction": (settings) => createXmlExtraction(settings as unknown as XmlExtractionSettings),
};

/** A field as each of those kinds declares one: its type, and the fields of what it matches. */
interface TypedField {
  readonly type?: string;
  readonly fields?: Readonly<Record<string, TypedField>>;
}

/** `record` with each `integer` field an int64, as the kind's output contract types it. */
function withInt64Fields(fields: Readonly<Record<string, TypedField>>, record: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).map(([name, value]) => {
      const field = fields[name];
      const typed = (item: unknown): unknown => {
        if (item === null || item === undefined || !field) return item;
        if (field.fields) return withInt64Fields(field.fields, item as Record<string, unknown>);
        return field.type === "integer" && typeof item === "number" ? BigInt(item) : item;
      };
      return [name, Array.isArray(value) && field?.type !== "any" ? value.map(typed) : typed(value)];
    }),
  );
}

/** The extraction a saved page type names, over `prepared`, the settings as its prepared declaration evaluated them. */
export function savedExtraction(
  written: ExtractionDefinition,
  prepared: Readonly<Record<string, unknown>>,
): { extraction: Extraction; typedFields: (record: Readonly<Record<string, unknown>>) => Record<string, unknown> } {
  const build = BUILDERS[written.kind];
  if (!build) throw new RuntimeError("ERR_FATAL", `Crawl: a saved page type names the extraction '${written.kind}', which no saved site may.`);
  const { kind: _kind, metadata: _metadata, ...settings } = prepared;
  return {
    extraction: build(settings),
    typedFields: (record) => withInt64Fields(settings.fields as Readonly<Record<string, TypedField>>, record),
  };
}
