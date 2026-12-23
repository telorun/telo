import * as path from "path";
import { pathToFileURL } from "url";
import { describe, expect, it } from "vitest";
import { holdAt, probe, running } from "./reconciled-app.js";

/**
 * An edit inside a library: what it replaces there, in every instance of the
 * library, and in the modules importing it.
 */
const WORDS = (extra = "", document = "") => `kind: Telo.Library
metadata: { name: Words }
imports: { Acme: ../acme }
exports: { resources: [greet, other, store] }
${document}---
kind: Acme.Greeter
metadata: { name: greet }
text: Hello
---
kind: Acme.Greeter
metadata: { name: other }
text: Other
---
kind: Acme.Store
metadata: { name: store }
file: rows
${extra}`;
const imported = (alias: string, source: string, rest = "") => `---\nkind: Telo.Import\nmetadata: { name: ${alias} }\nsource: ${source}\n${rest}`;
const greeter = (name: string, rest: string) => `---\nkind: Acme.Greeter\nmetadata: { name: ${name} }\n${rest}`;
const app = (...documents: string[]) => documents.join("").slice(4);

describe("a resource edited in a library", () => {
  it("is replaced alone, beneath what only dispatches it", async () => {
    const { editFile, kernel, invoke } = await running(
      app(imported("Lib", "./words"), greeter("asks", "text: asks\nnext: !ref Lib.greet\n")),
      "",
      { "words/telo.yaml": WORDS() },
    );
    await editFile("words/telo.yaml", ["text: Hello", "text: Hi"]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Acme.Greeter/Lib.greet"], removed: [] });
    expect(probe().log).toEqual(["+Hi", "-Hello"]);
    expect((await invoke("asks")).text).toBe("asks, Hi");
  }, 60_000);

  it("finishes what it serves in a kernel no watch run started, once it was reconciled", async () => {
    const { editFile, kernel, invoke } = await running(
      app(imported("Lib", "./words"), greeter("asks", "text: asks\nnext: !ref Lib.greet\n")),
      "",
      { "words/telo.yaml": WORDS().replace("text: Hello", "text: Hello\nwaits: greet") },
      { watchGeneration: undefined },
    );
    await kernel.reconcile();
    const gate = holdAt("greet");
    const inFlight = invoke("asks");
    await gate.arrived;
    await editFile("words/telo.yaml", ["text: Hello\nwaits: greet", "text: Hi"]);
    await kernel.reconcile();
    expect(probe().log).toEqual(["+Hi"]);
    gate.open();
    expect((await inFlight).text).toBe("asks, Hello");
    await expect.poll(() => probe().log).toEqual(["+Hi", "-Hello"]);
  }, 60_000);

  it("is replaced with the importer's resources bound to it", async () => {
    const { editFile, kernel, invoke } = await running(
      app(imported("Lib", "./words"), greeter("reads", "text: Read\nstore: !ref Lib.store\n"), greeter("alone", "text: Alone\n")),
      "",
      { "words/telo.yaml": WORDS() },
    );
    await editFile("words/telo.yaml", ["file: rows", "file: lines"]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Acme.Greeter/reads", "Acme.Store/Lib.store"], removed: [] });
    expect(probe().log).toEqual(["-Read", "-rows", "+lines", "+Read"]);
    expect((await invoke("reads")).text).toBe("Read from lines");
  }, 60_000);

  it("is replaced with what is bound to it in a library importing its own, and in the modules beyond", async () => {
    const { editFile, kernel, invoke } = await running(
      app(imported("Outer", "./outer"), greeter("asks", "text: asks\nnext: !ref Outer.reads\n"), greeter("built", 'text: !cel "Outer.shout(\'a\')"\n')),
      "",
      {
        "words/telo.yaml": WORDS(`---
kind: Telo.Function
metadata: { name: loud }
params: [{ name: w, schema: { type: string } }]
returns: { schema: { type: string } }
body: !cel "w + '!'"
`).replace("[greet, other, store]", "[greet, other, store, loud]"),
        "outer/telo.yaml": `kind: Telo.Library
metadata: { name: Outer }
imports: { Acme: ../acme, Inner: ../words }
exports: { resources: [reads, shout] }
${greeter("reads", "text: Read\nstore: !ref Inner.store\n")}${greeter("alone", "text: Alone\nnext: !ref Inner.greet\n")}---
kind: Telo.Function
metadata: { name: shout }
params: [{ name: w, schema: { type: string } }]
returns: { schema: { type: string } }
body: !cel "Inner.loud(w) + '!'"
`,
      },
    );
    await editFile("words/telo.yaml", ["file: rows", "file: lines"]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Acme.Greeter/Outer.reads", "Acme.Store/Outer.Inner.store"], removed: [] });
    expect((await invoke("asks")).text).toBe("asks, Read from lines");
    await editFile("words/telo.yaml", ["w + '!'", "w + '?'"]);
    expect(await kernel.reconcile()).toEqual({
      reinitialized: ["Acme.Greeter/built", "Telo.Function/Outer.Inner.loud", "Telo.Function/Outer.shout"],
      removed: [],
    });
    expect((await invoke("built")).text).toBe("a?!");
  }, 60_000);

  it("is replaced in every isolated instance of its library, one re-exported through another included", async () => {
    const { editFile, kernel, invoke } = await running(
      app(
        imported("One", "./words"),
        imported("Two", "./words"),
        imported("Outer", "./outer"),
        greeter("asks", "text: asks\nnext: !ref Outer.greet\n"),
      ),
      "",
      {
        "words/telo.yaml": WORDS(),
        "outer/telo.yaml": "kind: Telo.Library\nmetadata: { name: Outer }\nimports: { Inner: ../words }\nexports: { resources: [Inner.greet] }\n",
      },
    );
    await editFile("words/telo.yaml", ["text: Hello", "text: Hi"]);
    expect(await kernel.reconcile()).toEqual({
      reinitialized: ["Acme.Greeter/One.greet", "Acme.Greeter/Outer.Inner.greet", "Acme.Greeter/Two.greet"],
      removed: [],
    });
    expect((await invoke("asks")).text).toBe("asks, Hi");
  }, 60_000);

  it("is replaced once in a shared library, named by the first import reaching it", async () => {
    const { editFile, kernel, invoke } = await running(
      app(
        imported("Outer", "./outer"),
        imported("One", "./words"),
        imported("Two", "./words"),
        greeter("asks", "text: asks\nnext: !ref Two.greet\n"),
      ),
      "",
      {
        "words/telo.yaml": WORDS("", "lifecycle: shared\n"),
        "outer/telo.yaml": "kind: Telo.Library\nmetadata: { name: Outer }\nimports: { Inner: ../words }\n",
      },
    );
    await editFile("words/telo.yaml", ["text: Hello", "text: Hi"]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Acme.Greeter/One.greet"], removed: [] });
    expect(probe().log).toEqual(["+Hi", "-Hello"]);
    expect((await invoke("asks")).text).toBe("asks, Hi");
  }, 60_000);

  it.each([
    ["a function it calls", 'text: !cel "Lib.loud(\'a\')"', "body: !cel \"w + '!'\"", "body: !cel \"w + '?'\"", "Telo.Function/Lib.loud", ["a!", "a?"]],
    ["a value it reads", 'text: !cel "resources.Lib.texts.lang"', "lang: en", "lang: pl", "Telo.TextTranslations/Lib.texts", ["en", "pl"]],
    ["every value it reads at once", 'text: !cel "resources.Lib.map(k, k == \'texts\' ? resources.Lib[k].lang : \'\').join()"', "lang: en", "lang: pl", "Telo.TextTranslations/Lib.texts", ["en", "pl"]],
  ])("takes in a resource of the importer built from %s", async (_, text, from, to, name, answers) => {
    const { editFile, kernel, invoke } = await running(app(imported("Lib", "./words"), greeter("built", `${text}\n`)), "", {
      "words/telo.yaml": WORDS(`---
kind: Telo.Function
metadata: { name: loud }
params: [{ name: w, schema: { type: string } }]
returns: { schema: { type: string } }
body: !cel "w + '!'"
---
kind: Telo.TextTranslations
metadata: { name: texts }
lang: en
texts: []
`).replace("[greet, other, store]", "[greet, other, store, loud, texts]"),
    });
    expect((await invoke("built")).text).toBe(answers[0]);
    await editFile("words/telo.yaml", [from, to]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Acme.Greeter/built", name], removed: [] });
    expect((await invoke("built")).text).toBe(answers[1]);
  }, 60_000);

  it("replaces the resource whose scope imports its library", async () => {
    const { editFile, kernel } = await running(
      app(`---
kind: Telo.Sequence
metadata: { name: job }
with: [{ kind: Telo.Import, metadata: { name: Own }, source: ./words }]
steps: [{ name: greeted, invoke: !ref Own.greet }]
outputs: { text: !cel "steps.greeted.result.text" }
`),
      "",
      { "words/telo.yaml": WORDS() },
    );
    await editFile("words/telo.yaml", ["text: Hello", "text: Hi"]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Telo.Sequence/job"], removed: [] });
    expect(await kernel.invoke("Telo.Sequence.job", {})).toEqual({ text: "Hi" });
  }, 60_000);

  it("comes and goes without its import", async () => {
    const { editFile, kernel } = await running(app(imported("Lib", "./words")), "", { "words/telo.yaml": WORDS() });
    await editFile("words/telo.yaml", ["name: store }\nfile: rows", "name: rows }\nfile: rows"], ["other, store]", "other]"]);
    // The document exports another set of names, so the import is another.
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Telo.Import/Lib"], removed: [] });
    await editFile("words/telo.yaml", ["---\nkind: Acme.Store\nmetadata: { name: rows }\nfile: rows\n", greeter("late", "text: Late\n")]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Acme.Greeter/Lib.late"], removed: ["Acme.Store/Lib.rows"] });
  }, 60_000);

  it("changes nothing anywhere when it does not come up in one of them", async () => {
    const { editFile, kernel, edit, invoke } = await running(
      app(
        imported("One", "./words", 'variables: { word: "one" }\n'),
        imported("Two", "./words", 'variables: { word: "two" }\n'),
        greeter("asks", "text: asks\nnext: !ref One.greet\n"),
      ),
      "",
      { "words/telo.yaml": WORDS("", "variables: { word: { type: string } }\n") },
    );
    await editFile("words/telo.yaml", ["text: Hello", "text: Hi\nfails: !cel \"variables.word == 'two'\""]);
    await edit(["text: asks", "text: asked"]);
    await expect(kernel.reconcile()).rejects.toMatchObject({ code: "ERR_RESOURCE_INITIALIZATION_FAILED" });
    expect((await invoke("asks")).text).toBe("asks, Hello");
    await editFile("words/telo.yaml", ["\nfails: !cel \"variables.word == 'two'\"", ""]);
    expect((await kernel.reconcile()).reinitialized).toEqual(["Acme.Greeter/One.greet", "Acme.Greeter/Two.greet", "Acme.Greeter/asks"]);
    expect((await invoke("asks")).text).toBe("asked, Hi");
  }, 60_000);
});

it.each([
  ["that does not come up", "ERR_RESOURCE_INITIALIZATION_FAILED", ["text: Hello", "text: Hello\nfails: true"], "greet"],
  ["its kind refuses", "ERR_RESOURCE_INITIALIZATION_FAILED", ["text: Hello", "txet: Hello"], "greet"],
  ["that does not come up again where it stood", "ERR_RECONCILE_FAILED", ["file: rows", "file: rows\nfails: true"], "store"],
  ["whose name nothing of the application has", "ERR_RESOURCE_INITIALIZATION_FAILED", ["text: Other", "text: Other\nfails: true"], "other"],
] as const)("tells a resource of a library %s where the library writes it", async (_, code, edit, name) => {
  const { editFile, kernel, file } = await running(
    app(greeter("greet", "text: Mine\n"), "---\nkind: Acme.Store\nmetadata: { name: store }\nfile: mine\n"),
    "",
    { "words/telo.yaml": WORDS() },
    {},
    "{ Acme: ./acme, Lib: ./words }",
  );
  await editFile("words/telo.yaml", edit);
  const failure = kernel.reconcileFailure(await kernel.reconcile().catch((error: unknown) => error));
  // From the `kind:` of the resource, its line counted from one.
  const line = WORDS().split("\n").indexOf(`metadata: { name: ${name} }`);
  expect(failure).toMatchObject({
    code,
    diagnostics: [{ location: { source: pathToFileURL(path.join(path.dirname(file), "words/telo.yaml")).href, line, column: 1 } }],
  });
}, 60_000);

describe("an import", () => {
  it.each([
    ["the document of its library", async ({ editFile }: Edits) => editFile("words/telo.yaml", ["word: { type: string }", "word: { type: string, minLength: 1 }"])],
    ["an import of its library", async ({ editFile }: Edits) => editFile("words/telo.yaml", ["Acme: ../acme }", "Acme: ../acme, More: ../more }"])],
    ["what it supplies", async ({ edit }: Edits) => edit(["word: one", "word: two"])],
    ["the library it names", async ({ edit }: Edits) => edit(["source: ./words", "source: ./copy"])],
  ])("is replaced whole once an edit changes %s", async (_, change) => {
    const files = WORDS("", "variables: { word: { type: string } }\n");
    const started = await running(
      app(
        imported("Lib", "./words", "variables: { word: one }\n"),
        greeter("asks", "text: asks\nnext: !ref Lib.greet\n"),
        greeter("reads", "text: Read\nstore: !ref Lib.store\n"),
        greeter("alone", "text: Alone\n"),
      ),
      "",
      { "words/telo.yaml": files, "copy/telo.yaml": files, "more/telo.yaml": "kind: Telo.Library\nmetadata: { name: More }\n" },
    );
    await change(started);
    expect(await started.kernel.reconcile()).toEqual({ reinitialized: ["Acme.Greeter/reads", "Telo.Import/Lib"], removed: [] });
    expect([...probe().log].sort()).toEqual(["+Hello", "+Other", "+Read", "+rows", "-Hello", "-Other", "-Read", "-rows"]);
    expect([(await started.invoke("asks")).text, (await started.invoke("reads")).text]).toEqual(["asks, Hello", "Read from rows"]);
  }, 60_000);

  it("comes and goes", async () => {
    const { edit, kernel, invoke } = await running(app(greeter("asks", "text: asks\n")), "", { "words/telo.yaml": WORDS() });
    await edit(["text: asks\n", `text: asks\nnext: !ref Lib.greet\n${imported("Lib", "./words")}`]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Acme.Greeter/asks", "Telo.Import/Lib"], removed: [] });
    expect((await invoke("asks")).text).toBe("asks, Hello");
    probe().log.length = 0;
    await edit([`next: !ref Lib.greet\n${imported("Lib", "./words")}`, ""]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Acme.Greeter/asks"], removed: ["Telo.Import/Lib"] });
    expect([...probe().log].sort()).toEqual(["+asks", "-Hello", "-Other", "-asks", "-rows"]);
  }, 60_000);

  it("comes and goes without what the library's other imports made of its functions", async () => {
    const { edit, kernel } = await running(app(imported("One", "./shouts"), imported("Two", "./shouts")), "", {
      "shouts/telo.yaml": `kind: Telo.Library
metadata: { name: Shouts }
imports: { Acme: ../acme }
exports: { resources: [loud, shouts] }
---
kind: Telo.Function
metadata: { name: loud }
params: [{ name: w, schema: { type: string } }]
returns: { schema: { type: string } }
body: !cel "w + '!'"
${greeter("shouts", "text: !cel \"Self.loud('a')\"\n")}`,
    });
    const last = "metadata: { name: Two }\nsource: ./shouts\n";
    await edit([last, `${last}${imported("More", "./shouts")}`]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Telo.Import/More"], removed: [] });
    await edit([imported("One", "./shouts").slice(4), ""], ["---\n---\n", "---\n"]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: [], removed: ["Telo.Import/One"] });
  }, 60_000);

  const STORED = `kind: Telo.Library
metadata: { name: Stored }
imports: { Acme: ../acme, Paces: ../paces }
resources: { store: { kind: Acme.Store } }
needs: { pace: { kind: Paces.Pace, optional: true } }
exports: { resources: [reads] }
${greeter("reads", "text: Read\nstore: !ref store\n")}`;
  const PACES = "kind: Telo.Library\nmetadata: { name: Paces }\nexports: { kinds: [Pace] }\n---\n" +
    "kind: Telo.NeedType\nmetadata: { name: Pace }\nfields: { perMinute: { type: integer, description: Beats a minute. } }\n";
  const NESTED = `kind: Telo.Library
metadata: { name: Nested }
imports: { Acme: ../acme, Lib: { source: ../stored, resources: { store: !ref own } } }
exports: { resources: [hello] }
---
kind: Acme.Store
metadata: { name: own }
file: first
${greeter("hello", "text: hello\n")}`;
  const files = { "stored/telo.yaml": STORED, "paces/telo.yaml": PACES, "nested/telo.yaml": NESTED };
  const HELD = "---\nkind: Acme.Store\nmetadata: { name: rows }\nfile: first\n---\nkind: Paces.Pace\nmetadata: { name: pace }\nfields: { perMinute: 1 }\n";
  const beating = "---\nkind: Telo.TextTranslations\nmetadata: { name: texts }\nlang: en\ntexts: []\n";

  it.each([
    ["an instance", "resources: { store: !ref rows }", "file: first", "file: second", "Acme.Store/rows"],
    ["a need whole", "resources: { store: !ref rows }, needs: { pace: !ref pace }", "perMinute: 1", "perMinute: 2", "Paces.Pace/pace"],
    ["a field of a need", 'resources: { store: !ref rows }, needs: { pace: { perMinute: !cel "resources.texts.lang.size()" } }', "lang: en", "lang: pol", "Telo.TextTranslations/texts"],
  ])("is replaced once an edit changes %s it hands its library, and nothing more of the importer", async (_, supplied, from, to, name) => {
    const beside = [HELD, beating, greeter("asks", "text: asks\nnext: !ref Lib.reads\n")];
    for (const started of [
      await running(app(...beside), "", files, {}, `{ Acme: ./acme, Paces: ./paces, Lib: { source: ./stored, ${supplied} } }`),
      await running(app(...beside, imported("Lib", "./stored", `${supplied.replace(", needs", "\nneeds")}\n`)), "", files, {}, "{ Acme: ./acme, Paces: ./paces }"),
    ]) {
      await started.edit([from, to]);
      expect(await started.kernel.reconcile()).toEqual({ reinitialized: [name, "Telo.Import/Lib"].sort(), removed: [] });
      expect((await started.invoke("asks")).text).toBe(`asks, Read from ${to.startsWith("file") ? "second" : "first"}`);
    }
  }, 60_000);

  it("of a library is replaced with the instance the library hands on, and nothing more of it", async () => {
    const { editFile, kernel } = await running(app(greeter("asks", "text: asks\nnext: !ref Nest.hello\n")), "", files, {}, "{ Acme: ./acme, Nest: ./nested }");
    await editFile("nested/telo.yaml", ["file: first", "file: second"]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Acme.Store/Nest.own", "Telo.Import/Nest.Lib"], removed: [] });
  }, 60_000);

  it("newly written of a library that does not load is refused until its file is right", async () => {
    const { edit, editFile, kernel, invoke } = await running(app(greeter("asks", "text: asks\n")), "", {
      "words/telo.yaml": WORDS().replace("kind: Acme.Greeter\n", "kind: Acme.Greter\n"),
    });
    await edit(["text: asks\n", `text: asks\nnext: !ref Lib.greet\n${imported("Lib", "./words")}`]);
    await expect(kernel.reconcile()).rejects.toThrow("Acme.Greter");
    // What a watching host asks after each cycle reads the refused files again.
    await kernel.applicationFiles();
    await editFile("words/telo.yaml", ["Acme.Greter", "Acme.Greeter"]);
    expect((await kernel.reconcile()).reinitialized).toEqual(["Acme.Greeter/asks", "Telo.Import/Lib"]);
    expect((await invoke("asks")).text).toBe("asks, Hello");
  }, 60_000);
});

it("ends a shared library its last import leaves only with the run of a scope that opened it", async () => {
  const run = `---
kind: Telo.Sequence
metadata: { name: job }
with: [{ kind: Telo.Import, metadata: { name: Own }, source: ./words }]
steps:
  - { name: waiting, invoke: !ref Own.other }
  - { name: after, invoke: !ref Own.greet }
outputs: { text: !cel "steps.after.result.text" }
`;
  const lib = imported("Lib", "./words");
  const { edit, kernel } = await running(app(lib, run), "", {
    "words/telo.yaml": WORDS("", "lifecycle: shared\n").replace("text: Other", "text: Other\nwaits: other"),
  });
  const gate = holdAt("other");
  const open = kernel.invoke("Telo.Sequence.job", {});
  await gate.arrived;
  await edit([lib.slice(4), ""]);
  expect(await kernel.reconcile()).toEqual({ reinitialized: [], removed: ["Telo.Import/Lib"] });
  expect(probe().log).toEqual([]);
  gate.open();
  expect(await open).toEqual({ text: "Hello" });
  expect([...probe().log].sort()).toEqual(["-Hello", "-Other", "-rows"]);
  // The next run makes it again.
  expect(await kernel.invoke("Telo.Sequence.job", {})).toEqual({ text: "Hello" });
}, 60_000);

type Edits = Pick<Awaited<ReturnType<typeof running>>, "edit" | "editFile">;
