import type { ResourceContext, ZoneEntry } from "@telorun/sdk";
import type { DeclaredTable, SqlConnection } from "@telorun/sql";
import { describe, expect, it, vi } from "vitest";
import { SqlMetricsStore, type MetricsSchema } from "../src/sql-metrics-store.js";
import { POINT_COLUMNS, SERIES_COLUMNS } from "../src/storage-tables.js";

function table(name: string, columns: Record<string, string>): { declaration: DeclaredTable } {
  return { declaration: { name, columns: [], internalColumns: Object.values(columns) } as unknown as DeclaredTable };
}

describe("SqlMetricsStore maintenance", () => {
  it("runs an idle pass as one probe per step and tier, writing nothing and opening no transaction", async () => {
    const statements: string[] = [];
    const runInTransaction = vi.fn();
    const connection = {
      dialect: { quoteIdentifier: (name: string) => `"${name}"`, renderCurrentTimeMillis: () => "NOW_MS()" },
      executeTemplate: async (fragments: string[]) => {
        const sql = fragments.join("?");
        statements.push(sql);
        return { rows: sql.includes("NOW_MS()") ? [{ now_ms: 1_800_000_000_000 }] : [] };
      },
      runInTransaction,
    } as unknown as SqlConnection;
    const ctx = { rootContext: () => ({}), self: { ref: { kind: "Acme.Store" } } } as unknown as ResourceContext;
    const schema = { qualifiedTableName: (declared: DeclaredTable) => declared.name, skipLockedClause: () => "" } as unknown as MetricsSchema;
    const store = new SqlMetricsStore(
      "Acme.Store \"metrics\"",
      ctx,
      connection,
      schema,
      table("series", SERIES_COLUMNS),
      table("points", POINT_COLUMNS),
      {
        retentionMs: 86_400_000,
        downsampling: [
          { resolutionMs: 60_000, afterMs: 3_600_000, retentionMs: 864_000_000 },
          { resolutionMs: 3_600_000, afterMs: 86_400_000, retentionMs: 8_640_000_000 },
        ],
        maxSeriesPerMetric: 0,
      },
      { maxSeries: 1, maxSamples: 1 },
    );
    const announce = vi.fn();
    await store.maintain({ kind: "Acme.Store" } as ZoneEntry, announce);
    // The clock, the undeclared-bit probe, one roll probe per tier, then the raw and each tier's purge probe.
    expect(statements).toHaveLength(7);
    expect(statements.every((sql) => sql.startsWith("SELECT "))).toBe(true);
    expect(runInTransaction).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
  });
});
