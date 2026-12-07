import {
  AnalysisRegistry,
  Loader,
  StaticAnalyzer,
  collectModuleDocuments,
  flattenForAnalyzer,
  readApplicationContract,
  type ManifestSource,
} from "@telorun/analyzer";
import type { ViewModel } from "@telorun/editor-protocol";
import { buildViewModel } from "@telorun/ide-support";
import { describe, expect, it } from "vitest";
import { loadWorkspace } from "../../../loader";
import { LocalStorageAdapter } from "../../../loader/adapters/local-storage";
import { applicationInputsOf } from "./application-inputs";
import { resolveDeclaredPorts } from "./declared-ports";

const APP = "/ws/app/telo.yaml";
const TEXT = `kind: Telo.Application
metadata:
  name: Shop
variables:
  region:
    type: string
    env: REGION
  level:
    type: string
    env: LEVEL
    default: info
secrets:
  apiKey:
    type: string
    env: API_KEY
ports:
  web:
    env: WEB_PORT
    default: 8080
    protocol: http
  dns:
    env: DNS_PORT
    default: 5353
    protocol: dns
    transport: udp
    exposure: local
targets: []
---
kind: Telo.Value
metadata:
  name: reads
value: !cel "variables.region + variables.level + secrets.apiKey"
`;
const LIBRARY = "/ws/lib/telo.yaml";
const LIBRARY_TEXT = `kind: Telo.Library
metadata:
  name: Lib
  version: 1.0.0
`;

const files: Record<string, string> = { [APP]: TEXT, [LIBRARY]: LIBRARY_TEXT };
const source: ManifestSource = {
  supports: (url) => url.startsWith("/"),
  async read(url) {
    return { text: files[url]!, source: url };
  },
  resolveRelative: (_base, relative) => relative,
  async entryAt() {
    return undefined;
  },
};

async function engineOf(owner: string) {
  const graph = await new Loader([source]).loadGraph(owner, { desugarImports: true, migrate: true });
  const manifests = flattenForAnalyzer(graph);
  const registry = new AnalysisRegistry();
  new StaticAnalyzer().analyze(manifests, { moduleDocuments: collectModuleDocuments(graph) }, registry);
  const analysis = registry.analysisOf(manifests);
  const model = JSON.parse(
    JSON.stringify(
      buildViewModel({
        owner: `file://${owner}`,
        revision: 1,
        graph,
        registry,
        analysis,
        uriOfSource: (path) => `file://${path}`,
        documents: {},
      }),
    ),
  ) as ViewModel;
  const root = graph.entry.owner.manifests.find((m) => m?.kind === "Telo.Application");
  return { model, contract: root ? readApplicationContract(root, analysis.applicationRequirements!) : null };
}

async function manifestOf() {
  const adapter = new LocalStorageAdapter("/ws");
  await adapter.writeFile(APP, TEXT);
  const workspace = await loadWorkspace("/ws", adapter, adapter);
  return workspace.modules.get(APP)!;
}

describe("applicationInputsOf", () => {
  it("shows the ports and required inputs `telo module manifest --json` reports", async () => {
    const { model, contract } = await engineOf(APP);
    const read = applicationInputsOf({ state: "ready", model }, await manifestOf());
    if (read.state !== "read") throw new Error(read.state);
    expect(read.inputs.env.map((e) => [e.name, e.envVar, e.required])).toEqual(
      [...contract!.variables, ...contract!.secrets].map((e) => [e.name, e.env, e.required]),
    );
    expect(read.inputs.env.filter((e) => e.required).map((e) => e.name)).toEqual(["region", "apiKey"]);
    expect(read.inputs.ports.map((p) => [p.name, p.envVar, p.protocol, p.transport, p.exposure])).toEqual(
      contract!.ports.map((p) => [p.name, p.env, p.protocol, p.transport, p.exposure]),
    );
    expect(read.inputs.sensitive).toEqual([{ env: "API_KEY", source: "secret", name: "apiKey" }]);
    expect(resolveDeclaredPorts(read.inputs.ports, {})).toEqual([
      { port: 8080, env: "WEB_PORT", protocol: "http", transport: "tcp", exposure: "network" },
      { port: 5353, env: "DNS_PORT", protocol: "dns", transport: "udp", exposure: "local" },
    ]);
  });

  it("reads a Library as no inputs", async () => {
    const { model } = await engineOf(LIBRARY);
    expect(model.applicationContract).toBeNull();
    expect(applicationInputsOf({ state: "ready", model }, null)).toEqual({
      state: "read",
      inputs: { env: [], ports: [], sensitive: [] },
    });
  });

  it("falls back to the file for an engine without the member, sending the mapping its old protocol stood for", async () => {
    const { model } = await engineOf(APP);
    const { applicationContract: _contract, ...older } = model;
    const manifest = await manifestOf();
    for (const status of [{ state: "ready", model: older }, { state: "unsupported" }] as const) {
      const read = applicationInputsOf(status, manifest);
      if (read.state !== "read") throw new Error(read.state);
      expect(resolveDeclaredPorts(read.inputs.ports, {})).toEqual([
        { port: 8080, env: "WEB_PORT", protocol: "http", transport: "tcp", exposure: "network" },
        { port: 5353, env: "DNS_PORT", protocol: "http", transport: "tcp", exposure: "network" },
      ]);
      expect(read.inputs.env.filter((e) => e.required).map((e) => e.name)).toEqual(["region", "apiKey"]);
    }
  });

  it("waits for a loading engine and reports one that cannot answer", async () => {
    expect(applicationInputsOf({ state: "loading" }, null)).toEqual({ state: "pending" });
    expect(applicationInputsOf({ state: "failed", error: "boom" }, null)).toEqual({ state: "unavailable", reason: "boom" });
  });
});
