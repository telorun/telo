import { describe, expect, it } from "vitest";
import { parseExpression } from "@telorun/cel";
import { CATALOG_PLACEHOLDERS } from "@telorun/templating";
import { StaticAnalyzer } from "../src/analyzer.js";
import { CLOCK_ROOT } from "../src/clock-root.js";
import { collectFilePositions } from "../src/diagnostic-location.js";
import { flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * The `clock` root: read where the kernel evaluates per call, typed by the built-in
 * `Clock` fragment, absent where a value is fixed at load, and a time-varying read
 * inside an idempotent region.
 */

function source(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
  };
}

async function check(text: string): Promise<Array<[string, string]>> {
  const url = "/app/telo.yaml";
  const graph = await new Loader([source({ [url]: text })]).loadGraph(url, { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { positions: collectFilePositions(graph) })
    .filter((d) => d.code !== "UNUSED_DECLARATION")
    .map((d) => [String(d.code), d.message]);
}

const app = (rest: string, timeZone = "") => `kind: Telo.Application
metadata: { name: Clocked }
variables:
  flag: { env: FLAG, type: boolean, default: false }
${timeZone}targets:
  - !ref job
---
kind: Telo.Value
metadata: { name: echo }
value: !cel "inputs"
${rest}`;

const job = (step: string) => `---
kind: Telo.Sequence
metadata: { name: job }
steps:
${step}`;

describe("the clock root", () => {
  it("is what Telo hands the catalog for the current instant", () => {
    const root = parseExpression(CATALOG_PLACEHOLDERS._now!).root;
    expect(root.kind === "select" && root.operand.kind === "ident" ? root.operand.name : undefined).toBe(CLOCK_ROOT);
  });

  it("is a timestamp in a step's inputs and its when", async () => {
    expect(
      await check(
        app(
          job(`  - name: a
    when: !cel "clock.now > timestamp('2020-01-01T00:00:00Z')"
    invoke: !ref echo
    inputs:
      day: !cel "dateIn(clock.now, 'Etc/GMT-5')"
      later: !cel "clock.now + duration('72h')"`),
        ),
      ),
    ).toEqual([]);
  });

  it("is a timestamp in an Application's inline boot target, a step its kind declares", async () => {
    expect(
      await check(`kind: Telo.Application
metadata: { name: Booted }
targets:
  - name: stamp
    invoke: !ref echo
    inputs: { at: !cel "clock.now" }
    when: !cel "clock.now > timestamp('2020-01-01T00:00:00Z')"
---
kind: Telo.Value
metadata: { name: echo }
value: !cel "inputs"`),
    ).toEqual([]);
  });

  it("is a timestamp in a with: member's creation-time fields, and not in what is decided at load", async () => {
    const found = await check(`kind: Telo.Application
metadata: { name: Scoped }
targets:
  - !ref job
---
kind: Telo.Definition
metadata: { name: Stamp }
extends: Telo.Value
schema:
  type: object
  properties: { at: { x-telo-type: Telo.Timestamp } }
base:
  value: !cel "string(self.at)"
---
kind: Self.Stamp
metadata: { name: atLoad }
at: !cel "clock.now"
---
kind: Telo.Sequence
metadata: { name: job }
with:
  - kind: Self.Stamp
    metadata: { name: fresh }
    at: !cel "clock.now"
  - kind: Self.Stamp
    metadata: { name: legacy }
    at: !cel "now()"
  - kind: Telo.Value
    metadata: { name: chosen }
    value: !if
      if: !cel "clock.now > timestamp('2020-01-01T00:00:00Z')"
      then: 1
      else: 2
steps:
  - name: read
    invoke: !ref fresh
  - name: again
    invoke: !ref legacy
  - name: picked
    invoke: !ref chosen`);
    expect(found).toEqual([
      ["CEL_UNKNOWN_IDENTIFIER", expect.stringMatching(/^Self\.Stamp \(Scoped\.Stamp\)\/atLoad: .*unknown identifier 'clock'/)],
      ["DEPRECATED_FUNCTION", expect.stringContaining("`now()` is deprecated: the current instant is a value rather than a call; write `clock.now` instead")],
      ["CEL_UNKNOWN_IDENTIFIER", expect.stringContaining("The condition of '!if': unknown identifier 'clock'")],
    ]);
  });

  it("holds only now", async () => {
    expect(
      await check(
        app(
          job(`  - name: a
    invoke: !ref echo
    inputs: { day: !cel "clock.today" }`),
        ),
      ),
    ).toEqual([["CEL_UNKNOWN_FIELD", expect.stringContaining("'clock.today' is not defined (available: now)")]]);
  });

  it("is not in scope where a value is fixed at load", async () => {
    expect(await check(app(job(`  - name: a\n    invoke: !ref echo`), `timeZone: !cel "string(clock.now)"\n`))).toEqual([
      ["CEL_UNKNOWN_IDENTIFIER", expect.stringContaining("unknown identifier 'clock'")],
    ]);
  });

  it("is not in scope at a step's timeout or retry policy, evaluated once at creation", async () => {
    const found = await check(`kind: Telo.Application
metadata: { name: Timed }
targets:
  - name: boot
    invoke: !ref echo
    timeout: !cel "duration(string(int(clock.now)) + 's')"
  - !ref stack
  - !ref job
---
kind: Telo.Value
metadata: { name: echo }
value: !cel "inputs"
---
kind: Telo.Target
metadata: { name: stack }
targets:
  - invoke: !ref echo
    retry: { attempts: !cel "int(clock.now) % 2" }
---
kind: Telo.Sequence
metadata: { name: job }
steps:
  - name: a
    invoke: !ref echo
    when: !cel "clock.now > timestamp('2020-01-01T00:00:00Z')"
    retry: { maxDelay: !cel "duration(string(int(clock.now)) + 's')" }`);
    expect(found).toEqual([
      ["CEL_UNKNOWN_IDENTIFIER", expect.stringContaining("unknown identifier 'clock'")],
      ["CEL_UNKNOWN_IDENTIFIER", expect.stringContaining("unknown identifier 'clock'")],
      ["CEL_UNKNOWN_IDENTIFIER", expect.stringContaining("unknown identifier 'clock'")],
    ]);
  });

  it("is not in scope in a function body, which takes the instant as a parameter instead", async () => {
    expect(
      await check(
        app(`${job(`  - name: a
    invoke: !ref echo
    inputs: { at: !cel "Self.stamp(clock.now)" }`)}
---
kind: Telo.Function
metadata: { name: stamp }
params:
  - { name: at, schema: { x-telo-type: Telo.Timestamp } }
returns: { schema: { type: string } }
body: !cel "string(at)"
---
kind: Telo.Function
metadata: { name: unscoped }
returns: { schema: { type: string } }
body: !cel "string(clock.now)"`),
      ),
    ).toEqual([["CEL_UNKNOWN_IDENTIFIER", expect.stringContaining("unknown identifier 'clock'")]]);
  });

  it("is a time-varying read inside an idempotent region, while a function taking an instant stays deterministic", async () => {
    const region = (input: string, chosen = false) =>
      check(
        app(`${job(`  - name: once\n    invoke: !ref importAll`)}${
          chosen
            ? `
---
kind: Telo.Value
metadata: { name: picked }
value: !if
  if: !cel "variables.flag"
  then: 1
  else: 2`
            : ""
        }
---
kind: Telo.Definition
metadata: { name: Once }
capability: Telo.Invocable
schema:
  type: object
  properties:
    steps:
      type: array
      items: { $ref: "telo://manifest#/$defs/Step" }
      x-telo-provides-zone:
        idempotent: re-running the body is a no-op
controllers:
  - pkg:telo/local/js?path=./nodejs/once.mjs&local_path=./nodejs/src/index.ts#Once
---
kind: Self.Once
metadata: { name: importAll }
steps:
  - name: put
    invoke: !ref echo
    inputs: { key: !cel "${input}" }
---
kind: Telo.Function
metadata: { name: stamp }
params:
  - { name: at, schema: { x-telo-type: Telo.Timestamp } }
returns: { schema: { type: string } }
body: !cel "string(at)"`),
      ).then((found) => found.filter(([code]) => code === "DURABLE_NONDETERMINISM"));
    expect(await region("clock.now")).toEqual([
      ["DURABLE_NONDETERMINISM", expect.stringContaining("'clock.now' is evaluated inside a region declared idempotent")],
    ]);
    expect(await region("Self.stamp(timestamp('2020-01-01T00:00:00Z'))")).toEqual([]);
    // Over several configurations too: a choice elsewhere in the manifest.
    expect(await region("clock.now", true)).toEqual([
      ["DURABLE_NONDETERMINISM", expect.stringContaining("'clock.now' is evaluated inside a region declared idempotent")],
    ]);
  });

  it("is a time-varying read inside an idempotent region only where the value read is the clock's", async () => {
    const found = await check(
      app(`${job(`  - name: once\n    invoke: !ref importAll`)}
---
kind: Telo.Value
metadata: { name: source }
outputType: !if
  if: !cel "variables.flag"
  then: { kind: Telo.JsonSchema, schema: { $ref: "telo://manifest#/$defs/Clock" } }
  else: { kind: Telo.JsonSchema, schema: { type: object, properties: { now: { x-telo-type: Telo.Timestamp } } } }
value: !cel "{'now': timestamp('2020-01-01T00:00:00Z')}"
---
kind: Telo.Definition
metadata: { name: Once }
capability: Telo.Invocable
schema:
  type: object
  properties:
    steps:
      type: array
      items: { $ref: "telo://manifest#/$defs/Step" }
      x-telo-provides-zone:
        idempotent: re-running the body is a no-op
controllers:
  - pkg:telo/local/js?path=./nodejs/once.mjs&local_path=./nodejs/src/index.ts#Once
---
kind: Self.Once
metadata: { name: importAll }
steps:
  - name: read
    invoke: !ref source
  - name: put
    invoke: !ref echo
    inputs: { key: !cel "steps.read.result.now" }`),
    );
    expect(found).toEqual([
      [
        "DURABLE_NONDETERMINISM",
        expect.stringMatching(/^'steps\.read\.result\.now' is evaluated inside a region declared idempotent .* \(when variables\.flag is true\)$/),
      ],
    ]);
  });

  it("is an unknown identifier in a rule condition, judged at the kind with no resource of it", async () => {
    expect(
      await check(`kind: Telo.Application
metadata: { name: Ruled }
---
kind: Telo.Definition
metadata: { name: Price }
capability: Telo.Provider
schema:
  type: object
  properties:
    at: { type: string }
  x-telo-resource-rules:
    - condition: !cel "clock.now > timestamp(self.at)"
      code: PRICE_FRESH
      message: fresh
controllers:
  - pkg:telo/local/js?path=./nodejs/price.mjs&local_path=./nodejs/src/index.ts#Price`),
    ).toEqual([["CEL_UNKNOWN_IDENTIFIER", expect.stringContaining("Rule condition: unknown identifier 'clock'")]]);
  });

  it("is reported once in a rule condition, where the kind declares it, and the rule is not run", async () => {
    const kinds = `kind: Telo.Application
metadata: { name: Ruled }
---
kind: Telo.Definition
metadata: { name: Price }
capability: Telo.Provider
controllers:
  - pkg:telo/local/js?path=./nodejs/price.mjs&local_path=./nodejs/src/index.ts#Price
schema:
  type: object
  properties:
    at: { type: string }
    feed: { x-telo-ref: { kind: Self.Price, use: dependency } }
  x-telo-resource-rules:
    - condition: !cel "clock.now > timestamp(self.at)"
      code: PRICE_FRESH
      message: fresh
  x-telo-referrer-rules:
    - condition: !cel "clock.now > timestamp(referrer.at)"
      code: PRICE_FED_FRESH
      message: fed fresh
---
kind: Self.Price
metadata: { name: base }
at: "2020-01-01T00:00:00Z"
---
kind: Self.Price
metadata: { name: derived }
at: "2020-01-01T00:00:00Z"
feed: !ref base`;
    expect(await check(kinds)).toEqual([
      ["CEL_UNKNOWN_IDENTIFIER", expect.stringContaining("Rule condition: unknown identifier 'clock'")],
      ["CEL_UNKNOWN_IDENTIFIER", expect.stringContaining("Rule condition: unknown identifier 'clock'")],
    ]);
  });

  it("is an unknown identifier in a choice, while a declared root not decided before boot stays undecidable", async () => {
    const choice = (condition: string) =>
      check(`kind: Telo.Application
metadata: { name: Chosen }
---
kind: Telo.Value
metadata: { name: probe }
value: !if
  if: !cel "${condition}"
  then: 1
  else: 2`).then((found) => found.map(([code]) => code));
    expect(await choice("clock.now > timestamp('2026-01-01T00:00:00Z')")).toEqual(["CEL_UNKNOWN_IDENTIFIER"]);
    expect(await choice("resources.probe.status.ready")).toEqual(["BRANCH_UNDECIDABLE"]);
  });
});
