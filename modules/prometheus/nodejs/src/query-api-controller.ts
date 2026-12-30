import {
  evaluateInstant,
  evaluateRange,
  exemplarsOf,
  isMetricsSource,
  metadataOf,
  parsePromql,
  readExpression,
  seriesInWindow,
  sourceReader,
  type EvaluationOptions,
  type MetricsSource,
  type Sample,
  type EvaluatedSeries,
  type Value,
} from "@telorun/metrics";
import { isInvokeError, timestampMillis, type ControllerContext, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import { ApiError, apiErrorOf, badParameter, failure, sampleText, success } from "./api-response.js";
import { RequestParameters, durationParameter, selectorsParameter, timeParameter } from "./api-parameters.js";

/**
 * `Prometheus.QueryApi` — a `Telo.Mount` serving the Prometheus HTTP API
 * (https://prometheus.io/docs/prometheus/latest/querying/api/) over a
 * `Metrics.Source`: the endpoints Grafana and `promtool` read, with PromQL
 * parsed and evaluated by the metrics module's own engine.
 */
export function register(_ctx: ControllerContext): void {}

/** Prometheus' own bound on the points of one range query series. */
const MAX_RANGE_POINTS = 11_000;

interface QueryApiManifest {
  kind?: string;
  metadata?: { name?: string };
  source: unknown;
}

interface Reply {
  code(status: number): Reply;
  header(name: string, value: string): Reply;
  send(body: unknown): Reply;
}

interface Request {
  query: unknown;
  body: unknown;
  params: Record<string, string>;
}

interface App {
  hasContentTypeParser(contentType: string): boolean;
  removeContentTypeParser(contentType: string): void;
  addContentTypeParser(
    contentType: string,
    options: { parseAs: "string" },
    parser: (request: unknown, body: string, done: (error: Error | null, body?: unknown) => void) => void,
  ): void;
  route(options: { method: string[]; url: string; handler: (request: Request, reply: Reply) => Promise<Reply> }): void;
}

interface RequestScope {
  forRequest(request: unknown): { context: InvokeContext; reject(error: unknown, options?: { unclaimed?: boolean }): void };
}

type Handler = (params: RequestParameters, request: Request, context: Context) => Promise<unknown>;

interface Context {
  source: MetricsSource;
  invokeCtx: InvokeContext | undefined;
  now: number;
}

const FORM = "application/x-www-form-urlencoded";

export class QueryApi {
  constructor(
    private readonly resource: QueryApiManifest,
    private readonly ctx: ResourceContext,
  ) {}

  private label(): string {
    return `${this.resource.kind ?? "Prometheus.QueryApi"} "${this.resource.metadata?.name ?? ""}"`;
  }

  /** Mount contract, as `Http.Server` drives it: routes are declared on the mount's own scope. */
  register(app: App, prefix: string, requestScope: RequestScope): void {
    const base = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
    if (app.hasContentTypeParser(FORM)) app.removeContentTypeParser(FORM);
    app.addContentTypeParser(FORM, { parseAs: "string" }, (_request, body, done) => {
      const form: Record<string, string[]> = {};
      for (const [key, value] of new URLSearchParams(body)) (form[key] ??= []).push(value);
      done(null, form);
    });
    const serve = (path: string, handler: Handler) =>
      app.route({
        method: ["GET", "POST"],
        url: `${base}/api/v1/${path}`,
        handler: async (request, reply) => {
          try {
            const context: Context = {
              source: this.#source(),
              invokeCtx: requestScope.forRequest(request).context,
              now: timestampMillis(this.ctx.now()),
            };
            const data = await handler(RequestParameters.of(request.query, request.body), request, context);
            return reply.code(200).header("content-type", "application/json").send(success(data));
          } catch (error) {
            const refused = apiErrorOf(error);
            // The record names the error as it was raised; one with no code of its own takes
            // the API's.
            const unclaimed = refused.errorType === "internal";
            requestScope.forRequest(request).reject(unclaimed || isInvokeError(error) ? error : refused, { unclaimed });
            return reply.code(refused.status).header("content-type", "application/json").send(failure(refused));
          }
        },
      });

    serve("query", (params, _request, c) => this.#query(params, c));
    serve("query_range", (params, _request, c) => this.#queryRange(params, c));
    serve("series", async (params, _request, c) => {
      const selectors = selectorsParameter(params.all("match"));
      if (selectors.length === 0) throw new ApiError("bad_data", "no match[] parameter provided");
      const [start, end] = window(params, c.now);
      const found = await seriesInWindow(c.source, selectors, start, end, c.invokeCtx);
      return limited(found.map(presentLabels).sort(byLabels), params);
    });
    serve("labels", async (params, _request, c) => {
      const found = await this.#labelSets(params, c);
      return limited([...new Set(found.flatMap((labels) => Object.keys(labels)))].sort(), params);
    });
    serve("label/:name/values", async (params, request, c) => {
      const name = request.params.name!;
      const found = await this.#labelSets(params, c);
      return limited([...new Set(found.map((labels) => labels[name]).filter((v): v is string => v !== undefined))].sort(), params);
    });
    serve("metadata", async (params, _request, c) => {
      const limit = params.integer("limit");
      const perMetric = params.integer("limit_per_metric");
      const found = await metadataOf(c.source, c.now, { metric: params.one("metric"), limit }, c.invokeCtx);
      if (perMetric === undefined || perMetric < 0) return found;
      return Object.fromEntries(Object.entries(found).map(([name, list]) => [name, list.slice(0, perMetric)]));
    });
    serve("query_exemplars", async (params, _request, c) => {
      const tree = this.#parse(params.required("query"));
      const [start, end] = window(params, c.now);
      const found = await exemplarsOf(c.source, tree, start, end, c.invokeCtx);
      return found.map(({ seriesLabels, exemplars }) => ({
        seriesLabels,
        exemplars: exemplars.map((e) => ({ labels: e.labels, value: sampleText(e.value), timestamp: e.timeMs / 1000 })),
      }));
    });
    serve("status/buildinfo", async () => ({
      version: "0.0.0",
      revision: "",
      branch: "",
      buildUser: "",
      buildDate: "",
      goVersion: "",
    }));
  }

  #source(): MetricsSource {
    return this.ctx.resolveRef(this.resource.source, isMetricsSource, () => `${this.label()}: 'source'`, "Metrics.Source");
  }

  #parse(text: string) {
    try {
      return readExpression(parsePromql(text));
    } catch (error) {
      throw badParameter("query", error instanceof Error ? error.message : String(error));
    }
  }

  #options(params: RequestParameters, source: MetricsSource): EvaluationOptions {
    const limits = source.limits();
    const lookback = params.one("lookback_delta");
    return {
      maxSeries: limits.maxSeries,
      maxSamples: limits.maxSamples,
      ...(lookback === undefined ? {} : { lookbackDelta: durationParameter("lookback_delta", lookback) }),
    };
  }

  async #query(params: RequestParameters, c: Context) {
    const tree = this.#parse(params.required("query"));
    const timeText = params.one("time");
    const time = timeText === undefined ? c.now : timeParameter("time", timeText);
    const value = await evaluateInstant(tree, sourceReader(c.source, c.invokeCtx), time, this.#options(params, c.source));
    return instantResult(value, time);
  }

  async #queryRange(params: RequestParameters, c: Context) {
    const tree = this.#parse(params.required("query"));
    const start = timeParameter("start", params.required("start"));
    const end = timeParameter("end", params.required("end"));
    const step = durationParameter("step", params.required("step"));
    if (end < start) throw badParameter("end", "end timestamp must not be before start time");
    if (step <= 0) throw badParameter("step", "zero or negative query resolution step widths are not accepted. Try a positive integer");
    if ((end - start) / step > MAX_RANGE_POINTS) {
      throw new ApiError("bad_data", "exceeded maximum resolution of 11,000 points per timeseries. Try decreasing the query resolution (?step=XX)");
    }
    const series = await evaluateRange(tree, sourceReader(c.source, c.invokeCtx), start, end, step, this.#options(params, c.source));
    return { resultType: "matrix", result: series.map(matrixEntry) };
  }

  async #labelSets(params: RequestParameters, c: Context) {
    const matches = params.all("match");
    const selectors = selectorsParameter(matches);
    const [start, end] = window(params, c.now);
    const found = await seriesInWindow(c.source, selectors.length === 0 ? [{ matchers: [{ label: "__name__", op: "=~", value: ".+" }] }] : selectors, start, end, c.invokeCtx);
    return found.map(presentLabels);
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}


/** Prometheus' default window for the series endpoints is all of time up to now. */
function window(params: RequestParameters, now: number): [number, number] {
  const startText = params.one("start");
  const endText = params.one("end");
  const start = startText === undefined ? 0 : timeParameter("start", startText);
  const end = endText === undefined ? now : timeParameter("end", endText);
  if (end < start) throw badParameter("end", "end timestamp must not be before start time");
  return [start, end];
}

function limited<T>(list: T[], params: RequestParameters): T[] {
  const limit = params.integer("limit");
  return limit === undefined || limit <= 0 ? list : list.slice(0, limit);
}

const byLabels = (a: Record<string, string>, b: Record<string, string>) =>
  JSON.stringify(Object.entries(a).sort()) < JSON.stringify(Object.entries(b).sort()) ? -1 : 1;

function noHistograms(label: string): never {
  throw new ApiError("execution", `${label} holds native histograms, which this API does not serve; wrap them in histogram_count, histogram_sum or histogram_quantile`);
}

/** A label holding the empty string is no label, as in Prometheus. */
function presentLabels(labels: Readonly<Record<string, string>>) {
  return Object.fromEntries(Object.entries(labels).filter(([, value]) => value !== ""));
}

function vectorEntry(sample: Sample, time: number) {
  if (sample.h) noHistograms("the result");
  return { metric: presentLabels(sample.labels), value: [time / 1000, sampleText(sample.f)] };
}

function matrixEntry(series: EvaluatedSeries) {
  if (series.histograms.length > 0) noHistograms("the result");
  return { metric: presentLabels(series.labels), values: series.floats.map((p) => [p.t / 1000, sampleText(p.f)]) };
}

function instantResult(value: Value, time: number) {
  switch (value.type) {
    case "scalar": return { resultType: "scalar", result: [time / 1000, sampleText(value.value)] };
    case "string": return { resultType: "string", result: [time / 1000, value.value] };
    case "vector": return { resultType: "vector", result: value.samples.map((s) => vectorEntry(s, time)) };
    case "matrix": return { resultType: "matrix", result: value.series.map(matrixEntry) };
  }
}

export async function create(resource: QueryApiManifest, ctx: ResourceContext): Promise<QueryApi> {
  return new QueryApi(resource, ctx);
}
