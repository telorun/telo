import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { builtinDocumentSchema } from "../src/builtins.js";
import {
  celEvalModeAt,
  celEvalSites,
  implicitEvalSites,
  mergeCelEvalSites,
  type CelEvalSites,
} from "../src/eval-paths.js";
import { expandManifestFragments, MANIFEST_SCHEMA_URI, withSchemaFragments } from "../src/manifest-schemas.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

/**
 * A step body of the shared grammar is a boundary: nothing enclosing it reaches
 * in, and only the step fragments' own annotations decide what beneath it is
 * evaluated — an expression where the step engine evaluates one, a compile-time
 * value where it reads one once, a literal everywhere else.
 */

const cel = (source: string) => makeTaggedSentinel("cel", source);
const ref = (name: string) => makeTaggedSentinel("ref", name);
const steps = () => ({ type: "array", items: { $ref: `${MANIFEST_SCHEMA_URI}#/$defs/Step` } });

const modes = (sites: CelEvalSites, paths: readonly string[]) =>
  Object.fromEntries(paths.map((path) => [path, celEvalModeAt(sites, path)]));

const APPLICATION = celEvalSites(builtinDocumentSchema("Application"));
const SEQUENCE = celEvalSites(builtinDocumentSchema("Sequence"));

/** A loop kind binding `item` on its step list, beside a field of its own. */
const LOOP = withSchemaFragments({
  type: "object",
  properties: {
    label: { type: "string" },
    steps: { ...steps(), "x-telo-context": { type: "object", properties: { item: {} } } },
    handler: { type: "object", "x-telo-eval": "runtime", properties: { steps: steps() } },
  },
});

describe("the eval mode beneath a step body", () => {
  it("is null at a boot entry's name and dispatch reference, and the fragment's mode elsewhere", () => {
    expect(
      modes(APPLICATION, [
        "targets[0].name",
        "targets[0].invoke",
        "targets[0].when",
        "targets[0].inputs.x",
        "targets[0].timeout",
        "targets[0].retry.attempts",
        "targets[1].ref",
      ]),
    ).toEqual({
      "targets[0].name": null,
      "targets[0].invoke": null,
      "targets[0].when": "runtime",
      "targets[0].inputs.x": "runtime",
      "targets[0].timeout": "compile",
      "targets[0].retry.attempts": "compile",
      "targets[1].ref": null,
    });
  });

  it("is what the step fragments mark, at every depth of a sequence's steps", () => {
    expect(
      modes(SEQUENCE, [
        "steps[0].name",
        "steps[0].invoke",
        "steps[0].if",
        "steps[0].elseif[0].if",
        "steps[0].when",
        "steps[0].inputs.x",
        "steps[0].while",
        "steps[0].switch",
        "steps[0].value",
        "steps[0].value.nested[1]",
        "steps[0].throw.code",
        "steps[0].timeout",
        "steps[0].retry.attempts",
        "steps[0].retry.nonRetryable[0]",
        "steps[0].retry.retryAfter",
        "steps[0].cases.ready[0].name",
        "steps[0].then[1].if",
        "steps[0].then[1].name",
      ]),
    ).toEqual({
      "steps[0].name": null,
      "steps[0].invoke": null,
      "steps[0].if": "runtime",
      "steps[0].elseif[0].if": "runtime",
      "steps[0].when": "runtime",
      "steps[0].inputs.x": "runtime",
      "steps[0].while": "runtime",
      "steps[0].switch": "runtime",
      "steps[0].value": "runtime",
      "steps[0].value.nested[1]": "runtime",
      "steps[0].throw.code": "runtime",
      "steps[0].timeout": "compile",
      "steps[0].retry.attempts": "compile",
      "steps[0].retry.nonRetryable[0]": "compile",
      "steps[0].retry.retryAfter": "runtime",
      "steps[0].cases.ready[0].name": null,
      "steps[0].then[1].if": "runtime",
      "steps[0].then[1].name": null,
    });
  });

  it("stops every enclosing site: a region on the list, an error context, an enclosing x-telo-eval", () => {
    expect(
      modes(celEvalSites(LOOP), [
        "steps[0].name",
        "steps[0].if",
        "steps[0].catch[0].name",
        "steps[0].catch[0].if",
        "handler.steps[0].name",
        "handler.steps[0].when",
        "handler.other",
      ]),
    ).toEqual({
      "steps[0].name": null,
      "steps[0].if": "runtime",
      "steps[0].catch[0].name": null,
      "steps[0].catch[0].if": "runtime",
      "handler.steps[0].name": null,
      "handler.steps[0].when": "runtime",
      "handler.other": "runtime",
    });
  });

  it.each([
    ["a provider's implicit compile root", celEvalSites({ type: "object", "x-telo-eval": "compile" })],
    ["a base: child's own fields", implicitEvalSites({ base: {} })],
  ])("stops %s", (_, implicit) => {
    expect(modes(mergeCelEvalSites(celEvalSites(LOOP), implicit), ["label", "steps[0].name", "steps[0].if"])).toEqual({
      label: "compile",
      "steps[0].name": null,
      "steps[0].if": "runtime",
    });
  });

  it("is runtime anywhere in a list declared with the legacy x-telo-step-context", () => {
    const legacy = celEvalSites({
      type: "object",
      properties: {
        steps: {
          type: "array",
          "x-telo-step-context": { invoke: "invoke" },
          items: { type: "object", properties: { name: { type: "string" }, invoke: { type: "object" } } },
        },
      },
    });
    expect(modes(legacy, ["steps[0].name", "steps[0].invoke"])).toEqual({
      "steps[0].name": "runtime",
      "steps[0].invoke": "runtime",
    });
  });
});

const ANSWER = {
  kind: "Telo.Definition",
  metadata: { name: "Answer", module: "srv" },
  capability: "Telo.Invocable",
  schema: { type: "object" },
  outputType: { type: "object", properties: { n: { type: "integer" } }, required: ["n"], additionalProperties: false },
};

function diagnose(app: Record<string, unknown>, extra: Record<string, unknown>[] = []) {
  const definitions = [ANSWER, ...extra].map((doc) => {
    const copy = structuredClone(doc);
    expandManifestFragments(copy);
    return copy;
  });
  const manifests = [
    { kind: "Telo.Application", metadata: { name: "App", source: "telo.yaml" }, ...app },
    ...definitions,
    { kind: "srv.Answer", metadata: { name: "answer", source: "telo.yaml" } },
  ] as unknown as ResourceManifest[];
  return new StaticAnalyzer()
    .analyze(withSyntheticPositions(manifests))
    .map((d) => ({ code: d.code, path: (d.data as { path?: string }).path, message: d.message }));
}

describe("a boot list as a step body", () => {
  it("types a later entry's read of an earlier entry's result", () => {
    const found = diagnose({
      targets: [
        { name: "first", invoke: ref("answer") },
        { name: "second", invoke: ref("answer"), inputs: { n: cel("steps.first.result.n"), m: cel("steps.first.result.missing") } },
      ],
    }).filter((d) => d.code.startsWith("CEL_"));
    expect(found.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: "CEL_UNKNOWN_FIELD", path: "targets[1].inputs.m" },
    ]);
  });

  it("refuses an expression at an entry's name", () => {
    const found = diagnose({ targets: [{ name: cel("'first'"), invoke: ref("answer") }] }).filter(
      (d) => d.code === "CEL_IN_NON_EVAL_FIELD",
    );
    expect(found).toEqual([
      {
        code: "CEL_IN_NON_EVAL_FIELD",
        path: "targets[0].name",
        message: "Telo.Application/App: CEL at 'targets[0].name' is never evaluated — the field is read as written. Write a literal in place of the !cel tag.",
      },
    ]);
  });
});

describe("CEL_IN_NON_EVAL_FIELD's advice", () => {
  const kind = (module: string) => ({
    kind: "Telo.Definition",
    metadata: { name: "Thing", module },
    capability: "Telo.Service",
    schema: { type: "object", properties: { size: { type: "integer" } } },
  });
  const advice = (module: string) =>
    diagnose({}, [kind(module), { kind: `${module}.Thing`, metadata: { name: "thing", source: "telo.yaml" }, size: cel("1") }])
      .filter((d) => d.code === "CEL_IN_NON_EVAL_FIELD")
      .map((d) => d.message);

  it("is to annotate the field for a kind the entry's own module declares, and to write a literal for another module's", () => {
    expect(advice("App")).toEqual([
      "App.Thing/thing: CEL at 'size' is never evaluated — the field has no x-telo-eval / x-telo-context annotation, so its value is read as a literal. Annotate the field as a CEL slot or remove the !cel tag.",
    ]);
    expect(advice("srv")).toEqual([
      "srv.Thing/thing: CEL at 'size' is never evaluated — the field is read as written. Write a literal in place of the !cel tag.",
    ]);
  });
});

describe("a step field's region", () => {
  const loop = {
    kind: "Telo.Definition",
    metadata: { name: "Loop", module: "srv" },
    capability: "Telo.Runnable",
    schema: {
      type: "object",
      properties: { steps: { ...steps(), "x-telo-context": { type: "object", properties: { item: { type: "object", properties: { ok: { type: "boolean" } } } } } } },
    },
  };
  const api = {
    kind: "Telo.Definition",
    metadata: { name: "Api", module: "srv" },
    capability: "Telo.Mount",
    schema: {
      type: "object",
      properties: {
        routes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              handler: {
                "x-telo-ref": { kind: "Telo.Executable", use: "trigger.inbound" },
                "x-telo-context": { type: "object", properties: { request: { type: "object", properties: { path: { type: "string" } } } } },
              },
            },
          },
        },
      },
    },
  };
  const celFindings = (resources: Record<string, unknown>[]) => {
    const manifests = [
      { kind: "Telo.Application", metadata: { name: "App", source: "telo.yaml" } },
      ...[ANSWER, loop, api].map((doc) => {
        const copy = structuredClone(doc);
        expandManifestFragments(copy);
        return copy;
      }),
      { kind: "srv.Answer", metadata: { name: "answer", source: "telo.yaml" } },
      ...resources.map((r) => ({ ...r, metadata: { ...(r.metadata as object), source: "telo.yaml" } })),
    ] as unknown as ResourceManifest[];
    return new StaticAnalyzer()
      .analyze(withSyntheticPositions(manifests))
      .filter((d) => d.code.startsWith("CEL_"))
      .map((d) => `${d.code} ${(d.data as { path?: string }).path}`);
  };

  it("keeps the bindings of the list's own region and of the step body in scope", () => {
    expect(
      celFindings([
        {
          kind: "srv.Loop",
          metadata: { name: "each" },
          steps: [
            { name: "first", invoke: ref("answer") },
            { name: "check", if: cel("item.ok && steps.first.result.n > 0 && steps.first.result.missing"), then: [] },
          ],
        },
      ]),
    ).toEqual(["CEL_UNKNOWN_FIELD steps[1].if"]);
  });

  it("keeps the context an inline declaration is invoked in", () => {
    expect(
      celFindings([
        {
          kind: "srv.Api",
          metadata: { name: "api" },
          routes: [
            {
              handler: {
                kind: "Telo.Sequence",
                steps: [{ name: "check", if: cel("request.path == '/' && request.missing"), then: [] }],
              },
            },
          ],
        },
      ]),
    ).toEqual(["CEL_UNKNOWN_FIELD routes[0].handler.steps[0].if"]);
  });
});
