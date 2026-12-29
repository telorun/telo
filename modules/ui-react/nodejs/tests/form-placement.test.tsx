// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, type Rendered } from "./harness.js";
import { address, formNode, memoryState } from "./spec-nodes.js";
import { boundTo, expressionOf } from "./delegated-support.js";

let rendered: Rendered | undefined;
afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
});

const conformance = JSON.parse(readFileSync(join(process.cwd(), "../../ui/conformance/form-placement.json"), "utf8")) as { rows: { name: string; steps: Step[] }[] };

interface Step {
  pick?: string;
  type?: string;
  answer?: string;
  fails?: number;
  reload?: boolean;
  shows?: string[];
  failure?: string;
}

const picker = formNode("/unused", {
  id: "Test/picker",
  schema: {
    type: "object",
    required: ["group"],
    properties: { group: { type: "string", title: "Group", enum: ["north", "south"] }, note: { type: "string", title: "Note" } },
  },
  record: null,
  fields: [
    { type: "input", property: "group", label: "Group", control: "options" },
    { type: "input", property: "note", label: "Note", control: "auto" },
  ],
  state: memoryState(["group", "note"]),
});

const shown = (property: string) => ({ type: "value", value: boundTo("form", property), present: { type: "string" } });

const reading = {
  type: "query",
  query: {
    id: "Test/read",
    schema: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
    method: "GET",
    url: address("/api/groups/{group}", { group: boundTo("form", "group") }),
    input: null,
    query: {},
    form: "Test/picker",
    reloadOn: ["focus"],
  },
  content: [shown("group"), shown("note"), { type: "value", value: boundTo("data", "name"), present: { type: "string" } }],
  loading: [],
  failure: [{ type: "box", children: [{ type: "value", value: expressionOf('data == null ? "none" : data.name'), present: { type: "string" } }], press: null, fill: false }],
  fill: false,
};

describe("conformance/form-placement.json", () => {
  for (const row of conformance.rows) {
    it(row.name, async () => {
      const waiting: ((response: Response) => void)[] = [];
      rendered = await render({
        path: "/",
        answers: { "/api/groups": () => new Promise<Response>((resolve) => waiting.push(resolve)) },
        pages: { "/": { title: "Groups", children: [picker, reading] } },
      } as never);
      for (const step of row.steps) {
        if (step.pick !== undefined) await rendered.click(rendered.parts("option").find((option) => option.textContent === step.pick)!);
        if (step.type !== undefined) {
          const note = rendered.parts("input")[0];
          await rendered.enter(note, step.type);
          await rendered.commit(note, "enter");
        }
        if (step.reload) await act(async () => void window.dispatchEvent(new Event("focus")));
        if (step.answer !== undefined || step.fails !== undefined) {
          waiting.shift()!(new Response(JSON.stringify(step.fails === undefined ? { name: step.answer } : {}), { status: step.fails ?? 200, headers: { "content-type": "application/json" } }));
          await rendered.settle();
        }
        const drawn = rendered.parts("value").filter((each) => each.closest('[style*="display: none"]') === null);
        const said = (inFailure: boolean) => drawn.filter((each) => (each.closest('[data-telo-part="box"]') !== null) === inFailure).map((each) => each.textContent);
        expect({ shows: said(false), failure: said(true) }).toEqual({ shows: step.shows, failure: step.failure === undefined ? [] : [step.failure] });
      }
    });
  }
});
