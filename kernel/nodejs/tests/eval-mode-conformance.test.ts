import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isCompiledValue } from "@telorun/sdk";
import { buildCelEnvironment, compileExpression } from "@telorun/templating";
import { EvaluationContext } from "../src/evaluation-context.js";

/** `analyzer/eval-mode-conformance/vectors.json`'s `expansions`, run through
 *  the creation-time expansion `create()`, prepared declarations and boot
 *  entries share. */

interface ExpansionRow {
  id: string;
  sites: {
    compile: string[];
    runtime: string[];
    regions: string[];
    accessor?: string[];
    delegated?: { path: string; environment: string }[];
  };
  value: Record<string, unknown>;
  expanded: Record<string, unknown>;
  left: string[];
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const { expansions } = JSON.parse(
  readFileSync(join(ROOT, "analyzer/eval-mode-conformance/vectors.json"), "utf8"),
) as { expansions: ExpansionRow[] };

const env = buildCelEnvironment();

function compiled(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(compiled);
  if (node && typeof node === "object") {
    const source = (node as { $cel?: unknown }).$cel;
    if (typeof source === "string") return compileExpression(source, env);
    return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, compiled(child)]));
  }
  return node;
}

const at = (root: unknown, pointer: string): unknown =>
  pointer
    .slice(1)
    .split("/")
    .reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], root);

describe("eval-mode conformance: creation-time expansion", () => {
  for (const row of expansions) {
    it(row.id, () => {
      const ctx = new EvaluationContext("test", {}, async () => null, new Set(), async () => {});
      const holes = [...(row.sites.accessor ?? []), ...(row.sites.delegated ?? []).map((site) => site.path)];
      const sites = { compile: row.sites.compile, runtime: row.sites.runtime, regions: row.sites.regions };
      const result = ctx.expandCreationFields(compiled(row.value) as Record<string, unknown>, sites, holes);
      const expanded = Object.fromEntries(Object.keys(row.expanded).map((pointer) => [pointer, at(result, pointer)]));
      expect(expanded).toEqual(row.expanded);
      expect(row.left.filter((pointer) => !isCompiledValue(at(result, pointer)))).toEqual([]);
    });
  }
});
