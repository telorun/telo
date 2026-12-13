import { celDurationFromNanos, celTimestampFromMillis } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { Store } from "../../tests/__fixtures__/memory-store/memory-store.js";
import { create } from "../src/evaluator-controller.js";
import { create as createRuler } from "../src/ruler-controller.js";
import type { GroupDefinition, StoredGroup } from "../src/store-contract.js";

type Body = () => Promise<{ inverse?: () => unknown }>;

/** An effect chain as the kernel runs one: each body in order, the inverses in reverse. */
function chain(bodies: Body[]): any {
  return {
    effect: (_reason: string, body: Body) => chain([...bodies, body]),
    then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
      return (async () => {
        const inverses: (() => unknown)[] = [];
        for (const body of bodies) {
          const done = await body();
          if (done.inverse) inverses.unshift(done.inverse);
        }
        return { inverse: async () => { for (const inverse of inverses) await inverse(); } };
      })().then(resolve, reject);
    },
  };
}

/** A host whose prepared declarations are counted: how many were prepared, and how many are live. */
function host() {
  const counts = { prepared: 0, live: 0 };
  const ctx: any = {
    log: { warn() {} },
    now: () => celTimestampFromMillis(Date.now()),
    rootContext: () => ({}),
    zonesFor: () => [],
    resolveCoReferrers: () => [],
    resolveRef: (value: unknown) => value,
    ensureKindRef: () => ({ kind: "Acme.Source", name: "feed" }),
    invoke: async () => ({ samples: [] }),
    effect: (_reason: string, body: Body) => chain([body]),
    createCancellationSource: () => ({ cancel() {}, dispose() {} }),
    acquireHold: () => () => {},
    clock: {
      schedule(delayMs: number, run: () => void) {
        const timer = setTimeout(run, delayMs);
        return () => clearTimeout(timer);
      },
    },
    async prepareDeclaration() {
      counts.prepared++;
      counts.live++;
      let released = false;
      return {
        diagnostics: [],
        declaration: {
          // As the kernel prepares the stored definition: its durations read into values.
          manifest: { interval: celDurationFromNanos(50_000_000n), rules: [{}] },
          expandValue: (value: unknown) => value,
          async release() {
            if (!released) counts.live--;
            released = true;
          },
        },
      };
    },
  };
  return { ctx, counts };
}

const definition = (condition: string): GroupDefinition => ({
  name: "saved",
  interval: "50ms",
  queryOffset: "0s",
  limit: 0,
  rules: [{ type: "alerting", name: "a", source: "feed", inputs: {}, condition, for: "0s", keepFiringFor: "0s", labels: {}, annotations: {}, onNoData: "ok", onError: "error" }],
});

function row(version: number, condition: string): StoredGroup {
  return {
    id: "rgp_saved",
    name: "saved",
    declaration: null,
    version,
    digest: `digest-${version}`,
    definition: definition(condition),
    intervalMs: 50,
    dueAt: 0,
    lease: null,
    lastEvaluation: null,
    rules: [{ name: "a", id: "rul_a", enabled: true, health: "unknown", lastError: null, lastEvaluatedAt: null, durationMs: null }],
    createdAt: 0,
    updatedAt: 0,
  };
}

async function evaluatedAfter(store: any, since: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while ((store.read("saved").group?.lastEvaluation?.at ?? -1) <= since) {
    if (Date.now() > deadline) throw new Error("the group was not evaluated within 5s");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("a saved group's prepared versions", () => {
  it("holds one handle per version, releasing it when the version is replaced and when the group is gone", async () => {
    const { ctx, counts } = host();
    const store: any = await Store.create({}, ctx);
    await store.transaction(undefined, (tx: any) => tx.putGroups([row(1, "true")]));
    const ruler = await createRuler({ kind: "AlertRules.Ruler", metadata: { name: "ruler" }, store, sources: { feed: {} } }, ctx);
    const evaluator = await create({ kind: "AlertRules.Evaluator", metadata: { name: "evaluator" }, ruler }, ctx);
    const running: any = await evaluator.run();
    try {
      await evaluatedAfter(store, -1);
      await evaluatedAfter(store, store.read("saved").group.lastEvaluation.at);
      expect(counts).toEqual({ prepared: 1, live: 1 });

      await store.transaction(undefined, async (tx: any) => {
        const [current] = await tx.groups({ ids: ["rgp_saved"] });
        await tx.putGroups([{ ...row(2, "false"), dueAt: current.dueAt, lastEvaluation: current.lastEvaluation }]);
      });
      await evaluatedAfter(store, store.read("saved").group.lastEvaluation.at);
      await evaluatedAfter(store, store.read("saved").group.lastEvaluation.at);
      expect(counts).toEqual({ prepared: 2, live: 1 });

      await store.transaction(undefined, (tx: any) => tx.deleteGroups(["rgp_saved"]));
      const deadline = Date.now() + 5_000;
      while (counts.live > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
      expect(counts).toEqual({ prepared: 2, live: 0 });
    } finally {
      await running.inverse();
    }
  });
});
