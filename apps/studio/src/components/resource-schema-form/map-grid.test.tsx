import { DiagnosticSeverity } from "@telorun/ide-support";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { chooseOption } from "../../test-support/choice-select";
import { makeTaggedSentinel } from "@telorun/templating";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ResourceSchemaForm } from "./index";
import type { JsonSchemaProperty } from "./types";

afterEach(cleanup);

// A map of records: required `kind`, then flags, a free-text member and a nested one.
const record = {
  type: "object",
  required: ["kind"],
  properties: {
    note: { title: "Note", type: "string" },
    kind: { title: "Kind", type: "string", enum: ["a", "b"] },
    primary: { title: "Primary", type: "boolean" },
    unique: { title: "Unique", type: "boolean" },
    size: { title: "Size", type: "integer" },
    extra: { title: "Extra", type: "integer" },
    nested: { title: "Nested", type: "object", properties: { x: { type: "string" } } },
  },
} as unknown as JsonSchemaProperty;

const schema = {
  type: "object",
  required: ["fields"],
  properties: {
    fields: { title: "Fields", type: "object", additionalProperties: record },
  },
};

function Harness({ initial }: { initial: Record<string, unknown> }) {
  const [values, setValues] = useState(initial);
  return (
    <>
      <ResourceSchemaForm schema={schema as never} values={values} onChange={setValues} rootCelEval="compile" />
      <output data-testid="written">{JSON.stringify(values)}</output>
    </>
  );
}

describe("a map of records in the form", () => {
  const initial = {
    fields: { id: { kind: "a", primary: true }, name: { kind: "b", note: makeTaggedSentinel("cel", "variables.n") } },
  };

  it("draws one row per entry, with the members as cells and no header of its own", () => {
    render(<Harness initial={initial} />);
    expect(screen.getAllByRole("row")).toHaveLength(3); // the header and two entries
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "name",
      "Kind*",
      "Note",
      "Primary",
      "Unique",
    ]);
    expect(screen.queryByText("object")).toBeNull();
  });

  it("writes an edit made in a cell into that entry only", async () => {
    render(<Harness initial={initial} />);
    const user = userEvent.setup();
    await chooseOption(screen.getAllByRole("combobox")[0], "b");
    expect(JSON.parse(screen.getByTestId("written").textContent ?? "")).toEqual({
      fields: { id: { kind: "b", primary: true }, name: initial.fields.name },
    });
  });

  it("shows a written tag as a chip, and opens the full form of the entry from it", async () => {
    render(<Harness initial={initial} />);
    expect(screen.getByText("variables.n")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("variables.n")).toBeNull();
    await userEvent.setup().click(screen.getByLabelText("Note is written as !cel; open the details"));
    expect(screen.getByDisplayValue("variables.n")).toBeInTheDocument();
  });

  it("keeps the table's own members out of the details", async () => {
    render(<Harness initial={initial} />);
    const selects = screen.getAllByRole("combobox").length;
    await userEvent.setup().click(screen.getByLabelText("Show the details of id"));
    expect(screen.getAllByRole("combobox")).toHaveLength(selects);
    expect(screen.getByText("Extra")).toBeInTheDocument();
  });

  it("offers no details when the table shows every member and no cell takes a tag", () => {
    const flat = {
      type: "object",
      required: ["fields"],
      properties: {
        fields: {
          type: "object",
          additionalProperties: {
            type: "object",
            properties: {
              a: { type: "boolean" },
              b: { type: "boolean" },
              // Drawn only while written, so it leaves the details empty.
              old: { type: "string", deprecated: true },
            },
          },
        },
      },
    };
    render(<ResourceSchemaForm schema={flat as never} values={{ fields: { x: { a: true } } }} onChange={() => undefined} />);
    expect(screen.queryByLabelText(/the details of x/)).toBeNull();
  });

  it("removes an entry", async () => {
    render(<Harness initial={initial} />);
    await userEvent.setup().click(screen.getAllByLabelText("Remove entry")[0]);
    expect(JSON.parse(screen.getByTestId("written").textContent ?? "")).toEqual({
      fields: { name: initial.fields.name },
    });
  });
});

describe("which maps are tables", () => {
  const mapOf = (additionalProperties: object) => ({
    type: "object",
    required: ["fields"],
    properties: { fields: { type: "object", additionalProperties } },
  });
  const draw = (additionalProperties: object, fields: Record<string, unknown>) =>
    render(
      <ResourceSchemaForm
        schema={mapOf(additionalProperties) as never}
        values={{ fields }}
        onChange={() => undefined}
      />,
    );
  const headers = () => screen.getAllByRole("columnheader").map((h) => h.textContent);

  it("leaves a member with a shape of its own out of the columns", () => {
    const shaped = {
      type: "object",
      properties: {
        a: { type: "string" },
        shape: { type: "object", properties: { x: { type: "string" } } },
        b: { type: "string" },
      },
    };
    draw(shaped, { id: {} });
    expect(headers()).toEqual(["name", "a", "b"]);
  });

  it.each([
    ["scalars", { type: "string" }, "x"],
    ["opaque objects", { type: "object", additionalProperties: true }, {}],
    [
      "records with one member that fits a cell",
      { type: "object", properties: { a: { type: "string" }, b: { type: "object", properties: {} } } },
      {},
    ],
  ])("draws no table for a map of %s", (_of, value, entry) => {
    draw(value, { id: entry });
    expect(screen.getByDisplayValue("id")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("is a table where it is one shape of a union", () => {
    const union = {
      type: "object",
      required: ["fields"],
      properties: {
        fields: {
          oneOf: [
            {
              type: "object",
              additionalProperties: {
                type: "object",
                properties: { a: { type: "string" }, b: { type: "string" } },
              },
            },
            { type: "string" },
          ],
        },
      },
    };
    render(
      <ResourceSchemaForm
        schema={union as never}
        values={{ fields: { id: {} } }}
        onChange={() => undefined}
      />,
    );
    expect(headers()).toEqual(["name", "a", "b"]);
  });
});

describe("a map of objects that is not a table", () => {
  const indexes = {
    type: "object",
    required: ["indexes"],
    properties: {
      indexes: {
        title: "Indexes",
        type: "object",
        additionalProperties: {
          type: "object",
          properties: { columns: { title: "Columns", type: "array", items: { type: "string" } }, unique: { title: "Unique", type: "boolean" } },
        },
      },
    },
  };

  it("draws each entry as a card: its key, remove, then its members, with no table", () => {
    render(
      <ResourceSchemaForm
        schema={indexes as never}
        values={{ indexes: { byName: { unique: true } } }}
        onChange={() => undefined}
      />,
    );
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByDisplayValue("byName")).toBeInTheDocument();
    expect(screen.getByLabelText("Remove entry")).toBeInTheDocument();
    expect(screen.getByText("Columns")).toBeInTheDocument();
    expect(screen.queryByText("object")).toBeNull();
  });
});

const report = (path: string, message: string) => ({
  segments: path.split("."),
  diagnostic: { severity: DiagnosticSeverity.Error, code: "ACME", source: "telo", message, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } },
});

const columnSchema = {
  type: "object",
  required: ["columns"],
  properties: {
    columns: {
      title: "Columns",
      type: "object",
      additionalProperties: {
        type: "object",
        properties: {
          type: {
            title: "Type",
            oneOf: [
              { type: "string", enum: ["text", "uuid"] },
              { type: "object", "x-telo-ref": { kind: "Acme.Enum", use: "schema" } },
            ],
          },
          primary: { title: "Primary", type: "boolean" },
        },
      },
    },
  },
};

describe("what a table must not lose", () => {
  const written = () => JSON.parse(screen.getByTestId("written").textContent ?? "");

  it("draws an entry written whole as a tag as that one value", async () => {
    render(<Harness initial={{ fields: { id: makeTaggedSentinel("cel", "variables.col") } }} />);
    const user = userEvent.setup();
    expect(screen.queryAllByRole("combobox")).toHaveLength(0);
    await user.type(screen.getByDisplayValue("variables.col"), "s");
    expect(written()).toEqual({ fields: { id: makeTaggedSentinel("cel", "variables.cols") } });
  });

  it("draws a card entry written whole as a tag the same way", () => {
    const listed = {
      type: "object",
      required: ["indexes"],
      properties: {
        indexes: {
          type: "object",
          additionalProperties: {
            type: "object",
            properties: { columns: { type: "array", items: { type: "string" } } },
          },
        },
      },
    };
    render(
      <ResourceSchemaForm
        schema={listed as never}
        values={{ indexes: { byName: makeTaggedSentinel("cel", "variables.index") } }}
        onChange={() => undefined}
        rootCelEval="compile"
      />,
    );
    expect(screen.getByDisplayValue("variables.index")).toBeInTheDocument();
  });

  it("keeps a reference in its own cell control", () => {
    render(
      <ResourceSchemaForm
        schema={columnSchema as never}
        values={{ columns: { role: { type: makeTaggedSentinel("ref", "messageRole") } } }}
        onChange={() => undefined}
      />,
    );
    expect(screen.queryByLabelText(/is written as !ref/)).toBeNull();
    expect(screen.getAllByRole("combobox").length).toBeGreaterThan(0);
  });

  it("says under the row what no cell draws", () => {
    render(
      <ResourceSchemaForm
        schema={schema as never}
        values={{ fields: { id: { kind: "a", note: makeTaggedSentinel("cel", "variables.n") } } }}
        onChange={() => undefined}
        rootCelEval="compile"
        fieldDiagnostics={[report("fields.id", "about the entry"), report("fields.id.bogus", "no such member")]}
      />,
    );
    expect(screen.getByText("about the entry")).toBeInTheDocument();
    expect(screen.getByText("no such member")).toBeInTheDocument();
  });

  it("opens the details for a diagnostic on a member drawn as a chip", () => {
    render(
      <ResourceSchemaForm
        schema={schema as never}
        values={{ fields: { id: { kind: "a", note: makeTaggedSentinel("cel", "variables.n") } } }}
        onChange={() => undefined}
        rootCelEval="compile"
        fieldDiagnostics={[report("fields.id.note", "unknown variable")]}
      />,
    );
    expect(screen.getByText("unknown variable")).toBeInTheDocument();
  });

  it("keeps the details a diagnostic opened once it clears", () => {
    const form = (diagnostics: ReturnType<typeof report>[]) => (
      <ResourceSchemaForm
        schema={schema as never}
        values={{ fields: { id: { kind: "a", extra: 1 } } }}
        onChange={() => undefined}
        fieldDiagnostics={diagnostics}
      />
    );
    const view = render(form([report("fields.id.extra", "too small")]));
    expect(screen.getByText("Extra")).toBeInTheDocument();
    view.rerender(form([]));
    expect(screen.getByText("Extra")).toBeInTheDocument();
  });

  it("offers the details for a key the record does not declare", async () => {
    const open = {
      type: "object",
      required: ["fields"],
      properties: {
        fields: {
          type: "object",
          additionalProperties: {
            type: "object",
            additionalProperties: true,
            properties: { a: { type: "string" }, b: { type: "string" } },
          },
        },
      },
    };
    render(
      <ResourceSchemaForm
        schema={open as never}
        values={{ fields: { x: { a: "1", extraKey: "hidden-value" } } }}
        onChange={() => undefined}
      />,
    );
    await userEvent.setup().click(screen.getByLabelText("Show the details of x"));
    expect(screen.getByDisplayValue("extraKey")).toBeInTheDocument();
  });

  it("writes a choice made again after it was cleared", async () => {
    function Columns() {
      const [values, setValues] = useState<Record<string, unknown>>({ columns: { id: {} } });
      return (
        <>
          <ResourceSchemaForm schema={columnSchema as never} values={values} onChange={setValues} />
          <output data-testid="written">{JSON.stringify(values)}</output>
        </>
      );
    }
    render(<Columns />);
    await chooseOption(screen.getByRole("combobox"), "uuid");
    await userEvent.setup().click(screen.getByLabelText("Clear Type of id"));
    await chooseOption(screen.getByRole("combobox"), "uuid");
    expect(written()).toEqual({ columns: { id: { type: "uuid" } } });
  });

  it("unsets an optional member from its cell", async () => {
    render(<Harness initial={{ fields: { id: { kind: "a", primary: false } } }} />);
    expect(screen.queryByLabelText("Clear Kind of id")).toBeNull();
    await userEvent.setup().click(screen.getByLabelText("Clear Primary of id"));
    expect(written()).toEqual({ fields: { id: { kind: "a" } } });
  });
});

describe("the value pickers of a table and its cards", () => {
  const written = () => JSON.parse(screen.getByTestId("written").textContent ?? "");
  const entries = { fields: { id: { kind: "a", note: "x" } } };

  async function choose(user: ReturnType<typeof userEvent.setup>, picker: string, tag: RegExp) {
    await user.click(screen.getByRole("button", { name: picker }));
    await user.click(screen.getByRole("menuitem", { name: tag }));
  }

  it("keeps plain cells clear and draws one picker per member in the details", async () => {
    render(<Harness initial={entries} />);
    expect(screen.queryByRole("button", { name: /How .* of id is written/ })).toBeNull();
    await userEvent.setup().click(screen.getByLabelText("Show the details of id"));
    for (const column of ["Kind", "Note", "Primary", "Unique"]) {
      expect(screen.getAllByRole("button", { name: `How ${column} of id is written` })).toHaveLength(1);
    }
    expect(screen.getByRole("button", { name: "How id is written" })).toBeInTheDocument();
  });

  it("moves a member's picker to its editor once a tag is chosen, and back", async () => {
    render(<Harness initial={entries} />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("Show the details of id"));
    await choose(user, "How Note of id is written", /^!cel/);
    expect(written().fields.id.note).toMatchObject({ __tagged: true, engine: "cel" });
    expect(screen.getByLabelText("Note is written as !cel; open the details")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "How Note of id is written" })).toBeNull();
    const editor = screen.getByDisplayValue(written().fields.id.note.source);
    expect(editor).toHaveFocus();

    await choose(user, "How Note is written", /^value/);
    expect(written().fields.id.note).toBe("x");
    expect(screen.getByRole("button", { name: "How Note of id is written" })).toBeInTheDocument();
  });

  it("keeps what a member held, and its expression, across a switch away and back", async () => {
    render(<Harness initial={entries} />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("Show the details of id"));
    await choose(user, "How Note of id is written", /^!cel/);
    const editor = screen.getByDisplayValue(written().fields.id.note.source);
    await user.clear(editor);
    await user.type(editor, "variables.x");

    await choose(user, "How Note is written", /^value/);
    expect(written().fields.id.note).toBe("x");
    await choose(user, "How Note of id is written", /^!cel/);
    expect(written().fields.id.note).toMatchObject({ source: "variables.x" });
  });

  it("writes a whole entry as a tag and restores it", async () => {
    render(<Harness initial={entries} />);
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("Show the details of id"));
    await choose(user, "How id is written", /^!cel/);
    expect(written().fields.id).toMatchObject({ __tagged: true, engine: "cel" });
    await choose(user, "How id is written", /^value/);
    expect(written()).toEqual(entries);
  });

  it("holds a card's picker on its key line, tagged or not", async () => {
    const listed = {
      type: "object",
      required: ["indexes"],
      properties: {
        indexes: {
          type: "object",
          additionalProperties: {
            type: "object",
            properties: { columns: { type: "array", items: { type: "string" } } },
          },
        },
      },
    };
    function Cards() {
      const [values, setValues] = useState<Record<string, unknown>>({
        indexes: { byName: { columns: ["a"] } },
      });
      return (
        <>
          <ResourceSchemaForm schema={listed as never} values={values} onChange={setValues} rootCelEval="compile" />
          <output data-testid="written">{JSON.stringify(values)}</output>
        </>
      );
    }
    render(<Cards />);
    const user = userEvent.setup();
    await choose(user, "How byName is written", /^!cel/);
    expect(screen.getAllByRole("button", { name: "How byName is written" })).toHaveLength(1);
    await choose(user, "How byName is written", /^value/);
    expect(written()).toEqual({ indexes: { byName: { columns: ["a"] } } });
  });
});
