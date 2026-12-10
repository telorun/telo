import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { sqliteDialect } from "../src/connection-controller.js";
import { openDatabase } from "../src/sqlite-driver-node.js";

const addon = createRequire(import.meta.url).resolve("better-sqlite3/build/Release/better_sqlite3.node");

// An internal, tested directly: no kind can produce these failures for classification.
const failure = (setup: string, sql: string): unknown => {
  const db = openDatabase(":memory:", addon);
  db.exec(setup);
  try {
    db.exec(sql);
  } catch (err) {
    return err;
  } finally {
    db.close();
  }
  throw new Error(`"${sql}" did not fail`);
};

describe("sqliteDialect.isUniqueViolation", () => {
  const table = "CREATE TABLE t (id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT NOT NULL)";

  it("is true for a unique index", () => {
    const err = failure(`${table}; INSERT INTO t (email, name) VALUES ('a', 'A')`, "INSERT INTO t (email, name) VALUES ('a', 'B')");
    expect(sqliteDialect.isUniqueViolation(err)).toBe(true);
  });

  it("is true for a primary key", () => {
    const err = failure(`${table}; INSERT INTO t (id, name) VALUES (1, 'A')`, "INSERT INTO t (id, name) VALUES (1, 'B')");
    expect(sqliteDialect.isUniqueViolation(err)).toBe(true);
  });

  it("is false for a NOT NULL failure", () => {
    expect(sqliteDialect.isUniqueViolation(failure(table, "INSERT INTO t (email) VALUES ('x')"))).toBe(false);
  });

  it("is false for a syntax error", () => {
    expect(sqliteDialect.isUniqueViolation(failure(table, "SELEC 1"))).toBe(false);
  });

  it("is false for another engine's code", () => {
    expect(sqliteDialect.isUniqueViolation({ code: "23505" })).toBe(false);
  });
});
