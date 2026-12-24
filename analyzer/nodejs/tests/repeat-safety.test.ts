import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectFilePositions } from "../src/diagnostic-location.js";
import { flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { AnalysisDiagnostic, ManifestSource } from "../src/types.js";

/**
 * A call that is not safe to repeat, inside anything that repeats it. Every case
 * is checked by both drivers — a set no choice varies, and the same set beside a
 * choice, which the pass over every configuration judges — and they must agree.
 */

const KINDS = readFileSync(new URL("./__fixtures__/repeat-safety/kinds.yaml", import.meta.url), "utf8");

const source = (files: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = files[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

const ROOT = `kind: Telo.Application
metadata: { name: App }
imports: { Acme: ../acme/telo.yaml }
variables:
  flag: { env: FLAG, type: boolean, default: false }
  n: { env: N, type: integer, default: 1 }
  k: { env: K, type: string }
secrets:
  s: { env: S, type: string }
`;

/** A document whose one choice sends the set to the pass over every configuration. */
const VARYING = `
---
kind: Telo.Sequence
metadata: { name: varying }
steps:
  - { name: pick, value: !if { if: !cel "variables.flag", then: 1, else: 2 } }
`;

interface Found {
  readonly at: string;
  readonly message: string;
}

async function analyzed(text: string): Promise<AnalysisDiagnostic[]> {
  const url = "/app/telo.yaml";
  const graph = await new Loader([source({ [url]: text, "/acme/telo.yaml": KINDS })]).loadGraph(url, { desugarImports: true });
  return new StaticAnalyzer().analyze(flattenForAnalyzer(graph), { positions: collectFilePositions(graph) });
}

const refused = (found: readonly AnalysisDiagnostic[]): Found[] =>
  found
    .filter((d) => d.code === "ZONE_ATTRIBUTE_VIOLATED")
    .map((d) => {
      const { resource, path } = d.data as { resource: { name: string }; path?: string };
      // Placement spells the kind of a finding it moves out of a body per driver: as written, or with its canonical name.
      const message = d.message.replace(/^([^:]*: `[^` ]+) \([^)]*\)(?=` body entry)/, "$1");
      return { at: path ? `${resource.name} ${path}` : resource.name, message };
    })
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

/** What both drivers refuse over `documents`, each clean of anything else but an
 *  error of the code `beside`. */
async function repeats(documents: string, targets = "[]", beside?: string): Promise<Found[]> {
  const text = `${ROOT}targets: ${targets}\n---\n${documents.trim()}\n`;
  const plain = await analyzed(text);
  const varied = await analyzed(text + VARYING);
  const others = [...plain, ...varied].filter((d) => d.severity === 1 && d.code !== "ZONE_ATTRIBUTE_VIOLATED" && d.code !== beside);
  expect(others.map((d) => `${d.code} ${JSON.stringify(d.data)} ${d.message}`)).toEqual([]);
  expect(refused(varied)).toEqual(refused(plain));
  return refused(plain);
}

const places = async (documents: string, targets?: string) => (await repeats(documents, targets)).map((found) => found.at);

const POST = `kind: Acme.Request
metadata: { name: post }
defaults: { verb: CREATE }`;

const sequence = (name: string, steps: string) => `kind: Telo.Sequence
metadata: { name: ${name} }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    properties:
      id: { type: string }
      maybe: { type: [string, "null"] }
      verb: { type: string }
      items: { type: array, items: { type: object, required: [id, body], properties: { id: { type: string }, body: { type: string } } } }
      loose: { type: array, items: { type: object, required: [body], properties: { id: { type: string }, body: { type: string } } } }
steps:
${steps
  .trim()
  .split("\n")
  .map((line) => `  ${line}`)
  .join("\n")}`;

/** A worker over a sequence holding `steps`, delivered with no retry of its own. */
const handled = (steps: string, retry = "{ attempts: 0 }") => `kind: Acme.Worker
metadata: { name: worker }
retry: ${retry}
inputs: { id: !cel "delivery.messageId", items: [] }
invoke: !ref handler
---
${sequence("handler", steps)}`;

describe("a step's retry", () => {
  it("refuses a keyless call under any budget but a literal 0, whichever way the kind extends the hazard", async () => {
    const found = await repeats(
      sequence(
        "job",
        `
- { name: a, invoke: { kind: Acme.Post, host: x }, inputs: { to: ada }, retry: { attempts: 3 } }
- { name: b, invoke: { kind: Acme.Courier, server: x }, inputs: { to: ada }, retry: { attempts: !cel "variables.n" } }
- { name: c, invoke: { kind: Acme.Post, host: x }, inputs: { to: ada }, retry: { attempts: 0 } }
- { name: d, invoke: { kind: Acme.Post, host: x }, inputs: { to: ada } }
- { name: e, invoke: { kind: Acme.Unmarked }, retry: { attempts: 3 } }`,
      ),
    );
    expect(found.map((each) => each.at)).toEqual(["job steps[0]", "job steps[1]"]);
    expect(found[0]!.message).toBe(
      "Acme.Post is not safe to repeat: a message already accepted cannot be taken back. It runs again: the step's " +
        "`retry` (attempts: 3) repeats it after an attempt that may already have taken effect. Fix, in this order: write " +
        "a stable value at an input that clears it (this kind has none); remove the retry or move it to the step that " +
        "fails. A guard (a slot that declares `idempotent`) does not help: a retry fires only after a failure, and a " +
        "failed guard body may run again.",
    );
    expect(found[1]!.message).toContain("(attempts: computed)");
  });

  it("reads an application's targets: entries as steps", async () => {
    expect(
      await places(
        POST,
        `
  - invoke: !ref post
    inputs: { verb: READ }
    retry: { attempts: 3 }
  - invoke: !ref post
    retry: { attempts: 3 }`,
      ),
    ).toEqual(["App targets[1]"]);
  });
});

describe("a region a slot declares", () => {
  it("refuses a keyless call in a redelivered handler and in a body re-run from a record, accepting one outside", async () => {
    const found = await repeats(`${handled(`- { name: a, invoke: { kind: Acme.Post, host: x }, inputs: { to: ada } }`)}
---
kind: Acme.Run
metadata: { name: run }
steps:
  - { name: a, invoke: { kind: Acme.Post, host: x }, inputs: { to: ada } }
---
${sequence("plain", `- { name: a, invoke: { kind: Acme.Post, host: x }, inputs: { to: ada } }`)}`);
    expect(found.map((each) => each.at)).toEqual(["handler steps[0]", "run steps[0]"]);
    expect(found[0]!.message).toContain("It runs again: a lapsed lease hands the message to another worker (Acme.Worker 'worker').");
    expect(found[0]!.message).toContain("place the call in a slot that declares `idempotent`");
    expect(found[1]!.message).toContain("It runs again: the step in flight at a crash runs again (Acme.Run 'run').");
  });

  it("clears a call by a literal the kind lists, whether the call, the resource or the schema's default writes it", async () => {
    expect(
      await places(
        `${handled(`
- { name: written, invoke: !ref bare, inputs: { verb: REPLACE } }
- { name: omitted, invoke: !ref bare }
- { name: baked, invoke: !ref reading, inputs: { body: { q: 1 } } }
- { name: stated, invoke: !ref post, inputs: { lookup: true } }
- { name: mapped, invoke: { kind: Acme.Preset, does: READ } }
- { name: other, invoke: !ref bare, inputs: { verb: CREATE } }
- { name: cased, invoke: !ref bare, inputs: { verb: read } }
- { name: computed, invoke: !ref bare, inputs: { verb: !cel "inputs.id" } }
- { name: bakedOther, invoke: !ref post }
- { name: unstated, invoke: !ref post, inputs: { lookup: false } }
- { name: mappedOther, invoke: { kind: Acme.Preset, does: CREATE } }`)}
---
${POST}
---
{ kind: Acme.Request, metadata: { name: bare } }
---
{ kind: Acme.Request, metadata: { name: reading }, defaults: { verb: READ } }`),
    ).toEqual([
      "handler steps[10]",
      "handler steps[5]",
      "handler steps[6]",
      "handler steps[7].inputs.verb",
      "handler steps[8]",
      "handler steps[9]",
    ]);
  });

  describe("a member a call leaves out, kept at several places of the resource", () => {
    /** An unsafe kind falling back to its `defaults.verb`, then its own `verb`. */
    const sender = (name: string, verb: string, defaultAt?: string) => `kind: Telo.Definition
metadata: { name: ${name} }
extends: Telo.Operation
controllers: ["pkg:npm/acme"]
inputType:
  type: object
  properties:
    verb: { ${verb}, x-telo-idempotent-input: { enum: [READ]${defaultAt ? `, defaultAt: ${defaultAt}` : ""} } }
schema:
  type: object
  x-telo-violates-zone: { repeated: a transmitted request may have taken effect }
  properties:
    defaults: { type: object, x-telo-eval: compile, properties: { verb: { type: [string, "null"], default: READ } } }
    verb: { type: string }`;
    const STRING = "type: string";
    const LAYERED = sender("Layered", STRING, "[/defaults/verb, /verb]");
    /** Which of `cases`, each an invocation under a step's retry, is refused. */
    const refusedOf = async (kinds: string, cases: Record<string, string>, beside?: string) => {
      const names = Object.keys(cases);
      const steps = names.map((name) => `- { name: ${name}, ${cases[name]}, retry: { attempts: 3 } }`).join("\n");
      const found = await repeats(`${kinds}\n---\n${sequence("job", steps)}`, "[]", beside);
      return names.filter((_, i) => found.some(({ at }) => at.startsWith(`job steps[${i}]`)));
    };

    it("is what the first place holding anything says, a schema's default read once none does", async () => {
      expect(
        await refusedOf(LAYERED, {
          first: "invoke: { kind: Self.Layered, defaults: { verb: READ }, verb: CREATE }",
          firstUnsafe: "invoke: { kind: Self.Layered, defaults: { verb: CREATE }, verb: READ }",
          // The first place's schema default is READ, and the second is written.
          secondWritten: "invoke: { kind: Self.Layered, verb: CREATE }",
          secondBesideAnEmptyFirst: "invoke: { kind: Self.Layered, defaults: {}, verb: CREATE }",
          nothingWritten: "invoke: { kind: Self.Layered }",
          nullFirst: "invoke: { kind: Self.Layered, defaults: { verb: null }, verb: READ }",
          computedFirst: `invoke: { kind: Self.Layered, defaults: { verb: !cel "variables.k" }, verb: READ }`,
          computedAbove: `invoke: { kind: Self.Layered, defaults: !cel "{'verb': variables.k}", verb: READ }`,
          theCall: "invoke: { kind: Self.Layered, verb: CREATE }, inputs: { verb: READ }",
        }),
      ).toEqual(["firstUnsafe", "secondWritten", "secondBesideAnEmptyFirst", "nullFirst", "computedFirst", "computedAbove"]);
    });

    it("is read off what a mapping hands the kind, the child's own defaults included where it holds them", async () => {
      const child = (name: string, schema: string, base: string) => `kind: Telo.Definition
metadata: { name: ${name} }
extends: Self.Layered
schema: { type: object, properties: { ${schema} } }
base: ${base}`;
      const kinds = [
        LAYERED,
        child("Create", "url: { type: string }", "{ verb: CREATE }"),
        child("Does", "does: { type: string, default: CREATE }", `{ defaults: { verb: !cel "self.does" }, verb: READ }`),
        child(
          "Handed",
          "opts: { type: object, properties: { verb: { type: string, default: READ } } }",
          `{ defaults: !cel "self.opts", verb: CREATE }`,
        ),
      ].join("\n---\n");
      expect(
        await refusedOf(kinds, {
          mapped: "invoke: { kind: Self.Create }",
          childDefault: "invoke: { kind: Self.Does }",
          childWritten: "invoke: { kind: Self.Does, does: READ }",
          // A member of an object the child does not hold is handed to nothing.
          handedNothing: "invoke: { kind: Self.Handed }",
          handedFilled: "invoke: { kind: Self.Handed, opts: {} }",
        }),
      ).toEqual(["mapped", "childDefault", "handedNothing"]);
    });

    it("is the member's own default where it has one, and one place reads alike alone or in a list", async () => {
      const kinds = [
        sender("Own", "type: string, default: CREATE", "/verb"),
        sender("Alone", STRING, "/verb"),
        sender("Listed", STRING, "[/verb]"),
      ].join("\n---\n");
      expect(
        await refusedOf(
          kinds,
          {
            own: "invoke: { kind: Self.Own, verb: READ }",
            alone: "invoke: { kind: Self.Alone, verb: READ }",
            listed: "invoke: { kind: Self.Listed, verb: READ }",
            aloneUnsafe: "invoke: { kind: Self.Alone, verb: CREATE }",
            listedUnsafe: "invoke: { kind: Self.Listed, verb: CREATE }",
          },
          "SCHEMA_VIOLATION",
        ),
      ).toEqual(["own", "aloneUnsafe", "listedUnsafe"]);
    });

    it("is decided per configuration of a choice among the places", async () => {
      const found = (
        await analyzed(`${ROOT}targets: []
---
${LAYERED}
---
{ kind: Self.Layered, metadata: { name: chosen }, defaults: { verb: !if { if: !cel "variables.flag", then: READ } }, verb: CREATE }
---
${sequence("job", "- { name: a, invoke: !ref chosen, retry: { attempts: 3 } }")}
`)
      ).filter((d) => d.severity === 1);
      expect(found.map((d) => [d.code, (d.data as { configurations?: unknown }).configurations])).toEqual([
        ["ZONE_ATTRIBUTE_VIOLATED", [{ "variables.flag": false }]],
      ]);
    });
  });

  it("names the value a resource bakes", async () => {
    const [found] = await repeats(`${handled(`- { name: a, invoke: !ref post, inputs: { body: { q: 1 } } }`)}\n---\n${POST}`);
    expect(found!.message).toContain("The resource bakes `verb: CREATE`, which does not clear it.");
    expect(found!.message).toContain(
      "write a literal `verb` (READ, REPLACE) in the call's inputs or baked into the resource, or a stable value at " +
        "`requestKey` in the call's inputs, or `lookup: true` (where that is true of the call) in the call's inputs or baked " +
        "into the resource;",
    );
  });

  it("clears a call by a key its contract marks through the shapes it names", async () => {
    const shaped = (inputs: string) => handled(`- { name: a, invoke: !ref shaped, inputs: ${inputs} }`) + "\n---\n{ kind: Acme.Shaped, metadata: { name: shaped } }";
    expect(await places(shaped("{ requestKey: k }"))).toEqual([]);
    expect(await places(shaped("{}"))).toHaveLength(1);
  });

  it("clears a call by a stable key, and refuses one a redelivery computes again", async () => {
    const found = await repeats(`${handled(`
- { name: made, invoke: !ref post, inputs: { requestKey: fixed } }
- { name: input, invoke: !ref post, inputs: { requestKey: !cel "inputs.id" } }
- { name: variable, invoke: !ref post, inputs: { requestKey: !interpolate "\${{ variables.k }}/\${{ inputs.id }}" } }
- { name: random, invoke: !ref post, inputs: { requestKey: !cel "uuidv4()" } }
- { name: clock, invoke: !ref post, inputs: { requestKey: !cel "string(clock.now)" } }
- { name: earlier, invoke: !ref post, inputs: { requestKey: !cel "string(steps.made.result.id)" } }
- { name: observed, invoke: !ref post, inputs: { requestKey: !cel "resources.reading.status.token" } }
- { name: nullable, invoke: !ref post, inputs: { requestKey: !cel "inputs.maybe" } }
- { name: nothing, invoke: !ref post, inputs: { requestKey: null } }
- { name: indexed, invoke: !ref post, inputs: { requestKey: !cel "string(steps['made'].result.id)" } }`)}
---
{ kind: Acme.Reading, metadata: { name: reading } }
---
${POST}`,
      "[!ref reading, !ref worker]");
    expect(found.map((each) => each.at)).toEqual([3, 4, 5, 6, 7, 8, 9].map((i) => `handler steps[${i}].inputs.requestKey`));
    expect(found.map((each) => /`requestKey`[^.;]*?(?:nondeterministic|reads `[^`]*`|may be null)/.exec(each.message)?.[0])).toEqual([
      "`requestKey` is not stable: `uuidv4()` is nondeterministic",
      "`requestKey` is not stable: `clock` is nondeterministic",
      "`requestKey` reads `steps.made`",
      "`requestKey` reads `resources.reading.status.token`",
      "`requestKey` may be null",
      "`requestKey` may be null",
      "`requestKey` reads `steps`",
    ]);
  });

  it("judges a slot naming its argument map where the map is written, one left out by its default", async () => {
    expect(
      await places(`${POST}
---
{ kind: Acme.Worker, metadata: { name: keyed }, invoke: !ref post, inputs: { requestKey: !cel "delivery.messageId" } }
---
{ kind: Acme.Worker, metadata: { name: keyless }, invoke: !ref post, inputs: { body: {} } }
---
{ kind: Acme.Worker, metadata: { name: unstable }, invoke: !ref post, inputs: { requestKey: !cel "delivery.partition" } }
---
{ kind: Acme.Worker, metadata: { name: omitted }, invoke: !ref post }
---
{ kind: Acme.Drain, metadata: { name: defaulted }, invoke: !ref post }`),
    ).toEqual(["keyless invoke", "omitted invoke", "unstable inputs.requestKey"]);
  });

  it("says once what two marks of one call lack alike", async () => {
    const [found] = await repeats(
      `${handled(`- { name: a, invoke: !ref post, inputs: !cel "{'body': {'id': inputs.id}}" }`)}\n---\n${POST}`,
    );
    expect(found!.message.match(/is computed as a whole/g)).toHaveLength(1);
  });

  it("judges a list by every item, and an expression by what its elements declare", async () => {
    const found = await repeats(
      handled(`
- { name: one, invoke: { kind: Acme.Enqueue }, inputs: { id: !cel "inputs.id", body: x } }
- { name: all, invoke: { kind: Acme.EnqueueMany }, inputs: { messages: [{ id: a, body: x }, { id: !cel "inputs.id + '/b'", body: x }] } }
- { name: typed, invoke: { kind: Acme.EnqueueMany }, inputs: { messages: !cel "inputs.items" } }
- { name: keyless, invoke: { kind: Acme.Enqueue }, inputs: { body: x } }
- { name: missing, invoke: { kind: Acme.EnqueueMany }, inputs: { messages: [{ id: a, body: x }, { body: x }] } }
- { name: loose, invoke: { kind: Acme.EnqueueMany }, inputs: { messages: !cel "inputs.loose" } }
- { name: random, invoke: { kind: Acme.EnqueueMany }, inputs: { messages: !cel "[{'id': uuidv4(), 'body': 'x'}]" } }`),
    );
    expect(found.map((each) => each.at)).toEqual([3, 4, 5, 6].map((i) => `handler steps[${i}]`));
    expect(found[1]!.message).toContain("messages[1] writes no `id`.");
    expect(found[1]!.message).toContain("write a stable `id` in every item of `messages` in the call's inputs;");
  });
});

describe("a body re-run from a record", () => {
  const run = (steps: string, name = "run") => `kind: Acme.Run
metadata: { name: ${name} }
steps:
${steps
  .trim()
  .split("\n")
  .map((line) => `  ${line}`)
  .join("\n")}`;
  const FIX = "compute it in a step of the durable body and pass it in `inputs`";
  /** A templated kind whose body writes `inputs` for the entry it calls. */
  const templated = (entries: string, inputs: string) => `kind: Telo.Definition
metadata: { name: Send }
extends: Telo.Operation
inputType: { type: object, properties: { key: { type: string } } }
schema: { type: object, properties: { url: { type: string } } }
resources:
${entries}
invoke: !ref send
inputs: ${inputs}`;
  const KEYED_BODY = "  - { kind: Acme.Request, metadata: { name: send } }";

  it("reads back what its own steps, and those of a sequence they invoke, were called with, and never a null", async () => {
    const keys = `
- { name: a, invoke: !ref post, inputs: { requestKey: !cel "uuidv4()" } }
- { name: b, invoke: !ref post, inputs: { requestKey: !cel "string(steps.a.result.id)" } }
- { name: c, invoke: !ref post, inputs: { requestKey: null } }`;
    expect(
      await places(`${POST}
---
${run(`${keys}
- { name: flow, invoke: !ref flow }`)}
---
${sequence("flow", keys)}`),
    ).toEqual(["flow steps[2].inputs.requestKey", "run steps[2].inputs.requestKey"]);
  });

  it("evaluates a template body's inputs: again, and hands on what the step computed", async () => {
    const invoking = run(`
- { name: k, value: !cel "uuidv4()" }
- { name: a, invoke: { kind: Self.Send, url: x }, inputs: { key: !cel "steps.k.result" } }`);
    const [found, ...rest] = await repeats(`${templated(KEYED_BODY, `{ verb: CREATE, requestKey: !cel "uuidv4()" }`)}\n---\n${invoking}`);
    expect(rest).toEqual([]);
    expect(found!.at).toBe("run steps[1].invoke");
    expect(found!.message).toContain(
      "`requestKey` is not stable: `uuidv4()` is nondeterministic, so a repeat computes a different value; the durable run's " +
        `record does not cover it, since the body's \`inputs:\` are evaluated on every run; ${FIX}.`,
    );
    expect(await places(`${templated(KEYED_BODY, `{ verb: CREATE, requestKey: !cel "inputs.key" }`)}\n---\n${invoking}`)).toEqual([]);
  });

  it("evaluates a slot's argument map on a resource again", async () => {
    const [found] = await repeats(`${run(`- { name: a, invoke: !ref drain }`)}
---
{ kind: Acme.Drain, metadata: { name: drain }, invoke: !ref post, inputs: { requestKey: !cel "uuidv4()" } }
---
${POST}`);
    expect(found!.at).toBe("drain inputs.requestKey");
    expect(found!.message).toContain("since the arguments at 'inputs' of Acme.Drain 'drain' are evaluated on every run");
  });

  it("runs a slot that declares atomic or idempotent again as a whole", async () => {
    const steps = `
  - { name: a, invoke: !ref post, inputs: { requestKey: !cel "uuidv4()" } }
  - { name: b, invoke: !ref post, inputs: { requestKey: !cel "string(steps.a.result.id)" } }
  - { name: c, invoke: !ref post, inputs: { requestKey: !cel "inputs.key" } }`;
    // An idempotent body's own nondeterminism is refused besides, by its own check.
    const found = await repeats(
      `${run(`
- { name: a, invoke: !ref scope }
- { name: b, invoke: !ref pinned }`)}
---
kind: Acme.Scope
metadata: { name: scope }
steps:${steps}
---
kind: Acme.Pinned
metadata: { name: pinned }
steps:${steps}
---
${POST}`,
      "[]",
      "DURABLE_NONDETERMINISM",
    );
    expect(found.map((each) => each.at)).toEqual([
      "pinned steps[0].inputs.requestKey",
      "pinned steps[1].inputs.requestKey",
      "scope steps[0].inputs.requestKey",
      "scope steps[1].inputs.requestKey",
    ]);
    // The outer body's own refusal, not the one a slot declaring \`repeated\` makes for itself.
    for (const { message } of found) expect(message).toContain("(Acme.Run 'run')");
    expect(found[0]!.message).toContain("since `steps` of Acme.Pinned 'pinned' declares `idempotent`, so a resume runs it again as a whole");
    expect(found[3]!.message).toContain(
      "`requestKey` reads `steps.a`, which a repeat produces again and may change; the durable run's record does not cover it, since " +
        `\`steps\` of Acme.Scope 'scope' declares \`atomic\`, so a resume runs it again as a whole; ${FIX}.`,
    );
  });

  it("runs a slot of a workflow it invokes as a run of its own", async () => {
    const [found, ...rest] = await repeats(`${run(`- { name: a, invoke: !ref inner }`)}
---
${run(`- { name: a, invoke: !ref post, inputs: { requestKey: !cel "uuidv4()" } }`, "inner")}
---
${POST}`);
    expect(rest).toEqual([]);
    expect(found!.at).toBe("inner steps[0].inputs.requestKey");
    expect(found!.message).toContain("(Acme.Run 'run')");
    expect(found!.message).toContain("since `steps` of Acme.Run 'inner' is a run of its own");
  });

  it("enters a guard a template body keys afresh, whose steps no record covers", async () => {
    const entries = `  - { kind: Acme.Once, metadata: { name: send }, invoke: !ref flow }
  - { kind: Acme.Request, metadata: { name: post }, defaults: { verb: CREATE } }
  - kind: Telo.Sequence
    metadata: { name: flow }
    steps: [{ name: a, invoke: !ref post, inputs: { requestKey: !cel "uuidv4()" } }]`;
    const invoking = run(`- { name: a, invoke: { kind: Self.Send, url: x }, inputs: { key: k } }`);
    const [found, ...rest] = await repeats(`${templated(entries, `{ key: !cel "uuidv4()" }`)}\n---\n${invoking}`);
    expect(rest).toEqual([]);
    expect(found!.at).toBe("run steps[0].invoke");
    expect(found!.message).toMatch(/record does not cover it, since `invoke` of [^;]* declares `idempotent`/);
    expect(found!.message).toMatch(/around it does not end the region: `key` is not stable: [^.]*since the body's `inputs:` are evaluated on every run/);
    expect(await places(`${templated(entries, `{ key: !cel "inputs.key" }`)}\n---\n${invoking}`)).toEqual([]);
  });

  it("judges a call reached both ways both ways", async () => {
    const found = await repeats(`${run(`
- { name: direct, invoke: !ref post, inputs: { requestKey: !cel "uuidv4()" } }
- { name: flow, invoke: !ref flow }
- { name: scoped, invoke: !ref scope }`)}
---
kind: Acme.Scope
metadata: { name: scope }
steps:
  - { name: a, invoke: !ref post, inputs: { requestKey: !cel "uuidv4()" } }
  - { name: b, invoke: !ref flow }
---
${sequence("flow", `- { name: a, invoke: !ref post, inputs: { requestKey: !cel "uuidv4()" } }`)}
---
${POST}`);
    expect(found.map((each) => each.at)).toEqual(["flow steps[0].inputs.requestKey", "scope steps[0].inputs.requestKey"]);
    for (const { message } of found) expect(message).toContain("`steps` of Acme.Scope 'scope' declares `atomic`");
  });
});

describe("a guard", () => {
  const once = `kind: Acme.Once
metadata: { name: once }
invoke: { kind: Acme.Post, host: x }`;

  it("ends a re-run for what it holds when its key is stable, or it takes none", async () => {
    const found = await repeats(`${handled(`
- { name: keyed, invoke: !ref once, inputs: { key: !cel "inputs.id", inputs: { to: ada } } }
- { name: random, invoke: !ref once, inputs: { key: !cel "uuidv4()", inputs: { to: ada } } }
- { name: earlier, invoke: !ref once, inputs: { key: !cel "string(steps.keyed.result)", inputs: { to: ada } } }
- { name: claimed, invoke: !ref claim }`)}
---
${once}
---
kind: Acme.Claim
metadata: { name: claim }
steps:
  - { name: a, invoke: { kind: Acme.Post, host: x }, inputs: { to: ada } }
  - { name: b, invoke: !ref nested }
---
${sequence("nested", `- { name: a, invoke: { kind: Acme.Post, host: x }, inputs: { to: ada } }`)}`);
    expect(found.map((each) => each.at)).toEqual(["handler steps[1]", "handler steps[2]"]);
    expect(found[0]!.message).toContain(
      "The Acme.Once around it does not end the region: `key` is not stable: `uuidv4()` is nondeterministic",
    );
  });

  it("leaves a keyed call it holds judged by the key it is handed", async () => {
    expect(
      await places(`${handled(`- { name: a, invoke: !ref once, inputs: { key: !cel "uuidv4()", inputs: { requestKey: !cel "inputs.id" } } }`)}
---
${POST}
---
{ kind: Acme.Once, metadata: { name: once }, invoke: !ref post }`),
    ).toEqual([]);
  });

  it("never ends a retry of a kind marking no codes, wherever the retry and the guard are written", async () => {
    const found = await repeats(`${once}
---
${sequence("wrapped", `- { name: a, invoke: !ref once, inputs: { key: k, inputs: { to: ada } } }`)}
---
${sequence(
  "longer",
  `
- { name: a, invoke: !ref once, inputs: { key: k, inputs: { to: ada } } }
- { name: b, value: 1 }`,
)}
---
kind: Acme.Run
metadata: { name: run }
steps:
  - { name: a, invoke: !ref once, inputs: { key: k, inputs: { to: ada } }, retry: { attempts: 2 } }
---
${sequence(
  "job",
  `
- { name: direct, invoke: !ref once, inputs: { key: k, inputs: { to: ada } }, retry: { attempts: 3 } }
- { name: wrap, invoke: !ref wrapped, retry: { attempts: 3 } }
- { name: long, invoke: !ref longer, retry: { attempts: 3 } }`,
)}`);
    expect(found.map((each) => each.at)).toEqual(["job steps[0]", "longer steps[0]", "run steps[0]", "wrapped steps[0]"]);
    for (const { message } of found) {
      expect(message).toContain("A guard (Acme.Once) does not help");
      expect(message).not.toContain("place the call in a slot");
    }
  });

  it("refuses what a slot declaring both idempotent and repeated holds, by that region's own rule", async () => {
    expect(
      await places(`${POST}
---
kind: Acme.Pinned
metadata: { name: pinned }
steps:
  - { name: a, invoke: { kind: Acme.Post, host: x }, inputs: { to: ada } }
  - { name: b, invoke: !ref post, inputs: { requestKey: !cel "string(steps.a.result.id)" } }
---
kind: Acme.Run
metadata: { name: run }
steps:
  - { name: a, invoke: !ref pinned }`),
    ).toEqual(["pinned steps[0]", "pinned steps[1].inputs.requestKey"]);
  });
});

describe("a consumer's retry", () => {
  it("repeats what its slot calls, guarded or not, under any budget but a literal 0", async () => {
    const guarded = `- { name: a, invoke: !ref once, inputs: { key: !cel "inputs.id", inputs: { to: ada } } }`;
    const once = `
---
{ kind: Acme.Once, metadata: { name: once }, invoke: { kind: Acme.Post, host: x } }`;
    expect(await places(handled(guarded) + once)).toEqual([]);
    for (const [retry, attempts] of [
      ["{ attempts: 3 }", "3"],
      [`{ attempts: !cel "variables.n" }`, "computed"],
    ]) {
      const [found, ...rest] = await repeats(handled(guarded, retry) + once);
      expect(rest).toEqual([]);
      expect(found!.at).toBe("handler steps[0]");
      expect(found!.message).toContain(`the consumer's \`retry\` (attempts: ${attempts}) on Acme.Worker 'worker' repeats`);
      expect(found!.message).toContain("set `retry: { attempts: 0 }` or move the retry to the step that fails");
    }
  });

  it("covers a consumer that is called as well as one that runs", async () => {
    expect(
      await places(`{ kind: Acme.Drain, metadata: { name: drain }, retry: { attempts: 3 }, invoke: !ref once, inputs: { key: k, inputs: { to: ada } } }
---
{ kind: Acme.Once, metadata: { name: once }, invoke: { kind: Acme.Post, host: x } }`),
    ).toEqual(["drain invoke"]);
  });

  it("covers a call its trigger slot makes directly", async () => {
    const [found, ...rest] = await repeats(`${POST}
---
{ kind: Acme.Worker, metadata: { name: worker }, retry: { attempts: 3 }, invoke: !ref post, inputs: { body: {} } }`);
    expect(rest).toEqual([]);
    expect(found!.at).toBe("worker invoke");
    expect(found!.message).toContain("the consumer's `retry` (attempts: 3)");
  });
});

describe("a kind's own retry", () => {
  const call = (name: string, inputs = "{ verb: CREATE }") => sequence(`${name}Job`, `- { name: a, invoke: !ref ${name}, inputs: ${inputs} }`);

  it("is judged as a step's is, naming the field that retries", async () => {
    const found = await repeats(`
{ kind: Acme.Request, metadata: { name: policy }, retry: { attempts: 3 } }
---
{ kind: Acme.Request, metadata: { name: count }, retries: 3 }
---
{ kind: Acme.Request, metadata: { name: computed }, retry: { attempts: !cel "variables.n" } }
---
{ kind: Acme.Request, metadata: { name: held }, client: !ref retrying }
---
{ kind: Acme.Request, metadata: { name: off }, client: !ref retrying, retry: { attempts: 0 } }
---
{ kind: Acme.Client, metadata: { name: retrying }, retry: { attempts: 2 } }
---
${["policy", "count", "computed", "held", "off"].map((name) => call(name)).join("\n---\n")}`);
    expect(found.map((each) => [each.at, /runs again: ([^)]*\))/.exec(each.message)?.[1]])).toEqual([
      ["computedJob steps[0]", "the resource's own `retry` (attempts: computed)"],
      ["countJob steps[0]", "the resource's own `retries` (attempts: 3)"],
      ["heldJob steps[0]", "the client's `retry` (attempts: 2)"],
      ["policyJob steps[0]", "the resource's own `retry` (attempts: 3)"],
    ]);
    expect(found[1]!.message).toContain("set `retries: 0`");
  });

  it("reads a budget off the policy, then the deprecated count, then what the resource sends through", async () => {
    // Over a client retrying once: what the request writes, and the field and count in force.
    const written: readonly (readonly [name: string, fields: string, inForce?: string])[] = [
      ["countOff", "retries: 0"],
      ["countOver", "retries: 3", "the resource's own `retries` (attempts: 3)"],
      ["policyOff", "retry: { attempts: 0 }, retries: 3"],
      ["policyOver", "retry: { attempts: 3 }, retries: 0", "the resource's own `retry` (attempts: 3)"],
      ["countFills", "retry: { initialDelay: 1ms }, retries: 2", "the resource's own `retries` (attempts: 2)"],
      ["policyBare", "retry: { initialDelay: 1ms }"],
      ["neither", "defaults: {}", "the client's `retry` (attempts: 1)"],
    ];
    const found = await repeats(`{ kind: Acme.Client, metadata: { name: retrying }, retry: { attempts: 1 } }
---
${written.map(([name, fields]) => `{ kind: Acme.Request, metadata: { name: ${name} }, client: !ref retrying, ${fields} }\n---\n${call(name)}`).join("\n---\n")}`);
    expect(Object.fromEntries(found.map((each) => [each.at, /runs again: ([^)]*\))/.exec(each.message)?.[1]]))).toEqual(
      Object.fromEntries(written.flatMap(([name, , inForce]) => (inForce ? [[`${name}Job steps[0]`, inForce]] : []))),
    );
  });

  it("sends the call it was handed again, so any key clears it and a guard does not", async () => {
    expect(
      await places(`
{ kind: Acme.Request, metadata: { name: request }, client: { kind: Acme.Client, retry: { attempts: 2 } } }
---
{ kind: Acme.Once, metadata: { name: once }, invoke: !ref request }
---
${sequence(
  "job",
  `
- { name: a, invoke: !ref request, inputs: { verb: CREATE, requestKey: !cel "uuidv4()" } }
- { name: b, invoke: !ref request, inputs: { verb: REPLACE } }
- { name: c, invoke: !ref request, inputs: { verb: CREATE, lookup: true } }
- { name: d, invoke: !ref once, inputs: { key: k, inputs: { verb: CREATE } } }`,
)}`),
    ).toEqual(["job steps[3]"]);
  });

  const RETRYING = `
{ kind: Acme.Request, metadata: { name: own }, defaults: { verb: CREATE }, retry: { attempts: 3 } }
---
{ kind: Acme.Request, metadata: { name: held }, defaults: { verb: CREATE }, client: { kind: Acme.Client, retry: { attempts: 2 } } }
---
{ kind: Acme.Request, metadata: { name: read }, retry: { attempts: 3 } }
---
{ kind: Acme.Request, metadata: { name: quiet }, defaults: { verb: CREATE } }`;

  it("is judged where a trigger makes the call, and not where a detached dispatch does", async () => {
    const found = await repeats(`${RETRYING}
---
{ kind: Acme.Tick, metadata: { name: ownTick }, invoke: !ref own, inputs: { body: {} } }
---
{ kind: Acme.Tick, metadata: { name: heldTick }, invoke: !ref held }
---
{ kind: Acme.Tick, metadata: { name: inlineTick }, invoke: { kind: Acme.Request, retries: 2 }, inputs: { verb: CREATE } }
---
{ kind: Acme.Tick, metadata: { name: keyedTick }, invoke: !ref own, inputs: { requestKey: !cel "uuidv4()" } }
---
{ kind: Acme.Tick, metadata: { name: readTick }, invoke: !ref read }
---
{ kind: Acme.Tick, metadata: { name: quietTick }, invoke: !ref quiet }
---
{ kind: Acme.Fire, metadata: { name: fire }, handler: !ref own, inputs: { body: {} } }
---
{ kind: Acme.Deferred, metadata: { name: deferred }, invoke: !ref own }
---
${sequence("job", `- { name: a, invoke: !ref deferred, inputs: { inputs: { body: {} } } }`)}`);
    expect(found.map((each) => [each.at, /runs again: ([^)]*\))/.exec(each.message)?.[1]])).toEqual([
      ["heldTick invoke", "the client's `retry` (attempts: 2)"],
      ["inlineTick invoke", "the resource's own `retries` (attempts: 2)"],
      ["job steps[0]", "the resource's own `retry` (attempts: 3)"],
      ["ownTick invoke", "the resource's own `retry` (attempts: 3)"],
    ]);
  });

  it("is judged at a bare boot entry, which calls with nothing", async () => {
    const entries = `[!ref own, { ref: !ref held, when: !cel "variables.flag" }, !ref read, !ref quiet, !ref relay]`;
    const relay = `
---
{ kind: Acme.Drain, metadata: { name: relay }, inputs: { lookup: true }, invoke: !ref own }`;
    const found = await repeats(
      `${RETRYING}${relay}
---
kind: Telo.Target
metadata: { name: stack }
targets: [!ref held, { ref: !ref own, when: !cel "variables.flag" }]`,
      entries,
    );
    expect(found.map((each) => each.at)).toEqual(["App targets[0]", "App targets[1]", "stack targets[0]", "stack targets[1]"]);
    // Nothing can be written beside such an entry, so no fix proposes its inputs.
    for (const { message } of found) {
      expect(message).toContain(
        "Fix, in this order: bake a literal `verb` (READ, REPLACE), or `lookup: true` (where that is true of the call) into " +
          "the resource, or start a `Telo.Sequence` in its place, whose step calls it with a stable value at `requestKey`;",
      );
    }
  });
});

describe("a retry over a kind marking the failures after which nothing took effect", () => {
  const SEND = "{ kind: Acme.Send, metadata: { name: send } }";
  const ONCE = "{ kind: Acme.Once, metadata: { name: once }, invoke: !ref send }";
  const CODES = "a failure after which nothing took effect (`ERR_NOT_SENT`)";

  it("is accepted where the call is the retried dispatch itself, or a guard's whose key clears it", async () => {
    expect(
      await places(
        `${SEND}
---
${ONCE}
---
${sequence(
  "job",
  `
- { name: a, invoke: !ref send, inputs: { to: ada }, retry: { attempts: 3 } }
- { name: b, invoke: { kind: Acme.Dispatch, url: x }, inputs: { to: ada }, retry: { attempts: 3 } }
- { name: c, invoke: !ref once, inputs: { key: k, inputs: { to: ada } }, retry: { attempts: 3 } }`,
)}`,
        "[{ invoke: !ref send, inputs: { to: ada }, retry: { attempts: 3 } }]",
      ),
    ).toEqual([]);
  });

  it("ends a re-run too for the body of a templated kind whose own key clears its call", async () => {
    const send = (sendKey: string) => handled(`- { name: a, invoke: { kind: Acme.Dispatch, url: x }, inputs: { to: ada, sendKey: ${sendKey} } }`);
    expect(await places(send('!cel "inputs.id"'))).toEqual([]);
    expect(await places(send('!cel "uuidv4()"'))).toEqual(["handler steps[0].inputs.sendKey", "worker invoke"]);
  });

  it("reads the value a call sends, so only a key a repeat computes again is refused", async () => {
    const worker = (name: string, inputs: string) =>
      `{ kind: Acme.Courteous, metadata: { name: ${name} }, retry: { attempts: 3 }, invoke: !ref send, inputs: { to: ada, ${inputs} } }`;
    const found = await repeats(
      [SEND, worker("stable", `sendKey: !cel "delivery.messageId"`), worker("fresh", `sendKey: !cel "uuidv4()"`)].join("\n---\n"),
    );
    expect(found.map((each) => each.at)).toEqual(["fresh inputs.sendKey"]);
    expect(found[0]!.message).toContain("`sendKey` is not stable: `uuidv4()` is nondeterministic");
    expect(found[0]!.message).toContain(`; leave \`sendKey\` out, so that only ${CODES} is repeated; set \`retry: { attempts: 0 }\`.`);
    expect(
      await places(`${SEND}
---
${sequence(
  "job",
  `
- { name: a, invoke: !ref send, inputs: { to: ada, preview: !cel "variables.flag" }, retry: { attempts: 3 } }
- { name: b, invoke: !ref send, inputs: { to: ada, preview: false }, retry: { attempts: 3 } }
- { name: c, invoke: !ref send, inputs: { to: ada, sendKey: !cel "inputs.maybe" }, retry: { attempts: 3 } }`,
)}`),
    ).toEqual([]);
  });

  it("is refused around a whole the call is one part of, naming the retry that would hold", async () => {
    const [found, ...rest] = await repeats(`${SEND}
---
${sequence("flow", `- { name: a, invoke: !ref send, inputs: { to: ada } }`)}
---
${sequence("job", "- { name: a, invoke: !ref flow, retry: { attempts: 3 } }")}`);
    expect(rest).toEqual([]);
    expect(found).toEqual({
      at: "flow steps[0]",
      message:
        "Acme.Send is not safe to repeat: a parcel handed over cannot be taken back. It runs again: the step's `retry` " +
        "(attempts: 3) repeats the whole Telo.Sequence, and a failure after this call comes when it may already have taken effect. " +
        "Fix, in this order: write a stable value at `sendKey` in the call's inputs, or `preview: true` (where that is true of the " +
        `call) in the call's inputs; place the call in a guard with a stable key, or put \`retry\` on the step that calls it, where only ${CODES} is repeated, ` +
        "and on each other step that needs one; remove the retry.",
    });
    // A guard the manifest already uses is named, and none under a loop it would not help.
    const under = async (kind: string) => (await repeats(`${SEND}
---
${ONCE}
---
${sequence("flow", `- { name: a, invoke: !ref send, inputs: { to: ada } }`)}
---
{ kind: Acme.${kind}, metadata: { name: worker }, retry: { attempts: 3 }, invoke: !ref flow }`)).map((each) => /inputs; ([^;]*), where/.exec(each.message)?.[1]);
    expect(await under("Courteous")).toEqual(["place the call in a guard with a stable key (`Acme.Once`), or put `retry` on the step that calls it"]);
    expect(await under("Worker")).toEqual(["put `retry` on the step that calls it"]);
  });

  it("is accepted at any depth of a guard whose key is stable, and refused with the guard keyed afresh or removed", async () => {
    const guarded = (key: string) => `invoke: !ref once, inputs: { key: ${key}, inputs: { to: ada } }`;
    const flow = (call: string) => sequence("flow", `
- { name: earlier, value: k }
- { name: a, ${call} }
- { name: later, value: 1 }`);
    const retried: Record<string, string> = {
      step: sequence("job", "- { name: a, invoke: !ref flow, inputs: { id: k }, retry: { attempts: 3 } }"),
      deeper: `${sequence("outer", "- { name: a, invoke: !ref flow, inputs: { id: k } }")}\n---\n${sequence("job", "- { name: a, invoke: !ref outer, retry: { attempts: 3 } }")}`,
      consumer: `{ kind: Acme.Courteous, metadata: { name: worker }, retry: { attempts: 3 }, invoke: !ref flow, inputs: { id: !cel "delivery.messageId" } }`,
    };
    const judged = (call: string, retry: string) => places(`${SEND}\n---\n${ONCE}\n---\n${flow(call)}\n---\n${retry}`);
    const refusals = async (call: string) => {
      const out: Record<string, string[]> = {};
      for (const [name, retry] of Object.entries(retried)) out[name] = await judged(call, retry);
      return out;
    };
    expect(await refusals(guarded(`!cel "inputs.id"`))).toEqual({ step: [], deeper: [], consumer: [] });
    const at = ["flow steps[1]"];
    for (const call of [guarded(`!cel "uuidv4()"`), guarded(`!cel "steps.earlier.result"`), "invoke: !ref send, inputs: { to: ada }"]) {
      expect(await refusals(call)).toEqual({ step: at, deeper: at, consumer: at });
    }
    // One with no key of its own, holding a sequence of steps.
    const claim = `{ kind: Acme.Claim, metadata: { name: claim }, steps: [{ name: a, invoke: !ref flow, inputs: { id: k } }] }`;
    expect(await judged("invoke: !ref send, inputs: { to: ada }", `${claim}\n---\n${sequence("job", "- { name: a, invoke: !ref claim, retry: { attempts: 3 } }")}`)).toEqual([]);
  });

  it("is accepted in a guard a template body holds, and refused for its unguarded call", async () => {
    const notify = (call: string) => `kind: Telo.Definition
metadata: { name: Notify }
extends: Telo.Operation
inputType: { type: object, required: [id], properties: { id: { type: string } } }
schema: { type: object, properties: { url: { type: string } } }
resources:
  - { kind: Acme.Send, metadata: { name: send } }
  - { kind: Acme.Once, metadata: { name: once }, invoke: !ref send }
${call}
---
${sequence("job", "- { name: a, invoke: { kind: Self.Notify, url: x }, inputs: { id: k }, retry: { attempts: 3 } }")}`;
    expect(await places(notify(`invoke: !ref once\ninputs: { key: !cel "inputs.id", inputs: { to: ada } }`))).toEqual([]);
    expect(await places(notify("invoke: !ref send\ninputs: { to: ada }"))).toEqual(["job steps[0].invoke"]);
  });

  it("is refused in a guard whose own contract replaces the one marking its key", async () => {
    const [found, ...rest] = await repeats(`${SEND}
---
{ kind: Acme.Once, metadata: { name: once }, invoke: !ref send, inputType: { type: object, properties: { key: { type: string }, inputs: { type: object, additionalProperties: true } } } }
---
${sequence("job", "- { name: a, invoke: !ref once, inputs: { key: k, inputs: { to: ada } }, retry: { attempts: 3 } }")}`);
    expect(rest).toEqual([]);
    expect(found!.message).toContain("The Acme.Once around it does not hold the retry off: no member of its input contract is known to hold its key");
  });

  it("still refuses a call of a kind marking no codes inside such a guard", async () => {
    const [found, ...rest] = await repeats(`{ kind: Acme.Enqueue, metadata: { name: enqueue } }
---
{ kind: Acme.Once, metadata: { name: once }, invoke: !ref enqueue }
---
${sequence("flow", `- { name: a, invoke: !ref once, inputs: { key: k, inputs: { body: x } } }`)}
---
${sequence("job", "- { name: a, invoke: !ref flow, retry: { attempts: 3 } }")}`);
    expect(rest).toEqual([]);
    expect(found).toMatchObject({ at: "flow steps[0]", message: expect.stringContaining("A guard (Acme.Once) does not help") });
  });

  it("is accepted in a guard joining an atomic zone where that zone is opened inside what is retried", async () => {
    const DBS = "{ kind: Acme.Client, metadata: { name: db } }\n---\n{ kind: Acme.Client, metadata: { name: other } }";
    const joined = "{ kind: Acme.Joined, metadata: { name: joined }, ledger: !ref db, invoke: !ref send }";
    const writes = (name: string, step: string, key = "db") => `{ kind: Acme.Ledger, metadata: { name: ${name} }, key: !ref ${key}, steps: [{ name: a, ${step} }] }`;
    const CALL = "invoke: !ref joined, inputs: { key: k, inputs: { to: ada } }";
    const RETRY = "retry: { attempts: 3 }";
    const flow = (steps: string) => sequence("flow", steps);
    const cases: Record<string, readonly string[]> = {
      inside: [writes("tx", CALL), sequence("job", `- { name: a, invoke: !ref tx, ${RETRY} }`)],
      insideASequence: [writes("tx", CALL), flow("- { name: a, invoke: !ref tx }\n- { name: b, value: 1 }"), sequence("job", `- { name: a, invoke: !ref flow, ${RETRY} }`)],
      enclosing: [writes("tx", `${CALL}, ${RETRY}`)],
      enclosingASequence: [flow(`- { name: a, ${CALL}, ${RETRY} }`), writes("tx", "invoke: !ref flow")],
      // The transaction inside joins the one around the retry.
      both: [writes("tx", CALL), writes("around", `invoke: !ref tx, ${RETRY}`)],
      // Another connection's holds nothing of the ledger's.
      elsewhere: [writes("inner", CALL, "other"), writes("tx", `invoke: !ref inner, ${RETRY}`)],
      aroundElsewhere: [writes("tx", CALL), writes("outer", `invoke: !ref tx, ${RETRY}`, "other")],
    };
    const verdicts: Record<string, number> = {};
    for (const [name, documents] of Object.entries(cases)) verdicts[name] = (await places([SEND, DBS, joined, ...documents].join("\n---\n"))).length;
    expect(verdicts).toEqual({ inside: 0, insideASequence: 0, enclosing: 1, enclosingASequence: 1, both: 1, elsewhere: 1, aroundElsewhere: 0 });
  });

  it("names what is missing of a guard keyed afresh, and of one in an atomic zone around the retry", async () => {
    const found = await repeats(`${SEND}
---
${ONCE}
---
{ kind: Acme.Courteous, metadata: { name: fresh }, retry: { attempts: 3 }, invoke: !ref once, inputs: { key: !cel "uuidv4()", inputs: { to: ada } } }
---
{ kind: Acme.Client, metadata: { name: db } }
---
{ kind: Acme.Joined, metadata: { name: joined }, ledger: !ref db, invoke: !ref send }
---
kind: Acme.Ledger
metadata: { name: writes }
key: !ref db
steps: [{ name: a, invoke: !ref joined, inputs: { key: k, inputs: { to: ada } }, retry: { attempts: 3 } }]`);
    expect(found.map((each) => [each.at, /Fix, in this order: [^;]*; ([^;(]*)/.exec(each.message)?.[1]])).toEqual([
      ["fresh invoke", "key the Acme.Once around it on a stable value, so that only a failure after which nothing took effect "],
      ["writes steps[0]", "open that zone inside what is retried, or put `retry` on the step that calls it inside the Acme.Joined, where only a failure after which nothing took effect "],
    ]);
    expect(found[0]!.message).toContain("The Acme.Once around it does not hold the retry off: `key` is not stable");
    expect(found[1]!.message).toContain("The Acme.Joined around it records its key in an `atomic` zone opened outside what is retried");
  });

  it("is accepted under a loop declaring that it stops, and refused under one that does not", async () => {
    const consumer = (kind: string) => `${SEND}
---
${ONCE}
---
{ kind: Acme.${kind}, metadata: { name: worker }, retry: { attempts: 3 }, invoke: !ref once, inputs: { key: !cel "delivery.messageId", inputs: { to: ada } } }`;
    expect(await places(consumer("Courteous"))).toEqual([]);
    const [found, ...rest] = await repeats(consumer("Worker"));
    expect(rest).toEqual([]);
    expect(found!.message).toContain("does not declare that it stops after an attempt that may have taken effect (`honorsRetryable`)");
    expect(found!.message).toContain(`; put \`retry\` on the step that calls it instead, where only ${CODES} is repeated;`);
  });

  it("holds for a kind's own retry where its field, and that of what it sends through, both declare it", async () => {
    const written: Record<string, string> = {
      policy: "retry: { attempts: 3 }",
      count: "retries: 3",
      withdrawn: "retry: { attempts: 3 }, retryOn: [busy]",
      through: "link: !ref link",
      throughWithdrawn: "link: !ref link, retryOn: [busy]",
      throughOld: "oldLink: !ref oldLink",
    };
    const names = Object.keys(written);
    const found = await repeats(`{ kind: Acme.Link, metadata: { name: link }, retry: { attempts: 2 } }
---
{ kind: Acme.OldLink, metadata: { name: oldLink }, retry: { attempts: 2 } }
---
${names.map((name) => `{ kind: Acme.Send, metadata: { name: ${name} }, ${written[name]} }`).join("\n---\n")}
---
${sequence("job", names.map((name) => `- { name: ${name}, invoke: !ref ${name}, inputs: { to: ada } }`).join("\n"))}`);
    expect(found.map((each) => [each.at, /`retryOn` is written|does not declare that it stops/.exec(each.message)?.[0]])).toEqual([
      ["job steps[2]", "`retryOn` is written"],
      ["job steps[4]", "`retryOn` is written"],
      ["job steps[5]", "does not declare that it stops"],
    ]);
  });

  it("holds in each configuration on its own", async () => {
    const found = (
      await analyzed(`${ROOT}targets: []
---
{ kind: Acme.Send, metadata: { name: send }, retry: { attempts: 3 }, retryOn: !if { if: !cel "variables.flag", then: [busy] } }
---
${sequence("job", "- { name: a, invoke: !ref send, inputs: { to: ada } }")}
`)
    ).filter((d) => d.severity === 1);
    expect(found.map((d) => [d.code, (d.data as { configurations?: unknown }).configurations])).toEqual([
      ["ZONE_ATTRIBUTE_VIOLATED", [{ "variables.flag": true }]],
    ]);
  });
});

describe("a call inside several regions", () => {
  it("is one finding naming its retry, with no guard among the fixes", async () => {
    const found = await repeats(`${handled(`- { name: a, invoke: !ref post, inputs: { body: {} }, retry: { attempts: 3 } }`)}\n---\n${POST}`);
    expect(found.map((each) => each.at)).toEqual(["handler steps[0]"]);
    expect(found[0]!.message).toContain("the step's `retry` (attempts: 3)");
    expect(found[0]!.message).not.toContain("place the call in a slot");
  });

  it("must be cleared for each by that region's own rule", async () => {
    const steps = `
- { name: a, invoke: !ref post, inputs: { verb: READ } }
- { name: b, invoke: !ref post, inputs: { requestKey: !cel "string(steps.a.result.id)" }, retry: { attempts: 3 } }
- { name: c, invoke: !ref post, inputs: { requestKey: !cel "uuidv4()" }, retry: { attempts: 3 } }`;
    expect(await places(`${sequence("job", steps)}\n---\n${POST}`)).toEqual([]);
    const found = await repeats(`${handled(steps)}\n---\n${POST}`);
    expect(found.map((each) => each.at)).toEqual(["handler steps[1].inputs.requestKey", "handler steps[2].inputs.requestKey"]);
    expect(found[0]!.message).toContain("It runs again: a lapsed lease");
  });

  it("judges each call site of one resource on its own", async () => {
    expect(
      await places(`${POST}\n---\n${sequence(
        "job",
        `
- { name: read, invoke: !ref post, inputs: { verb: READ }, retry: { attempts: 3 } }
- { name: write, invoke: !ref post, inputs: { verb: CREATE }, retry: { attempts: 3 } }`,
      )}`),
    ).toEqual(["job steps[1]"]);
  });
});

describe("a call nothing in a manifest writes", () => {
  it("is not judged through a slot naming no argument map, nor followed through a detached one", async () => {
    expect(
      await places(`${handled(`
- { name: model, invoke: !ref model, retry: { attempts: 3 } }
- { name: fire, invoke: !ref fire, retry: { attempts: 3 } }`)}
---
{ kind: Acme.Model, metadata: { name: model }, request: !ref post }
---
{ kind: Acme.Fire, metadata: { name: fire }, handler: !ref post, inputs: { body: {} } }
---
${POST}`),
    ).toEqual([]);
  });

  it("leaves a retried scope of writes alone, and not an unsafe call inside it", async () => {
    expect(
      await places(`
kind: Acme.Scope
metadata: { name: writes }
steps:
  - { name: insert, invoke: { kind: Acme.Unmarked } }
---
kind: Acme.Scope
metadata: { name: outbox }
steps:
  - { name: insert, invoke: { kind: Acme.Unmarked } }
  - { name: keyed, invoke: { kind: Acme.Enqueue }, inputs: { id: k, body: x } }
  - { name: keyless, invoke: { kind: Acme.Enqueue }, inputs: { body: x } }
---
${sequence(
  "job",
  `
- { name: a, invoke: !ref writes, retry: { attempts: 3 } }
- { name: b, invoke: !ref outbox, retry: { attempts: 3 } }`,
)}`),
    ).toEqual(["outbox steps[2]"]);
  });
});

describe("a call a library wrote", () => {
  it("is reported at what repeats it, and left to the library where both are its own", async () => {
    const found = await repeats(
      sequence(
        "job",
        `
- { name: search, invoke: { kind: Acme.Search }, retry: { attempts: 3 } }
- { name: submit, invoke: { kind: Acme.Submit }, retry: { attempts: 3 } }
- { name: relayed, invoke: { kind: Acme.Relay }, inputs: { requestKey: k }, retry: { attempts: 3 } }
- { name: relay, invoke: { kind: Acme.Relay }, inputs: { verb: CREATE }, retry: { attempts: 3 } }`,
      ),
    );
    expect(found.map((each) => each.at)).toEqual(["job steps[1]", "job steps[3]"]);
  });

  it("is judged by the key the body computes, in the module's own kinds", async () => {
    const found = await repeats(
      `kind: Telo.Definition
metadata: { name: Send }
extends: Telo.Operation
inputType:
  type: object
  required: [id]
  properties: { id: { type: string }, maybe: { type: [string, "null"] } }
schema: { type: object, properties: { url: { type: string } } }
resources:
  - { kind: Acme.Request, metadata: { name: send } }
invoke: !ref send
inputs: { verb: CREATE, requestKey: !cel "inputs.maybe" }
---
kind: Telo.Definition
metadata: { name: SendKeyed }
extends: Telo.Operation
inputType: { type: object, required: [id], properties: { id: { type: string } } }
schema: { type: object, properties: { url: { type: string } } }
resources:
  - { kind: Acme.Request, metadata: { name: send } }
invoke: !ref send
inputs: { verb: CREATE, requestKey: !cel "inputs.id" }
---
${sequence(
  "job",
  `
- { name: nullable, invoke: { kind: Self.Send, url: x }, inputs: { id: a }, retry: { attempts: 3 } }
- { name: keyed, invoke: { kind: Self.SendKeyed, url: x }, inputs: { id: a }, retry: { attempts: 3 } }`,
)}`,
    );
    expect(found.map((each) => each.at)).toEqual(["job steps[0].invoke"]);
    expect(found[0]!.message).toContain("`requestKey` may be null");
  });

  it("is reported at the step invoking the kind whose body's own step computes the key", async () => {
    const found = await repeats(`kind: Telo.Definition
metadata: { name: Send }
extends: Telo.Operation
schema: { type: object, properties: { url: { type: string } } }
resources:
  - { kind: Acme.Request, metadata: { name: post }, defaults: { verb: CREATE } }
  - kind: Telo.Sequence
    metadata: { name: send }
    steps: [{ name: a, invoke: !ref post, inputs: { requestKey: !cel "uuidv4()" } }]
invoke: !ref send
---
${handled(`- { name: a, invoke: { kind: Self.Send, url: x } }`)}`);
    expect(found.map((each) => each.at)).toEqual(["handler steps[0].invoke"]);
    expect(found[0]!.message).toContain("`requestKey` is not stable: `uuidv4()` is nondeterministic");
  });

  it("is reported at the resource whose kind's body both repeats and makes it", async () => {
    expect(await places(`{ kind: Acme.Job, metadata: { name: nightly } }`, "[!ref nightly]")).toEqual(["nightly"]);
  });
});

describe("where a call is written", () => {
  it("is named by its place in the declaration holding it, inline and in a scope", async () => {
    expect(
      await places(`kind: Acme.Worker
metadata: { name: worker }
inputs: { id: !cel "delivery.messageId" }
invoke:
  kind: Telo.Sequence
  inputType:
    kind: Telo.JsonSchema
    schema: { type: object, properties: { id: { type: string }, maybe: { type: [string, "null"] } } }
  with:
    - { kind: Acme.Request, metadata: { name: scoped }, defaults: { verb: CREATE } }
    - kind: Telo.Sequence
      metadata: { name: inner }
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, properties: { maybe: { type: [string, "null"] } } }
      steps:
        - { name: a, invoke: !ref scoped, inputs: { requestKey: !cel "inputs.maybe" } }
  steps:
    - { name: keyed, invoke: !ref scoped, inputs: { requestKey: !cel "inputs.id" } }
    - { name: nullable, invoke: !ref scoped, inputs: { requestKey: !cel "inputs.maybe" } }
    - { name: nested, invoke: !ref inner, inputs: { maybe: null } }`),
    ).toEqual(["worker invoke.steps[1].inputs.requestKey", "worker invoke.with[1].steps[0].inputs.requestKey"]);
  });
});

describe("a violation of another attribute", () => {
  it("is carried by a kind that maps its config onto the one declaring it", async () => {
    const found = await repeats(`{ kind: Acme.Lock, metadata: { name: lock }, invoke: { kind: Acme.Approval, desk: front } }`);
    expect(found.map((each) => each.at)).toEqual(["lock invoke"]);
    expect(found[0]!.message).toContain("a delivery may be days away");
  });
});

describe("over the configurations of a choice", () => {
  /** Each refusal over one choice-holding set, with the configurations it holds in. */
  const labelled = async (documents: string) =>
    (await analyzed(`${ROOT}targets: []\n---\n${documents.trim()}\n`))
      .filter((d) => d.severity === 1)
      .map((d) => {
        const { resource, path, configurations } = d.data as { resource: { name: string }; path?: string; configurations?: unknown };
        return [d.code, `${resource.name} ${path}`, configurations];
      });

  it("holds each refusal where the repeat and the unsafe value both are", async () => {
    expect(
      await labelled(`${POST}
---
${sequence(
  "job",
  `
- { name: budget, invoke: !ref post, retry: { attempts: !if { if: !cel "variables.flag", then: 3, else: 0 } } }
- { name: verb, invoke: !ref post, inputs: { verb: !if { if: !cel "variables.flag", then: READ, else: CREATE } }, retry: { attempts: 3 } }
- { name: target, invoke: !if { if: !cel "variables.flag", then: !ref post, else: !ref safe }, retry: { attempts: 3 } }`,
)}
---
{ kind: Acme.Request, metadata: { name: safe } }`),
    ).toEqual([
      ["ZONE_ATTRIBUTE_VIOLATED", "job steps[0]", [{ "variables.flag": true }]],
      ["ZONE_ATTRIBUTE_VIOLATED", "job steps[1]", [{ "variables.flag": false }]],
      ["ZONE_ATTRIBUTE_VIOLATED", "job steps[2]", [{ "variables.flag": true }]],
    ]);
  });
});

describe("the declarations", () => {
  const declared = async (documents: string) => {
    const url = "/lib/telo.yaml";
    const text = `kind: Telo.Library\nmetadata: { name: Lib }\n---\n${documents.trim()}\n`;
    const graph = await new Loader([source({ [url]: text })]).loadGraph(url, { desugarImports: true });
    return new StaticAnalyzer()
      .analyze(flattenForAnalyzer(graph), { positions: collectFilePositions(graph) })
      .map((d) => [d.code, (d.data as { path?: string }).path, d.message] as const);
  };

  it("refuses a body re-run from a record that does not say it is repeated", async () => {
    const [found, ...rest] = await declared(`kind: Telo.Definition
metadata: { name: Run }
extends: Telo.Task
controllers: ["pkg:npm/lib"]
schema:
  type: object
  properties:
    steps:
      type: array
      items: { $ref: "telo://manifest#/$defs/Step" }
      x-telo-provides-zone: { replayed: every step's outcome is recorded }`);
    expect(rest).toEqual([]);
    expect(found!.slice(0, 2)).toEqual(["ZONE_ATTRIBUTE_INCOMPLETE", "schema.properties.steps"]);
    expect(found![2]).toContain("declares 'replayed' without 'repeated'");
  });

  const throwing = (kind: string, name: string, rest: string) => `kind: ${kind}
metadata: { name: ${name} }
throws: { codes: { ERR_NOT_SENT: { retryable: true, description: nothing was sent } } }
${rest}`;
  const HAZARD = "x-telo-violates-zone: { repeated: a parcel handed over cannot be taken back }";

  it("refuses a code marked retryable on a kind whose chain declares no hazard, and on no abstract", async () => {
    const definition = (name: string, extended: string, schema = "type: object") =>
      throwing("Telo.Definition", name, `extends: ${extended}\ncontrollers: ["pkg:npm/lib"]\nschema: { ${schema} }`);
    const found = await declared(
      [
        throwing("Telo.Abstract", "Codes", "extends: Telo.Operation"),
        definition("Lookup", "Self.Codes"),
        definition("Send", "Self.Codes", `type: object, ${HAZARD}`),
        definition("Express", "Self.Send"),
      ].join("\n---\n"),
    );
    expect(found.map(([code, path]) => [code, path])).toEqual([["THROWS_RETRYABLE_INVALID", "throws.codes.ERR_NOT_SENT.retryable"]]);
    expect(found[0]![2]).toContain("Telo.Definition 'Lookup': marks 'ERR_NOT_SENT' `retryable: true`");
  });

  it("refuses a mark that is neither true nor a list of values, in a contract and in a named shape", async () => {
    const marks = `a: { type: string, x-telo-idempotent-input: { enum: READ } }
b: { type: string, x-telo-idempotent-input: { enum: [READ], defaultAt: verb } }
c: { type: string, x-telo-idempotent-input: { values: [READ] } }
d: { type: string, x-telo-idempotent-input: false }
e: { type: string, x-telo-idempotent-input: { enum: [] } }
f: { type: string, x-telo-idempotent-input: true }
g: { type: string, x-telo-idempotent-input: { enum: [READ, REPLACE], defaultAt: /verb } }`;
    const properties = (indent: string) => marks.split("\n").map((line) => indent + line).join("\n");
    const found = await declared(`kind: Telo.Definition
metadata: { name: Charge }
extends: Telo.Operation
controllers: ["pkg:npm/lib"]
inputType:
  type: object
  properties:
${properties("    ")}
schema: { type: object, properties: { verb: { type: string } } }
---
kind: Telo.JsonSchema
metadata: { name: Shape }
schema:
  type: object
  properties:
${properties("    ")}`);
    const at = (root: string) => ["a", "b", "c", "d", "e"].map((name) => ["SCHEMA_VIOLATION", `${root}.properties.${name}.x-telo-idempotent-input`]);
    expect(found.map(([code, path]) => [code, path])).toEqual([...at("inputType"), ...at("schema")]);
    expect(found[0]![2]).toContain("has an 'enum' that is not a list: `x-telo-idempotent-input` is `true` or `{ enum, defaultAt? }`.");
  });
});

describe("the places a mark names", () => {
  const LABEL = "Telo.Definition/Charge: ";
  /** The refusals of a kind whose contract is `inputType`, over `shapes`. */
  const placed = async (inputType: string, shapes = "") => {
    const url = "/lib/telo.yaml";
    const text = `kind: Telo.Library
metadata: { name: Lib }
---
kind: Telo.Definition
metadata: { name: Client }
extends: Telo.Provider
controllers: ["pkg:npm/lib"]
schema: { type: object, properties: { verb: { type: string } } }
---
kind: Telo.Definition
metadata: { name: Charge }
extends: Telo.Operation
controllers: ["pkg:npm/lib"]
inputType: ${inputType}
schema:
  type: object
  properties:
    client: { x-telo-ref: { kind: Self.Client, use: dependency } }
    defaults: { type: object, properties: { verb: { type: string } } }
    extra: { type: object, additionalProperties: { type: string } }
${shapes}`;
    const graph = await new Loader([source({ [url]: text })]).loadGraph(url, { desugarImports: true });
    return new StaticAnalyzer()
      .analyze(flattenForAnalyzer(graph), { positions: collectFilePositions(graph) })
      .map((d) => [d.code, (d.data as { path?: string }).path, d.message.replace(LABEL, "")] as const);
  };
  const mark = (defaultAt: string) => `{ type: string, x-telo-idempotent-input: { enum: [READ], defaultAt: ${defaultAt} } }`;

  it("must each be a member the kind declares, never one across a reference", async () => {
    const found = await placed(`
  type: object
  properties:
    a: ${mark("[/defaults/verb, /extra/any]")}
    b: ${mark("[/defaults/verb, /defaults/verbs]")}
    c: ${mark("/client/verb")}`);
    const refused = (member: string, pointer: string) => {
      const path = `inputType.properties.${member}.x-telo-idempotent-input`;
      return [
        "SCHEMA_VIOLATION",
        path,
        `'${path}' has a 'defaultAt' naming '${pointer}', which no member the kind's 'schema:' declares: declare the field the ` +
          "controller falls back to, or name another.",
      ];
    };
    expect(found).toEqual([refused("b", "/defaults/verbs"), refused("c", "/client/verb")]);
  });

  it("are held to the kind taking a contract a named shape is", async () => {
    const found = await placed(
      "!ref Input",
      `---
kind: Telo.JsonSchema
metadata: { name: Input }
schema: { type: object, properties: { verb: ${mark("/verb")} } }`,
    );
    expect(found).toEqual([
      [
        "SCHEMA_VIOLATION",
        "inputType",
        "The mark on 'verb' of 'inputType' has a 'defaultAt' naming '/verb', which no member the kind's 'schema:' declares: " +
          "declare the field the controller falls back to, or name another.",
      ],
    ]);
  });

  it("are refused beside a default another part of the member declares", async () => {
    const found = await placed(`
  type: object
  properties: { verb: { default: READ, allOf: [${mark("/defaults/verb")}] } }`);
    expect(found.map(([code, path]) => [code, path])).toEqual([["SCHEMA_VIOLATION", "inputType.properties.verb.allOf[0].x-telo-idempotent-input"]]);
    expect(found[0]![2]).toContain("has a 'defaultAt' on a member with a 'default:' of its own");
  });
});

describe("an alias spelled like another loaded module's name", () => {
  // A library of kinds with no hazard and no region, beside templated ones whose bodies hold their namesakes with both.
  const SAFE = `kind: Telo.Library
metadata: { name: AcmeSafe }
imports: { Base: ../acme/telo.yaml }
exports: { kinds: [Post, Drain, Wait, Tx, Mailer, Scoped, Handing] }
---
kind: Telo.Definition
metadata: { name: Post }
extends: Telo.Operation
controllers: ["pkg:npm/acme"]
inputType: { type: object, properties: { to: { type: string } } }
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Drain }
extends: Telo.Operation
controllers: ["pkg:npm/acme"]
schema: { type: object, properties: { invoke: { x-telo-ref: { kind: Telo.Executable, use: call } } } }
---
{ kind: Telo.Definition, metadata: { name: Wait }, extends: Telo.Operation, controllers: ["pkg:npm/acme"], schema: { type: object } }
---
{ kind: Telo.Definition, metadata: { name: Tx }, extends: Telo.Operation, controllers: ["pkg:npm/acme"], schema: { type: object } }
---
kind: Telo.Definition
metadata: { name: Mailer }
extends: Telo.Operation
inputType: { type: object, properties: { to: { type: string } } }
schema: { type: object }
resources: [{ kind: Base.Post, metadata: { name: send } }]
invoke: !ref send
---
kind: Telo.Definition
metadata: { name: Scoped }
extends: Telo.Operation
schema: { type: object }
resources:
  - { kind: Base.Post, metadata: { name: send } }
  - kind: Telo.Sequence
    metadata: { name: flow }
    with: [{ kind: Base.Drain, metadata: { name: drain }, invoke: !ref send, inputs: { to: ada } }]
    steps: [{ name: a, value: 1 }]
invoke: !ref flow
---
# Hands on a declaration its consumer writes, at a field that is no slot of its own.
kind: Telo.Definition
metadata: { name: Handing }
extends: Telo.Operation
schema: { type: object, properties: { handler: { type: object, additionalProperties: true } } }
resources: [{ kind: Base.Drain, metadata: { name: drain }, invoke: !cel "self.handler", inputs: { to: ada } }]
invoke: !ref drain
`;
  // A library naming one module by the name of another, and inheriting from the second.
  const OTHER = `kind: Telo.Library
metadata: { name: Other }
imports: { Acme: ../safe/telo.yaml, Base: ../acme/telo.yaml }
exports: { kinds: [Letter, Vigil, Entry] }
---
kind: Telo.Definition
metadata: { name: Letter }
extends: Base.Post
controllers: ["pkg:npm/acme"]
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Vigil }
extends: Base.Wait
controllers: ["pkg:npm/acme"]
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Entry }
extends: Telo.Operation
controllers: ["pkg:npm/acme"]
schema: { type: object, x-telo-requires-zone: { zone: Base.Tx, reason: an entry outside a transaction is lost } }
`;

  /** What each driver refuses in an application of the libraries above. */
  async function refusals(imports: string, targets: string, documents = ""): Promise<{ code: string; at: string }[][]> {
    const app = `kind: Telo.Application
metadata: { name: App }
imports: ${imports}
variables: { flag: { env: FLAG, type: boolean, default: false } }
targets: ${targets}
${documents}`;
    const found: { code: string; at: string }[][] = [];
    for (const text of [app, `${app.trimEnd()}${VARYING}`]) {
      const files = { "/app/telo.yaml": text, "/safe/telo.yaml": SAFE, "/other/telo.yaml": OTHER, "/acme/telo.yaml": KINDS };
      const graph = await new Loader([source(files)]).loadGraph("/app/telo.yaml", { desugarImports: true });
      const errors = new StaticAnalyzer()
        .analyze(flattenForAnalyzer(graph), { positions: collectFilePositions(graph) })
        .filter((d) => d.severity === 1);
      found.push(
        errors.map((d) => {
          const { path, resource } = d.data as { path?: string; resource: { name: string } };
          return { code: String(d.code), at: `${resource.name} ${path ?? ""}`.trim() };
        }),
      );
    }
    return found;
  }

  /** What both refuse alike. */
  async function refusedWith(...args: Parameters<typeof refusals>): Promise<string[]> {
    const [plain, varied] = (await refusals(...args)).map((found) => found.map(({ code, at }) => `${code} ${at}`).sort());
    expect(varied).toEqual(plain);
    return plain!;
  }

  const retried = (invoke: string) => `[{ invoke: ${invoke}, inputs: { to: ada }, retry: { attempts: 3 } }]`;
  const SAFE_ALIAS = "{ Acme: ../safe/telo.yaml }";

  it("names its own library's kinds, never that module's", async () => {
    expect(await refusedWith(SAFE_ALIAS, retried("{ kind: Acme.Post }"))).toEqual([]);
  });

  it("never renames the kind a template body wrote, nor what its consumer hands it", async () => {
    const documents = `---
{ kind: Acme.Mailer, metadata: { name: mailer } }
---
{ kind: Acme.Handing, metadata: { name: handing }, handler: { kind: Acme.Post } }
`;
    const targets = `[${retried("!ref mailer").slice(1, -1)}, { invoke: !ref handing }]`;
    expect(await refusedWith(SAFE_ALIAS, targets, documents)).toEqual(["ZONE_ATTRIBUTE_VIOLATED App targets[0]"]);
  });

  it("never renames the kind of a scope member a template body wrote", async () => {
    const found = await refusals(SAFE_ALIAS, "[{ invoke: !ref scoped }]", "---\n{ kind: Acme.Scoped, metadata: { name: scoped } }\n");
    expect(found.map((each) => each.map(({ code }) => code))).toEqual([["ZONE_ATTRIBUTE_VIOLATED"], ["ZONE_ATTRIBUTE_VIOLATED"]]);
  });

  it("never renames a kind a definition of its library extends or requires a zone of", async () => {
    const lock = `---
{ kind: Acme.Lock, metadata: { name: lock }, invoke: !ref vigil }
---
{ kind: Other.Vigil, metadata: { name: vigil }, topic: t }
---
{ kind: Acme.Tx, metadata: { name: tx }, invoke: !ref entry }
---
{ kind: Other.Entry, metadata: { name: entry } }
`;
    expect(
      await refusedWith("{ Acme: ../acme/telo.yaml, Other: ../other/telo.yaml }", `[!ref tx, ${retried("{ kind: Other.Letter }").slice(1)}`, lock),
    ).toEqual(["ZONE_ATTRIBUTE_VIOLATED App targets[1]", "ZONE_ATTRIBUTE_VIOLATED vigil"]);
  });
});
