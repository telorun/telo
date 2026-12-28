import {
  readExpression,
  unreducedSelectors,
  type ExpressionNode,
  type MetricRef,
  type MetricResolver,
  type SelectorNode,
} from "@telorun/metrics";
import { InvokeError, isInvokeError, RuntimeError, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import type { SourceMeasure } from "@telorun/semantic-layer";
import { addsUp, endsInOneSeries, selectorPaths, writesDuration } from "./expression-shape.js";

/** A metric a measure's expression reads. */
export interface MeasuredMetric {
  name: string;
  /** The labels a series of an instrument can carry; absent for a metric named by text, which declares none. */
  labels?: readonly string[];
}

/** What `ExpressionMeasure` declares, as the dataset computing it reads it. */
export interface ExpressionDeclaration extends SourceMeasure {
  tree: ExpressionNode;
  metrics: readonly MeasuredMetric[];
}

export const isExpressionDeclaration = (declaration: { computed: string }): declaration is ExpressionDeclaration =>
  declaration.computed === "source" && "tree" in declaration;

/** What an instrument reference resolves to: its wire name, whether it has buckets, and the scope
 *  it is created under, absent for an instrument the runtime records. */
interface InstrumentView {
  snapshot(): { name: string };
  type?: string;
  scope?: { name: string; version?: string };
}

const isInstrument = (value: unknown): value is InstrumentView =>
  value !== null &&
  typeof value === "object" &&
  typeof (value as InstrumentView).snapshot === "function" &&
  typeof (value as InstrumentView).snapshot().name === "string";

interface ExpressionMeasureResource {
  metadata: { name: string };
  expr: unknown;
  format?: Readonly<Record<string, unknown>> | null;
}

export async function create(resource: ExpressionMeasureResource, ctx: ResourceContext): Promise<ResourceInstance> {
  const owner = `SemanticLayerMetrics.ExpressionMeasure "${resource.metadata.name}"`;
  const instruments = new Map<string, InstrumentView>();
  const resolve: MetricResolver = (metric, where) => {
    if (typeof metric === "string") return metric;
    const instrument = ctx.resolveRef(metric, isInstrument, () => `${owner}: '${where}'`, "Metrics.Instrument");
    const scope = instrument.scope;
    const ref: MetricRef = { name: instrument.snapshot().name, ...(scope ? { scope } : {}) };
    instruments.set(where, instrument);
    return ref;
  };

  let tree: ExpressionNode;
  try {
    tree = readExpression(resource.expr, resolve, "expr", { window: true });
  } catch (error) {
    if (!isInvokeError(error)) throw error;
    throw new RuntimeError(error.code as never, `${owner}: ${error.message}`);
  }
  if (writesDuration(tree)) {
    throw new InvokeError(
      "ERR_SEMANTIC_LAYER_MEASURE_RANGE_INVALID",
      `${owner}: a range is written as a duration. Write 'range: window', which is the bucket the question asks about.`,
    );
  }
  if (!endsInOneSeries(tree)) {
    throw new InvokeError(
      "ERR_SEMANTIC_LAYER_MEASURE_NOT_AGGREGATED",
      `${owner}: the expression can leave several series in a group. Aggregate it, as in ` +
        "'{ aggregate: sum, expr: … }', without 'by' or 'without'.",
    );
  }

  const schemaAt = ctx.resolveSynthesizedSchema?.bind(ctx);
  if (!schemaAt) {
    throw new RuntimeError(
      "ERR_CONTROLLER_HOST_INCOMPATIBLE",
      `${owner}: this host cannot read synthesized schemas, which judging a dimension against the metric's labels needs.`,
    );
  }
  const unreduced = unreducedSelectors(tree);
  const metrics = selectorPaths(tree).map(({ path, node }): MeasuredMetric => {
    const where = `${path}.metric`.replaceAll("/", ".").replace(/\.args\.(\d+)/g, ".args[$1]");
    const instrument = instruments.get(where);
    const name = typeof node.metric === "string" ? node.metric : ((node.metric as MetricRef | undefined)?.name ?? "");
    if (!instrument) return { name };
    if (instrument.type === "histogram" && unreduced.has(node as unknown as SelectorNode)) {
      throw new RuntimeError(
        "ERR_METRICS_HISTOGRAM_NOT_REDUCED" as never,
        `${owner}: '${where}' reads the histogram ${JSON.stringify(name)} whole, and nothing above it turns it into a number. ` +
          "Read a 'component', or apply a function such as histogram_quantile or histogram_count.",
      );
    }
    if (node.component !== undefined && instrument.type !== "histogram") {
      throw new RuntimeError(
        "ERR_METRICS_COMPONENT_INVALID" as never,
        `${owner}: '${where}' names ${JSON.stringify(name)}, which has no ${String(node.component)}: only a histogram has buckets, a count and a sum`,
      );
    }
    const labels = (schemaAt(`/${path}`)?.properties ?? {}) as Record<string, unknown>;
    return { name, labels: Object.keys(labels) };
  });

  const declaration: ExpressionDeclaration = {
    computed: "source",
    empty: null,
    additive: addsUp(tree),
    tree,
    metrics,
    ...(resource.format == null ? {} : { format: resource.format }),
  };
  return { measure: () => declaration } as ResourceInstance & { measure(): ExpressionDeclaration };
}
