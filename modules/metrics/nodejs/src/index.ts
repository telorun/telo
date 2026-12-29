// For a storage backend: the store contract `Metrics.StoreSink`, `Metrics.Write` and the
// query kinds call, the guards a store is recognised by, the identity of a series and a
// point, and the settings a store reads off its declaration. Importing any of it is
// optional: a store is recognised by its methods.
export type {
  IngestMetric,
  ListSeriesRequest,
  ListSeriesResult,
  ReadPointsRequest,
  ReadPointsResult,
  SeriesDescriptor,
  SeriesSelection,
  StoredPoint,
  StoredSeries,
  IngestOutcome,
  IngestRejection,
  IngestRequest,
  IngestScope,
  MetricsBoundedReadSource,
  MetricsSource,
  MetricsStore,
  SourceLimits,
  StoreSettings,
  SummaryDataPoint,
  SummaryMetric,
  SummaryQuantile,
} from "./store-contract.js";
export {
  ERR_METRICS_COMPONENT_INVALID,
  ERR_METRICS_EXPRESSION_INVALID,
  ERR_METRICS_HISTOGRAM_NOT_REDUCED,
  ERR_METRICS_QUERY_TOO_LARGE,
  ERR_METRICS_STORE_UNAVAILABLE,
  boundsSourceReads,
  isMetricsSource,
  isMetricsStore,
} from "./store-contract.js";
export {
  isReservedLabel,
  seriesLabelView,
  toRawSeries,
  sourceReader,
  pinnedNames,
  SourceLimitExceeded,
  SCOPE_NAME_LABEL,
  SCOPE_VERSION_LABEL,
} from "./stored-series.js";
export type { SeriesToStore } from "./ingest-series.js";
export { seriesToStore, targetOf } from "./ingest-series.js";

// For a query front end (an HTTP API, a UI's text mode): PromQL text ⇄ a
// `Metrics.Expression` value, the value read into the evaluator's tree
// (`readExpression`), and the evaluator over any sample reader.
export type * from "./promql/expression.js";
export type { Labels, RawSample, RawSeries, Sample, Series as EvaluatedSeries, Value } from "./promql/values.js";
export type { EvaluationOptions, SampleReader, SelectorSpan } from "./promql/evaluator.js";
export type { EvaluationWindow } from "./promql/window.js";
export { matcherMatches, PromqlSyntaxError } from "./promql/parser.js";
export { unreducedSelectors } from "./promql/histogram-reduction.js";
export { parsePromql, printPromql } from "./expression-text.js";
export { evaluateInstant, evaluateRange, windowSelections, QueryTooLargeError } from "./promql/evaluator.js";
export { PromqlEvaluationError } from "./promql/values.js";
export { FloatHistogram } from "./promql/native-histogram.js";
export { readExpression, selectorsOf } from "./query-engine.js";
export type { ExpressionValue, MetricResolver, ReadExpressionOptions } from "./query-engine.js";
export { parsePromDuration } from "./promql/duration.js";
export { exemplarsOf, metadataOf, seriesInWindow } from "./query-controllers.js";
export type { ExemplarEntry } from "./query-controllers.js";
export type { SeriesTarget } from "./store-identity.js";
export { pointKey, seriesDigest } from "./store-identity.js";
export { sourceLimitsOf, storeSettingsOf } from "./store-settings.js";

import { createObservable } from "./observable-instrument.js";
import { createRuntimeInstrument } from "./runtime-instrument.js";
import { createSynchronous } from "./synchronous-instrument.js";

// Controller entry points. Each kind's `controllers:` candidate selects one of these by
// PURL fragment, so the module is one bundle; a backend re-exports them under its own kinds.
export const Counter = { create: createSynchronousOf("counter") };
export const UpDownCounter = { create: createSynchronousOf("upDownCounter") };
export const Histogram = { create: createSynchronousOf("histogram") };
export const Gauge = { create: createSynchronousOf("gauge") };
export const ObservableCounter = { create: createObservableOf("observableCounter") };
export const ObservableUpDownCounter = { create: createObservableOf("observableUpDownCounter") };
export const ObservableGauge = { create: createObservableOf("observableGauge") };

function createSynchronousOf(type: Parameters<typeof createSynchronous>[0]) {
  return (resource: Parameters<typeof createSynchronous>[1], ctx: Parameters<typeof createSynchronous>[2]) =>
    createSynchronous(type, resource, ctx);
}

function createObservableOf(type: Parameters<typeof createObservable>[0]) {
  return (resource: Parameters<typeof createObservable>[1], ctx: Parameters<typeof createObservable>[2]) =>
    createObservable(type, resource, ctx);
}

export const RuntimeCounter = { create: createRuntimeInstrument("counter") };
export const RuntimeUpDownCounter = { create: createRuntimeInstrument("upDownCounter") };
export const RuntimeHistogram = { create: createRuntimeInstrument("histogram") };
export { Evaluate, EvaluateRange, Exemplars, LabelNames, LabelValues, Metadata, Query, Series } from "./query-controllers.js";
export * as Record from "./record-controller.js";
export * as StoreSink from "./store-sink-controller.js";
export * as Write from "./write-controller.js";
