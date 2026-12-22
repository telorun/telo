import { buildViewModel, celCompletionAt, describeKnownValue, KindSchemas, knownValuesOf } from "@telorun/ide-support";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { FIXTURES, HarnessHost, canonical, uri } from "./harness.js";
import { analyseInProcess } from "./in-process.js";

const OWNER = join(FIXTURES, "billing", "telo.yaml");

function revisions(host: HarnessHost): number[] {
  return host.notifications
    .filter((n) => n.method === "telo/viewModelChanged" && n.params.owner === canonical(OWNER))
    .map((n) => n.params.revision);
}

async function opened(): Promise<HarnessHost> {
  const host = new HarnessHost();
  await host.start();
  host.open(OWNER);
  await host.until(() => revisions(host).length > 0, "telo/viewModelChanged");
  return host;
}

// A structured editor holds the model the engine of the module's telo version
// computes, so it must be exactly what ide-support builds over that analysis.
it("serves an owner's view model as ide-support builds it in process", async () => {
  const host = await opened();
  const served = await host.request("telo/viewModel", { owner: canonical(OWNER) });
  const { graph, registry, analysis } = await analyseInProcess(OWNER);
  const expected = await new KindSchemas(graph, registry).withDigests(
    buildViewModel({
      owner: canonical(OWNER),
      revision: revisions(host).at(-1)!,
      graph,
      registry,
      analysis,
      uriOfSource: canonical,
      documents: { [canonical(OWNER)]: 1 },
    }),
  );
  expect(served).toEqual(JSON.parse(JSON.stringify(expected)));
});

// A host acting on a model's paths needs to know which text it was computed from.
it("names the version of each open document the analysis read", async () => {
  const host = await opened();
  expect((await host.request("telo/viewModel", { owner: canonical(OWNER) })).documents).toEqual({
    [canonical(OWNER)]: 1,
  });
  host.change(OWNER, `${readFileSync(OWNER, "utf8")}\n`);
  await host.until(() => revisions(host).length > 1, "a second telo/viewModelChanged");
  expect((await host.request("telo/viewModel", { owner: canonical(OWNER) })).documents).toEqual({
    [canonical(OWNER)]: 2,
  });
});

// A host re-asks when the revision moves, and learns the owner is gone the same way.
it("bumps the revision on each analysis and answers null once the owner is dropped", async () => {
  const host = await opened();
  const [first] = revisions(host);
  host.change(OWNER, `${readFileSync(OWNER, "utf8")}\n`);
  await host.until(() => revisions(host).length > 1, "a second telo/viewModelChanged");
  const second = revisions(host)[1]!;
  expect(second).toBeGreaterThan(first!);
  expect((await host.request("telo/viewModel", { owner: canonical(OWNER) })).revision).toBe(second);

  // Closed under the URI it was opened with, as LSP requires.
  host.notify("textDocument/didClose", { textDocument: { uri: uri(OWNER) } });
  await host.until(() => revisions(host).length > 2, "telo/viewModelChanged for the dropped owner");
  expect(revisions(host)[2]).toBeGreaterThan(second);
  expect(await host.request("telo/viewModel", { owner: canonical(OWNER) })).toBeNull();
});

it("answers nothing for an owner it does not analyse", async () => {
  const host = await opened();
  const other = canonical(join(FIXTURES, "ledger", "telo.yaml"));
  expect(await host.request("telo/viewModel", { owner: other })).toBeNull();
  expect(
    await host.request("telo/celCompletion", {
      owner: other,
      resource: { kind: "Ledger.Entry", name: "charge" },
      path: "amount",
      tag: "cel",
      text: "Self.",
      offset: 5,
    }),
  ).toEqual([]);
});

// A form field's value is not document text, so it is addressed by resource
// and path; the items are the ones completion inside the document would offer.
it("completes a CEL value typed into a form field", async () => {
  const host = await opened();
  const request = {
    resource: { kind: "Ledger.Entry", name: "charge" },
    path: "amount",
    tag: "cel",
    text: "Self.",
    offset: 5,
  };
  const items = await host.request("telo/celCompletion", { owner: canonical(OWNER), ...request });
  const { analysis } = await analyseInProcess(OWNER);
  const labels = items.map((i: { label: string }) => i.label);
  expect(labels).toEqual(celCompletionAt(analysis, request).map((r) => r.label));
  expect(labels).toContain("withVat");
});

// A form field is addressed by its concrete path, the grammar every path of the protocol is spelled in.
it("lists a field's known values by its concrete path, refusing text off the grammar", async () => {
  const host = await opened();
  const resource = { kind: "Ledger.Entry", name: "charge" };
  const { analysis } = await analyseInProcess(OWNER);
  expect(await host.request("telo/knownValues", { owner: canonical(OWNER), resource, path: "amount" })).toEqual(
    knownValuesOf(analysis, resource.kind, resource.name, ["amount"]).map((known) => {
      const description = describeKnownValue(known.description);
      return description === undefined ? { value: known.value } : { value: known.value, description };
    }),
  );
  await expect(host.request("telo/knownValues", { owner: canonical(OWNER), resource, path: "amount." })).rejects.toThrow("'amount.' is not a concrete path");
});

// The picker's choice rides the request: the engine draws that configuration.
it("draws the module graph in the configuration the request names", async () => {
  const entry = join(FIXTURES, "..", "..", "..", "..", "tests", "__fixtures__", "configurations", "dialect.yaml");
  const host = new HarnessHost();
  await host.start();
  host.open(entry);
  await host.until(
    () => host.notifications.some((n) => n.method === "telo/viewModelChanged" && n.params.owner === canonical(entry)),
    "telo/viewModelChanged",
  );
  const kindOfDb = (model: any) => model.moduleGraph.nodes.find((n: any) => n.name === "db").kind;
  const byDefault = await host.request("telo/viewModel", { owner: canonical(entry) });
  const picked = await host.request("telo/viewModel", {
    owner: canonical(entry),
    configuration: { "variables.dialect": "memory" },
  });
  expect([kindOfDb(byDefault), kindOfDb(picked)]).toEqual(["SQLite.Connection", "Telo.Value"]);
  expect(picked.configurations.selected).toEqual({ "variables.dialect": "memory" });
});

/** Opens `fixture`'s owner and waits for its first `telo/viewModelChanged`. */
async function openedFixture(
  fixture: string,
  prepare?: (host: HarnessHost) => void,
): Promise<{ host: HarnessHost; owner: string }> {
  const owner = join(FIXTURES, fixture, "telo.yaml");
  const host = new HarnessHost();
  await host.start();
  prepare?.(host);
  host.open(owner);
  await host.until(
    () => host.notifications.some((n) => n.method === "telo/viewModelChanged" && n.params.owner === canonical(owner)),
    "telo/viewModelChanged",
  );
  return { host, owner };
}

const codesOf = (host: HarnessHost, path: string) => (host.diagnostics().get(path) ?? []).map((d) => d.code);

// A document no reader can resolve is the loader's refusal, and the rest of the
// module is still drawn.
it("serves a model beside the refusal of a document whose kind is not text", async () => {
  const { host, owner } = await openedFixture("kind-not-text");
  expect((await host.request("telo/viewModel", { owner: canonical(owner) })).owner).toBe(canonical(owner));
  expect(codesOf(host, owner)).toEqual(["SCHEMA_VIOLATION"]);
});

it("serves a model beside the refusal of an include: entry naming a missing file", async () => {
  const { host, owner } = await openedFixture("missing-include");
  expect((await host.request("telo/viewModel", { owner: canonical(owner) })).owner).toBe(canonical(owner));
  expect(codesOf(host, owner)).toEqual(["PARTIAL_NOT_FOUND"]);
});

// A load the engine cannot finish is a failure with its reason, announced, until
// a change lets it finish.
it("fails the view model with the reason a load threw, and serves the model once it loads", async () => {
  const { host, owner } = await openedFixture("unreadable-partial", (host) =>
    host.readFailures.set(join(FIXTURES, "unreadable-partial", "part.yaml"), "the disk is unreadable"),
  );
  await expect(host.request("telo/viewModel", { owner: canonical(owner) })).rejects.toThrow(
    "the telo engine could not analyse this module: the disk is unreadable",
  );

  host.readFailures.clear();
  const announced = host.notifications.length;
  host.change(owner, `${readFileSync(owner, "utf8")}\n`);
  await host.until(
    () => host.notifications.slice(announced).some((n) => n.method === "telo/viewModelChanged"),
    "telo/viewModelChanged after the fix",
  );
  const model = await host.request("telo/viewModel", { owner: canonical(owner) });
  expect(model.moduleGraph.nodes.map((n: { name: string }) => n.name)).toContain("answer");
});

// The harness holds every answer to the closed protocol schema.
it("serves a protocol model with no root for a module named by a number, beside its refusal", async () => {
  const { host, owner } = await openedFixture("numeric-name");
  const graph = (await host.request("telo/viewModel", { owner: canonical(owner) })).moduleGraph;
  // Every model lists the built-in kinds a module may declare.
  expect({ ...graph, kinds: graph.kinds.filter((kind: { builtin?: true }) => !kind.builtin) }).toEqual({
    nodes: [],
    edges: [],
    regions: [],
    kinds: [],
  });
  expect(codesOf(host, owner)).toEqual(["SCHEMA_VIOLATION"]);
});

it("serves a model for a module document with no metadata", async () => {
  const { host, owner } = await openedFixture("no-metadata");
  expect((await host.request("telo/viewModel", { owner: canonical(owner) })).owner).toBe(canonical(owner));
});
