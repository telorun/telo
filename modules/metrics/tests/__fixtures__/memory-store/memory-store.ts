import { matcherMatches, pointKey, seriesLabelView, seriesToStore, sourceLimitsOf, storeSettingsOf } from "@telorun/metrics";

class MemoryStore {
  readonly points = new Map<string, { name: string; value: number }>();
  readonly seriesByMetric = new Map<string, Set<string>>();
  /** Every series with its points as ingested, by digest. */
  readonly series = new Map<string, any>();
  ingests = 0;

  constructor(readonly resource: any) {}

  limits() {
    return sourceLimitsOf(this.resource);
  }

  settings() {
    return storeSettingsOf(this.resource);
  }

  async ingest(request: any) {
    this.ingests++;
    const limit = this.settings().maxSeriesPerMetric;
    const outcome = { accepted: 0, duplicates: 0, rejected: [] as any[] };
    for (const { digest, descriptor, points } of seriesToStore(request)) {
      for (const point of points as any[]) {
        const known = (this.seriesByMetric.get(descriptor.name) ?? new Set<string>()).has(digest);
        if (!known && limit > 0 && (this.seriesByMetric.get(descriptor.name)?.size ?? 0) >= limit) {
          outcome.rejected.push({
            name: descriptor.name, scope: descriptor.scope, job: descriptor.job, instance: descriptor.instance,
            attributes: descriptor.attributes, points: 1, reason: "series_limit",
          });
          continue;
        }
        const key = pointKey(digest, point.timeUnixNano);
        if (this.points.has(key)) {
          outcome.duplicates++;
          continue;
        }
        if (!this.seriesByMetric.has(descriptor.name)) this.seriesByMetric.set(descriptor.name, new Set());
        this.seriesByMetric.get(descriptor.name)!.add(digest);
        this.points.set(key, { name: descriptor.name, value: "value" in point ? point.value : point.sum });
        if (!this.series.has(digest)) this.series.set(digest, { ...descriptor, points: [] });
        const held = this.series.get(digest).points;
        held.push(point);
        held.sort((a: any, b: any) => (a.timeUnixNano < b.timeUnixNano ? -1 : a.timeUnixNano > b.timeUnixNano ? 1 : 0));
        outcome.accepted++;
      }
    }
    return outcome;
  }

  private selected(request: any) {
    return [...this.series.values()].filter((series) => {
      if (request.names && !request.names.includes(series.name)) return false;
      const labels = seriesLabelView(series);
      return request.matchers.every((m: any) => matcherMatches(m, labels[m.label] ?? ""));
    });
  }

  async readPoints(request: any) {
    const out: any[] = [];
    let points = 0;
    for (const series of this.selected(request)) {
      const inWindow = series.points.filter((p: any) => p.timeUnixNano > request.startUnixNano && p.timeUnixNano <= request.endUnixNano);
      if (inWindow.length === 0) continue;
      if (out.length === request.maxSeries) return { series: out, exceeded: "series" };
      points += inWindow.length;
      if (points > request.maxPoints) return { series: out, exceeded: "points" };
      out.push({ ...series, points: inWindow });
    }
    return { series: out };
  }

  async listSeries(request: any) {
    const { series, exceeded } = await this.readPoints({ ...request, maxPoints: Infinity });
    return { series: series.map(({ points, ...descriptor }: any) => descriptor), ...(exceeded ? { exceeded } : {}) };
  }

  snapshot() {
    return {};
  }
}

export const Store = {
  create: async (resource: any) => new MemoryStore(resource),
};

export const Held = {
  create: async (resource: any, ctx: any) => ({
    invoke: async () => {
      const store: MemoryStore = ctx.resolveRef(resource.store, (v: unknown) => v instanceof MemoryStore, () => "Held: 'store'", "MemoryStoreFixture.Store");
      const held = [...store.points.values()];
      return {
        points: held.length,
        ingests: store.ingests,
        series: new Set([...store.seriesByMetric.values()].flatMap((digests) => [...digests])).size,
        names: [...new Set(held.map((point) => point.name))].sort(),
        values: held.map((point) => point.value).sort((a, b) => a - b),
      };
    },
    snapshot: () => ({}),
  }),
};
