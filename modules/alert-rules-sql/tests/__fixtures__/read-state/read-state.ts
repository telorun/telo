import { timestampMillis } from "@telorun/sdk";

interface Reader {
  transaction<T>(zone: undefined, body: (tx: any) => Promise<T>): Promise<T>;
}

const isReader = (v: unknown): v is Reader => v !== null && typeof v === "object" && typeof (v as Reader).transaction === "function";

/** Waits until a group is evaluated after the call, reading it through the store's own contract. */
export const AwaitEvaluation = {
  async create(resource: any, ctx: any) {
    const store = ctx.resolveRef(resource.store, isReader, () => "store", "AlertRules.Store");
    return {
      async invoke(inputs: { group: string }) {
        const after = timestampMillis(ctx.now());
        // Polling time, not wall time: a loop another kernel in the process stalls
        // spends at most one poll's worth, since the evaluator could not run either.
        let remaining = 10_000;
        let polled = Date.now();
        for (;;) {
          const { group, series } = await store.transaction(undefined, async (tx: any) => {
            const [row] = await tx.groups({ names: [inputs.group] });
            return { group: row, series: row ? await tx.series({ group: row.id }) : [] };
          });
          if (group?.lastEvaluation && group.lastEvaluation.at > after) {
            return {
              at: group.lastEvaluation.at,
              rules: group.rules.map((r: any) => ({ name: r.name, enabled: r.enabled, health: r.health, lastError: r.lastError })),
              series: series
                .map((s: any) => ({ rule: s.rule, labels: s.labels, annotations: s.annotations, state: s.state, value: s.value, activeAt: s.activeAt, firedAt: s.firedAt ?? -1 }))
                .sort((a: any, b: any) => {
                  const x = `${a.rule}\n${JSON.stringify(a.labels)}`;
                  const y = `${b.rule}\n${JSON.stringify(b.labels)}`;
                  return x < y ? -1 : x > y ? 1 : 0;
                }),
            };
          }
          const now = Date.now();
          remaining -= Math.min(now - polled, 100);
          polled = now;
          if (remaining <= 0) throw new Error(`group "${inputs.group}" was not evaluated within 10s`);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      },
    };
  },
};

/** A group row of the probe: saved (`version` 1) or declared (one hold), due `dueIn` ms from now. */
function probeRow(name: string, declared: boolean, now: number, dueIn: number) {
  return {
    id: `rgp_probe_${name}`,
    name,
    declaration: declared ? { holds: [{ digest: "probe", generation: 1, expiresAt: now + 60_000 }] } : null,
    version: declared ? null : 1,
    digest: "probe",
    definition: declared ? null : { name, interval: "1s", queryOffset: "0s", limit: 0, rules: [] },
    intervalMs: 1000,
    dueAt: now + dueIn,
    lease: null,
    lastEvaluation: null,
    rules: [],
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Writes three groups due in the past — `probeSaved`, `probeMine` and `probeOther`,
 * the last two declared and `probeOther` due first — leases through the store
 * contract as a ruler declaring `probeMine` plus `padding` other names, asks the
 * next due instant with and without `probeOther` declared, then deletes the three.
 */
export const LeaseProbe = {
  async create(resource: any, ctx: any) {
    const store = ctx.resolveRef(resource.store, isReader, () => "store", "AlertRules.Store");
    return {
      async invoke(inputs: { padding: number }) {
        const now = timestampMillis(ctx.now());
        const leaseMs = 60_000;
        const padding = Array.from({ length: inputs.padding }, (_, index) => `padding-${index}`);
        const mine = ["probeMine", ...padding];
        const rows = [probeRow("probeSaved", false, now, -1_000), probeRow("probeMine", true, now, -1_000), probeRow("probeOther", true, now, -1_000_000_000)];
        await store.transaction(undefined, (tx: any) => tx.putGroups(rows));
        try {
          return await store.transaction(undefined, async (tx: any) => {
            const leased = await tx.leaseGroups({ owner: "probe", now, leaseMs, limit: 10, declaredNames: mine });
            const nextMine = await tx.nextDueAt({ declaredNames: mine });
            const nextBoth = await tx.nextDueAt({ declaredNames: [...mine, "probeOther"] });
            return {
              leased: leased.map((row: any) => row.name).filter((name: string) => name.startsWith("probe")).sort(),
              nextMine: nextMine - now,
              nextBoth: nextBoth - now,
            };
          });
        } finally {
          await store.transaction(undefined, (tx: any) => tx.deleteGroups(rows.map((row) => row.id)));
        }
      },
    };
  },
};
