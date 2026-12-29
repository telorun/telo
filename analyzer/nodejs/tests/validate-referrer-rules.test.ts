import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { readReferrerRules, withReferrerRuleKinds } from "../src/referrer-rule.js";
import { PeerBinder, type PeerBinderEnv } from "../src/peer-binding.js";
import { declaredReach } from "../src/declared-reach.js";
import { reachSites } from "../src/reach-sites.js";
import {
  evaluateReferrerRules,
  referrerRuleExercised,
  reportReferrerRules,
  validateReferrerRuleDeclarations,
  type Referrer,
  type ReferrerRuleContext,
} from "../src/validate-referrer-rules.js";
import { resolvedReference } from "../src/resolved-reference.js";

const tableSlot = { "x-telo-ref": { kind: "SQL.Table", use: "dependency" } };

/** A binder environment reading each referrer kind's schema through the reach,
 *  as the analyzer's own binder does. */
const reachEnv = (
  schemas: Record<string, Record<string, any>>,
): Pick<PeerBinderEnv, "refSlotsOf" | "refSitesOf"> => ({
  refSlotsOf: (kind) => schemas[kind] && declaredReach(schemas[kind]).references.map((r) => r.path),
  refSitesOf: (manifest, kind) =>
    schemas[kind] &&
    new Map(
      reachSites(schemas[kind], manifest)
        .filter((site) => site.refs.length > 0)
        .map((site) => [site.path, site.refs[0]!.fieldPath]),
    ),
});

/** Conditions are written with the `!cel` tag — the strict half reports one that
 *  is not, since untagged it stops being CEL to every surface but evaluation. */
const cel = (source: string) => makeTaggedSentinel("cel", source);

/** A docs-renderer kind: it needs the resource that mounts it to have collected
 *  an OpenAPI document. Filters are canonical here, as they are after
 *  the registered copy holds them canonical in the declaring scope. */
const REFERENCE_SCHEMA = {
  type: "object",
  properties: { title: { type: "string" } },
  "x-telo-referrer-rules": [
    {
      referrer: "HttpServer.Server",
      condition: cel("has(referrer.openapi)"),
      code: "REFERENCE_WITHOUT_OPENAPI",
      message: "declares no `openapi:` block",
    },
  ],
};

const definition = (schema: unknown): ResourceManifest =>
  ({
    kind: "Telo.Definition",
    metadata: { name: "Reference", module: "HttpServer" },
    extends: "Telo.Mount",
    schema,
  }) as unknown as ResourceManifest;

const reference = (): ResourceManifest =>
  ({ kind: "Http.Reference", metadata: { name: "docs" } }) as unknown as ResourceManifest;

const server = (config: Record<string, unknown>, name = "server"): ResourceManifest =>
  ({ kind: "Http.Server", metadata: { name }, ...config }) as unknown as ResourceManifest;

const referrer = (manifest: ResourceManifest, path = "mounts[1].mount"): Referrer => ({
  manifest,
  kind: manifest.kind,
  name: manifest.metadata?.name as string,
  path,
});

/** The analyzer resolves a referring manifest's own `kind:` through its module's
 *  aliases before comparing; here `Http` is that alias. */
const kindMatches = (filter: string, kind: string): boolean =>
  filter === kind.replace(/^Http\./, "HttpServer.");

const declarationMessages = (schema: unknown): string[] =>
  validateReferrerRuleDeclarations(definition(schema)).map((i) => i.message);

describe("referrer rules — evaluation", () => {
  it("reports the REFERRER, at the slot it reaches through", () => {
    const findings = evaluateReferrerRules(
      reference(),
      REFERENCE_SCHEMA,
      [referrer(server({ port: 8080 }))],
      kindMatches,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      kind: "violation",
      referrer: { kind: "Http.Server", name: "server", path: "mounts[1].mount" },
    });
  });

  it("holds when the referrer satisfies the condition", () => {
    const findings = evaluateReferrerRules(
      reference(),
      REFERENCE_SCHEMA,
      [referrer(server({ port: 8080, openapi: { info: { title: "T", version: "1" } } }))],
      kindMatches,
    );
    expect(findings).toEqual([]);
  });

  it("judges only referrers the filter matches", () => {
    const findings = evaluateReferrerRules(
      reference(),
      REFERENCE_SCHEMA,
      [referrer({ kind: "Other.Holder", metadata: { name: "holder" } } as ResourceManifest)],
      kindMatches,
    );
    expect(findings).toEqual([]);
  });

  it("judges a referrer once however many slots reach the resource", () => {
    const one = server({ port: 8080 });
    const findings = evaluateReferrerRules(
      reference(),
      REFERENCE_SCHEMA,
      [referrer(one, "mounts[0].mount"), referrer(one, "mounts[3].mount")],
      kindMatches,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ referrer: { path: "mounts[0].mount" } });
  });

  it("judges two same-named referrers from different modules separately", () => {
    // Resource names are module-scoped, so a `(kind, name)` key would collapse
    // these two and drop the second violation in silence.
    const findings = evaluateReferrerRules(
      reference(),
      REFERENCE_SCHEMA,
      [referrer(server({ port: 8080 })), referrer(server({ port: 9090 }))],
      kindMatches,
    );
    expect(findings).toHaveLength(2);
  });

  it("reads the member a comprehension's variable names, not the whole element", () => {
    const schema = {
      ...REFERENCE_SCHEMA,
      "x-telo-referrer-rules": [
        {
          referrer: "HttpServer.Server",
          condition: cel('referrer.mounts.all(m, m.prefix.startsWith("/"))'),
          code: "MOUNT_PREFIX_RELATIVE",
          message: "mounts something at a relative prefix",
        },
      ],
    };
    const expression = { __compiled: true, source: "variables.enabled" };
    const findings = (mounts: unknown[]) =>
      evaluateReferrerRules(reference(), schema, [referrer(server({ mounts }))], kindMatches);

    expect(findings([{ prefix: "docs", when: expression }])).toMatchObject([{ kind: "violation" }]);
    expect(findings([{ prefix: expression }])).toMatchObject([
      { kind: "skipped", dynamic: { path: "referrer.mounts[0].prefix" } },
    ]);
  });

  it("reports the skip when a value the condition reads holds CEL", () => {
    const schema = {
      ...REFERENCE_SCHEMA,
      "x-telo-referrer-rules": [
        {
          referrer: "HttpServer.Server",
          condition: cel("has(referrer.openapi) && size(referrer.openapi) > 0"),
          code: "REFERENCE_WITH_EMPTY_OPENAPI",
          message: "declares an empty `openapi:` block",
        },
      ],
    };
    const findings = evaluateReferrerRules(
      reference(),
      schema,
      [referrer(server({ openapi: { __compiled: true, source: "variables.doc" } }))],
      kindMatches,
    );
    expect(findings[0]).toMatchObject({ kind: "skipped" });
  });

  it("does not skip on an unrelated expression elsewhere in the referrer", () => {
    const findings = evaluateReferrerRules(
      reference(),
      REFERENCE_SCHEMA,
      [
        referrer(
          server({
            port: { __compiled: true, source: "ports.http" },
            openapi: { info: { title: "T", version: "1" } },
          }),
        ),
      ],
      kindMatches,
    );
    expect(findings).toEqual([]);
  });

  it("reports a throwing rule as a defect in the rule", () => {
    const findings = evaluateReferrerRules(
      reference(),
      {
        "x-telo-referrer-rules": [
          {
            referrer: "HttpServer.Server",
            condition: cel("referrer.openapi.info.title != ''"),
            code: "BOOM",
            message: "…",
          },
        ],
      },
      [referrer(server({ port: 8080 }))],
      kindMatches,
    );
    expect(findings[0]).toMatchObject({ kind: "failed" });
  });

  it("says nothing when the kind declares no rules", () => {
    expect(
      evaluateReferrerRules(reference(), { type: "object" }, [referrer(server({}))], kindMatches),
    ).toEqual([]);
  });
});

describe("referrer rules — reporting", () => {
  it("anchors the violation on the referrer and names the declaring kind", () => {
    const findings = evaluateReferrerRules(
      reference(),
      REFERENCE_SCHEMA,
      [referrer(server({ port: 8080 }))],
      kindMatches,
    );
    const [report] = reportReferrerRules(reference(), definition(REFERENCE_SCHEMA), findings, true);
    expect(report.code).toBe("REFERRER_RULE_VIOLATED");
    expect(report.manifest.kind).toBe("Http.Server");
    expect(report.path).toBe("mounts[1].mount");
    expect(report.message).toContain("required by Http.Reference");
    expect(report.rule).toBe("REFERENCE_WITHOUT_OPENAPI");
  });

  it("anchors a defect in the rule on the declaring definition", () => {
    const [report] = reportReferrerRules(
      reference(),
      definition(REFERENCE_SCHEMA),
      [
        {
          kind: "failed",
          rule: readReferrerRules(REFERENCE_SCHEMA)[0],
          reason: "no such member",
        },
      ],
      true,
    );
    expect(report.code).toBe("REFERRER_RULE_INVALID");
    expect(report.manifest.kind).toBe("Telo.Definition");
    expect(report.path).toBe("schema.x-telo-referrer-rules[0]");
  });

  it("reports a dependency's broken rule as one warning for the caller to re-anchor", () => {
    const offending = server({ port: 8080 });
    const [report] = reportReferrerRules(
      reference(),
      definition(REFERENCE_SCHEMA),
      [
        {
          kind: "failed",
          rule: readReferrerRules(REFERENCE_SCHEMA)[0],
          referrer: referrer(offending),
          reason: "boom",
        },
      ],
      false,
    );
    expect(report.severity).toBe("warning");
    // The rule's own declaration, never the referrer's slot: a failure is ONE
    // diagnostic per (declaring kind, rule code), and the caller moves it to the
    // `imports:` entry that brought this dependency's kind in. Reported per
    // referrer, one upstream defect cost 107 diagnostics across 99 lines.
    expect(report.evaluationFailure).toBe(true);
    expect(report.manifest.kind).toBe("Telo.Definition");
    expect(report.path).toBe("schema.x-telo-referrer-rules[0]");
    // The referrer it was first seen at is still named, as the example.
    expect(report.message).toContain("Http.Server/server at 'mounts[1].mount'");
    expect(report.message).toContain("Reported once for this rule");
  });

  it("falls back to the referenced resource with no path when no definition is in hand", () => {
    const [report] = reportReferrerRules(
      reference(),
      undefined,
      [{ kind: "failed", rule: readReferrerRules(REFERENCE_SCHEMA)[0], reason: "will not parse" }],
      false,
    );
    expect(report.manifest.kind).toBe("Http.Reference");
    expect(report.path).toBeUndefined();
  });
});

describe("referrer rules — exercise tracking", () => {
  it("is unexercised when nothing the filter matches references the kind", () => {
    const rule = readReferrerRules(REFERENCE_SCHEMA)[0];
    expect(referrerRuleExercised(rule, [], kindMatches)).toBe(false);
    expect(
      referrerRuleExercised(
        rule,
        [referrer({ kind: "Other.Holder", metadata: { name: "h" } } as ResourceManifest)],
        kindMatches,
      ),
    ).toBe(false);
    expect(referrerRuleExercised(rule, [referrer(server({}))], kindMatches)).toBe(true);
  });
});

describe("referrer rules — declaration validation", () => {
  it("accepts the reference rule", () => {
    expect(declarationMessages(REFERENCE_SCHEMA)).toEqual([]);
  });

  it("requires condition, code and message", () => {
    const messages = declarationMessages({ "x-telo-referrer-rules": [{}] });
    expect(messages).toHaveLength(3);
  });

  it("rejects a non-string referrer filter", () => {
    const messages = declarationMessages({
      "x-telo-referrer-rules": [
        { referrer: ["Self.Server"], condition: cel("true"), code: "C", message: "m" },
      ],
    });
    expect(messages.join(" ")).toContain("'referrer' names the kind");
  });

  it("rejects a duplicate rule code", () => {
    const messages = declarationMessages({
      "x-telo-referrer-rules": [
        { condition: cel("true"), code: "SAME", message: "m" },
        { condition: cel("true"), code: "SAME", message: "m" },
      ],
    });
    expect(messages.join(" ")).toContain("already used by rule 0");
  });

  it("accepts one code repeated over different referrer kinds", () => {
    const messages = declarationMessages({
      "x-telo-referrer-rules": [
        { referrer: "Ui.Form", condition: cel("true"), code: "SAME", message: "m" },
        { referrer: "Ui.Action", condition: cel("true"), code: "SAME", message: "m" },
      ],
    });
    expect(messages).toEqual([]);
  });

  it("rejects a non-deterministic condition", () => {
    const messages = declarationMessages({
      "x-telo-referrer-rules": [
        { condition: cel("nowMillis() > 0"), code: "C", message: "m" },
      ],
    });
    expect(messages.join(" ")).toContain("re-evaluates per call");
  });

  it("rejects a non-array annotation", () => {
    expect(declarationMessages({ "x-telo-referrer-rules": {} }).join(" ")).toContain(
      "must be an array of rules",
    );
  });
});

describe("referrer rules — filter canonicalization", () => {
  it("maps each filter on a copy and leaves an unresolved one as written", () => {
    const node = {
      "x-telo-referrer-rules": [
        { referrer: "Self.Server", condition: cel("true"), code: "A", message: "m" },
        { referrer: "Nope.Server", condition: cel("true"), code: "B", message: "m" },
        { condition: cel("true"), code: "C", message: "m" },
      ],
    } as Record<string, unknown>;
    const seen: string[] = [];
    const copy = withReferrerRuleKinds(node, (kind) => {
      seen.push(kind);
      return kind === "Self.Server" ? "HttpServer.Server" : undefined;
    });
    expect(seen).toEqual(["Self.Server", "Nope.Server"]);
    expect(readReferrerRules(copy).map((r) => r.referrer)).toEqual([
      "HttpServer.Server",
      "Nope.Server",
      undefined,
    ]);
    expect(readReferrerRules(node).map((r) => r.referrer)).toEqual(["Self.Server", "Nope.Server", undefined]);
  });
});

/**
 * Peer rules — `peers:` binds the referrer's OTHER entries, `entry` its own.
 * A schema listing tables and enums is the shape: `self` is one table, the
 * schema is the referrer, and what a rule needs to see is the siblings.
 */
describe("peer rules", () => {
  const TABLE_SCHEMA = {
    type: "object",
    properties: { table: { type: "string" }, renamedFrom: { type: "string" } },
    "x-telo-referrer-rules": [
      {
        referrer: "SQL.Schema",
        peers: "/tables",
        condition: cel(
          "!has(self.renamedFrom) || !peers.exists(p, p.table == self.renamedFrom)",
        ),
        code: "SQL_RENAME_SOURCE_STILL_DECLARED",
        message: "renames from a table this schema also declares",
      },
    ],
  };

  const tableDefinition = {
    kind: "Telo.Definition",
    metadata: { name: "Table", module: "SQL" },
    extends: "Telo.Provider",
    schema: TABLE_SCHEMA,
  } as unknown as ResourceManifest;

  const table = (config: Record<string, unknown>): ResourceManifest =>
    ({ kind: "SQL.Table", metadata: { name: config.table as string }, ...config }) as unknown as ResourceManifest;

  const ref = (name: string) => resolvedReference("SQL.Table", name);

  const schema = (...names: string[]): ResourceManifest =>
    ({
      kind: "SQL.Schema",
      metadata: { name: "appSchema" },
      tables: names.map(ref),
    }) as unknown as ResourceManifest;

  const peerMatches = (filter: string, kind: string): boolean => filter === kind;

  /** The referrer kind's reference slots (`tables[]`, `enums[]`,
   *  `mounts[].mount`) — the reach's answer, which is what decides which paths
   *  hold references. */
  const SCHEMAS: Record<string, Record<string, any>> = {
    "SQL.Schema": {
      type: "object",
      properties: {
        tables: { type: "array", items: tableSlot },
        enums: { type: "array", items: tableSlot },
        mounts: { type: "array", items: { type: "object", properties: { mount: tableSlot } } },
      },
    },
  };

  const declarations = (...tables: ResourceManifest[]): ReferrerRuleContext => {
    const byName = new Map(tables.map((t) => [t.metadata!.name as string, t]));
    return {
      peerBinder: new PeerBinder({
        declarationOf: (r) => byName.get(r.name),
        ...reachEnv(SCHEMAS),
      }),
    };
  };

  it("sees the schema's other entries, and not itself", () => {
    const messages = table({ table: "messages", renamedFrom: "chat_messages" });
    const legacy = table({ table: "chat_messages" });
    const listing = schema("messages", "chat_messages");

    const findings = evaluateReferrerRules(
      messages,
      TABLE_SCHEMA,
      [{ manifest: listing, kind: "SQL.Schema", name: "appSchema", path: "tables[0]" }],
      peerMatches,
      declarations(messages, legacy),
    );
    expect(findings).toMatchObject([{ kind: "violation", rule: { code: "SQL_RENAME_SOURCE_STILL_DECLARED" } }]);
  });

  it("holds once the predecessor is no longer declared", () => {
    const messages = table({ table: "messages", renamedFrom: "chat_messages" });
    const listing = schema("messages");
    expect(
      evaluateReferrerRules(
        messages,
        TABLE_SCHEMA,
        [{ manifest: listing, kind: "SQL.Schema", name: "appSchema", path: "tables[0]" }],
        peerMatches,
        declarations(messages),
      ),
    ).toEqual([]);
  });

  it("excludes self by SLOT PATH, so a table listed twice does not judge itself", () => {
    const messages = table({ table: "messages", renamedFrom: "messages" });
    const listing = schema("messages", "messages");
    // The rule reads `peers` only; the duplicate entry at index 1 IS still a
    // peer of the entry at index 0, which is the honest reading of "the other
    // entries" and what makes the exclusion an exact, per-site fact.
    const findings = evaluateReferrerRules(
      messages,
      TABLE_SCHEMA,
      [{ manifest: listing, kind: "SQL.Schema", name: "appSchema", path: "tables[0]" }],
      peerMatches,
      declarations(messages),
    );
    expect(findings).toHaveLength(1);
  });

  it("evaluates once per ENTRY, not once per referrer", () => {
    const messages = table({ table: "messages", renamedFrom: "chat_messages" });
    const legacy = table({ table: "chat_messages" });
    const listing = schema("messages", "chat_messages", "messages");
    const findings = evaluateReferrerRules(
      messages,
      TABLE_SCHEMA,
      [
        { manifest: listing, kind: "SQL.Schema", name: "appSchema", path: "tables[0]" },
        { manifest: listing, kind: "SQL.Schema", name: "appSchema", path: "tables[2]" },
      ],
      peerMatches,
      declarations(messages, legacy),
    );
    expect(findings).toHaveLength(2);
  });

  it("binds `entry` from the slot path — a mount's own fields beside its target", () => {
    const MOUNT_SCHEMA = {
      type: "object",
      "x-telo-referrer-rules": [
        {
          referrer: "SQL.Schema",
          peers: "/mounts",
          condition: cel("entry.prefix.startsWith('/')"),
          code: "MOUNT_PREFIX_ABSOLUTE",
          message: "mounts at a prefix that is not absolute",
        },
      ],
    };
    const api = table({ table: "api" });
    const server = {
      kind: "SQL.Schema",
      metadata: { name: "server" },
      mounts: [{ mount: ref("api"), prefix: "v1" }],
    } as unknown as ResourceManifest;

    const findings = evaluateReferrerRules(
      api,
      MOUNT_SCHEMA,
      [{ manifest: server, kind: "SQL.Schema", name: "server", path: "mounts[0].mount" }],
      peerMatches,
      declarations(api),
    );
    expect(findings).toMatchObject([{ kind: "violation", rule: { code: "MOUNT_PREFIX_ABSOLUTE" } }]);
  });

  it("reports rather than passes when a reference resolves to nothing", () => {
    const messages = table({ table: "messages", renamedFrom: "chat_messages" });
    const listing = schema("messages", "chat_messages");
    const findings = evaluateReferrerRules(
      messages,
      TABLE_SCHEMA,
      [{ manifest: listing, kind: "SQL.Schema", name: "appSchema", path: "tables[0]" }],
      peerMatches,
      declarations(messages),
    );
    expect(findings).toMatchObject([{ kind: "unbound", failure: { reason: "unresolved" } }]);
    expect(
      reportReferrerRules(messages, tableDefinition, findings, true).map((r) => r.code),
    ).toEqual(["REFERRER_RULE_SKIPPED"]);
  });

  it("binds an ABSENT collection as an empty one, so the rule still judges", () => {
    // A resource declaring none of an optional collection is the loudest case a
    // peer rule has — a table whose predecessor the schema lists nowhere — so
    // this must evaluate rather than skip.
    const messages = table({ table: "messages", renamedFrom: "chat_messages" });
    const listing = { kind: "SQL.Schema", metadata: { name: "appSchema" } } as unknown as ResourceManifest;
    expect(
      evaluateReferrerRules(
        messages,
        TABLE_SCHEMA,
        [{ manifest: listing, kind: "SQL.Schema", name: "appSchema", path: "tables[0]" }],
        peerMatches,
        declarations(messages),
      ),
    ).toEqual([]);
  });

  it("reports when the pointer names something that is not a collection", () => {
    const messages = table({ table: "messages" });
    const listing = {
      kind: "SQL.Schema",
      metadata: { name: "appSchema" },
      tables: "not-a-collection",
    } as unknown as ResourceManifest;
    expect(
      evaluateReferrerRules(
        messages,
        TABLE_SCHEMA,
        [{ manifest: listing, kind: "SQL.Schema", name: "appSchema", path: "tables[0]" }],
        peerMatches,
        declarations(messages),
      ),
    ).toMatchObject([{ kind: "unbound", failure: { reason: "no-collection" } }]);
  });

  it("is unexercised while every peer set is empty", () => {
    const rule = readReferrerRules(TABLE_SCHEMA)[0];
    const messages = table({ table: "messages" });
    const alone = schema("messages");
    const referrers = [
      { manifest: alone, kind: "SQL.Schema", name: "appSchema", path: "tables[0]" },
    ];
    expect(referrerRuleExercised(rule, referrers, peerMatches, declarations(messages))).toBe(false);

    const legacy = table({ table: "chat_messages" });
    const both = schema("messages", "chat_messages");
    expect(
      referrerRuleExercised(
        rule,
        [{ manifest: both, kind: "SQL.Schema", name: "appSchema", path: "tables[0]" }],
        peerMatches,
        declarations(messages, legacy),
      ),
    ).toBe(true);
  });
});

describe("peer rules — declaration validation", () => {
  const peersRule = (extra: Record<string, unknown>) => ({
    "x-telo-referrer-rules": [
      {
        referrer: "SQL.Schema",
        condition: cel("true"),
        code: "C",
        message: "m",
        ...extra,
      },
    ],
  });

  it("accepts a pointer whose items are references", () => {
    expect(
      validateReferrerRuleDeclarations(definition(peersRule({ peers: "/tables" })), {
        peersTarget: () => "ok",
      }),
    ).toEqual([]);
  });

  it("refuses a `peers:` with no `referrer:` to check it against", () => {
    const messages = validateReferrerRuleDeclarations(
      definition({
        "x-telo-referrer-rules": [
          { peers: "/tables", condition: cel("true"), code: "C", message: "m" },
        ],
      }),
      { peersTarget: () => "ok" },
    ).map((i) => i.message);
    expect(messages.join(" ")).toContain("must also declare 'referrer:'");
  });

  it("refuses a collection the referrer kind does not declare", () => {
    const messages = validateReferrerRuleDeclarations(definition(peersRule({ peers: "/tabels" })), {
      peersTarget: () => "absent",
    }).map((i) => i.message);
    expect(messages.join(" ")).toContain("declares no collection at '/tabels'");
  });

  it("refuses a collection of plain data — nothing in it resolves", () => {
    const messages = validateReferrerRuleDeclarations(definition(peersRule({ peers: "/labels" })), {
      peersTarget: () => "plain",
    }).map((i) => i.message);
    expect(messages.join(" ")).toContain("holds plain data");
  });

  it("says nothing when the referrer kind is not resolvable here", () => {
    expect(
      validateReferrerRuleDeclarations(definition(peersRule({ peers: "/tables" })), {
        peersTarget: () => "unknown",
      }),
    ).toEqual([]);
  });

  it("reports an untagged condition while the rule still runs", () => {
    const messages = declarationMessages({
      "x-telo-referrer-rules": [{ condition: "has(referrer.openapi)", code: "C", message: "m" }],
    });
    expect(messages.join(" ")).toContain("!cel tag");
    expect(readReferrerRules({
      "x-telo-referrer-rules": [{ condition: "has(referrer.openapi)", code: "C", message: "m" }],
    })).toHaveLength(1);
  });

  it("repairs an untagged condition by tagging the same expression", () => {
    const issue = validateReferrerRuleDeclarations(
      definition({
        "x-telo-referrer-rules": [{ condition: "has(referrer.openapi)", code: "C", message: "m" }],
      }),
    ).find((i) => i.message.includes("!cel tag"));
    expect(issue?.fix).toEqual({ replacement: "has(referrer.openapi)", tag: "cel" });
  });
});

/** The three ways a peer binding was wrong before it consulted the field map. */
describe("peer rules — binding", () => {
  /** `tables[]` or `tables.{}`, and `notes[].about`. */
  const SCHEMAS: Record<string, Record<string, any>> = {
    "SQL.Schema": {
      type: "object",
      properties: {
        tables: {
          anyOf: [
            { type: "array", items: tableSlot },
            { type: "object", additionalProperties: tableSlot },
          ],
        },
        notes: { type: "array", items: { type: "object", properties: { about: tableSlot } } },
      },
    },
  };
  const table = (config: Record<string, unknown>): ResourceManifest =>
    ({ kind: "SQL.Table", metadata: { name: config.name as string }, ...config }) as unknown as ResourceManifest;
  const ref = (name: string) => resolvedReference("SQL.Table", name);
  const matches = (filter: string, kind: string) => filter === kind;
  const binder = (...tables: ResourceManifest[]): ReferrerRuleContext => {
    const byName = new Map(tables.map((t) => [t.metadata!.name as string, t]));
    return {
      peerBinder: new PeerBinder({
        declarationOf: (r) => byName.get(r.name),
        ...reachEnv(SCHEMAS),
      }),
    };
  };
  const DUPLICATE = {
    type: "object",
    "x-telo-referrer-rules": [
      {
        referrer: "SQL.Schema",
        peers: "/tables",
        condition: cel("!peers.exists(p, p.table == self.table)"),
        code: "DUP",
        message: "duplicates a table this schema also declares",
      },
    ],
  };

  it("excludes self by KEY in a map-valued collection", () => {
    const a = table({ name: "a", table: "a" });
    const b = table({ name: "b", table: "b" });
    const listing = {
      kind: "SQL.Schema",
      metadata: { name: "s" },
      tables: { a: ref("a"), b: ref("b") },
    } as unknown as ResourceManifest;
    expect(
      evaluateReferrerRules(
        a,
        DUPLICATE,
        [{ manifest: listing, kind: "SQL.Schema", name: "s", path: "tables.a" }],
        matches,
        binder(a, b),
      ),
    ).toEqual([]);
  });

  it("still reports a genuine duplicate in a map-valued collection", () => {
    const a = table({ name: "a", table: "same" });
    const b = table({ name: "b", table: "same" });
    const listing = {
      kind: "SQL.Schema",
      metadata: { name: "s" },
      tables: { a: ref("a"), b: ref("b") },
    } as unknown as ResourceManifest;
    expect(
      evaluateReferrerRules(
        a,
        DUPLICATE,
        [{ manifest: listing, kind: "SQL.Schema", name: "s", path: "tables.a" }],
        matches,
        binder(a, b),
      ),
    ).toMatchObject([{ kind: "violation" }]);
  });

  it("skips and reports when the condition reads a peer field holding a `!cel`", () => {
    const a = table({ name: "a", table: "a" });
    const b = table({ name: "b", table: cel("variables.suffix") });
    const listing = {
      kind: "SQL.Schema",
      metadata: { name: "s" },
      tables: [ref("a"), ref("b")],
    } as unknown as ResourceManifest;
    const findings = evaluateReferrerRules(
      a,
      DUPLICATE,
      [{ manifest: listing, kind: "SQL.Schema", name: "s", path: "tables[0]" }],
      matches,
      binder(a, b),
    );
    expect(findings).toMatchObject([{ kind: "skipped", dynamic: { what: "a CEL expression" } }]);
  });

  it("judges a member only where the condition reads it", () => {
    // `b` holds an expression in a field the condition never reads: it runs.
    const a = table({ name: "a", table: "same" });
    const b = table({ name: "b", table: "same", seed: cel("variables.rows") });
    const listing = (...names: string[]) =>
      ({ kind: "SQL.Schema", metadata: { name: "s" }, tables: names.map(ref) }) as unknown as ResourceManifest;
    const at = (names: string[]) => [{ manifest: listing(...names), kind: "SQL.Schema", name: "s", path: "tables[0]" }];
    expect(evaluateReferrerRules(a, DUPLICATE, at(["a", "b"]), matches, binder(a, b))).toMatchObject([{ kind: "violation" }]);
    // A peer naming nothing loaded is reported where the condition reads it.
    expect(evaluateReferrerRules(a, DUPLICATE, at(["a", "missing"]), matches, binder(a, b))).toMatchObject([
      { kind: "unbound", failure: { reason: "unresolved" } },
    ]);
  });

  it("compares a peer by identity, and reads one read whole otherwise with everything it holds", () => {
    const a = table({ name: "a", table: "a" });
    const b = table({
      name: "b",
      table: "b",
      columns: { id: { type: { kind: "SQL.Type", default: cel("uuidv4()") } } },
    });
    const listing = { kind: "SQL.Schema", metadata: { name: "s" }, tables: [ref("a"), ref("b")] } as unknown as ResourceManifest;
    const at = [{ manifest: listing, kind: "SQL.Schema", name: "s", path: "tables[0]" }];
    const rule = (condition: string) => ({
      ...DUPLICATE,
      "x-telo-referrer-rules": [{ ...DUPLICATE["x-telo-referrer-rules"][0]!, condition: cel(condition) }],
    });
    expect(evaluateReferrerRules(a, rule("!peers.exists(p, p.table == self.table)"), at, matches, binder(a, b))).toEqual([]);
    // Only compared, a peer is the declaration it binds: what it holds is not read.
    expect(evaluateReferrerRules(a, rule("!peers.exists(p, p == self)"), at, matches, binder(a, b))).toEqual([]);
    expect(evaluateReferrerRules(a, rule("!peers.exists(p, size(p) == 0)"), at, matches, binder(a, b))).toMatchObject([
      { kind: "skipped", dynamic: { what: "a CEL expression" } },
    ]);
  });

  it("does not read author data shaped like a reference as one", () => {
    // `notes[].about` is the only reference under `notes`; `notes[].label`
    // carrying `kind` and `name` is plain data, and resolving it would compare
    // against an unrelated manifest.
    const SHAPE_RULE = {
      type: "object",
      "x-telo-referrer-rules": [
        {
          referrer: "SQL.Schema",
          peers: "/notes",
          condition: cel("peers.all(p, p.label.name == 'plain')"),
          code: "NOTE",
          message: "note",
        },
      ],
    };
    const a = table({ name: "a", table: "a" });
    const listing = {
      kind: "SQL.Schema",
      metadata: { name: "s" },
      notes: [
        { about: ref("a"), label: { __ref: true, kind: "colour", name: "plain" } },
        { about: ref("a"), label: { __ref: true, kind: "colour", name: "plain" } },
      ],
    } as unknown as ResourceManifest;
    expect(
      evaluateReferrerRules(
        a,
        SHAPE_RULE,
        [{ manifest: listing, kind: "SQL.Schema", name: "s", path: "notes[0].about" }],
        matches,
        binder(a),
      ),
    ).toEqual([]);
  });

  it("binds nothing when the referrer kind's shape is unknown", () => {
    const a = table({ name: "a", table: "a" });
    const listing = {
      kind: "Other.Holder",
      metadata: { name: "s" },
      tables: [ref("a")],
    } as unknown as ResourceManifest;
    expect(
      evaluateReferrerRules(
        a,
        DUPLICATE,
        [{ manifest: listing, kind: "Other.Holder", name: "s", path: "tables[0]" }],
        () => true,
        binder(a),
      ),
    ).toMatchObject([{ kind: "unbound", failure: { reason: "unknown-shape" } }]);
  });
});

describe("referrer rules — resolveSelf", () => {
  const schemas: Record<string, Record<string, any>> = {
    "Ui.Choice": {
      type: "object",
      properties: { options: { "x-telo-ref": { kind: "Ui.Options", use: "dependency" } } },
    },
    "Ui.Options": {
      type: "object",
      properties: { model: { "x-telo-ref": { kind: "Ui.Model", use: "dependency" } } },
    },
  };
  const declarations = new Map<string, ResourceManifest>([
    ["projects", { kind: "Ui.Options", metadata: { name: "projects" }, model: { __ref: true, kind: "Ui.Model", name: "project" } } as unknown as ResourceManifest],
    ["project", { kind: "Ui.Model", metadata: { name: "project" }, idType: "integer" } as unknown as ResourceManifest],
  ]);
  const binder = new PeerBinder({ declarationOf: (r) => declarations.get(r.name), ...reachEnv(schemas) } as PeerBinderEnv);
  const rule = {
    "x-telo-referrer-rules": [
      {
        referrer: "Ui.Form",
        resolveSelf: ["/options/model"],
        condition: cel("self.options.model.idType == 'string'"),
        code: "VALUE_MISMATCH",
        message: "the options' value is not the property's type",
      },
    ],
  };
  const choice = { kind: "Ui.Choice", metadata: { name: "pick" }, options: { __ref: true, kind: "Ui.Options", name: "projects" } } as unknown as ResourceManifest;
  const form = { kind: "Ui.Form", metadata: { name: "form" }, fields: [choice] } as unknown as ResourceManifest;

  it("binds self with the declarations its own slots name, two references deep", () => {
    const findings = evaluateReferrerRules(
      choice,
      rule,
      [{ manifest: form, kind: "Ui.Form", name: "form", path: "fields[0]" }],
      (filter, kind) => filter === kind,
      { peerBinder: binder },
    );
    expect(findings.map((f) => f.kind)).toEqual(["violation"]);
  });

  it("refuses a resolveSelf pointer the kind does not declare", () => {
    const issues = validateReferrerRuleDeclarations(
      { kind: "Telo.Definition", metadata: { name: "Choice" }, schema: rule } as unknown as ResourceManifest,
      { selfDeclares: () => "absent" },
    );
    expect(issues.map((i) => i.path)).toEqual(["schema.x-telo-referrer-rules[0].resolveSelf[0]"]);
  });
});

describe("referrer rules — `ancestors`", () => {
  const rule = (extra: Record<string, unknown> = {}) => ({
    type: "object",
    properties: { parts: { type: "array", items: { type: "object" } } },
    "x-telo-referrer-rules": [
      {
        referrer: "HttpServer.Server",
        condition: cel("size(ancestors) <= referrer.depth && ancestors[0] == self"),
        code: "PART_TOO_DEEP",
        message: "holds a server that takes fewer levels.",
        ...extra,
      },
    ],
  });

  it("holds every object around the element of the resource under `in:`", () => {
    const tree = { ...reference(), parts: [{ parts: [{ parts: [{}] }] }] } as ResourceManifest;
    const findings = evaluateReferrerRules(tree, rule({ in: "/parts(/*/parts)*" }), [referrer(server({ depth: 2 }))], kindMatches);
    expect(findings).toMatchObject([{ kind: "violation", element: "parts[0].parts[0].parts[0]" }]);
  });

  it("is an unknown name at the kind in a rule with no `in:`", () => {
    expect(declarationMessages(rule())).toEqual([expect.stringContaining("ancestors")]);
  });
});

describe("co-referrer rules", () => {
  const storeSlot = { "x-telo-ref": { kind: "Q.Table", use: "dependency" } };
  const SCHEMAS: Record<string, Record<string, any>> = {
    "Q.Store": {
      type: "object",
      properties: { name: { type: "string" }, table: storeSlot, archive: storeSlot },
    },
  };
  const NAME_UNIQUE = {
    type: "object",
    "x-telo-referrer-rules": [
      {
        referrer: "Q.Store",
        coReferrers: "/table",
        condition: cel("!coReferrers.exists(o, o.name == referrer.name)"),
        code: "NAME_DUPLICATE",
        message: "claims a name another store on this table already claims",
      },
    ],
  };
  const table = { kind: "Q.Table", metadata: { name: "jobs" } } as unknown as ResourceManifest;
  const store = (name: string, extra: Record<string, unknown> = {}): ResourceManifest =>
    ({
      kind: "Q.Store",
      metadata: { name: `${name}Store${Object.keys(extra).length}` },
      name,
      table: resolvedReference("Q.Table", "jobs"),
      ...extra,
    }) as unknown as ResourceManifest;
  const through = (manifest: ResourceManifest, path = "table"): Referrer => referrer(manifest, path);
  const matches = (filter: string, kind: string) => filter === kind;
  const context = (...declarations: ResourceManifest[]): ReferrerRuleContext => {
    const byName = new Map(declarations.map((d) => [d.metadata!.name as string, d]));
    return {
      peerBinder: new PeerBinder({
        declarationOf: (r) => byName.get(r.name),
        ...reachEnv(SCHEMAS),
      }),
    };
  };

  it("refuses each of two referrers claiming one name through the slot", () => {
    const a = store("emails");
    const b = store("emails", { note: "second" });
    const findings = evaluateReferrerRules(
      table,
      NAME_UNIQUE,
      [through(a), through(b)],
      matches,
      context(table),
    );
    expect(findings.map((f) => [f.kind, f.referrer?.manifest])).toEqual([
      ["violation", a],
      ["violation", b],
    ]);
  });

  it("holds for different names, and binds each co-referrer's references resolved", () => {
    const a = store("emails");
    const b = store("reports");
    const SEES_TABLE = {
      type: "object",
      "x-telo-referrer-rules": [
        {
          referrer: "Q.Store",
          coReferrers: "/table",
          condition: cel(
            "coReferrers.all(o, o.table.metadata.name == 'jobs') && !coReferrers.exists(o, o.name == referrer.name)",
          ),
          code: "NAME_DUPLICATE",
          message: "m",
        },
      ],
    };
    expect(
      evaluateReferrerRules(table, SEES_TABLE, [through(a), through(b)], matches, context(table)),
    ).toEqual([]);
  });

  it("excludes a referrer reaching the resource through another slot", () => {
    const a = store("emails");
    const b = store("emails", { note: "archived" });
    const findings = evaluateReferrerRules(
      table,
      NAME_UNIQUE,
      [through(a), through(b, "archive")],
      matches,
      context(table),
    );
    expect(findings).toEqual([]);
  });

  it("reports rather than passes when the condition reads a co-referrer's reference resolving to nothing", () => {
    const a = store("emails");
    const b = store("reports", { archive: resolvedReference("Q.Table", "missing") });
    const reading = (condition: string) => ({
      ...NAME_UNIQUE,
      "x-telo-referrer-rules": [{ ...NAME_UNIQUE["x-telo-referrer-rules"][0]!, condition: cel(condition) }],
    });
    // The unresolved member is not read: the rule runs.
    expect(evaluateReferrerRules(table, NAME_UNIQUE, [through(a), through(b)], matches, context(table))).toEqual([]);
    const findings = evaluateReferrerRules(
      table,
      reading("!coReferrers.exists(o, has(o.archive) && o.archive.name == referrer.name)"),
      [through(a), through(b)],
      matches,
      context(table),
    );
    expect(findings[0]).toMatchObject({
      kind: "unbound",
      referrer: { manifest: a },
      failure: { reason: "unresolved" },
    });
  });

  it("is exercised only by a referrer reaching through the slot", () => {
    const [rule] = readReferrerRules(NAME_UNIQUE);
    expect(referrerRuleExercised(rule!, [through(store("a"), "archive")], matches)).toBe(false);
    expect(referrerRuleExercised(rule!, [through(store("a"))], matches)).toBe(true);
  });

  it("refuses a `coReferrers:` with no `referrer:`, or naming no reference slot", () => {
    const rule = (extra: Record<string, unknown>) =>
      definition({
        "x-telo-referrer-rules": [
          { condition: cel("true"), code: "C", message: "m", coReferrers: "/table", ...extra },
        ],
      });
    expect(validateReferrerRuleDeclarations(rule({})).map((i) => i.message)).toEqual([
      expect.stringContaining("must also declare 'referrer:'"),
    ]);
    expect(
      validateReferrerRuleDeclarations(rule({ referrer: "Q.Store" }), { referrerSlot: () => "absent" }).map(
        (i) => i.path,
      ),
    ).toEqual(["schema.x-telo-referrer-rules[0].coReferrers"]);
    expect(
      validateReferrerRuleDeclarations(rule({ referrer: "Q.Store" }), { referrerSlot: () => "ok" }),
    ).toEqual([]);
  });
});
