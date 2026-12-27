import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import type { AnalysisDiagnostic } from "../src/types.js";
import { loadGenerated } from "./configuration-cost-fixtures.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

/** `x-telo-context-from-referrer: "*"`: every root nothing at a site binds,
 *  read from where the resource is placed. A choice deciding a placement is held
 *  to each configuration's own analysis by `configuration-differential`. */

const FIXTURES = join(ROOT, "analyzer/nodejs/tests/__fixtures__/context-inherited");

const PLACED = "an element reads only the roots bound where it is placed.";

const createdOnce = (field: string, kind: string) =>
  `'${field}' is evaluated once, when the resource is created, and a root bound where it is placed has no value then. ` +
  `A field that reads one declares \`x-telo-eval\` as \`runtime\` or delegated in the schema of ${kind}.`;

async function analysis(file: string): Promise<AnalysisDiagnostic[]> {
  const loaded = await loadFile(join(FIXTURES, file));
  return new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
}

const findings = (diagnostics: AnalysisDiagnostic[]) =>
  diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { path?: string }).path}: ${d.message}`)
    .sort();

describe("a scope read from every placement", () => {
  it("judges each read against what every placement binds, at its own line", async () => {
    const found = findings(await analysis("telo.yaml"));
    /** The findings about the declaration `kind/name`. */
    const of = (declaration: string) =>
      found.filter((each) => each.includes(`: ${declaration}: `)).map((each) => each.replace(`${declaration}: `, ""));

    // Through stacks, a panel and a table, inline and by reference.
    expect(of("Acme.Page/accepted")).toEqual([]);
    expect(of("Acme.Stack/nested")).toEqual([]);
    expect(of("Acme.Label/reader")).toEqual([]);

    expect(of("Acme.Page/refused")).toEqual([
      "CEL_UNKNOWN_FIELD content.children[0].text: !cel: 'tasks.[*].titel' is not defined (available: id, done)",
      // The field's own region shadows the page's `request`.
      "CEL_UNKNOWN_FIELD content.children[4].action.log: !cel: 'request.path' is not defined (available: body)",
      "CEL_UNKNOWN_FIELD content.children[6].columns[0].child.text: !cel: 'row.titel' is not defined (available: id, done)",
      `CEL_UNKNOWN_IDENTIFIER content.children[1].text: !cel: 'taks' is not available here — Acme.Page/refused withholds it: ${PLACED}`,
      `CEL_UNKNOWN_IDENTIFIER content.children[2].at: !path: 'tosks' is not available here — Acme.Page/refused withholds it: ${PLACED}`,
      `CEL_UNKNOWN_IDENTIFIER content.children[2].title: !cel: 'elsewhere' is not available here — Acme.Page/refused withholds it: ${PLACED}`,
      // Bound for the browser alone, and read on each call or at creation.
      `CEL_UNKNOWN_IDENTIFIER content.children[3].title: !cel: 'tasks' is not available here — Acme.Page/refused withholds it: ${PLACED}`,
      `CEL_UNKNOWN_IDENTIFIER content.children[5].caption: !cel: 'request' is not available here: ${createdOnce("content.children[5].caption", "Acme.Label")}`,
      "CEL_UNKNOWN_IDENTIFIER content.children[7].text: !cel: 'tasks' is not available here: a quiet element reads roots by path alone.",
    ]);

    const [evaluated, outer, ...others] = of("Acme.Page/kernel");
    expect(evaluated).toContain("the kernel's own state never leaves it");
    expect(outer).toBe(
      `CEL_UNKNOWN_IDENTIFIER content.child.title: !cel: 'locale' is not available here — Acme.Page/kernel withholds it: ${PLACED}`,
    );
    expect(others).toEqual([]);

    expect(of("Acme.Page/barrier")).toEqual([
      "CEL_UNKNOWN_IDENTIFIER content.drawn.children[1].text: !cel: 'tasks' is not available here — the inline Acme.Panel withholds it: a drawn panel reads only its own roots.",
    ]);
    expect(of("Acme.Page/fenced")).toEqual([
      `CEL_UNKNOWN_IDENTIFIER content.child.text: !cel: 'tasks' is not available here — the inline Acme.Fence withholds it: ${PLACED}`,
    ]);
    // Refused for the one placement that binds none, named.
    expect(of("Acme.Label/shared")).toEqual([
      `CEL_UNKNOWN_IDENTIFIER text: !cel: 'panel' is not available here — Acme.Page/unbound withholds it: ${PLACED}`,
    ]);
    expect(of("Acme.Label/unplaced")).toEqual([
      `CEL_UNKNOWN_IDENTIFIER at: !path: 'tasks' is not available here: ${PLACED}`,
      `CEL_UNKNOWN_IDENTIFIER text: !cel: 'tasks' is not available here: ${PLACED}`,
    ]);
    // `x-telo-context-partial` beside `"*"`: each member may be missing.
    expect(of("Acme.Page/partial")).toHaveLength(1);
    expect(of("Acme.Page/partial")[0]).toContain("string|null.trim()");
    // Two stacks holding each other end, reading what the page binds.
    expect(of("Acme.Stack/first")).toEqual([]);
    expect(of("Acme.Stack/second")).toEqual([
      `CEL_UNKNOWN_IDENTIFIER children[1].text: !cel: 'nowhere' is not available here — Acme.Page/looped withholds it: ${PLACED}`,
    ]);
    // A library's element, refused at the slot that binds nothing it reads.
    const exported = found.filter((each) => each.includes("/badge: "));
    expect(exported).toHaveLength(1);
    expect(exported[0]).toContain("CEL_UNKNOWN_IDENTIFIER content.children[1]: ");
    expect(exported[0]).toContain(`'panel' is not available here — Acme.Page/imports withholds it: ${PLACED}`);
  }, 120_000);

  it("reads a template body's entry against its siblings, and what a consumer writes into it where the consumer places it", async () => {
    const early = `CEL_UNKNOWN_IDENTIFIER resources[6].caption: Telo.Definition/Card: !cel: 'panel' is not available here: ${createdOnce("caption", "Acme.Label")}`;
    const stray = `CEL_UNKNOWN_IDENTIFIER resources[3].text: Telo.Definition/Card: !cel: 'tasks' is not available here — Acme.Panel/frame withholds it: ${PLACED}`;
    expect(findings(await analysis("body/kinds/telo.yaml"))).toEqual([stray, early]);
    // The consumer adds no finding of the library's exported `badge`, which it places nowhere.
    expect(findings(await analysis("body/telo.yaml"))).toEqual([
      "CEL_UNKNOWN_FIELD content.body.text: Acme.Page/typo: !cel: 'tasks.[*].titel' is not defined (available: id, done)",
      `CEL_UNKNOWN_IDENTIFIER content.closed.text: Acme.Page/closed: !cel: 'tasks' is not available here — the Acme.Fence entry 'fence' withholds it: ${PLACED}`,
      stray,
      early,
    ]);
  }, 120_000);

  it("reads what a consumer writes into a body where the consumer places it, through nested bodies, a mapping and a reference", async () => {
    expect(findings(await analysis("forwarded/kinds/telo.yaml"))).toEqual([]);
    const all = findings(await analysis("forwarded/telo.yaml")).map((each) => each.replace(/'\w+' is forwarded into .* as its own field — /, ""));
    const found = all.filter((each) => !each.includes("Acme.Page/mapped: "));
    const misread = "Acme.Page/misread: !cel: 'tasks.[*].titel' is not defined (available: id, done)";
    // Nothing of the page writing the same reads rightly.
    expect(found).toEqual([
      ...["children[0].text", "children[1].body.text", "children[2].body.body.text", "children[2].title", "children[3].body.text", "children[3].title", "children[4].body.text"].map(
        (at) => `CEL_UNKNOWN_FIELD content.${at}: ${misread}`,
      ),
      `CEL_UNKNOWN_IDENTIFIER content.children[0].at: Acme.Page/misread: !path: 'tosks' is not available here — Acme.Page/misread withholds it: ${PLACED}`,
      `CEL_UNKNOWN_IDENTIFIER content.sealed: Acme.Page/sealed: !cel: 'tasks' is not available here — the Acme.Fence entry 'fence' withholds it: ${PLACED}`,
      `CEL_UNKNOWN_IDENTIFIER text: Decks.Heading/loose: !cel: 'tasks' is not available here — Decks.Heading/loose withholds it: ${PLACED}`,
    ]);
  }, 120_000);

  it("hands a `base:` kind what its parent says of the roots of its placement, at the modes it does", async () => {
    const found = findings(await analysis("forwarded/telo.yaml"))
      .filter((each) => each.includes("Acme.Page/mapped: "))
      .map((each) => each.replace("Acme.Page/mapped: ", "").replace(/'\w+' is forwarded into .* as its own field — /, ""));
    expect(found).toEqual([
      // Through two mappings.
      "CEL_UNKNOWN_FIELD content.children[0].line: !cel: 'tasks.[*].titel' is not defined (available: id, done)",
      "CEL_UNKNOWN_IDENTIFIER content.children[1].text: !cel: 'tasks' is not available here: a quiet element reads roots by path alone.",
      `CEL_UNKNOWN_IDENTIFIER content.children[2].amount: !cel: 'tasks' is not available here: ${createdOnce("content.children[2].amount", "Decks.Price")}`,
      // Its own barrier, and its own closed context.
      "CEL_UNKNOWN_IDENTIFIER content.children[3].amount: !cel: 'tasks' is not available here: a walled label reads no root.",
      "CEL_UNKNOWN_IDENTIFIER content.children[4].amount: !cel: unknown identifier 'tasks' — nothing by that name is in scope here.",
    ]);
  }, 120_000);

  it("reads what a consumer writes where a body, a mapping or a parent's slot holds it, whatever a choice elsewhere decides", async () => {
    const found = findings(await analysis("held/telo.yaml"));
    // Named as the reported file spells it.
    const barred = (at: string, holder: string) =>
      `CEL_UNKNOWN_IDENTIFIER content.children[${at}.text: Parts.Page (Acme.Page)/barred: !cel: 'tasks' is not available here — ${holder} withholds it: a drawn panel reads only its own roots.`;
    expect(found).toEqual([
      "CEL_UNKNOWN_FIELD content.children[0].body.text: Parts.Page (Acme.Page)/misread: !cel: 'panel.title' is not defined (available: name) (as the Parts.Panel (Acme.Panel) entry 'base' references it)",
      "CEL_UNKNOWN_FIELD content.children[1].body.text: Parts.Page (Acme.Page)/misread: !cel: 'panel.title' is not defined (available: name) (as the Parts.Panel (Acme.Panel) entry 'base.children[0]' references it)",
      barred("0].body", "the inline Parts.Panel (Acme.Panel)"),
      barred("1].body", "the Parts.Panel (Acme.Panel) entry 'top'"),
      barred("2].body", "the Parts.Panel (Acme.Panel) entry 'base.children[0]'"),
      barred("3].body", "the Parts.Panel (Acme.Panel) entry 'base'"),
      barred("4].content", "the Parts.Panel (Acme.Panel) entry 'base'"),
      barred("5].body.body", "the Parts.Panel (Acme.Panel) entry 'base.children[0]'"),
    ]);
    for (const beside of ["held/choice.yaml", "held/library-choice.yaml"]) {
      expect(findings(await analysis(beside)).map((each) => each.replace(/'\w+' is forwarded into .* as its own field — /, ""))).toEqual(found);
    }
  }, 120_000);

  it("withholds an input a kind is called without in its own fields and beneath it, through named and unnamed bodies", async () => {
    expect(findings(await analysis("called/kinds/telo.yaml"))).toEqual([]);
    const contract = "its 'inputType' takes no 'request', which Calls.Piece's does.";
    const omitted = "its template's 'inputs:' hands the entry 'root' no 'request', which Calls.Row takes.";
    const refused = (at: string, where: string, holder: string, reason: string) =>
      `CEL_UNKNOWN_IDENTIFIER ${at}.text: Calls.Page/${where}: !cel: 'request' is not available here${holder}: ${reason}`;
    const by = (holder: string) => ` — ${holder} withholds it`;
    const expected = [
      refused("children[0]", "contract", by("the inline Calls.Quiet"), contract),
      refused("children[1].child", "contract", by("the inline Calls.Quiet"), contract),
      refused("children[2].child.children[0]", "contract", by("the inline Calls.Hushed"), contract),
      refused("children[3].child", "contract", by("the inline Calls.Reasoned"), "a once piece is drawn a single time."),
      refused("children[4].child", "contract", by("the inline Calls.Quiet"), contract),
      refused("children[0].child", "templated", by("the inline Calls.Omitting"), omitted),
      refused("children[1].child", "templated", by("the inline Calls.Still"), contract),
      refused("children[2].child", "templated", by("the inline Calls.Mapped"), contract),
      refused("children[3].child", "templated", by("the inline Calls.Handing"), "its 'inputs:' hands Calls.Row no 'request', which it takes."),
      refused("children[4].child", "templated", by("the inline Calls.Narrowed"), contract),
      "CEL_UNKNOWN_IDENTIFIER children[0].child.text: Calls.Page/nested: !cel: 'requst' is not available here — Calls.Page/nested withholds it: a piece reads only the roots bound where it is placed.",
      refused("children[1].child", "nested", by("the Calls.Omitting entry 'root.children[0].children[0].child'"), omitted),
      refused("children[2].child", "nested", by("the Calls.Mapped entry 'base.children[0]'"), contract),
    ].sort();
    for (const app of ["called/telo.yaml", "called/choice.yaml"]) {
      expect(findings(await analysis(app)).map((each) => each.replace(/'\w+' is forwarded into .* as its own field — /, ""))).toEqual(expected);
    }
  }, 120_000);

  it("places the entry a kind is called through, withholding in it what the kind does", async () => {
    const contract = "its 'inputType' takes no 'request', which Calls.Piece's does.";
    const once = "a once piece is drawn a single time.";
    const omitted = "its template's 'inputs:' hands the entry 'root' no 'request', which Calls.Row takes.";
    const refused = (at: string, name: string, reason: string, by = `Bodies.${name}`) =>
      `CEL_UNKNOWN_IDENTIFIER ${at}.text: Telo.Definition/${name}: !cel: 'request' is not available here — ${by} withholds it: ${reason}`;
    expect(findings(await analysis("called/bodies/telo.yaml"))).toEqual(
      [
        refused("resources[0]", "Once", once),
        refused("resources[0]", "Leaves", contract),
        refused("resources[0]", "Omits", "its template's 'inputs:' hands the entry 'root' no 'request', which Calls.Text takes."),
        refused("resources[0].children[0].children[0]", "Beneath", once),
        refused("resources[0].children[2].children[0]", "Beneath", once),
        refused("resources[1]", "Beneath", once),
        refused("base.children[0]", "Mapping", contract),
        // Placed in another kind's slot, as that kind's own body places it.
        refused("resources[0].children[0].child", "Within", omitted, "Calls.Omitting"),
        refused("resources[0].children[1].child", "Within", omitted, "Calls.Omitting"),
        refused("resources[1]", "Within", contract, "the inline Calls.Mapped"),
        refused("base.children[0].child", "Handed", contract, "the inline Calls.Mapped"),
        `CEL_UNKNOWN_IDENTIFIER child.text: Calls.Quiet/shown: !cel: 'request' is not available here — Calls.Quiet/shown withholds it: ${contract}`,
      ].sort(),
    );
  }, 120_000);

  it("keeps a named binding's own keywords where its chain ends with nothing binding or withholding it", async () => {
    const guard = "'request' may be null — guard it (e.g. 'request != null && …' or 'request == null ? … : request.user') before accessing '.user'";
    const withheld = (by: string, reason: string) => `'request' is not available here — ${by} withholds it: ${reason}`;
    expect(findings(await analysis("called/open/telo.yaml"))).toEqual(
      [
        // Beneath a plain `base:` kind in a body, and in the instance `shown`
        // and the frame, a guarded read is accepted.
        `CEL_NULLABLE_ACCESS resources[0].children[4].child.text: Telo.Definition/Placing: !cel: ${guard}`,
        ...[
          withheld("the inline Open.Sealed", "a sealed piece reads no root."),
          withheld("the inline Calls.Reasoned", "a once piece is drawn a single time."),
          withheld("the inline Calls.Quiet", "its 'inputType' takes no 'request', which Calls.Piece's does."),
        ].map((said, i) => `CEL_UNKNOWN_IDENTIFIER resources[0].children[${i + 1}].child.child.text: Telo.Definition/Placing: !cel: ${said}`),
        `CEL_UNKNOWN_IDENTIFIER child.child.text: Self.Later (Open.Later)/later: !cel: ${withheld("Self.Later (Open.Later)/later", "a later piece reads only what a browser does.")}`,
      ].sort(),
    );
  }, 120_000);

  it("reads a body's nested declarations where they are written, beside a choice they do not read", async () => {
    expect(findings(await analysis("called/nested.yaml"))).toEqual([
      "CEL_UNKNOWN_FIELD resources[1].children[1].text: Telo.Definition/Nesting: !cel: 'self.wrod' is not defined (available: word, kind, metadata)",
    ]);
  }, 120_000);

  it("reads an expression a body writes in another kind's field where that kind's body hands it on", async () => {
    expect(findings(await analysis("through/kinds/telo.yaml"))).toEqual([]);
    const at = (place: string, name: string, root: string, by: string, reason: string) =>
      `CEL_UNKNOWN_IDENTIFIER ${place}: Telo.Definition/${name}: !cel: '${root}' is not available here — ${by} withholds it: ${reason}`;
    const omitted = "its template's 'inputs:' hands the entry 'root' no 'request', which Calls.Row takes.";
    const drawn = "a drawn panel reads only its own roots.";
    const early = "'caption' is evaluated once, when the resource is created, and a root bound where it is placed has no value then.";
    const child = (i: number) => `resources[0].child.children[${i}]`;
    expect(findings(await analysis("through/telo.yaml"))).toEqual(
      [
        at("base.children[0].text", "Mapped", "request", "Calls.Omitting", omitted),
        at("resources[0].children[0].text", "Called", "request", "Calls.Omitting", omitted),
        at(`${child(0)}.sealed`, "Refused", "panel", "Acme.Fence/fence", PLACED),
        at(`${child(1)}.text`, "Refused", "panel", "the inline Acme.Fence", PLACED),
        at(`${child(2)}.child.text`, "Refused", "panel", "the inline Acme.Fence", PLACED),
        at(`${child(3)}.text`, "Refused", "panel", "the inline Acme.Label", early),
        at(`${child(4)}.columns[0].child.text`, "Refused", "row", "the inline Acme.Panel", drawn),
        at(`${child(4)}.columns[1].child.child.text`, "Refused", "row", "the inline Acme.Panel", drawn),
      ].sort(),
    );
  }, 120_000);

  it("reads what a consumer writes where a body moves the declaration it stands in, beside a choice or none", async () => {
    const omitted = "its template's 'inputs:' hands the entry 'root' no 'request', which Calls.Row takes.";
    const missing = "Acme.Page/misread: !cel: 'tasks.[*].titel' is not defined (available: id, done)";
    const unbound = `Acme.Page/misread: !cel: 'tosks' is not available here — Acme.Page/misread withholds it: ${PLACED}`;
    const fenced = `Acme.Page/fenced: !cel: 'tasks' is not available here — the inline Acme.Fence withholds it: ${PLACED}`;
    const called = `Calls.Page/called: !cel: 'request' is not available here — the Calls.Omitting entry 'root.children[0]' withholds it: ${omitted}`;
    for (const app of ["through/app.yaml", "through/choice.yaml"]) {
      const found = findings(await analysis(app)).map((each) => each.replace(/'\w+' is forwarded into .* as its own field — /, ""));
      expect(found).toEqual([
        `CEL_UNKNOWN_FIELD content.children[0].title: ${missing}`,
        `CEL_UNKNOWN_FIELD content.children[2].title: ${missing}`,
        // Written beneath an entry holding a reference alone.
        `CEL_UNKNOWN_IDENTIFIER children[0].child.text: ${called}`,
        `CEL_UNKNOWN_IDENTIFIER children[1].text: ${called}`,
        // One field handed on at two places, refused for the one leaving it out.
        `CEL_UNKNOWN_IDENTIFIER children[2].text: ${called}`,
        `CEL_UNKNOWN_IDENTIFIER content.children[0].text: ${fenced}`,
        `CEL_UNKNOWN_IDENTIFIER content.children[1].child.text: ${fenced}`,
        `CEL_UNKNOWN_IDENTIFIER content.children[1].title: ${unbound}`,
        `CEL_UNKNOWN_IDENTIFIER content.children[3].title: ${unbound}`,
      ]);
    }
  }, 120_000);

  it("leaves what a library wrote to the library's own check, and refuses what its consumer writes or places", async () => {
    for (const app of ["called/library.yaml", "called/library-chosen.yaml"]) {
      const found = findings(await analysis(app));
      expect(found.map((each) => each.split(":")[0])).toEqual([
        "CEL_TYPE_ERROR children[2].children[0].title",
        "CEL_UNKNOWN_IDENTIFIER children[0].child.text",
        "CEL_UNKNOWN_IDENTIFIER children[1].child",
      ]);
      expect(found.every((each) => each.includes(": Calls.Page/application: "))).toBe(true);
    }
  }, 120_000);

  it("holds what a choice of the body or the application leaves out where that choice does", async () => {
    const when = (await analysis("called/chosen.yaml"))
      .filter((d) => d.severity === 1)
      .map((d) => `${/(\w+): (?:'\w+' is forwarded|!cel)/.exec(d.message)![1]} ${(d.data as { path?: string }).path} ${/\(when (.*)\)$/.exec(d.message)?.[1] ?? "always"}`)
      .sort();
    expect(when).toEqual([
      "Calling resources[0].text self.open is true",
      "HandsOn resources[0].children[1].text self.open is false",
      "Reaching resources[2].text self.open is true",
      "page children[1].child.text always",
      "page children[2].child.text variables.framed is false",
      "page children[3].child.text variables.framed is false",
      "placed text variables.framed is true",
      "shared text variables.framed is false",
    ]);
  }, 120_000);

  /** Where `file` is refused: undecided, each place with the values of `flag`
   *  it is refused at, and with `flag` written as each of them. */
  const decidedBy = async (file: string) => {
    const place = (d: AnalysisDiagnostic) => {
      const { resource, path } = d.data as { resource?: { name?: string }; path?: string };
      return `${resource?.name} ${path}`;
    };
    const at: Record<string, string[]> = {};
    for (const d of (await analysis(file)).filter((each) => each.severity === 1)) {
      const when = /\(when variables\.flag is (true|false)\)$/.exec(d.message)?.[1];
      at[place(d)] = [...new Set([...(at[place(d)] ?? []), ...(when ? [when] : ["true", "false"])])].sort();
    }
    const written: Record<string, string[]> = {};
    for (const flag of ["true", "false"]) {
      const literal = readFileSync(join(FIXTURES, file), "utf8").replaceAll('!cel "variables.flag"', flag);
      const { manifests, moduleDocuments } = await loadGenerated(`../__fixtures__/context-inherited/${file}-${flag}.yaml`, literal);
      // The option the value leaves out is judged all the same, in no configuration.
      const taken = (each: AnalysisDiagnostic) => (each.data as { configurations?: unknown[] }).configurations?.length !== 0;
      const found = new StaticAnalyzer().analyze(manifests, { moduleDocuments }).filter((each) => each.severity === 1 && taken(each));
      written[flag] = [...new Set(found.map(place))].sort();
    }
    return { at, written };
  };

  it("reads what a library's body holds in each option of a choice its variable decides, where that option places it", async () => {
    // Fed by the library's own default, too.
    expect(findings(await analysis("decided/kinds/telo.yaml"))).toEqual([]);
    const { at, written } = await decidedBy("decided/telo.yaml");
    expect(at).toEqual({
      "called children[0].text": ["true"],
      "refused content.children[0].text": ["false", "true"],
      "refused content.children[1].text": ["false", "true"],
      "refused content.children[2].text": ["false"],
      "refused content.children[3].child.child.text": ["false", "true"],
      "refused content.children[4].child.text": ["true"],
    });
    for (const flag of ["true", "false"]) {
      expect(written[flag], flag).toEqual(Object.keys(at).filter((each) => at[each]!.includes(flag)));
    }
  }, 120_000);

  it("refuses a declaration for the configurations placing it alone, unless none does", async () => {
    const { at, written } = await decidedBy("decided/placed.yaml");
    expect([...written.true!, ...written.false!].filter((each) => /^(spared|doubled) /.test(each))).toEqual([]);
    expect(at).toEqual({
      "shared text": ["false", "true"],
      "small text": ["false"],
      "stray text": ["false", "true"],
    });
    // Named by the table giving the type refused, never by the one beside it.
    const shared = findings(await analysis("decided/placed.yaml")).filter((each) => each.includes("Acme.Label/shared"));
    expect(shared).toHaveLength(1);
    expect(shared[0]).toMatch(/\(as Acme\.Table\/numbered references it\)$/);
  }, 120_000);

  it("refuses `*` without its reason, off a context's additionalProperties and beside another typing", async () => {
    const at = (await analysis("invalid/telo.yaml"))
      .filter((d) => d.code === "CONTEXT_FROM_REFERRER_INVALID")
      .map((d) => (d.data as { path?: string }).path?.replace(".x-telo-context-from-referrer", ""))
      .sort();
    expect(at).toEqual([
      "schema.properties.bound.x-telo-context.properties.row",
      "schema.properties.bound.x-telo-context.properties.task.additionalProperties",
      "schema.properties.named.x-telo-context.additionalProperties",
      "schema.properties.plain.additionalProperties",
      "schema.properties.twice.x-telo-context.additionalProperties",
      "schema.x-telo-context.additionalProperties",
    ]);
  }, 120_000);
});
