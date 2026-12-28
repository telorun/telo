import { boundsReads, SqlFragments } from "@telorun/sql";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { celTimestampFromMillis, type CelTimestamp } from "@telorun/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { create, sqliteDialect } from "../src/connection-controller.js";

const addon = createRequire(import.meta.url).resolve("better-sqlite3/build/Release/better_sqlite3.node");

/** A host the module ships no interrupt extension for. */
const ctx = {
  resolveNativeFile: async (name: string) => {
    if (name === "better-sqlite3") return pathToFileURL(addon).href;
    throw Object.assign(new Error("no entry matches this host"), { code: "ERR_NATIVE_FILE_UNAVAILABLE" });
  },
  log: { enabled: () => false, debug() {} },
  zonesFor: () => [],
} as never;

const connection = await create({ metadata: { name: "db", module: "t" } }, ctx);
afterEach(async () => {
  await connection.execute("DROP TABLE IF EXISTS t");
});

const select = async (rendered: SqlFragments) => {
  const statement = new SqlFragments().text("SELECT ").append(rendered).text(" AS answer");
  const { rows } = await connection.executeTemplate<{ answer: unknown }>(statement.fragments, statement.boundValues);
  return rows[0].answer;
};

describe("a SQLite connection on a host with no interrupt extension", () => {
  it("opens and works, and does not offer to bound a read", async () => {
    expect((await connection.execute("SELECT 1 AS v")).rows).toEqual([{ v: 1 }]);
    expect(boundsReads(connection)).toBe(false);
  });
});

describe("SQLite instants", () => {
  // Each is something SQLite's own date functions would take for a Julian day, this
  // moment, or a time on 1 January 2000.
  it.each([2024, 1774747800000, "2024", "now", "12:00", "29.03.2026", ""])("refuses %j rather than misplace it", async (value) => {
    await expect(select(sqliteDialect.renderInstantMillis(new SqlFragments().value(value)))).rejects.toThrow(/as an instant/);
  });

  // The suite every engine runs reads through the runtime's own driver; this one is better-sqlite3.
  it.each([["2026-03-29T23:59:59.9999Z", "2026-03-29T23:59:59.999Z"], ["1969-12-31T23:59:59.1236Z", "1969-12-31T23:59:59.123Z"]])(
    "reads %s as the millisecond it lies in",
    async (text, millisecond) => {
      expect(Number(await select(sqliteDialect.renderInstantMillis(new SqlFragments().value(text))))).toBe(Date.parse(millisecond));
    },
  );

  it("refuses boundaries that do not ascend", () => {
    const boundary = celTimestampFromMillis(0) as CelTimestamp;
    expect(() => sqliteDialect.renderTimeBucket(new SqlFragments().text("at"), [boundary, boundary])).toThrow(RangeError);
  });
});
