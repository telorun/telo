import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readApplicationContract, type ContractRequirements } from "../src/application-contract.js";
import { ROOT } from "./configuration-corpus.js";

interface Row {
  name: string;
  document: unknown;
  requirements: ContractRequirements;
  contract: unknown;
}

const { rows } = JSON.parse(
  readFileSync(join(ROOT, "analyzer/application-contract-conformance/vectors.json"), "utf8"),
) as { rows: Row[] };

describe("application contract conformance", () => {
  it.each(rows.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    expect(readApplicationContract(row.document, row.requirements)).toEqual(row.contract);
  });
});
