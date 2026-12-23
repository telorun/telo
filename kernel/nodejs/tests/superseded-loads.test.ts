import * as v8 from "node:v8";
import * as vm from "node:vm";
import { expect, it } from "vitest";
import { running } from "./reconciled-app.js";

/**
 * What an edited load replaces is let go: a watched application is edited
 * hundreds of times, and each load holds the whole parsed graph and its analysis.
 */
v8.setFlagsFromString("--expose-gc");
const collect = vm.runInNewContext("gc") as () => void;

/** A resource of every kind of thing that goes on standing once another is
 *  edited: each edit below leaves the ones before it running. */
const STANDING = `kind: Acme.Greeter
metadata: { name: called }
text: called0
---
kind: Telo.Sequence
metadata: { name: calling }
inputType: { kind: Telo.JsonSchema, schema: { type: object, properties: { n: { type: integer } } } }
steps: [{ name: said, invoke: !ref called }, { name: own, value: sequence0 }]
outputs: { text: !cel "steps.own.result" }
---
kind: Lib.Loud
metadata: { name: templated }
text: templated0
---
kind: Acme.Greeter
metadata: { name: stored }
text: stored
store: { kind: Acme.Store, file: store0 }
---
kind: Telo.JsonSchema
metadata: { name: Entry }
schema: { type: object, properties: { shape0: { type: integer } } }
---
kind: Telo.Import
metadata: { name: Lib }
source: ./lib
variables: { word: import0 }
`;
const LIBRARY = `kind: Telo.Library
metadata: { name: Said }
imports: { Acme: ../acme }
variables: { word: { type: string } }
exports: { resources: [said], kinds: [Loud] }
---
kind: Telo.Definition
metadata: { name: Loud }
extends: Telo.Operation
schema: { type: object, properties: { text: { type: string } } }
resources: [{ kind: Acme.Greeter, metadata: { name: inner }, text: !cel "self.text + ' kind0'" }]
invoke: !ref inner
---
kind: Acme.Greeter
metadata: { name: said }
text: !cel "variables.word + ' library0'"
`;

it("keeps nothing of a load once another replaced it", async () => {
  const app = await running(STANDING, "", { "lib/telo.yaml": LIBRARY });
  const replaced: { edit: string; graph: WeakRef<object>; registry: WeakRef<object> }[] = [];
  const replace = async (edit: string, file = "telo.yaml") => {
    const held = { edit, graph: new WeakRef<object>(app.kernel.getLoadedGraph()!), registry: new WeakRef<object>(app.kernel.getAnalysisRegistry()) };
    await app.editFile(file, [`${edit}0`, `${edit}1`]);
    expect((await app.kernel.reconcile()).reinitialized).not.toEqual([]);
    await app.kernel.invoke("Telo.Sequence.calling", { n: 1 });
    await app.kernel.invoke("Lib.Loud.templated", { text: "x" });
    replaced.push(held);
  };
  for (const edit of ["called", "sequence", "templated", "store", "shape", "import"]) await replace(edit);
  for (const edit of ["library", "kind"]) await replace(edit, "lib/telo.yaml");

  const left = () => {
    collect();
    return replaced.flatMap(({ edit, graph, registry }) => (graph.deref() || registry.deref() ? [edit] : []));
  };
  await expect.poll(left, { timeout: 10_000 }).toEqual([]);
}, 120_000);
