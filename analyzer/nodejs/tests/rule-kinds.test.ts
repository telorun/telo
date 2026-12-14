import { join } from "node:path";
import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { PeerBinder, type PeerBinderEnv } from "../src/peer-binding.js";
import { declaredReach } from "../src/declared-reach.js";
import { reachSites } from "../src/reach-sites.js";
import { resolvedReference } from "../src/resolved-reference.js";
import { readResourceRules } from "../src/resource-rule.js";
import { readReferrerRules } from "../src/referrer-rule.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { withRuleKinds } from "../src/rule-kinds.js";
import { evaluateReferrerRules, validateReferrerRuleDeclarations } from "../src/validate-referrer-rules.js";
import { evaluateResourceRules, validateResourceRuleDeclarations } from "../src/validate-resource-rules.js";
import { loadFile, ROOT } from "./configuration-corpus.js";

/** A rule's `kinds:` and `satisfies(<bound declaration>, kinds.<name>)`, in both
 *  rule families: the declaration's kind is, or extends, one listed. */

const cel = (source: string) => makeTaggedSentinel("cel", source);

// Acme.Gauge and Acme.Counter are instruments; Acme.Histogram extends Acme.Counter.
const PARENT: Record<string, string> = { "Acme.Histogram": "Acme.Counter" };
const satisfiesKind = (kinds: readonly string[], kind: string): boolean => {
  for (let at: string | undefined = kind; at; at = PARENT[at]) if (kinds.includes(at)) return true;
  return false;
};

const instrument = (name: string, kind: string) => ({ kind, metadata: { name } }) as unknown as ResourceManifest;
const declarations = new Map(
  [instrument("hits", "Acme.Counter"), instrument("latency", "Acme.Histogram"), instrument("depth", "Acme.Gauge")].map(
    (d) => [d.metadata!.name as string, d],
  ),
);

function binderOver(schemas: Record<string, Record<string, any>>): PeerBinder {
  return new PeerBinder({
    declarationOf: (reference) => declarations.get(reference.name),
    refSlotsOf: (kind) => schemas[kind] && declaredReach(schemas[kind]).references.map((r) => r.path),
    refSitesOf: (manifest, kind) =>
      schemas[kind] &&
      new Map(
        reachSites(schemas[kind], manifest)
          .filter((site) => site.refs.length > 0)
          .map((site) => [site.path, { shape: site.refs[0]!.fieldPath, kinds: site.refs.flatMap((r) => r.slot.kinds) }]),
      ),
    slotAccepts: satisfiesKind,
  } as PeerBinderEnv);
}

const instrumentSlot = { "x-telo-ref": { kind: ["Acme.Counter", "Acme.Gauge"], use: "dependency" } };

describe("resource rules — kinds and satisfies", () => {
  const schema = {
    type: "object",
    properties: { metric: instrumentSlot, component: { type: "string" } },
    "x-telo-resource-rules": [
      {
        resolve: ["/metric"],
        kinds: { distribution: "Acme.Counter" },
        condition: cel("!has(self.component) || satisfies(self.metric, kinds.distribution)"),
        code: "COMPONENT_INVALID",
        message: "a component needs a distribution",
      },
    ],
  };
  const binder = binderOver({ "Acme.Selector": schema });
  const selector = (metric: string, component?: string) =>
    ({
      kind: "Acme.Selector",
      metadata: { name: "sel" },
      metric: resolvedReference(declarations.get(metric)!.kind, metric),
      ...(component ? { component } : {}),
    }) as unknown as ResourceManifest;

  it("holds for a listed kind and for a kind extending one", () => {
    expect(evaluateResourceRules(selector("hits", "bucket"), schema, undefined, undefined, binder)).toEqual([]);
    expect(evaluateResourceRules(selector("latency", "bucket"), schema, undefined, undefined, binder)).toEqual([]);
  });

  it("fails for a kind outside the list", () => {
    const findings = evaluateResourceRules(selector("depth", "bucket"), schema, undefined, undefined, binder);
    expect(findings.map((f) => f.kind)).toEqual(["violation"]);
  });

  it("accepts the declaration: satisfies and kinds are known to the condition", () => {
    const issues = validateResourceRuleDeclarations({
      kind: "Telo.Definition",
      metadata: { name: "Selector" },
      schema,
    } as unknown as ResourceManifest);
    expect(issues).toEqual([]);
  });

  it("reads a single kind as a one-element list", () => {
    expect(readResourceRules(schema)[0]!.kinds).toEqual({ distribution: ["Acme.Counter"] });
  });

  it("refuses a malformed kinds block at the kind", () => {
    const bad = {
      ...schema,
      "x-telo-resource-rules": [{ ...schema["x-telo-resource-rules"][0], kinds: { distribution: [] } }],
    };
    const issues = validateResourceRuleDeclarations({
      kind: "Telo.Definition",
      metadata: { name: "Selector" },
      schema: bad,
    } as unknown as ResourceManifest);
    expect(issues.map((i) => [i.code, i.path])).toEqual([
      ["RESOURCE_RULE_INVALID", "schema.x-telo-resource-rules[0].kinds.distribution"],
    ]);
  });
});

describe("referrer rules — kinds and satisfies", () => {
  const schema = {
    type: "object",
    "x-telo-referrer-rules": [
      {
        referrer: "Acme.Rate",
        resolve: ["/metric"],
        kinds: { monotonic: ["Acme.Counter"] },
        condition: cel("satisfies(referrer.metric, kinds.monotonic)"),
        code: "RATE_OVER_GAUGE",
        message: "a rate reads a monotonic instrument",
        severity: "warning",
      },
    ],
  };
  const rate = (metric: string) =>
    ({
      kind: "Acme.Rate",
      metadata: { name: "r" },
      metric: resolvedReference(declarations.get(metric)!.kind, metric),
    }) as unknown as ResourceManifest;
  const binder = binderOver({ "Acme.Rate": { type: "object", properties: { metric: instrumentSlot } } });
  const judge = (metric: string) =>
    evaluateReferrerRules(
      instrument("window", "Acme.Window"),
      schema,
      [{ manifest: rate(metric), kind: "Acme.Rate", name: "r", path: "window" }],
      (filter, kind) => filter === kind,
      { peerBinder: binder },
    );

  it("holds for a kind extending a listed one, and fails outside the list", () => {
    expect(judge("latency")).toEqual([]);
    expect(judge("depth").map((f) => f.kind)).toEqual(["violation"]);
  });

  it("reads the key", () => {
    expect(readReferrerRules(schema)[0]!.kinds).toEqual({ monotonic: ["Acme.Counter"] });
  });

  it("refuses a kinds name a condition cannot read", () => {
    const bad = { "x-telo-referrer-rules": [{ ...schema["x-telo-referrer-rules"][0], kinds: { "not-a-name": "Acme.Counter" } }] };
    const issues = validateReferrerRuleDeclarations(
      { kind: "Telo.Definition", metadata: { name: "Window" }, schema: bad } as unknown as ResourceManifest,
      {},
    );
    expect(issues.map((i) => [i.code, i.path])).toEqual([
      ["REFERRER_RULE_INVALID", "schema.x-telo-referrer-rules[0].kinds.not-a-name"],
    ]);
  });
});

describe("kinds canonicalization", () => {
  it("maps every listed kind on a copy, keeping one that resolves to nothing as written", () => {
    const node = {
      "x-telo-resource-rules": [{ kinds: { a: "Self.Counter", b: ["Self.Gauge", "Nope.X"] }, condition: "true" }],
    };
    const mapped = withRuleKinds(node, "x-telo-resource-rules", (kind) =>
      kind.startsWith("Self.") ? `acme.${kind.slice(5)}` : undefined,
    );
    expect(mapped["x-telo-resource-rules"][0]).toMatchObject({ kinds: { a: "acme.Counter", b: ["acme.Gauge", "Nope.X"] } });
    expect(node["x-telo-resource-rules"][0]!.kinds.a).toBe("Self.Counter");
  });
});

describe("satisfies in a kind document's rule condition", () => {
  it("is typed as the rules' own function and judged through the kind's resources", async () => {
    const loaded = await loadFile(join(ROOT, "analyzer/nodejs/tests/__fixtures__/rule-kinds/telo.yaml"));
    const diagnostics = new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments });
    expect(diagnostics.filter((d) => d.severity === 1).map((d) => `${d.code} ${d.message}`)).toEqual([
      "RESOURCE_RULE_VIOLATED Self.Selector (RuleKinds.Selector)/depthBuckets: reads a component of an instrument recording no distribution.",
    ]);
  }, 120_000);
});
