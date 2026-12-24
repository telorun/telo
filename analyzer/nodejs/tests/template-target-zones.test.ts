import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectFilePositions } from "../src/diagnostic-location.js";
import { flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A template body's `targets:` entries, inside whatever encloses the run of an
 * instance: every zone check follows one as it follows `run:`. Each set is
 * checked by both drivers — alone, and beside a choice — which must agree.
 */

const KINDS = readFileSync(new URL("./__fixtures__/repeat-safety/kinds.yaml", import.meta.url), "utf8");

const ROOT = (targets: string) => `kind: Telo.Application
metadata: { name: App }
imports: { Acme: ../acme/telo.yaml }
variables: { flag: { env: FLAG, type: boolean, default: false } }
targets: ${targets}
---
`;

const VARYING = `
---
kind: Telo.Sequence
metadata: { name: varying }
steps:
  - { name: pick, value: !if { if: !cel "variables.flag", then: 1, else: 2 } }
`;

const source = (files: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = files[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

interface Found {
  readonly code: string;
  readonly at: string;
  readonly message: string;
  readonly configurations?: unknown;
}

async function analyzed(text: string): Promise<Found[]> {
  const url = "/app/telo.yaml";
  const graph = await new Loader([source({ [url]: text, "/acme/telo.yaml": KINDS })]).loadGraph(url, { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { positions: collectFilePositions(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => {
      const { resource, path, configurations } = d.data as { resource: { name: string }; path?: string; configurations?: unknown };
      return {
        code: String(d.code),
        at: path ? `${resource.name} ${path}` : resource.name,
        message: d.message,
        ...(configurations ? { configurations } : {}),
      };
    })
    .sort((a, b) => (a.at + a.code < b.at + b.code ? -1 : 1));
}

/** What both drivers refuse over `documents`. */
async function errors(documents: string, targets = "[]"): Promise<Found[]> {
  const text = `${ROOT(targets)}${documents.trim()}\n`;
  const plain = await analyzed(text);
  expect(await analyzed(text + VARYING)).toEqual(plain);
  return plain;
}

const places = (found: readonly Found[]) => found.map(({ code, at }) => `${code} ${at}`);

/** A templated kind whose body holds `resources` and dispatches by `dispatch`. */
const templated = (name: string, role: string, resources: string, dispatch: string, schema = "url: { type: string }") => `kind: Telo.Definition
metadata: { name: ${name} }
extends: Telo.${role}
schema: { type: object, properties: { ${schema} } }
resources:
${resources
  .trim()
  .split("\n")
  .map((line) => `  ${line}`)
  .join("\n")}
${dispatch}`;

const RETRYING = `- { kind: Acme.Request, metadata: { name: send }, defaults: { verb: CREATE }, retry: { attempts: 3 } }`;

describe("a task a body starts", () => {
  const batch = (name: string, step: string) => templated(name, "Task", `- { kind: Acme.Batch, metadata: { name: work }, steps: [{ name: a, ${step} }] }`, "DISPATCH");
  const documents = `${batch("Mails", "invoke: { kind: Acme.Post, host: x }, inputs: { to: ada }")}
---
${batch("Waits", "invoke: { kind: Acme.Wait, topic: t }")}
---
${batch("Hints", "invoke: { kind: Acme.Lossy }")}
---
${batch("Writes", "invoke: { kind: Acme.Write }")}
---
kind: Telo.Sequence
metadata: { name: retried }
steps: [{ name: a, invoke: !ref mails, retry: { attempts: 3 } }]
---
{ kind: Acme.Worker, metadata: { name: worker }, invoke: !ref redelivered }
---
{ kind: Acme.Lock, metadata: { name: lock }, invoke: !ref waits }
---
kind: Acme.Run
metadata: { name: run }
steps: [{ name: a, invoke: !ref hints }]
---
{ kind: Acme.Tx, metadata: { name: tx }, invoke: !ref writes }
---
{ kind: Self.Mails, metadata: { name: mails } }
---
{ kind: Self.Mails, metadata: { name: redelivered } }
---
{ kind: Self.Waits, metadata: { name: waits } }
---
{ kind: Self.Hints, metadata: { name: hints } }
---
{ kind: Self.Writes, metadata: { name: writes } }
---
{ kind: Self.Writes, metadata: { name: outside } }`;

  it("is inside every region around the instance, as one `run:` forwards to is", async () => {
    const run = await errors(documents.replaceAll("DISPATCH", "run: !ref work"), "[!ref outside]");
    const targets = await errors(documents.replaceAll("DISPATCH", "targets: [!ref work]"), "[!ref outside]");
    expect(places(targets)).toEqual([
      "ZONE_REQUIREMENT_UNSATISFIED App targets[0]",
      "ZONE_ATTRIBUTE_VIOLATED hints",
      "ZONE_ATTRIBUTE_VIOLATED mails",
      "ZONE_ATTRIBUTE_VIOLATED redelivered",
      "ZONE_ATTRIBUTE_VIOLATED waits",
    ]);
    // The one difference is the key each path passes through.
    const worded = (found: readonly Found[]) => found.map((each) => ({ ...each, message: each.message.replaceAll("targets →", "run →") }));
    expect(worded(targets)).toEqual(worded(run));
  });
});

describe("an operation a body starts", () => {
  it("is called with nothing, however its entry is written", async () => {
    const found = await errors(
      `${templated("Written", "Task", RETRYING, "targets: [!ref send]")}
---
${templated("Inline", "Task", `- { kind: Acme.Unmarked, metadata: { name: other } }`, "targets: [{ kind: Acme.Request, defaults: { verb: CREATE }, retry: { attempts: 3 } }]")}
---
${templated("Repeated", "Task", RETRYING, `targets: [!for-each { in: !cel "self.on", emit: { kind: Acme.Request, defaults: { verb: !cel "each.value" }, retry: { attempts: 3 } } }]`, "on: { type: array, items: { type: string } }")}
---
${templated("Baked", "Task", RETRYING.replace("CREATE", "READ"), "targets: [!ref send]")}
---
{ kind: Self.Written, metadata: { name: written } }
---
{ kind: Self.Inline, metadata: { name: inline } }
---
{ kind: Self.Repeated, metadata: { name: repeated }, on: [READ, CREATE] }
---
{ kind: Self.Baked, metadata: { name: baked } }`,
      "[!ref written, !ref inline, !ref repeated, !ref baked]",
    );
    expect(places(found)).toEqual(["inline", "repeated", "written"].map((name) => `ZONE_ATTRIBUTE_VIOLATED ${name}`));
    expect(found[2]!.message).toContain("It runs again: the resource's own `retry` (attempts: 3)");
    expect(found[2]!.message).toContain("The call is written in the body of Self.Written (App.Written), to its entry `send`.");
    expect(found[2]!.message).toContain(
      "Fix, in this order: bake a literal `verb` (READ, REPLACE), or `lookup: true` (where that is true of the call) into " +
        "the resource, or start a `Telo.Sequence` in its place, whose step calls it with a stable value at `requestKey`;",
    );
  });

  it("holds where the option emitting it is taken", async () => {
    const found = await analyzed(`${ROOT("[!ref chosen, !ref inline]")}${templated(
      "Chosen",
      "Task",
      RETRYING,
      `targets: [!if { if: !cel "self.on", then: !ref send }]`,
      "on: { type: boolean, x-telo-eval: compile }",
    )}
---
${templated("Inline", "Task", `- { kind: Acme.Unmarked, metadata: { name: other } }`, `targets: [!if { if: !cel "self.on", then: { kind: Acme.Request, defaults: { verb: CREATE }, retry: { attempts: 3 } } }]`, "on: { type: boolean, x-telo-eval: compile }")}
---
{ kind: Self.Chosen, metadata: { name: chosen }, on: !cel "variables.flag" }
---
{ kind: Self.Inline, metadata: { name: inline }, on: !cel "variables.flag" }
`);
    expect(found.map(({ code, at, configurations }) => [code, at, configurations])).toEqual([
      ["ZONE_ATTRIBUTE_VIOLATED", "chosen", [{ "variables.flag": true }]],
      ["ZONE_ATTRIBUTE_VIOLATED", "inline", [{ "variables.flag": true }]],
    ]);
  });

  it("is handed neither the instance's arguments nor the body's `inputs:`", async () => {
    const found = await errors(`kind: Telo.Definition
metadata: { name: Job }
extends: Telo.Task
inputType: { type: object, properties: { requestKey: { type: string } } }
schema: { type: object, properties: { url: { type: string } } }
resources:
  ${RETRYING}
targets: [!ref send]
inputs: { requestKey: fixed }
---
kind: Telo.Sequence
metadata: { name: job }
steps: [{ name: a, invoke: { kind: Self.Job }, inputs: { requestKey: k } }]`);
    expect(places(found)).toEqual([
      // A task takes no arguments, and the ones a step writes clear nothing.
      "REFERENCE_KIND_MISMATCH job steps[0].invoke",
      "ZONE_ATTRIBUTE_VIOLATED job steps[0].invoke",
    ]);
  });
});

describe("a service a body starts", () => {
  it("leaves the region through its own trigger, unlike a task beside it", async () => {
    const service = (name: string, more = "") =>
      templated(
        name,
        "Service",
        `- { kind: Acme.Tick, metadata: { name: tick }, invoke: { kind: Acme.Post, host: x }, inputs: { to: ada } }
- { kind: Acme.Tick, metadata: { name: poll }, invoke: { kind: Acme.Wait, topic: t } }
- { kind: Acme.Batch, metadata: { name: mail }, steps: [{ name: a, invoke: { kind: Acme.Post, host: x }, inputs: { to: ada } }] }`,
        `targets: [!ref tick, !ref poll${more}]`,
      );
    const found = await errors(`${service("Quiet")}
---
${service("Mailing", ", !ref mail")}
---
${templated("Boot", "Task", "- { kind: Self.Quiet, metadata: { name: quiet } }", "run: !ref quiet")}
---
${templated("BootMailing", "Task", "- { kind: Self.Mailing, metadata: { name: mailing } }", "run: !ref mailing")}
---
kind: Telo.Sequence
metadata: { name: retried }
steps:
  - { name: a, invoke: !ref boot, retry: { attempts: 3 } }
  - { name: b, invoke: !ref bootMailing, retry: { attempts: 3 } }
---
{ kind: Acme.Lock, metadata: { name: lock }, invoke: !ref boot }
---
{ kind: Self.Boot, metadata: { name: boot } }
---
{ kind: Self.BootMailing, metadata: { name: bootMailing } }`);
    expect(places(found)).toEqual(["ZONE_ATTRIBUTE_VIOLATED bootMailing"]);
  });
});
