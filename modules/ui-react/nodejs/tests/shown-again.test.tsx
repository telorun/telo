// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { createCollection } from "../../tests/__fixtures__/collection-api/collection.mjs";
import { boundTo } from "./delegated-support.js";
import { loadFixtureComponents, render, type Rendered } from "./harness.js";
import { address, component, dialogSurface, filterField, filtersNode, formNode, listingNode, memoryState, navigateTo, queryNode } from "./spec-nodes.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const people = [
  { id: 1, name: "Ada", team: "red" },
  { id: 2, name: "Alan", team: "red" },
  { id: 3, name: "Grace", team: "blue" },
];
const tasks = [
  { id: 1, text: "Plan", status: "open", owner: 1, priority: 1 },
  { id: 2, text: "Ship", status: "done", owner: 2, priority: 1 },
];
const peopleSource = (more: Record<string, unknown> = {}) => ({
  type: "collection",
  schema: { type: "object", properties: { id: { type: "integer" }, name: { type: "string" }, team: { type: "string" } } },
  value: { root: "row", path: ["id"] },
  label: boundTo("row", "name"),
  basePath: "/api/people",
  filters: {},
  pageSize: 10,
  search: { type: "filter", property: "name", operator: "contains" },
  ...more,
});
const tasksListing = (more: Record<string, unknown> = {}) =>
  listingNode({ basePath: "/api/tasks", schema: { type: "object", properties: { id: { type: "integer" }, text: { type: "string" }, owner: { type: "integer" }, status: { type: "string" } } }, rowStyle: undefined, create: null, edit: null, delete: false, columns: [{ header: "Task", value: boundTo("row", "text"), present: { type: "string" }, labels: [] }], ...more });
const content = { type: "value", value: boundTo("row", "text"), present: { type: "string" } };
const board = (more: Record<string, unknown> = {}, groups: Record<string, unknown> = { property: "status", values: "present", labels: [] }) => tasksListing({ columns: undefined, layout: { type: "board", content, reads: { groups } }, ...more });
const owned = { type: "object", properties: { owner: { type: "integer" }, team: { type: "string" } } };
const ownerForm = (field: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  formNode("/unused", { schema: owned, record: null, unsaved: "discard", afterSubmit: "keep", state: memoryState([]), fields: [{ property: "owner", label: "Owner", description: null, labels: [], options: peopleSource(), ...field }], ...more });
const choice = { type: "choice", control: "options" };
const picker = { type: "picker", surface: dialogSurface };

type Asked = { method: string; url: URL };
/** What the server answers instead of a read this names. */
type Refused = { reads: (asked: Asked) => boolean; status: number };

/** The nodes in a tab beside another, over the people, the tasks, `/api/account` and `/api/nodes`; `reads` names the reads counted and refused. */
async function open(children: unknown[], reads: Refused["reads"], path = "/") {
  let refused = 200;
  let counted = 0;
  /** A path's own answers, but for the counted reads while they are refused. */
  const served = (respond: (asked: Asked) => Response) => (asked: Asked) => {
    if (!reads(asked)) return respond(asked);
    counted += 1;
    return refused === 200 ? respond(asked) : json({ type: "about:blank", title: "Refused", status: refused, code: `ERR_${refused}`, detail: "Refused." }, refused);
  };
  const collection = (basePath: string, rows: Record<string, unknown>[]) => {
    const { handle } = createCollection(rows);
    return served(({ method, url }) => {
      const answer = handle({ method, path: url.pathname.slice(basePath.length), query: url.searchParams });
      return json(answer.body, answer.status);
    });
  };
  const page = await render({
    path,
    loadModule: loadFixtureComponents,
    answers: {
      "/api/people": collection("/api/people", people),
      "/api/tasks": collection("/api/tasks", tasks),
      "/api/account": served(() => json({ email: "ada" })),
      "/api/nodes": served(() => json({ children: [{ type: "text", text: { message: ["Queues"], lang: "und" }, fill: false }] })),
    },
    pages: {
      "/": {
        title: "Tabs",
        children: [
          { type: "tabs", fill: false, tabs: [{ key: "a", text: "A", children }, { key: "b", text: "B", children: [{ type: "text", text: "Beside" }] }] },
          component("HostProbe", { basePath: { value: "/api/people" } }),
          ...["1", "2"].map((value) => ({ type: "link", text: `Priority ${value}`, to: navigateTo(address("/", {}, { priority: { value } })) })),
          { type: "link", text: "No priority", to: navigateTo(address("/")) },
        ] as never,
      },
    },
  });
  rendered = page;
  counted = 0;
  const choose = (tab: string) => page.click(page.parts("tab").find((each) => each.textContent === tab)!);
  return {
    page,
    /** From here on the counted reads are answered with `status`; 200 is the server's own answer. */
    answers: (status: number) => void (refused = status),
    /** How many of the reads were made since the last look. */
    made: () => {
      const made = counted;
      counted = 0;
      return made;
    },
    leave: () => choose("B"),
    back: () => choose("A"),
    announce: () => page.click(page.fixture("notify")),
    follow: (text: string) => page.click(page.parts("link").find((each) => each.textContent === text)!),
  };
}

/** The text of each part the viewer sees. */
const seen = (part: string) => rendered!.parts(part).filter((each) => each.closest('[style*="display: none"], [hidden]') === null).map((each) => each.textContent);
const codes = () => [...seen("error-code"), ...seen("value").filter((text) => text?.startsWith("ERR_"))];
const values = () => seen("value").filter((text) => !/^(ERR_|Refused)/.test(text!));
const list = ({ url }: Asked) => url.pathname === "/api/people" && !url.searchParams.has("id.in");
const lookup = ({ url }: Asked) => url.pathname === "/api/people" && url.searchParams.has("id.in");
const at = (path: string) => ({ url }: Asked) => url.pathname === path;

interface Reader {
  reader: string;
  node: unknown;
  reads: Refused["reads"];
  drawn: () => unknown[];
  /** What stands while the answer does. */
  stands: unknown[];
  /** What is drawn once it is withdrawn. */
  withdrawn?: unknown[];
  /** Whether the reader draws the failure. */
  silent?: true;
}

const readers: Reader[] = [
  { reader: "a query", node: queryNode({ content: [{ type: "value", value: boundTo("data", "email"), present: { type: "string" } }] }, { schema: { type: "object" } }), reads: at("/api/account"), drawn: values, stands: ["ada"] },
  { reader: "a fragment", node: { type: "fragment", url: address("/api/nodes"), fill: false }, reads: at("/api/nodes"), drawn: () => seen("text"), stands: ["Queues"] },
  { reader: "a listing's records", node: tasksListing(), reads: at("/api/tasks"), drawn: () => seen("table-row"), stands: ["Plan", "Ship"] },
  { reader: "the values a listing is grouped by", node: board(), reads: ({ url }) => url.searchParams.has("facet"), drawn: () => seen("board-heading"), stands: ["done (1)", "open (1)"] },
  { reader: "a field's options", node: ownerForm(choice), reads: list, drawn: () => seen("option"), stands: ["Ada", "Alan", "Grace"], silent: true },
  {
    reader: "a filter's values",
    node: filtersNode(tasksListing(), { basePath: "/api/tasks", fields: [filterField("status", "in", { values: "present", control: "options" })] }),
    reads: ({ url }) => url.searchParams.has("facet"),
    drawn: () => seen("filter-option"),
    stands: ["done (1)", "open (1)"],
  },
  { reader: "the label of a chosen option", node: ownerForm(picker, { initialValues: { value: { owner: 1 } } }), reads: lookup, drawn: () => seen("picker-chosen"), stands: ["Ada"], withdrawn: ["1"], silent: true },
  {
    reader: "the labels of related records",
    node: tasksListing({ relations: { owner: peopleSource() }, columns: [{ header: "Owner", value: boundTo("row", "owner"), relation: "owner", present: { type: "integer" }, labels: [] }] }),
    reads: lookup,
    drawn: () => seen("table-row"),
    stands: ["Ada", "Alan"],
    withdrawn: ["1", "2"],
  },
];

describe("what was read before, as it is shown again", () => {
  it.each(readers)("$reader: stands through a 503, goes at a 403 and is not back at a 503 after it, each read once", async ({ node, reads, drawn, stands, withdrawn = [], silent }) => {
    const tab = await open([node], reads);
    expect(drawn()).toEqual(stands);
    const outcomes: unknown[] = [];
    for (const status of [503, 403, 503, 200]) {
      tab.answers(status);
      await tab.leave();
      const hidden = tab.made();
      await tab.back();
      outcomes.push([status, drawn(), silent ? [] : codes(), [hidden, tab.made()]]);
    }
    const failed = (status: number) => (silent ? [] : [`ERR_${status}`]);
    expect(outcomes).toEqual([
      [503, stands, failed(503), [0, 1]],
      [403, withdrawn, failed(403), [0, 1]],
      [503, withdrawn, failed(503), [0, 1]],
      [200, stands, [], [0, 1]],
    ]);
  });
});

describe("options of another question", () => {
  it("are not offered once their search fails, and are read again by the next", async () => {
    const tab = await open([ownerForm(picker)], list);
    await tab.page.click(tab.page.part("picker-trigger"));
    const search = async (text: string) => {
      await tab.page.enter(tab.page.part("picker-search"), text);
      await tab.page.commit(tab.page.part("picker-search"), "enter");
      return [seen("picker-option"), codes()];
    };
    expect(seen("picker-option")).toEqual(["Ada", "Alan", "Grace"]);
    tab.answers(503);
    expect(await search("gr")).toEqual([[], ["ERR_503"]]);
    tab.answers(200);
    expect(await search("al")).toEqual([["Alan"], []]);
  });

  it("are not offered by a filter once the read under another filter fails", async () => {
    const fields = [filterField("text", "contains"), filterField("status", "in", { values: "present", control: "options" })];
    const tab = await open([filtersNode(tasksListing(), { basePath: "/api/tasks", fields })], ({ url }) => url.searchParams.has("facet"));
    expect(seen("filter-option")).toEqual(["done (1)", "open (1)"]);
    tab.answers(503);
    await tab.page.enter(tab.page.part("filter-input"), "Plan");
    await tab.page.commit(tab.page.part("filter-input"), "enter");
    expect([seen("filter-option"), codes()]).toEqual([[], ["ERR_503"]]);
  });
});

describe("the label of a chosen value", () => {
  const writes = async (status: number) => {
    const tab = await open([ownerForm(picker, { initialValues: { value: { owner: 1 } } })], lookup);
    tab.answers(status);
    await tab.announce();
    return tab;
  };

  it("stays through a 503 after a write under its source, asked for again only as something reads the source again", async () => {
    const tab = await writes(503);
    await tab.page.click(tab.page.part("picker-trigger"));
    await tab.page.escape();
    expect([seen("picker-chosen"), tab.made()]).toEqual([["Ada"], 1]);
    tab.answers(200);
    await tab.announce();
    expect([seen("picker-chosen"), tab.made()]).toEqual([["Ada"], 1]);
  });

  it("goes at a 403, the value staying chosen and not asked for again until then", async () => {
    const tab = await writes(403);
    await tab.page.settle();
    expect([seen("picker-chosen"), tab.made()]).toEqual([["1"], 1]);
  });

  it("stays where it was chosen from the list, past the list and a write whose lookup fails", async () => {
    const tab = await open([ownerForm(picker)], lookup);
    await tab.page.click(tab.page.part("picker-trigger"));
    await tab.page.click(tab.page.parts("picker-option").find((each) => each.textContent === "Alan")!);
    expect([seen("picker-chosen"), tab.made()]).toEqual([["Alan"], 0]);
    tab.answers(503);
    await tab.announce();
    expect([seen("picker-chosen"), tab.made()]).toEqual([["Alan"], 1]);
    tab.answers(403);
    await tab.leave();
    await tab.back();
    expect([seen("picker-chosen"), tab.made()]).toEqual([["2"], 1]);
  });
});

describe("the labels of related records", () => {
  it("stay through a 503 after a write under their source, the failure beside the records", async () => {
    const { node, reads, drawn } = readers.at(-1)!;
    const tab = await open([node], reads);
    tab.answers(503);
    await tab.announce();
    expect([drawn(), codes(), tab.made()]).toEqual([["Ada", "Alan"], ["ERR_503"], 1]);
    tab.answers(200);
    await tab.announce();
    expect([drawn(), codes(), tab.made()]).toEqual([["Ada", "Alan"], [], 1]);
  });
});

describe("the values a listing is grouped by", () => {
  const filtered = { query: { priority: { type: "string" } }, filters: { priority: boundTo("query", "priority") } };

  it.each([
    ["read from the records", board(filtered), ({ url }: Asked) => url.searchParams.has("facet"), ["done (1)", "open (1)"], "/api/tasks"],
    ["related records", board({ ...filtered, relations: { owner: peopleSource() } }, { property: "owner", values: "all", relation: "owner", labels: [] }), list, ["Ada (1)", "Alan (1)", "Grace (0)"], "/api/people"],
  ])("are dropped once a changed filter fails, and read again at the next reload (%s)", async (_name, node, reads, columns) => {
    const refresh = component("HostProbe", { basePath: { value: "/api/tasks" } });
    const tab = await open([node, refresh], reads, "/?priority=1");
    expect(seen("board-heading")).toEqual(columns);
    const reload = () => tab.page.click(tab.page.parts("tab-panel")[0]!.querySelector('[data-fixture="notify"]')!);
    tab.answers(503);
    await reload();
    expect(seen("board-heading")).toEqual(columns);
    await tab.follow("Priority 2");
    expect([seen("board-heading"), codes()]).toEqual([[], ["ERR_503"]]);
    tab.answers(200);
    await tab.follow("Priority 1");
    tab.answers(503);
    await tab.follow("Priority 2");
    tab.answers(200);
    tab.made();
    await reload();
    expect([codes(), tab.made()]).toEqual([[], 1]);
  });

  it("are read again where it was shown again while a filter held nothing, once the filter holds the same", async () => {
    const tab = await open([board(filtered)], ({ url }) => url.searchParams.has("facet"), "/?priority=1");
    tab.made();
    await tab.follow("No priority");
    await tab.leave();
    await tab.back();
    expect(tab.made()).toBe(0);
    await tab.follow("Priority 1");
    expect(tab.made()).toBe(1);
  });
});
