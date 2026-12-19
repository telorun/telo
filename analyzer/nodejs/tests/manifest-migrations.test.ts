import { finishedIssues } from "./judged-validation.js";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { defaultCustomTags, isTaggedSentinel } from "@telorun/templating";
import { Loader } from "../src/manifest-loader.js";
import { parseLoadedFile } from "../src/parse-loaded-file.js";
import { migrateFileText } from "../src/migrations/driver.js";
import { parseMigrationEntry } from "../src/migrations/entry-data.js";
import { planPatch } from "../src/migrations/patch.js";
import { remapMigratedPaths } from "../src/migrations/provenance.js";
import { CORE_MIGRATIONS } from "../src/migrations/registry.js";
import { validateAgainstSchema } from "../src/schema-validation.js";
import { DiagnosticSeverity, type ManifestSource } from "../src/types.js";
import type { MigrationEntry } from "../src/migrations/types.js";

/** Containment shared by the driver tests: every fixture below is a
 *  `Telo.Application`, and these are the top-level keys its bodies use. Real
 *  entries name a much narrower region — see `analyzer/migrations/`. */
const TEST_SCOPE = {
  inKind: ["Telo.Application", "Telo.Library", "Telo.Definition"],
  under: ["schema", "targets", "metadata", "value", "legacy", "x-brand"],
} as const;

/** In-memory ManifestSource backed by a flat path → text map. */
function inMemorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative(base: string, relative: string): string {
      if (relative.startsWith("/")) return relative;
      const baseDir = base.slice(0, base.lastIndexOf("/") + 1);
      const parts = (baseDir + relative).split("/");
      const out: string[] = [];
      for (const p of parts) {
        if (p === "" && out.length === 0) {
          out.push("");
          continue;
        }
        if (p === "" || p === ".") continue;
        if (p === "..") {
          if (out.length > 1) out.pop();
          continue;
        }
        out.push(p);
      }
      let resolved = out.join("/");
      if (!/\.[^/]+$/.test(resolved)) resolved += "/telo.yaml";
      return resolved;
    },
  };
}

const renameEntry: MigrationEntry = {
  id: "test-rename",
  code: "TEST_DEPRECATED",
  severity: DiagnosticSeverity.Warning,
  reason: "The old key was unified into the new one.",
  rules: [
    {
      match: { key: "x-old-flag", ...TEST_SCOPE },
      patch: [
        { op: "rename-key", to: "x-new-type" },
        { op: "set-value", value: "Telo.Stream" },
      ],
    },
  ],
};

const qualifyEntry: MigrationEntry = {
  id: "test-qualify",
  code: "TEST_UNQUALIFIED",
  severity: DiagnosticSeverity.Warning,
  reason: "Names are alias-qualified.",
  rules: [
    {
      match: { key: "x-brand", ...TEST_SCOPE },
      patch: [{ op: "set-value", qualify: "Telo." }],
    },
  ],
};

const app = (body: string) =>
  ["kind: Telo.Application", "metadata:", "  name: app", body].join("\n") + "\n";

describe("migration driver — tree rewrite", () => {
  it("rewrites the legacy spelling and reports the author's path", () => {
    const text = app(["schema:", "  properties:", "    out:", "      x-old-flag: true"].join("\n"));
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, {
      migrate: true,
      migrations: [renameEntry],
    });

    const schema = (file.manifests[0] as any).schema.properties.out;
    expect(schema).toEqual({ "x-new-type": "Telo.Stream" });

    expect(file.migrations.rewrites).toHaveLength(1);
    const rewrite = file.migrations.rewrites[0]!;
    expect(rewrite.legacyPath).toBe("schema.properties.out.x-old-flag");
    expect(rewrite.migratedPath).toBe("schema.properties.out.x-new-type");
    expect(rewrite.entryId).toBe("test-rename");

    const diagnostic = file.migrations.diagnostics[0]!;
    expect(diagnostic.code).toBe("TEST_DEPRECATED");
    expect((diagnostic.data as any).path).toBe("schema.properties.out.x-old-flag");
    expect(diagnostic.message).toContain("`x-old-flag: true` is now written `x-new-type: Telo.Stream`.");
    expect(diagnostic.message).toContain("The old key was unified into the new one.");
  });

  it("leaves the tree untouched when the load does not opt in", () => {
    const text = app(["schema:", "  x-old-flag: true"].join("\n"));
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, {
      migrations: [renameEntry],
    });
    expect((file.manifests[0] as any).schema).toEqual({ "x-old-flag": true });
    expect(file.migrations.rewrites).toHaveLength(0);
  });

  it("is idempotent — a second pass matches nothing", () => {
    const text = app(["schema:", "  x-old-flag: true"].join("\n"));
    const once = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, {
      migrate: true,
      migrations: [renameEntry],
    });
    expect(once.migrations.rewrites).toHaveLength(1);

    // Re-running over the already-migrated tree finds nothing, because a rule
    // matches only the legacy spelling.
    const twice = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: once.manifests,
      entries: [renameEntry],
    });
    expect(twice).toBeNull();
  });

  it("refuses a rename whose destination is occupied and leaves the node alone", () => {
    const text = app(["schema:", "  x-old-flag: true", "  x-new-type: Telo.Bytes"].join("\n"));
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, {
      migrate: true,
      migrations: [renameEntry],
    });
    expect((file.manifests[0] as any).schema).toEqual({
      "x-old-flag": true,
      "x-new-type": "Telo.Bytes",
    });
    expect(file.migrations.rewrites).toHaveLength(0);
  });

  it("keeps the renamed key in its original position", () => {
    const text = app(["schema:", "  a: 1", "  x-old-flag: true", "  z: 2"].join("\n"));
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, {
      migrate: true,
      migrations: [renameEntry],
    });
    expect(Object.keys((file.manifests[0] as any).schema)).toEqual(["a", "x-new-type", "z"]);
  });

  it("refuses a match under an array a sibling patch resized", () => {
    // A frozen match reaches through a sequence by INDEX, and an index is not
    // an identity: after the insert every element shifted, so `targets[1].label`
    // now names the element that used to be `targets[0]`. Rewriting it would
    // edit the wrong node silently, so both matches are refused.
    const inserter: MigrationEntry = {
      ...qualifyEntry,
      id: "test-insert-first",
      rules: [
        { match: { key: "targets", ...TEST_SCOPE }, patch: [{ op: "insert-item", value: "inserted", at: 0 }] },
      ],
    };
    const indexed: MigrationEntry = {
      ...qualifyEntry,
      id: "test-indexed",
      rules: [{ match: { key: "label", ...TEST_SCOPE }, patch: [{ op: "set-value", value: "REWRITTEN" }] }],
    };
    const text = app(["targets:", "  - label: a", "  - label: b"].join("\n"));
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, {
      migrate: true,
      migrations: [inserter, indexed],
    });
    expect((file.manifests[0] as any).targets).toEqual([
      "inserted",
      { label: "a" },
      { label: "b" },
    ]);
    expect(file.migrations.rewrites.map((r) => r.entryId)).toEqual(["test-insert-first"]);
  });

  it("freezes the match set, so no rule sees another rule's output", () => {
    // `renameEntry` produces `x-new-type`; a second entry matching that key
    // must not fire on the value the first one wrote.
    const producedKey: MigrationEntry = {
      ...qualifyEntry,
      id: "test-follow-on",
      rules: [{ match: { key: "x-new-type", ...TEST_SCOPE }, patch: [{ op: "set-value", value: "SEEN" }] }],
    };
    const text = app(["schema:", "  x-old-flag: true"].join("\n"));
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, {
      migrate: true,
      migrations: [renameEntry, producedKey],
    });
    expect((file.manifests[0] as any).schema).toEqual({ "x-new-type": "Telo.Stream" });
  });
});

describe("containment", () => {
  it("does not reach a key of the same name inside a nested resource's config", () => {
    // `under` is anchored at the document root. A `Telo.Definition`'s template
    // body carries other kinds' configuration, and any of it may hold a mapping
    // spelled like the region a rule names over data that merely LOOKS like a
    // schema. Matching "some segment of the path" would delete from it silently
    // — the exact corruption positive containment exists to prevent.
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-anchored",
      rules: [
        {
          match: { key: "type", inKind: ["Telo.Definition"], under: ["schema"], value: "string" },
          patch: [{ op: "remove-entry" }],
        },
      ],
    };
    const text = [
      "kind: Telo.Definition",
      "metadata:",
      "  name: Thing",
      "extends: Telo.Operation",
      "schema:",
      "  properties:",
      "    reached:",
      "      type: string",
      "resources:",
      "  - kind: Assert.Equals",
      "    metadata:",
      "      name: inner",
      "    expected:",
      "      schema:",
      "        type: string",
      "",
    ].join("\n");
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, {
      migrate: true,
      migrations: [entry],
    });
    expect(file.migrations.rewrites.map((r) => r.legacyPath)).toEqual([
      "schema.properties.reached.type",
    ]);
    // The author's data, untouched.
    expect((file.manifests[0] as any).resources[0].expected.schema).toEqual({ type: "string" });
  });

  it("does not walk a document no rule targets", () => {
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-kind-gate",
      rules: [
        {
          match: { key: "x-brand", inKind: ["Telo.Definition"], under: ["schema"] },
          patch: [{ op: "set-value", qualify: "Telo." }],
        },
      ],
    };
    const file = parseLoadedFile(
      "/ws/telo.yaml",
      "/ws/telo.yaml",
      app(["schema:", "  x-brand: TcpPort"].join("\n")),
      { migrate: true, migrations: [entry] },
    );
    expect(file.migrations.rewrites).toHaveLength(0);
    expect((file.manifests[0] as any).schema["x-brand"]).toBe("TcpPort");
  });
});

describe("quick fix derivation", () => {
  it("derives a fix from a lone set-value", () => {
    const text = app(["schema:", "  x-brand: TcpPort"].join("\n"));
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, {
      migrate: true,
      migrations: [qualifyEntry],
    });
    expect((file.manifests[0] as any).schema).toEqual({ "x-brand": "Telo.TcpPort" });
    const diagnostic = file.migrations.diagnostics[0]!;
    expect((diagnostic.data as any).fix).toEqual({ replacement: "Telo.TcpPort" });
    expect(diagnostic.message).toContain("Run `telo migrate` to apply it.");
  });

  it("refuses a qualify whose value is already current", () => {
    const text = app(["schema:", "  x-brand: Telo.TcpPort"].join("\n"));
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, {
      migrate: true,
      migrations: [qualifyEntry],
    });
    expect(file.migrations.rewrites).toHaveLength(0);
    expect(file.migrations.diagnostics).toHaveLength(0);
  });

  it("refuses a literal set-value whose value is already current", () => {
    // Same refusal as `qualify`'s: a rule should match only the legacy
    // spelling, so writing the value already there means the matcher was too
    // wide — and reporting it would read `x-brand: Telo.Stream is now written
    // x-brand: Telo.Stream`.
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-noop",
      rules: [
        {
          match: { key: "x-brand", ...TEST_SCOPE, valueOneOf: ["Stream", "Telo.Stream"] },
          patch: [{ op: "set-value", value: "Telo.Stream" }],
        },
      ],
    };
    const already = parseLoadedFile(
      "/ws/telo.yaml",
      "/ws/telo.yaml",
      app(["schema:", "  x-brand: Telo.Stream"].join("\n")),
      { migrate: true, migrations: [entry] },
    );
    expect(already.migrations.rewrites).toHaveLength(0);

    const legacy = parseLoadedFile(
      "/ws/telo.yaml",
      "/ws/telo.yaml",
      app(["schema:", "  x-brand: Stream"].join("\n")),
      { migrate: true, migrations: [entry] },
    );
    expect(legacy.migrations.rewrites).toHaveLength(1);
  });

  it("offers no fix for a patch containing a rename, and says why", () => {
    const text = app(["schema:", "  x-old-flag: true"].join("\n"));
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, {
      migrate: true,
      migrations: [renameEntry],
    });
    const diagnostic = file.migrations.diagnostics[0]!;
    expect((diagnostic.data as any).fix).toBeUndefined();
    expect(diagnostic.message).toContain("no quick fix (renames a key) — run `telo migrate`");
  });
});

describe("operation vocabulary", () => {
  const run = (body: string, entry: MigrationEntry) =>
    parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", app(body), {
      migrate: true,
      migrations: [entry],
    });

  it("set-tag puts a scalar behind a templating tag", () => {
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-tag",
      rules: [{ match: { key: "value", ...TEST_SCOPE }, patch: [{ op: "set-tag", tag: "cel" }] }],
    };
    const file = run(["value: variables.port"].join("\n"), entry);
    const tagged = (file.manifests[0] as any).value;
    expect(isTaggedSentinel(tagged)).toBe(true);
    expect(tagged.engine).toBe("cel");
    expect(tagged.source).toBe("variables.port");
  });

  it("insert-item appends to a sequence", () => {
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-insert",
      rules: [{ match: { key: "targets", ...TEST_SCOPE }, patch: [{ op: "insert-item", value: "extra" }] }],
    };
    const file = run(["targets:", "  - main"].join("\n"), entry);
    expect((file.manifests[0] as any).targets).toEqual(["main", "extra"]);
  });

  it("remove-entry drops a mapping entry", () => {
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-remove",
      rules: [{ match: { key: "legacy", ...TEST_SCOPE }, patch: [{ op: "remove-entry" }] }],
    };
    const file = run(["legacy: gone", "kept: yes"].join("\n"), entry);
    expect((file.manifests[0] as any).legacy).toBeUndefined();
    expect((file.manifests[0] as any).kept).toBe("yes");
    expect(file.migrations.diagnostics[0]!.message).toContain("`legacy` is no longer used.");
  });

  it("refuses an operation whose target has the wrong shape", () => {
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-shape",
      rules: [{ match: { key: "targets", ...TEST_SCOPE }, patch: [{ op: "insert-item", value: "extra" }] }],
    };
    const file = run(["targets: main"].join("\n"), entry);
    expect((file.manifests[0] as any).targets).toBe("main");
    expect(file.migrations.rewrites).toHaveLength(0);
  });
});

describe("migrateFileText — the file repair", () => {
  it("keeps every expansion tag and a splice byte for byte beside a rewrite", () => {
    const tagged = [
      "---",
      "kind: Telo.Definition",
      "metadata:",
      "  name: Jobs",
      "resources:",
      "  - !for-each",
      "    metadata:",
      "      name: crons",
      "    in: !cel \"self.jobs\"",
      "    emit:",
      "      kind: Scheduler.Cron",
      "  - kind: Http.Api",
      "    metadata:",
      "      name: api",
      "    routes:",
      "      - !if { if: !cel \"self.admin\", then: { path: /admin } }",
      "      - !switch",
      "        switch: !cel \"self.mode\"",
      "        cases:",
      "          a:",
      "            path: /a",
      "    columns:",
      "      id: integer",
      "      ...: !for-each",
      "        in: !cel \"self.fields\"",
      "        key: !cel \"each.key\"",
      "        emit: text",
      "    store: !ref \"stores[each.key]\"",
      "",
    ].join("\n");
    const text = [
      "kind: Telo.Application",
      "metadata:",
      "  name: app",
      "schema:",
      "  out:",
      "    x-old-flag: true",
      tagged,
    ].join("\n");
    const documents = parseAllDocuments(text, { customTags: defaultCustomTags() });
    const parsed = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text);
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents,
      manifests: parsed.manifests,
      entries: [renameEntry],
    });
    expect(migrated!.text).toBe(text.replace("x-old-flag: true", "x-new-type: Telo.Stream"));
  });

  it("edits only the matched bytes, preserving comments and quote style", () => {
    const text = [
      "kind: Telo.Application",
      "metadata:",
      "  name: app",
      "schema:",
      "  # keep me",
      "  out:",
      "    x-old-flag: true   # trailing",
      "  note: |",
      "    a block scalar",
      "    stays folded",
      "",
    ].join("\n");
    const documents = parseAllDocuments(text, { customTags: defaultCustomTags() });
    const parsed = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text);

    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents,
      manifests: parsed.manifests,
      entries: [renameEntry],
    });

    expect(migrated).not.toBeNull();
    expect(migrated!.text).toContain("x-new-type: Telo.Stream   # trailing");
    expect(migrated!.text).toContain("  # keep me");
    expect(migrated!.text).toContain("  note: |\n    a block scalar\n    stays folded\n");
    expect(migrated!.rewrites).toHaveLength(1);
  });

  it("keeps the author's quote style when replacing a value", () => {
    const text = ["kind: Telo.Application", "metadata:", "  name: app", "x-brand: 'TcpPort'"].join(
      "\n",
    );
    const documents = parseAllDocuments(text, { customTags: defaultCustomTags() });
    const parsed = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text);
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents,
      manifests: parsed.manifests,
      entries: [qualifyEntry],
    });
    expect(migrated!.text).toContain("x-brand: 'Telo.TcpPort'");
  });

  it("returns null when nothing matched", () => {
    const text = ["kind: Telo.Application", "metadata:", "  name: app", "other: 1"].join("\n");
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text).manifests,
      entries: [renameEntry],
    });
    expect(migrated).toBeNull();
  });

  it("writes a tag in front of the value the same patch produced", () => {
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-tag-then-value",
      rules: [
        {
          match: { key: "value", ...TEST_SCOPE },
          patch: [
            { op: "set-value", value: "variables.port + 1" },
            { op: "set-tag", tag: "cel" },
          ],
        },
      ],
    };
    const text = ["kind: Telo.Application", "metadata:", "  name: app", "value: old"].join("\n");
    const documents = parseAllDocuments(text, { customTags: defaultCustomTags() });
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents,
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text).manifests,
      entries: [entry],
    });
    // Quoting follows the author's original style, so a plain scalar stays
    // plain — `renderScalar` promotes only what could not survive unquoted.
    expect(migrated!.text).toContain("value: !cel variables.port + 1");
  });

  it("removes an entry's whole line", () => {
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-remove-text",
      rules: [{ match: { key: "legacy", ...TEST_SCOPE }, patch: [{ op: "remove-entry" }] }],
    };
    const text = [
      "kind: Telo.Application",
      "metadata:",
      "  name: app",
      "legacy: gone",
      "kept: yes",
      "",
    ].join("\n");
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text).manifests,
      entries: [entry],
    });
    expect(migrated!.text).not.toContain("legacy");
    expect(migrated!.text).toContain("kept: yes");
  });

  it("inserts a sequence item at the list's indentation", () => {
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-insert-text",
      rules: [{ match: { key: "targets", ...TEST_SCOPE }, patch: [{ op: "insert-item", value: "extra" }] }],
    };
    const text = [
      "kind: Telo.Application",
      "metadata:",
      "  name: app",
      "targets:",
      "  - main",
      "",
    ].join("\n");
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text).manifests,
      entries: [entry],
    });
    expect(migrated!.text).toContain("targets:\n  - main\n  - extra\n");
  });

  it("removes a mapping entry that opens a sequence item", () => {
    // The dominant real-world shape of the only shipped entry: a legacy ref
    // slot is almost always an `anyOf` branch, written `- type: string` with
    // the annotation beneath. Deleting the line would take the `- ` with it and
    // fold the branch into its predecessor, so the following key slides onto
    // the dash instead. Refusing would have made the diagnostic's own advice
    // dead for the case it is most often given in.
    const text = [
      "kind: Telo.Application",
      "metadata:",
      "  name: app",
      "schema:",
      "  anyOf:",
      "    - legacy: gone",
      "      x-telo-ref: 'telo#Runnable'",
      "    - legacy: gone",
      "      x-telo-ref: 'telo#Service'",
      "",
    ].join("\n");
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-remove-branch",
      rules: [{ match: { key: "legacy", ...TEST_SCOPE }, patch: [{ op: "remove-entry" }] }],
    };
    const parsed = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text);
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parsed.manifests,
      entries: [entry],
    });
    expect(migrated!.unwritable).toEqual([]);
    expect(migrated!.text).toBe(
      [
        "kind: Telo.Application",
        "metadata:",
        "  name: app",
        "schema:",
        "  anyOf:",
        "    - x-telo-ref: 'telo#Runnable'",
        "    - x-telo-ref: 'telo#Service'",
        "",
      ].join("\n"),
    );
    // …and the repaired file reparses to the tree the in-memory rewrite produced.
    expect(
      (parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", migrated!.text).manifests[0] as any).schema,
    ).toEqual({
      anyOf: [{ "x-telo-ref": "telo#Runnable" }, { "x-telo-ref": "telo#Service" }],
    });
  });

  it("refuses to remove the sole entry of a sequence item", () => {
    // Nothing to promote onto the dash — `- ` with no value is not the mapping
    // the author had, so this stays a hand edit.
    const text = [
      "kind: Telo.Application",
      "metadata:",
      "  name: app",
      "schema:",
      "  anyOf:",
      "    - legacy: gone",
      "",
    ].join("\n");
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-remove-sole",
      rules: [{ match: { key: "legacy", ...TEST_SCOPE }, patch: [{ op: "remove-entry" }] }],
    };
    const parsed = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text);
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parsed.manifests,
      entries: [entry],
    });
    expect(migrated!.rewrites).toEqual([]);
    expect(migrated!.unwritable).toHaveLength(1);
  });

  it("refuses when a comment sits between the entry and its successor", () => {
    // The splice would swallow it, and destroying an author's comment is not a
    // repair.
    const text = [
      "kind: Telo.Application",
      "metadata:",
      "  name: app",
      "schema:",
      "  anyOf:",
      "    - legacy: gone",
      "      # why this branch exists",
      "      x-telo-ref: 'telo#Runnable'",
      "",
    ].join("\n");
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-remove-comment",
      rules: [{ match: { key: "legacy", ...TEST_SCOPE }, patch: [{ op: "remove-entry" }] }],
    };
    const parsed = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text);
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parsed.manifests,
      entries: [entry],
    });
    expect(migrated!.unwritable).toHaveLength(1);
    expect(migrated!.text).toContain("# why this branch exists");
  });

  it("reports a rewrite the text cannot express instead of silently skipping it", () => {
    // A flow-style sequence has no item line to extend, so the insert is
    // refused rather than written into a shape it would corrupt — and REPORTED,
    // because the diagnostic that sends an author here says to run this.
    const entry: MigrationEntry = {
      ...qualifyEntry,
      id: "test-flow-refusal",
      rules: [{ match: { key: "targets", ...TEST_SCOPE }, patch: [{ op: "insert-item", value: "extra" }] }],
    };
    const text = ["kind: Telo.Application", "metadata:", "  name: app", "targets: [main]"].join(
      "\n",
    );
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text).manifests,
      entries: [entry],
    });
    expect(migrated!.text).toBe(text);
    expect(migrated!.rewrites).toHaveLength(0);
    expect(migrated!.unwritable).toHaveLength(1);
    expect(migrated!.unwritable[0]!.legacyPath).toBe("targets");
  });

  it("edits every document of a multi-document file", () => {
    const text = [
      "kind: Telo.Application",
      "metadata:",
      "  name: app",
      "---",
      "kind: Telo.Definition",
      "metadata:",
      "  name: Thing",
      "schema:",
      "  x-old-flag: true",
      "",
    ].join("\n");
    const documents = parseAllDocuments(text, { customTags: defaultCustomTags() });
    const parsed = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text);
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents,
      manifests: parsed.manifests,
      entries: [renameEntry],
    });
    expect(migrated!.text).toContain("  x-new-type: Telo.Stream");
    expect(migrated!.text).toContain("kind: Telo.Application");
  });
});

describe("path provenance", () => {
  it("remaps a downstream diagnostic back onto the author's path", async () => {
    const files = {
      "/ws/telo.yaml": app(["schema:", "  properties:", "    out:", "      x-old-flag: true"].join("\n")),
    };
    const loader = new Loader([inMemorySource(files)], { migrations: [renameEntry] });
    const graph = await loader.loadGraph("/ws/telo.yaml", {
      desugarImports: true,
      migrate: true,
    });

    const downstream = {
      message: "something about the migrated node",
      data: {
        resource: { kind: "Telo.Application", name: "app" },
        path: "schema.properties.out.x-new-type",
      },
    };
    const [remapped] = remapMigratedPaths(graph, [downstream]);
    expect((remapped!.data as any).path).toBe("schema.properties.out.x-old-flag");
  });

  it("remaps a diagnostic that names only its file", async () => {
    // A diagnostic carries at most two routing facts and routinely only one:
    // plenty of analyzer diagnostics carry `filePath` and `path` with no
    // `resource`, and a rewrite in a document with no `metadata.name` (every
    // `Telo.Import`) has no identity to be indexed under. Routing by identity
    // alone left both simply unreachable.
    const files = {
      "/ws/telo.yaml": app(["schema:", "  properties:", "    out:", "      x-old-flag: true"].join("\n")),
    };
    const loader = new Loader([inMemorySource(files)], { migrations: [renameEntry] });
    const graph = await loader.loadGraph("/ws/telo.yaml", {
      desugarImports: true,
      migrate: true,
    });

    const [remapped] = remapMigratedPaths(graph, [
      {
        message: "a module-level finding",
        data: { filePath: "/ws/telo.yaml", path: "schema.properties.out.x-new-type" },
      },
    ]);
    expect((remapped!.data as any).path).toBe("schema.properties.out.x-old-flag");
  });

  it("leaves a path alone when it names neither a file nor a resource", async () => {
    const files = {
      "/ws/telo.yaml": app(["schema:", "  properties:", "    out:", "      x-old-flag: true"].join("\n")),
    };
    const loader = new Loader([inMemorySource(files)], { migrations: [renameEntry] });
    const graph = await loader.loadGraph("/ws/telo.yaml", {
      desugarImports: true,
      migrate: true,
    });

    const [remapped] = remapMigratedPaths(graph, [
      { message: "unrouted", data: { path: "schema.properties.out.x-new-type" } },
    ]);
    expect((remapped!.data as any).path).toBe("schema.properties.out.x-new-type");
  });

  it("keys a record to its own file, so two modules sharing a name do not cross", async () => {
    // Resource names are module-scoped, so `Telo.Definition/Store` in two
    // libraries is ordinary. A record from one must never remap the other's
    // diagnostic.
    const definition = (body: string) =>
      ["kind: Telo.Definition", "metadata:", "  name: Store", body].join("\n") + "\n";
    const files = {
      "/ws/telo.yaml": [
        "kind: Telo.Application",
        "metadata:",
        "  name: app",
        "imports:",
        "  A: ./a",
        "  B: ./b",
        "",
      ].join("\n"),
      "/ws/a/telo.yaml":
        ["kind: Telo.Library", "metadata:", "  name: a", ""].join("\n") +
        "---\n" +
        definition(["schema:", "  properties:", "    out:", "      x-old-flag: true"].join("\n")),
      "/ws/b/telo.yaml":
        ["kind: Telo.Library", "metadata:", "  name: b", ""].join("\n") +
        "---\n" +
        definition(["schema:", "  properties:", "    other: {}"].join("\n")),
    };
    const loader = new Loader([inMemorySource(files)], { migrations: [renameEntry] });
    const graph = await loader.loadGraph("/ws/telo.yaml", {
      desugarImports: true,
      migrate: true,
    });

    // A diagnostic on library B's `Store`, at a path that only library A's
    // record covers. B's file declares no such rewrite, so nothing is remapped.
    const [remapped] = remapMigratedPaths(graph, [
      {
        message: "unrelated",
        data: {
          resource: { kind: "Telo.Definition", name: "Store" },
          filePath: "/ws/b/telo.yaml",
          path: "schema.properties.out.x-new-type",
        },
      },
    ]);
    expect((remapped!.data as any).path).toBe("schema.properties.out.x-new-type");
  });
});

describe("the core entry set", () => {
  const definition = (schema: string) =>
    [
      "kind: Telo.Definition",
      "metadata:",
      "  name: Thing",
      "extends: Telo.Operation",
      "schema:",
      "  type: object",
      "  properties:",
      schema,
    ].join("\n") + "\n";

  it("loads every entry file, bound to its selector", () => {
    // The set is data — one file per entry under `analyzer/migrations/` — so
    // this asserts the files parse and bind, not that any particular entry is
    // present beyond the one below.
    expect(CORE_MIGRATIONS.length).toBeGreaterThan(0);
    for (const entry of CORE_MIGRATIONS) {
      expect(entry.id).toBeTruthy();
      expect(entry.code).toBeTruthy();
      expect(entry.reason.length).toBeGreaterThan(0);
      expect(entry.rules.length).toBeGreaterThan(0);
    }
    expect(CORE_MIGRATIONS.map((e) => e.id)).toContain("ref-slot-scalar-type");
  });

  it("drops the stale scalar type a reference slot used to pin", () => {
    const text = definition(
      ["    handler:", "      type: string", "      x-telo-ref: Telo.Operation"].join("\n"),
    );
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true });

    expect((file.manifests[0] as any).schema.properties.handler).toEqual({
      "x-telo-ref": "Telo.Operation",
    });
    const diagnostic = file.migrations.diagnostics[0]!;
    expect(diagnostic.code).toBe("X_TELO_REF_SCALAR_TYPE");
    expect((diagnostic.data as any).path).toBe("schema.properties.handler.type");
    expect(diagnostic.message).toContain("no quick fix (removes an entry)");
  });

  it("reaches a ref slot at any schema depth, in either annotation shape", () => {
    const text = definition(
      [
        "    steps:",
        "      type: array",
        "      items:",
        "        type: object",
        "        properties:",
        "          invoke:",
        "            type: string",
        "            x-telo-ref:",
        "              kind: Telo.Executable",
        "              use: call",
      ].join("\n"),
    );
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true });
    expect(
      (file.manifests[0] as any).schema.properties.steps.items.properties.invoke.type,
    ).toBeUndefined();
    expect(file.migrations.rewrites[0]!.legacyPath).toBe(
      "schema.properties.steps.items.properties.invoke.type",
    );
  });

  it("leaves a slot whose type is not one of the legacy scalars", () => {
    // `object` was never the plain-string encoding, so it is a deliberate
    // constraint and not this entry's business.
    const text = definition(
      ["    handler:", "      type: object", "      x-telo-ref: Telo.Operation"].join("\n"),
    );
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true });
    expect(file.migrations.rewrites).toHaveLength(0);
  });

  it("never descends into a data-bearing keyword", () => {
    // A `default:` can hold a value that merely looks like a schema. Rewriting
    // inside one would edit the author's DATA, not their schema.
    const text = definition(
      [
        "    config:",
        "      type: object",
        "      default:",
        "        type: string",
        "        x-telo-ref: Telo.Operation",
      ].join("\n"),
    );
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true });
    expect(file.migrations.rewrites).toHaveLength(0);
    expect((file.manifests[0] as any).schema.properties.config.default).toEqual({
      type: "string",
      "x-telo-ref": "Telo.Operation",
    });
  });

  it("is the ONLY thing that drops the stale type — so forgetting `migrate` fails loudly", () => {
    // The rewrite used to be duplicated in `normalizeRefSlots`, which ran at
    // every schema-compile site regardless of `LoadOptions.migrate`. That made
    // this entry structurally unable to prove the mechanism it exists to prove:
    // a consumer that forgot the flag behaved identically apart from the
    // missing warning. With the duplicate gone, an unmigrated slot keeps the
    // scalar `type` and the ordinary validator rejects the reference object
    // that reaches it.
    const text = definition(
      ["    handler:", "      type: string", "      x-telo-ref: Telo.Operation"].join("\n"),
    );
    const raw = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text);
    expect((raw.manifests[0] as any).schema.properties.handler.type).toBe("string");

    const slot = (raw.manifests[0] as any).schema.properties.handler;
    const issues = finishedIssues(validateAgainstSchema({ kind: "Telo.Operation", name: "h" }, slot));
    expect(issues.length).toBeGreaterThan(0);

    // …and with the migration, the same value validates.
    const migrated = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true });
    const migratedSlot = (migrated.manifests[0] as any).schema.properties.handler;
    expect(finishedIssues(validateAgainstSchema({ kind: "Telo.Operation", name: "h" }, migratedSlot))).toEqual([]);
  });

  it("is idempotent — the migrated spelling matches nothing", () => {
    const text = definition(["    handler:", "      x-telo-ref: Telo.Operation"].join("\n"));
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true });
    expect(file.migrations.rewrites).toHaveLength(0);
  });
});

describe("ref-slot-admits-task", () => {
  const document = (lines: string[]) =>
    ["kind: Telo.Abstract", "metadata:", "  name: Holder", "schema:", "  type: object", "  properties:", ...lines].join("\n") + "\n";

  it("reads a task-admitting slot that passes arguments or reads an answer as an operation slot", () => {
    const text = document([
      "    passed: { x-telo-ref: { kind: Telo.Executable, use: call, passes: { at: inputs } } }",
      "    rest: { x-telo-ref: { kind: Telo.Executable, use: call, restInputs: data } }",
      "    given: { x-telo-ref: { kind: Telo.Executable, use: call, inputType: { type: object }, outputType: { type: object } } }",
      "    read: { x-telo-ref: { kind: Telo.Executable, use: call, outputType: { type: object } } }",
      "    piped: { x-telo-ref: { kind: Telo.Executable, use: call, outputTo: { slot: /read, member: value } } }",
    ]);
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true });
    const slots = (file.manifests[0] as any).schema.properties;

    const names = ["passed", "rest", "given", "read", "piped"];
    expect(names.map((name) => slots[name]["x-telo-ref"].kind)).toEqual(names.map(() => "Telo.Operation"));
    expect(file.migrations.diagnostics.map((d) => [d.code, d.severity, (d.data as any).path])).toEqual(
      names.map((name) => ["X_TELO_REF_ADMITS_TASK", DiagnosticSeverity.Warning, `schema.properties.${name}.x-telo-ref.kind`]),
    );
    // A slot two rules match is one edit of the file, nothing left unwritten.
    const written = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text),
      manifests: parseAllDocuments(text).map((d) => d.toJSON()),
    })!;
    expect(written.text).toBe(text.replaceAll("Telo.Executable", "Telo.Operation"));
    expect(written.unwritable).toEqual([]);
  });

  it("leaves a slot that declares neither, a list of kinds, and data", () => {
    const text = document([
      "    plain: { x-telo-ref: { kind: Telo.Executable, use: call, inputs: /inputs } }",
      "    listed: { x-telo-ref: { kind: [Telo.Executable], use: call, inputType: { type: object } } }",
      "    config:",
      "      type: object",
      "      default: { kind: Telo.Executable, inputType: {} }",
      "      examples: [{ kind: Telo.Executable, outputType: {} }]",
      "      enum: [{ kind: Telo.Executable, passes: {} }]",
      "      const: { kind: Telo.Executable, outputTo: {} }",
    ]);
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true });
    expect(file.migrations.rewrites).toEqual([]);
  });
});

describe("capability-removed and builtin-roles-renamed", () => {
  const kindDoc = (lines: string[]) =>
    ["kind: Telo.Definition", "metadata:", "  name: Legacy", ...lines].join("\n") + "\n";
  const findings = (text: string) =>
    parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true }).migrations.diagnostics.map((d) => [
      d.code,
      d.severity,
      (d.data as any).path,
    ]);

  it("renames capability: to extends: where no extends: is written", () => {
    const text = kindDoc(["capability: Telo.Service", "schema:", "  type: object"]);
    const doc = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true }).manifests[0] as any;
    expect(doc.extends).toBe("Telo.Service");
    expect(doc.capability).toBeUndefined();
    expect(findings(text)).toEqual([["CAPABILITY_REMOVED", DiagnosticSeverity.Warning, "capability"]]);
  });

  it("deletes capability: beside an extends:, which it could only restate", () => {
    const text = kindDoc(["capability: Telo.Service", "extends: Self.Base"]);
    const doc = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true }).manifests[0] as any;
    expect(doc.extends).toBe("Self.Base");
    expect(doc.capability).toBeUndefined();
    expect(findings(text)).toEqual([["CAPABILITY_REMOVED", DiagnosticSeverity.Warning, "capability"]]);
  });

  it("renames a removed role wherever a kind is named, after moving capability:", () => {
    const text = kindDoc([
      "capability: Telo.Invocable",
      "schema:",
      "  type: object",
      "  properties:",
      "    task: { x-telo-ref: { kind: Telo.Runnable, use: call } }",
    ]);
    const doc = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true }).manifests[0] as any;
    expect(doc.extends).toBe("Telo.Operation");
    expect(doc.schema.properties.task["x-telo-ref"].kind).toBe("Telo.Task");
    expect(findings(text)).toEqual([
      ["ROLE_RENAMED", DiagnosticSeverity.Warning, "capability"],
      ["ROLE_RENAMED", DiagnosticSeverity.Warning, "schema.properties.task.x-telo-ref.kind"],
      ["CAPABILITY_REMOVED", DiagnosticSeverity.Warning, "capability"],
    ]);
  });

  it("renames a removed role in a library's resources: and needs: entries", () => {
    const text = [
      "kind: Telo.Library",
      "metadata: { name: Lib }",
      "resources:",
      "  job: { kind: Telo.Runnable }",
    ].join("\n") + "\n";
    const doc = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true }).manifests[0] as any;
    expect(doc.resources.job.kind).toBe("Telo.Task");
    expect(findings(text)).toEqual([["ROLE_RENAMED", DiagnosticSeverity.Warning, "resources.job.kind"]]);
  });

  it("renames a removed role written in the deprecated identity form", () => {
    const text = kindDoc([
      "extends: Telo.Operation",
      "schema:",
      "  type: object",
      "  properties:",
      '    call: { x-telo-ref: "telo#Invocable" }',
      '    boot: { x-telo-ref: "telo#Runnable" }',
    ]);
    const doc = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true }).manifests[0] as any;
    expect(doc.schema.properties.call["x-telo-ref"]).toBe("Telo.Operation");
    expect(doc.schema.properties.boot["x-telo-ref"]).toBe("Telo.Task");
  });

  it("leaves a value that only resembles a removed role alone", () => {
    const text = kindDoc(["extends: Telo.Invokable", "description: Telo.Invocable"]);
    expect(findings(text)).toEqual([]);
  });

  it("leaves an annotation-shaped value outside every schema region alone", () => {
    const text = [
      "kind: Telo.Value",
      "metadata: { name: legacy }",
      "value:",
      "  legacySchema:",
      "    properties:",
      "      handler: { x-telo-ref: { kind: Telo.Invocable } }",
    ].join("\n") + "\n";
    const doc = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true }).manifests[0] as any;
    expect(doc.value.legacySchema.properties.handler["x-telo-ref"].kind).toBe("Telo.Invocable");
    expect(findings(text)).toEqual([]);
  });

  it("rewrites both in the file", () => {
    const text = kindDoc(["capability: Telo.Invocable  # legacy", "schema:", "  type: object"]);
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text).manifests,
    });
    expect(migrated!.text).toBe(kindDoc(["extends: Telo.Operation  # legacy", "schema:", "  type: object"]));
  });
});

describe("element-from-item-relative-pointer", () => {
  const binding = (value: string, under = "x-telo-context") =>
    [
      "kind: Telo.Definition",
      "metadata:",
      "  name: Lists",
      "extends: Telo.Provider",
      "schema:",
      "  type: object",
      "  properties:",
      "    lists:",
      "      type: array",
      "      items:",
      "        type: object",
      "        properties:",
      "          rows: { x-telo-eval: accessor }",
      "          columns:",
      `            ${under}:`,
      "              type: object",
      "              properties:",
      `                row: { x-telo-context-element-from-item: ${value} }`,
    ].join("\n") + "\n";
  const rowOf = (text: string) =>
    (parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true }).manifests[0] as any).schema
      .properties.lists.items.properties.columns;

  it("rewrites a bare field name to the pointer naming that field of the holder, reported once", () => {
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", binding('"rows"'), { migrate: true });
    const columns = (file.manifests[0] as any).schema.properties.lists.items.properties.columns;
    expect(columns["x-telo-context"].properties.row["x-telo-context-element-from-item"]).toBe("0/rows");
    expect(file.migrations.diagnostics.map((d) => [d.code, d.severity, (d.data as any).path])).toEqual([
      [
        "DEPRECATED_ELEMENT_FROM_ITEM_FIELD",
        DiagnosticSeverity.Warning,
        "schema.properties.lists.items.properties.columns.x-telo-context.properties.row.x-telo-context-element-from-item",
      ],
    ]);
  });

  it("leaves a pointer, and anything that is not a bare name, alone", () => {
    for (const value of ['"0/rows"', '"2/rows"', '"a/b"', '"a~1"', '""']) {
      const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", binding(value), { migrate: true });
      expect(file.migrations.rewrites).toHaveLength(0);
    }
  });

  it("never rewrites under a data-bearing keyword", () => {
    for (const keyword of ["default", "const", "enum", "examples"]) {
      expect(rowOf(binding('"rows"', keyword))[keyword].properties.row["x-telo-context-element-from-item"]).toBe("rows");
    }
  });

  it("keeps the author's quote style in the file, and is idempotent", () => {
    const text = binding("'rows'");
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text).manifests,
    });
    expect(migrated!.text).toBe(binding("'0/rows'"));
    const again = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", migrated!.text, { migrate: true });
    expect(again.migrations.rewrites).toHaveLength(0);
  });
});

describe("nullable-when-matches", () => {
  const binding = (rule: string[]) =>
    [
      "kind: Telo.Definition",
      "metadata: { name: Server }",
      "extends: Telo.Provider",
      "schema:",
      "  type: object",
      "  properties:",
      "    anonymous: { type: string, enum: [allow, deny] }",
      "    action:",
      "      x-telo-eval: runtime",
      "      x-telo-context:",
      "        type: object",
      "        properties:",
      "          principal:",
      "            type: object",
      ...rule.map((line) => `            ${line}`),
    ].join("\n") + "\n";
  const repaired = (text: string) =>
    migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text).manifests,
    })!;
  const ruleOf = (text: string) =>
    (parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true }).manifests[0] as any).schema.properties.action[
      "x-telo-context"
    ].properties.principal["x-telo-context-nullable-when"];
  const path = "schema.properties.action.x-telo-context.properties.principal.x-telo-context-nullable-when";

  it("moves an equals list under matches' enum, in place, reported once", () => {
    const text = binding(['x-telo-context-nullable-when: { at: "0/anonymous", equals: [allow], absent: true }']);
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true });
    const rule = (file.manifests[0] as any).schema.properties.action["x-telo-context"].properties.principal["x-telo-context-nullable-when"];
    expect(Object.entries(rule)).toEqual([
      ["at", "0/anonymous"],
      ["matches", { enum: ["allow"] }],
      ["absent", true],
    ]);
    expect(file.migrations.diagnostics.map((d) => [d.code, (d.data as any).path, d.message.split("\n")[0]])).toEqual([
      [
        "DEPRECATED_NULLABLE_WHEN_EQUALS",
        path,
        '`equals: ["allow"]` in `x-telo-context-nullable-when` is now written `matches: {"enum":["allow"]}`.',
      ],
    ]);
  });

  it("leaves the current spelling, and a rule holding no equals, alone", () => {
    for (const rule of [
      'x-telo-context-nullable-when: { at: "0/anonymous", matches: { enum: [allow] }, absent: true }',
      'x-telo-context-nullable-when: { at: "0/anonymous", absent: true }',
      'x-telo-context-nullable-when: { at: "0/anonymous", equals: [allow], matches: {}, absent: true }',
    ]) {
      expect(parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", binding([rule]), { migrate: true }).migrations.rewrites).toHaveLength(0);
    }
  });

  it("wraps a flow value as written in the file, and is idempotent", () => {
    const text = binding(["x-telo-context-nullable-when: { at: '0/anonymous', equals: [allow, 'deny'], absent: false }"]);
    const migrated = repaired(text);
    expect(migrated.unwritable).toEqual([]);
    expect(migrated.text).toBe(
      binding(["x-telo-context-nullable-when: { at: '0/anonymous', matches: { enum: [allow, 'deny'] }, absent: false }"]),
    );
    expect(parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", migrated.text, { migrate: true }).migrations.rewrites).toHaveLength(0);
  });

  it("renders a block value one level deeper, and refuses one holding a comment", () => {
    const block = ["x-telo-context-nullable-when:", '  at: "0/anonymous"', "  equals:", "    - allow", "  absent: true"];
    const migrated = repaired(binding(block));
    expect(migrated.unwritable).toEqual([]);
    expect(migrated.text).toBe(
      binding(["x-telo-context-nullable-when:", '  at: "0/anonymous"', "  matches:", "    enum:", "      - allow", "  absent: true"]),
    );
    expect(ruleOf(migrated.text)).toEqual(ruleOf(binding(block)));
    const commented = binding(["x-telo-context-nullable-when:", '  at: "0/anonymous"', "  equals:", "    - allow # open", "  absent: true"]);
    expect(repaired(commented).unwritable).toHaveLength(1);
  });

  it("drops an empty equals as nothing-at-`at` and moves no list, reported once", () => {
    const read = (rule: string) => {
      const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", binding([rule]), { migrate: true });
      return { file, rule: ruleOf(binding([rule])) };
    };
    const file = parseLoadedFile(
      "/ws/telo.yaml",
      "/ws/telo.yaml",
      binding(['x-telo-context-nullable-when: { at: "0/anonymous", equals: [], absent: true }']),
      { migrate: true },
    );
    const migrated = (file.manifests[0] as any).schema.properties.action["x-telo-context"].properties.principal["x-telo-context-nullable-when"];
    expect(migrated).toEqual({ at: "0/anonymous", absent: true });
    expect(file.migrations.diagnostics.map((d) => [d.code, d.message.split("\n")[0]])).toEqual([
      ["DEPRECATED_NULLABLE_WHEN_EQUALS", "`equals: []` in `x-telo-context-nullable-when` is no longer used."],
    ]);
    const never = parseLoadedFile(
      "/ws/telo.yaml",
      "/ws/telo.yaml",
      binding(['x-telo-context-nullable-when: { at: "0/anonymous", equals: [], absent: false }']),
      { migrate: true },
    );
    expect((never.manifests[0] as any).schema.properties.action["x-telo-context"].properties.principal["x-telo-context-nullable-when"]).toEqual({
      at: "0/anonymous",
      absent: false,
    });
    expect(never.migrations.rewrites).toHaveLength(1);
    const mixed = read('x-telo-context-nullable-when: { at: "0/anonymous", equals: [], matches: { enum: [allow] }, absent: true }');
    expect(mixed.file.migrations.rewrites).toHaveLength(0);
    expect(mixed.rule.equals).toEqual([]);
  });

  it("removes the empty equals from the file: a flow entry with its comma, a block entry with its line, a lone entry to {}", () => {
    const flow = repaired(binding(['x-telo-context-nullable-when: { at: "0/anonymous", equals: [], absent: true }']));
    expect(flow.unwritable).toEqual([]);
    expect(flow.text).toBe(binding(['x-telo-context-nullable-when: { at: "0/anonymous", absent: true }']));
    const block = repaired(binding(["x-telo-context-nullable-when:", '  at: "0/anonymous"', "  equals: []", "  absent: true"]));
    expect(block.unwritable).toEqual([]);
    expect(block.text).toBe(binding(["x-telo-context-nullable-when:", '  at: "0/anonymous"', "  absent: true"]));
    const lone = repaired(binding(["x-telo-context-nullable-when: { equals: [] }"]));
    expect(lone.text).toBe(binding(["x-telo-context-nullable-when: {}"]));
    const commented = repaired(binding(['x-telo-context-nullable-when: { at: "0/anonymous", equals: [], # c', "  absent: true }"]));
    expect(commented.unwritable).toHaveLength(1);
    expect(commented.text).toContain("equals: []");
    expect(parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", flow.text, { migrate: true }).migrations.rewrites).toHaveLength(0);
  });
});

describe("withEntry and remove-key", () => {
  const entry = (match: Record<string, unknown>, patch: Record<string, unknown>[]) =>
    parseMigrationEntry("test.json", {
      id: "test-entry",
      code: "TEST_ENTRY",
      severity: "warning",
      reason: "r",
      rules: [
        {
          match: Object.fromEntries(
            Object.entries({ key: "legacy", inKind: ["Telo.Application"], under: ["legacy"], ...match }).filter(([, v]) => v !== undefined),
          ),
          patch,
        },
      ],
    });

  it("refuses at entry-read a malformed withEntry, one on a scalar rule, and a remove-key without key", () => {
    const remove = [{ op: "remove-key", key: "a" }];
    expect(() => entry({ withEntry: { key: "a" } }, remove)).toThrow(/'match.withEntry.value' is required/);
    expect(() => entry({ withEntry: { key: "a", value: 1, more: 2 } }, remove)).toThrow(/'match.withEntry' has no key 'more'/);
    expect(() => entry({ withEntry: { key: "", value: 1 } }, remove)).toThrow(/'match.withEntry.key' must be a non-empty string/);
    expect(() => entry({ key: undefined, scalar: "lone-hole", withEntry: { key: "a", value: 1 } }, remove)).toThrow(
      /'match.withEntry' does not apply to a 'scalar' rule/,
    );
    expect(() => entry({}, [{ op: "remove-key" }])).toThrow(/'key' must be a non-empty string/);
  });

  it("plans a removal only from a plain mapping that holds the key", () => {
    const op = [{ op: "remove-key", key: "a" }] as const;
    expect(planPatch({ m: { a: 1, b: 2 } }, ["m"], op)).toMatchObject({ ok: true, plan: { after: { b: 2 } } });
    expect(planPatch({ m: { b: 2 } }, ["m"], op)).toEqual({ ok: false, refusal: "path-not-found" });
    expect(planPatch({ m: [1] }, ["m"], op)).toEqual({ ok: false, refusal: "not-a-mapping" });
  });

  it("remove-entry removes an entry of a flow mapping", () => {
    const text = app("legacy: { keep: 1, drop: 2, last: 3 }");
    const dropEntry = parseMigrationEntry("test.json", {
      id: "test-entry",
      code: "TEST_ENTRY",
      severity: "warning",
      reason: "r",
      rules: [{ match: { key: "drop", inKind: ["Telo.Application"], under: ["legacy"] }, patch: [{ op: "remove-entry" }] }],
    });
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text).manifests,
      entries: [dropEntry],
    })!;
    expect(migrated.unwritable).toEqual([]);
    expect(migrated.text).toBe(app("legacy: { keep: 1, last: 3 }"));
  });
});

describe("entry files", () => {
  const entry = (rules: unknown[]) => ({
    id: "x",
    code: "X",
    severity: "warning",
    reason: "r",
    rules,
  });

  // The closed vocabulary is the trust boundary once module-shipped entries are
  // aggregated beside core ones: a rule that silently means more than it reads
  // is the one failure this cannot tolerate, so every unknown token is refused
  // rather than ignored.

  it("refuses an unknown operation rather than skipping it", () => {
    expect(() =>
      parseMigrationEntry(
        "bad.json",
        entry([{ match: { key: "k", ...TEST_SCOPE }, patch: [{ op: "move", to: "y" }] }]),
      ),
    ).toThrow(/is not one of/);
  });

  it("refuses an unknown parameter on a known operation", () => {
    expect(() =>
      parseMigrationEntry(
        "bad.json",
        entry([{ match: { key: "k", ...TEST_SCOPE }, patch: [{ op: "rename-key", too: "y" }] }]),
      ),
    ).toThrow(/has no parameter 'too'/);
  });

  it("refuses a set-value declaring both value and qualify", () => {
    expect(() =>
      parseMigrationEntry(
        "bad.json",
        entry([{ match: { key: "k", ...TEST_SCOPE }, patch: [{ op: "set-value", value: 1, qualify: "T." }] }]),
      ),
    ).toThrow(/exactly one of/);
  });

  it("refuses an unknown top-level entry key, but keeps $comment", () => {
    expect(() =>
      parseMigrationEntry("bad.json", {
        ...entry([{ match: { key: "k", ...TEST_SCOPE }, patch: [{ op: "remove-entry" }] }]),
        sinceVersion: "0.5.0",
      }),
    ).toThrow(/an entry has no key 'sinceVersion'/);

    expect(() =>
      parseMigrationEntry("ok.json", {
        ...entry([{ match: { key: "k", ...TEST_SCOPE }, patch: [{ op: "remove-entry" }] }]),
        $comment: "why this rule is shaped the way it is",
      }),
    ).not.toThrow();
  });

  it("refuses a written value no YAML applier could express", () => {
    // "Every operation has a known YAML edit form" is what makes a migration
    // applicable to a FILE. A mapping has none — the file applier re-quotes a
    // value at the node's own span — so it is refused here rather than accepted
    // and then reported forever as "fix it by hand".
    for (const op of [
      { op: "set-value", value: { a: 1 } },
      { op: "insert-item", value: ["a"] },
    ]) {
      expect(() =>
        parseMigrationEntry("bad.json", entry([{ match: { key: "k", ...TEST_SCOPE }, patch: [op] }])),
      ).toThrow(/must be a scalar/);
    }
    expect(() =>
      parseMigrationEntry(
        "ok.json",
        entry([{ match: { key: "k", ...TEST_SCOPE }, patch: [{ op: "set-value", value: null }] }]),
      ),
    ).not.toThrow();
  });

  it("refuses a match key the vocabulary does not define", () => {
    expect(() =>
      parseMigrationEntry(
        "bad.json",
        entry([{ match: { key: "k", ...TEST_SCOPE, underneath: ["x"] }, patch: [{ op: "remove-entry" }] }]),
      ),
    ).toThrow(/has no key 'underneath'/);
  });

  it("refuses a match declaring both value and valueOneOf", () => {
    expect(() =>
      parseMigrationEntry(
        "bad.json",
        entry([{ match: { key: "k", ...TEST_SCOPE, value: 1, valueOneOf: [1] }, patch: [{ op: "remove-entry" }] }]),
      ),
    ).toThrow(/at most one of/);
  });

  it("matches a value pattern against the WHOLE value, and a not-pattern as its exclusion", () => {
    const patterned = parseMigrationEntry(
      "ok.json",
      entry([
        {
          match: { key: "legacy", ...TEST_SCOPE, valuePattern: "[a-z]+\\.[a-z]+", valueNotPattern: "keep\\..*" },
          patch: [{ op: "remove-entry" }],
        },
      ]),
    );
    const run = (value: string) =>
      parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", app(`legacy: ${value}`), {
        migrate: true,
        migrations: [patterned],
      }).migrations.rewrites.length;
    expect(run("old.name")).toBe(1);
    expect(run("keep.name")).toBe(0);
    expect(run("x.old.name")).toBe(0);
    expect(run("12")).toBe(0);
  });

  it("matches a value pattern as RE2 does, against the whole value", () => {
    // The rows `analyzer/rust/src/migrations/match.rs` holds too, so both halves
    // read one pattern alike: RE2's `.` stops only at `\n`.
    const rows: Array<[string, string, boolean]> = [
      ["Telo\\..*", "Telo.Operation", true],
      ["Telo\\..*", "Telo.Operation\rx", true],
      ["Telo\\..*", "Telo.Operation\nx", false],
      ["Telo\\..*", "Lib.Telo.X", false],
      ["[A-Za-z_][A-Za-z0-9_]*\\.[A-Za-z_][A-Za-z0-9_]*", "Lib.Store", true],
      ["[A-Za-z_][A-Za-z0-9_]*\\.[A-Za-z_][A-Za-z0-9_]*", "Lib.Store.x", false],
      ["[^/~]+", "rows", true],
      ["a|b", "ab", false],
    ];
    for (const [pattern, value, expected] of rows) {
      const patterned = parseMigrationEntry(
        "ok.json",
        entry([{ match: { key: "legacy", ...TEST_SCOPE, valuePattern: pattern }, patch: [{ op: "remove-entry" }] }]),
      );
      const rewrites = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", app(`legacy: ${JSON.stringify(value)}`), {
        migrate: true,
        migrations: [patterned],
      }).migrations.rewrites.length;
      expect([pattern, value, rewrites]).toEqual([pattern, value, expected ? 1 : 0]);
    }
  });

  it("refuses a pattern RE2 cannot parse, in RE2's words", () => {
    expect(() =>
      parseMigrationEntry(
        "bad.json",
        entry([{ match: { key: "k", ...TEST_SCOPE, valuePattern: "(a" }, patch: [{ op: "remove-entry" }] }]),
      ),
    ).toThrow("'match.valuePattern' is not a valid pattern: error parsing regexp: missing closing ): `^(?:(a)$`");
  });

  it("refuses a pattern outside the RE2 subset", () => {
    for (const pattern of ["(?!Telo\\.).*", "(?<=a)b", "(a)\\1", "(?<n>a)\\k<n>"]) {
      expect(() =>
        parseMigrationEntry(
          "bad.json",
          entry([{ match: { key: "k", ...TEST_SCOPE, valuePattern: pattern }, patch: [{ op: "remove-entry" }] }]),
        ),
      ).toThrow(/outside the RE2 subset/);
    }
    expect(() =>
      parseMigrationEntry(
        "ok.json",
        entry([{ match: { key: "k", ...TEST_SCOPE, valueNotPattern: "[(?=]x" }, patch: [{ op: "remove-entry" }] }]),
      ),
    ).not.toThrow();
  });

  it("refuses a rule with no match block", () => {
    expect(() =>
      parseMigrationEntry("bad.json", entry([{ patch: [{ op: "remove-entry" }] }])),
    ).toThrow(/'match' must be a mapping/);
  });
});

describe("reporting scope", () => {
  it("rewrites an imported library but reports only the entry's own modules", async () => {
    const files = {
      "/ws/telo.yaml": [
        "kind: Telo.Application",
        "metadata:",
        "  name: app",
        "imports:",
        "  Lib: ./lib",
        "schema:",
        "  x-old-flag: true",
        "",
      ].join("\n"),
      "/ws/lib/telo.yaml": [
        "kind: Telo.Library",
        "metadata:",
        "  name: lib",
        "schema:",
        "  x-old-flag: true",
        "",
      ].join("\n"),
    };
    const loader = new Loader([inMemorySource(files)], { migrations: [renameEntry] });
    const graph = await loader.loadGraph("/ws/telo.yaml", {
      desugarImports: true,
      migrate: true,
    });

    // Both files were rewritten — a published artifact must keep loading.
    const lib = graph.modules.get("/ws/lib/telo.yaml")!;
    expect((lib.owner.manifests[0] as any).schema).toEqual({ "x-new-type": "Telo.Stream" });
    expect(lib.owner.migrations.rewrites).toHaveLength(1);

    // Only the entry's own module reports.
    expect(graph.migrationDiagnostics).toHaveLength(1);
    expect((graph.migrationDiagnostics[0]!.data as any).filePath).toBe("/ws/telo.yaml");
  });

  it("caches migrated and raw loads of one file separately", async () => {
    const files = { "/ws/telo.yaml": app(["schema:", "  x-old-flag: true"].join("\n")) };
    const loader = new Loader([inMemorySource(files)], { migrations: [renameEntry] });

    const migrated = await loader.loadFile("/ws/telo.yaml", { migrate: true });
    const raw = await loader.loadFile("/ws/telo.yaml");

    expect((migrated.manifests[0] as any).schema).toEqual({ "x-new-type": "Telo.Stream" });
    expect((raw.manifests[0] as any).schema).toEqual({ "x-old-flag": true });
  });
});

describe("caught-member-marks", () => {
  const kind = (members: string[], { outcome = "catches", binding = "error" } = {}) =>
    [
      "kind: Telo.Definition",
      "metadata:",
      "  name: Api",
      "extends: Telo.Mount",
      "schema:",
      "  type: object",
      "  properties:",
      "    catches:",
      `      x-telo-outcome-list: ${outcome}`,
      "      x-telo-context:",
      "        type: object",
      "        properties:",
      `          ${binding}:`,
      "            type: object",
      "            properties:",
      ...members.map((m) => `              ${m}`),
    ].join("\n") + "\n";
  const membersOf = (text: string, binding = "error") =>
    (parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true }).manifests[0] as any).schema.properties
      .catches["x-telo-context"].properties[binding].properties;

  it("marks the code and data of a catch list's error binding, reported at each member", () => {
    const text = kind(["code: { type: string }", "message: { type: string }", "data: { type: object }"]);
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true });
    const members = (file.manifests[0] as any).schema.properties.catches["x-telo-context"].properties.error.properties;
    expect(members.code).toEqual({ type: "string", "x-telo-caught-member": "code" });
    expect(members.data).toEqual({ type: "object", "x-telo-caught-member": "data" });
    expect(members.message).toEqual({ type: "string" });
    expect(file.migrations.diagnostics.map((d) => [d.code, (d.data as any).path])).toEqual([
      ["DEPRECATED_IMPLICIT_CAUGHT_MEMBER", "schema.properties.catches.x-telo-context.properties.error.properties.code"],
      ["DEPRECATED_IMPLICIT_CAUGHT_MEMBER", "schema.properties.catches.x-telo-context.properties.error.properties.data"],
    ]);
  });

  it("reaches no member outside a catch list's error binding, and none already marked", () => {
    expect(membersOf(kind(["code: { type: string }"], { outcome: "returns" })).code).toEqual({ type: "string" });
    expect(membersOf(kind(["code: { type: string }"], { binding: "problem" }), "problem").code).toEqual({
      type: "string",
    });
    const marked = kind(["code: { type: string, x-telo-caught-member: code }"]);
    expect(
      parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", marked, { migrate: true }).migrations.rewrites,
    ).toHaveLength(0);
  });

  it("writes the mark into a flow mapping and a block mapping, and is idempotent", () => {
    const text = kind(["code: { type: string }", "data:", "                type: object"]);
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text).manifests,
    });
    expect(migrated!.unwritable).toHaveLength(0);
    expect(migrated!.text).toBe(
      kind([
        "code: { type: string, x-telo-caught-member: code }",
        "data:",
        "                type: object",
        "                x-telo-caught-member: data",
      ]),
    );
    const again = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", migrated!.text, { migrate: true });
    expect(again.migrations.rewrites).toHaveLength(0);
  });

  const server = (catches: string[]) =>
    [
      "kind: Telo.Definition",
      "metadata:",
      "  name: Server",
      "extends: Telo.Service",
      "schema:",
      '  type: "object"',
      "  properties:",
      "    notFoundHandler:",
      "      type: object",
      "      properties:",
      "        catches:",
      ...catches.map((line) => `          ${line}`),
    ].join("\n") + "\n";
  const notFoundCatches = (text: string, migrate: boolean) =>
    (parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate }).manifests as any[]).find(
      (m) => m?.metadata?.name === "Server",
    ).schema.properties.notFoundHandler.properties.catches;

  it("gives a notFoundHandler catch list with no context the one http-server 0.39.1 binds, once", () => {
    const published = server(["x-telo-outcome-list: catches", "x-telo-catches-for: invoke"]);
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text: published,
      documents: parseAllDocuments(published, { customTags: defaultCustomTags() }),
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", published).manifests,
    });
    expect(migrated!.unwritable).toHaveLength(0);
    for (const migratedTree of [notFoundCatches(published, true), notFoundCatches(migrated!.text, false)]) {
      const context = migratedTree["x-telo-context"];
      expect(Object.keys(context.properties)).toEqual(["request", "error"]);
      expect(Object.keys(context.properties.request.properties)).toEqual([
        "path",
        "host",
        "method",
        "ip",
        "query",
        "headers",
        "params",
      ]);
      expect(context.properties.error.properties).toEqual({
        code: { type: "string", "x-telo-caught-member": "code" },
        message: { type: "string" },
        data: { type: "object", additionalProperties: true, "x-telo-caught-member": "data" },
      });
    }
    expect(parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", migrated!.text, { migrate: true }).migrations.rewrites).toHaveLength(0);
    expect(
      parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", server(["x-telo-outcome-list: catches", "x-telo-context: { type: object }"]), {
        migrate: true,
      }).migrations.rewrites,
    ).toHaveLength(0);
  });
});

describe("add-key and the ancestor selector", () => {
  const entry = (patch: unknown, match: Record<string, unknown> = {}) =>
    parseMigrationEntry("test.json", {
      id: "test-add",
      code: "TEST_ADD",
      severity: "warning",
      reason: "r",
      rules: [{ match: { key: "out", ...TEST_SCOPE, ...match }, patch: [patch] }],
    });

  it("refuses an occupied key, leaving the mapping as written", () => {
    const file = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", app(["schema:", "  out: { flag: 1 }"].join("\n")), {
      migrate: true,
      migrations: [entry({ op: "add-key", key: "flag", value: 2 })],
    });
    expect((file.manifests[0] as any).schema.out).toEqual({ flag: 1 });
    expect(file.migrations.rewrites).toHaveLength(0);
  });

  it("refuses at entry-read an ancestor path that does not end at the matched key, and a value that is no mapping of data", () => {
    expect(() =>
      entry({ op: "add-key", key: "k", value: 1 }, { ancestor: { path: ["a", "b"], key: "x", value: 1 } }),
    ).toThrow(/must end at the matched key 'out'/);
    expect(() => entry({ op: "add-key", key: "k", value: [1] })).toThrow(/must be a scalar or a mapping/);
    expect(() => entry({ op: "set-value", value: { a: 1 } })).toThrow(/must be a scalar/);
  });

  const structured = {
    type: "object",
    properties: {
      ref: { $ref: "telo://manifest#/$defs/X" },
      either: { anyOf: [{ type: "string", enum: ["null", "a: b"] }, { type: "null" }] },
      empty: {},
      none: [],
    },
  };

  it("writes a mapping under an absent key, into the tree and a block mapping, idempotently", () => {
    const text = app(["schema:", "  out:", "    keep: 1"].join("\n"));
    const migrations = [entry({ op: "add-key", key: "added", value: structured })];
    const tree = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: true, migrations });
    expect((tree.manifests[0] as any).schema.out).toEqual({ keep: 1, added: structured });
    expect(tree.migrations.diagnostics.map((d) => d.message)).toEqual([
      expect.stringContaining("`out` gains `added`."),
    ]);

    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text).manifests,
      entries: migrations,
    });
    expect(migrated!.unwritable).toHaveLength(0);
    expect(migrated!.text).toBe(
      app(
        [
          "schema:",
          "  out:",
          "    keep: 1",
          "    added:",
          "      type: object",
          "      properties:",
          "        ref:",
          '          $ref: "telo://manifest#/$defs/X"',
          "        either:",
          "          anyOf:",
          "            - type: string",
          "              enum:",
          '                - "null"',
          '                - "a: b"',
          '            - type: "null"',
          "        empty: {}",
          "        none: []",
        ].join("\n"),
      ),
    );
    const again = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", migrated!.text, { migrate: true, migrations });
    expect(again.migrations.rewrites).toHaveLength(0);
    expect((again.manifests[0] as any).schema.out.added).toEqual(structured);
  });

  it("writes a mapping into a flow mapping in flow style", () => {
    const text = app(["schema:", "  out: { keep: 1 }"].join("\n"));
    const migrations = [entry({ op: "add-key", key: "added", value: structured })];
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text).manifests,
      entries: migrations,
    });
    expect(migrated!.unwritable).toHaveLength(0);
    expect(migrated!.text).toBe(
      app(
        [
          "schema:",
          '  out: { keep: 1, added: { type: object, properties: { ref: { $ref: "telo://manifest#/$defs/X" }, ' +
            'either: { anyOf: [{ type: string, enum: ["null", "a: b"] }, { type: "null" }] }, empty: {}, none: [] } } }',
        ].join("\n"),
      ),
    );
    const again = parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", migrated!.text, { migrate: true, migrations });
    expect((again.manifests[0] as any).schema.out).toEqual({ keep: 1, added: structured });
    expect(again.migrations.rewrites).toHaveLength(0);
  });
});

describe("the entryOf selector and a list withoutKey", () => {
  const scope = { inKind: ["Telo.Application"], under: ["ports"] };
  const read = (match: Record<string, unknown>) =>
    parseMigrationEntry("test.json", {
      id: "test-entry",
      code: "TEST_ENTRY",
      severity: "warning",
      reason: "r",
      rules: [{ match, patch: [{ op: "add-key", key: "protocol", value: "http" }] }],
    });

  it("refuses at entry-read an entryOf outside under, beside a value test or a wildcard, and a malformed withoutKey", () => {
    expect(() => read({ entryOf: "ports", inKind: ["Telo.Application"], under: ["variables"] })).toThrow(
      /'match.entryOf' must be one of 'match.under'/,
    );
    expect(() => read({ entryOf: "ports", key: "protocol", ...scope })).toThrow(/exactly one of 'key', 'scalar', 'entryOf' or 'kindName'/);
    expect(() => read({ entryOf: "ports", ...scope, value: 1 })).toThrow(/'match.value' does not apply to an 'entryOf' rule/);
    expect(() => read({ entryOf: "ports", inKind: ["*"], under: ["ports"] })).toThrow(/may not reach '\*'/);
    expect(() => read({ entryOf: "ports", ...scope, withoutKey: [] })).toThrow(/'match.withoutKey' must be/);
    expect(() => read({ entryOf: "ports", ...scope, withoutKey: ["a", ""] })).toThrow(/'match.withoutKey' must be/);
  });

  it("refuses at entry-read a kindName selector that is not true or carries a second selector", () => {
    const kindName = (match: Record<string, unknown>) =>
      parseMigrationEntry("test.json", {
        id: "test-entry",
        code: "TEST_ENTRY",
        severity: "warning",
        reason: "r",
        rules: [{ match: { inKind: ["*"], under: ["*"], ...match }, patch: [{ op: "set-value", value: "Telo.Task" }] }],
      });
    expect(() => kindName({ kindName: "yes" })).toThrow(/'match.kindName' must be true/);
    expect(() => kindName({ kindName: true, withSibling: "extends" })).toThrow(/'match.withSibling' does not apply to a 'kindName' rule/);
  });

  it("rewrites each legacy port entry in the file and leaves the current spelling alone", () => {
    const text = [
      "kind: Telo.Application",
      "metadata: { name: App }",
      "ports:",
      "  web: { env: PORT, default: 8080 }",
      "  api:",
      "    env: API_PORT",
      "    protocol: tcp",
      "  dns: { env: DNS_PORT, protocol: udp }",
      "  sync: { env: SYNC_PORT, protocol: dns, transport: udp }",
      "",
    ].join("\n");
    const migrated = migrateFileText({
      source: "/ws/telo.yaml",
      text,
      documents: parseAllDocuments(text, { customTags: defaultCustomTags() }),
      manifests: parseLoadedFile("/ws/telo.yaml", "/ws/telo.yaml", text, { migrate: false }).manifests,
    });
    expect(migrated!.unwritable).toEqual([]);
    expect(migrated!.text).toBe(
      [
        "kind: Telo.Application",
        "metadata: { name: App }",
        "ports:",
        "  web: { env: PORT, default: 8080, protocol: http }",
        "  api:",
        "    env: API_PORT",
        "    protocol: http",
        "  dns: { env: DNS_PORT, transport: udp }",
        "  sync: { env: SYNC_PORT, protocol: dns, transport: udp }",
        "",
      ].join("\n"),
    );
  });
});
