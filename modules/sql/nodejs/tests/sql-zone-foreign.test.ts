import type { ResourceContext, ZoneEntry } from "@telorun/sdk";
import type { Kysely } from "kysely";
import { describe, expect, it, vi } from "vitest";
import { SqlConnectionBase } from "../src/sql-connection-base.js";

class StubConnection extends SqlConnectionBase {}

describe("SqlConnectionBase", () => {
  it("refuses an implicitly joining statement inside an atomic zone keyed on it that it never bound", async () => {
    const entry: ZoneEntry = {
      kind: "Acme.Change",
      provider: { id: "h1", ref: { kind: "Acme.Change", name: "change" } },
    };
    const executeQuery = vi.fn();
    const ctx = {
      zonesFor: () => [entry],
      zoneAttributes: () => [{ kind: entry.kind, attributes: { atomic: "commits as one" }, entry }],
      log: { enabled: () => false },
    } as unknown as ResourceContext;
    const connection = new StubConnection(
      { executeQuery } as unknown as Kysely<any>,
      { placeholderStyle: "numbered" } as never,
      ctx,
    );

    await expect(connection.executeTemplate(["INSERT INTO t VALUES (", ")"], [1])).rejects.toMatchObject({
      code: "ERR_SQL_ZONE_FOREIGN",
    });
    expect(executeQuery).not.toHaveBeenCalled();
  });
});
