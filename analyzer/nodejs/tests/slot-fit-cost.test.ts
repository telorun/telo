import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/index.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";

/** An application holding one value of `n` expressions, and a step calling it. */
const expressions = (n: number): string =>
  [
    "kind: Telo.Application",
    "metadata: { name: Expressions }",
    "targets: [!ref main]",
    "---",
    "kind: Telo.Sequence",
    "metadata: { name: main }",
    "steps: [{ name: call, invoke: !ref held }]",
    "---",
    "kind: Telo.Value",
    "metadata: { name: held }",
    "value:",
    ...Array.from({ length: n }, (_, i) => `  k${i}: !cel "${i} + 1"`),
    "",
  ].join("\n");

/** How often analysing `n` expressions walks into a value beside them, and what
 *  it reports. */
async function readsBeside(n: number): Promise<{ reads: number; found: string[] }> {
  const { manifests } = await loadGenerated(`slot-fit-cost-${n}.yaml`, expressions(n));
  let reads = 0;
  // A compiled value is held as it is by every copy the analysis makes.
  const beside = new Proxy(
    { __compiled: true, source: "1", call: () => 1 },
    {
      ownKeys: (target) => {
        reads++;
        return Reflect.ownKeys(target);
      },
    },
  );
  const held = manifests.map((m) =>
    m.metadata.name === "held" ? ({ ...m, value: { ...(m.value as object), beside } } as unknown as ResourceManifest) : m,
  );
  const found = new StaticAnalyzer().analyze(held).map((d) => `${d.code}: ${d.message}`);
  return { reads, found };
}

describe("holding each expression of a declaration to its slot", () => {
  it("reads what stands beside the expressions as often however many there are", async () => {
    const few = await readsBeside(2);
    const many = await readsBeside(40);
    expect(few.found).toEqual([]);
    expect(many.found).toEqual([]);
    expect(few.reads).toBeGreaterThan(0);
    expect(many.reads).toBe(few.reads);
  }, 120_000);
});
