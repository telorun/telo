import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SOURCES = new URL("../src/", import.meta.url);

/** What lists configurations one by one: the tests' enumeration and the
 *  production names it replaced. */
const ENUMERATION = /\b(enumerateConfigurations|configurationsCondition|requiredWhenOf)\b|configuration-enumeration/;

describe("the analyzer's sources", () => {
  it("never list configurations one by one", () => {
    const naming: string[] = [];
    for (const entry of readdirSync(SOURCES, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
      const path = `${entry.parentPath ?? (entry as unknown as { path: string }).path}/${entry.name}`;
      if (ENUMERATION.test(readFileSync(path, "utf8"))) naming.push(path.slice(SOURCES.pathname.length).replace(/^\//, ""));
    }
    expect(naming).toEqual([]);
  });
});
