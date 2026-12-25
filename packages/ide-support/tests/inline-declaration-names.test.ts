import {
  AnalysisRegistry,
  Loader,
  StaticAnalyzer,
  collectModuleDocuments,
  flattenForAnalyzer,
  type ManifestSource,
} from "@telorun/analyzer";
import { readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { buildCompletions } from "../src/completions/build.js";
import { buildDefinition } from "../src/definition/build-definition.js";
import { buildRename } from "../src/rename/index.js";

/** The names authors write on declarations held inside another: at a slot, in a
 *  `with:` scope and in a template body. */

const APP = fileURLToPath(new URL("./__fixtures__/inline-names/telo.yaml", import.meta.url));
const PRESS = join(dirname(APP), "press", "telo.yaml");

class DiskSource implements ManifestSource {
  supports(url: string): boolean {
    return isAbsolute(url);
  }
  async read(url: string) {
    const path = statSync(url).isDirectory() ? join(url, "telo.yaml") : url;
    return { text: readFileSync(path, "utf8"), source: path };
  }
  resolveRelative(base: string, relative: string): string {
    return resolve(dirname(base), relative);
  }
}

async function analyse() {
  const graph = await new Loader([new DiskSource()]).loadGraph(APP, { desugarImports: true, migrate: true });
  const manifests = flattenForAnalyzer(graph);
  const registry = new AnalysisRegistry();
  new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(graph) }, registry);
  return { graph, registry, analysis: registry.analysisOf(manifests), text: graph.entry.owner.text, docs: graph.entry.owner.astDocuments };
}

let site: Awaited<ReturnType<typeof analyse>>;
beforeAll(async () => {
  site = await analyse();
});

/** The line and character just after the text up to `needle`'s end, from its line `after`. */
function endOf(text: string, needle: string, after = "") {
  const from = text.indexOf(after);
  const offset = text.indexOf(needle, from) + needle.length;
  if (from < 0 || offset < needle.length) throw new Error(`not found: ${after} … ${needle}`);
  const before = text.slice(0, offset);
  return { line: before.split("\n").length - 1, character: offset - before.lastIndexOf("\n") - 1 };
}

/** Where a jump from `needle` lands: the file, the line's text and the name. */
function jump(needle: string, after?: string) {
  const { line, character } = endOf(site.text, needle, after);
  const found = buildDefinition(site.text, line, character - 1, site.graph, APP, site.docs, site.analysis);
  if (!found) return undefined;
  const { start, end } = found.range;
  const row = readFileSync(found.uri, "utf8").split("\n")[start.line]!;
  return { file: found.uri, row: row.trim(), name: row.slice(start.character, end.character) };
}

describe("go to definition", () => {
  const preface = { file: APP, row: "first: { kind: Press.Section, metadata: { name: preface }, title: preface }", name: "preface" };

  it("lands on the name at the slot holding the declaration, from a reference and a read", () => {
    expect(jump("!ref preface", "name: index")).toEqual(preface);
    expect(jump("resources.preface", "name: index")).toEqual(preface);
  });

  it("lands on the scope's own declaration where one shadows the module's", () => {
    expect(jump("show: !ref preface")).toEqual({
      file: APP,
      row: "- { kind: Press.Section, metadata: { name: preface }, title: scoped }",
      name: "preface",
    });
  });

  it("lands inside the template body the reference is written in", () => {
    expect(jump("provide: !ref opening")?.name).toBe("opening");
  });

  it("follows a library's export to the slot it is written at", () => {
    expect(jump("!ref Press.colophon")).toMatchObject({ file: PRESS, name: "colophon" });
  });
});

describe("!ref completion", () => {
  /** What a half-typed reference at the end of `needle` is offered. */
  async function offered(needle: string, after?: string) {
    const { line, character } = endOf(site.text, needle, after);
    const results = await buildCompletions(site.text, line, character, site.registry, undefined, site.docs, site.analysis);
    return results.map((r) => r.label).sort();
  }

  it("offers the names the module resolves, whichever declaration holds them", async () => {
    expect(await offered("first: !ref pre", "name: index")).toEqual(["back", "cover", "index", "preface"]);
  });

  it("offers a template body's own names inside it alone", async () => {
    expect(await offered("provide: !ref open")).toEqual(expect.arrayContaining(["whole", "opening", "preface"]));
  });

  it("offers a name before any of it is typed", async () => {
    const text = `${site.text}---\nkind: Press.Section\nmetadata: { name: next }\nfirst: !ref `;
    const { line, character } = endOf(text, "first: !ref ", "name: next");
    const labels = (await buildCompletions(text, line, character, site.registry, undefined, undefined, site.analysis)).map((r) => r.label);
    expect(labels).toContain("preface");
  });
});

describe("rename", () => {
  /** The document `name` begins, as a rename started at the end of `needle` leaves it. */
  const renamed = (text: string, needle: string, newName: string) => {
    const { line, character } = endOf(text, needle);
    const result = buildRename(text, line, character - 1, newName, site.graph, APP, undefined, site.analysis);
    if (!result.ok) return result.reason;
    const lines = text.split("\n");
    for (const { range, newText } of [...result.files[0]!.edits].reverse()) {
      const row = lines[range.start.line]!;
      lines[range.start.line] = row.slice(0, range.start.character) + newText + row.slice(range.end.character);
    }
    return lines.join("\n");
  };

  it("moves a declaration named at a slot with what refers to it, from the name itself", () => {
    const unshadowed = site.text.replace("- { kind: Press.Section, metadata: { name: preface }, title: scoped }", "- !ref index");
    expect(renamed(unshadowed, "metadata: { name: preface", "foreword")).toBe(unshadowed.replaceAll(/(name: |!ref |resources\.)preface/g, "$1foreword"));
  });

  it("refuses a name a scope also declares, since each reference means one of the two", () => {
    expect(renamed(site.text, "metadata: { name: preface", "foreword")).toContain("'preface' is declared 2 times");
  });
});

describe("CEL completion", () => {
  it("offers a reading of a declaration named at a slot, beside the module's own", async () => {
    const { line, character } = endOf(site.text, "resources.", "name: index");
    const results = await buildCompletions(site.text, line, character, site.registry, undefined, site.docs, site.analysis);
    expect(results.map((r) => r.label)).toEqual(expect.arrayContaining(["cover", "preface"]));
  });
});
