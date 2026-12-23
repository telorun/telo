import type { ResourceManifest } from "@telorun/sdk";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { KERNEL_BUILTINS } from "../src/builtins.js";
import { DefinitionRegistry } from "../src/definition-registry.js";
import {
  acquiresAtInitOf,
  declarableRoles,
  dispatchKeysOf,
  entryPointOf,
  extendsNotDeclarableProblem,
  kindRoleMissingMessage,
  observedStateOf,
  roleRoster,
  rolesUnder,
  TEMPLATE_DISPATCH_KEYS,
  throwsAllowedRoles,
} from "../src/role-roster.js";
import { templateDispatchRoleProblems } from "../src/template-dispatch-role.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

/** The vectors every runtime reading a role answers identically —
 *  `analyzer/role-conformance/README.md`. */
const VECTORS = JSON.parse(readFileSync(new URL("../../role-conformance/vectors.json", import.meta.url), "utf-8"));
const ROSTER_VECTORS = VECTORS.roster as Array<{
  name: string;
  entryPoint: string;
  observedState: string;
  acquiresAtInit: boolean;
  dispatchTargets: Record<string, string[]>;
}>;
const ROW_VECTORS = VECTORS.rows as Array<{ id: string; extends?: unknown; code: string | null; message: string | null }>;
const SLOT_VECTORS = VECTORS.slots as Array<{ name: string; accepts: string[] }>;

describe("the roster", () => {
  it("names the declarable roles, and only those", () => {
    expect(declarableRoles()).toEqual([
      "Telo.Callable",
      "Telo.Component",
      "Telo.Mount",
      "Telo.Operation",
      "Telo.Provider",
      "Telo.Service",
      "Telo.Sink",
      "Telo.Task",
      "Telo.Type",
    ]);
    expect(throwsAllowedRoles()).toEqual(["Telo.Component", "Telo.Operation", "Telo.Task"]);
    expect(roleRoster().filter((e) => !e.declarable).map((e) => [e.name, e.role])).toEqual([
      ["Telo.Executable", false],
      ["Telo.Template", true],
    ]);
  });

  it("states every role's entry point, when it reports observed state, whether it acquires at init and what its body dispatches to", () => {
    const stated = roleRoster()
      .filter((e) => e.role)
      .map((e) => ({
        name: e.name,
        entryPoint: e.entryPoint,
        observedState: e.observedState,
        acquiresAtInit: e.acquiresAtInit,
        dispatchTargets: e.dispatchTargets,
      }));
    expect(stated).toEqual(ROSTER_VECTORS);
    for (const { name, entryPoint, observedState, acquiresAtInit, dispatchTargets } of ROSTER_VECTORS) {
      expect(entryPointOf(name)).toBe(entryPoint);
      expect(observedStateOf(name)).toBe(observedState);
      expect(acquiresAtInitOf(name)).toBe(acquiresAtInit);
      expect(dispatchKeysOf(name)).toEqual(TEMPLATE_DISPATCH_KEYS.filter((key) => key in dispatchTargets));
    }
  });

  it("marks the kernel-implemented built-ins, and no built-in document kind", () => {
    const marked = KERNEL_BUILTINS.filter((d) => Array.isArray(d.controllers)).map((d) => d.metadata.name);
    expect(marked.sort()).toEqual(
      [
        "ConsoleSink",
        "DesktopHost",
        "DurableDirectory",
        "FileSink",
        "Function",
        "GeneratedPassword",
        "GeneratedSecretKey",
        "JsonSchema",
        "LogMetricSink",
        "LogTraceSink",
        "OpenUrl",
        "PublicHostPattern",
        "PublicUrl",
        "Sequence",
        "Target",
        "TextTranslations",
        "Value",
      ].sort(),
    );
  });
});

describe("extendsNotDeclarableProblem", () => {
  it("answers every role conformance row", () => {
    for (const row of ROW_VECTORS) {
      const expected = row.code === null ? undefined : { code: row.code, message: row.message };
      expect(extendsNotDeclarableProblem(row.extends), row.id).toEqual(expected);
    }
  });
});

describe("kindRoleMissingMessage", () => {
  it("answers every role-missing vector", () => {
    for (const row of VECTORS.missing as { id: string; end?: string; message: string }[]) {
      expect(kindRoleMissingMessage(row.end), row.id).toBe(row.message);
    }
  });
});

describe("templateDispatchRoleProblems", () => {
  it("answers every dispatch vector", () => {
    for (const row of VECTORS.dispatch as { id: string; extends: string; key: string; message: string }[]) {
      expect(templateDispatchRoleProblems({ [row.key]: "entry" }, row.extends), row.id).toEqual([
        { code: "TEMPLATE_DISPATCH_ROLE_MISMATCH", path: row.key, message: row.message },
      ]);
    }
  });
});

describe("a slot naming a roster entry", () => {
  it("accepts the roles every slot vector lists, and a kind by the role it extends", () => {
    const registry = new DefinitionRegistry();
    for (const role of declarableRoles()) {
      registry.register({
        kind: "Telo.Definition",
        metadata: { name: role.slice("Telo.".length), module: "Acme" },
        extends: role,
        schema: { type: "object" },
      } as never);
    }
    expect(SLOT_VECTORS.map((slot) => slot.name)).toEqual(roleRoster().map((e) => e.name));
    for (const { name, accepts } of SLOT_VECTORS) {
      expect([...rolesUnder(name)].sort(), name).toEqual(accepts);
      for (const role of declarableRoles()) {
        const kind = `Acme.${role.slice("Telo.".length)}`;
        expect(registry.isAssignable(kind, name), `${kind} at ${name}`).toBe(accepts.includes(role));
      }
    }
  });
});

describe("telo check over a kind's role", () => {
  const app = { kind: "Telo.Application", metadata: { name: "App" } };
  const definition = (fields: Record<string, unknown>) => ({
    kind: "Telo.Definition",
    metadata: { name: "Thing" },
    controllers: ["pkg:npm/thing@1.0.0"],
    schema: { type: "object" },
    ...fields,
  });
  const errorsOf = (...docs: unknown[]) =>
    new StaticAnalyzer()
      .analyze(withSyntheticPositions([app, ...docs] as ResourceManifest[]))
      .filter((d) => d.severity === 1)
      .map((d) => [d.code, (d.data as { path?: string }).path]);

  it("reports a role no module kind may extend once, at the extends line", () => {
    for (const role of ["Telo.Template", "Telo.Executable"]) {
      expect(errorsOf(definition({ extends: role })), role).toEqual([["EXTENDS_NOT_DECLARABLE", "extends"]]);
    }
  });

  it("reports a kind document reaching no role once, at the document", () => {
    expect(errorsOf(definition({}))).toEqual([["KIND_ROLE_MISSING", ""]]);
    expect(errorsOf({ kind: "Telo.Abstract", metadata: { name: "Contract" } })).toEqual([["KIND_ROLE_MISSING", ""]]);
  });

  it("judges a kind document declared in a scope, at the member", () => {
    const scoping = {
      kind: "Telo.Definition",
      metadata: { name: "Scoping", module: "App" },
      extends: "Telo.Task",
      controllers: ["pkg:npm/scoping@1.0.0"],
      schema: { type: "object", properties: { with: { type: "array", "x-telo-scope": "/with" } } },
    };
    const holder = {
      kind: "App.Scoping",
      metadata: { name: "holder" },
      with: [
        { ...definition({ extends: "Telo.Invokable" }), metadata: { name: "Misspelled" } },
        { ...definition({ extends: "Telo.Executable" }), metadata: { name: "Constraint" } },
        { ...definition({}), metadata: { name: "Roleless" } },
      ],
    };
    const anchored = new StaticAnalyzer()
      .analyze(withSyntheticPositions([app, scoping, holder] as ResourceManifest[]))
      .filter((d) => d.severity === 1)
      .map((d) => [d.code, (d.data as { resource?: { name: string } }).resource?.name, (d.data as { path?: string }).path]);
    expect(anchored).toEqual([
      ["EXTENDS_UNKNOWN_TARGET", "holder", "with[0].extends"],
      ["EXTENDS_NOT_DECLARABLE", "holder", "with[1].extends"],
      ["KIND_ROLE_MISSING", "holder", "with[2]"],
    ]);
  });
});
