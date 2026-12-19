import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { registerLoadedGraph } from "../src/graph-registration.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A refusal of a defect written in a published library whose files carried
 * core migrations names their codes and the upgrade that may replace it.
 */
function inMemorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative(base: string, relative: string): string {
      const resolved = new URL(relative, `file://${base}`).pathname;
      return /\.[^/]+$/.test(resolved) ? resolved : `${resolved}/telo.yaml`;
    },
  };
}

/** A library whose kinds reach no role: `Worker` carries a `capability:` an
 *  earlier telo wrote when `legacy`, and its `server` binds a network port to
 *  loopback — a refusal the import's context makes. */
const library = (legacy: boolean) => `kind: Telo.Library
metadata: { name: Jobs, version: 1.0.0 }
variables: { port: { type: integer } }
---
kind: Telo.Abstract
metadata: { name: Consumer }
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Worker }
${legacy ? "capability: Telo.Service\n" : ""}extends: Self.Consumer
controllers: [pkg:npm/@acme/worker@1.0.0#Worker]
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Server }
extends: Telo.Operation
schema:
  type: object
  properties:
    listen:
      x-telo-type: { name: Telo.ListenAddress, protocol: acme }
      properties: { address: { x-telo-eval: compile }, port: { x-telo-eval: compile } }
resources:
  - { kind: Telo.Value, metadata: { name: answer }, value: { ok: true } }
invoke: !ref answer
---
kind: Self.Server
metadata: { name: server }
listen: { address: 127.0.0.1, port: !cel "variables.port" }
`;

const application = (source: string) => `kind: Telo.Application
metadata: { name: App, version: 1.0.0 }
ports: { api: { env: PORT, protocol: acme, default: 8090 } }
imports:
  Jobs: { source: ${source}, variables: { port: !cel "ports.api" } }
`;

const LEGACY = "oci://registry.test/jobs@1.0.0";
const CURRENT = "oci://registry.test/jobs@2.0.0";
const files = {
  [LEGACY]: library(true),
  [CURRENT]: library(false),
  "/wrap/telo.yaml": `kind: Telo.Library
metadata: { name: Wrap, version: 1.0.0 }
variables: { port: { type: integer } }
imports:
  Jobs: { source: "${LEGACY}", variables: { port: !cel "variables.port" } }
`,
};

/** The entry's own refusals of `entry`, by code, their messages. */
async function refusals(entry: string): Promise<Record<string, string[]>> {
  const graph = await new Loader([inMemorySource({ ...files, "/app/telo.yaml": entry })]).loadGraph("/app/telo.yaml", {
    desugarImports: true,
    migrate: true,
  });
  const registered = registerLoadedGraph(graph, new AnalysisRegistry());
  const found = new StaticAnalyzer().analyzeRegistered(
    registered.manifests,
    { moduleDocuments: registered.moduleDocuments, applicationSources: registered.applicationSources },
    registered.registration,
  );
  const out: Record<string, string[]> = {};
  for (const d of found) if (d.severity === 1) (out[String(d.code)] ??= []).push(d.message);
  return out;
}

const clause = (command: string) =>
  `; it uses spellings of an earlier telo (CAPABILITY_REMOVED); a version published for this telo may load: run \`${command}\` on this file`;

describe("the upgrade clause of a refusal at an import", () => {
  it("names `telo upgrade` when the entry imports the migrated artifact, and nothing on a refusal the import makes", async () => {
    const found = await refusals(application(`"${LEGACY}"`));
    expect(found.KIND_ROLE_MISSING).toHaveLength(2);
    expect(found.KIND_ROLE_MISSING!.every((m) => m.endsWith(clause("telo upgrade")))).toBe(true);
    expect(found.PORT_LOOPBACK_BIND).toHaveLength(1);
    expect(found.PORT_LOOPBACK_BIND![0]).not.toContain("earlier telo");
  });

  it("names `telo upgrade -r` when a path-reached library imports it", async () => {
    const found = await refusals(application("./../wrap"));
    expect(found.KIND_ROLE_MISSING).toHaveLength(2);
    expect(found.KIND_ROLE_MISSING!.every((m) => m.endsWith(clause("telo upgrade -r")))).toBe(true);
  });

  it("names `telo upgrade -r` when the entry imports it both directly and through a path-reached library", async () => {
    const found = await refusals(`kind: Telo.Application
metadata: { name: App, version: 1.0.0 }
ports: { api: { env: PORT, protocol: acme, default: 8090 } }
imports:
  Jobs: { source: "${LEGACY}", variables: { port: !cel "ports.api" } }
  Wrap: { source: ./../wrap, variables: { port: !cel "ports.api" } }
`);
    expect(found.KIND_ROLE_MISSING).toHaveLength(2);
    expect(found.KIND_ROLE_MISSING!.every((m) => m.endsWith(clause("telo upgrade -r")))).toBe(true);
  });

  it("is absent for an artifact only a scoped import reaches, which `telo upgrade` rewrites nowhere", async () => {
    const found = await refusals(`kind: Telo.Application
metadata: { name: App, version: 1.0.0 }
targets: [!ref boot]
---
kind: Telo.Sequence
metadata: { name: boot }
with:
  - { kind: Telo.Import, metadata: { name: Jobs }, source: "${LEGACY}", variables: { port: 8090 } }
steps: []
`);
    expect(found.KIND_ROLE_MISSING).toHaveLength(2);
    expect(found.KIND_ROLE_MISSING!.some((m) => m.includes("earlier telo"))).toBe(false);
  });

  it("is absent for an artifact no migration rewrote", async () => {
    const found = await refusals(application(`"${CURRENT}"`));
    expect(found.KIND_ROLE_MISSING).toHaveLength(2);
    expect(found.KIND_ROLE_MISSING!.some((m) => m.includes("earlier telo"))).toBe(false);
  });
});
