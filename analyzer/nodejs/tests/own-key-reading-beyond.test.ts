import { join } from "node:path";
import { expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeKeyCosts } from "../src/cel-site-judgements.js";
import type { KeyCoverage } from "../src/cel-site-solve.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

/** No manifest is known to make a check read what its key does not cover, or a
 *  rule what its reader does not declare, so the coverage or the declared reads
 *  are taken from every one here: each still answers, by what it read held
 *  whole, with the findings a covering key makes. */

const FIXTURES = join(ROOT, "analyzer/nodejs/tests/__fixtures__");
const FIXTURE = join(FIXTURES, "self-naming-choice/telo.yaml");

const NOTHING: KeyCoverage = {
  names: new Set(),
  wholeReads: new Map(),
  named: new Set(),
  outcomes: new Set(),
  parts: new Map(),
  referrers: new Set(),
  presence: false,
};

/** An analyzer whose schema checks' keys say they cover nothing. */
function withUncoveredSchemaChecks(): StaticAnalyzer {
  type Judge = (setup: unknown, request: { coverage: KeyCoverage }) => unknown;
  const analyzer = new StaticAnalyzer();
  const { judgeOwnKey } = analyzer as unknown as { judgeOwnKey: Judge };
  const uncovered: Judge = (setup, request) => judgeOwnKey.call(analyzer, setup, { ...request, coverage: NOTHING });
  return Object.assign(analyzer, { judgeOwnKey: uncovered });
}

/** An analyzer whose rules declare no read of their declaration. */
function withUndeclaredReads(): StaticAnalyzer {
  type Judge = (setup: unknown, request: { reads: unknown }) => unknown;
  type JudgeTogether = (setup: unknown, request: { sites: readonly { reads: unknown }[] }) => unknown;
  const analyzer = new StaticAnalyzer();
  const { judgeRelationKey, judgeSharedRelationKey } = analyzer as unknown as { judgeRelationKey: Judge; judgeSharedRelationKey: JudgeTogether };
  const reads = { places: [] };
  const undeclared: Judge = (setup, request) => judgeRelationKey.call(analyzer, setup, { ...request, reads });
  const together: JudgeTogether = (setup, request) =>
    judgeSharedRelationKey.call(analyzer, setup, { ...request, sites: request.sites.map((each) => ({ ...each, reads })) });
  return Object.assign(analyzer, { judgeRelationKey: undeclared, judgeSharedRelationKey: together });
}

it("answers a rule that reads what its reader does not declare", async () => {
  for (const file of ["context-inherited/called/nested.yaml", "context-inherited/called/chosen.yaml", "repeat-safety/choice.yaml"]) {
    const { manifests, moduleDocuments } = await loadFile(join(FIXTURES, file));
    const expected = new StaticAnalyzer().analyze(manifests, { moduleDocuments });
    let beyond = 0;
    const stop = observeKeyCosts((cost) => {
      if (cost.kind === "read-beyond" && cost.family === "relation") beyond++;
    });
    try {
      expect(withUndeclaredReads().analyze(manifests, { moduleDocuments }), file).toEqual(expected);
    } finally {
      stop();
    }
    expect(beyond, file).toBeGreaterThan(0);
  }
}, 120_000);

it("answers a schema check that reads what its key does not cover", async () => {
  const { manifests, moduleDocuments } = await loadFile(FIXTURE);
  const expected = new StaticAnalyzer().analyze(manifests, { moduleDocuments });
  const beyond = new Set<string>();
  const stop = observeKeyCosts((cost) => {
    if (cost.kind === "read-beyond" && cost.family === "own") beyond.add((JSON.parse(cost.site) as unknown[]).slice(0, 2).join("/"));
  });
  try {
    expect(withUncoveredSchemaChecks().analyze(manifests, { moduleDocuments })).toEqual(expected);
  } finally {
    stop();
  }
  // A page naming itself, and one naming another.
  expect([...beyond].sort()).toEqual(["Acme.Book/book", "Acme.Page/other", "Acme.Page/outer"]);
}, 60_000);
