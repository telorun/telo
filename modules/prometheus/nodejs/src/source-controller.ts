import {
  sourceLimitsOf,
  type ListSeriesRequest,
  type ListSeriesResult,
  type Matcher,
  type MetricsSource,
  type ReadPointsRequest,
  type ReadPointsResult,
  type SeriesDescriptor,
  type SeriesSelection,
  type SourceLimits,
  type StoredSeries,
} from "@telorun/metrics";
import { InvokeError, isCancellationError, type ControllerContext, type InvokeContext, type ResourceContext } from "@telorun/sdk";

/**
 * `Prometheus.Source` — a `Metrics.Source` reading any server that speaks the
 * Prometheus HTTP API. Raw samples come over `/api/v1/query` as a range
 * selector and the engine of this application evaluates the PromQL on them, so
 * a query answers as it does over a local store. Every remote series is read
 * as a gauge: the API says nothing of a series' OTLP type. Its `otel_scope_name`
 * and `otel_scope_version` labels, when it has them, are its instrumentation scope, and its
 * `job` and `instance` labels its target.
 */
export function register(_ctx: ControllerContext): void {}

export const ERR_PROMETHEUS_SOURCE_UNAVAILABLE = "ERR_PROMETHEUS_SOURCE_UNAVAILABLE";

/**
 * A remote series' own `otel_scope_*` labels are its scope (a Telo application serves them); a
 * series with none has the empty scope. Its `job` and `instance` labels are its target, `""`
 * when it has none; every other label is an attribute.
 */
function scopeAndAttributes(labels: Record<string, string>) {
  const {
    __name__: name = "",
    otel_scope_name: scopeName = "",
    otel_scope_version: version,
    job = "",
    instance = "",
    ...attributes
  } = labels;
  return { name, scope: version === undefined ? { name: scopeName } : { name: scopeName, version }, job, instance, attributes };
}

type Credential = (inputs: Record<string, unknown>, ctx?: InvokeContext) => Promise<unknown>;

interface ClientInstance {
  snapshot(): { baseUrl?: string; headers?: Record<string, string>; timeout?: number };
  credential?(): Credential | undefined;
  transport?(): { fetch: typeof fetch; dispatcher: unknown } | undefined;
}

const isClient = (value: unknown): value is ClientInstance =>
  value !== null && typeof value === "object" && typeof (value as ClientInstance).snapshot === "function";

interface SourceManifest {
  kind?: string;
  metadata?: { name?: string };
  client: unknown;
  url: string;
  maxSeries?: number;
  maxSamples?: number;
}

interface ApiAnswer {
  status: string;
  data?: unknown;
  errorType?: string;
  error?: string;
}

interface RemoteSeries {
  metric: Record<string, string>;
  values?: [number, string][];
  histograms?: unknown[];
}

class PrometheusSource implements MetricsSource {
  constructor(
    private readonly resource: SourceManifest,
    private readonly ctx: ResourceContext,
  ) {}

  limits(): SourceLimits {
    return sourceLimitsOf(this.resource);
  }

  private label(): string {
    return `${this.resource.kind ?? "Prometheus.Source"} "${this.resource.metadata?.name ?? ""}"`;
  }

  async readPoints(request: ReadPointsRequest, invokeCtx?: InvokeContext): Promise<ReadPointsResult> {
    const windowMs = Number((request.endUnixNano - request.startUnixNano) / 1_000_000n);
    const answer = await this.#get(
      "query",
      { query: `${selectorText(request)}[${Math.max(windowMs, 1)}ms]`, time: secondsText(request.endUnixNano) },
      invokeCtx,
    );
    const data = answer as { resultType: string; result: RemoteSeries[] };
    if (data.resultType !== "matrix") throw this.#unavailable(`answered a ${data.resultType} to a range selector`);
    if (data.result.length > request.maxSeries) return { series: [], exceeded: "series" };
    let points = 0;
    const series: StoredSeries[] = [];
    for (const remote of data.result) {
      if (remote.histograms && remote.histograms.length > 0) {
        throw this.#unavailable(`series ${JSON.stringify(remote.metric)} holds native histograms, which this source does not read`);
      }
      const values = remote.values ?? [];
      points += values.length;
      if (points > request.maxPoints) return { series: [], exceeded: "points" };
      series.push({
        ...scopeAndAttributes(remote.metric),
        unit: "",
        description: "",
        type: "gauge",
        points: values.map(([seconds, text]) => {
          const nanos = BigInt(Math.round(seconds * 1000)) * 1_000_000n;
          return { attributes: {}, startTimeUnixNano: nanos, timeUnixNano: nanos, exemplars: [], value: numberOf(text) };
        }),
      });
    }
    return { series };
  }

  async listSeries(request: ListSeriesRequest, invokeCtx?: InvokeContext): Promise<ListSeriesResult> {
    const answer = await this.#get(
      "series",
      { "match[]": selectorText(request), start: secondsText(request.startUnixNano), end: secondsText(request.endUnixNano) },
      invokeCtx,
    );
    const labelSets = answer as Record<string, string>[];
    if (labelSets.length > request.maxSeries) return { series: [], exceeded: "series" };
    const series: SeriesDescriptor[] = labelSets.map((labels) => ({
      ...scopeAndAttributes(labels),
      unit: "",
      description: "",
      type: "gauge",
    }));
    return { series };
  }

  /** One GET of the API; the `data` of a successful answer. */
  async #get(path: string, parameters: Record<string, string>, invokeCtx?: InvokeContext): Promise<unknown> {
    const client = this.ctx.resolveRef(this.resource.client, isClient, () => `${this.label()}: 'client'`, "Http.Client");
    const config = client.snapshot();
    const credential = client.credential?.();
    const transport = client.transport?.();
    const root = /^https?:\/\//.test(this.resource.url) ? this.resource.url : `${config.baseUrl ?? ""}${this.resource.url}`;
    const endpoint = `${root.replace(/\/+$/, "")}/api/v1/${path}`;
    const attempt = async (forceRefresh: boolean) => {
      let headers: Record<string, string> = { ...(config.headers ?? {}), accept: "application/json" };
      const query = new URLSearchParams(parameters);
      if (credential) {
        const applied = (await credential(
          { request: { method: "GET", url: `${endpoint}?${query}`, headers, query: parameters }, forceRefresh },
          invokeCtx,
        )) as { headers?: Record<string, string>; query?: Record<string, string> } | undefined;
        headers = { ...headers, ...(applied?.headers ?? {}) };
        for (const [key, value] of Object.entries(applied?.query ?? {})) query.set(key, value);
      }
      const timeout = AbortSignal.timeout(config.timeout ?? 10_000);
      const signal = invokeCtx ? AbortSignal.any([timeout, invokeCtx.cancellation.signal]) : timeout;
      const send = transport?.fetch ?? fetch;
      return send(`${endpoint}?${query}`, {
        method: "GET",
        headers,
        signal,
        ...(transport ? { dispatcher: transport.dispatcher } : {}),
      } as RequestInit);
    };
    let response: Response;
    try {
      response = await attempt(false);
      if (response.status === 401 && credential) response = await attempt(true);
    } catch (error) {
      if (isCancellationError(error) || invokeCtx?.cancellation.signal.aborted) throw error;
      throw this.#unavailable(`could not reach ${endpoint}: ${error instanceof Error ? error.message : String(error)}`, error);
    }
    let answer: ApiAnswer;
    try {
      answer = (await response.json()) as ApiAnswer;
    } catch (error) {
      throw this.#unavailable(`answered ${response.status} with a body that is not JSON`, error);
    }
    if (answer.status !== "success") {
      throw this.#unavailable(`refused the request (${response.status} ${answer.errorType ?? ""}): ${answer.error ?? "no reason given"}`);
    }
    return answer.data;
  }

  #unavailable(message: string, cause?: unknown): InvokeError {
    return new InvokeError(ERR_PROMETHEUS_SOURCE_UNAVAILABLE, `${this.label()}: ${message}`, undefined, cause === undefined ? undefined : { cause });
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

/** The selector a read asks the remote for; a source with no pinned name reads every metric. */
function selectorText(selection: SeriesSelection): string {
  const matchers: Matcher[] = [...selection.matchers];
  const names = selection.names;
  const nameMatcher: Matcher =
    names === undefined
      ? { label: "__name__", op: "=~", value: ".+" }
      : { label: "__name__", op: "=~", value: names.map(escapeRegex).join("|") };
  return `{${[nameMatcher, ...matchers].map((m) => `${m.label}${m.op}${JSON.stringify(m.value)}`).join(",")}}`;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const secondsText = (nanos: bigint) => (Number(nanos / 1_000_000n) / 1000).toString();

function numberOf(text: string): number {
  if (text === "+Inf") return Infinity;
  if (text === "-Inf") return -Infinity;
  return Number(text);
}

export async function create(resource: SourceManifest, ctx: ResourceContext): Promise<PrometheusSource> {
  return new PrometheusSource(resource, ctx);
}
