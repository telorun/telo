import type { PreparedDeclarationResult, ResourceContext } from "@telorun/sdk";
import { expect, it } from "vitest";
import { DocumentJudge } from "../src/document-judge.js";
import { acceptedDocument } from "../src/measured-document.js";
import { reader } from "./stored-text.js";

// Internal: that a declaration is let go shows in no answer, nor does how often a document was judged.

/** A judge whose runtime answers each text with what `prepare` says of it. */
const judgeOver = (prepare: () => Partial<PreparedDeclarationResult>) =>
  new DocumentJudge("The catalog", { ...reader, prepareDeclaration: async () => ({ diagnostics: [], ...prepare() }) } as unknown as ResourceContext, () => ({}));

const documentOf = (panels: number) =>
  acceptedDocument(`{ kind: Dashboards.Dashboard, name: one, cells: [${Array.from({ length: panels }, (_, index) => `{ panel: { kind: Dashboards.TextPanel, name: p${index} } }`).join(", ")}] }`, "", reader);

it("releases a declaration it cannot assemble", async () => {
  let released = 0;
  // A chart of a key the document never named.
  const chart = { kind: "Visualization.CustomChart", chart: "calendar" };
  const manifest = { kind: "Dashboards.Dashboard", cells: [{ panel: { kind: "Dashboards.ChartPanel", chart } }] };
  const judge = judgeOver(() => ({ declaration: { manifest, release: async () => void released++ } as unknown as PreparedDeclarationResult["declaration"] }));
  await expect(judge.prepareDrawable(documentOf(1))).rejects.toThrow();
  expect(released).toBe(1);
});

it.each([
  ["many panels", (note: string) => `cells: [${note}${Array.from({ length: 199 }, (_, index) => `, { panel: { kind: Dashboards.TextPanel, name: p${index}, text: "${"a".repeat(1_250)}" } }`).join("")}]`],
  ["a note of many quotes", (note: string) => `cells:\n  - ${note}\n  - panel:\n      kind: Dashboards.TextPanel\n      name: quoted\n      text: |\n${"        \"a\" \"b\"\n".repeat(16_000)}`],
])("draws a document of %s that nearly fills its bound, a panel of it replaced", async (_what, cells) => {
  const judgedTexts: string[] = [];
  const manifest = { kind: "Dashboards.Dashboard", cells: [] };
  const judge = new DocumentJudge(
    "The catalog",
    {
      ...reader,
      prepareDeclaration: async (text: string) => {
        judgedTexts.push(text);
        if (judgedTexts.length === 1) return { diagnostics: [{ pointer: "/cells/0/panel/colour", code: "SCHEMA_VIOLATION", message: "wrong", severity: "error" }] };
        return { diagnostics: [], declaration: { manifest, release: async () => {} } };
      },
    } as unknown as ResourceContext,
    () => ({}),
  );
  const text = `kind: Dashboards.Dashboard\nname: one\n${cells("{ panel: { kind: Dashboards.TextPanel, name: wrong, colour: red } }")}\n`;
  const { drawable } = await judge.prepareDrawable(acceptedDocument(text, "", reader));
  expect(drawable?.failing.map(({ pointer }) => pointer)).toEqual(["/cells/0/panel"]);
  // What is judged then is the same document, but for the panel standing in.
  const { cells: written, ...rest } = acceptedDocument(text, "", reader).value as { cells: unknown[] };
  expect(acceptedDocument(judgedTexts[1]!, "", reader).value).toEqual({ ...rest, cells: [{ panel: { kind: "Dashboards.TextPanel", name: "wrong", text: "" } }, ...written.slice(1)] });
});

it("stops judging a document whose mistakes the runtime tells one by one", async () => {
  let judged = 0;
  const judge = judgeOver(() => ({ diagnostics: [{ pointer: `/cells/${judged++}/panel`, code: "ERR_RESOURCE_SCHEMA_VALIDATION_FAILED", message: "wrong", severity: "error" }] }) as unknown as PreparedDeclarationResult);
  const { drawable, issues } = await judge.prepareDrawable(documentOf(200));
  expect({ judged, drawable, issues: issues.length }).toEqual({ judged: 8, drawable: undefined, issues: 8 });
});
