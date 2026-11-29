import { DiagnosticSeverity } from "@telorun/ide-support";
import { makeTaggedSentinel } from "@telorun/templating";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResourceSchemaForm } from "./index";

// Monaco does not run under jsdom: a textarea stands in.
vi.mock("./cel-expression-editor", () => ({
  CelExpressionEditor: ({ value }: { value: string }) => (
    <textarea data-testid="cel-editor" value={value} readOnly />
  ),
}));

afterEach(cleanup);

const schema = {
  type: "object",
  properties: {
    scalar: { type: "string", "x-telo-eval": "runtime" },
    list: { type: "array", items: { type: "string" }, "x-telo-eval": "runtime" },
    rows: {
      type: "array",
      "x-telo-eval": "runtime",
      items: { type: "object", properties: { when: { type: "string" } } },
    },
  },
};
const values = {
  scalar: makeTaggedSentinel("cel", "a"),
  list: [makeTaggedSentinel("cel", "b")],
  rows: [{ when: makeTaggedSentinel("cel", "c") }],
};
const target = { resource: { kind: "Acme.Route", name: "r" }, pointer: "" };
const diagnostic = (path: string) => ({
  segments: path.split("."),
  diagnostic: {
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
    severity: DiagnosticSeverity.Error,
    code: "CEL_SYNTAX_ERROR",
    source: "telo",
    message: `bad ${path}`,
  },
});

describe("a field being edited", () => {
  it("is the same control once a diagnostic arrives or leaves — scalar, list and object rows alike", () => {
    const form = (fieldDiagnostics: ReturnType<typeof diagnostic>[]) => (
      <ResourceSchemaForm
        schema={schema}
        values={{ ...values }}
        onChange={() => undefined}
        celTarget={target}
        fieldDiagnostics={fieldDiagnostics}
      />
    );
    const { rerender } = render(form([]));
    const before = screen.getAllByTestId("cel-editor");
    expect(before).toHaveLength(3);

    rerender(form([diagnostic("scalar"), diagnostic("list.0"), diagnostic("rows.0.when")]));
    expect(screen.getByText("bad scalar")).toBeInTheDocument();
    expect(screen.getAllByTestId("cel-editor")).toEqual(before);

    rerender(form([]));
    expect(screen.getAllByTestId("cel-editor")).toEqual(before);
  });
});
