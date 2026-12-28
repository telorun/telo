import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { StyleCoverage, type StyleContract, type UnstyledPart } from "../src/style-coverage.js";
import { readStylesheet } from "../src/stylesheet-rules.js";

const contract: StyleContract = {
  parts: ["page", "table", "row", "filters-bar"],
  reserved: [{ part: "filters-bar", properties: ["display", "bottom"], because: "a closed bar is hidden" }],
};

/** A page holding every part of the contract, the table's row inside it. */
const PAGE = `
  <main data-telo-part="page">
    <div data-telo-part="table"><div data-telo-part="row"></div></div>
    <div data-telo-part="filters-bar"></div>
  </main>`;

/** The problems a theme of one stylesheet has over that page. */
function problemsOf(css: string, unstyled: UnstyledPart[] = []) {
  const read = readStylesheet(css);
  if (!read.ok) throw new Error(read.message);
  const window = new Window();
  window.document.body.innerHTML = PAGE;
  const coverage = new StyleCoverage([{ path: "/theme.css", reading: read.reading }]);
  coverage.record(window.document as unknown as Document);
  return coverage.problems(contract, unstyled);
}

const unstyledParts = (css: string) =>
  problemsOf(css)
    .filter((problem) => problem.check === "part-unstyled")
    .map((problem) => problem.subject);

describe("the style checks", () => {
  it("report every part no rule tells apart from the others", () => {
    expect(problemsOf(`[data-telo-part="page"] { color: red }`)).toEqual(
      ["table", "row", "filters-bar"].map((part) => ({
        check: "part-unstyled",
        subject: part,
        message: `No rule of the theme styles the '${part}' part apart from the others. Style it, or list it in 'unstyled' with the reason.`,
      })),
    );
  });

  it("count no rule on every element, nor on the attribute every part carries", () => {
    expect(unstyledParts(`* { color: red } [data-telo-part] { margin: 0 }`)).toEqual(["page", "table", "row", "filters-bar"]);
  });

  it("match a rule as it applies in some state, pseudo-elements and user actions aside", () => {
    expect(unstyledParts(`[data-telo-part=page]:hover { color: red } [data-telo-part=table]::before { content: "" }`)).toEqual(["row", "filters-bar"]);
  });

  it("match a nested rule as its full selector", () => {
    expect(unstyledParts(`[data-telo-part=table] { color: red; [data-telo-part=row] { color: blue } }`)).toEqual(["page", "filters-bar"]);
    expect(unstyledParts(`[data-telo-part=page] { color: red; > [data-telo-part=table] { color: blue } }`)).toEqual(["row", "filters-bar"]);
    expect(unstyledParts(`[data-telo-part=filters-bar] { & [data-telo-part=row] { color: blue } }`)).toEqual(["page", "table", "row", "filters-bar"]);
  });

  it("match :is() and :has() as the window does", () => {
    expect(unstyledParts(`:is([data-telo-part=page], [data-telo-part=row]) { color: red }`)).toEqual(["table", "filters-bar"]);
    expect(unstyledParts(`[data-telo-part]:has(> [data-telo-part=row]) { color: red }`)).toEqual(["page", "row", "filters-bar"]);
  });

  it("read rules under @media, @supports, @layer and @container", () => {
    expect(
      unstyledParts(`
        @media (min-width: 1px) { [data-telo-part=page] { color: red } }
        @supports (display: grid) { [data-telo-part=table] { color: red } }
        @layer look { [data-telo-part=row] { color: red } }
        @container (min-width: 1px) { [data-telo-part=filters-bar] { color: red } }`),
    ).toEqual([]);
  });

  it("report an unstyled entry for a part the theme styles, or for no part at all", () => {
    expect(
      problemsOf(`[data-telo-part=page], [data-telo-part=table], [data-telo-part=row] { color: red }`, [
        { part: "filters-bar", reason: "the renderer's layout is enough" },
        { part: "row", reason: "plain" },
        { part: "rows", reason: "plain" },
      ]),
    ).toEqual([
      { check: "unstyled-stale", subject: "row", message: `'unstyled' lists 'row', but the theme styles it ('[data-telo-part=page], [data-telo-part=table], [data-telo-part=row]' in /theme.css). Remove it from 'unstyled'.` },
      { check: "unstyled-stale", subject: "rows", message: "'unstyled' lists 'rows', which is no part the renderer draws. Remove it." },
    ]);
  });

  it("report a reserved property any matching rule sets, through a shorthand too", () => {
    const reserved = problemsOf(`* { display: block } [data-telo-part=filters-bar] { inset: 0 } [data-telo-part=page], [data-telo-part=table], [data-telo-part=row], [data-telo-part=filters-bar] { color: red }`).filter(
      (problem) => problem.check === "property-reserved",
    );
    expect(reserved.map((problem) => problem.subject)).toEqual(["filters-bar: display", "filters-bar: bottom"]);
    expect(reserved[1].message).toBe(
      "'[data-telo-part=filters-bar]' in /theme.css sets 'bottom' on the 'filters-bar' part, which the renderer reserves: a closed bar is hidden.",
    );
  });

  it("refuse each of the shell's reserved pairs, through its longhands and shorthands too", () => {
    const parts = JSON.parse(readFileSync(new URL("../../../ui-react/nodejs/src/contract/parts.json", import.meta.url), "utf8"));
    const shell = parts.reserved.filter((entry: { part: string }) => ["header", "header-content", "footer", "footer-content", "main", "page"].includes(entry.part));
    const read = readStylesheet(`
      [data-telo-part=header] { display: flex; grid-area: 1 / 1; padding: 0 1rem }
      [data-telo-part=header] { padding-left: 1rem }
      [data-telo-part=header-content] { padding-inline-end: 1rem }
      [data-telo-part=footer] { display: block; grid-column-start: 2 }
      [data-telo-part=footer-content] { padding: 0 }
      [data-telo-part=main] { padding-right: 1rem }
      [data-telo-part=page] { margin: 0; max-inline-size: none }`);
    if (!read.ok) throw new Error(read.message);
    const window = new Window();
    window.document.body.innerHTML = `<div data-telo-part="header"><div data-telo-part="header-content"></div></div><main data-telo-part="main"><div data-telo-part="page"></div></main><footer data-telo-part="footer"><div data-telo-part="footer-content"></div></footer>`;
    const coverage = new StyleCoverage([{ path: "/theme.css", reading: read.reading }]);
    coverage.record(window.document as unknown as Document);
    const refused = coverage.problems({ parts: [], reserved: shell }, []).map((problem) => problem.subject);
    expect([...new Set(refused)].sort()).toEqual(
      ["header: display", "header: grid-column", "header: padding-inline", "header-content: padding-inline", "footer: display", "footer: grid-column", "footer-content: padding-inline", "main: padding-inline", "page: margin-inline", "page: max-width"].sort(),
    );
  });

  it("refuse a grid's and its cell's geometry, through the gap, grid and place shorthands too, and pass its row gap", () => {
    const parts = JSON.parse(readFileSync(new URL("../../../ui-react/nodejs/src/contract/parts.json", import.meta.url), "utf8"));
    const grid = parts.reserved.filter((entry: { part?: string; state?: unknown }) => entry.state === undefined && ["grid", "grid-cell"].includes(entry.part ?? ""));
    const refusedBy = (css: string) => {
      const read = readStylesheet(css);
      if (!read.ok) throw new Error(read.message);
      const window = new Window();
      window.document.body.innerHTML = `<div data-telo-part="grid"><div data-telo-part="grid-cell"></div></div>`;
      const coverage = new StyleCoverage([{ path: "/theme.css", reading: read.reading }]);
      coverage.record(window.document as unknown as Document);
      return coverage.problems({ parts: [], reserved: grid }, []).map((problem) => problem.subject);
    };
    for (const declaration of ["gap: 0", "grid-gap: 0", "grid-column-gap: 0", "column-gap: 0"]) {
      expect(refusedBy(`[data-telo-part=grid] { ${declaration} }`), declaration).toEqual(["grid: column-gap"]);
    }
    expect(refusedBy(`[data-telo-part=grid] { grid: none }`)).toEqual(["grid: grid-template-columns", "grid: grid-auto-flow"]);
    expect(refusedBy(`[data-telo-part=grid-cell] { place-self: center }`)).toEqual(["grid-cell: align-self"]);
    expect(refusedBy(`[data-telo-part=grid] { row-gap: 0 }`)).toEqual([]);
  });

  it("refuse a message's block margins through the block shorthands and logical names too", () => {
    const parts = JSON.parse(readFileSync(new URL("../../../ui-react/nodejs/src/contract/parts.json", import.meta.url), "utf8"));
    const message = parts.reserved.filter((entry: { part: string }) => entry.part === "chat-message");
    const refusedBy = (css: string) => {
      const read = readStylesheet(css);
      if (!read.ok) throw new Error(read.message);
      const window = new Window();
      window.document.body.innerHTML = `<article data-telo-part="chat-message"></article>`;
      const coverage = new StyleCoverage([{ path: "/theme.css", reading: read.reading }]);
      coverage.record(window.document as unknown as Document);
      return coverage.problems({ parts: [], reserved: message }, []).map((problem) => problem.subject).sort();
    };
    expect(refusedBy(`[data-telo-part=chat-message] { margin: 0 }`)).toEqual(["chat-message: margin-bottom", "chat-message: margin-top"]);
    expect(refusedBy(`[data-telo-part=chat-message] { margin-block: 0 }`)).toEqual(["chat-message: margin-bottom", "chat-message: margin-top"]);
    expect(refusedBy(`[data-telo-part=chat-message] { margin-block-start: 0 }`)).toEqual(["chat-message: margin-top"]);
    expect(refusedBy(`[data-telo-part=chat-message] { margin-inline: auto }`)).toEqual([]);
  });

  it("hold a state-qualified reservation only where a rule styled a part carrying the state", () => {
    const fill = { attribute: "data-fill", value: "true" };
    const reservedFor = (css: string) => {
      const read = readStylesheet(css);
      if (!read.ok) throw new Error(read.message);
      const window = new Window();
      window.document.body.innerHTML = `<div data-telo-part="page"><div data-telo-part="component" data-fill="true"></div><div data-telo-part="component"></div></div>`;
      const coverage = new StyleCoverage([{ path: "/theme.css", reading: read.reading }]);
      coverage.record(window.document as unknown as Document);
      return coverage.problems({ parts: [], reserved: [{ state: fill, properties: ["min-height"], because: "a filling node takes the room it is given" }] }, []);
    };
    expect(reservedFor(`[data-telo-part="component"] { min-height: 1rem }`)).toEqual([
      {
        check: "property-reserved",
        subject: '[data-fill="true"]: min-height',
        message: `'[data-telo-part="component"]' in /theme.css sets 'min-height' on a part carrying data-fill="true" ('component'), which the renderer reserves: a filling node takes the room it is given.`,
      },
    ]);
    expect(reservedFor(`[data-telo-part="component"]:not([data-fill="true"]) { min-height: 1rem }`)).toEqual([]);
  });

  it("hold a reservation in a relation to a part on what holds it and on the interactive parts after it", () => {
    const parts = JSON.parse(readFileSync(new URL("../../../ui-react/nodejs/src/contract/parts.json", import.meta.url), "utf8"));
    const press = parts.reserved.filter((entry: { holding?: string; after?: string }) => entry.holding === "press" || entry.after === "press");
    const reservedFor = (css: string) => {
      const read = readStylesheet(css);
      if (!read.ok) throw new Error(read.message);
      const window = new Window();
      window.document.body.innerHTML = `
        <table><tr data-telo-part="table-row">
          <td data-telo-part="table-cell"><a data-telo-part="press" href="/1"></a><a data-telo-part="link" href="/1/full">Full</a><span data-telo-part="badge">New</span></td>
          <td data-telo-part="table-cell"><a data-telo-part="link" href="/2">Two</a></td>
        </tr></table>`;
      const coverage = new StyleCoverage([{ path: "/theme.css", reading: read.reading }], press);
      coverage.record(window.document as unknown as Document);
      return coverage.problems({ parts: [], reserved: press }, []);
    };
    expect(reservedFor(`[data-telo-part="table-cell"] { position: static } [data-telo-part="link"] { position: static }`)).toEqual([
      {
        check: "property-reserved",
        subject: "holding press: position",
        message: `'[data-telo-part="table-cell"]' in /theme.css sets 'position' on a part holding a 'press' ('table-cell'), which the renderer reserves: the element a press covers is its containing block.`,
      },
      {
        check: "property-reserved",
        subject: "after press: position",
        message: `'[data-telo-part="link"]' in /theme.css sets 'position' on interactive content after a 'press' ('link'), which the renderer reserves: interactive content after a press paints above it and stays a target of its own.`,
      },
    ]);
    expect(reservedFor(`[data-telo-part="table-row"] { position: relative } [data-telo-part="badge"] { position: absolute } [data-telo-part="press"]:focus-visible { outline: 2px solid }`)).toEqual([]);
  });

  it("refuse a stylesheet css-tree cannot parse", () => {
    expect(readStylesheet(`[data-telo-part=page] { color: red; }\n}} .x {`)).toEqual({ ok: false, message: "Selector is expected at line 2, column 1" });
  });
});
