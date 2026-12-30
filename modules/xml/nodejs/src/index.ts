// Controller entry points. Each kind's `controllers:` candidate selects one of
// these by PURL fragment, so the whole module is one bundle.
export * as Parse from "./xml-tree-controller.js";
export * as Records from "./xml-records-controller.js";
export * as Extraction from "./xml-extraction-controller.js";

// The code library `exports.code` names: a module streaming records of its own
// (a sitemap) reads them through `createRecordReader` and decides what an
// unreadable one means; one holding stored settings builds the extraction
// `Xml.Extraction` is through `createXmlExtraction`.
export { createXmlExtraction } from "./xml-extraction.js";
export type { XmlExtractionSettings } from "./xml-extraction.js";
export { createRecordReader } from "./record-reader.js";
export type { RecordReader, RecordReaderConfig } from "./record-reader.js";
export type { RecordItem } from "./record-stream.js";
export type { FieldSpec, FieldType } from "./field-projection.js";
