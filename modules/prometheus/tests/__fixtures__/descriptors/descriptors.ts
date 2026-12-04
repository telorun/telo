import { isMetricsSource, seriesDigest } from "@telorun/metrics";

const nanos = (text: string) => BigInt(Date.parse(text)) * 1_000_000n;

export const Descriptors = {
  create: async (resource: any, ctx: any) => ({
    invoke: async (inputs: { start: string; end: string }) => {
      const source = ctx.resolveRef(resource.source, isMetricsSource, () => "Descriptors: 'source'", "Metrics.Source");
      const { series } = await source.listSeries({
        matchers: [],
        startUnixNano: nanos(inputs.start),
        endUnixNano: nanos(inputs.end),
        maxSeries: 1000,
      });
      return series
        .map((s: any) => ({
          name: s.name,
          job: s.job,
          instance: s.instance,
          digest: seriesDigest(s.name, s.scope, { job: s.job, instance: s.instance }, s.attributes),
        }))
        .sort((a: any, b: any) => `${a.name}/${a.instance}`.localeCompare(`${b.name}/${b.instance}`));
    },
    snapshot: () => ({}),
  }),
};
