import type { InvokeContext, OpenSpanOptions, ResourceContext, SpanOutcome } from "@telorun/sdk";
import { ManualClock, UNCANCELLABLE_CONTEXT } from "@telorun/sdk";

/** A context recording the spans opened on it, the resources dispatched through it
 *  and the records logged, for the tests of what an agent run traces. */

export interface RecordedSpan {
  id: number;
  label: string;
  parent: number | undefined;
  opened: Record<string, unknown>;
  outcome?: SpanOutcome;
  settled?: Record<string, unknown>;
}

export function tracingContext() {
  const spans: RecordedSpan[] = [];
  const dispatched: Array<{ kind: string; name: string; parent: number | undefined }> = [];
  const records: Array<{ message: string; attributes: Record<string, unknown> }> = [];
  let next = 0;
  const ctx = {
    clock: new ManualClock(0),
    log: {
      info: (message: string, attributes: Record<string, unknown>) => void records.push({ message, attributes }),
      warn: () => undefined,
      debug: () => undefined,
      error: () => undefined,
    },
    expandValue: (value: unknown, scope: { arguments?: unknown; result?: unknown }) =>
      value === "RESULT" ? JSON.stringify(scope.result) : value,
    openSpan: async (base: InvokeContext | undefined, opts: OpenSpanOptions) => {
      const span: RecordedSpan = {
        id: ++next,
        label: opts.label ?? opts.ref.name,
        parent: base?.invocationId,
        opened: opts.attributes ?? {},
      };
      spans.push(span);
      return {
        context: { ...(base ?? UNCANCELLABLE_CONTEXT), invocationId: span.id },
        settle: async (outcome: SpanOutcome, detail?: { attributes?: Record<string, unknown> }) => {
          if (span.outcome) return;
          span.outcome = outcome;
          span.settled = detail?.attributes ?? {};
        },
      };
    },
    invokeResolved: (
      kind: string,
      name: string,
      instance: { invoke(input: unknown, c?: InvokeContext): Promise<unknown> },
      inputs: unknown,
      invokeCtx?: InvokeContext,
    ) => {
      dispatched.push({ kind, name, parent: invokeCtx?.invocationId });
      return instance.invoke(inputs, invokeCtx);
    },
  } as unknown as ResourceContext;
  return { ctx, spans, dispatched, records };
}
