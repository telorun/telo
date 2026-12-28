// @vitest-environment jsdom
import { ChatApi } from "../src/browser/chat/chat-protocol.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, type Rendered } from "./harness.js";
import { address, buttonOf, call, literals, navigateTo, listingNode, promptOf, queryNode, reportForm, reportResult, reportSchema } from "./spec-nodes.js";
import { boundTo } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  vi.restoreAllMocks();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const row = (...path: string[]) => boundTo("row", ...path);
const input = (...path: string[]) => boundTo("input", ...path);

const conversations = [
  { id: "cnv_x", title: "Old name" },
  { id: "cnv_y", title: "Another" },
];
const conversationSchema = { type: "object", required: ["id"], properties: { id: { type: "string" }, title: { type: "string", title: "Title", minLength: 1 } } };

/** A listing over the conversations collection, one row action over `row`. */
const conversationList = (entry: Record<string, unknown>, columns: unknown[] = [{ header: "Title", value: row("title"), present: { type: "string" } }]) =>
  listingNode({
    schema: conversationSchema,
    basePath: "/api/chat/conversations",
    columns,
    rowStyle: undefined,
    create: undefined,
    edit: undefined,
    delete: false,
    sort: { sortable: [], initial: null },
    rowActions: [entry],
  });

const showConversations = (children: unknown[], answers: Parameters<typeof render>[0]["answers"] = {}) =>
  render({
    path: "/",
    answers,
    collections: { "/api/chat/conversations": conversations },
    pages: { "/": { title: "Chat", children: children as never } },
  });

const reads = (r: Rendered, path: string) => r.requests.filter((request) => request.startsWith(`GET ${path}`)).length;
const confirmation = () => document.querySelector<HTMLElement>('[data-surface="confirmation"]');
const confirming = () => confirmation()?.querySelector<HTMLButtonElement>('[data-telo-part="submit"]') as HTMLButtonElement;

describe("addresses", () => {
  it("draws a column's address from the row and moves within the application on it", async () => {
    const column = { header: "Title", value: row("title"), present: { type: "string" }, to: navigateTo(address("/", {}, { conversation: row("id") })) };
    rendered = await showConversations([listingNode({ schema: conversationSchema, basePath: "/api/chat/conversations", columns: [column], rowStyle: undefined, delete: false, create: undefined, edit: undefined, sort: { sortable: [], initial: null } })]);
    const links = rendered.parts("link");
    expect(links.map((link) => [link.getAttribute("href"), link.textContent, link.getAttribute("target")])).toEqual([
      ["/?conversation=cnv_x", "Old name", null],
      ["/?conversation=cnv_y", "Another", null],
    ]);
    expect(await rendered.click(links[0])).toBe(true);
    expect(window.location.search).toBe("?conversation=cnv_x");
    expect(rendered.reloads).toBe(0);
  });

  it("draws an address that does not resolve as text, and reports it once", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    rendered = await render({
      path: "/",
      pages: { "/": { title: "Home", children: [{ type: "link", text: "Open", to: navigateTo(address("/open/{id}", { id: boundTo("query", "id") })) }] as never } },
    });
    expect(rendered.parts("link")).toEqual([]);
    expect(rendered.part("text").textContent).toBe("Open");
    expect(report.mock.calls.filter(([line]) => String(line).startsWith("ERR_UI_ADDRESS_UNRESOLVED"))).toHaveLength(1);
  });

  it.each(["https://elsewhere.example/conversations", "//elsewhere.example/conversations", "/\\elsewhere.example"])("sends nothing for a collection at %s", async (basePath) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rendered = await showConversations([listingNode({ schema: conversationSchema, basePath, columns: [], rowStyle: undefined, delete: false, create: undefined, edit: undefined, sort: { sortable: [], initial: null } })]);
    expect(rendered.container.textContent).toContain("ERR_UI_ADDRESS_UNRESOLVED");
    expect(rendered.requests.filter((request) => request.includes("elsewhere"))).toEqual([]);
  });

  it("sends nothing for a chat whose endpoint is another host", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sent: unknown[] = [];
    const host = { fetch: (input: unknown) => (sent.push(input), Promise.resolve(new Response("{}"))) };
    const api = new ChatApi(() => host as never, "", "//elsewhere.example", (key) => key);
    await expect(api.fetch("/conversations")).rejects.toMatchObject({ code: "ERR_UI_ADDRESS_UNRESOLVED" });
    expect(sent).toEqual([]);
  });

  it("keeps a node's state across a move to the page already shown", async () => {
    rendered = await render({
      path: "/",
      pages: { "/": { title: "Reports", children: [reportForm(), { type: "link", text: "Again", to: navigateTo(address("/", {}, { page: { value: 2 } })) }] as never } },
    });
    await rendered.enter(rendered.part("input"), "2026-09");
    const pageReads = reads(rendered, "/_telo/ui/page");
    expect(await rendered.click(rendered.part("link"))).toBe(true);
    expect(window.location.search).toBe("?page=2");
    expect((rendered.part("input") as HTMLInputElement).value).toBe("2026-09");
    expect(reads(rendered, "/_telo/ui/page")).toBe(pageReads);
  });
});

describe("a query over an address", () => {
  it("sends nothing for a url that does not resolve, and draws its failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const url = address("/api/reports/{id}", { id: boundTo("query", "id") });
    rendered = await render({ path: "/", pages: { "/": { title: "Home", children: [queryNode({}, { url, query: { id: { type: "string" } } })] } } });
    expect(rendered.part("query").getAttribute("data-state")).toBe("error");
    expect(rendered.parts("value")[0].textContent).toBe("ERR_UI_ADDRESS_UNRESOLVED");
    expect(rendered.requests.filter((request) => request.includes("/api/reports"))).toEqual([]);
  });
});

describe("a request target", () => {
  const renaming = (method: "PATCH" | "DELETE") =>
    call("/", "Rename", method === "PATCH" ? conversationSchema : { type: "object", required: ["id"], properties: { id: { type: "string" } } }, {
      method,
      url: address("/api/chat/conversations/{id}", { id: input("id") }),
      consumed: ["id"],
      inputs: { id: row("id"), ...(method === "PATCH" ? { title: boundTo("prompt", "title") } : {}) },
      ...(method === "PATCH" ? { prompt: promptOf(conversationSchema, ["title"]) } : {}),
    });

  it("sends a rename without the consumed id, and reads the listing and the record at the path again", async () => {
    const item = vi.fn(({ method }: { method: string }) => (method === "PATCH" ? new Response(null, { status: 204 }) : json({ id: "cnv_x", title: "Old name" })));
    const reader = queryNode(
      { content: [{ type: "value", value: boundTo("data", "title"), present: { type: "string" } }] },
      { schema: conversationSchema, url: address("/api/chat/conversations/cnv_x") },
    );
    rendered = await showConversations([conversationList(renaming("PATCH")), reader], { "/api/chat/conversations/cnv_x": item });
    const listed = reads(rendered, "/api/chat/conversations?");
    const read = reads(rendered, "/api/chat/conversations/cnv_x");
    await rendered.click(rendered.parts("row-action")[0]);
    await rendered.enter((confirmation() as HTMLElement).querySelector('[data-telo-part="input"]') as Element, "New name");
    await rendered.click(confirming());
    expect(rendered.sent.map((each) => [each.request, each.contentType, each.body])).toEqual([
      ["PATCH /api/chat/conversations/cnv_x", "application/json", { title: "New name" }],
    ]);
    expect(reads(rendered, "/api/chat/conversations?")).toBe(listed + 1);
    expect(reads(rendered, "/api/chat/conversations/cnv_x")).toBe(read + 1);
  });

  it("sends a delete with no body and no content type", async () => {
    const calls: RequestInit[] = [];
    rendered = await showConversations([conversationList(renaming("DELETE"))], { "/api/chat/conversations/cnv_x": () => new Response(null, { status: 204 }) });
    const through = globalThis.fetch;
    globalThis.fetch = ((target: RequestInfo | URL, init?: RequestInit) => (init?.method === "DELETE" && calls.push(init), through(target, init))) as typeof fetch;
    await rendered.click(rendered.parts("row-action")[0]);
    expect(calls).toHaveLength(1);
    expect([calls[0].method, calls[0].body, new Headers(calls[0].headers).get("content-type")]).toEqual(["DELETE", undefined, null]);
  });
});

describe("a success with no body", () => {
  const send = async (overrides: Record<string, unknown>) => {
    rendered = await render({
      path: "/",
      answers: { "/api/reports": () => new Response(null, { status: 204 }) },
      pages: { "/": { title: "Reports", children: [buttonOf(call("/api/reports", "Generate", reportSchema, { inputs: literals({ month: "2026-09" }), ...overrides }))] } },
    });
    await rendered.click(rendered.part("button"));
    return rendered;
  };

  it("is a success when nothing reads the answer", async () => {
    const r = await send({});
    expect(r.parts("mutation-failure")).toEqual([]);
    expect(r.parts("error")).toEqual([]);
  });

  it("is ERR_UI_RESPONSE_INVALID when the result tree reads it", async () => {
    const r = await send({ result: reportResult() });
    expect(r.part("mutation-failure").querySelector('[data-telo-part="value"]')?.textContent).toBe("ERR_UI_RESPONSE_INVALID");
  });
});

