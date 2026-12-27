import { describe, expect, it, vi } from "vitest";
import { probe, running } from "./reconciled-app.js";

/** What a kind's `base:` writes inline is a resource of each instance of the
 *  kind, created before the configuration holding it and gone after it. */
const LIBRARY = `kind: Telo.Library
metadata: { name: Voices }
exports: { kinds: [Duet] }
---
kind: Telo.Definition
metadata: { name: Voice }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./voices.mjs#Voice"]
schema: { type: object, additionalProperties: false, required: [text], properties: { text: { type: string } } }
---
kind: Telo.Definition
metadata: { name: Choir }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./voices.mjs#Choir"]
schema:
  type: object
  additionalProperties: false
  required: [text, voices]
  properties:
    text: { type: string }
    voices: { type: array, items: { x-telo-ref: { kind: Telo.Operation, use: call } } }
---
kind: Telo.Definition
metadata: { name: Duet }
extends: Self.Choir
schema: { type: object, additionalProperties: false, required: [word], properties: { word: { type: string } } }
base:
  text: !cel "self.word"
  voices:
    - { kind: Self.Voice, text: !cel "self.word + ' one'" }
    - { kind: Self.Choir, text: !cel "self.word + ' two'", voices: [{ kind: Self.Voice, text: three }] }
`;
const CONTROLLERS = `
const held = (text, ctx, invoke) => ({
  init: () => ctx.effect("open", async () => {
    globalThis.__acme.log.push("+" + text);
    if (text === "refused") throw new Error("no such voice");
    return { result: undefined, inverse: () => globalThis.__acme.log.push("-" + text) };
  }),
  invoke,
});
export const Voice = { create: ({ text }, ctx) => held(text, ctx, async () => ({ text })) };
export const Choir = {
  create: ({ text, voices }, ctx) => held(text, ctx, async () => ({ text, voices: await Promise.all(voices.map((each, i) => ctx.resolveRef(each, (v) => typeof v?.invoke === "function", "voice " + i, "Voice").invoke({}))) })),
};
`;
const duet = (name: string, word: string) => `---\nkind: V.Duet\nmetadata: { name: ${name} }\nword: ${word}\n`;
const booted = (...words: string[]) =>
  running(words.map((word) => duet(word, word)).join("").slice(4), "", { "voices/telo.yaml": LIBRARY, "voices/voices.mjs": CONTROLLERS }, {}, "{ V: ./voices, Acme: ./acme }");
const sung = (word: string, last = "three") => ({ text: word, voices: [{ text: `${word} one` }, { text: `${word} two`, voices: [{ text: last }] }] });

describe("a declaration a base: mapping writes", () => {
  it("is each instance's own, and is made and undone around it", async () => {
    const { kernel, edit, instance } = await booted("a", "b");
    expect([await kernel.invoke("V.Duet.a", {}), await kernel.invoke("V.Duet.b", {})]).toEqual([sung("a"), sung("b")]);
    const a = instance("a");
    await edit(["word: b", "word: c"]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["V.Duet/b"], removed: [] });
    // Replaced beside what ran, each voice before the choir singing it.
    await vi.waitFor(() => expect(probe().log).toEqual(["+c one", "+three", "+c two", "+c", "-b", "-b two", "-three", "-b one"]));
    expect([instance("a") === a, await kernel.invoke("V.Duet.b", {})]).toEqual([true, sung("c")]);
  }, 60_000);

  it("replaces every instance of the kind once an edit changes it", async () => {
    const { kernel, editFile } = await booted("a", "b");
    await editFile("voices/telo.yaml", ["text: three", "text: four"]);
    expect(await kernel.reconcile()).toEqual({ reinitialized: ["Telo.Definition/V.Duet", "V.Duet/a", "V.Duet/b"], removed: [] });
    expect([await kernel.invoke("V.Duet.a", {}), await kernel.invoke("V.Duet.b", {})]).toEqual([sung("a", "four"), sung("b", "four")]);
  }, 60_000);

  it("is undone where the resource it was made for fails", async () => {
    const { kernel, reconcile } = await booted("a");
    await expect(reconcile(["word: a", "word: refused"])).rejects.toMatchObject({ code: "ERR_RESOURCE_INITIALIZATION_FAILED" });
    const attempt = ["+refused one", "+three", "+refused two", "+refused", "-refused two", "-three", "-refused one"];
    expect([probe().log.slice(0, 7), probe().log.slice(-7)]).toEqual([attempt, attempt]);
    expect(await kernel.invoke("V.Duet.a", {})).toEqual(sung("a"));
  }, 60_000);
});

describe("two mappings of one chain writing under one name", () => {
  const leaf = (name: string) => `---
kind: Telo.Definition
metadata: { name: ${name} }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./asks.mjs#Leaf"]
schema: { type: object, additionalProperties: false }
`;
  const PARTS = `kind: Telo.Library
metadata: { name: Parts }
exports: { kinds: [Asker, Card, One, TakesOne, Two] }
${leaf("One")}${leaf("Two")}---
kind: Telo.Definition
metadata: { name: TakesOne }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./asks.mjs#Leaf"]
schema: { type: object, additionalProperties: false, required: [one], properties: { one: { x-telo-ref: { kind: Self.One, use: dependency } } } }
---
kind: Telo.Definition
metadata: { name: Asker }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./asks.mjs#Asker"]
schema:
  type: object
  additionalProperties: false
  required: [asks]
  properties:
    asks: { type: array, items: { type: string } }
    a: { x-telo-ref: { kind: Telo.Operation, use: call } }
    b: { x-telo-ref: { kind: Telo.Operation, use: call } }
---
kind: Telo.Definition
metadata: { name: Card }
extends: Self.Asker
schema: { type: object, additionalProperties: false, properties: { a: { x-telo-ref: { kind: Telo.Operation, use: call } } } }
base:
  asks: [/a/a, /b/a]
  a: !cel "self.a"
  b: { kind: Self.Asker, asks: [/a], a: { kind: Self.Two } }
`;
  // Each kind is named `Card`, so both mappings' declarations take one generated name.
  const SKIN = `kind: Telo.Library
metadata: { name: Skin }
imports: { Parts: ../parts }
exports: { kinds: [Card] }
---
kind: Telo.Definition
metadata: { name: Card }
extends: Parts.Card
schema: { type: object, additionalProperties: false }
base: { a: { kind: Parts.Asker, asks: [/a], a: { kind: Parts.One } } }
`;
  const ASKS = `
const called = (ctx, value) => ctx.resolveRef(value, (each) => typeof each?.invoke === "function", "part", "Part").invoke({});
export const Leaf = { create: () => ({ invoke: async () => null }) };
export const Asker = {
  create: ({ asks, a, b }, ctx) => ({
    invoke: async () => ({
      answers: await Promise.all(asks.map(async (pointer) => {
        const prepared = await ctx.prepareDeclaration("kind: Parts.TakesOne", { references: { "/one": pointer } });
        return [ctx.resolveContract(pointer).kind, prepared.diagnostics.some(({ code }) => code === "REFERENCE_KIND_MISMATCH") ? "refused where a One is taken" : "taken as a One"];
      })),
      ...(b ? { a: await called(ctx, a), b: await called(ctx, b) } : {}),
    }),
  }),
};
`;
  const one = ["Parts.One", "taken as a One"];
  const two = ["Parts.Two", "refused where a One is taken"];

  it.each([
    ["in two libraries", PARTS, SKIN],
    ["by an author's name", PARTS.replace("asks: [/a], a: {", "metadata: { name: part }, asks: [/a], a: {"), SKIN.replace("asks: [/a], a: {", "metadata: { name: part }, asks: [/a], a: {")],
  ])("are each answered as its own, asked by their holder and by themselves: %s", async (_, parts, skin) => {
    const { kernel } = await running("kind: Skin.Card\nmetadata: { name: card }\n", "", { "parts/telo.yaml": parts, "skin/telo.yaml": skin, "parts/asks.mjs": ASKS }, {}, "{ Skin: ./skin, Acme: ./acme }");
    expect(await kernel.invoke("Skin.Card.card", {})).toEqual({ answers: [one, two], a: { answers: [one] }, b: { answers: [two] } });
  }, 60_000);
});

describe("a body an instance of an imported kind holds", () => {
  const BODIES = `---
kind: Telo.Definition
metadata: { name: Solo }
extends: Telo.Operation
schema: { type: object, additionalProperties: false, required: [word], properties: { word: { type: string }, loud: { type: boolean, default: true } } }
resources:
  - kind: Self.Choir
    metadata: { name: choir }
    text: !cel "self.word"
    voices:
      - { kind: Self.Voice, text: !cel "self.word + ' one'" }
      - !if { if: !cel "self.loud", then: { kind: Self.Voice, text: !cel "self.word + ' chosen'" } }
invoke: !ref choir
`;
  it.each([
    ["what its base: writes inline", "Duet", ["-top", "-a", "-a two", "-three", "-a one"]],
    ["its template body, a chosen declaration included", "Solo", ["-top", "-a", "-a chosen", "-a one"]],
  ])("goes after it as the application stops: %s", async (_, kind, undone) => {
    const library = `${LIBRARY.replace("kinds: [Duet]", "kinds: [Choir, Duet, Solo]")}${BODIES}`;
    // A target holds it, so its library is unwound before it.
    const { kernel } = await running(
      `kind: V.${kind}\nmetadata: { name: a }\nword: a\n---\nkind: V.Choir\nmetadata: { name: top }\ntext: top\nvoices: [!ref a]\n---\nkind: Telo.Sequence\nmetadata: { name: main }\nsteps: [{ name: sing, invoke: !ref top }]\n`,
      "targets: [!ref main]\n",
      { "voices/telo.yaml": library, "voices/voices.mjs": CONTROLLERS },
      {},
      "{ V: ./voices, Acme: ./acme }",
    );
    await kernel.teardown();
    expect(probe().log).toEqual(undone);
  }, 60_000);
});
