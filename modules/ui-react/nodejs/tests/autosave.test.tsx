// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, type Rendered } from "./harness.js";
import { address, buttonOf, call, defaultFailure, formNode, literals, memoryState, mutationSpec, navigateTo } from "./spec-nodes.js";
import { wireText } from "./ui-texts.js";
import { boundTo } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  vi.restoreAllMocks();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const values = (...path: string[]) => boundTo("values", ...path);
const params = (...path: string[]) => boundTo("params", ...path);
const input = (...path: string[]) => boundTo("input", ...path);

const draftSchema = { type: "object", additionalProperties: false, properties: { title: { type: "string", title: "Title" }, body: { type: "string", title: "Body" } } };
const saveSchema = { type: "object", required: ["id"], properties: { id: { type: "string" }, title: { type: "string" }, body: { type: "string" } } };
const publishSchema = { type: "object", required: ["id", "title", "body"], properties: { id: { type: "string" }, title: { type: "string", minLength: 1 }, body: { type: "string", minLength: 1 } } };
const inputs = { id: params("id"), title: values("title"), body: values("body") };
const unavailable = () => json({ type: "about:blank", title: "Service Unavailable", status: 503, detail: "The drafts store is down.", code: "ERR_DRAFTS_UNAVAILABLE" }, 503);

/** The draft editor: the draft read by the page's `id`, a form starting from it that saves with a `PUT` and publishes with a `POST`. */
const draftForm = (autosave: Record<string, unknown> = {}, form: Record<string, unknown> = {}, mutation: Record<string, unknown> = {}) =>
  formNode("/unused", {
    id: "Test/draft",
    schema: draftSchema,
    record: null,
    initialValues: boundTo("data"),
    fields: [
      { type: "input", property: "title", label: "Title", control: "auto" },
      { type: "input", property: "body", label: "Body", control: "auto" },
    ],
    state: memoryState(["title", "body"]),
    autosave: {
      mutation: mutationSpec("/api/posts/{id}", saveSchema, { method: "PUT", url: address("/api/posts/{id}", { id: input("id") }), ...mutation }),
      inputs,
      debounce: 0,
      result: { type: "text", text: "Saved" },
      failure: defaultFailure,
      ...autosave,
    },
    ...form,
  });

const draftQuery = (form: unknown) => ({
  type: "query",
  query: { id: "draft", schema: draftSchema, method: "GET", url: address("/api/posts/{id}", { id: params("id") }), input: null, query: {}, form: null, reloadOn: [] },
  content: [form],
  loading: [],
  failure: [defaultFailure],
  fill: false,
});

interface Server {
  /** Every write sent, in order. */
  writes: { method: string; path: string; body: unknown }[];
  /** How many times the draft was read. */
  reads: () => number;
  /** Answer the oldest write waiting, with `respond`'s answer. */
  answer(respond?: () => Response): Promise<void>;
  /** Answer writes as they arrive; `hold` makes each wait for `answer`. */
  hold: boolean;
  /** How a write is answered. */
  respond: () => Response;
  /** How a read of the draft is answered. */
  read: () => Response | Promise<Response>;
}

async function editor(form = draftForm(), more: Record<string, unknown> = {}, extra: unknown[] = []) {
  const waiting: ((response: Response) => void)[] = [];
  let reads = 0;
  const server: Server = {
    writes: [],
    reads: () => reads,
    hold: false,
    respond: () => new Response(null, { status: 204 }),
    read: () => json({ title: "First post", body: "Hello" }),
    async answer(respond) {
      const next = waiting.shift();
      if (!next) throw new Error("no write is waiting");
      next((respond ?? server.respond)());
      await rendered!.settle();
    },
  };
  rendered = await render({
    path: "/posts/1",
    answers: {
      "/api/posts": ({ method, url, init }: { method: string; url: URL; init?: RequestInit }) => {
        if (method === "GET") {
          reads += 1;
          return server.read();
        }
        server.writes.push({ method, path: url.pathname, body: JSON.parse(String(init?.body)) });
        if (!server.hold) return server.respond();
        return new Promise<Response>((resolve) => waiting.push(resolve));
      },
    },
    pages: {
      "/posts/{id}": { title: "Edit post", children: [draftQuery(form), ...extra] },
      "/elsewhere": { title: "Elsewhere", children: [] },
    },
    ...more,
  } as never);
  return server;
}

const title = (r: Rendered) => r.parts("input")[0];

const postSchema = { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, body: { type: "string" } } };

/** The writes and presses of the draft editor beside its autosave: `Publish`, a `POST` to another path. */
const publish = {
  mutation: mutationSpec("/api/posts/{id}/publish", publishSchema, { url: address("/api/posts/{id}/publish", { id: input("id") }) }),
  inputs,
  label: "Publish",
  failure: defaultFailure,
};

/** The editor over a collection answering `ETag`s, its draft read again when the window is focused; `placed` draws the draft's query where the test wants it, `form` and `autosave` replace members of the form. */
async function guardedEditor(
  debounce: number,
  placed: (draft: unknown) => unknown = (draft) => draft,
  { form = {}, autosave = {}, more = {} }: { form?: Record<string, unknown>; autosave?: Record<string, unknown>; more?: Record<string, unknown> } = {},
) {
  const draft = draftQuery(draftForm({ debounce, ...autosave }, form));
  const opened = await render({
    path: "/posts/1",
    collections: { "/api/posts": [{ id: "1", title: "First post", body: "Hello", ...more }] },
    answers: { "/api/posts/1/publish": () => new Response(null, { status: 204 }) },
    pages: { "/posts/{id}": { title: "Edit post", children: [placed({ ...draft, query: { ...draft.query, schema: postSchema, reloadOn: ["focus"] } })] } },
  } as never);
  rendered = opened;
  const exchanged = (method: string) => opened.exchanges.filter((each) => each.request === `${method} /api/posts/1`);
  return {
    first: exchanged("GET")[0].etag,
    puts: () => exchanged("PUT").map((each) => each.ifMatch),
    elsewhere: async (change: Record<string, unknown>) => (await fetch("/api/posts/1", { method: "PATCH", body: JSON.stringify(change) })).headers.get("etag"),
    stored: async () => await (await fetch("/api/posts/1")).json(),
    /** The writes answered, in order. */
    writes: () => opened.exchanges.map((each) => each.request).filter((each) => !each.startsWith("GET") && !each.startsWith("PATCH")),
    /** The last body sent to the draft. */
    lastPut: () => opened.sent.findLast((each) => each.request === "PUT /api/posts/1")?.body,
    /** Keep the page's requests of a method to the draft from reaching the server until released. */
    hold: (method: string) => {
      const platform = globalThis.fetch;
      const waiting: (() => void)[] = [];
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname } = new URL(String(input), window.location.href);
        if ((init?.method ?? "GET") !== method || pathname !== "/api/posts/1") return platform(input, init);
        return new Promise<Response>((resolve, reject) => waiting.push(() => void platform(input, init).then(resolve, reject)));
      }) as typeof fetch;
      return {
        waiting: () => waiting.length,
        release: async () => {
          globalThis.fetch = platform;
          for (const go of waiting.splice(0)) go();
          await opened.settle();
        },
      };
    },
    /** Answer the next save with a 503 without storing it, another session's change landing meanwhile. */
    failNext: (change: Record<string, unknown>) => {
      const platform = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method !== "PUT") return platform(input, init);
        globalThis.fetch = platform;
        await platform("/api/posts/1", { method: "PATCH", body: JSON.stringify(change) });
        return unavailable();
      }) as typeof fetch;
    },
    /** What the form says of its last write. */
    says: () => ({ state: opened.part("form").getAttribute("data-state"), unsaved: opened.part("form").getAttribute("data-dirty"), failures: opened.parts("mutation-failure").length, retry: opened.parts("retry").length }),
    focus: async () => {
      await act(async () => window.dispatchEvent(new Event("focus")));
      await opened.settle();
    },
  };
}
const field = (at: number) => rendered!.parts("input")[at] as HTMLInputElement;
const refusedState = { state: "error", unsaved: "true", failures: 1, retry: 1 };
const savedState = { state: "idle", unsaved: null, failures: 0, retry: 0 };
const shape = (server: Server) => server.writes.map((write) => [write.method, write.path, write.body]);

describe("a form's autosave", () => {
  it("sends nothing at start, then the record its inputs bind as each value settles", async () => {
    const server = await editor();
    expect([server.writes, server.reads()]).toEqual([[], 1]);
    await rendered!.enter(title(rendered!), "Second post");
    expect(shape(server)).toEqual([["PUT", "/api/posts/1", { id: "1", title: "Second post", body: "Hello" }]]);
  });

  it("is awaited with its last answer still drawn, the region busy and the saving text beside it", async () => {
    const server = await editor();
    server.hold = true;
    await rendered!.enter(title(rendered!), "Second");
    expect([rendered!.part("saving").textContent, rendered!.part("saving").parentElement?.getAttribute("aria-busy"), rendered!.part("form").getAttribute("data-state")]).toEqual(["Saving…", "true", "submitting"]);
    await server.answer();
    expect([rendered!.parts("saving"), rendered!.part("mutation-result").textContent, rendered!.part("form").getAttribute("data-state")]).toEqual([[], "Saved", "idle"]);
    await rendered!.enter(title(rendered!), "Third");
    expect([rendered!.part("mutation-result").textContent, rendered!.parts("saving").length]).toEqual(["Saved", 1]);
    await server.answer();
  });

  it("sends two edits made during a write as exactly one more write, of the newest values", async () => {
    const server = await editor();
    server.hold = true;
    await rendered!.enter(title(rendered!), "One");
    await rendered!.enter(title(rendered!), "Two");
    await rendered!.enter(title(rendered!), "Three");
    expect(shape(server)).toEqual([["PUT", "/api/posts/1", { id: "1", title: "One", body: "Hello" }]]);
    expect(rendered!.part("form").getAttribute("data-state")).toBe("submitting");
    await server.answer();
    await server.answer();
    expect(shape(server).map(([, , body]) => (body as { title: string }).title)).toEqual(["One", "Three"]);
    expect(rendered!.part("form").getAttribute("data-dirty")).toBe(null);
  });

  it("sends an edit reverted to the saved record while a write is in flight, once that write answers", async () => {
    const server = await editor();
    server.hold = true;
    await rendered!.enter(title(rendered!), "Second");
    await rendered!.enter(title(rendered!), "First post");
    expect(shape(server).map(([, , body]) => (body as { title: string }).title)).toEqual(["Second"]);
    await server.answer();
    await server.answer();
    expect([shape(server).map(([, , body]) => (body as { title: string }).title), rendered!.part("form").getAttribute("data-dirty")]).toEqual([["Second", "First post"], null]);
  });

  it("waits behind a button's write to the same draft, one write at a time, coalesced", async () => {
    const shared = mutationSpec("/api/posts/{id}", saveSchema, { method: "PUT", url: address("/api/posts/{id}", { id: input("id") }) });
    const button = buttonOf(call("/api/posts/{id}", "Rename", saveSchema, { ...shared, inputs: literals({ id: "1", title: "From the button" }) }));
    const server = await editor(draftForm({ mutation: shared }), {}, [button]);
    server.hold = true;
    await rendered!.click(rendered!.part("button"));
    await rendered!.enter(title(rendered!), "One");
    await rendered!.enter(title(rendered!), "Two");
    expect(shape(server).map(([, , body]) => (body as { title: string }).title)).toEqual(["From the button"]);
    await server.answer();
    expect(shape(server).map(([, , body]) => (body as { title: string }).title)).toEqual(["From the button", "Two"]);
    await server.answer();
    expect(server.writes).toHaveLength(2);
  });

  it("is dropped behind a refused write it waits for: the form stays unsaved and sends nothing until a value changes", async () => {
    const rename = mutationSpec("/api/posts/{id}", saveSchema, { method: "PUT", url: address("/api/posts/{id}", { id: input("id") }) });
    const button = buttonOf(call("/api/posts/{id}", "Rename", saveSchema, { ...rename, inputs: literals({ id: "1", title: "From the button" }) }));
    const server = await editor(draftForm(), {}, [button]);
    server.hold = true;
    await rendered!.click(rendered!.part("button"));
    await rendered!.enter(title(rendered!), "Second");
    await server.answer(() => json({ type: "about:blank", title: "Conflict", status: 409, detail: "The draft is locked.", code: "ERR_DRAFT_LOCKED" }, 409));
    // The autosave held behind the refused write is never sent, and says so.
    expect([shape(server).map(([, , body]) => (body as { title: string }).title), rendered!.part("mutation-failure").textContent, rendered!.part("form").getAttribute("data-dirty")]).toEqual([
      ["From the button"],
      "ERR_UI_REQUEST_NOT_SENT" + "Not sent, because the change made before it was not confirmed.",
      "true",
    ]);
    server.hold = false;
    await rendered!.enter(title(rendered!), "Third");
    expect(shape(server).map(([, , body]) => (body as { title: string }).title)).toEqual(["From the button", "Third"]);
  });

  it("draws a failure and a retry button, sends nothing more until a change or the button, and stays unsaved until a write is acknowledged", async () => {
    const server = await editor();
    server.respond = unavailable;
    await rendered!.enter(title(rendered!), "Second");
    expect([rendered!.part("mutation-failure").textContent, rendered!.part("retry").textContent, rendered!.part("form").getAttribute("data-state")]).toEqual([
      "ERR_DRAFTS_UNAVAILABLE" + "The drafts store is down.",
      "Try again",
      "error",
    ]);
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 50)));
    await rendered!.settle();
    expect([server.writes.length, rendered!.part("form").getAttribute("data-dirty")]).toEqual([1, "true"]);
    await rendered!.click(rendered!.part("retry"));
    expect(server.writes.length).toBe(2);
    server.respond = () => new Response(null, { status: 204 });
    await rendered!.enter(title(rendered!), "First post");
    expect([shape(server).at(-1)?.[2], rendered!.parts("retry"), rendered!.part("form").getAttribute("data-dirty")]).toEqual([{ id: "1", title: "First post", body: "Hello" }, [], null]);
  });

  it("sends what waits when the page becomes hidden", async () => {
    const server = await editor(draftForm({ debounce: 60000 }));
    await rendered!.enter(title(rendered!), "Second");
    expect(server.writes).toEqual([]);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await rendered!.settle();
    visibility.mockRestore();
    expect(shape(server)).toEqual([["PUT", "/api/posts/1", { id: "1", title: "Second", body: "Hello" }]]);
  });

  it("asks before a move while a write waits: keeping editing sends it as scheduled, and the next move asks nothing", async () => {
    const pauses: Array<() => void> = [];
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => (ms === 1000 ? -pauses.push(run) : realSetTimeout(run, ms))) as typeof setTimeout);
    const server = await editor(draftForm({ debounce: 1000 }), {}, [{ type: "link", text: "Away", to: navigateTo(address("/elsewhere")) }]);
    await rendered!.enter(title(rendered!), "Second");
    // The browser asks before the document is left, too.
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    await rendered!.click(rendered!.part("link"));
    expect([rendered!.part("surface-title").textContent, window.location.pathname]).toEqual(["Discard unsaved changes?", "/posts/1"]);
    await rendered!.click(rendered!.part("cancel"));
    expect(server.writes).toEqual([]);
    await act(async () => pauses[pauses.length - 1]());
    await rendered!.settle();
    expect(server.writes).toHaveLength(1);
    await rendered!.click(rendered!.part("link"));
    expect([document.querySelector('[data-surface="confirmation"]'), window.location.pathname]).toEqual([null, "/elsewhere"]);
  });

  it("drops what waits when the move is chosen", async () => {
    const server = await editor(draftForm({ debounce: 60000 }), {}, [{ type: "link", text: "Away", to: navigateTo(address("/elsewhere")) }]);
    await rendered!.enter(title(rendered!), "Second");
    await rendered!.click(rendered!.part("link"));
    const discard = rendered!.parts("submit").find((button) => button.closest('[data-surface="confirmation"]'))!;
    await rendered!.click(discard);
    expect([window.location.pathname, server.writes]).toEqual(["/elsewhere", []]);
  });

  it("keeps what was typed through the read of the draft each save announces", async () => {
    const server = await editor();
    let finish: (response: Response) => void = () => {};
    server.read = () => new Promise<Response>((resolve) => (finish = resolve));
    await rendered!.enter(title(rendered!), "Second");
    expect(server.reads()).toBe(2);
    await rendered!.enter(title(rendered!), "Second, longer");
    finish(json({ title: "Second", body: "Hello" }));
    await rendered!.settle();
    expect((title(rendered!) as HTMLInputElement).value).toBe("Second, longer");
  });

  it("is refused over a change read again on focus to the field being typed, draws the failure, and is sent by the retry", async () => {
    const { first, puts, elsewhere, stored } = await guardedEditor(60000);
    await rendered!.enter(title(rendered!), "My title");
    const theirs = await elsewhere({ title: "Their title" });
    await act(async () => window.dispatchEvent(new Event("focus")));
    await rendered!.settle();
    await rendered!.commit(title(rendered!), "blur");
    expect([puts(), rendered!.part("mutation-failure").textContent, (title(rendered!) as HTMLInputElement).value, (await stored()).title]).toEqual([
      [first],
      "ERR_CRUD_PRECONDITION_FAILED" + "The record was changed by someone else. Review it and save again.",
      "My title",
      "Their title",
    ]);
    await rendered!.click(rendered!.part("retry"));
    expect([puts(), rendered!.parts("retry"), (await stored()).title]).toEqual([[first, theirs], [], "My title"]);
  });

  it("is not sent again by the read a refusal starts, though that read moves another field", async () => {
    const { first, puts, elsewhere, stored } = await guardedEditor(0);
    await elsewhere({ title: "Their title", body: "Their body" });
    await rendered!.enter(title(rendered!), "My title");
    expect([puts(), rendered!.parts("input").map((each) => (each as HTMLInputElement).value), rendered!.parts("retry").length, (await stored()).title]).toEqual([
      [first],
      ["My title", "Their body"],
      1,
      "Their title",
    ]);
  });

  describe("refused over a change to the field typed in", () => {
    /** The editor with "My title" typed over another session's title, refused, and the draft read since. */
    const refusedEditor = async (options: Parameters<typeof guardedEditor>[2] = {}) => {
      const draft = await guardedEditor(0, undefined, options);
      const theirs = await draft.elsewhere({ title: "Their title" });
      await rendered!.enter(field(0), "My title");
      return { ...draft, theirs };
    };

    it("sends nothing for a letter typed while the refused write was in flight", async () => {
      const { first, puts, elsewhere, stored, hold, says } = await guardedEditor(0);
      const held = hold("PUT");
      await rendered!.enter(field(0), "My title");
      await rendered!.enter(field(0), "My title,");
      await elsewhere({ title: "Their title" });
      expect(held.waiting()).toBe(1);
      await held.release();
      expect([puts(), (await stored()).title, field(0).value, says()]).toEqual([[first], "Their title", "My title,", refusedState]);
    });

    it("sends nothing while typing goes on or another field is edited, and the retry stores the newest text", async () => {
      const { first, theirs, puts, stored, says } = await refusedEditor();
      await rendered!.enter(field(0), "My title, longer");
      await rendered!.enter(field(1), "My body");
      await rendered!.commit(field(1), "blur");
      expect([puts(), says()]).toEqual([[first], refusedState]);
      await rendered!.click(rendered!.part("retry"));
      expect([puts(), await stored(), says()]).toEqual([[first, theirs], { id: "1", title: "My title, longer", body: "My body" }, savedState]);
      await rendered!.enter(field(0), "My last title");
      expect([puts().length, (await stored()).title]).toEqual([3, "My last title"]);
    });

    it("ends with nothing sent once the value the server holds is entered", async () => {
      const { first, puts, says } = await refusedEditor();
      await rendered!.enter(field(0), "Their title");
      expect([puts(), says()]).toEqual([[first], savedState]);
    });

    it("stays drawn through a change to a property clearAnswerOn lists", async () => {
      const { says } = await refusedEditor({ form: { clearAnswerOn: ["title"] } });
      await rendered!.enter(field(0), "My title, longer");
      expect(says()).toEqual(refusedState);
    });

    it("is saved first by a publish, which then goes", async () => {
      const { stored, writes } = await refusedEditor({ form: { onSubmit: publish, afterSubmit: "keep" } });
      await rendered!.click(rendered!.part("submit"));
      expect([writes(), (await stored()).title]).toEqual([["PUT /api/posts/1", "PUT /api/posts/1", "POST /api/posts/1/publish"], "My title"]);
    });

    it("publishes nothing where another change came between the read and the press", async () => {
      const { elsewhere, stored, writes, says } = await refusedEditor({ form: { onSubmit: publish, afterSubmit: "keep" } });
      await elsewhere({ title: "Their second title" });
      await rendered!.click(rendered!.part("submit"));
      expect([writes(), (await stored()).title, says()]).toEqual([["PUT /api/posts/1", "PUT /api/posts/1"], "Their second title", refusedState]);
    });

    it("overwrites no change to another field that the read a retry waits for brings", async () => {
      const { first, puts, elsewhere, stored, hold } = await guardedEditor(0);
      await elsewhere({ title: "Their title" });
      const read = hold("GET");
      await rendered!.enter(field(0), "My title");
      expect([puts(), read.waiting()]).toEqual([[first], 1]);
      await elsewhere({ body: "Their body" });
      await rendered!.click(rendered!.part("retry"));
      expect(puts()).toEqual([first]);
      await read.release();
      expect(await stored()).toEqual({ id: "1", title: "My title", body: "Their body" });
    });
  });

  it("goes by itself once the read after a refusal changes another field alone, holding both changes", async () => {
    const { first, puts, elsewhere, stored, says } = await guardedEditor(0);
    const theirs = await elsewhere({ body: "Their body" });
    await rendered!.enter(field(0), "My title");
    expect([puts(), await stored(), field(1).value, says()]).toEqual([[first, theirs], { id: "1", title: "My title", body: "Their body" }, "Their body", savedState]);
  });

  it("holds a publish whose own flush is refused, the refusal staying drawn with nothing sent by itself, and the next press goes through", async () => {
    const { elsewhere, stored, writes, says } = await guardedEditor(60000, undefined, { form: { onSubmit: publish, afterSubmit: "keep" } });
    await elsewhere({ body: "Their body" });
    await rendered!.enter(field(0), "My title");
    await rendered!.click(rendered!.part("submit"));
    expect([writes(), field(1).value, says()]).toEqual([["PUT /api/posts/1"], "Their body", refusedState]);
    await rendered!.click(rendered!.part("submit"));
    expect([writes(), await stored()]).toEqual([["PUT /api/posts/1", "PUT /api/posts/1", "POST /api/posts/1/publish"], { id: "1", title: "My title", body: "Their body" }]);
  });

  it("is held by a refusal of the form's own onSubmit at the path it reads", async () => {
    const save = { ...publish, label: "Save", mutation: mutationSpec("/api/posts/{id}", saveSchema, { method: "PUT", url: address("/api/posts/{id}", { id: input("id") }) }) };
    const { elsewhere, stored, writes, hold, says } = await guardedEditor(0, undefined, { form: { onSubmit: save, afterSubmit: "keep" } });
    const held = hold("PUT");
    await rendered!.click(rendered!.part("submit"));
    await rendered!.enter(field(0), "My title");
    await elsewhere({ title: "Their title" });
    await held.release();
    await rendered!.enter(field(0), "My title, longer");
    // The write the title was held in is dropped behind the refused one, and says so beside it.
    expect([writes(), (await stored()).title, says()]).toEqual([["PUT /api/posts/1"], "Their title", { ...refusedState, failures: 2 }]);
  });

  it.each([
    ["the field typed in", { title: "Their title" }, ["PUT /api/posts/1"], { title: "Their title", body: "Hello" }],
    ["another field", { body: "Their body" }, ["PUT /api/posts/1", "POST /api/posts/1/publish"], { title: "My title", body: "Their body" }],
  ])("is sent before a publish after it failed and a read brought a change to %s", async (_name, change, sent, left) => {
    const { stored, writes, failNext, says } = await guardedEditor(0, undefined, { form: { onSubmit: publish, afterSubmit: "keep" } });
    failNext(change);
    await rendered!.enter(field(0), "My title");
    expect([writes(), says()]).toEqual([[], refusedState]);
    await rendered!.click(rendered!.part("submit"));
    expect([writes(), await stored()]).toEqual([sent, { id: "1", ...left }]);
  });

  it("sends a date-time left alone as it was last read, seconds included", async () => {
    const at = "2026-10-01T09:30:15Z";
    const when = { type: "string", format: "date-time", title: "At" };
    const { first, puts, lastPut, stored, elsewhere, focus } = await guardedEditor(0, undefined, {
      more: { at },
      form: { schema: { ...draftSchema, properties: { ...draftSchema.properties, at: when } }, fields: ["title", "body", "at"].map((property) => ({ type: "input", property, label: property, control: "auto" })) },
      autosave: { inputs: { ...inputs, at: values("at") } },
    });
    await rendered!.enter(field(0), "My title");
    expect([lastPut(), (await stored()).at]).toEqual([{ id: "1", title: "My title", body: "Hello", at }, at]);
    // A change its control shows nothing of is read all the same.
    const theirs = await elsewhere({ at: "2026-10-01T09:30:45Z" });
    await focus();
    await rendered!.enter(field(0), "My last title");
    expect([puts()[0], puts().at(-1), (await stored()).at]).toEqual([first, theirs, "2026-10-01T09:30:45Z"]);
  });

  it("is guarded by the answer its inputs read beside the values: a submit waiting for a read that changes it is refused, and the next press sends what was read", async () => {
    const save = {
      ...publish,
      inputs: { ...inputs, status: boundTo("data", "status") },
      mutation: mutationSpec("/api/posts/{id}", saveSchema, { method: "PUT", url: address("/api/posts/{id}", { id: input("id") }) }),
    };
    const { first, puts, elsewhere, stored } = await guardedEditor(0, undefined, { more: { status: "draft" }, form: { autosave: null, onSubmit: save, afterSubmit: "keep" } });
    await rendered!.enter(field(0), "My title");
    const theirs = await elsewhere({ status: "reviewed" });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      rendered!.part("submit").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    });
    await rendered!.settle();
    expect([puts(), (await stored()).status]).toEqual([[first], "reviewed"]);
    await rendered!.click(rendered!.part("submit"));
    expect([puts(), await stored()]).toEqual([[first, theirs], { id: "1", title: "My title", body: "Hello", status: "reviewed" }]);
  });

  describe("beside a write that stores another record than the form reads", () => {
    it("keeps a typed value through the next read after an autosave to a path of its own, and sends it again", async () => {
      const elsewhereSaved = mutationSpec("/draft", saveSchema, { method: "PUT", url: address("/draft") });
      const { focus, elsewhere, says } = await guardedEditor(0, undefined, { autosave: { mutation: elsewhereSaved } });
      rendered!.answer("/draft", () => new Response(null, { status: 204 }));
      await rendered!.enter(field(0), "My title");
      await elsewhere({ body: "Their body" });
      await focus();
      expect(rendered!.sent.filter((each) => each.request === "PUT /draft").map((each) => each.body)).toEqual([
        { id: "1", title: "My title", body: "Hello" },
        { id: "1", title: "My title", body: "Their body" },
      ]);
      expect([field(0).value, says()]).toEqual(["My title", savedState]);
    });

    it("keeps a typed value through the next read after a submit kept open", async () => {
      const report = { ...publish, label: "Report", mutation: mutationSpec("/report", publishSchema, { url: address("/report") }) };
      const { focus, elsewhere } = await guardedEditor(0, undefined, { form: { autosave: null, onSubmit: report, afterSubmit: "keep" } });
      rendered!.answer("/report", () => new Response(null, { status: 204 }));
      await rendered!.enter(field(0), "My title");
      await rendered!.click(rendered!.part("submit"));
      await elsewhere({ body: "Their body" });
      await focus();
      expect([field(0).value, field(1).value]).toEqual(["My title", "Their body"]);
    });
  });

  it("carries each save's own ETag through the reads its saves start, whatever the server made of the value", async () => {
    const tagged = (body: unknown, etag: string) => new Response(body === null ? null : JSON.stringify(body), { status: body === null ? 204 : 200, headers: { etag } });
    const server = await editor();
    await rendered!.enter(title(rendered!), "Unguarded");
    server.respond = () => tagged(null, '"v2"');
    let finish: (response: Response) => void = () => {};
    server.read = () => new Promise<Response>((resolve) => (finish = resolve));
    await rendered!.enter(title(rendered!), "Second");
    await rendered!.enter(title(rendered!), "Second, longer");
    finish(tagged({ title: "SECOND", body: "Hello" }, '"v2"'));
    await rendered!.settle();
    expect([rendered!.exchanges.filter((each) => each.request.startsWith("PUT")).at(-1)?.ifMatch, shape(server).at(-1)?.[2]]).toEqual(['"v2"', { id: "1", title: "Second, longer", body: "Hello" }]);
  });

  it("carries the form's ETag when it is sent just after its tab is hidden", async () => {
    const { first, puts } = await guardedEditor(60000, (draft) => ({ type: "tabs", fill: false, tabs: [{ key: "a", text: "Draft", children: [draft] }, { key: "b", text: "Beside", children: [{ type: "text", text: "Beside" }] }] }));
    const typed = title(rendered!);
    await rendered!.enter(typed, "My title");
    await rendered!.click(rendered!.parts("tab").find((each) => each.textContent === "Beside")!);
    expect([typed.closest("[hidden]") === null, puts()]).toEqual([false, []]);
    await rendered!.commit(typed, "blur");
    expect(puts()).toEqual([first]);
  });

  it("is flushed and waited for by a submit, which is not sent when it fails", async () => {
    const publish = {
      mutation: mutationSpec("/api/posts/{id}/publish", publishSchema, { url: address("/api/posts/{id}/publish", { id: input("id") }) }),
      inputs,
      label: "Publish",
      failure: defaultFailure,
    };
    const server = await editor(draftForm({ debounce: 60000 }, { onSubmit: publish }));
    server.hold = true;
    await rendered!.enter(title(rendered!), "Second");
    await rendered!.click(rendered!.part("submit"));
    expect(shape(server).map(([method, path]) => `${method} ${path}`)).toEqual(["PUT /api/posts/1"]);
    await server.answer(unavailable);
    expect(shape(server).map(([method, path]) => `${method} ${path}`)).toEqual(["PUT /api/posts/1"]);
    await rendered!.click(rendered!.part("submit"));
    await server.answer(() => new Response(null, { status: 204 }));
    expect(shape(server).map(([method, path]) => `${method} ${path}`)).toEqual(["PUT /api/posts/1", "PUT /api/posts/1", "POST /api/posts/1/publish"]);
  });

  it("clears both writes' answers when a property clearAnswerOn lists changes", async () => {
    const publish = { mutation: mutationSpec("/api/posts/{id}/publish", publishSchema, { url: address("/api/posts/{id}/publish", { id: input("id") }) }), inputs, label: "Publish", result: { type: "text", text: "Published" }, failure: defaultFailure };
    await editor(draftForm({}, { onSubmit: publish, clearAnswerOn: ["title"], afterSubmit: "keep" }));
    await rendered!.enter(rendered!.parts("input")[1], "Hello there");
    await rendered!.click(rendered!.part("submit"));
    expect(rendered!.parts("mutation-result").map((each) => each.textContent)).toEqual(["Saved", "Published"]);
    await rendered!.enter(title(rendered!), "Renamed");
    expect(rendered!.parts("mutation-result").map((each) => each.textContent)).toEqual(["Saved"]);
  });

  it("says saving and retry in the wording an application's translations give", async () => {
    const server = await editor(undefined, { messages: { saving: wireText("Saving the draft…"), retry: wireText("Send again") } });
    server.hold = true;
    await rendered!.enter(title(rendered!), "Second");
    expect(rendered!.part("saving").textContent).toBe("Saving the draft…");
    await server.answer(unavailable);
    expect(rendered!.part("retry").textContent).toBe("Send again");
  });
});
