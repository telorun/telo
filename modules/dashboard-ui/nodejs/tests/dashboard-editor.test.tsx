// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import type { Palette } from "../src/editor/editor-palette.js";
import { wordedKinds } from "../src/form-words.js";
import { kindsOfDashboards } from "./dashboard-kinds.js";
import { EditorPage } from "./editor-page.js";
import { StoredDashboards } from "./stored-dashboards.js";

const SALES = {
  key: "sales",
  dimensions: [
    { name: "orderedAt", title: "Ordered", type: "instant" as const },
    { name: "region", title: "Region", type: "text" as const },
  ],
  measures: [{ name: "revenue", title: "Revenue" }],
};
const note = (name: string, title: string) => `  - columns: 6\n    panel: { kind: Dashboards.TextPanel, name: ${name}, title: ${title}, text: Read me. }\n`;
const dashboard = (name: string, title: string, cells = "") => `kind: Dashboards.Dashboard\nname: ${name}\ntitle: ${title}\ncells:${cells === "" ? " []" : `\n${cells}`}${cells === "" ? "\n" : ""}`;

let palette: Palette;
// It analyses the whole of `dashboard`, whose schemas the forms are made from.
beforeAll(async () => {
  const kinds = wordedKinds(await kindsOfDashboards(), { text: (written) => written, choice: (_, value) => value });
  palette = { kinds: kinds as Palette["kinds"], datasets: [SALES], composites: [], marks: [], charts: [], shapes: [] };
}, 300_000);

let page: EditorPage | undefined;
afterEach(() => page?.close());

/** The editor over dashboards stored before it is opened. */
async function editing(stored: Record<string, string>, props: { dashboard?: string; copy?: boolean } = {}): Promise<{ page: EditorPage; server: StoredDashboards }> {
  const server = new StoredDashboards(palette);
  for (const [name, document] of Object.entries(stored)) server.save(name, document);
  page = await EditorPage.open(server, props);
  return { page, server };
}

describe("what is saved", () => {
  it("is the dashboard that was opened, whatever is undone after it was renamed and saved first", async () => {
    const other = dashboard("new-dashboard", "Of someone else");
    const { page, server } = await editing({ "new-dashboard": other });
    await page.type("Name", "north");
    await page.press("Save");
    await page.until(() => page.text.includes("Version 1"));
    await page.type("Title", "North");
    await page.press("Undo");
    expect([page.valueOf("Name"), page.button("Undo").disabled]).toEqual(["north", true]);
    await page.type("Title", "Up north");
    await page.press("Save");
    await page.until(() => page.text.includes("Version 2"));
    expect([server.versions("north")!.at(-1), server.versions("new-dashboard")]).toEqual([dashboard("north", "Up north"), [other]]);
    await page.press("Remove");
    expect(page.question).toBe("Remove north?");
    await page.press("Remove");
    await page.until(() => page.text.includes("north was removed."));
    expect([server.versions("north"), server.versions("new-dashboard")]).toEqual([undefined, [other]]);
  });

  it("keeps its name when a text naming another is put in its place", async () => {
    const { page, server } = await editing({ north: dashboard("north", "North"), south: dashboard("south", "South") }, { dashboard: "north" });
    await page.paste(dashboard("south", "Pasted"));
    await page.press("Save");
    await page.until(() => page.text.includes("Version 2"));
    expect([server.versions("north")!.at(-1), server.versions("south")]).toEqual([dashboard("north", "Pasted"), [dashboard("south", "South")]]);
  });

  it("is asked about where someone else saved meanwhile, and goes over theirs only when told to", async () => {
    const { page, server } = await editing({ north: dashboard("north", "North") }, { dashboard: "north" });
    await page.type("Title", "Mine");
    server.save("north", dashboard("north", "Theirs"));
    await page.press("Save");
    await page.until(() => page.text.includes("Somebody saved this dashboard"));
    expect(page.valueOf("Title")).toBe("Mine");
    await page.press("Save over version 2");
    await page.until(() => page.text.includes("Version 3"));
    expect(server.versions("north")!.at(-1)).toBe(dashboard("north", "Mine"));
  });

  it("is refused in the server's own words where it is more than a dashboard may hold, as is a text pasted", async () => {
    const { page, server } = await editing({ north: dashboard("north", "North") }, { dashboard: "north" });
    const said = "The dashboard has more than 200 panels. Split it into several.";
    await page.paste(dashboard("north", "North", Array.from({ length: 201 }, (_, index) => note(`note${index}`, "Note")).join("")));
    await page.until(() => page.text.includes(said));
    await page.press("Save");
    await page.until(() => [...page.container.querySelectorAll("[role=alert]")].filter(({ textContent }) => textContent!.includes(said)).length === 2);
    expect(server.versions("north")).toHaveLength(1);
  });
});

describe("a dashboard somebody else removed meanwhile", () => {
  const work = async (taken: Record<string, string> = {}) => {
    const { page, server } = await editing({ north: dashboard("north", "North") }, { dashboard: "north" });
    await page.type("Title", "Mine");
    server.remove("north");
    await page.press("Save");
    await page.until(() => page.text.includes("Somebody removed this dashboard after you opened it."));
    expect([page.valueOf("Title"), page.asksBeforeLeaving, page.text.includes("Not saved yet")]).toEqual(["Mine", true, true]);
    for (const [name, document] of Object.entries(taken)) server.save(name, document);
    await page.press("Save as a new dashboard");
    await page.until(() => page.text.includes("Version 1"));
    return { page, server };
  };

  it("is saved as a new one, on whose changes the same page goes on", async () => {
    const { page, server } = await work();
    expect([server.versions("north"), page.search, page.asksBeforeLeaving]).toEqual([[dashboard("north", "Mine")], "", false]);
  });

  it("is given the first free name where its own is taken, which stands in the address", async () => {
    const other = dashboard("north", "Of someone else");
    const { page, server } = await work({ north: other, "north-2": other });
    expect([server.versions("north"), server.versions("north-3"), page.valueOf("Name"), page.search]).toEqual([[other], [dashboard("north-3", "Mine")], "north-3", "?-dashboard=north-3"]);
    await page.type("Title", "Still mine");
    await page.press("Save");
    await page.until(() => page.text.includes("Version 2"));
    expect(server.versions("north-3")!.at(-1)).toBe(dashboard("north-3", "Still mine"));
  });
});

describe("a stored text no form can show", () => {
  it("is shown as text with what the reader says, and is saved once it is one that can", async () => {
    const stored = `# ${"x".repeat(270_000)}\n${dashboard("north", "North")}`;
    const server = new StoredDashboards(palette);
    server.save("north", stored);
    page = await EditorPage.open(server, { dashboard: "north" }, "Text");
    expect([page.text.includes("This dashboard can only be shown as its text."), page.text.includes("This is more than a dashboard may hold."), page.asksBeforeLeaving]).toEqual([true, true, false]);
    await page.type("Text", `${stored} `);
    expect(page.asksBeforeLeaving).toBe(true);
    await page.press("Use this text");
    await page.until(() => page!.text.includes("The dashboard's document is larger than 256 KiB. Split it into several."));
    await page.type("Text", dashboard("north", "Shortened"));
    await page.press("Use this text");
    expect([page.valueOf("Title"), page.asksBeforeLeaving]).toEqual(["Shortened", true]);
    await page.press("Save");
    await page.until(() => page!.text.includes("Version 2"));
    expect(server.versions("north")!.at(-1)).toBe(dashboard("north", "Shortened"));
  });
});

describe("work that is not saved", () => {
  it("is asked about before the page is left, also where it is the text that was opened", async () => {
    const { page } = await editing({ north: dashboard("north", "North") }, { dashboard: "north" });
    expect(page.asksBeforeLeaving).toBe(false);
    await page.type("Title", "Up north");
    expect(page.asksBeforeLeaving).toBe(true);
    await page.press("Save");
    await page.until(() => page.text.includes("Version 2"));
    expect(page.asksBeforeLeaving).toBe(false);
    await page.press("Undo");
    expect([page.valueOf("Title"), page.asksBeforeLeaving]).toEqual(["North", true]);
  });

  it("is asked about before an older version is taken back, and kept on a no", async () => {
    const { page } = await editing({ north: dashboard("north", "First") }, { dashboard: "north" });
    await page.type("Title", "Second");
    await page.press("Save");
    await page.until(() => page.text.includes("Version 2"));
    const restore = async () => {
      await page.press("History");
      await page.until(() => page.text.includes("Take version 1 back"));
      await page.press("Take version 1 back");
    };
    await page.type("Title", "Third");
    await restore();
    expect(page.question).toBe("Discard unsaved changes?");
    await page.press("Keep editing");
    expect([page.question, page.valueOf("Title")]).toEqual([undefined, "Third"]);
    await restore();
    await page.press("Discard");
    await page.until(() => page.text.includes("Version 3"));
    expect(page.valueOf("Title")).toBe("First");
  });

  it("is asked about before theirs is opened in its place", async () => {
    const { page, server } = await editing({ north: dashboard("north", "North") }, { dashboard: "north" });
    await page.type("Title", "Mine");
    server.save("north", dashboard("north", "Theirs"));
    await page.press("Save");
    await page.until(() => page.text.includes("Somebody saved this dashboard"));
    await page.press("Open the saved one");
    expect([page.question, page.valueOf("Title")]).toEqual(["Discard unsaved changes?", "Mine"]);
    await page.press("Discard");
    await page.until(() => page.valueOf("Title") === "Theirs");
  });
});

describe("a form", () => {
  const section = (more = "") => dashboard("north", "North", `  - columns: 12\n    panel: { kind: Dashboards.SectionPanel, name: details, title: Details, cells: []${more} }\n`);

  it("shows a box as what holds while nothing is written, and writes what differs from it", async () => {
    const { page } = await editing({ north: section() }, { dashboard: "north" });
    await page.choosePanel(0);
    const box = () => (page.field("Open") as HTMLInputElement).checked;
    expect(box()).toBe(true);
    await page.tick("Open");
    expect([box(), await page.source()]).toEqual([false, section(", open: false")]);
    await page.choosePanel(0);
    await page.tick("Open");
    expect([box(), await page.source()]).toEqual([true, section()]);
  });

  it("says what a number, a word or a choice is while nothing is written", async () => {
    const repeat = "{ kind: Dashboards.RepeatPanel, name: each, dataset: sales, dimension: region, panel: { kind: Dashboards.TextPanel, name: note, title: Note, text: Read me. } }";
    const chart = '{ kind: Dashboards.ChartPanel, name: line, title: Line, query: { dataset: sales, measures: [revenue] }, chart: { kind: Visualization.Plot, marks: [{ kind: Visualization.LineMark, x: !cel "row.revenue", y: 1 }] } }';
    const { page } = await editing({ north: dashboard("north", "North", `  - panel: ${repeat}\n  - panel: ${chart}\n`) }, { dashboard: "north" });
    await page.choosePanel(0);
    expect([page.valueOf("Limit"), (page.field("Limit") as HTMLInputElement).placeholder]).toEqual(["", "20"]);
    await page.choosePanel(2);
    expect([page.valueOf("Legend"), page.offered("Legend")]).toEqual(["right", ["right", "bottom", "none"]]);
    await page.choose("Legend", "none");
    expect(await page.source()).toContain("legend: none");
    await page.choosePanel(2);
    await page.choose("Legend", "right");
    expect(await page.source()).not.toContain("legend");
  });

  it("adds no overlay past the most a chart may have", async () => {
    const overlay = '{ query: { dataset: sales, measures: [revenue] }, marks: [{ kind: Visualization.RuleMark, y: !cel "row.revenue" }] }';
    const chart = (count: number) => `{ kind: Dashboards.ChartPanel, name: line, title: Line, query: { dataset: sales, measures: [revenue] }, chart: { kind: Visualization.Stat, value: !cel "row.revenue" }, overlays: [${Array(count).fill(overlay).join(", ")}] }`;
    const { page } = await editing({ north: dashboard("north", "North", `  - panel: ${chart(9)}\n`) }, { dashboard: "north" });
    await page.choosePanel(0);
    expect(page.button("Add: Overlays").disabled).toBe(false);
    await page.press("Add: Overlays");
    expect(page.button("Add: Overlays").disabled).toBe(true);
  });

  it("offers a scale of the plot just the scales its channel can have", async () => {
    const chart = '{ kind: Dashboards.ChartPanel, name: line, title: Line, query: { dataset: sales, measures: [revenue] }, chart: { kind: Visualization.Plot, scales: {}, marks: [{ kind: Visualization.LineMark, x: !cel "row.revenue", y: 1 }] } }';
    const { page } = await editing({ north: dashboard("north", "North", `  - panel: ${chart}\n`) }, { dashboard: "north" });
    await page.choosePanel(0);
    const scales = page.container.querySelector('[data-pointer="/cells/0/panel/chart/scales/x"]')!.parentElement!;
    const offered = Object.fromEntries([...scales.querySelectorAll("[data-pointer]")].map((field) => [field.getAttribute("data-pointer")!.split("/").at(-1), [...field.querySelector("select")!.options].map(({ value }) => value).filter((value) => value !== "").sort()]));
    const position = ["BandScale", "LinearScale", "LogarithmicScale", "PointScale", "TimeScale"].map((name) => `Visualization.${name}`);
    expect(offered).toEqual({
      x: position,
      y: position,
      color: ["DivergingScale", "OrdinalScale", "SequentialScale", "ThresholdScale"].map((name) => `Visualization.${name}`),
      size: ["LinearScale", "LogarithmicScale"].map((name) => `Visualization.${name}`),
    });
  });

  it("shows a title that is more than words as it is written, and changes nothing until it is", async () => {
    const written = dashboard("north", "{ text: Orders, context: figure }   # shown in lists");
    const { page } = await editing({ north: written }, { dashboard: "north" });
    expect([page.valueOf("Title"), await page.source()]).toEqual(["{ text: Orders, context: figure }", written]);
    await page.type("Title", "{ text: All orders, context: figure }");
    await page.leave("Title");
    expect(await page.source()).toBe(written.replace("Orders", "All orders"));
  });
});

describe("the text of a dashboard", () => {
  it("loses its comments only once that is agreed to", async () => {
    const written = "# Kept for the north.\nkind: Dashboards.Dashboard\nname: north\ntitle: &title North\ncells:\n  - panel: { kind: Dashboards.TextPanel, name: note, title: *title, text: Read me. }\n";
    const { page } = await editing({ north: written }, { dashboard: "north" });
    await page.type("Title", "Up north");
    expect(page.question).toBe("Drop the comments in the text?");
    await page.press("Cancel");
    expect([page.valueOf("Title"), await page.source()]).toEqual(["North", written]);
    await page.type("Title", "Up north");
    await page.press("Change it anyway");
    const anew = await page.source();
    expect([page.valueOf("Title"), page.panels(), anew.includes("#")]).toEqual(["Up north", ["North, Text panel, 12 of 12 columns"], false]);
  });

  it("is not taken where an alias in it names nothing, which is said", async () => {
    const { page } = await editing({ north: dashboard("north", "North") }, { dashboard: "north" });
    await page.paste(dashboard("north", "*nowhere"));
    expect(page.text).toMatch(/This cannot be read: .*nowhere/);
  });
});

describe("YAML typed in a field", () => {
  const two = `${note("one", "{ text: One, context: figure }")}${note("two", "Two")}`;
  const broken = "{ text: One";
  const opened = async () => {
    const { page, server } = await editing({ north: dashboard("north", "North", two) }, { dashboard: "north" });
    await page.choosePanel(0);
    return { page, server };
  };
  /** The title in the form of the panel, the page's own aside. */
  const title = '[data-pointer$="/panel/title"] textarea';
  const typed = (page: EditorPage) => page.container.querySelector<HTMLTextAreaElement>(title)?.value;

  it("is work not saved from its first key, and is kept with its mistake whatever is chosen, undone or moved", async () => {
    const { page, server } = await opened();
    await page.type("Title", broken);
    expect(page.asksBeforeLeaving).toBe(true);
    await page.leave("Title");
    await page.choosePanel(1);
    expect(typed(page)).toBeUndefined();
    await page.choosePanel(0);
    expect([typed(page), page.text.includes("This cannot be read:")]).toEqual([broken, true]);
    // The other panel is put before it, taken back and put there again.
    await page.key(1, "ArrowLeft", { ctrlKey: true });
    await page.choosePanel(1);
    expect(typed(page)).toBe(broken);
    await page.press("Undo");
    await page.choosePanel(0);
    expect(typed(page)).toBe(broken);
    await page.press("Redo");
    await page.press("Save");
    expect(server.versions("north")).toHaveLength(1);
    expect(page.asksBeforeLeaving).toBe(true);
  });

  it("goes with its panel and comes back with it", async () => {
    const { page } = await opened();
    await page.type("Title", broken);
    await page.leave("Title");
    await page.key(0, "Delete");
    await page.press("Save");
    await page.until(() => page.text.includes("Version 2"));
    expect(page.asksBeforeLeaving).toBe(false);
    await page.press("Undo");
    await page.choosePanel(0);
    expect(typed(page)).toBe(broken);
  });

  it("keeps a save back, which goes to the field, until it is corrected or discarded", async () => {
    const { page, server } = await opened();
    await page.type("Title", broken);
    await page.leave("Title");
    await page.choosePanel(1);
    await page.press("Save");
    await page.until(() => document.activeElement === page.container.querySelector(title));
    expect([server.versions("north")!.length, page.text.includes("Not saved. What is written in these fields cannot be read yet."), typed(page), page.button("one: Title") !== undefined]).toEqual([1, true, broken, true]);
    await page.press("Discard what is written in Title");
    expect([typed(page), page.text.includes("Not saved. What"), page.asksBeforeLeaving]).toEqual(["{ text: One, context: figure }", false, false]);
    await page.type("Title", "{ text: First, context: figure }");
    await page.leave("Title");
    await page.press("Save");
    await page.until(() => page.text.includes("Version 2"));
    expect(server.versions("north")!.at(-1)).toContain("title: { text: First, context: figure }");
  });

  it("is asked about once before a version is taken back, and is gone after it", async () => {
    const { page } = await opened();
    await page.choosePanel(1);
    await page.type("Title", "Other");
    await page.press("Save");
    await page.until(() => page.text.includes("Version 2"));
    await page.choosePanel(0);
    await page.type("Title", broken);
    await page.leave("Title");
    await page.press("History");
    await page.until(() => page.text.includes("Take version 1 back"));
    await page.press("Take version 1 back");
    expect(page.question).toBe("Discard unsaved changes?");
    await page.press("Discard");
    await page.until(() => page.text.includes("Version 3"));
    await page.choosePanel(0);
    expect([page.question, typed(page), page.asksBeforeLeaving]).toEqual([undefined, "{ text: One, context: figure }", false]);
  });
});

describe("panels", () => {
  it("can be taken back a hundred steps", async () => {
    const { page } = await editing({ north: dashboard("north", "North", note("one", "One")) }, { dashboard: "north" });
    for (let step = 0; step < 104; step += 1) await page.key(0, step % 2 === 0 ? "ArrowRight" : "ArrowLeft", { shiftKey: true });
    let taken = 0;
    for (; !page.button("Undo").disabled; taken += 1) await page.press("Undo");
    expect(taken).toBe(100);
  });

  it("are placed, moved, resized and taken back, and saved as they stand", async () => {
    const { page, server } = await editing({ north: dashboard("north", "North", note("one", "One")) }, { dashboard: "north" });
    await page.press("Note");
    expect(page.panels()).toEqual(["One, Text panel, 6 of 12 columns", "Note, Text panel, 4 of 12 columns"]);
    await page.key(1, "ArrowLeft", { ctrlKey: true });
    await page.key(0, "ArrowRight", { shiftKey: true });
    expect(page.panels()).toEqual(["Note, Text panel, 5 of 12 columns", "One, Text panel, 6 of 12 columns"]);
    await page.press("Undo");
    await page.press("Undo");
    expect(page.panels()).toEqual(["One, Text panel, 6 of 12 columns", "Note, Text panel, 4 of 12 columns"]);
    await page.press("Redo");
    await page.press("Save");
    await page.until(() => page.text.includes("Version 2"));
    const { cells } = parse(server.versions("north")!.at(-1)!) as { cells: { columns: number; panel: { name: string } }[] };
    expect(cells.map(({ columns, panel }) => [panel.name, columns])).toEqual([["note", 4], ["one", 6]]);
  });

  it("are moved however large they are", async () => {
    const large = note("large", "Large").replace("Read me.", "x".repeat(140_000));
    const { page } = await editing({ north: dashboard("north", "North", large + note("one", "One")) }, { dashboard: "north" });
    await page.key(0, "ArrowRight", { ctrlKey: true });
    expect(page.panels()).toEqual(["One, Text panel, 6 of 12 columns", "Large, Text panel, 6 of 12 columns"]);
  });

  it("stay where they are, which is said, where a dashboard may not hold them so deep", async () => {
    const section = (name: string, cells = "") => `{ panel: { kind: Dashboards.SectionPanel, name: ${name}, title: ${name}, cells: [${cells}] } }`;
    // A cell of the innermost is as deep as a dashboard goes, so that no list fits in it.
    const deep = Array.from({ length: 32 }).reduce<string>((held, _, at) => section(`s${32 - at}`, held), "");
    const { page } = await editing({ north: dashboard("north", "North", `  - ${deep}\n  - ${section("moved")}\n`) }, { dashboard: "north" });
    const written = await page.source();
    await page.choosePanel(page.panels().findIndex((panel) => panel.startsWith("moved")));
    await page.choose("Stands in", "s32");
    expect([page.text.includes("This is more than a dashboard may hold."), await page.source()]).toEqual([true, written]);
  });
});
