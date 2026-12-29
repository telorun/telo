// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCollection } from "../../tests/__fixtures__/collection-api/collection.mjs";
import { render, type Rendered } from "./harness.js";
import { address, defaultFailure, formNode, memoryState, mutationSpec, navigateTo, recordQuery } from "./spec-nodes.js";
import { boundTo, equalsTo } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

type Members = Record<string, unknown>;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const string = { type: "string" };
const input = (property: string) => ({ type: "input", property, label: property, control: "auto" });
const labels = { type: "keyValue", property: "labels", label: "Labels", description: null, control: "auto" };
const expression = { type: "parsedText", property: "expr", label: "Expression", parse: address("/api/expr/parse"), format: address("/api/expr/format") };

const base = { title: string, body: string };
const defaulted = { ...base, category: { type: "string", default: "news" }, pinned: { type: "boolean", default: true } };
const defaultedFields = [input("title"), input("body"), input("category"), input("pinned")];
const labelled = { ...base, labels: { type: "object", additionalProperties: string } };

interface Options {
  properties?: Members;
  fields?: { property: string }[];
  /** What the note holds beside its title and body. */
  more?: Members;
  required?: string[];
  autosave?: boolean;
  onSubmit?: boolean;
  /** The submit saves the note itself, in place of publishing it. */
  saves?: boolean;
  /** The form is a record editor, saving what changed. */
  editor?: boolean;
  /** The page places the form twice. */
  twice?: boolean;
  afterSubmit?: "keep" | "close" | "again";
  etags?: boolean;
}

/** A page editing the note `1`, read again on focus: a form of its fields that autosaves the whole note, submits it, both, or saves it as a record editor; `answers` serve every other path. */
async function noteEditor({ properties = base, fields = [input("title"), input("body")], more = {}, required = [], autosave = false, onSubmit = false, saves = false, editor = false, twice = false, afterSubmit = "keep", etags = true }: Options, answers: Record<string, (request: { init?: RequestInit }) => Response | Promise<Response>> = {}) {
  const names = fields.map((field) => field.property);
  const schema = { type: "object", properties, required };
  const stored = { type: "object", properties: { id: string, ...properties } };
  const save = { mutation: mutationSpec("/api/notes/1", { ...stored, required }, { method: "PUT" }), inputs: Object.fromEntries(names.map((name) => [name, boundTo("values", name)])), failure: defaultFailure };
  const publish = { ...save, mutation: mutationSpec("/api/publish", { ...stored, required }) };
  const form = formNode("/unused", {
    id: "Test/note",
    schema,
    fields,
    record: editor ? { basePath: "/api/notes", key: boundTo("params", "id"), answer: stored } : null,
    initialValues: boundTo("data"),
    state: memoryState(names),
    afterSubmit,
    autosave: autosave ? { ...save, debounce: 0 } : null,
    onSubmit: onSubmit ? { ...(saves ? save : publish), label: "Send" } : null,
  });
  const query = recordQuery([form], "/api/notes", stored);
  rendered = await render({
    path: "/notes/1",
    etags,
    collections: { "/api/notes": [{ id: "1", title: "First", body: "Hello", ...more }] },
    answers: { "/api/publish": () => new Response(null, { status: 204 }), ...answers },
    pages: {
      "/notes/{id}": { title: "Note", children: [{ ...query, query: { ...(query.query as Members), reloadOn: ["focus"] }, ...(twice ? { content: [form, form] } : {}) }, { type: "link", text: "Away", to: navigateTo(address("/elsewhere")) }] },
      "/elsewhere": { title: "Elsewhere", children: [] },
    },
  } as never);
  const page = rendered;
  return {
    page,
    enter: (at: number, value: string) => page.enter(page.parts("input")[at], value),
    shows: () => page.parts("input").map((each) => (each as HTMLInputElement).value),
    unsaved: () => page.part("form").getAttribute("data-dirty") === "true",
    /** The bodies the form sent to the note. */
    puts: () => page.sent.filter((each) => each.request === "PUT /api/notes/1").map((each) => each.body as Members),
    state: () => page.part("form").getAttribute("data-state"),
    stored: async () => (await (await fetch("/api/notes/1")).json()) as Members,
    elsewhere: (change: Members) => fetch("/api/notes/1", { method: "PATCH", body: JSON.stringify(change) }),
    focus: async () => {
      await act(async () => window.dispatchEvent(new Event("focus")));
      await page.settle();
    },
    /** Whether leaving the page asks about unsaved input. */
    asks: async () => {
      await page.click(page.part("link"));
      return document.querySelector('[data-surface="confirmation"]') !== null;
    },
  };
}

describe("a form over a record leaving out what its model gives a default", () => {
  it("shows the defaults through every read again, takes a value stored in place of one, and sends what it shows", async () => {
    const note = await noteEditor({ properties: defaulted, fields: defaultedFields, autosave: true });
    await note.elsewhere({ body: "Their body" });
    await note.focus();
    const pinned = () => note.page.part("checkbox").getAttribute("aria-checked");
    expect([note.shows(), pinned(), note.unsaved(), note.puts()]).toEqual([["First", "Their body", "news"], "true", false, []]);
    await note.elsewhere({ category: "sports" });
    await note.focus();
    expect([note.shows(), pinned(), note.unsaved(), note.puts()]).toEqual([["First", "Their body", "sports"], "true", false, []]);
    await note.enter(0, "Mine");
    expect(await note.stored()).toEqual({ id: "1", title: "Mine", body: "Their body", category: "sports", pinned: true });
  });

  it("sends them with the save that follows a refusal's read", async () => {
    const note = await noteEditor({ properties: defaulted, fields: defaultedFields, autosave: true });
    await note.elsewhere({ body: "Their body" });
    await note.enter(0, "Mine");
    expect([note.puts().length, await note.stored()]).toEqual([2, { id: "1", title: "Mine", body: "Their body", category: "news", pinned: true }]);
  });

  it("submits a required one after a read again", async () => {
    const note = await noteEditor({ properties: defaulted, fields: defaultedFields, required: ["category"], onSubmit: true });
    await note.focus();
    await note.page.click(note.page.part("submit"));
    expect(note.page.sent.map((each) => [each.request, (each.body as Members).category])).toEqual([["POST /api/publish", "news"]]);
  });
});

describe("a form whose submit is answered after it changed", () => {
  /** The editor with a publish of the title "Mine" in flight, and what answers it. */
  const publishing = async (options: Options) => {
    let answer!: (response: Response) => void;
    const note = await noteEditor({ ...options, onSubmit: true }, { "/api/publish": () => new Promise<Response>((resolve) => (answer = resolve)) });
    await note.enter(0, "Mine");
    await note.page.click(note.page.part("submit"));
    const published = async () => {
      answer(new Response(null, { status: 204 }));
      await note.page.settle();
    };
    return { ...note, published };
  };

  it.each([
    { autosave: true, afterSubmit: "keep" as const },
    { autosave: false, afterSubmit: "close" as const },
  ])("keeps what a read brought meanwhile, and stores nothing over it ($afterSubmit, autosave $autosave)", async (options) => {
    const note = await publishing(options);
    await note.elsewhere({ body: "Their body" });
    await note.focus();
    const sent = note.puts().length;
    await note.published();
    expect([note.shows(), note.unsaved(), note.puts().length - sent, (await note.stored()).body]).toEqual([["Mine", "Their body"], false, 0, "Their body"]);
  });

  it.each([{ afterSubmit: "keep" as const }, { afterSubmit: "close" as const }])("keeps text typed meanwhile as unsaved, and asks before it is left ($afterSubmit)", async (options) => {
    const note = await publishing(options);
    await note.enter(0, "Mine, longer");
    await note.published();
    expect([note.shows(), note.unsaved(), await note.asks()]).toEqual([["Mine, longer", "Hello"], true, true]);
  });

  it("returns to the record last read, not the one it held when pressed, where it starts again", async () => {
    const note = await publishing({ afterSubmit: "again" });
    await note.elsewhere({ body: "Their body" });
    await note.focus();
    await note.published();
    expect([note.shows(), note.unsaved()]).toEqual([["First", "Their body"], false]);
  });

  it("autosaves text typed meanwhile, and never the older text over it", async () => {
    const note = await publishing({ autosave: true });
    await note.enter(0, "Mine, longer");
    await note.published();
    expect([note.shows()[0], note.unsaved(), note.puts().map((each) => each.title), (await note.stored()).title]).toEqual(["Mine, longer", false, ["Mine", "Mine, longer"], "Mine, longer"]);
  });
});

describe("input that makes no value yet", () => {
  const refusal = { type: "about:blank", title: "Bad Request", status: 400, code: "ERR_INPUT_INVALID", data: { issues: [{ pointer: "/body/text", keyword: "format", params: { format: "promql" } }] } };
  const expressions = {
    "/api/expr/format": ({ init }: { init?: RequestInit }) => json({ text: JSON.parse(String(init?.body)).value.metric }),
    "/api/expr/parse": ({ init }: { init?: RequestInit }) => {
      const { text } = JSON.parse(String(init?.body));
      return text.endsWith(">") ? json(refusal, 400) : json({ value: { metric: text } });
    },
  };

  const kinds = [
    {
      kind: "a row with no key",
      options: { properties: labelled, fields: [input("title"), input("body"), labels], more: { labels: { team: "ops" } } },
      type: async (note: Awaited<ReturnType<typeof noteEditor>>) => {
        await note.page.click(note.page.part("entry-add"));
        await note.enter(5, "prod");
      },
      typed: ["team", "ops", "", "prod"],
      complete: (note: Awaited<ReturnType<typeof noteEditor>>) => note.enter(4, "env"),
      theirs: { labels: { team: "sre" } },
      mine: { labels: { team: "ops", env: "prod" } },
    },
    {
      kind: "text its route refuses",
      options: { properties: { ...base, expr: { type: "object" } }, fields: [input("title"), input("body"), expression], more: { expr: { metric: "up" } } },
      type: async (note: Awaited<ReturnType<typeof noteEditor>>) => {
        await vi.waitFor(() => expect(note.shows()[2]).toBe("up"));
        await note.enter(2, "up >");
        await note.page.commit(note.page.parts("input")[2], "enter");
        await vi.waitFor(() => expect(note.page.parts("field-error")).toHaveLength(1));
      },
      typed: ["up >"],
      complete: async (note: Awaited<ReturnType<typeof noteEditor>>) => {
        await note.enter(2, "up > 1");
        await note.page.commit(note.page.parts("input")[2], "enter");
        await note.page.settle();
      },
      theirs: { expr: { metric: "down" } },
      mine: { expr: { metric: "up > 1" } },
    },
  ];

  it.each(kinds)("is kept, unsaved and asked about after a read again ($kind)", async ({ options, type, typed }) => {
    const note = await noteEditor({ ...options, onSubmit: true, saves: true }, expressions);
    await type(note);
    await note.elsewhere({ body: "Their body" });
    await note.focus();
    expect([note.shows(), note.unsaved(), await note.asks()]).toEqual([["First", "Their body", ...typed], true, true]);
  });

  it.each(kinds)("is kept where its property was changed elsewhere, which its completed save is refused over until the next press ($kind)", async ({ options, type, typed, complete, theirs, mine }) => {
    const note = await noteEditor({ ...options, onSubmit: true, saves: true }, expressions);
    await type(note);
    await note.elsewhere(theirs);
    await note.focus();
    expect([note.shows().slice(2), note.unsaved()]).toEqual([typed, true]);
    await complete(note);
    await note.page.click(note.page.part("submit"));
    expect([note.state(), await note.stored()]).toMatchObject(["error", theirs]);
    await note.page.click(note.page.part("submit"));
    expect([note.state(), note.unsaved(), await note.stored()]).toMatchObject(["idle", false, mine]);
  });

  it.each(kinds)("is unsaved beside an autosave, which stores nothing over a change to its property until the retry ($kind)", async ({ options, type, typed, theirs }) => {
    const note = await noteEditor({ ...options, autosave: true }, expressions);
    await type(note);
    expect([note.puts(), note.unsaved()]).toEqual([[], true]);
    await note.elsewhere(theirs);
    await note.focus();
    await note.enter(0, "Mine");
    expect([note.state(), await note.stored()]).toMatchObject(["error", { title: "First", ...theirs }]);
    await note.page.click(note.page.part("retry"));
    expect([note.state(), note.shows().slice(2), note.unsaved(), await note.stored()]).toMatchObject(["idle", typed, true, { title: "Mine", ...options.more }]);
  });

  it.each(kinds)("leaves its property as it was last read in an autosave of another field to a server sending no ETag ($kind)", async ({ options, type, typed, theirs }) => {
    const note = await noteEditor({ ...options, autosave: true, etags: false }, expressions);
    await type(note);
    await note.elsewhere(theirs);
    await note.focus();
    await note.enter(0, "Mine");
    expect([note.shows().slice(2), await note.stored()]).toMatchObject([typed, { title: "Mine", ...theirs }]);
  });
});

describe("a field hidden while the form saves the whole record", () => {
  const shownForOther = (property: string, title: string) => ({ ...input(property), visible: equalsTo(boundTo("values", title), "other") });
  const layouts = [
    { where: "a field", properties: base, fields: [input("title"), shownForOther("body", "title")], more: { title: "other" } },
    {
      where: "a member of an object field",
      properties: { o: { type: "object", properties: { kind: string, detail: string } } },
      fields: [{ type: "object", property: "o", label: "o", description: null, labels: [], model: { type: "object", properties: { kind: string, detail: string } }, fields: [input("kind"), shownForOther("detail", "kind")], groups: [] }],
      more: { o: { kind: "other", detail: "Hello" } },
    },
  ];

  it.each(layouts.flatMap((layout) => [{ ...layout, autosave: true }, { ...layout, autosave: false }]))("keeps what was typed in it through the read after the save ($where, autosave $autosave)", async ({ properties, fields, more, autosave }) => {
    const note = await noteEditor({ properties, fields, more, autosave, onSubmit: !autosave, saves: true });
    const save = async () => {
      if (!autosave) await note.page.click(note.page.part("submit"));
      await note.focus();
    };
    await note.enter(1, "Mine");
    await note.enter(0, "plain");
    await save();
    await note.enter(0, "other");
    expect(note.shows()).toEqual(["other", "Mine"]);
  });
});

describe("a record editor saving while the record is read", () => {
  it("is refused at the next save over a change its answer brought to a field typed in meanwhile", async () => {
    const collection = createCollection([{ id: "1", title: "First", body: "Hello" }], [], { etags: true });
    let held: Promise<void> | undefined;
    let release!: () => void;
    const note = await noteEditor(
      { editor: true },
      {
        "/api/notes/1": async ({ method, url, init }: { method?: string; url?: URL; init?: RequestInit }) => {
          if (method === "GET") await held;
          const answer = collection.handle({ method: method!, path: "/1", query: url!.searchParams, body: init?.body ? JSON.parse(String(init.body)) : undefined, ifMatch: new Headers(init?.headers).get("if-match") ?? undefined });
          return json(answer.body, answer.status, answer.headers);
        },
      },
    );
    await note.enter(0, "Mine");
    await note.elsewhere({ body: "Their body" });
    held = new Promise((resolve) => (release = resolve));
    await note.focus();
    await note.page.click(note.page.part("submit"));
    await note.enter(1, "My body");
    release();
    await note.page.settle();
    expect(await note.stored()).toMatchObject({ title: "Mine", body: "Their body" });
    await note.page.click(note.page.part("submit"));
    expect([note.state(), note.shows(), await note.stored()]).toMatchObject(["error", ["Mine", "My body"], { body: "Their body" }]);
  });
});

describe("a form placed twice", () => {
  it("holds nothing unsaved in either placement once one has submitted", async () => {
    const note = await noteEditor({ onSubmit: true, twice: true });
    await note.enter(0, "Mine");
    await note.page.click(note.page.parts("submit")[0]);
    expect([note.page.parts("form").map((each) => each.getAttribute("data-dirty") === "true"), await note.asks()]).toEqual([[false, false], false]);
  });
});
