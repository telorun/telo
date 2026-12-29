import { describe, expect, it } from "vitest";
import { DashboardDocument, DocumentError, type Path } from "../src/editor/dashboard-document.js";
import { cel, Expression, writtenDocument } from "../src/editor/document-writer.js";

const NORTH = `# Kept for the northern team.
kind: Dashboards.Dashboard
name: north
title: "North"   # as it is listed
parameters:
  region: { type: string, default: North }
cells:
  # The figure everyone asks about.
  - columns: 4
    panel:
      kind: Dashboards.ChartPanel
      name: revenue
      query: { dataset: sales, measures: [revenue] }   # one figure
      chart: { kind: Visualization.Stat, value: !cel "row.revenue" }

  - columns: 8
    panel:
      kind: Dashboards.SectionPanel
      name: details
      cells:
        - columns: 12
          panel: { kind: Dashboards.TextPanel, name: note, text: "Read *me*." }
        - panel:
            kind: Dashboards.TextPanel
            name: more
            text: |-
              Two
              lines
`;
const document = DashboardDocument.parse(NORTH);
/** The lines of the first text the second lacks, and those it has instead. */
function changed(edited: DashboardDocument): { gone: string[]; come: string[] } {
  const [before, after] = [NORTH.split("\n"), edited.text.split("\n")];
  const lacking = (lines: string[], other: string[]) => {
    const left = [...other];
    return lines.filter((line) => {
      const index = left.indexOf(line);
      if (index >= 0) left.splice(index, 1);
      return index < 0;
    });
  };
  return { gone: lacking(before, after), come: lacking(after, before) };
}

describe("a dashboard's document", () => {
  it("changes only the value set, in the style around it, and keeps comments and expressions", () => {
    expect(changed(document.set(["cells", 0, "columns"], 6))).toEqual({ gone: ["  - columns: 4"], come: ["  - columns: 6"] });
    expect(changed(document.set(["cells", 0, "panel", "query", "measures"], ["orders", "revenue"]))).toEqual({
      gone: ["      query: { dataset: sales, measures: [revenue] }   # one figure"],
      come: ["      query: { dataset: sales, measures: [orders, revenue] }   # one figure"],
    });
    expect(document.set(["title"], "South").text).toContain("title: South   # as it is listed\n");
    expect(document.set(["cells", 0, "columns"], 4)).toBe(document);
  });

  it("adds a key after those of its map, in a line of its own or in the line of the map", () => {
    expect(changed(document.set(["cells", 0, "panel", "unfilteredBy"], ["region"]))).toEqual({ gone: [], come: ["      unfilteredBy: [region]"] });
    expect(changed(document.set(["cells", 0, "panel", "chart", "comparedTo"], cel("previous.revenue"))).come).toEqual([
      '      chart: { kind: Visualization.Stat, value: !cel "row.revenue", comparedTo: !cel "previous.revenue" }',
    ]);
    expect(changed(document.set(["filters", 0], { dataset: "sales" })).come).toEqual(["filters: [{ dataset: sales }]"]);
  });

  it("removes a key, an item with the comment before it, and the last item of a list", () => {
    expect(changed(document.remove(["cells", 0, "panel", "query", "dataset"])).come).toEqual(["      query: { measures: [revenue] }   # one figure"]);
    const one = document.remove(["cells", 1]);
    expect(one.text).toBe(`${NORTH.slice(0, NORTH.indexOf("\n  - columns: 8"))}`);
    expect(one.remove(["cells", 0]).text).toBe(`${NORTH.slice(0, NORTH.indexOf("\n  # The figure"))} []\n`);
  });

  it("puts a panel into a list as a block of its own", () => {
    const panel = { kind: "Dashboards.ChartPanel", name: "orders", query: { dataset: "sales", measures: ["orders"] }, chart: { kind: "Visualization.Stat", value: cel("row.orders") } };
    const edited = document.insert(["cells"], 1, { columns: 6, panel });
    const lines = ["  - columns: 6", "    panel:", "      kind: Dashboards.ChartPanel", "      name: orders", "      query: { dataset: sales, measures: [orders] }", '      chart: { kind: Visualization.Stat, value: !cel "row.orders" }', ""];
    expect(edited.text).toContain(lines.join("\n"));
    expect(edited.text.replace(lines.join("\n"), "")).toBe(NORTH);
    expect(edited.at(["cells", 1, "panel"])).toEqual(panel);
    expect(edited.at(["cells", 2, "panel", "name"])).toBe("details");
  });

  it("moves a panel as it is written, comments and all, into a list at any depth and back", () => {
    const moves: [Path, Path, number][] = [
      [["cells", 0], ["cells", 1, "panel", "cells"], 1],
      [["cells", 0, "panel", "cells", 1], ["cells"], 0],
    ];
    const nested = document.move(...moves[0]!);
    expect(nested.text).toContain("        # The figure everyone asks about.\n        - columns: 4\n          panel:\n            kind: Dashboards.ChartPanel\n");
    expect(nested.text).toContain("query: { dataset: sales, measures: [revenue] }   # one figure");
    const back = nested.move(...moves[1]!);
    expect(back.text).toContain("  # The figure everyone asks about.\n  - columns: 4\n    panel:\n      kind: Dashboards.ChartPanel\n");
    expect(back.at([])).toEqual(document.at([]));
    expect(document.move(["cells", 1], ["cells"], 0).at(["cells", 0, "panel", "cells", 1, "panel", "text"])).toBe("Two\nlines");
    expect(document.move(["cells", 1], ["cells", 1, "panel", "cells"], 0)).toBe(document);
    const empty = document.insert(["cells"], 2, { columns: 12, panel: { kind: "Dashboards.SectionPanel", name: "empty", cells: [] } });
    expect(empty.move(["cells", 0], ["cells", 2, "panel", "cells"], 0).text).toContain("      cells:\n        # The figure everyone asks about.\n        - columns: 4\n");
  });

  it("moves what is more than half of all a dashboard may hold, within its list, into another and into a repeat", () => {
    const cell = (panel: object) => ({ columns: 6, panel });
    const others = [cell({ kind: "Dashboards.SectionPanel", name: "section", cells: [cell({ kind: "Dashboards.TextPanel", name: "note" })] }), cell({ kind: "Dashboards.RepeatPanel", name: "repeat", panel: { kind: "Dashboards.TextPanel", name: "each" } })];
    const panel = { kind: "Dashboards.TextPanel", name: "large", text: "x".repeat(140_000) };
    const large = DashboardDocument.of({ cells: [cell(panel), ...others] });
    const moved = large.move(["cells", 0], ["cells"], 2);
    expect(moved.at(["cells"])).toEqual([others[0], cell(panel), others[1]]);
    expect(large.move(["cells", 0], ["cells", 1, "panel", "cells"], 1).at(["cells", 0, "panel", "cells", 1])).toEqual(cell(panel));
    const repeated = large.moveInto(["cells", 0, "panel"], ["cells", 0], ["cells", 2, "panel", "panel"]);
    expect(repeated.at(["cells"])).toEqual([others[0], cell({ ...others[1]!.panel, panel })]);
    // What is made of it afterwards is held to the bounds again.
    for (const each of [moved, repeated]) expect(() => each.insert(["cells"], 0, cell(panel))).toThrow(DocumentError);
  });

  it("gives a list written on one line lines of its own for a panel moved there with its comments", () => {
    const short = '  - { columns: 6, panel: { kind: Dashboards.SectionPanel, name: short, title: !interpolate "In ${{ parameters.region }}", cells: [{ columns: 5, panel: { kind: Dashboards.TextPanel, name: note, text: "a, b" } }] } }\n';
    const written = DashboardDocument.parse(NORTH + short);
    const moved = written.move(["cells", 0], ["cells", 2, "panel", "cells"], 1);
    expect(moved.at(["cells", 1, "panel", "cells"])).toEqual([...(written.at(["cells", 2, "panel", "cells"]) as unknown[]), written.at(["cells", 0])]);
    expect(moved.text.slice(moved.text.indexOf("  - columns: 6"))).toBe(`  - columns: 6
    panel:
      kind: Dashboards.SectionPanel
      name: short
      title: !interpolate "In \${{ parameters.region }}"
      cells:
        - { columns: 5, panel: { kind: Dashboards.TextPanel, name: note, text: "a, b" } }
        # The figure everyone asks about.
        - columns: 4
          panel:
            kind: Dashboards.ChartPanel
            name: revenue
            query: { dataset: sales, measures: [revenue] }   # one figure
            chart: { kind: Visualization.Stat, value: !cel "row.revenue" }
`);
  });

  it("edits a list written on one line, and a document using anchors, which is then written out", () => {
    const flow = DashboardDocument.parse("cells: [{ columns: 4 }, { columns: 8 }]\n");
    expect(flow.insert(["cells"], 1, { columns: 6 }).text).toBe("cells: [{ columns: 4 }, { columns: 6 }, { columns: 8 }]\n");
    expect(flow.move(["cells", 1], ["cells"], 0).text).toBe("cells: [{ columns: 8 }, { columns: 4 }]\n");
    const anchored = DashboardDocument.parse("one: &a { x: 1 }\ntwo: *a\n");
    expect(anchored.set(["two", "x"], 2).at([])).toEqual({ one: { x: 1 }, two: { x: 2 } });
  });

  const NOTED = DashboardDocument.parse(`title:   # shown in lists
  # The short one.
  text: Orders   # plain
  context: figure
  # The end of it.
shared: &a { x: 1 }
cells:
- # The first.
  columns: !cel "1"   # one
  panel: *a
- columns: 8
  text: |-
      # not a comment

      Two
  list: [1, { b: !cel "row.b", c: "d # e" }]
  sort:
  - down   # first
  - up
`);

  it("shows a value as its author wrote it, comments and all, and takes that back unchanged", () => {
    expect(NOTED.source(["title"])).toBe("# The short one.\ntext: Orders   # plain\ncontext: figure\n# The end of it.");
    expect(NOTED.source(["cells", 1, "text"])).toBe("|-\n    # not a comment\n\n    Two");
    expect(NOTED.source(["cells", 1, "sort"])).toBe("- down   # first\n- up");
    expect(NOTED.source(["cells", 0, "columns"])).toBe('!cel "1"');
    expect(NOTED.source(["cells", 0, "panel"])).toBe("*a");
    const everywhere = (value: unknown, at: Path): Path[] => {
      if (typeof value !== "object" || value === null || value instanceof Expression) return [];
      return Object.entries(value).flatMap(([key, member]) => {
        const path = [...at, Array.isArray(value) ? Number(key) : key];
        return [path, ...everywhere(member, path)];
      });
    };
    const within = everywhere(NOTED.value, []).filter((path) => !(path[2] === "panel" && path.length > 3));
    // Only how deep a line stands may differ.
    const flat = ({ text }: DashboardDocument) => text.replace(/^ +/gm, "");
    expect(within.filter((path) => flat(NOTED.setSource(path, NOTED.source(path))) !== flat(NOTED))).toEqual([]);
  });

  it("puts one's own words in place of a value, with their comments, and says nothing is lost", () => {
    const edited = NOTED.setSource(["title"], "# Shorter.\ntext: Orders   # still plain\ncontext: figure");
    expect([edited.text.slice(0, edited.text.indexOf("shared")), edited.losesComments]).toEqual(["title:   # shown in lists\n  # Shorter.\n  text: Orders   # still plain\n  context: figure\n", false]);
    expect(NOTED.setSource(["title"], "Orders").text).toMatch(/^title: {3}# shown in lists\n {2}Orders\nshared/);
    expect(document.setSource(["cells", 0, "panel", "query"], "dataset: sales   # ours\nmeasures: [orders]").text).toContain("      query:\n        dataset: sales   # ours\n        measures: [orders]   # one figure\n");
    expect(document.setSource(["reloadEvery"], "# Slowly.\n1m").text).toBe(`${NORTH}reloadEvery:\n  # Slowly.\n  1m\n`);
  });

  it("says that an edit loses comments where the text must be written anew, or what is replaced holds some", () => {
    const anew = NOTED.set(["shared", "x"], 2);
    expect([anew.losesComments, anew.agreed().losesComments, anew.at(["cells", 0, "panel"])]).toEqual([true, false, { x: 1 }]);
    expect(NOTED.set(["title"], "Orders").losesComments).toBe(true);
    expect(DashboardDocument.parse("one: &a { x: 1 }\ntwo: *a\n").set(["one", "x"], 2).losesComments).toBe(false);
    expect([document.set(["title"], "South"), document.remove(["cells", 0]), document.move(["cells", 0], ["cells", 1, "panel", "cells"], 1)].map((edited) => edited.losesComments)).toEqual([false, false, false]);
  });

  it("writes every text so that it is read back, a note of several lines as a block", () => {
    const texts = ["true", "12", "2026-01-01", "a: b", "# no", "- x", "", " led", "żółć", "it's", 'say "so"', "one\ntwo\n", "one\n\ntwo", "\n", "trailing \nline", "tab\there\nx"];
    const written = writtenDocument({ texts, expression: new Expression("cel", 'row["a"] == "b"'), nested: { cells: [{ panel: { text: "one\ntwo" } }] } });
    expect(DashboardDocument.parse(written).at(["texts"])).toEqual(texts);
    expect(written).toContain("text: |-\n");
  });

  it("refuses a text that is no document, saying where", () => {
    expect(() => DashboardDocument.parse("a: [1\nb: 2\n")).toThrow(DocumentError);
    expect(() => document.setSource(["title"], "{ a: ")).toThrow(DocumentError);
    expect(() => DashboardDocument.parse("title: *nowhere\n")).toThrow(DocumentError);
    expect(() => document.setSource(["title"], "*nowhere")).toThrow(DocumentError);
    expect(document.setSource(["title"], '!cel "x"').at(["title"])).toEqual(cel("x"));
  });

  it("knows each place by a key that stays its own through every edit, and is gone only while the place is", () => {
    const [query, more] = [["cells", 0, "panel", "query"], ["cells", 1, "panel", "cells", 1, "panel", "text"]] as [Path, Path];
    const [asked, noted] = [document.places.keyOf(query), document.places.keyOf(more)];
    const at = (edited: DashboardDocument) => [asked, noted].map((key) => edited.places.placeOf(key));
    const placed = (edited: DashboardDocument) => at(edited).every((path, index) => path && edited.places.keyOf(path) === [asked, noted][index]);
    const before = document.insert(["cells"], 0, { columns: 1 });
    expect(at(before)).toEqual([["cells", 1, "panel", "query"], ["cells", 2, "panel", "cells", 1, "panel", "text"]]);
    const inside = before.move(["cells", 1], ["cells", 2, "panel", "cells"], 1);
    expect(at(inside)).toEqual([["cells", 1, "panel", "cells", 1, "panel", "query"], ["cells", 1, "panel", "cells", 2, "panel", "text"]]);
    const back = inside.move(["cells", 1, "panel", "cells", 1], ["cells"], 0).set(["title"], "South");
    expect(at(back)).toEqual([["cells", 0, "panel", "query"], ["cells", 2, "panel", "cells", 1, "panel", "text"]]);
    expect([before, inside, back].map(placed)).toEqual([true, true, true]);
    const without = back.remove(["cells", 0]);
    expect(at(without)).toEqual([undefined, ["cells", 1, "panel", "cells", 1, "panel", "text"]]);
    expect(without.insert(["cells"], 0, { panel: { query: {} } }).places.keyOf(query)).not.toBe(asked);
    const repeat = document.insert(["cells"], 2, { panel: { kind: "Dashboards.RepeatPanel", panel: { kind: "Dashboards.TextPanel", text: "x" } } });
    const held = repeat.moveInto(["cells", 0, "panel"], ["cells", 0], ["cells", 2, "panel", "panel"]);
    expect([at(held)[0], held.at(["cells", 1, "panel", "panel", "name"]), held.text.includes("# one figure")]).toEqual([["cells", 1, "panel", "panel", "query"], "revenue", true]);
  });
});
