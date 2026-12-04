import { describe, expect, it } from "vitest";
import { celDurationFromNanos, celMapFromEntries, celUint } from "../src/cel-value-identity.js";
import { isInvokeError } from "../src/invoke-error.js";
import { writePlainJson } from "../src/plain-json.js";

describe("the plain JSON writer", () => {
  it("writes each CEL value JSON cannot carry as its plain form, with no tag", () => {
    const text = writePlainJson({
      at: new Date("2026-01-15T07:30:00Z"),
      took: celDurationFromNanos(5400n * 1_000_000_000n),
      raw: new Uint8Array([1, 2, 255]),
      big: celUint(18446744073709551615n),
      int: 9223372036854775807n,
      doubles: [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0],
      // Both key cases of the value domain's own map container: all-string keys, which a
      // host also hands over as a plain object, and keys a plain object cannot hold.
      byString: celMapFromEntries(["a", 1n]),
      byInt: celMapFromEntries([1n, "one", true, "yes"]),
      tagKey: { $telo: "int", value: "1" },
    });
    expect(text).toBe(
      '{"at":"2026-01-15T07:30:00.000Z","took":"5400s","raw":"AQL_","big":18446744073709551615,' +
        '"int":9223372036854775807,"doubles":["NaN","Infinity","-Infinity",0],' +
        '"byString":{"a":1},"byInt":{"1":"one","true":"yes"},"tagKey":{"$telo":"int","value":"1"}}',
    );
  });

  it("refuses a map two of whose keys are written as the same text", () => {
    let thrown: unknown;
    try {
      writePlainJson(celMapFromEntries([1n, "int", "1", "string"]));
    } catch (error) {
      thrown = error;
    }
    expect(isInvokeError(thrown) && thrown.code).toBe("ERR_PLAIN_JSON_UNWRITABLE");
  });
});
