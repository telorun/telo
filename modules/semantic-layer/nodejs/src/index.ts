// Controllers, one namespace or object per kind.
export { AggregateMeasure, CumulativeMeasure, RatioMeasure } from "./measure-declaration.js";
export * as RowsDataset from "./rows-dataset-controller.js";
export * as Query from "./query-controller.js";
export * as Evaluate from "./evaluate-controller.js";

// The one entry a dataset is read through, for whatever asks a question of one.
export { askDataset } from "./ask-dataset.js";
export type { AnswerRow, AskingHost, DatasetAnswer, DatasetCaller, DatasetQuestion } from "./ask-dataset.js";
export { computedQuestion } from "./computed-question.js";
export type { Grain, WeekStart } from "./calendar.js";

// What a dataset backend implements, and what it reads its declaration and its values with.
export { isDataset } from "./dataset-contract.js";
export type {
  Dataset,
  DatasetExceeded,
  DatasetDimension,
  DatasetField,
  DatasetFilter,
  DatasetMeasure,
  DatasetRangeResult,
  DatasetReadRequest,
  DatasetReadResult,
  DatasetRow,
  DatasetSettings,
  FieldType,
  FieldValue,
  WrittenFilter,
} from "./dataset-contract.js";
export { declareDataset } from "./declared-dataset.js";
export { filteredPeriod } from "./filter-values.js";
export type { DatasetResource, DeclaredDataset } from "./declared-dataset.js";
export { isAggregateMeasure } from "./measure-declaration.js";
export type { Aggregate, Measure, MeasureDeclaration, SourceMeasure } from "./measure-declaration.js";
export { passes as passesFilter } from "./record-groups.js";
export { writtenDeclaration } from "./source-declaration.js";
export { compareValues, rowOrder } from "./value-order.js";
export type { Sort } from "./value-order.js";
