import { describe, expect, it } from "vitest";
import { SqlFragments } from "../src/sql-fragments.js";

describe("SqlFragments.fromTemplate", () => {
  it("keeps the values of an `!sql` value bound, ahead of what follows", () => {
    const statement = new SqlFragments()
      .text("SELECT * FROM (")
      .append(SqlFragments.fromTemplate({ fragments: ["SELECT a FROM t WHERE b = ", " AND c = ", " -- note"], values: [1, "x"] }))
      .text('\n) AS "source" WHERE a > ')
      .value(5);

    expect(statement.fragments).toEqual([
      "SELECT * FROM (SELECT a FROM t WHERE b = ",
      " AND c = ",
      ' -- note\n) AS "source" WHERE a > ',
      "",
    ]);
    expect(statement.boundValues).toEqual([1, "x", 5]);
  });

  it("refuses text and values that do not interleave", () => {
    expect(() => SqlFragments.fromTemplate({ fragments: ["SELECT 1"], values: [1] })).toThrow(RangeError);
  });
});
