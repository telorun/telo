import * as fs from "fs/promises";
import * as path from "path";
import { describe, expect, it } from "vitest";
import { probe, request, freePort, running } from "./reconciled-app.js";

/**
 * An edit to what a kind is — its document, one it extends, its template body or
 * its controller's source: every instance running through it is replaced, and
 * nothing else.
 */
const speaker = (answer: string) => `
export const Speaker = {
  create: ({ text }: { text: string }, ctx: any) => ({
    init: () =>
      ctx.effect("open", async () => {
        (globalThis as any).__acme.log.push("+" + text);
        return { result: undefined, inverse: () => (globalThis as any).__acme.log.push("-" + text) };
      }),
    invoke: async () => ({ text: ${answer} }),
  }),
};
`;
const SPEAKER = `---
kind: Telo.Definition
metadata: { name: Speaker }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./speaker.mjs&local_path=./speaker.ts#Speaker"]
schema:
  type: object
  additionalProperties: false
  required: [text]
  properties: { text: { type: string } }
`;
const SOURCE = { "speaker.ts": speaker("text") };
const of = (kind: string, name: string, rest = "") => `---\nkind: ${kind}\nmetadata: { name: ${name} }\n${rest}`;
const says = (name: string) => of("Self.Speaker", name, `text: ${name}\n`);
const app = (...documents: string[]) => documents.join("").slice(4);

describe("a kind the application declares", () => {
  it("is registered again with its document, its instances with it and nothing else", async () => {
    const port = await freePort();
    const { reconcile, kernel, instance } = await running(
      app(SPEAKER, says("one"), says("two"), of("Acme.Beacon", "web", `label: web\nport: ${port}\n`)),
      "targets: [!ref web]\n",
      SOURCE,
    );
    const web = instance("web");
    expect(await reconcile(["required: [text]", "required: []"])).toEqual({
      reinitialized: ["Self.Speaker/one", "Self.Speaker/two", "Telo.Definition/Speaker"],
      removed: [],
    });
    expect(await kernel.invoke("Self.Speaker.one", {})).toEqual({ text: "one" });
    expect([probe().log.filter((line) => line.includes("web")), instance("web") === web, (await request(port, "/")).body]).toEqual([[], true, "web"]);
  }, 60_000);

  it("runs the controller its edited source holds, and refuses one that does not load", async () => {
    const { editFile, kernel, reconcile } = await running(app(SPEAKER, says("one"), of("Acme.Greeter", "other", "text: Other\n")), "", SOURCE);
    await editFile("speaker.ts", ["{ text: text }", "{ text: text.toUpperCase() }"]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Self.Speaker/one", "Telo.Definition/Speaker"], removed: [] });
    expect(await kernel.invoke("Self.Speaker.one", {})).toEqual({ text: "ONE" });

    await editFile("speaker.ts", ["text.toUpperCase()", "text.toUpperCase("]);
    probe().log.length = 0;
    await expect(reconcile(["text: Other", "text: Another"])).rejects.toMatchObject({ code: "ERR_CONTROLLER_BUILD_FAILED" });
    expect([probe().log, await kernel.invoke("Self.Speaker.one", {})]).toEqual([[], { text: "ONE" }]);

    await editFile("speaker.ts", ["text.toUpperCase(", "text + text"]);
    expect((await kernel.reconcile()).reinitialized).toEqual(["Acme.Greeter/other", "Self.Speaker/one", "Telo.Definition/Speaker"]);
    expect(await kernel.invoke("Self.Speaker.one", {})).toEqual({ text: "oneone" });
  }, 60_000);

  it("is kept where its source was saved without changing what it builds to", async () => {
    const { editFile, kernel, reconcile, instance } = await running(app(SPEAKER, says("one"), of("Acme.Greeter", "other", "text: Other\n")), "", SOURCE);
    const one = instance("one");
    const kept = { reinitialized: [], removed: [] };
    await editFile("speaker.ts", ["{ text: text }", "{ text: text }"]);
    expect(await kernel.reconcile()).toEqual(kept);
    // Put back as it was after an edit that was refused, whichever of the two was at fault.
    await editFile("speaker.ts", ["{ text: text }", "{ text: text( }"]);
    await expect(kernel.reconcile()).rejects.toMatchObject({ code: "ERR_CONTROLLER_BUILD_FAILED" });
    await editFile("speaker.ts", ["{ text: text( }", "{ text: text + text }"]);
    await expect(reconcile(["text: Other", "text: Other\nfails: true"])).rejects.toMatchObject({ code: "ERR_RESOURCE_INITIALIZATION_FAILED" });
    await editFile("speaker.ts", ["{ text: text + text }", "{ text: text }"]);
    expect(await reconcile(["\nfails: true", ""])).toEqual(kept);
    expect([instance("one") === one, await kernel.invoke("Self.Speaker.one", {})]).toEqual([true, { text: "one" }]);
  }, 60_000);

  it("goes on answering a failure with the message it declares once something else was edited", async () => {
    const { reconcile, kernel } = await running(
      app(
        "---\nkind: Telo.Definition\nmetadata: { name: Refusing }\nextends: Telo.Operation\n" +
          'controllers: ["pkg:telo/local/js?path=./refusing.mjs#Refusing"]\nschema: { type: object }\n' +
          "throws: { codes: { REFUSED: { description: Refused., displayMessage: Not today. } } }\n",
        of("Self.Refusing", "refuses"),
        of("Acme.Greeter", "other", "text: Other\n"),
      ),
      "",
      {
        "refusing.mjs":
          'import { InvokeError } from "@telorun/sdk";\n' +
          'export const Refusing = { create: () => ({ invoke: async () => { throw new InvokeError("REFUSED", "refused"); } }) };\n',
      },
    );
    expect((await reconcile(["text: Other", "text: Another"])).reinitialized).toEqual(["Acme.Greeter/other"]);
    await expect(kernel.invoke("Self.Refusing.refuses", {})).rejects.toMatchObject({ code: "REFUSED", displayMessage: { text: "Not today." } });
  }, 60_000);

  it("is registered again before a started instance of it is started again", async () => {
    const { reconcile, editFile, kernel } = await running(
      app(SPEAKER.replace("extends: Telo.Operation", "extends: Telo.Task"), says("one")),
      "targets: [!ref one]\n",
      { "speaker.ts": speaker("text").replace("invoke: async () => ({ text: text })", 'run: async () => void (globalThis as any).__acme.log.push("run " + text)') },
    );
    expect(await reconcile(["required: [text]", "required: []"])).toEqual({ reinitialized: ["Self.Speaker/one", "Telo.Definition/Speaker"], removed: [] });
    expect(probe().log).toEqual(["-one", "+one", "run one"]);
    await editFile("speaker.ts", ['"run "', '"ran "']);
    await kernel.reconcile();
    expect(probe().log.slice(3)).toEqual(["-one", "+one", "ran one"]);
  }, 60_000);

  it("runs the source as it stands for the first instance of it an edit adds", async () => {
    const { edit, editFile, kernel } = await running(app(SPEAKER), "", SOURCE);
    await editFile("speaker.ts", ["{ text: text }", "{ text: text.toUpperCase() }"]);
    await edit([SPEAKER.slice(4), `${SPEAKER.slice(4)}${says("one")}`]);
    expect((await kernel.reconcile()).reinitialized).toEqual(["Self.Speaker/one"]);
    expect(await kernel.invoke("Self.Speaker.one", {})).toEqual({ text: "ONE" });
  }, 60_000);

  it("comes and goes with its instances", async () => {
    const { edit, kernel } = await running(app(of("Acme.Greeter", "other", "text: Other\n")), "", SOURCE);
    await edit(["text: Other\n", `text: Other\n${SPEAKER}${says("one")}`]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Self.Speaker/one", "Telo.Definition/Speaker"], removed: [] });
    expect(await kernel.invoke("Self.Speaker.one", {})).toEqual({ text: "one" });
    await edit([`${SPEAKER}${says("one")}`, ""]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: [], removed: ["Self.Speaker/one", "Telo.Definition/Speaker"] });
  }, 60_000);

  it("stays registered as it was where the edit is refused", async () => {
    const { reconcile, kernel } = await running(app(SPEAKER, says("one"), of("Acme.Greeter", "other", "text: Other\n")), "", SOURCE);
    await expect(
      reconcile(["properties: { text: { type: string } }", "properties: { text: { type: string }, loud: { type: boolean } }"], ["text: Other", "text: Other\nfails: true"]),
    ).rejects.toMatchObject({ code: "ERR_RESOURCE_INITIALIZATION_FAILED" });
    expect(await kernel.invoke("Self.Speaker.one", {})).toEqual({ text: "one" });
    // Refused by the kind that runs, which holds no such field.
    await expect(
      reconcile(["properties: { text: { type: string }, loud: { type: boolean } }", "properties: { text: { type: string } }"], ["fails: true", "fails: false"], ["name: one }\n", "name: one }\nloud: true\n"]),
    ).rejects.toMatchObject({ code: "ERR_MANIFEST_VALIDATION_FAILED" });
    expect((await reconcile(["\nloud: true", ""])).reinitialized).toEqual(["Acme.Greeter/other"]);
  }, 60_000);
});

describe("an instance", () => {
  const ABSTRACT = `---
kind: Telo.Abstract
metadata: { name: Voice }
extends: Telo.Operation
outputType: { type: object, properties: { text: { type: string } } }
`;
  const CHILD = `---
kind: Telo.Definition
metadata: { name: Loud }
extends: Self.Speaker
base: { text: !cel "self.word + '!'" }
schema: { type: object, additionalProperties: false, properties: { word: { type: string } } }
`;
  const TEMPLATE = `---
kind: Telo.Definition
metadata: { name: Wrapped }
extends: Telo.Operation
schema: { type: object, additionalProperties: false, properties: { word: { type: string } } }
resources:
  - kind: Self.Loud
    metadata: { name: inner }
    word: !cel "self.word"
invoke: !ref inner
`;
  const app3 = app(ABSTRACT, SPEAKER.replace("extends: Telo.Operation", "extends: Self.Voice"), CHILD, TEMPLATE, says("said"), of("Self.Loud", "loud", "word: a\n"), of("Self.Wrapped", "wrapped", "word: b\n"));

  it.each([
    ["the abstract it implements", ["text: { type: string } } }", "text: { type: string, minLength: 0 } } }"], ["Self.Loud/loud", "Self.Speaker/said", "Self.Wrapped/wrapped", "Telo.Abstract/Voice", "Telo.Definition/Loud", "Telo.Definition/Speaker"]],
    ["the `base:` it is configured by", ["self.word + '!'", "self.word + '?'"], ["Self.Loud/loud", "Self.Wrapped/wrapped", "Telo.Definition/Loud"]],
    ["the body it is made of", ["name: inner }\n    word: !cel \"self.word\"", "name: inner }\n    word: !cel \"self.word + self.word\""], ["Self.Wrapped/wrapped", "Telo.Definition/Wrapped"]],
  ] as const)("is replaced once an edit changes %s", async (_, edit, names) => {
    const { reconcile, kernel } = await running(app3, "", SOURCE);
    expect(await kernel.invoke("Self.Wrapped.wrapped", {})).toEqual({ text: "b!" });
    expect(await reconcile(edit)).toEqual({ reinitialized: names, removed: [] });
    const [loud, wrapped] = [await kernel.invoke("Self.Loud.loud", {}), await kernel.invoke("Self.Wrapped.wrapped", {})];
    expect([loud, wrapped]).toEqual([{ text: edit[1].includes("'?'") ? "a?" : "a!" }, { text: edit[1].includes("'?'") ? "b?" : edit[1].includes("self.word + self.word") ? "bb!" : "b!" }]);
  }, 60_000);
});

describe("a kind a library declares", () => {
  const LIBRARY = `kind: Telo.Library
metadata: { name: Voices }
exports: { kinds: [Speaker], resources: [own] }
${SPEAKER}---
kind: Self.Speaker
metadata: { name: own }
text: own
`;
  const files = { "voices/telo.yaml": LIBRARY, "voices/speaker.ts": SOURCE["speaker.ts"] };
  const twice = "---\nkind: Telo.Import\nmetadata: { name: V }\nsource: ./voices\n---\nkind: Telo.Import\nmetadata: { name: W }\nsource: ./voices\n";

  it.each([
    ["its document", "voices/telo.yaml", ["required: [text]", "required: []"], "one"],
    ["its controller's source", "voices/speaker.ts", ["{ text: text }", "{ text: text.toUpperCase() }"], "ONE"],
  ] as const)("is replaced with its instances in every module once an edit changes %s", async (_, file, edit, answer) => {
    const { editFile, kernel, instance } = await running(app(twice, of("V.Speaker", "one", "text: one\n"), of("W.Speaker", "two", "text: two\n"), of("Acme.Greeter", "other", "text: Other\n")), "", files);
    const other = instance("other");
    await editFile(file, edit);
    expect(await kernel.reconcile()).toEqual({
      reinitialized: ["Self.Speaker/V.own", "Self.Speaker/W.own", "Telo.Definition/V.Speaker", "V.Speaker/one", "W.Speaker/two"],
      removed: [],
    });
    expect([await kernel.invoke("V.Speaker.one", {}), instance("other") === other]).toEqual([{ text: answer }, true]);
  }, 60_000);

  it("stays registered when the import that registered it goes and another keeps the library", async () => {
    const { edit, editFile, kernel } = await running(app(twice, of("W.Speaker", "two", "text: two\n")), "", files);
    await edit(["---\nkind: Telo.Import\nmetadata: { name: V }\nsource: ./voices\n", ""]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: [], removed: ["Telo.Import/V"] });
    expect(await kernel.invoke("W.Speaker.two", {})).toEqual({ text: "two" });
    await editFile("voices/speaker.ts", ["{ text: text }", "{ text: text.toUpperCase() }"]);
    expect((await kernel.reconcile()).reinitialized).toEqual(["Self.Speaker/W.own", "Telo.Definition/W.Speaker", "W.Speaker/two"]);
    expect(await kernel.invoke("W.Speaker.two", {})).toEqual({ text: "TWO" });
  }, 60_000);
});

describe("a kind one instance of its library registered for the others", () => {
  const KIT = (role: string) => `kind: Telo.Library
metadata: { name: Kit }
exports: { kinds: [Speaker, Loud], resources: [own, loud] }
${SPEAKER.replace("Telo.Operation", role)}---
kind: Telo.Definition
metadata: { name: Loud }
extends: Self.Speaker
base: { text: !cel "self.word + '!'" }
schema: { type: object, additionalProperties: false, properties: { word: { type: string } } }
---
kind: Self.Speaker
metadata: { name: own }
text: own
---
kind: Self.Loud
metadata: { name: loud }
word: loud
`;
  const files = (role = "Telo.Operation") => ({ "kit/telo.yaml": KIT(role), "kit/speaker.ts": SOURCE["speaker.ts"] });
  const EDITS = [
    ["kit/speaker.ts", ["{ text: text }", "{ text: text.toUpperCase() }"]],
    ["kit/telo.yaml", ["required: [text]", "required: []"]],
  ] as const;

  it.each([
    ["an operation", "Telo.Operation", "{ Zed: ./kit, Alpha: ./kit }", ["Alpha", "Zed"]],
    ["a provider", "Telo.Provider", "{ Zed: ./kit, Alpha: ./kit }", ["Alpha", "Zed"]],
    ["an operation one of whose instances another library holds", "Telo.Operation", "{ Outer: ./outer, Kit: ./kit }", ["Kit", "Outer.Kit"]],
  ])("is replaced in all of them, whichever order they are imported in: %s", async (_, role, imports, instances) => {
    const { editFile, kernel } = await running(app(of("Telo.Value", "alone", "value: 1\n")), "", {
      ...files(role),
      "outer/telo.yaml": "kind: Telo.Library\nmetadata: { name: Outer }\nimports: { Kit: ../kit }\nexports: { resources: [Kit.own] }\n",
    }, {}, imports);
    for (const [file, edit] of EDITS) {
      await editFile(file, edit);
      expect((await kernel.reconcile()).reinitialized).toEqual(
        [
          ...instances.flatMap((at) => [`Self.Loud/${at}.loud`, `Self.Speaker/${at}.own`]),
          `Telo.Definition/${instances[0]}.Loud`,
          `Telo.Definition/${instances[0]}.Speaker`,
        ].sort(),
      );
    }
  }, 60_000);

  it("passes to the instances that stay as the ones that registered it go and come", async () => {
    const imported = (alias: string) => `---\nkind: Telo.Import\nmetadata: { name: ${alias} }\nsource: ./kit\n`;
    const { edit, editFile, kernel } = await running(app(imported("First"), imported("Later"), of("Telo.Value", "alone", "value: 1\n")), "", files());
    const replaced = async (names: string[], ...edits: (readonly [string, string])[]) => {
      if (edits.length > 0) await editFile("kit/telo.yaml", ...edits);
      expect((await kernel.reconcile()).reinitialized).toEqual(names);
    };
    // The one that registered both goes, and what stays registers the one edited.
    await edit([imported("First"), ""]);
    await replaced([]);
    await replaced(["Self.Loud/Later.loud", "Telo.Definition/Later.Loud"], ["+ '!'", "+ '?'"]);
    // A new one registers the other, so each needs a kind the other registers.
    await edit(["value: 1\n", `value: 1\n${imported("Added")}`]);
    await replaced(["Telo.Import/Added"]);
    const all = ["Self.Loud/Added.loud", "Self.Loud/Later.loud", "Self.Speaker/Added.own", "Self.Speaker/Later.own", "Telo.Definition/Added.Loud", "Telo.Definition/Added.Speaker"];
    await replaced(all, ["+ '?'", "+ '.'"], ["required: [text]", "required: []"]);
    // Restarted in place, both imports register again.
    await replaced(["Telo.Import/Added", "Telo.Import/Later"], ["metadata: { name: Kit }", "metadata: { name: Kit }\nvariables: { more: { type: string, default: a } }"]);
    await editFile("kit/speaker.ts", ["{ text: text }", "{ text: text.toUpperCase() }"]);
    await replaced(all);
  }, 60_000);
});

describe("a resource whose kind's body reads its own library", () => {
  const kind = (name: string, body: string) =>
    `---\nkind: Telo.Definition\nmetadata: { name: ${name} }\nschema: { type: object, additionalProperties: false, properties: { word: { type: string } } }\n${body}`;
  const wrapping = (entry: string, text: string) =>
    `extends: Telo.Operation\nresources:\n  - kind: ${entry}\n    metadata: { name: inner }\n    ${text}\ninvoke: !ref inner\n`;
  const LIBRARY = `kind: Telo.Library
metadata: { name: Kinds }
imports: { Acme: ../acme }
variables: { mark: { type: string, default: "." } }
exports: { kinds: [Calling, Mapped, Nesting, Reading] }
---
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
${kind("Calling", wrapping("Acme.Greeter", 'text: !cel "Self.loud(self.word)"'))}${kind("Mapped", 'extends: Acme.Greeter\nbase: { text: !cel "Self.loud(self.word)" }\n')}${kind("Nesting", wrapping("Self.Calling", 'word: !cel "self.word"'))}${kind("Reading", wrapping("Acme.Greeter", 'text: !cel "resources.texts.lang + variables.mark"'))}`;

  it.each([
    ["a function", ["w + '!'", "w + '?'"], ["K.Calling/calling", "K.Mapped/mapped", "K.Nesting/nesting", "Telo.Function/K.loud"], ["a?", "a?", "a?", "en."]],
    ["a reading", ["lang: en", "lang: pl"], ["K.Reading/reading", "Telo.TextTranslations/K.texts"], ["a!", "a!", "a!", "pl."]],
    ["a variable", ['default: "."', 'default: ","'], ["K.Calling/calling", "K.Mapped/mapped", "K.Nesting/nesting", "K.Reading/reading", "Telo.Import/K"], ["a!", "a!", "a!", "en,"]],
  ] as const)("is replaced once an edit there changes %s it takes", async (_, edit, names, answers) => {
    const instances = ["calling", "mapped", "nesting", "reading"].map((name) => [`K.${name[0]!.toUpperCase()}${name.slice(1)}`, name] as const);
    const { editFile, kernel } = await running(
      app(of("Telo.Import", "K", "source: ./kinds\n"), ...instances.map(([kindName, name]) => of(kindName, name, "word: a\n"))),
      "",
      { "kinds/telo.yaml": LIBRARY },
    );
    await editFile("kinds/telo.yaml", edit);
    expect(await kernel.reconcile()).toEqual({ reinitialized: names, removed: [] });
    const said = await Promise.all(instances.map(([kindName, name]) => kernel.invoke<{ text: string }>(`${kindName}.${name}`, {})));
    expect(said.map(({ text }) => text)).toEqual(answers);
  }, 60_000);
});

it("replaces what was handed the fulfilment of a need type once the type changes", async () => {
  const { reconcile, invoke } = await running(
    app(
      "---\nkind: Telo.NeedType\nmetadata: { name: Address }\nfields: { host: { type: string } }\nrequired: [host]\n",
      of("Self.Address", "here", "fields: { host: acme.example }\n"),
      of("Acme.Greeter", "tells", 'text: !cel "resources.here.host"\n'),
    ),
  );
  expect(await reconcile(["host: { type: string } }", "host: { type: string, minLength: 1 } }"])).toEqual({
    reinitialized: ["Acme.Greeter/tells", "Self.Address/here", "Telo.NeedType/Address"],
    removed: [],
  });
  expect((await invoke("tells")).text).toBe("acme.example");
}, 60_000);

it("replaces the resource that embedded a file once the file changes, alone", async () => {
  const { editFile, kernel, invoke } = await running(
    app(of("Acme.Greeter", "embeds", "text: !include-text ./word.txt\n"), of("Acme.Greeter", "other", "text: Other\n")),
    "",
    { "word.txt": "one" },
  );
  expect((await invoke("embeds")).text).toBe("one");
  await editFile("word.txt", ["one", "two"]);
  expect(await kernel.reconcile()).toEqual({ reinitialized: ["Acme.Greeter/embeds"], removed: [] });
  expect((await invoke("embeds")).text).toBe("two");
}, 60_000);

it("keeps the resource handed a directory linking back to itself until a file in it changes", async () => {
  const { editFile, kernel } = await running(
    app(of("Telo.Value", "assets", "value: { at: !module-path ./assets }\n")),
    "",
    { "assets/word.txt": "one", "assets/loop": { link: "." }, "assets/self": { link: "self" } },
  );
  expect(await kernel.reconcile()).toEqual({ reinitialized: [], removed: [] });
  await editFile("assets/word.txt", ["one", "two"]);
  expect(await kernel.reconcile()).toEqual({ reinitialized: ["Telo.Value/assets"], removed: [] });
}, 60_000);

it("keeps the resource handed a directory with a link to nothing until what the link leads to comes or goes", async () => {
  const { file, kernel } = await running(
    app(of("Telo.Value", "assets", "value: { at: !module-path ./assets }\n")),
    "",
    { "assets/word.txt": "one", "assets/link": { link: "../kept/there.txt" }, "kept/other.txt": "other" },
  );
  const target = path.join(path.dirname(file), "kept/there.txt");
  expect(await kernel.reconcile()).toEqual({ reinitialized: [], removed: [] });
  await fs.writeFile(target, "here");
  expect((await kernel.reconcile()).reinitialized).toEqual(["Telo.Value/assets"]);
  await fs.rm(target);
  // The host stamps a change with a clock coarser than the one read as the resource was handed the directory.
  const later = new Date(Date.now() + 1000);
  await fs.utimes(path.dirname(target), later, later);
  expect((await kernel.reconcile()).reinitialized).toEqual(["Telo.Value/assets"]);
}, 60_000);

describe("a named shape", () => {
  const SHAPE = (type: string) => `---
kind: Telo.JsonSchema
metadata: { name: Wait }
schema: { type: object, properties: { for: { ${type} } } }
`;
  const TEXT = "type: string";
  const DURATION = "x-telo-type: Telo.Duration";
  const WAITS = `---
kind: Telo.Definition
metadata: { name: Waiting }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./waiting.mjs#Waiting"]
schema: { type: object, properties: { wait: { $ref: "telo://Self/Wait" } } }
`;
  const SOURCE = { "waiting.mjs": "export const Waiting = { create: ({ wait }) => ({ invoke: async () => ({ text: typeof wait.for }) }) };\n" };

  it("changes each kind whose schema names it, with everything running through the kind", async () => {
    const { reconcile, kernel } = await running(
      app(
        SHAPE(TEXT),
        WAITS,
        of("Self.Waiting", "waits", "wait: { for: 5s }\n"),
        "---\nkind: Telo.Definition\nmetadata: { name: Wrapped }\nextends: Telo.Operation\nschema: { type: object }\n" +
          "resources: [{ kind: Self.Waiting, metadata: { name: inner }, wait: { for: 5s } }]\ninvoke: !ref inner\n",
        of("Self.Wrapped", "wraps"),
        of("Acme.Greeter", "other", "text: Other\n"),
      ),
      "",
      SOURCE,
    );
    const texts = async () => [await kernel.invoke("Self.Waiting.waits", {}), await kernel.invoke("Self.Wrapped.wraps", {})];
    expect(await texts()).toEqual([{ text: "string" }, { text: "string" }]);
    expect(await reconcile([TEXT, DURATION])).toEqual({
      reinitialized: ["Self.Waiting/waits", "Self.Wrapped/wraps", "Telo.Definition/Waiting", "Telo.JsonSchema/Wait"],
      removed: [],
    });
    expect(await texts()).toEqual([{ text: "object" }, { text: "object" }]);
  }, 60_000);

  const INPUT = (block: string) => `${block}: { wait: { type: object, env: WAIT, properties: { least: { $ref: "telo://Self/Wait" } } } }\n`;
  it.each(["variables", "secrets"])("changes the application whose %s name it", async (block) => {
    const { reconcile } = await running(app(SHAPE(TEXT)), INPUT(block), {}, { env: { WAIT: "{}" } });
    expect((await reconcile([TEXT, DURATION])).restartRequired).toBe("the application document is in the impact set");
  }, 60_000);

  it.each(["isolated", "shared"])("changes the imports of a library whose inputs name it, one that is %s", async (lifecycle) => {
    const { editFile, kernel } = await running(
      app(of("Telo.Import", "Lib", "source: ./lib\nvariables: { wait: { for: 5s } }\n"), of("Acme.Greeter", "other", "text: Other\n")),
      "",
      {
        "lib/telo.yaml":
          `kind: Telo.Library\nmetadata: { name: Waits }\nlifecycle: ${lifecycle}\nexports: { resources: [Wait] }\n` +
          `variables: { wait: { $ref: "telo://Self/Wait" } }\n${SHAPE(TEXT)}`,
      },
    );
    await editFile("lib/telo.yaml", [TEXT, `${TEXT}, minLength: 1`]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Telo.Import/Lib"], removed: [] });
  }, 60_000);
});
