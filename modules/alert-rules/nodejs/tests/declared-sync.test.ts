import { describe, expect, it } from "vitest";
import { Store } from "../../tests/__fixtures__/memory-store/memory-store.js";
import { Evaluator } from "../src/evaluator-controller.js";
import { groupIdOf } from "../src/rule-identity.js";
import type { StoredGroup } from "../src/store-contract.js";

describe("an evaluator's sync of a declared group", () => {
  it("leaves a row another replica created after the sync's locked read found none, with its lease", async () => {
    const ctx: any = { log: { warn() {}, info() {} }, now: () => 0, zonesFor: () => [] };
    const store: any = await Store.create({}, ctx);
    const id = groupIdOf("checks");
    const other: StoredGroup = {
      id,
      name: "checks",
      declaration: { holds: [{ digest: "other", generation: 1, expiresAt: Date.now() + 120_000 }] },
      version: null,
      digest: "other",
      definition: null,
      intervalMs: 1000,
      dueAt: 0,
      lease: { owner: "replicaA", token: 1, expiresAt: Date.now() + 120_000 },
      lastEvaluation: null,
      rules: [],
      createdAt: 0,
      updatedAt: 0,
    };
    // The row of another replica lands after the sync's locked read answered none, as a commit the read never saw.
    const racing = {
      transaction: (zone: unknown, body: (tx: any) => Promise<unknown>, root: unknown) =>
        store.transaction(
          zone,
          (tx: any) =>
            body({
              ...tx,
              groups: async (query: any) => {
                const rows = await tx.groups(query);
                if (query.lock) await tx.putGroups([other]);
                return rows;
              },
            }),
          root,
        ),
    };
    const plan = { name: "checks", digest: "mine", intervalMs: 1000, rules: [] };
    const ruler: any = { store: racing, declaredGroups: () => new Map([["checks", { plan }]]), now: () => Date.now() };
    const evaluator: any = new Evaluator("evaluator", "evaluator", ctx, ruler);
    await evaluator.syncDeclared({});
    expect(store.read("checks").group).toEqual(other);
  });
});
