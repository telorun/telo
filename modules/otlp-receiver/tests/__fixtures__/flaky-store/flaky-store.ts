import { pointKey, seriesToStore, sourceLimitsOf, storeSettingsOf } from "@telorun/metrics";

/** An in-memory store that keeps each point once by the contract's identity and fails its first ingest calls. */
class FlakyStore {
  failed = 0;
  calls = 0;
  readonly points = new Map<string, { name: string; value: number }>();
  readonly seriesByMetric = new Map<string, Set<string>>();

  constructor(private readonly resource: { failFirst?: number; malformed?: boolean }) {}

  limits() {
    return sourceLimitsOf(this.resource);
  }

  settings() {
    return storeSettingsOf(this.resource as never);
  }

  async ingest(request: any) {
    if (this.calls++ < (this.resource.failFirst ?? 0)) {
      this.failed++;
      throw new Error("the store is starting");
    }
    // An answer the contract does not allow, which crashes whoever reads it.
    if (this.resource.malformed) return { accepted: 0, duplicates: 0, rejected: [null] as any[] };
    const outcome = { accepted: 0, duplicates: 0, rejected: [] as any[] };
    for (const { digest, descriptor, points } of seriesToStore(request)) {
      for (const point of points as any[]) {
        const series = this.seriesByMetric.get(descriptor.name) ?? new Set<string>();
        const limit = this.settings().maxSeriesPerMetric;
        if (!series.has(digest) && limit > 0 && series.size >= limit) {
          outcome.rejected.push({
            name: descriptor.name, scope: descriptor.scope, job: descriptor.job, instance: descriptor.instance,
            attributes: descriptor.attributes, points: 1, reason: "series_limit",
          });
          continue;
        }
        series.add(digest);
        this.seriesByMetric.set(descriptor.name, series);
        const key = pointKey(digest, point.timeUnixNano);
        if (this.points.has(key)) {
          outcome.duplicates++;
          continue;
        }
        this.points.set(key, { name: descriptor.name, value: "value" in point ? point.value : point.sum });
        outcome.accepted++;
      }
    }
    return outcome;
  }

  async readPoints() {
    return { series: [] };
  }

  async listSeries() {
    return { series: [] };
  }

  snapshot() {
    return {};
  }
}

export const Store = {
  create: async (resource: { failFirst?: number }) => new FlakyStore(resource),
};

export const Report = {
  create: async (resource: { store: unknown }, ctx: any) => ({
    invoke: async () => {
      const store: FlakyStore = ctx.resolveRef(
        resource.store,
        (v: unknown) => v instanceof FlakyStore,
        () => "Report: 'store'",
        "FlakyStoreFixture.Store",
      );
      const held = [...store.points.values()];
      return {
        failed: store.failed,
        points: held.length,
        values: held.map((point) => point.value).sort((a, b) => a - b),
        names: [...new Set(held.map((point) => point.name))].sort(),
      };
    },
    snapshot: () => ({}),
  }),
};
