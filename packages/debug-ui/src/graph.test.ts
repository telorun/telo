import { describe, expect, it } from "vitest";
import {
  collapseTopology,
  deriveGraph,
  deriveInvocations,
  subtreeGraph,
  traceSubgraph,
} from "./graph.js";
import type { DebugFrame } from "./wire.js";

let seq = 0;
const ev = (event: string, payload?: unknown): DebugFrame => ({
  timestamp: `2026-01-01T00:00:00.${String(seq++).padStart(3, "0")}Z`,
  event,
  payload,
});

const created = (kind: string, name: string, deps: { kind: string; name: string }[] = []) =>
  ev(`${kind}.${name}.Created`, { resource: { kind, name }, dependencies: deps });

type Owner = { kind: string; name: string; id: string };
const idOf = (kind: string, name: string, ownerId?: string) =>
  ownerId ? `${ownerId}/${kind}.${name}` : `${kind}.${name}`;

/** A `Created` carrying the hierarchical `id` (and `owner`, for a spawned child)
 *  the current kernel emits — the shape that disambiguates two instances of the
 *  same templated kind. */
const createdR = (
  kind: string,
  name: string,
  opts: { owner?: Owner; deps?: { kind: string; name: string; id?: string }[] } = {},
) =>
  ev(`${kind}.${name}.Created`, {
    resource: { kind, name, id: idOf(kind, name, opts.owner?.id) },
    ...(opts.owner ? { owner: opts.owner } : {}),
    dependencies: opts.deps ?? [],
  });

/** A terminal dispatch event whose `ref` carries the hierarchical `id`. */
const dispId = (
  name: string,
  kind: string,
  id: string,
  outcome: Outcome,
  suffix: string,
  detail: Record<string, unknown> = {},
): DebugFrame =>
  ev(`${name}.${suffix}`, { capability: "invoke", phase: "end", outcome, ref: { kind, name, id }, ...detail });

type Outcome = "ok" | "failed" | "rejected" | "cancelled";

/** A terminal dispatch (trace) event: the name drops the kind, the payload carries
 *  the structured trace contract `{ capability, phase, outcome, ref, … }`. */
const disp = (
  name: string,
  kind: string,
  outcome: Outcome,
  suffix: string,
  detail: Record<string, unknown> = {},
): DebugFrame =>
  ev(`${name}.${suffix}`, { capability: "invoke", phase: "end", outcome, ref: { kind, name }, ...detail });

describe("deriveGraph", () => {
  it("creates a gray (created) node on Created", () => {
    const { nodes } = deriveGraph([created("Http.Server", "api")]);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({ id: "api", kind: "Http.Server", name: "api", status: "created", invokeCount: 0 });
  });

  it("brightens the node on Initialized", () => {
    const { nodes } = deriveGraph([
      created("Http.Server", "api"),
      ev("Http.Server.api.Initialized", { resource: { kind: "Http.Server", name: "api" } }),
    ]);
    expect(nodes[0].status).toBe("initialized");
  });

  it("marks the node torndown on Teardown", () => {
    const { nodes } = deriveGraph([
      created("Http.Server", "api"),
      ev("Http.Server.api.Teardown", { resource: { kind: "Http.Server", name: "api" } }),
    ]);
    expect(nodes[0].status).toBe("torndown");
  });

  it("wires edges from Created dependencies", () => {
    const { edges } = deriveGraph([
      created("Sql.Pool", "db"),
      created("Http.Server", "api", [{ kind: "Sql.Pool", name: "db" }]),
    ]);
    expect(edges).toEqual([{ id: "api->db", source: "api", target: "db" }]);
  });

  it("dedupes repeated dependency edges", () => {
    const dep = [{ kind: "Sql.Pool", name: "db" }];
    const { edges } = deriveGraph([created("Http.Server", "api", dep), created("Http.Server", "api", dep)]);
    expect(edges).toHaveLength(1);
  });

  it("records an ok invocation with inputs and outputs", () => {
    const { nodes } = deriveGraph([
      created("Acme.Script", "echo"),
      disp("echo", "Acme.Script", "ok", "Invoked", { inputs: { msg: "hi" }, outputs: { echoed: "hi" } }),
    ]);
    expect(nodes[0].invokeCount).toBe(1);
    expect(nodes[0].lastInvoke).toMatchObject({
      outcome: "ok",
      suffix: "Invoked",
      inputs: { msg: "hi" },
      outputs: { echoed: "hi" },
    });
  });

  it("skips a phase:start event (no outcome) — only terminal events count", () => {
    const { nodes } = deriveGraph([
      created("Acme.Script", "echo"),
      ev("echo.Invoking", { capability: "invoke", phase: "start", ref: { kind: "Acme.Script", name: "echo" }, inputs: {} }),
    ]);
    expect(nodes[0].invokeCount).toBe(0);
    expect(nodes[0].lastInvoke).toBeUndefined();
  });

  it("records failure, rejection and cancellation outcomes from the payload", () => {
    const base = created("Acme.Script", "x");
    expect(
      deriveGraph([base, disp("x", "Acme.Script", "failed", "InvokeFailed", { inputs: {}, name: "Error", message: "boom" })])
        .nodes[0].lastInvoke?.outcome,
    ).toBe("failed");
    expect(
      deriveGraph([base, disp("x", "Acme.Script", "rejected", "InvokeRejected", { inputs: {}, code: "E", message: "no" })])
        .nodes[0].lastInvoke?.outcome,
    ).toBe("rejected");
    expect(
      deriveGraph([base, disp("x", "Acme.Script", "cancelled", "InvokeCancelled", { inputs: {}, reason: "stop" })])
        .nodes[0].lastInvoke?.outcome,
    ).toBe("cancelled");
  });

  it("treats InvokeRejected.Undeclared as a rejection on the right node", () => {
    const { nodes } = deriveGraph([
      created("Acme.Script", "x"),
      disp("x", "Acme.Script", "rejected", "InvokeRejected.Undeclared", { inputs: {}, code: "E", message: "no" }),
    ]);
    expect(nodes[0].lastInvoke).toMatchObject({ outcome: "rejected", suffix: "Undeclared" });
  });

  it("counts repeated invocations and advances the activity index", () => {
    const { nodes } = deriveGraph([
      created("Acme.Script", "x"),
      disp("x", "Acme.Script", "ok", "Invoked", { inputs: {}, outputs: 1 }),
      disp("x", "Acme.Script", "ok", "Invoked", { inputs: {}, outputs: 2 }),
    ]);
    expect(nodes[0].invokeCount).toBe(2);
    expect(nodes[0].lastInvoke?.outputs).toBe(2);
    expect(nodes[0].lastActivitySeq).toBeGreaterThan(0);
  });

  it("attributes an invocation to the resource named in the payload ref", () => {
    const { nodes } = deriveGraph([
      created("Http.Server", "api"),
      created("Http.Server.api", "sub"),
      disp("sub", "Http.Server.api", "ok", "Invoked", { inputs: {}, outputs: "ok" }),
    ]);
    expect(nodes.find((n) => n.name === "sub")?.invokeCount).toBe(1);
    expect(nodes.find((n) => n.name === "api")?.invokeCount).toBe(0);
  });

  it("ignores log frames and non-resource events", () => {
    const { nodes, edges } = deriveGraph([
      { kind: "log", timestamp: "2026-01-01T00:00:00.000Z", stream: "stdout", line: "hello" },
      ev("Kernel.Started", {}),
      created("Acme.Script", "x"),
    ]);
    expect(nodes).toHaveLength(1);
    expect(edges).toHaveLength(0);
  });
});

describe("owner grouping", () => {
  const todos: Owner = { kind: "Crud.Api", name: "todos", id: "Crud.Api.todos" };
  const users: Owner = { kind: "Crud.Api", name: "users", id: "Crud.Api.users" };

  it("keeps same-named children of two templated instances from colliding", () => {
    const { nodes } = deriveGraph([
      createdR("Crud.Api", "todos"),
      createdR("Crud.Api", "users"),
      createdR("SqlRepo.Read", "reader", { owner: todos }),
      createdR("SqlRepo.Read", "reader", { owner: users }),
    ]);
    const readers = nodes.filter((n) => n.name === "reader");
    expect(readers.map((n) => n.id).sort()).toEqual([
      "Crud.Api.todos/SqlRepo.Read.reader",
      "Crud.Api.users/SqlRepo.Read.reader",
    ]);
    expect(readers.map((n) => n.ownerId).sort()).toEqual([
      "Crud.Api.todos",
      "Crud.Api.users",
    ]);
  });

  it("attributes an invocation to the right instance via ref.id", () => {
    const { nodes } = deriveGraph([
      createdR("Crud.Api", "todos"),
      createdR("Crud.Api", "users"),
      createdR("SqlRepo.Read", "reader", { owner: todos }),
      createdR("SqlRepo.Read", "reader", { owner: users }),
      dispId("reader", "SqlRepo.Read", "Crud.Api.todos/SqlRepo.Read.reader", "ok", "Invoked", {
        inputs: {},
        outputs: 1,
      }),
    ]);
    expect(nodes.find((n) => n.id === "Crud.Api.todos/SqlRepo.Read.reader")?.invokeCount).toBe(1);
    expect(nodes.find((n) => n.id === "Crud.Api.users/SqlRepo.Read.reader")?.invokeCount).toBe(0);
  });

  it("collapseTopology hides children until their owner is expanded", () => {
    const graph = deriveGraph([
      createdR("Crud.Api", "todos"),
      createdR("SqlRepo.Read", "reader", { owner: todos }),
      createdR("SqlRepo.Create", "creator", { owner: todos }),
    ]);

    const collapsedDefault = collapseTopology(graph, new Set());
    expect(collapsedDefault.nodes.map((n) => n.id)).toEqual(["Crud.Api.todos"]);
    expect(collapsedDefault.nodes[0]).toMatchObject({ childCount: 2, expanded: false });

    const expanded = collapseTopology(graph, new Set(["Crud.Api.todos"]));
    expect(expanded.nodes.map((n) => n.id).sort()).toEqual([
      "Crud.Api.todos",
      "Crud.Api.todos/SqlRepo.Create.creator",
      "Crud.Api.todos/SqlRepo.Read.reader",
    ]);
    expect(expanded.nodes.find((n) => n.id === "Crud.Api.todos")).toMatchObject({ expanded: true });

    // Revealed children stay attached to their owner via ownership edges.
    const owns = expanded.edges.filter((e) => e.ownership);
    expect(owns.map((e) => e.target).sort()).toEqual([
      "Crud.Api.todos/SqlRepo.Create.creator",
      "Crud.Api.todos/SqlRepo.Read.reader",
    ]);
    expect(owns.every((e) => e.source === "Crud.Api.todos")).toBe(true);
  });

  it("adds no ownership edges while the owner is collapsed", () => {
    const graph = deriveGraph([
      createdR("Crud.Api", "todos"),
      createdR("SqlRepo.Read", "reader", { owner: todos }),
    ]);
    expect(collapseTopology(graph, new Set()).edges.some((e) => e.ownership)).toBe(false);
  });

  it("collapseTopology folds a hidden child's edge onto its owner", () => {
    const graph = deriveGraph([
      createdR("Sql.Connection", "db"),
      createdR("Crud.Api", "todos"),
      createdR("SqlRepo.Read", "reader", {
        owner: todos,
        deps: [{ kind: "Sql.Connection", name: "db", id: "Sql.Connection.db" }],
      }),
    ]);
    const collapsed = collapseTopology(graph, new Set());
    expect(collapsed.edges).toContainEqual({
      id: "Crud.Api.todos->Sql.Connection.db",
      source: "Crud.Api.todos",
      target: "Sql.Connection.db",
    });
    // The child node itself is hidden while collapsed.
    expect(collapsed.nodes.some((n) => n.id.endsWith("SqlRepo.Read.reader"))).toBe(false);
  });
});

describe("subtreeGraph (drill-down pane)", () => {
  const todos: Owner = { kind: "Crud.Api", name: "todos", id: "Crud.Api.todos" };

  it("links the parent only to children not already reached by a sibling", () => {
    const topology = deriveGraph([
      createdR("Crud.Api", "todos"),
      createdR("Http.Api", "api", {
        owner: todos,
        deps: [{ kind: "SqlRepo.Read", name: "reader", id: "Crud.Api.todos/SqlRepo.Read.reader" }],
      }),
      createdR("SqlRepo.Read", "reader", { owner: todos }),
    ]);
    const sub = subtreeGraph(topology, "Crud.Api.todos");

    expect(sub.nodes.map((n) => n.id).sort()).toEqual([
      "Crud.Api.todos",
      "Crud.Api.todos/Http.Api.api",
      "Crud.Api.todos/SqlRepo.Read.reader",
    ]);
    expect(sub.nodes.find((n) => n.id === "Crud.Api.todos")?.expanded).toBe(true);

    // The parent owns `api` directly; `reader` is reached through `api`, so the
    // redundant parent→reader ownership edge is dropped.
    const owns = sub.edges.filter((e) => e.ownership);
    expect(owns.map((e) => e.target)).toEqual(["Crud.Api.todos/Http.Api.api"]);
    expect(owns.some((e) => e.target.endsWith("SqlRepo.Read.reader"))).toBe(false);

    // The dependency edge among children (api → reader) is kept.
    expect(
      sub.edges.some(
        (e) =>
          !e.ownership &&
          e.source === "Crud.Api.todos/Http.Api.api" &&
          e.target === "Crud.Api.todos/SqlRepo.Read.reader",
      ),
    ).toBe(true);
  });

  it("reports each child's own childCount and drills recursively", () => {
    const reader: Owner = {
      kind: "SqlRepo.Read",
      name: "reader",
      id: "Crud.Api.todos/SqlRepo.Read.reader",
    };
    const topology = deriveGraph([
      createdR("Crud.Api", "todos"),
      createdR("SqlRepo.Read", "reader", { owner: todos }),
      createdR("Sql.Query", "reader-query", { owner: reader }),
    ]);

    const lvl1 = subtreeGraph(topology, "Crud.Api.todos");
    expect(lvl1.nodes.find((n) => n.id === reader.id)?.childCount).toBe(1);

    const lvl2 = subtreeGraph(topology, reader.id);
    expect(lvl2.nodes.map((n) => n.id).sort()).toEqual([
      "Crud.Api.todos/SqlRepo.Read.reader",
      "Crud.Api.todos/SqlRepo.Read.reader/Sql.Query.reader-query",
    ]);
  });

  it("drops dependency edges that leave the subtree", () => {
    const topology = deriveGraph([
      createdR("Sql.Connection", "db"),
      createdR("Crud.Api", "todos"),
      createdR("SqlRepo.Read", "reader", {
        owner: todos,
        deps: [{ kind: "Sql.Connection", name: "db", id: "Sql.Connection.db" }],
      }),
    ]);
    const sub = subtreeGraph(topology, "Crud.Api.todos");
    expect(sub.nodes.some((n) => n.id === "Sql.Connection.db")).toBe(false);
    expect(sub.edges.some((e) => e.target === "Sql.Connection.db")).toBe(false);
  });
});

/** A terminal dispatch event carrying trace ids — `spanId` / `parentSpanId`. */
const inv = (
  name: string,
  kind: string,
  spanId: string,
  parentSpanId: string | undefined,
  outcome: Outcome,
  suffix: string,
  detail: Record<string, unknown> = {},
): DebugFrame =>
  ev(`${name}.${suffix}`, {
    spanId,
    parentSpanId,
    capability: "invoke",
    phase: "end",
    outcome,
    ref: { kind, name },
    ...detail,
  });

describe("deriveInvocations", () => {
  it("is empty when events carry no span ids (tracing off)", () => {
    const t = deriveInvocations([disp("x", "Acme.Script", "ok", "Invoked", { outputs: 1 })]);
    expect(t.roots).toHaveLength(0);
    expect(t.byId.size).toBe(0);
  });

  it("collects a root invocation with its resource, inputs and outputs", () => {
    const t = deriveInvocations([inv("api", "Http.Server", "s1", undefined, "ok", "Invoked", { inputs: { a: 1 }, outputs: "ok" })]);
    expect(t.roots).toHaveLength(1);
    expect(t.roots[0]).toMatchObject({ id: "s1", kind: "Http.Server", name: "api", outcome: "ok", inputs: { a: 1 }, outputs: "ok" });
  });

  it("links children to parents and keeps only roots at the top", () => {
    const t = deriveInvocations([
      inv("root", "A", "s1", undefined, "ok", "Invoked", { outputs: 1 }),
      inv("child", "B", "s2", "s1", "ok", "Invoked", { outputs: 2 }),
      inv("grand", "C", "s3", "s2", "ok", "Invoked", { outputs: 3 }),
    ]);
    expect(t.roots.map((r) => r.id)).toEqual(["s1"]);
    expect(t.childrenOf.get("s1")).toEqual(["s2"]);
    expect(t.childrenOf.get("s2")).toEqual(["s3"]);
  });

  it("reads 16-hex string span ids and treats a span whose parent is absent as a root", () => {
    const t = deriveInvocations([
      inv("writeLine", "Console.WriteLine", "8db014f1593f035a", "8db014f1593f0359", "ok", "Invoked", { inputs: { output: "hi" } }),
    ]);
    expect(t.roots.map((r) => r.id)).toEqual(["8db014f1593f035a"]);
    expect(traceSubgraph(t, "8db014f1593f035a").nodes.map((n) => n.id)).toEqual(["Console.WriteLine.writeLine"]);
  });

  it("links a child that terminates before its parent", () => {
    const t = deriveInvocations([
      inv("child", "B", "aa11", "bb22", "ok", "Invoked"),
      inv("parent", "A", "bb22", undefined, "ok", "Invoked"),
    ]);
    expect(t.roots.map((r) => r.id)).toEqual(["bb22"]);
    expect(t.childrenOf.get("bb22")).toEqual(["aa11"]);
  });

  it("dedupes the InvokeRejected.Undeclared echo by id, keeping the primary", () => {
    const t = deriveInvocations([
      inv("x", "A", "s1", undefined, "rejected", "InvokeRejected", { code: "E" }),
      inv("x", "A", "s1", undefined, "rejected", "InvokeRejected.Undeclared", { code: "E" }),
    ]);
    expect(t.byId.size).toBe(1);
    expect(t.byId.get("s1")).toMatchObject({ outcome: "rejected", suffix: "InvokeRejected" });
  });
});

describe("traceSubgraph", () => {
  it("returns only the participating resources wired by call edges", () => {
    const t = deriveInvocations([
      inv("root", "A", "s1", undefined, "ok", "Invoked", { outputs: 1 }),
      inv("child", "B", "s2", "s1", "ok", "Invoked", { outputs: 2 }),
      inv("other", "C", "s9", undefined, "ok", "Invoked", { outputs: 9 }), // a different trace
    ]);
    const g = traceSubgraph(t, "s1");
    expect(g.nodes.map((n) => n.id).sort()).toEqual(["A.root", "B.child"]);
    expect(g.nodes.find((n) => n.id === "A.root")?.isRoot).toBe(true);
    expect(g.edges).toEqual([{ id: "A.root->B.child", source: "A.root", target: "B.child" }]);
  });

  it("collapses repeated calls to one node holding every invocation", () => {
    const t = deriveInvocations([
      inv("root", "A", "s1", undefined, "ok", "Invoked", { outputs: 1 }),
      inv("svc", "B", "s2", "s1", "ok", "Invoked", { outputs: 2 }),
      inv("svc", "B", "s3", "s1", "ok", "Invoked", { outputs: 3 }),
    ]);
    const g = traceSubgraph(t, "s1");
    const svc = g.nodes.find((n) => n.id === "B.svc");
    expect(svc?.invocations.map((i) => i.id)).toEqual(["s2", "s3"]);
    expect(g.edges).toHaveLength(1);
  });
});
