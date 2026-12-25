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
// Acme.Board and Acme.Clock are panels.
const PARENT: Record<string, string> = {
  "Acme.Histogram": "Acme.Counter",
  "Acme.Board": "Acme.Panel",
  "Acme.Clock": "Acme.Panel",
};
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

function binderOver(schemas: Record<string, Record<string, any>>, known: Map<string, ResourceManifest> = declarations): PeerBinder {
  return new PeerBinder({
    declarationOf: (reference) => known.get(reference.name),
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

describe("satisfies reads its declaration by identity", () => {
  // The declaration holds an expression, so reading it whole would be a dynamic read.
  const dynamic = new Map(
    [
      { kind: "Acme.Counter", metadata: { name: "hits" }, unit: cel("'ms'") },
      { kind: "Acme.Gauge", metadata: { name: "depth" }, unit: cel("'ms'") },
    ].map((d) => [d.metadata.name, d as unknown as ResourceManifest]),
  );
  const schema = {
    type: "object",
    properties: { metric: instrumentSlot, component: { type: "string" } },
    "x-telo-resource-rules": [
      {
        resolve: ["/metric"],
        kinds: { distribution: "Acme.Counter" },
        condition: cel("satisfies(self.metric, kinds.distribution) && size(self.component) > 0"),
        code: "COMPONENT_INVALID",
        message: "a component needs a distribution",
      },
    ],
  };
  const binder = binderOver({ "Acme.Selector": schema }, dynamic);
  const selector = (metric: string, component?: unknown) =>
    ({
      kind: "Acme.Selector",
      metadata: { name: "sel" },
      metric: resolvedReference(dynamic.get(metric)!.kind, metric),
      ...(component !== undefined ? { component } : {}),
    }) as unknown as ResourceManifest;

  it("judges the rule for a declaration holding an expression, and fails outside the list", () => {
    expect(evaluateResourceRules(selector("hits", "bucket"), schema, undefined, undefined, binder).map((f) => f.kind)).toEqual([]);
    expect(evaluateResourceRules(selector("depth", "bucket"), schema, undefined, undefined, binder).map((f) => f.kind)).toEqual(["violation"]);
  });

  it("still skips when a value the condition compares is dynamic", () => {
    expect(evaluateResourceRules(selector("hits", cel("'bucket'")), schema, undefined, undefined, binder).map((f) => f.kind)).toEqual([
      "skipped",
    ]);
  });
});

describe("a pointer continuing into a declaration of a kind the slot leaves open", () => {
  // A board holds widgets and mounts panels; each panel kind gives `widgets` a meaning of its own.
  const widgetSlot = { "x-telo-ref": { kind: "Acme.Widget", use: "dependency" } };
  const board = (condition: string, asksKind: boolean) => ({
    type: "object",
    properties: {
      widgets: { type: "array", items: widgetSlot },
      mounts: { type: "array", items: { "x-telo-ref": { kind: "Acme.Panel", use: "dependency" } } },
    },
    "x-telo-resource-rules": [
      {
        resolve: ["/mounts/*/widgets"],
        ...(asksKind ? { kinds: { board: "Acme.Board" } } : {}),
        condition: cel(condition),
        code: "WIDGET_UNSIZED",
        message: "mounts a board holding a widget of no size",
      },
    ],
  });
  const UNSIZED = "self.mounts.all(m, !satisfies(m, kinds.board) || m.widgets.all(w, w.size > 0))";
  const judge = (condition: string, clockWidgets: Record<string, any>, ...panels: Record<string, unknown>[]) =>
    judgeBy(board(condition, true), clockWidgets, ...panels);
  const judgeBy = (schema: ReturnType<typeof board>, clockWidgets: Record<string, any>, ...panels: Record<string, unknown>[]) => {
    const known = new Map(
      [{ kind: "Acme.Widget", metadata: { name: "blank" }, size: 0 }, ...panels].map((d) => [
        (d.metadata as { name: string }).name,
        d as unknown as ResourceManifest,
      ]),
    );
    const binder = binderOver(
      { "Acme.Board": schema, "Acme.Clock": { type: "object", properties: { widgets: clockWidgets } } },
      known,
    );
    const main = {
      kind: "Acme.Board",
      metadata: { name: "main" },
      mounts: panels.map((p) => resolvedReference(p.kind as string, (p.metadata as { name: string }).name)),
    } as unknown as ResourceManifest;
    return evaluateResourceRules(main, schema, undefined, undefined, binder).map((f) => f.kind);
  };
  const blank = [resolvedReference("Acme.Widget", "blank")];
  const nested = { kind: "Acme.Board", metadata: { name: "nested" }, widgets: blank };

  it("asks the kind of a declaration it went through, whatever else that declaration holds", () => {
    const clock = { kind: "Acme.Clock", metadata: { name: "clock" }, title: cel("'noon'"), widgets: blank };
    const widgets = { type: "array", items: widgetSlot };
    expect(judge(UNSIZED, widgets, clock)).toEqual([]);
    expect(judge(UNSIZED, widgets, clock, nested)).toEqual(["violation"]);
  });

  it("binds a field holding no reference there as written, so the rule judges the rest", () => {
    const clock = { kind: "Acme.Clock", metadata: { name: "clock" }, widgets: 3 };
    expect(judge(UNSIZED, { type: "integer" }, clock)).toEqual([]);
    expect(judge(UNSIZED, { type: "integer" }, clock, nested)).toEqual(["violation"]);
  });

  it("fails the binding there for a rule that asks no kind", () => {
    const clock = { kind: "Acme.Clock", metadata: { name: "clock" }, widgets: [] };
    const sized = board("self.mounts.all(m, size(m.widgets) > 0)", false);
    expect(judgeBy(sized, { type: "array", items: { type: "string" } }, clock)).toEqual(["unbound"]);
  });

  it("fails the binding at an object holding a reference further in", () => {
    const clock = { kind: "Acme.Clock", metadata: { name: "clock" }, widgets: { first: blank[0] } };
    expect(judge(UNSIZED, { type: "object", properties: { first: widgetSlot } }, clock)).toEqual(["unbound"]);
  });

  it("reads a declaration it went through whole with everything it holds", () => {
    const clock = { kind: "Acme.Clock", metadata: { name: "clock" }, title: cel("'noon'"), widgets: blank };
    expect(judge("size(self.mounts[0]) > 0", { type: "array", items: widgetSlot }, clock)).toEqual(["skipped"]);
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
