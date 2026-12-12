// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { render, type Rendered } from "./harness.js";
import { address, buttonOf, call, editFormNode, literals, recordQuery, todos } from "./spec-nodes.js";
import { boundTo } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const problem = (status: number, code: string, detail: string) => json({ type: "about:blank", title: "Refused", status, detail, code }, status);
const empty = { type: "object", properties: {} };
const flag = { type: "object", properties: { blocked: { type: "boolean" } } };
/** A button running a write, its failure tree the error's code and message. */
const press = (path: string, label: string, over: Record<string, unknown> = {}) =>
  buttonOf(call(path, label, empty, { inputs: {}, failure: { type: "stack", children: [{ type: "value", value: boundTo("error", "code") }, { type: "value", value: boundTo("error", "message") }] }, ...over }));
/** A `PATCH` of task 7 setting `blocked`. */
const blocking = (label: string, blocked: boolean) => press("/api/tasks/7", label, { method: "PATCH", schema: flag, inputs: literals({ blocked }) });
/** Answers held until the test gives them, by request in the order made. */
function holding(r: Rendered, prefix: string): { requests: string[]; answer(response: () => Response): Promise<void> } {
  const waiting: ((respond: () => Response) => void)[] = [];
  const requests: string[] = [];
  r.answer(prefix, ({ method, url }) => {
    requests.push(`${method} ${url.pathname}`);
    return new Promise<Response>((resolve, reject) =>
      waiting.push((respond) => {
        try {
          resolve(respond());
        } catch (error) {
          reject(error);
        }
      }),
    );
  });
  return {
    requests,
    async answer(respond) {
      const next = waiting.shift();
      if (!next) throw new Error(`no request to ${prefix} is waiting`);
      next(respond);
      await r.settle();
    },
  };
}
const failures = (r: Rendered) => r.parts("mutation-failure").map((each) => [...each.querySelectorAll('[data-telo-part="value"]')].map((value) => value.textContent));
const page = (children: unknown[]) => ({ "/": { title: "Tasks", children: children as never } });

describe("writes naming a common path", () => {
  it("send one PATCH of a tick then untick whose tick is refused: the untick, held behind it, is never sent", async () => {
    rendered = await render({ path: "/", pages: page([blocking("Tick", true), blocking("Untick", false)]) });
    const server = holding(rendered, "/api/tasks/7");
    await rendered.click(rendered.parts("button")[0]);
    await rendered.click(rendered.parts("button")[1]);
    await server.answer(() => problem(400, "ERR_INPUT_INVALID", "The request is not valid."));
    expect(server.requests).toEqual(["PATCH /api/tasks/7"]);
  });

  it("draw a dropped write as its button's failure: ERR_UI_REQUEST_NOT_SENT, with the reason", async () => {
    const enable = press("/my-feature/enable", "Enable", { invalidates: [address("/my-feature")] });
    const disable = press("/my-feature/disable", "Disable", { invalidates: [address("/my-feature")] });
    rendered = await render({ path: "/", pages: page([enable, disable]) });
    const server = holding(rendered, "/my-feature");
    await rendered.click(rendered.parts("button")[0]);
    await rendered.click(rendered.parts("button")[1]);
    await server.answer(() => problem(409, "ERR_FEATURE_LOCKED", "The feature is locked."));
    expect([server.requests, failures(rendered)]).toEqual([
      ["POST /my-feature/enable"],
      [
        ["ERR_FEATURE_LOCKED", "The feature is locked."],
        ["ERR_UI_REQUEST_NOT_SENT", "Not sent, because the change made before it was not confirmed."],
      ],
    ]);
  });

  it.each([
    [
      "no answer",
      () => {
        throw new TypeError("Failed to fetch");
      },
    ],
    ["a 503", () => new Response(null, { status: 503 })],
  ])("drop what is held behind a write that got %s, and read its paths again", async (name, respond) => {
    const reading = recordQuery([{ type: "value", value: boundTo("data", "text") }], "/api/tasks");
    rendered = await render({ path: "/tasks/7", collections: { "/api/tasks": [{ id: 7, text: "Ship it", blocked: false }] }, pages: { "/tasks/{id}": { title: "Task", children: [reading, blocking("Tick", true), blocking("Untick", false)] } } });
    const reads = () => rendered!.requests.filter((request) => request === "GET /api/tasks/7").length;
    const before = reads();
    let answer: () => void = () => {};
    rendered.answer("/api/tasks/7", ({ method }) =>
      method === "GET" ? json({ id: 7, text: "Ship it", blocked: true }) : new Promise<Response>((resolve, reject) => (answer = () => {
        try {
          resolve(respond());
        } catch (error) {
          reject(error);
        }
      })),
    );
    await rendered.click(rendered.parts("button")[0]);
    await rendered.click(rendered.parts("button")[1]);
    answer();
    await rendered.settle();
    const writes = rendered.requests.filter((request) => request.startsWith("PATCH"));
    expect([writes, reads() - before, failures(rendered).map(([code]) => code)]).toEqual([["PATCH /api/tasks/7"], 1, ["ERR_UI_REQUEST_FAILED", "ERR_UI_REQUEST_NOT_SENT"]]);
  });

  it("send a write under a subtree another invalidates once that one answers", async () => {
    const members = press("/api/projects/7/members", "Add member", { invalidates: [address("/api/projects/7/**")] });
    const archive = press("/api/projects/7/archive", "Archive", { invalidates: [address("/api/projects/7/**")] });
    rendered = await render({ path: "/", pages: page([members, archive]) });
    const server = holding(rendered, "/api/projects/7");
    await rendered.click(rendered.parts("button")[0]);
    await rendered.click(rendered.parts("button")[1]);
    expect(server.requests).toEqual(["POST /api/projects/7/members"]);
    await server.answer(() => new Response(null, { status: 204 }));
    expect(server.requests).toEqual(["POST /api/projects/7/members", "POST /api/projects/7/archive"]);
  });
});

describe("writes naming nothing in common", () => {
  it("are in flight together: three creates on one collection", async () => {
    rendered = await render({ path: "/", pages: page([press("/api/projects", "One"), press("/api/projects", "Two"), press("/api/projects", "Three")]) });
    const server = holding(rendered, "/api/projects");
    for (const button of rendered.parts("button")) await rendered.click(button);
    expect(server.requests).toEqual(["POST /api/projects", "POST /api/projects", "POST /api/projects"]);
  });

  it("do not wait on each other: an import invalidating the accounts and a rename of one account", async () => {
    const importing = press("/api/import", "Import", { invalidates: [address("/api/accounts")] });
    const rename = press("/api/accounts/3", "Rename", { method: "PATCH" });
    rendered = await render({ path: "/", pages: page([importing, rename]) });
    const server = holding(rendered, "/api/");
    await rendered.click(rendered.parts("button")[0]);
    await rendered.click(rendered.parts("button")[1]);
    expect(server.requests).toEqual(["POST /api/import", "PATCH /api/accounts/3"]);
  });
});

describe("a write held behind one announcing its path", () => {
  it("waits for the read the announcement starts, and carries the validator it answers with", async () => {
    const reading = recordQuery([{ type: "value", value: boundTo("data", "text") }], "/api/todos");
    const archive = press("/api/todos/2/archive", "Archive", { invalidates: [address("/api/todos/2")] });
    const tick = press("/api/todos/2", "Tick", { method: "PATCH", schema: { type: "object", properties: { isDone: { type: "boolean" } } }, inputs: literals({ isDone: true }) });
    rendered = await render({ path: "/todos/2", collections: { "/api/todos": todos }, pages: { "/todos/{id}": { title: "Task", children: [reading, archive, tick] } } });
    let finish: () => void = () => {};
    rendered.answer("/api/todos/2/archive", () => new Promise<Response>((resolve) => (finish = () => resolve(new Response(null, { status: 204 })))));
    const before = rendered.exchanges.length;
    await rendered.click(rendered.parts("button")[0]);
    await rendered.click(rendered.parts("button")[1]);
    expect(rendered.requests.filter((request) => request.startsWith("PATCH"))).toEqual([]);
    // The archive changes the record, and with it its validator, before it answers.
    await fetch("/api/todos/2", { method: "PATCH", body: JSON.stringify({ text: "Archived" }) });
    finish();
    await rendered.settle();
    const [, read, write] = rendered.exchanges.slice(before).filter((each) => each.request === "GET /api/todos/2" || each.request === "PATCH /api/todos/2");
    expect([read.request, write.request, write.ifMatch === read.etag, rendered.parts("mutation-failure")]).toEqual(["GET /api/todos/2", "PATCH /api/todos/2", true, []]);
  });
});
