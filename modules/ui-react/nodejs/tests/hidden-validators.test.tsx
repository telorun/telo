// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, type Rendered } from "./harness.js";
import { address, buttonOf, call, editFormNode, literals, queryNode, recordQuery } from "./spec-nodes.js";
import { boundTo } from "./delegated-support.js";

let rendered: Rendered | undefined;
const platformFetch = globalThis.fetch;
afterEach(() => {
  rendered?.unmount();
  globalThis.fetch = platformFetch;
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const row = { id: 7, text: "Write the plan", isDone: false };

/** Task 7's page, its edit form drawn only while the gate says so, and a button writing the record from outside the form. */
async function taskPage() {
  const gate = { shown: true };
  const done = buttonOf(call("/api/todos/7", "Done", { type: "object", properties: { isDone: { type: "boolean" } } }, { method: "PATCH", inputs: literals({ isDone: true }) }));
  const form = { ...recordQuery([editFormNode()]), visible: boundTo("data", "shown") };
  const opened = await render({
    path: "/todos/7",
    required: ["text"],
    collections: { "/api/todos": [row] },
    answers: { "/api/gate": () => json({ authorized: true, shown: gate.shown }) },
    pages: {
      "/todos/{id}": {
        title: "Task",
        children: [queryNode({ content: [form] }, { id: "gate", url: address("/api/gate"), reloadOn: ["focus"] }), done],
      },
    },
  });
  const focus = async (shown: boolean) => {
    gate.shown = shown;
    await act(async () => window.dispatchEvent(new Event("focus")));
    await opened.settle();
  };
  const patches = () => opened.exchanges.filter((each) => each.request === "PATCH /api/todos/7");
  return { opened, focus, patches };
}

/** Another session's change to task 7, which nothing in this tab announces; the ETag it was answered with. */
const elsewhere = async (change: Record<string, unknown>) => (await fetch("/api/todos/7", { method: "PATCH", body: JSON.stringify(change) })).headers.get("etag");
const stored = async () => await (await fetch("/api/todos/7")).json();

describe("a record's validator while the form reading it is hidden", () => {
  it("sends no If-Match for a write made elsewhere, and a save pressed while the record is read again waits for that read", async () => {
    const { opened, focus, patches } = await taskPage();
    rendered = opened;
    await focus(false);
    await opened.click(opened.part("button"));
    expect(patches().map((each) => each.ifMatch)).toEqual([null]);
    // Shown again, the form reads the record the write changed; a save pressed before the read answers waits for it.
    const answers: ((response: Response) => void)[] = [];
    const platform = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") !== "GET" || !String(input).endsWith("/api/todos/7")) return platform(input, init);
      return new Promise<Response>((resolve) => answers.push((response) => void platform(input, init).then(resolve)));
    }) as typeof fetch;
    await focus(true);
    await opened.enter(opened.part("input"), "Rewrite the plan");
    await opened.click(opened.part("submit"));
    await act(async () => answers.shift()?.(new Response()));
    await opened.settle();
    const read = opened.exchanges.findLast((each) => each.request === "GET /api/todos/7");
    expect(patches().map((each) => each.ifMatch)).toEqual([null, read?.etag]);
    expect(read?.etag).not.toBe(opened.exchanges.find((each) => each.request === "GET /api/todos/7")?.etag);
  });

  it("reads the record again as the form is shown, so a save goes against what the form now draws", async () => {
    const { opened, focus, patches } = await taskPage();
    rendered = opened;
    await focus(false);
    await elsewhere({ text: "Someone else's plan", priority: 3 });
    await focus(true);
    expect((opened.part("input") as HTMLInputElement).value).toBe("Someone else's plan");
    const read = opened.exchanges.findLast((each) => each.request === "GET /api/todos/7");
    await opened.enter(opened.part("input"), "My plan");
    await opened.click(opened.part("submit"));
    expect([patches().at(-1)?.ifMatch, opened.parts("error-code")]).toEqual([read?.etag, []]);
  });

  it("refuses a save over a field another session changed while the form was hidden, and takes it on a second press", async () => {
    const { opened, focus, patches } = await taskPage();
    rendered = opened;
    const first = opened.exchanges.find((each) => each.request === "GET /api/todos/7");
    await opened.enter(opened.part("input"), "My plan");
    await focus(false);
    const theirs = await elsewhere({ text: "Someone else's plan" });
    await focus(true);
    await opened.click(opened.part("submit"));
    expect([patches().at(-1)?.ifMatch, opened.part("error-code").textContent, (opened.part("input") as HTMLInputElement).value, (await stored()).text]).toEqual([
      first?.etag,
      "ERR_CRUD_PRECONDITION_FAILED",
      "My plan",
      "Someone else's plan",
    ]);
    await opened.click(opened.part("submit"));
    expect([patches().at(-1)?.ifMatch, opened.parts("error-code"), (await stored()).text]).toEqual([theirs, [], "My plan"]);
  });

  it("saves at once over a change another session made to another field while the form was hidden, and the server holds both", async () => {
    const { opened, focus, patches } = await taskPage();
    rendered = opened;
    await opened.enter(opened.part("input"), "My plan");
    await focus(false);
    const theirs = await elsewhere({ priority: 3 });
    await focus(true);
    await opened.click(opened.part("submit"));
    expect([patches().at(-1)?.ifMatch, opened.parts("error-code"), await stored()]).toMatchObject([theirs, [], { text: "My plan", priority: 3 }]);
  });
});
