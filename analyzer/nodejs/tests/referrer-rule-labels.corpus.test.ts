import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { isTaggedSentinel } from "@telorun/templating";
import { StaticAnalyzer } from "../src/analyzer.js";
import { fileCorpus, loadFile, ROOT } from "./configuration-corpus.js";

/**
 * A referrer-rule message names every declaration it mentions by what its
 * author wrote: never by the name extraction gives an inline declaration, nor
 * by a forward view's, which joins its consumer's and its entry's names with
 * `→`. Swept over every manifest whose referrer-rule findings a module test
 * pins, and every corpus fixture declaring a referrer rule.
 */

const SKIP = new Set(["node_modules", ".telo", "dist", ".claude", ".git", "__fixtures__"]);

/** The manifests a test document pins a referrer-rule finding for (the
 *  documents of a module test naming the finding, and the sources they name),
 *  and the corpus fixtures declaring one. */
function referrerRuleCorpus(): string[] {
  const out = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".yaml") && basename(dirname(path)) === "tests") {
        const text = readFileSync(path, "utf8");
        if (!text.includes("REFERRER_RULE_")) continue;
        for (const document of text.split(/^---\s*$/m)) {
          if (!document.includes("REFERRER_RULE_")) continue;
          for (const [, source] of document.matchAll(/source: (\.\.?\/[^\s,}]+)/g)) {
            const file = resolve(dirname(path), source!);
            if (existsSync(file)) out.add(statSync(file).isDirectory() ? join(file, "telo.yaml") : file);
          }
        }
      }
    }
  };
  for (const dir of ["modules", "tests", "examples"]) walk(join(ROOT, dir));
  for (const file of fileCorpus()) {
    if (readFileSync(join(ROOT, file), "utf8").includes("x-telo-referrer-rules")) out.add(join(ROOT, file));
  }
  return [...out].filter((file) => existsSync(file)).sort();
}

/** The name of every declaration the manifests hold as written. */
function authoredNames(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((each) => authoredNames(each, into));
  else if (value !== null && typeof value === "object" && !isTaggedSentinel(value)) {
    const name = (value as { metadata?: { name?: unknown } }).metadata?.name;
    if (typeof name === "string") into.add(name);
    Object.values(value).forEach((each) => authoredNames(each, into));
  }
  return into;
}

/** A `<Kind>/<name>` label, its kind's canonical name in parentheses or not. */
const LABEL = /(?:^|[\s(])[A-Z][\w]*(?:\.\w+)+(?: \([\w.]+\))?\/([^\s:'),]+)/g;

describe("a referrer-rule message", () => {
  it("names no generated declaration and no forward view", async () => {
    const found: string[] = [];
    let read = 0;
    const corpus = referrerRuleCorpus();
    expect(corpus.length).toBeGreaterThan(0);
    for (const file of corpus) {
      const loaded = await loadFile(file);
      const written = authoredNames(loaded.manifests);
      const diagnostics = new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
      for (const d of diagnostics) {
        if (!String(d.code).startsWith("REFERRER_RULE_")) continue;
        read++;
        const at = `${relative(ROOT, file).split(sep).join("/")}: ${d.message}`;
        if (d.message.includes("→")) found.push(`${at}: names a forward view`);
        // What the analyzer writes before the rule's own message.
        const labels = d.message.split(" — ")[0]!;
        for (const [, name] of labels.matchAll(LABEL)) {
          if (!written.has(name!)) found.push(`${at}: names '${name}', which no declaration was written as`);
        }
      }
    }
    expect(read).toBeGreaterThan(0);
    expect(found).toEqual([]);
  }, 1_200_000);
});
