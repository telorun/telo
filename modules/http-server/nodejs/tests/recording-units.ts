import type { InvokeContext, OpenUnitOptions, SpanOutcome, UnitSettleDetail } from "@telorun/sdk";

export type RecordedUnit = {
  opts: OpenUnitOptions;
  context: InvokeContext;
  settled: Array<{ outcome: SpanOutcome; attributes?: Record<string, unknown> }>;
  details: UnitSettleDetail[];
};

/**
 * The members of a resource context that open units of work, for a test driving the server
 * controller without a kernel: each unit is kept with what it was opened and settled with.
 * The records and spans a unit writes are the kernel's, tested there and in
 * `request-records.test.ts`.
 */
export function recordingUnits() {
  const units: RecordedUnit[] = [];
  const settled: RecordedUnit["settled"] = [];
  return {
    units,
    /** Every settle, in the order made. */
    settled,
    openUnit: async (opts: OpenUnitOptions) => {
      const unit: RecordedUnit = {
        opts,
        context: { ...opts.cancellation!.context, invocationId: units.length + 1 },
        settled: [],
        details: [],
      };
      units.push(unit);
      return {
        context: unit.context,
        settle: async (outcome: SpanOutcome, detail: UnitSettleDetail) => {
          const ending = { outcome, attributes: detail.attributes };
          unit.settled.push(ending);
          unit.details.push(detail);
          settled.push(ending);
        },
      };
    },
    bindStream: <T>(_context: InvokeContext, stream: T) => stream,
  };
}
