// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { render, type Rendered } from "./harness.js";
import { address, defaultFailure, formNode, memoryState } from "./spec-nodes.js";
import { boundTo } from "./delegated-support.js";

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
  shows?: string[];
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
    reloadOn: [],
  },
  content: [shown("group"), shown("note"), { type: "value", value: boundTo("data", "name"), present: { type: "string" } }],
  loading: [],
  failure: [defaultFailure],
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
        if (step.answer !== undefined) {
          waiting.shift()!(new Response(JSON.stringify({ name: step.answer }), { headers: { "content-type": "application/json" } }));
          await rendered.settle();
        }
        expect(rendered.parts("value").map((value) => value.textContent)).toEqual(step.shows);
      }
    });
  }
});
