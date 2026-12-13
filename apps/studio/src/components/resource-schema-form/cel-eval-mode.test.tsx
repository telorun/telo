import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { declarableBuiltinKinds } from "@telorun/analyzer";
import { celEvalModeAtPointer, getCelEvalMode } from "./cel-utils";
import type { JsonSchemaProperty } from "./types";
import { ResourceSchemaForm } from "./index";
import { offeredValueTags } from "./value-tag";
import { getAllByTooltip, queryByTooltip } from "../../test-support/tooltip-queries";

afterEach(cleanup);

/**
 * A predicate field is typed by what it EVALUATES to — `when: type: boolean` —
 * so the plain widget for it is a checkbox. That is right for the untagged
 * value and useless on its own: the field exists to hold an expression, and the
 * editor offered no way to write one because it read `x-telo-eval` alone while
 * the analyzer also honours the region a field sits in.
 */

describe("getCelEvalMode", () => {
  it("takes an explicit annotation", () => {
    expect(getCelEvalMode({ "x-telo-eval": "compile" })).toBe("compile");
    expect(getCelEvalMode({ "x-telo-eval": "runtime" })).toBe("runtime");
  });

  it("reads a CEL region as runtime-evaluated", () => {
    expect(getCelEvalMode({ "x-telo-context": { type: "object" } })).toBe("runtime");
    expect(getCelEvalMode({ "x-telo-error-context": { type: "object" } })).toBe("runtime");
    expect(getCelEvalMode({ "x-telo-step-context": { invoke: "invoke" } })).toBe("runtime");
  });

  it("reads a step body as a boundary, whatever encloses it", () => {
    // The stamp sits on the array's ITEMS — the array is the slot.
    const body = { type: "array", items: { "x-telo-fragment": "Step" } };
    expect(getCelEvalMode(body)).toBeNull();
    expect(getCelEvalMode(body, "runtime")).toBeNull();
    expect(getCelEvalMode({ ...body, "x-telo-context": { type: "object" } })).toBeNull();
    expect(getCelEvalMode({ type: "string" }, getCelEvalMode(body, "compile"))).toBeNull();
  });

  it("lets an explicit annotation win inside a region", () => {
    expect(
      getCelEvalMode({ "x-telo-context": { type: "object" }, "x-telo-eval": "compile" }),
    ).toBe("compile");
  });

  it("falls back to the enclosing mode, and to nothing without one", () => {
    expect(getCelEvalMode({ type: "string" }, "compile")).toBe("compile");
    expect(getCelEvalMode({ type: "string" })).toBeNull();
  });
});

describe("celEvalModeAtPointer", () => {
  const schema = {
    type: "object",
    properties: {
      routes: {
        type: "array",
        items: {
          type: "object",
          properties: {
            path: { type: "string" },
            returns: {
              type: "array",
              "x-telo-context": { type: "object" },
              items: { type: "object", properties: { when: { type: "boolean" } } },
            },
          },
        },
      },
      name: { type: "string" },
      settings: { $ref: "#/$defs/Settings" },
    },
    $defs: {
      Settings: {
        type: "object",
        "x-telo-eval": "compile",
        properties: { region: { type: "string" } },
      },
    },
  };

  it("carries an ancestor's region down to the pointer", () => {
    expect(celEvalModeAtPointer(schema, "/routes/0/returns/1")).toBe("runtime");
    expect(celEvalModeAtPointer(schema, "/routes/0/returns")).toBe("runtime");
  });

  it("reports nothing above the region, and outside it", () => {
    expect(celEvalModeAtPointer(schema, "/routes/0")).toBeNull();
    expect(celEvalModeAtPointer(schema, "")).toBeNull();
    expect(celEvalModeAtPointer(schema, "/name")).toBeNull();
  });

  it("follows a local $ref, exactly as the analyzer does", () => {
    // Whatever this answers is a claim about what `telo check` accepts, so it
    // has to answer the same way — and the analyzer's eval-path walk follows a
    // document-local `$ref`.
    expect(celEvalModeAtPointer(schema, "/settings/region")).toBe("compile");
  });

  it("keeps what it resolved when a segment leads nowhere", () => {
    // A schema transplanted by `x-telo-schema-from` is not in this document.
    expect(celEvalModeAtPointer(schema, "/routes/0/returns/1/absent/deeper")).toBe("runtime");
    expect(celEvalModeAtPointer(schema, "/absent/deeper")).toBeNull();
  });
});

// Shaped like `Run.Choice`: the context is anchored on the ARRAY, so each row's
// predicate is CEL-bearing by virtue of where it sits, not by its own
// annotation.
const choiceSchema = {
  type: "object",
  properties: {
    choices: {
      title: "Choices",
      type: "array",
      "x-telo-context": { type: "object", properties: { inputs: { type: "object" } } },
      items: {
        type: "object",
        properties: {
          when: { title: "When", type: "boolean" },
          value: { title: "Value", type: "string" },
        },
      },
    },
    enabled: { title: "Enabled", type: "boolean" },
  },
};

describe("a predicate inside a CEL region", () => {
  it("offers the value/tag picker, so an expression can be written", () => {
    render(
      <ResourceSchemaForm
        schema={choiceSchema}
        values={{ choices: [{ when: true, value: "a" }] }}
        onChange={() => undefined}
      />,
    );
    const pickers = getAllByTooltip(document.body, "How this value is written");
    // One for the row's `when`, one for its `value` — everything in the region.
    expect(pickers.length).toBeGreaterThanOrEqual(2);
    expect(pickers[0].textContent).toContain("value");
  });

  it("is still in force one level down, where a pointer-scoped form starts", () => {
    // The panel renders the ROW, so the array carrying the annotation is not in
    // the rendered subtree at all. Replaying the walk is what keeps the field
    // meaning the same thing from either route in.
    render(
      <ResourceSchemaForm
        schema={choiceSchema.properties.choices.items}
        values={{ when: true, value: "a" }}
        onChange={() => undefined}
        rootCelEval={celEvalModeAtPointer(choiceSchema, "/choices/0")}
      />,
    );
    expect(getAllByTooltip(document.body, "How this value is written").length).toBeGreaterThanOrEqual(2);
  });

  it("offers only the tags that can satisfy the slot", () => {
    // A predicate evaluates to a boolean, so `!cel` fits and `!literal` — which
    // always produces a string — cannot. Decided by the tag's declared produced
    // type against the slot, not by naming the field.
    const predicate = offeredValueTags({ type: "boolean" }, "runtime").map((t) => t.id);
    expect(predicate).toContain("cel");
    expect(predicate).not.toContain("literal");
    // A string slot still takes both.
    const text = offeredValueTags({ type: "string" }, "runtime").map((t) => t.id);
    expect(text).toEqual(expect.arrayContaining(["cel", "literal"]));
  });

  it("leaves an ordinary boolean flag outside any region as a plain checkbox", () => {
    render(
      <ResourceSchemaForm
        schema={{ type: "object", properties: { enabled: choiceSchema.properties.enabled } }}
        values={{ enabled: true }}
        onChange={() => undefined}
      />,
    );
    expect(queryByTooltip(document.body, "How this value is written")).toBeNull();
  });
});

describe("an accessor field", () => {
  // Named for the resource's consumer and never evaluated: `telo check` accepts
  // one `!path` as the field's whole value and refuses any tag beneath it.
  const schema = {
    type: "object",
    properties: {
      value: {
        title: "Value",
        type: "object",
        "x-telo-eval": "accessor",
        properties: { label: { title: "Label", type: "string" } },
      },
    },
  };

  it("offers !path alone at the field, and no tag beneath it", async () => {
    render(
      <ResourceSchemaForm
        schema={schema}
        values={{ value: { label: "Done" } }}
        onChange={() => undefined}
        // A provider's root is compile-eval, where a string field takes every
        // expression tag — the accessor field and its contents do not.
        rootCelEval="compile"
      />,
    );
    const pickers = getAllByTooltip(document.body, "How this value is written");
    expect(pickers).toHaveLength(1);

    await userEvent.click(pickers[0]);
    const offered = (await screen.findAllByRole("menuitem")).map(
      (item) => item.querySelector(".font-mono")?.textContent,
    );
    expect(offered).toEqual(["value", "!path"]);
  });

  it("offers no tag in a form rooted at the field, whose members are its value", () => {
    render(
      <ResourceSchemaForm
        schema={schema.properties.value}
        values={{ label: "Done" }}
        onChange={() => undefined}
        rootCelEval={celEvalModeAtPointer(schema, "/value")}
      />,
    );
    expect(celEvalModeAtPointer(schema, "/value/label")).toBe("accessor");
    expect(queryByTooltip(document.body, "How this value is written")).toBeNull();
  });
});

// What the form offers beside each field of a step, walked as the form walks
// it: node by node, each field's mode defaulting from its parent's.
type Schema = Record<string, any>;

function sequenceSchema(): Schema {
  const sequence = declarableBuiltinKinds().find(
    (kind) => (kind.metadata as { name?: string }).name === "Sequence",
  ) as { schema: Schema } | undefined;
  return sequence!.schema;
}

/** A loop kind's body: the region anchored on the list, the items the shared
 *  step grammar. */
function loopSchema(): Schema {
  const { $defs } = sequenceSchema();
  return {
    type: "object",
    $defs,
    properties: {
      steps: {
        type: "array",
        "x-telo-context": { type: "object", properties: { item: {} } },
        items: { $ref: "#/$defs/telo:Step", "x-telo-fragment": "Step" },
      },
    },
  };
}

function formTagsAt(root: Schema, path: string[]) {
  const defs = root.$defs ?? {};
  const resolve = (node: Schema): Schema => {
    let current = node;
    while (typeof current.$ref === "string" && current.$ref.startsWith("#/$defs/")) {
      current = { ...defs[current.$ref.slice("#/$defs/".length)], ...current, $ref: undefined };
    }
    return current;
  };
  const child = (node: Schema, key: string): Schema => {
    if (/^\d+$/.test(key)) return node.items;
    const holders = [node, ...(node.oneOf ?? []), ...(node.anyOf ?? [])].map(resolve);
    return holders.find((holder) => holder.properties?.[key])!.properties[key];
  };
  let node = root;
  let mode: ReturnType<typeof getCelEvalMode> = null;
  for (const key of path) {
    node = child(resolve(node), key);
    mode = getCelEvalMode(node as JsonSchemaProperty, mode);
  }
  const field = resolve(node) as JsonSchemaProperty;
  return {
    mode,
    tags: offeredValueTags(field, mode, false, false).map((tag) => tag.id),
  };
}

const positions: Array<[string, () => Schema, string[]]> = [
  ["a top-level Sequence", sequenceSchema, ["steps", "0"]],
  ["a loop kind's body", loopSchema, ["steps", "0"]],
  ["a catch: body", sequenceSchema, ["steps", "0", "catch", "0"]],
];

describe.each(positions)("a step in %s", (_label, schemaOf, at) => {
  const tagsOf = (...field: string[]) => formTagsAt(schemaOf(), [...at, ...field]);

  it("offers no tag on its name and its invoke", () => {
    expect(tagsOf("name")).toMatchObject({ mode: null, tags: expect.not.arrayContaining(["cel"]) });
    expect(tagsOf("invoke").mode).toBeNull();
    expect(tagsOf("invoke").tags).not.toContain("cel");
  });

  it("offers a per-call expression on if, when and inputs", () => {
    for (const field of ["if", "when", "inputs"]) {
      const { mode, tags } = tagsOf(field);
      expect(mode, field).toBe("runtime");
      if (field !== "inputs") expect(tags, field).toContain("cel");
    }
  });

  it("offers an at-start expression on timeout and the retry policy, per call on retryAfter", () => {
    expect(tagsOf("timeout").mode).toBe("compile");
    expect(tagsOf("timeout").tags).toContain("cel");
    expect(tagsOf("retry", "attempts")).toMatchObject({ mode: "compile" });
    expect(tagsOf("retry", "attempts").tags).toContain("cel");
    expect(tagsOf("retry", "retryAfter").mode).toBe("runtime");
  });
});
