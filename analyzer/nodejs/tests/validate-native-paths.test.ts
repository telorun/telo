import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/** What `telo check` reports for an application holding `body`; the verdicts themselves,
 *  worded and placed, are the `native-path` row of `analyzer/check-conformance`. */
async function check(body: string): Promise<Array<{ code: unknown; path: unknown; message: string }>> {
  const text = `kind: Telo.Application
metadata: { name: App }
native:
  - { name: acme-db, format: program, os: linux, arch: amd64, entry: directory, path: ./native/acme-db }
${body}
---
kind: Telo.Definition
metadata: { name: Command }
extends: Telo.Operation
controllers: ["pkg:cargo/acme-command?local_path=./rust#command"]
schema:
  type: object
  properties:
    program: { x-telo-type: { name: Telo.HostPath, entry: file } }
    root: { x-telo-type: { name: Telo.HostPath, entry: directory } }
---
kind: Telo.NeedType
metadata: { name: Seed }
fields: { path: { type: string, x-telo-type: Telo.HostPath } }
parameters:
  type: object
  properties: { file: { type: string, x-telo-type: Telo.HostPath } }
`;
  const source: ManifestSource = {
    supports: () => true,
    read: async (url) => ({ text, source: url }),
    resolveRelative: (_base, relative) => relative,
  };
  const graph = await new Loader([source]).loadGraph("/app/telo.yaml", { desugarImports: true, migrate: true });
  const { diagnostics } = await analyzeLoadedGraph(graph, {});
  return diagnostics.map((d) => ({ code: d.code, path: (d.data as { path?: string }).path, message: d.message }));
}

describe("!native-path", () => {
  it("is held to its slot's entry when it names an entry whole", async () => {
    expect(
      await check(`---
kind: Self.Command
metadata: { name: run }
program: !native-path acme-db
root: !native-path acme-db
`),
    ).toEqual([
      {
        code: "HOST_PATH_ENTRY_MISMATCH",
        path: "program",
        message:
          "Self.Command (App.Command)/run: 'program' takes the path of a file, but `!native-path acme-db` names a directory.",
      },
    ]);
  });

  it("is the need table's to refuse in a need's parameters, declared or not", async () => {
    const found = await check(`needs:
  seed: { kind: Self.Seed, parameters: { file: !native-path acme-db/seed.sql } }
  other: { kind: Self.Seed, parameters: { file: !native-path unknown } }
`);
    expect(found.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: "NEED_PARAMETERS_INVALID", path: "needs.seed.parameters.file" },
      { code: "NEED_PARAMETERS_INVALID", path: "needs.other.parameters.file" },
    ]);
  });

  it("is judged once in the option of a choice writing it", async () => {
    const found = await check(`variables: { local: { type: boolean, env: LOCAL, default: false } }
---
kind: Self.Command
metadata: { name: run }
program: !if { if: !cel "variables.local", then: !native-path acme-db/bin/run, else: !native-path nope/run }
`);
    expect(found.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: "NATIVE_NAME_UNDECLARED", path: "program.else" },
    ]);
  });
});
