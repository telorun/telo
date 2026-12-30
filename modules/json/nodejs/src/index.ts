// Controller entry points. Each kind's `controllers:` candidate selects one of
// these by PURL fragment, so the whole module is one bundle.
export * as Extraction from "./json-extraction-controller.js";

// The code library `exports.code` names: a module holding an extraction's
// evaluated `fields` builds the extraction `Json.Extraction` is from them.
export { createJsonExtraction } from "./json-extraction.js";
export type { JsonExtractionSettings } from "./json-extraction.js";
export type { Field, FieldType } from "./json-fields.js";
