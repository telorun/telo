import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectFilePositions } from "../src/diagnostic-location.js";
import { flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * `steps.<name>` is refused where no execution order of the step body can have
 * run step `<name>`, and nowhere a run can.
 */

const source = (files: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = files[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

/** Every error `telo check` reports for `documents`, as `<code> <path>`. */
async function errors(documents: string, root = "kind: Telo.Application\nmetadata: { name: App }"): Promise<string[]> {
  const url = "/app/telo.yaml";
  const graph = await new Loader([source({ [url]: `${root}\n---\n${documents}` })]).loadGraph(url, {
    desugarImports: true,
  });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { positions: collectFilePositions(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { path?: string } | undefined)?.path ?? ""}`);
}

const sequence = (steps: string) => `kind: Telo.Sequence\nmetadata: { name: job }\nsteps:\n${steps}`;
const refused = (path: string) => `STEP_RESULT_UNAVAILABLE ${path}`;

describe("a read of a step that cannot have run", () => {
  it("refuses a step written after the reading one, and the reading step itself", async () => {
    expect(
      await errors(
        sequence(`  - { name: hello, value: !interpolate "Hello \${{ steps.read.result }}!" }
  - { name: read, value: Ann }
  - { name: count, value: !cel "steps.count.result" }
`),
      ),
    ).toEqual([refused("steps[0].value"), refused("steps[2].value")]);
  });

  it("refuses it in an application's inline targets", async () => {
    expect(
      await errors(
        `kind: Telo.Value\nmetadata: { name: echo }\nvalue: !cel "inputs.text"\ninputType: { kind: Telo.JsonSchema, schema: { type: object, properties: { text: { type: string } } } }\n`,
        `kind: Telo.Application
metadata: { name: App }
targets:
  - { name: hello, invoke: !ref echo, inputs: { text: !cel "string(steps.read.result)" } }
  - { name: read, invoke: !ref echo, inputs: { text: Ann } }`,
      ),
    ).toEqual([refused("targets[0].inputs.text")]);
  });

  it("accepts a step an earlier one of the same name seeds", async () => {
    expect(
      await errors(
        sequence(`  - { name: total, value: 0 }
  - { name: total, value: !cel "steps.total.result + 1" }
`),
      ),
    ).toEqual([]);
  });

  it("refuses the other branch of an if:, and accepts either branch after it", async () => {
    expect(
      await errors(
        sequence(`  - name: choose
    if: !cel "true"
    then: [{ name: yes, value: 1 }]
    elseif: [{ if: !cel "steps.yes.result == 1", then: [{ name: maybe, value: 2 }] }]
    else: [{ name: no, value: !cel "steps.yes.result" }]
  - { name: after, value: !cel "[steps.yes.result, steps.maybe.result, steps.no.result]" }
`),
      ),
    ).toEqual([refused("steps[0].elseif[0].if"), refused("steps[0].else[0].value")]);
  });

  it("refuses a catch: step read in try:, and accepts try: steps in catch: and finally:", async () => {
    expect(
      await errors(
        sequence(`  - name: attempt
    try: [{ name: first, value: !cel "steps.recovered.result" }]
    catch: [{ name: recovered, value: !cel "steps.first.result" }]
    finally: [{ name: done, value: !cel "[steps.first.result, steps.recovered.result]" }]
`),
      ),
    ).toEqual([refused("steps[0].try[0].value")]);
  });

  it("accepts a later step of the same loop body, and refuses it in an unseeded while:", async () => {
    expect(
      await errors(
        sequence(`  - name: paging
    while: !cel "steps.page.result < 3"
    do:
      - { name: previous, value: !cel "has(steps.page) ? steps.page.result : 0" }
      - { name: next, value: !cel "steps.page.result" }
      - { name: page, value: 1 }
`),
      ),
    ).toEqual([refused("steps[0].while")]);
  });

  it("accepts a read a presence test guards, in the expression or an enclosing condition", async () => {
    expect(
      await errors(
        sequence(`  - name: paging
    while: !cel "!has(steps.page) || steps.page.result < 3"
    do:
      - name: again
        if: !cel "has(steps.page)"
        then: [{ name: seen, value: !cel "steps.page.result" }]
      - { name: page, value: 1 }
  - name: peek
    when: !cel "has(steps.late)"
    invoke: !ref echo
    inputs: { text: !cel "string(steps.late.result)" }
  - { name: late, value: 1 }
`) + `---\nkind: Telo.Value\nmetadata: { name: echo }\nvalue: !cel "inputs.text"\ninputType: { kind: Telo.JsonSchema, schema: { type: object, properties: { text: { type: string } } } }\n`,
      ),
    ).toEqual([]);
  });

  it("judges a step a choice writes", async () => {
    expect(
      await errors(
        sequence(`  - { name: early, value: !cel "steps.chosen.result" }
  - !if
    if: !cel "variables.flag"
    then: { name: chosen, value: 1 }
    else: { name: chosen, value: 2 }
  - { name: reader, value: !cel "steps.chosen.result" }
`),
        "kind: Telo.Application\nmetadata: { name: App }\nvariables:\n  flag: { env: FLAG, type: boolean, default: false }",
      ),
    ).toEqual([refused("steps[0].value")]);
  });

  it("judges a step body a template entry writes", async () => {
    expect(
      await errors(
        `kind: Telo.Definition
metadata: { name: Greeter }
capability: Telo.Invocable
schema: { type: object }
resources:
  - kind: Telo.Sequence
    metadata: { name: greet }
    steps:
      - { name: hello, value: !cel "steps.read.result" }
      - { name: read, value: Ann }
invoke: !ref greet
`,
        "kind: Telo.Library\nmetadata: { name: Lib }",
      ),
    ).toEqual([refused("resources[0].steps[0].value")]);
  });
});
