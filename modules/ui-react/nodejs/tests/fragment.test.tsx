// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, uiText, wire, type Rendered } from "./harness.js";
import { boundTo, equalsTo, expressionOf } from "./delegated-support.js";
import { address, buttonOf, call, component, dialogSurface, formNode, navigateTo, openPageAt, queryNode } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** A text as `Ui.SpecNode` writes it, which is what a server other than the page's own answers. */
const written = (text: unknown, lang = "und") => ({ text, context: null, lang, computed: false });
const text = (words: unknown, more: Record<string, unknown> = {}) => ({ type: "text", text: typeof words === "string" ? written(words) : words, fill: false, ...more });
const fragment = (path: string, queryParams: Record<string, unknown> = {}) => ({ type: "fragment", url: address(path, {}, queryParams), fill: false });
const go = (label: string, query: Record<string, unknown>) => ({ type: "link", text: label, to: navigateTo(address("/", {}, query)), button: null });
const show = (children: unknown[], more: Record<string, unknown> = {}) =>
  render({ path: "/", ...more, pages: { "/": { title: "Home", query: { region: { type: "string" } }, children: children as never }, ...((more.pages as object) ?? {}) } });
const states = () => rendered!.parts("fragment").map((each) => each.dataset.state);
const said = (part: string) => rendered!.parts(part).filter((each) => each.closest('[style*="display: none"]') === null).map((each) => each.textContent);

/** A server whose answers the test hands out by address, in any order. */
function held() {
  const waiting: { url: string; respond: (response: Response) => void; signal?: AbortSignal | null }[] = [];
  return {
    respond: ({ url, init }: { url: URL; init?: RequestInit }) => new Promise<Response>((respond) => waiting.push({ url: url.pathname + url.search, respond, signal: init?.signal })),
    waiting: () => waiting.map(({ url, signal }) => [url, signal?.aborted === true]),
    async answer(url: string, response: Response) {
      const at = waiting.findIndex((each) => each.url === url);
      const [found] = waiting.splice(at, 1);
      await act(async () => found!.respond(response));
      await rendered!.settle();
    },
  };
}

/** A button whose write says that what `path` answers has changed. */
const refreshing = (path: string) => ({ ...buttonOf(call("/api/refresh", "Refresh", { type: "object" }, { invalidates: [address(path)] })) });

describe("a fragment", () => {
  it("draws what its address answers over the roots it stands in, and what it holds binds roots, forms and conditions of its own", async () => {
    const failing = queryNode({ content: [], failure: [{ type: "value", value: boundTo("error", "code"), present: { type: "string" }, labels: [], fill: false }] }, { id: "failing", url: address("/api/denied") });
    const answer = [
      text({ text: written("Region {$region}, week {$year}"), values: { region: boundTo("query", "region"), year: boundTo("data", "year") } }),
      text(uiText("loading"), { style: "muted" }),
      text("Only in the north", { visible: equalsTo(boundTo("query", "region"), "North") }),
      text("Only in the south", { visible: equalsTo(boundTo("query", "region"), "South") }),
      wire(formNode("/api/notes")),
      wire(failing),
    ];
    const outer = queryNode({ content: [fragment("/api/nodes", { year: expressionOf("data.year") })] }, { url: address("/api/account"), query: { region: { type: "string" } }, schema: { type: "object", properties: { year: { type: "integer" } } } });
    rendered = await show([outer], {
      path: "/?region=North",
      collections: { "/api/notes": [] },
      answers: { "/api/account": () => json({ year: 7 }), "/api/nodes": () => json({ children: answer }), "/api/denied": () => json({ code: "ERR_ACME_DENIED" }, 403) },
    });
    expect(rendered.requests).toContain("GET /api/nodes?year=7");
    expect(states()).toEqual(["idle"]);
    expect(said("text")).toEqual(["Region North, week 7", "Loading…", "Only in the north"]);
    expect(said("value")).toEqual(["ERR_ACME_DENIED"]);
    const entry = rendered.part("form").querySelector("input")!;
    await rendered.enter(entry, "Hello");
    await act(async () => rendered!.part("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await rendered.settle();
    expect(rendered.sent).toMatchObject([{ request: "POST /api/notes", body: { text: "Hello" } }]);
  });

  it("draws a component whose file the page serves, and in place of anything it cannot draw says why, the rest standing", async () => {
    const Pill = ({ label }: { label: string }) => <b data-fixture="pill">{label}</b>;
    const served = component("Pill", { label: boundTo("query", "region") });
    const children = [
      served,
      { ...component("Unserved"), module: { digest: "f".repeat(64), name: "nowhere.js" } },
      { ...component("Foreign"), abi: "ui_react-0" },
      { type: "hologram", fill: false },
      { type: "grid", cells: 3, fill: false },
      { type: "stack", children: [text("Beside"), null, { type: "columns", children: "none", press: null, fill: false }], press: null, fill: false },
      "words",
    ];
    rendered = await show([fragment("/api/nodes")], {
      path: "/?region=North",
      loadModule: async (url: string) => {
        if (url === `/_telo/ui/assets/${"c".repeat(64)}/components.js`) return { Pill };
        throw new TypeError(`Failed to fetch dynamically imported module: ${url}`);
      },
      answers: { "/api/nodes": () => json({ children }) },
    });
    expect(rendered.fixture("pill").textContent).toBe("North");
    expect(said("text")).toEqual(["Beside"]);
    expect(said("error-code")).toEqual([
      "ERR_UI_COMPONENT_LOAD_FAILED",
      "ERR_UI_COMPONENT_ABI_UNSUPPORTED",
      "ERR_UI_NODE_INVALID",
      "ERR_UI_NODE_INVALID",
      "ERR_UI_NODE_INVALID",
      "ERR_UI_NODE_INVALID",
      "ERR_UI_NODE_INVALID",
    ]);
  });

  it("keeps the last nodes, said to be stale, until the address it changed to answers or fails, and lets go of the read it supersedes", async () => {
    const server = held();
    const region = { region: boundTo("query", "region") };
    rendered = await show([fragment("/api/nodes", region), go("South", { region: { value: "South" } }), go("West", { region: { value: "West" } })], { path: "/?region=North", answers: { "/api/nodes": server.respond } });
    expect([states(), said("loading")]).toEqual([["loading"], ["Loading…"]]);
    await server.answer("/api/nodes?region=North", json({ children: [text("In the north")] }));
    expect([states(), said("text")]).toEqual([["idle"], ["In the north"]]);
    const [south, west] = rendered.parts("link").filter((each) => ["South", "West"].includes(each.textContent!));
    await rendered.click(south!);
    await rendered.click(west!);
    expect([states(), said("text")]).toEqual([["stale"], ["In the north"]]);
    expect(server.waiting()).toEqual([["/api/nodes?region=South", true], ["/api/nodes?region=West", false]]);
    // The superseded answer arrives, and is not drawn.
    await server.answer("/api/nodes?region=South", json({ children: [text("In the south")] }));
    expect(said("text")).toEqual(["In the north"]);
    await server.answer("/api/nodes?region=West", json({ code: "ERR_ACME_DOWN", detail: "Down." }, 503));
    // What was read answers another address, so the failure stands alone.
    expect([states(), said("text"), said("error-code"), said("query-stale")]).toEqual([["error"], [], ["ERR_ACME_DOWN"], []]);
  });

  it("keeps the nodes of a failed read of the same address with when they were read, until a failure says the viewer may no longer see them", async () => {
    let answer = () => json({ children: [text("In the north")] });
    const readAgain = async (next: () => Response) => {
      answer = next;
      await rendered!.click(rendered!.part("button"));
      await rendered!.settle();
    };
    rendered = await show([fragment("/api/nodes"), refreshing("/api/nodes")], { serverClock: () => "2026-12-02T10:00:00.000Z", timeZoneChoice: "Europe/Warsaw", answers: { "/api/nodes": () => answer(), "/api/refresh": () => new Response(null, { status: 204, headers: { "telo-clock-now": "2026-12-02T10:00:00.000Z" } }) } });
    await readAgain(() => json({ code: "ERR_ACME_DOWN", detail: "Down." }, 503));
    expect([states(), said("text"), said("error-code"), said("query-stale")]).toEqual([["stale"], ["In the north"], ["ERR_ACME_DOWN"], [`Last read ${new Intl.DateTimeFormat(["en"], { timeStyle: "short", timeZone: "Europe/Warsaw" }).format(new Date("2026-12-02T10:00:00Z"))}`]]);
    await readAgain(() => json({ code: "ERR_ACME_FORBIDDEN", detail: "No." }, 403));
    expect([states(), said("text"), said("error-code"), said("query-stale")]).toEqual([["error"], [], ["ERR_ACME_FORBIDDEN"], []]);
    // What a refusal withdrew is not brought back by a failure of another kind.
    await readAgain(() => json({ code: "ERR_ACME_DOWN", detail: "Down." }, 503));
    expect([states(), said("text")]).toEqual([["error"], []]);
  });

  it("says it is loading, not what it drew before, once a refusal has withdrawn that and another address is read", async () => {
    const server = held();
    const region = { region: boundTo("query", "region") };
    rendered = await show([fragment("/api/nodes", region), go("South", { region: { value: "South" } }), go("West", { region: { value: "West" } })], { path: "/?region=North", answers: { "/api/nodes": server.respond } });
    await server.answer("/api/nodes?region=North", json({ children: [text("In the north")] }));
    const [south, west] = ["South", "West"].map((label) => rendered!.parts("link").find((each) => each.textContent === label)!);
    await rendered.click(south!);
    await server.answer("/api/nodes?region=South", json({ code: "ERR_ACME_FORBIDDEN", detail: "No." }, 403));
    await rendered.click(west!);
    expect([states(), said("text"), said("loading")]).toEqual([["loading"], [], ["Loading…"]]);
    await server.answer("/api/nodes?region=West", json({ children: [text("In the west")] }));
    expect([states(), said("text")]).toEqual([["idle"], ["In the west"]]);
  });

  it("never draws again what the viewer may no longer see, whichever read follows, and draws what the same address answers next", async () => {
    let respond = (): Response | Promise<Response> => json({ children: [text("In the north")] });
    const readAgain = async (next: typeof respond, press: () => HTMLElement) => {
      respond = next;
      await rendered!.click(press());
      await rendered!.settle();
    };
    const link = (label: string) => () => rendered!.parts("link").find((each) => each.textContent === label)!;
    const refresh = () => rendered!.part("button");
    const by = { type: "fragment", url: address("/api/nodes/{region}", { region: boundTo("query", "region") }), fill: false };
    rendered = await show([by, go("North", { region: { value: "North" } }), go("West", { region: { value: "West" } }), go("Nowhere", {}), refreshing("/api/nodes/North")], { path: "/?region=North", answers: { "/api/nodes": () => respond(), "/api/refresh": () => new Response(null, { status: 204 }) } });
    const hangs = () => new Promise<Response>(() => {});
    const refused = () => json({ code: "ERR_ACME_FORBIDDEN", detail: "No." }, 403);
    const now = () => [states(), said("text")];
    await readAgain(refused, refresh);
    expect(now()).toEqual([["error"], []]);
    await readAgain(() => json({ children: [text("In the north, again")] }), refresh);
    expect(now()).toEqual([["idle"], ["In the north, again"]]);
    await readAgain(refused, refresh);
    await readAgain(hangs, link("West"));
    expect([...now(), said("loading")]).toEqual([["loading"], [], ["Loading…"]]);
    await readAgain(() => json({ children: [text("In the north")] }), link("North"));
    expect(now()).toEqual([["idle"], ["In the north"]]);
    // An address that does not resolve lets go of it as well.
    await readAgain(hangs, link("Nowhere"));
    await readAgain(hangs, link("West"));
    expect([...now(), said("loading")]).toEqual([["loading"], [], ["Loading…"]]);
  });

  it("loads no file but one of the application's assets, and says so in place of what names another", async () => {
    const digest = "c".repeat(64);
    const loaded: string[] = [];
    const elsewhere = [
      { digest: "../../../files", name: "uploaded.js" },
      { digest: "c".repeat(63), name: "components.js" },
      { digest: "C".repeat(64), name: "components.js" },
      { digest, name: "../../../../files/uploaded.js" },
      { digest, name: "chunks/../components.js" },
      { digest, name: "%2e%2e/%2E%2E/uploaded.js" },
      { digest, name: "..\\..\\files/uploaded.js" },
      { digest, name: ".\t./uploaded.js" },
      { digest, name: "/uploaded.js" },
    ];
    const icon = { type: "icon", icon: elsewhere[0], label: "shown", size: "md" };
    const children = [
      ...elsewhere.map((module) => ({ ...component("Pill"), module })),
      { ...component("Pill"), stylesheets: [elsewhere[0]] },
      wire({ ...refreshing("/api/nodes"), button: icon }),
      { ...component("Pill"), module: { digest, name: "chunks/components.js" } },
    ];
    rendered = await show([fragment("/api/nodes")], {
      loadModule: async (url: string) => {
        loaded.push(url);
        return { Pill: () => <b data-fixture="pill">Drawn</b> };
      },
      answers: { "/api/nodes": () => json({ children }) },
    });
    expect(said("error-code")).toEqual(Array(elsewhere.length + 2).fill("ERR_UI_NODE_INVALID"));
    expect([loaded, rendered.fixture("pill").textContent]).toEqual([[`/_telo/ui/assets/${digest}/chunks/components.js`], "Drawn"]);
    expect([...document.head.querySelectorAll("style")].some((style) => style.textContent!.includes("uploaded"))).toBe(false);
  });

  it("asks again for a component whose file could not be loaded where it is drawn next", async () => {
    let up = false;
    const loadModule = async () => {
      if (!up) throw new TypeError("Failed to fetch");
      return { Pill: () => <b data-fixture="pill">Drawn</b> };
    };
    const more = { loadModule, answers: { "/api/nodes": () => json({ children: [component("Pill")] }) } };
    rendered = await show([fragment("/api/nodes")], more);
    expect(said("error-code")).toEqual(["ERR_UI_COMPONENT_LOAD_FAILED"]);
    up = true;
    rendered.unmount();
    rendered = await show([fragment("/api/nodes")], more);
    expect([said("error-code"), rendered.fixture("pill").textContent]).toEqual([[], "Drawn"]);
  });

  it("tells its address the path the application is mounted under, and leaves it out at the root", async () => {
    const mounts: (string | null)[] = [];
    const answers = { "/api/nodes": ({ init }: { init?: RequestInit }) => (mounts.push(new Headers(init?.headers).get("telo-mount-path")), json({ children: [] })) };
    rendered = await show([fragment("/api/nodes")], { answers });
    rendered.unmount();
    rendered = await show([fragment("/api/nodes")], { path: "/", prefix: "/team", answers: { "/team/api/nodes": answers["/api/nodes"] } });
    expect(mounts).toEqual([null, "/team"]);
  });

  it("links by a page's name to where the application serves it, and says so where the link stands for a name it does not know, or that several pages have", async () => {
    const order = (page: string, label: string) => ({ type: "link", text: written(label), to: navigateTo({ path: { page }, pathParams: { orderId: { value: 42 } }, queryParams: {} } as never), button: null, fill: false });
    rendered = await show([fragment("/api/nodes")], {
      pageAddresses: { "Shop.orderPage": "/orders/{orderId}", "Shop.home": null },
      pages: { "/orders/{orderId}": { title: "Order", children: [{ type: "text", text: "An order", fill: false }] } },
      answers: { "/api/nodes": () => json({ children: [order("Shop.orderPage", "Open it"), order("Shop.gone", "Open that"), order("Shop.home", "Go home")] }) },
    });
    expect(said("error-code")).toEqual(["ERR_UI_PAGE_UNROUTED", "ERR_UI_PAGE_UNROUTED"]);
    expect(said("error-message")).toEqual([
      "the link 'Open that' names Shop.gone, which is in none of the application's routers. Add the page to one.",
      "the link 'Go home' names Shop.home, a name several pages or routers of the application have. Give each a name of its own, or write the address in the link.",
    ]);
    await rendered.click(rendered.parts("link").find((each) => each.textContent === "Open it")!);
    expect([window.location.pathname, said("text")]).toEqual(["/orders/42", ["An order"]]);
  });

  it("says why it has nothing to draw: a refused read, an answer that holds no nodes, an address outside the application", async () => {
    rendered = await show([fragment("/api/none"), fragment("/api/odd"), fragment("https://elsewhere.example/nodes")], {
      answers: { "/api/none": () => json({ code: "ERR_ACME_GONE", detail: "Gone." }, 404), "/api/odd": () => json({ nodes: [] }) },
    });
    expect(states()).toEqual(["error", "error", "error"]);
    expect(said("error-code")).toEqual(["ERR_ACME_GONE", "ERR_UI_RESPONSE_INVALID", "ERR_UI_ADDRESS_UNRESOLVED"]);
    expect(rendered.requests.filter((each) => each.includes("nodes"))).toEqual([]);
  });

  it("nests, and a node answered again keeps its place and what it read, wherever it now stands", async () => {
    const depth = (queue: string) =>
      queryNode({ content: [text({ text: written("{$queue}: {$depth}"), values: { queue: { value: queue }, depth: boundTo("data", "depth") } })], loading: [], failure: [] }, { id: "depth", url: address(`/api/depth/${queue}`), schema: { type: "object" } });
    const listed: Record<string, string[]> = { North: ["orders", "mail"], South: ["mail", "returns"] };
    rendered = await show([fragment("/api/view"), go("South", { region: { value: "South" } })], {
      path: "/?region=North",
      answers: {
        "/api/view": () => json({ children: [text("Queues"), fragment("/api/queues", { region: boundTo("query", "region") })] }),
        "/api/queues": ({ url }: { url: URL }) => json({ children: listed[url.searchParams.get("region")!]!.map(depth) }),
        "/api/depth": () => json({ depth: 4 }),
      },
    });
    expect(said("text")).toEqual(["Queues", "orders: 4", "mail: 4"]);
    await rendered.click(rendered.parts("link").at(-1)!);
    expect(said("text")).toEqual(["Queues", "mail: 4", "returns: 4"]);
    expect(rendered.requests.filter((each) => each.startsWith("GET /api/depth") || each === "GET /api/view")).toEqual(["GET /api/view", "GET /api/depth/orders", "GET /api/depth/mail", "GET /api/depth/returns"]);
  });

  it("holds the surface a page key of the address is opened in, once it answers", async () => {
    const surface = { ...dialogSurface, address: { name: "order" } };
    const server = held();
    rendered = await show([fragment("/api/nodes")], {
      path: "/?_telo.open.order=%2Forders",
      pages: { "/orders": { title: "Orders", children: [{ type: "text", text: "One order" }] } },
      answers: { "/api/nodes": server.respond },
    });
    expect([rendered.parts("surface"), window.location.search]).toEqual([[], "?_telo.open.order=%2Forders"]);
    await server.answer("/api/nodes", json({ children: [{ type: "link", text: written("Open"), to: openPageAt(address("/orders"), surface), button: null, fill: false }] }));
    expect(rendered.part("surface").textContent).toContain("One order");
  });
});
