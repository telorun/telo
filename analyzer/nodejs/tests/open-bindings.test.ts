import { describe, expect, it } from "vitest";
import {
  analyzeLoadedGraph,
  DependencyVerdictMemo,
  DiagnosticSeverity,
  Loader,
  StaticAnalyzer,
  type AnalysisDiagnostic,
  type ManifestSource,
} from "../src/index.js";

/** What an import binds to a value nothing decides before boot: refused at the
 *  binding where a choice something runs needs it, and nowhere else. */

const ACCESS = `kind: Telo.Library
metadata: { name: AcmeAccess }
exports: { kinds: [Access] }
---
kind: Telo.NeedType
metadata: { name: Access }
fields: { url: { x-telo-type: { name: Telo.Url, scheme: { enum: [postgres, sqlite] } } } }
required: [url]
`;

/** An operation placing its `count` where an integer stands, where `condition`
 *  holds: a count that is none is refused in that branch alone. */
const counting = (name: string, condition: string) => `---
kind: Telo.Definition
metadata: { name: ${name} }
extends: Telo.Operation
schema: { type: object, properties: { flag: { type: boolean, default: false, x-telo-eval: compile }, items: {}, count: {} }, additionalProperties: false }
resources:
  - kind: Self.Count
    metadata: { name: main }
    n: !if { if: !cel '${condition}', then: !cel "self.count", else: 1 }
invoke: !ref main
`;

const library = (...declarations: string[]) => `kind: Telo.Library
metadata: { name: AcmeLib }
imports: { Types: ./access }
variables: { on: { type: boolean, default: false }, off: { type: boolean, default: false }, modes: { type: array, default: [] } }
secrets: { on: { type: boolean, default: false } }
needs: { db: { kind: Types.Access } }
exports: { kinds: [${[...declarations.join("").matchAll(/kind: Telo.Definition\nmetadata: { name: (\w+) }/g)].map(([, name]) => name).join(", ")}] }
---
kind: Telo.Definition
metadata: { name: Count }
extends: Telo.Operation
schema: { type: object, properties: { n: { type: integer } }, additionalProperties: false }
resources: [{ kind: Telo.Value, metadata: { name: main }, value: !cel "self.n" }]
invoke: !ref main
${declarations.join("")}`;

const COMPUTED = `!cel "variables.host == 'local'"`;
const app = (bindings: string, ...declarations: string[]) => `kind: Telo.Application
metadata: { name: App }
variables:
  host: { type: string, env: HOST }
  debug: { type: boolean, env: DEBUG }
imports: { Lib: { source: ./lib, ${bindings} } }
${declarations.map((declaration) => `---\n${declaration}\n`).join("")}`;

async function check(files: Record<string, string>): Promise<readonly AnalysisDiagnostic[]> {
  const source: ManifestSource = {
    supports: (url) => url in files,
    read: async (url) => ({ text: files[url]!, source: url }),
    resolveRelative: (_base, relative) => relative.slice("./".length),
  };
  const graph = await new Loader([source]).loadGraph("app", { desugarImports: true });
  return (await analyzeLoadedGraph(graph, { analyzer: new StaticAnalyzer(), memo: new DependencyVerdictMemo() })).diagnostics;
}

/** `<code> <where> [<configurations>]` of each error. */
async function findings(app: string, lib: string, more: Record<string, string> = {}): Promise<string[]> {
  const found = await check({ app, lib, access: ACCESS, ...more });
  return found.filter((d) => d.severity === DiagnosticSeverity.Error).map((d) => {
    const { resource, filePath, path, configurations } = d.data as { resource?: { name: string }; filePath: string; path: string; configurations?: unknown };
    return [d.code, filePath, resource?.name, path, configurations && JSON.stringify(configurations)].filter((part) => part !== undefined).join(" ");
  });
}

const instance = (name: string, fields: string, kind = "Lib.Report") => `{ kind: ${kind}, metadata: { name: ${name} }, ${fields} }`;

describe("a choice reading what its import computes, beside what its consumer writes", () => {
  const url = `needs: { db: { url: !cel "'postgres://' + variables.host + '/db'" } }`;
  it.each([
    ["a variable", `variables: { on: ${COMPUTED} }`, "variables.on", "variables.on"],
    ["a variable's presence by 'has'", `variables: { on: ${COMPUTED} }`, "has(variables.on)", "variables.on"],
    ["an optional member of the variables", `variables: { on: ${COMPUTED} }`, "variables.?on.orValue(false)", "variables.on"],
    ["a variable by index", `variables: { on: ${COMPUTED} }`, 'variables["on"]', "variables.on"],
    ["a list computed in part", `variables: { modes: [fast, !cel "variables.host"] }`, 'variables.modes.exists(m, m == "slow")', "variables.modes"],
    ["a secret", `secrets: { on: ${COMPUTED} }`, "secrets.on", "secrets.on"],
    ["a need's field", url, 'needs.db.url.scheme == "postgres"', "needs.db.url"],
  ])("is refused at the binding only where it needs %s", async (_name, bindings, read, at) => {
    const lib = library(counting("Report", `self.flag && ${read}`));
    expect(await findings(app(bindings, instance("report", "flag: false, count: many")), lib)).toEqual([]);
    expect(await findings(app(bindings, instance("report", "flag: true, count: many")), lib)).toEqual([`BRANCH_UNDECIDABLE app imports.Lib.${at}`]);
  });

  it.each([
    ["before what decides it", "variables.on && self.flag"],
    ["in a ternary's branch", "self.flag ? variables.on : false"],
    ["beside '||'", "!(!self.flag || !variables.on)"],
  ])("is refused at the binding only where it needs a read %s", async (_name, condition) => {
    const bindings = `variables: { on: ${COMPUTED} }`;
    const lib = library(counting("Report", condition));
    expect(await findings(app(bindings, instance("report", "flag: false, count: many")), lib)).toEqual([]);
    expect(await findings(app(bindings, instance("report", "flag: true, count: many")), lib)).toEqual(["BRANCH_UNDECIDABLE app imports.Lib.variables.on"]);
  });

  it("is refused once per binding it needs, however many declarations need it", async () => {
    const bindings = `variables: { on: ${COMPUTED}, off: ${COMPUTED} }`;
    const declarations = [instance("one", "flag: true"), instance("two", "flag: true"), instance("three", "flag: false")];
    expect(await findings(app(bindings, ...declarations), library(counting("Report", "self.flag && variables.on && variables.off")))).toEqual([
      "BRANCH_UNDECIDABLE app imports.Lib.variables.on",
      "BRANCH_UNDECIDABLE app imports.Lib.variables.off",
    ]);
  });

  it("is refused in the configurations needing it", async () => {
    expect(await findings(app(`variables: { on: ${COMPUTED} }`, instance("report", 'flag: !cel "variables.debug", count: many')), library(counting("Report", "self.flag && variables.on")))).toEqual([
      'BRANCH_UNDECIDABLE app imports.Lib.variables.on [{"variables.debug":true}]',
    ]);
  });

  it("is refused at the consumer's own computed value where it needs that", async () => {
    const lib = library(counting("Report", "self.flag && variables.on"));
    const report = instance("report", `flag: ${COMPUTED}, count: 1`);
    expect(await findings(app("variables: { on: false }", report), lib)).toEqual([]);
    expect(await findings(app("variables: { on: true }", report), lib)).toEqual(["BRANCH_UNDECIDABLE app report flag"]);
    expect(await findings(app(`variables: { on: ${COMPUTED} }`, report), lib)).toEqual([
      "BRANCH_UNDECIDABLE app imports.Lib.variables.on",
      "BRANCH_UNDECIDABLE app report flag",
    ]);
  });

  it("keeps the report of an expression failing for another reason", async () => {
    const lib = library(counting("Report", "self.items[3] == 1 && variables.on"));
    expect(await findings(app("variables: { on: true }", instance("report", "items: [1]")), lib)).toEqual(["BRANCH_UNDECIDABLE app report "]);
    expect(await findings(app(`variables: { on: !cel "1 / 0 == 1" }`, instance("report", "items: [1, 2, 3, 1]")), lib)).toEqual([
      "BRANCH_UNDECIDABLE app imports.Lib.variables.on",
    ]);
  });
});

describe("a choice inside another's branch", () => {
  it("is judged in an exported declaration only where that branch is taken", async () => {
    const exporting = `---
kind: Self.Count
metadata: { name: shared }
n: !if { if: !cel "variables.off", then: !if { if: !cel "variables.on", then: 1, else: 2 }, else: 3 }
`;
    const lib = library(counting("Report", "self.flag"), exporting).replace("exports: { ", "exports: { resources: [shared], ");
    expect(await findings(app(`variables: { on: ${COMPUTED}, off: false }`), lib)).toEqual([]);
    expect(await findings(app(`variables: { on: ${COMPUTED}, off: true }`), lib)).toEqual(["BRANCH_UNDECIDABLE app imports.Lib.variables.on"]);
  });
});

describe("a body run for another's", () => {
  const entry = (kind: string, fields: string) => `---
kind: Telo.Definition
metadata: { name: Outer }
extends: Telo.Operation
schema: { type: object, properties: { flag: { type: boolean, default: false }, elements: { type: array, items: {} }, count: {} }, additionalProperties: false }
${kind === "Child" ? "" : `resources: [{ kind: Self.Report, metadata: { name: main }, ${fields} }]
invoke: !ref main
`}`;
  const report = counting("Report", "self.flag && variables.on");
  const forwarding = entry("Report", 'flag: !cel "self.flag", count: !cel "self.count"');
  const mapping = `---
kind: Telo.Definition
metadata: { name: Child }
extends: Self.Report
base: { flag: !cel "self.deep && true" }
schema: { type: object, properties: { deep: { type: boolean } }, additionalProperties: false }
`;
  const shown = report.replace(/ {2}- kind: Self.Count[^]*?else: 1 }\n/, `  - { kind: Telo.Value, metadata: { name: main }, value: !if { if: !cel "self.flag && variables.on", then: on, else: off } }\n`);
  const looping = `---
kind: Telo.Definition
metadata: { name: Loop }
extends: Telo.Operation
schema: { type: object, properties: { entries: { type: object, additionalProperties: { type: object, properties: { flag: { type: boolean } } } } }, additionalProperties: false }
resources:
  - !for-each
    metadata: { name: parts }
    in: !cel "self.entries"
    emit: { kind: Self.Report, flag: !cel "each.value.flag" }
  - { kind: Telo.Value, metadata: { name: main }, value: 1 }
invoke: !ref main
`;
  const on = `variables: { on: ${COMPUTED} }`;
  it.each([
    ["an entry forwarding it", report + forwarding, (flag: boolean) => instance("outer", `flag: ${flag}, count: many`, "Lib.Outer")],
    ["a kind building it through 'base:'", shown + mapping, (flag: boolean) => instance("child", `deep: ${flag}`, "Lib.Child")],
  ])("is refused at the binding where %s reaches the choice", async (_name, declarations, declared) => {
    const lib = library(declarations);
    expect(await findings(app(on, declared(false)), lib)).toEqual([]);
    expect(await findings(app(on, declared(true)), lib)).toEqual(["BRANCH_UNDECIDABLE app imports.Lib.variables.on"]);
  });

  it("is refused at the binding for each element a repeat emits it for", async () => {
    const lib = library(report, looping);
    const loop = (flag: boolean) => instance("looped", `entries: { a: { flag: false }, b: { flag: ${flag} } }`, "Lib.Loop");
    expect(await findings(app(on, loop(false)), lib)).toEqual([]);
    expect(await findings(app(on, loop(true)), lib)).toEqual(["BRANCH_UNDECIDABLE app imports.Lib.variables.on"]);
  });

  it("is refused at the binding for a private instance of the library, and for what an undecided choice of one may run", async () => {
    const own = (value: string) => `---\n{ kind: Self.Outer, metadata: { name: own }, count: 1, flag: ${value} }\n`;
    const refused = ["BRANCH_UNDECIDABLE app imports.Lib.variables.on"];
    expect(await findings(app(on), library(report, forwarding, own("false")))).toEqual([]);
    expect(await findings(app(on), library(report, forwarding, own("true")))).toEqual(refused);
    expect(await findings(app(on), library(report, forwarding, own('!if { if: !cel "variables.off", then: true, else: false }')))).toEqual([]);
    expect(await findings(app(`variables: { on: true, off: ${COMPUTED} }`), library(report, forwarding, own('!if { if: !cel "variables.off", then: true, else: false }')))).toEqual([
      "BRANCH_UNDECIDABLE app imports.Lib.variables.off",
    ]);
    const chosen = `---\n!if\nmetadata: { name: own }\nif: !cel "variables.off"\nthen: { kind: Self.Outer, count: 1, flag: true }\nelse: { kind: Self.Outer, count: 1, flag: false }\n`;
    expect(await findings(app(`variables: { on: ${COMPUTED}, off: ${COMPUTED} }`), library(report, forwarding, chosen))).toEqual(refused);
  });

  it("is refused at each import's own binding where two import one library", async () => {
    const own = `---\n{ kind: Self.Outer, metadata: { name: own }, count: 1, flag: !if { if: !cel "variables.off", then: true, else: false } }\n`;
    const two = (first: string, second: string) =>
      app(first, "").replace("imports: { ", `imports: { Second: { source: ./lib, ${second} }, `).replace(/---\n\n$/, "");
    const [computed, on] = [`variables: { on: true, off: ${COMPUTED} }`, `variables: { on: ${COMPUTED}, off: true }`];
    const lib = library(report, forwarding, own);
    expect((await findings(two(computed, computed), lib)).sort()).toEqual([
      "BRANCH_UNDECIDABLE app imports.Lib.variables.off",
      "BRANCH_UNDECIDABLE app imports.Second.variables.off",
    ]);
    // Each import decides what the other leaves open.
    expect((await findings(two(computed, on), lib)).sort()).toEqual([
      "BRANCH_UNDECIDABLE app imports.Lib.variables.off",
      "BRANCH_UNDECIDABLE app imports.Second.variables.on",
    ]);
    expect((await findings(two(computed, "variables: { on: true, off: false }"), lib)).sort()).toEqual([
      "BRANCH_UNDECIDABLE app imports.Lib.variables.off",
    ]);
  });

  it("is refused nowhere while nothing runs it", async () => {
    expect(await findings(app(on), library(counting("Report", "variables.on"), forwarding))).toEqual([]);
    const own = `kind: Telo.Definition
metadata: { name: Own }
extends: Telo.Operation
schema: { type: object, additionalProperties: false }
resources: [{ kind: Lib.Report, metadata: { name: main } }]
invoke: !ref main`;
    expect(await findings(app(on, own), library(counting("Report", "variables.on")))).toEqual([]);
  });

  it("is read once on the way where kinds of two libraries declare each other", async () => {
    const naming = (name: string, other: string, kind: string) => `kind: Telo.Library
metadata: { name: ${name} }
imports: { Other: { source: ./${other}, variables: { on: !cel "variables.on" } } }
variables: { on: { type: boolean } }
exports: { kinds: [${kind}] }
---
kind: Telo.Definition
metadata: { name: ${kind} }
extends: Telo.Operation
schema: { type: object, properties: { deeper: { type: boolean, default: false, x-telo-eval: compile } }, additionalProperties: false }
resources:
  - { kind: Telo.Value, metadata: { name: main }, value: 1 }
  - !if
    metadata: { name: next }
    if: !cel "self.deeper && variables.on"
    then: { kind: Other.${kind === "Ping" ? "Pong" : "Ping"}, deeper: !cel "self.deeper" }
invoke: !ref main
`;
    const files = { other: naming("AcmeOther", "lib", "Pong") };
    const ping = (deeper: boolean) => instance("ping", `deeper: ${deeper}`, "Lib.Ping");
    expect(await findings(app(on, ping(false)), naming("AcmeLib", "other", "Ping"), files)).toEqual([]);
    expect(await findings(app(on, ping(true)), naming("AcmeLib", "other", "Ping"), files)).toEqual(["BRANCH_UNDECIDABLE app imports.Lib.variables.on"]);
  }, 30_000);
});
