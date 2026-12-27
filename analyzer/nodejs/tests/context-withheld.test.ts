import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import type { AnalysisDiagnostic } from "../src/types.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

/** `x-telo-context-withheld`: a binding or member named at a site and holding
 *  no value there, read by no expression — through a referrer as well. */

const FIXTURES = join(ROOT, "analyzer/nodejs/tests/__fixtures__/context-withheld");

async function analysis(file: string): Promise<AnalysisDiagnostic[]> {
  const loaded = await loadFile(join(FIXTURES, file));
  return new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
}

const findings = (diagnostics: AnalysisDiagnostic[]) =>
  diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { path?: string }).path}: ${d.message}`)
    .sort();

describe("withheld context nodes", () => {
  it("refuses every read of a withheld binding or member, naming who withholds it", async () => {
    expect(findings(await analysis("telo.yaml"))).toEqual([
      // The box's own regions: a binding — at a field evaluated at creation
      // too — and a member beneath a typed one.
      "CEL_UNKNOWN_FIELD note: Kinds.Box/box: !cel: 'request.principal' is not available here: a box knows no principal.",
      "CEL_UNKNOWN_IDENTIFIER caption: Kinds.Box/box: !cel: 'request' is not available here: a box is drawn once, with no request.",
      "CEL_UNKNOWN_IDENTIFIER parts[0].when: Kinds.Box/box: !cel: 'request' is not available here — Kinds.Box/box withholds it: a box is drawn once, with no request.",
      // A guarded read through the referrer is refused all the same, and an
      // inline holder is named as one; the part placed in the page reads freely.
      "CEL_UNKNOWN_IDENTIFIER parts[1].parts[0].when: Kinds.Page/page: !cel: 'request' is not available here — the inline Kinds.Box withholds it: a box is drawn once, with no request.",
      "CEL_UNKNOWN_IDENTIFIER title: Kinds.Box/box: !cel: 'request' is not available here: a box is drawn once, with no request.",
      // The box withholds it, not the wrap passing on what it is placed with.
      "CEL_UNKNOWN_IDENTIFIER parts[0].when: Kinds.Wrap/wrap: !cel: 'request' is not available here — Kinds.Box/box withholds it: a box is drawn once, with no request.",
    ].sort());
  }, 120_000);

  it("withholds a node typed from its referrers wherever none types it, naming the referrer", async () => {
    // `posts` types `row` at its press; `home` binds none at its link; nothing
    // references `orphan`; `shared` is reached from both, refused once, naming
    // the page. `Go` declares no region: it inherits its abstract's.
    expect(findings(await analysis("destination/telo.yaml"))).toEqual([
      "CEL_UNKNOWN_IDENTIFIER href: Dest.Go/orphan: !cel: 'row' is not available here: a destination reads only the roots bound where it is written.",
      "CEL_UNKNOWN_IDENTIFIER href: Dest.Go/shared: !cel: 'row' is not available here — Dest.Page/about withholds it: a destination reads only the roots bound where it is written.",
      "CEL_UNKNOWN_IDENTIFIER link.href: Dest.Page/home: !cel: 'row' is not available here — Dest.Page/home withholds it: a destination reads only the roots bound where it is written.",
    ]);
  }, 120_000);

  it("types a node from its referrers inside a template body, where entries reference each other", async () => {
    // A templated kind's own check: `posts` binds `row` at its press (inline),
    // `holder` through a composite nesting the listing, `archive` for the
    // named `shared`; `home` and `about` bind none, `orphan` is referenced by
    // nothing, and `typo` misspells a member `posts` binds.
    expect(findings(await analysis("body/kinds/telo.yaml"))).toEqual([
      "CEL_UNKNOWN_FIELD resources[1].press.href: Telo.Definition/Screen: !cel: 'row.nope' is not defined (available: id)",
      "CEL_UNKNOWN_IDENTIFIER resources[2].link.href: Telo.Definition/Screen: !cel: 'row' is not available here — Acme.Page/home withholds it: a destination reads only the roots bound where it is written.",
      "CEL_UNKNOWN_IDENTIFIER resources[4].href: Telo.Definition/Screen: !cel: 'row' is not available here — Acme.Page/about withholds it: a destination reads only the roots bound where it is written.",
      "CEL_UNKNOWN_IDENTIFIER resources[7].href: Telo.Definition/Screen: !cel: 'row' is not available here: a destination reads only the roots bound where it is written.",
    ]);
    // The consumer judges what it forwards through its view of the entry:
    // `fine` passes, `misspelt` is refused at its own field.
    const consumer = findings(await analysis("body/telo.yaml")).filter(
      (f) => !f.includes("Telo.Definition/Screen"),
    );
    expect(consumer).toEqual([
      "CEL_UNKNOWN_FIELD link: Acme.Screen/misspelt: 'link' is forwarded into the Acme.Listing entry 'forwarded' as 'press.href', which checks it as its own field — !cel: 'row.nope' is not defined (available: id)",
    ]);
  }, 120_000);

  it("refuses the mark off a binding or beside a type, and one holding no sentence — never beside a referrer typing", async () => {
    const diagnostics = (await analysis("invalid/telo.yaml")).filter(
      (d) => d.code === "CONTEXT_WITHHELD_INVALID" || d.code === "SCHEMA_VIOLATION",
    );
    expect(diagnostics.map((d) => [d.code, (d.data as { path?: string }).path]).sort()).toEqual([
      ["CONTEXT_WITHHELD_INVALID", "schema.properties.off.x-telo-context-withheld"],
      ["CONTEXT_WITHHELD_INVALID", "schema.properties.typed.x-telo-context.properties.request.x-telo-context-withheld"],
      ["CONTEXT_WITHHELD_INVALID", "schema.properties.typed.x-telo-context.properties.rooted.x-telo-context-withheld"],
      ["SCHEMA_VIOLATION", "schema.properties.typed.x-telo-context.properties.empty.x-telo-context-withheld"],
    ]);
  }, 120_000);
});
