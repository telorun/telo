// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boundTo } from "./delegated-support.js";
import { render, type Rendered } from "./harness.js";
import { address, editFormNode, formNode, memoryState, openPageAt, recordEditPage } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const record = { type: "object", required: ["id"], properties: { id: { type: "string" }, name: { type: "string" }, about: { type: "string" } } };
const offered = { value: { root: "row", path: ["id"] }, label: boundTo("row", "name"), hint: boundTo("row", "about"), pageSize: 2 };
const people = [
  { id: "ada", name: "Ada", about: "Writes engines" },
  { id: "alan", name: "Alan", about: "Breaks codes" },
  { id: "grace", name: "Grace", about: "Writes compilers" },
];
const route = { type: "endpoint", schema: record, ...offered, query: {}, url: address("/api/people") };
/** Two to a page, narrowed by `search`. */
const answering = ({ url }: { url: URL }) => {
  const search = url.searchParams.get("search") ?? "";
  const matching = people.filter((each) => each.name.toLowerCase().includes(search.toLowerCase()));
  const at = Number(url.searchParams.get("cursor") ?? 0);
  return json({ choices: matching.slice(at, at + 2), next: at + 2 < matching.length ? String(at + 2) : null });
};

const schema = { type: "object", required: ["team"], properties: { team: { type: "array", minItems: 1, items: { type: "string" } } } };
const choice = (options: unknown = route) => ({ type: "choice", property: "team", label: "Team", description: null, labels: [], control: "auto", options });
const form = (field: unknown = choice(), overrides: Record<string, unknown> = {}) => formNode("/api/teams", { schema, afterSubmit: "keep", state: memoryState([]), fields: [field], ...overrides });
const show = (node: unknown = form(), collections: Record<string, Record<string, unknown>[]> = {}) =>
  render({ path: "/", collections: { "/api/teams": [], ...collections }, answers: { "/api/people": answering } as never, pages: { "/": { title: "Teams", children: [node as never] } } });

const box = () => rendered!.part("search-input") as HTMLInputElement;
const chips = () => rendered!.parts("chip").map((chip) => chip.textContent);
const entries = () => rendered!.parts("combobox-item").map((item) => item.querySelector("span")!.textContent);
const removes = () => rendered!.parts("chip-remove");
const posted = () => rendered!.sent.filter((each) => each.request.startsWith("POST ")).map((each) => each.body);
const reads = () => rendered!.requests.filter((each) => each.startsWith("GET /api/people"));

const key = async (element: Element, name: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
  await act(async () => void element.dispatchEvent(event));
  await rendered!.settle();
  return event;
};
/** Opens the list and presses each named entry. */
const pick = async (...names: string[]) => {
  await rendered!.click(box());
  for (const name of names) await rendered!.click(rendered!.parts("combobox-item").find((item) => item.querySelector("span")!.textContent === name)!);
};
/** What is typed is sent after a pause: waited for, not slept through. */
const listed = (names: string[]) => vi.waitFor(() => expect(entries()).toEqual(names));

describe("a list field chosen from a list", () => {
  it("draws the chosen values as chips in the order chosen, which is the order sent", async () => {
    rendered = await show();
    await pick("Alan", "Ada");
    expect(chips()).toEqual(["Alan", "Ada"]);
    expect(box().getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)!.textContent)).toEqual(["Alan", "Ada"]);
    await rendered.click(rendered.part("submit"));
    expect(posted()).toEqual([{ team: ["alan", "ada"] }]);
  });

  it("takes off only the value whose button is pressed, the focus going to its place, then the one before, then the box", async () => {
    rendered = await show();
    await pick("Ada", "Alan", "More", "Grace");
    expect(removes().map((button) => [button.getAttribute("aria-label"), button.tabIndex])).toEqual([["Remove Ada", -1], ["Remove Alan", -1], ["Remove Grace", -1]]);
    await rendered.click(removes()[1]!);
    expect(chips()).toEqual(["Ada", "Grace"]);
    expect(document.activeElement).toBe(removes()[1]);
    await rendered.click(removes()[1]!);
    expect(document.activeElement).toBe(removes()[0]);
    await rendered.click(removes()[0]!);
    expect(document.activeElement).toBe(box());
  });

  it("is moved through and emptied by Backspace, the arrows and Delete", async () => {
    rendered = await show();
    await pick("Ada", "Alan", "More", "Grace");
    await key(box(), "Escape");
    await rendered.focus(box());
    await key(box(), "Backspace");
    expect(chips()).toEqual(["Ada", "Alan"]);
    await key(box(), "ArrowLeft");
    expect(document.activeElement).toBe(removes()[1]);
    await key(removes()[1]!, "ArrowLeft");
    expect(document.activeElement).toBe(removes()[0]);
    await key(removes()[0]!, "ArrowRight");
    await key(removes()[1]!, "ArrowRight");
    expect(document.activeElement).toBe(box());
    await key(box(), "ArrowLeft");
    await key(removes()[1]!, "Delete");
    expect(chips()).toEqual(["Ada"]);
  });

  it("sends nothing on Enter over typed text that finds nothing, and submits once on Enter with the list closed and nothing typed", async () => {
    rendered = await show();
    await pick("Ada");
    await rendered.focus(box());
    await rendered.enter(box(), "zzz");
    await vi.waitFor(() => expect(rendered!.part("picker-empty").textContent).toBe("Nothing found."));
    expect((await key(box(), "Enter")).defaultPrevented).toBe(true);
    expect([posted(), chips()]).toEqual([[], ["Ada"]]);
    // Leaving the box closes the list and clears what was typed.
    await rendered.focus(rendered.part("submit"));
    expect(box().value).toBe("");
    await rendered.focus(box());
    await key(box(), "Enter");
    expect(posted()).toEqual([{ team: ["ada"] }]);
  });

  it("leaves Enter to an input method that is composing", async () => {
    rendered = await show();
    await rendered.click(box());
    await key(box(), "ArrowDown");
    await key(box(), "Enter", { isComposing: true });
    expect([chips(), posted()]).toEqual([[], []]);
  });

  it("sends what is typed to a source that searches, and reads one more page for More", async () => {
    rendered = await show();
    await rendered.click(box());
    expect(entries()).toEqual(["Ada", "Alan", "More"]);
    await rendered.click(rendered.parts("combobox-item")[2]!);
    expect(entries()).toEqual(["Ada", "Alan", "Grace"]);
    expect(reads()).toEqual(["GET /api/people?limit=2", "GET /api/people?limit=2&cursor=2"]);
    await rendered.enter(box(), "gra");
    await listed(["Grace"]);
    expect(reads().at(-1)).toBe("GET /api/people?search=gra&limit=2");
    await key(box(), "Enter");
    expect(chips()).toEqual(["Grace"]);
  });

  it("narrows what was read, by label and hint, over a source that searches nothing", async () => {
    const source = { type: "collection", schema: record, ...offered, pageSize: 25, basePath: "/api/folk", filters: {} };
    rendered = await show(form(choice(source)), { "/api/folk": people });
    await rendered.click(box());
    const before = rendered.requests.length;
    await rendered.enter(box(), "COMPIL");
    expect(entries()).toEqual(["Grace"]);
    expect(rendered.requests.length).toBe(before);
  });

  it("holds an edit's stored values as chips before the list is opened", async () => {
    const edit = editFormNode("/api/teams", { schema, fields: [choice()], state: memoryState([]) });
    rendered = await render({
      path: "/teams/1",
      collections: { "/api/teams": [{ id: 1, team: ["alan", "ada"] }] },
      answers: { "/api/people": answering } as never,
      pages: { "/teams/{id}": recordEditPage("/api/teams", schema, edit as never) },
    });
    expect([chips(), rendered.parts("combobox-content")]).toEqual([["Alan", "Ada"], []]);
  });

  it("marks the box and its input invalid with what is wrong", async () => {
    rendered = await show();
    await rendered.click(rendered.part("submit"));
    expect([rendered.part("chips").dataset.invalid, box().getAttribute("aria-invalid"), posted()]).toEqual(["true", "true", []]);
  });

  it("is what an input field with a select over a list draws too", async () => {
    const listedValues = { type: "object", properties: { team: { type: "array", items: { enum: ["red", "green", "blue"] } } } };
    const input = { type: "input", property: "team", label: "Team", description: null, labels: [], control: "select" };
    rendered = await show(form(input, { schema: listedValues }));
    await pick("blue", "red");
    expect(chips()).toEqual(["blue", "red"]);
    await rendered.enter(box(), "gre");
    expect(entries()).toEqual(["green"]);
    await key(box(), "Enter");
    await rendered.click(removes()[0]!);
    await rendered.click(rendered.part("submit"));
    // Listed values are sent in the order the model lists them.
    expect(posted()).toEqual([{ team: ["red", "green"] }]);
  });
});

describe("Enter in a box of chips", () => {
  type Person = { id: string; name: string; about: string };
  /** A route that answers these whatever is searched for, each answer released by hand when `held`. */
  const ignoring = (rows: Person[], held: (() => void)[] = []) => async ({ url }: { url: URL }) => {
    if (url.searchParams.has("search") && held.length > 0) await new Promise<void>((release) => (held[0] = release));
    return json({ choices: rows, next: null });
  };
  const permissions: Person[] = [
    { id: "users.read", name: "users.read", about: "See people" },
    { id: "billing.read", name: "billing.read", about: "See invoices" },
  ];
  const over = (answers: (request: { url: URL }) => Response | Promise<Response>) =>
    render({ path: "/", collections: { "/api/teams": [] }, answers: { "/api/people": answers } as never, pages: { "/": { title: "Teams", children: [form(choice({ ...route, pageSize: 25 })) as never] } } });
  const highlighted = () => rendered!.parts("combobox-item").filter((item) => item.hasAttribute("aria-selected") && item.getAttribute("aria-selected") === "true").map((item) => item.querySelector("span")!.textContent);
  /** Types, and waits until the answer for exactly that is drawn. */
  const search = async (text: string) => {
    await rendered!.focus(box());
    await rendered!.enter(box(), text);
    await vi.waitFor(() => expect([reads().at(-1), rendered!.parts("chips")[0]!.getAttribute("aria-busy")]).toEqual([`GET /api/people?search=${text}&limit=25`, null]));
    await rendered!.settle();
  };

  it("adds the first option holding the text, though the source answers others before it", async () => {
    rendered = await over(ignoring(permissions));
    await search("billing");
    expect(highlighted()).toEqual(["billing.read"]);
    await key(box(), "Enter");
    expect([chips(), posted()]).toEqual([["billing.read"], []]);
  });

  it("adds and submits nothing where no option holds the text, until the arrows highlight one", async () => {
    rendered = await over(ignoring(permissions));
    await search("zzz");
    expect(highlighted()).toEqual([]);
    expect((await key(box(), "Enter")).defaultPrevented).toBe(true);
    expect([chips(), posted()]).toEqual([[], []]);
    await key(box(), "ArrowDown");
    await key(box(), "Enter");
    expect(chips()).toEqual(["users.read"]);
  });

  it("leaves a source's own match to the arrows when neither its label nor its hint holds the text", async () => {
    rendered = await over(ignoring([{ id: "ny", name: "New York", about: "East coast" }]));
    await search("nyc");
    expect(highlighted()).toEqual([]);
    await key(box(), "Enter");
    expect(chips()).toEqual([]);
    await key(box(), "ArrowDown");
    await key(box(), "Enter");
    expect(chips()).toEqual(["New York"]);
  });

  it("adds an option whose hint alone holds the text", async () => {
    rendered = await over(ignoring(permissions));
    await search("invoices");
    expect(highlighted()).toEqual(["billing.read"]);
    await key(box(), "Enter");
    expect(chips()).toEqual(["billing.read"]);
  });

  it("takes no chosen value off when its own label is typed, and adds no other", async () => {
    rendered = await over(ignoring([...permissions, { id: "billing.read.all", name: "billing.read.all", about: "Every invoice" }]));
    await pick("billing.read");
    await search("billing.read");
    expect(highlighted()).toEqual([]);
    await key(box(), "Enter");
    expect([chips(), posted()]).toEqual([["billing.read"], []]);
  });

  it("sends a search still waiting for the pause at once, adding nothing until it is answered", async () => {
    rendered = await over(ignoring(permissions));
    await rendered.focus(box());
    await rendered.click(box());
    const before = reads().length;
    await rendered.enter(box(), "billing");
    expect(reads().length).toBe(before);
    expect((await key(box(), "Enter")).defaultPrevented).toBe(true);
    expect([reads().slice(before), chips(), posted()]).toEqual([["GET /api/people?search=billing&limit=25"], [], []]);
    await key(box(), "Enter");
    expect([reads().filter((each) => each.includes("search=")).length, chips()]).toEqual([1, ["billing.read"]]);
  });

  it("highlights nothing while the answer drawn is an older one", async () => {
    const held: (() => void)[] = [() => {}];
    rendered = await over(ignoring(permissions, held));
    await rendered.click(box());
    await rendered.enter(box(), "billing");
    await key(box(), "Enter");
    expect([entries(), highlighted()]).toEqual([["users.read", "billing.read"], []]);
    await key(box(), "Enter");
    expect(chips()).toEqual([]);
    await act(async () => held[0]!());
    await rendered.settle();
    expect(highlighted()).toEqual(["billing.read"]);
  });
});

describe("keys that would take more than was meant", () => {
  it("removes no chip by a Backspace held past the cleared text", async () => {
    rendered = await show();
    await pick("Ada", "Alan");
    await rendered.focus(box());
    await key(box(), "Backspace", { repeat: true });
    expect(chips()).toEqual(["Ada", "Alan"]);
    await key(box(), "Backspace");
    expect(chips()).toEqual(["Ada"]);
  });

  it("closes what lists nothing on Escape, leaving the drawer around it for a second one", async () => {
    const drawer = { type: "drawer", side: "end", size: "md", modal: true, dismiss: { escape: true, outside: true, closeButton: true } };
    rendered = await render({
      path: "/",
      collections: { "/api/teams": [] },
      answers: { "/api/people": answering } as never,
      pages: {
        "/": { title: "Home", children: [{ type: "link", text: "Open", to: openPageAt(address("/team"), drawer) }] as never },
        "/team": { title: "Team", children: [form() as never] },
      },
    });
    await rendered.click(rendered.part("link"));
    await rendered.focus(box());
    await rendered.enter(box(), "zzz");
    await vi.waitFor(() => expect(rendered!.part("picker-empty").textContent).toBe("Nothing found."));
    await rendered.escape();
    expect([rendered.parts("surface").length, rendered.parts("picker-empty").length, box().value]).toEqual([1, 0, ""]);
    await rendered.escape();
    expect(rendered.parts("surface")).toEqual([]);
  });
});
