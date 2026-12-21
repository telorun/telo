import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { celEvalModeAt, type CelEvalSites } from "../src/eval-paths.js";
import { ROOT } from "./configuration-corpus.js";

interface VectorSites {
  compile: string[];
  runtime: string[];
  regions: string[];
  accessor?: string[];
  delegated?: { path: string; environment: string }[];
}

interface ModeRow {
  id: string;
  sites: VectorSites;
  places: Record<string, string | null>;
}

const { modes } = JSON.parse(readFileSync(join(ROOT, "analyzer/eval-mode-conformance/vectors.json"), "utf8")) as {
  modes: ModeRow[];
};

const sitesOf = (sites: VectorSites): CelEvalSites => ({
  compile: sites.compile,
  runtime: sites.runtime,
  regions: sites.regions,
  accessor: (sites.accessor ?? []).map((path) => ({ path })),
  delegated: sites.delegated ?? [],
});

describe("eval-mode conformance", () => {
  for (const row of modes) {
    it(row.id, () => {
      const sites = sitesOf(row.sites);
      const answered = Object.fromEntries(Object.keys(row.places).map((place) => [place, celEvalModeAt(sites, place)]));
      expect(answered).toEqual(row.places);
    });
  }
});
