// The `@telorun/html` code specifier: what another module's controller imports
// to extract typed fields from a page as `Html.Extraction` does.
export { extractFields, type Field, type FieldType } from "./field-extraction.js";
export { createHtmlExtraction, type HtmlExtractionSettings } from "./html-extraction.js";
export type { ElementNode, HtmlNode, Parsed } from "./html-node.js";
