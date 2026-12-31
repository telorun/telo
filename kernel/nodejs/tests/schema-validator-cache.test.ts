import { createHash } from "crypto";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TELO_FORMATS } from "@telorun/analyzer";
import { NOOP_LOGGER } from "@telorun/sdk";
import { formatVocabularyDigest, SchemaValidationError, SchemaValidator, VALIDATOR_RUNTIME_TAG } from "../src/schema-validator.js";

let workdir: string;

beforeEach(async () => {
  workdir = await fs.mkdtemp(path.join(os.tmpdir(), "telo-validator-cache-"));
});

afterEach(async () => {
  await fs.rm(workdir, { recursive: true, force: true });
});

describe("SchemaValidator disk cache", () => {
  it("does not serve a validator cached before a shape it references changed", async () => {
    const contract = { type: "object", properties: { node: { $ref: "telo:Probe/Node" } } };
    const v1 = new SchemaValidator();
    v1.setCacheDir(workdir);
    v1.addSchema("telo:Probe/Node", { type: "object", properties: { n: { type: "string" } } });
    expect(v1.compile(contract).isValid({ node: { n: 1 } })).toBe(false);

    const v2 = new SchemaValidator();
    v2.setCacheDir(workdir);
    v2.addSchema("telo:Probe/Node", { type: "object", properties: { n: { type: "number" } } });
    expect(v2.compile(contract).isValid({ node: { n: 1 } })).toBe(true);
  });

  it("keys a validator by the shape it compiled when one id is registered twice", async () => {
    const contract = { type: "object", properties: { node: { $ref: "telo:Probe/Node" } } };
    const v1 = new SchemaValidator();
    v1.setCacheDir(workdir);
    v1.addSchema("telo:Probe/Node", { type: "object", properties: { n: { type: "string" } } });
    v1.addSchema("telo:Probe/Node", { type: "object", properties: { n: { type: "number" } } });
    expect(v1.compile(contract).isValid({ node: { n: 1 } })).toBe(false);

    const v2 = new SchemaValidator();
    v2.setCacheDir(workdir);
    v2.addSchema("telo:Probe/Node", { type: "object", properties: { n: { type: "number" } } });
    expect(v2.compile(contract).isValid({ node: { n: 1 } })).toBe(true);
  });

  it("loads both of two schemas, the second referencing the first, from disk after the writer was discarded", async () => {
    const shapes = { "telo:Probe/Node": { type: "object", properties: { n: { type: "string" } }, required: ["n"] } };
    const first = { type: "object", properties: { node: { $ref: "telo:Probe/Node" } }, required: ["node"] };
    const second = { type: "object", properties: { nodes: { type: "array", items: { $ref: "telo:Probe/Node" } } } };
    const bad = [{ node: { n: 1 } }, {}, { nodes: [{ n: 1 }] }];
    const refusals = (v: SchemaValidator) => [
      ...bad.slice(0, 2).map((value) => v.compile(first).isValid(value)),
      ...bad.slice(2).map((value) => v.compile(second).isValid(value)),
    ];

    const writing = new SchemaValidator();
    writing.setCacheDir(workdir);
    for (const [name, shape] of Object.entries(shapes)) writing.addSchema(name, shape);
    writing.compile(first);
    writing.settle();
    writing.compile(second);
    expect(refusals(writing)).toEqual([false, false, false]);
    expect(await fs.readdir(workdir)).toHaveLength(2);

    const errors: string[] = [];
    const reading = new SchemaValidator();
    reading.setLogger({ ...NOOP_LOGGER, error: (message: string) => void errors.push(message) });
    reading.setCacheDir(workdir, { write: false });
    for (const [name, shape] of Object.entries(shapes)) reading.addSchema(name, shape);
    expect(refusals(reading)).toEqual([false, false, false]);
    expect(errors).toEqual([]);
  });

  it("resolves a compiled schema by its own $id after the writer was discarded", () => {
    const v = new SchemaValidator();
    v.setCacheDir(workdir);
    v.compile({ $id: "acme:base", type: "object", required: ["n"] });
    v.settle();
    expect(v.compile({ properties: { base: { $ref: "acme:base" } } }).isValid({ base: {} })).toBe(false);
  });

  it("resolves an $id nested in a registered shape or in a compiled schema, before and after the writer was discarded", () => {
    const v = new SchemaValidator();
    v.setCacheDir(workdir);
    v.addSchema("telo:Probe/Person", { type: "object", properties: { home: { $id: "acme:home", type: "string" } } });
    v.compile({ $id: "acme:root", type: "object", properties: { work: { $id: "acme:work", type: "string" } } });
    const using = (id: string) => v.compile({ type: "object", properties: { at: { $ref: id } } });
    expect(using("acme:home").isValid({ at: 1 })).toBe(false);
    v.settle();
    expect(using("acme:work").isValid({ at: 1 })).toBe(false);
  });

  it("reaches a document through a reference relative to the $id above it, and refuses one no document answers", () => {
    const v = new SchemaValidator();
    v.setCacheDir(workdir);
    v.addSchema("http://acme.test/size.json", { type: "integer" });
    v.addSchema("telo:Probe/Broken", { type: "object", properties: { n: { $ref: "telo:Probe/Absent" } } });
    const at = (schema: object) => v.compile({ type: "object", properties: { at: schema } });
    const beneath = at({ $id: "http://acme.test/at.json", type: "object", properties: { size: { $ref: "size.json" } } });
    expect([beneath.isValid({ at: { size: 1 } }), beneath.isValid({ at: { size: "x" } })]).toEqual([true, false]);
    expect(() => at({ $ref: "telo:Probe/Broken" })).toThrow("can't resolve reference telo:Probe/Absent from id telo:Probe/Broken");
  });

  it("writes a standalone .cjs file per compiled schema", async () => {
    const v = new SchemaValidator();
    v.setCacheDir(workdir);
    v.compile({
      type: "object",
      properties: { kind: { type: "string" }, count: { type: "number" } },
      required: ["kind"],
    });
    const files = await fs.readdir(workdir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^[0-9a-f]{32}\.cjs$/);
  });

  it("a second SchemaValidator reuses the cached validator without recompiling", async () => {
    const v1 = new SchemaValidator();
    v1.setCacheDir(workdir);
    const schema = {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    };
    v1.compile(schema);

    const v2 = new SchemaValidator();
    v2.setCacheDir(workdir);
    const validator = v2.compile(schema);
    // The cache served the validator — sanity-check it still validates.
    expect(validator.isValid({ name: "x" })).toBe(true);
    expect(validator.isValid({})).toBe(false);
  });

  it("validates correctly when loaded from cache (round-trip)", async () => {
    const schema = {
      type: "object",
      properties: { id: { type: "string", format: "uuid" } },
      required: ["id"],
      additionalProperties: false,
    };
    const v1 = new SchemaValidator();
    v1.setCacheDir(workdir);
    v1.compile(schema);

    // Fresh validator, same dir — must hit the cache.
    const v2 = new SchemaValidator();
    v2.setCacheDir(workdir);
    const cached = v2.compile(schema);
    expect(cached.isValid({ id: "550e8400-e29b-41d4-a716-446655440000" })).toBe(true);
    expect(cached.isValid({ id: "not-a-uuid" })).toBe(false);
    expect(() => cached.validate({})).toThrow(
      /ERR_RESOURCE_SCHEMA_VALIDATION_FAILED|Invalid value/,
    );
  });

  it("works without a cache dir set (in-process only)", () => {
    const v = new SchemaValidator();
    // no setCacheDir call
    const validator = v.compile({ type: "object", properties: { x: { type: "number" } } });
    expect(validator.isValid({ x: 1 })).toBe(true);
    expect(validator.isValid({ x: "no" })).toBe(false);
  });

  it("dedupes by content hash across distinct schema objects", () => {
    const v = new SchemaValidator();
    v.setCacheDir(workdir);
    const a = { type: "object", properties: { k: { type: "string" } } };
    const b = { type: "object", properties: { k: { type: "string" } } };
    const va = v.compile(a);
    const vb = v.compile(b);
    expect(va).toBe(vb);
  });

  it("self-heals when the cached file's SHA-256 header doesn't match its body", async () => {
    const schema = {
      type: "object",
      properties: { k: { type: "string" } },
      required: ["k"],
    };
    const v1 = new SchemaValidator();
    v1.setCacheDir(workdir);
    v1.compile(schema);

    const [file] = await fs.readdir(workdir);
    const cachePath = path.join(workdir, file);

    // Tamper: append garbage so the SHA-256 digest no longer matches.
    await fs.appendFile(cachePath, "\n// tampered\n", "utf-8");
    const tamperedText = await fs.readFile(cachePath, "utf-8");
    expect(tamperedText.endsWith("// tampered\n")).toBe(true);

    // Fresh validator with the same cache dir: the mismatched header
    // forces a miss, the validator is recompiled, and the cache file is
    // overwritten with a fresh (valid) header.
    const v2 = new SchemaValidator();
    v2.setCacheDir(workdir);
    const validator = v2.compile(schema);
    expect(validator.isValid({ k: "ok" })).toBe(true);
    expect(validator.isValid({})).toBe(false);

    const healed = await fs.readFile(cachePath, "utf-8");
    expect(healed.startsWith("// sha256:")).toBe(true);
    expect(healed.endsWith("// tampered\n")).toBe(false);
  });

  it("read-only mode (write:false) reads existing validators but never writes", async () => {
    const schema = {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    };
    // Warm the cache writably (as `telo install` does at build time).
    const writer = new SchemaValidator();
    writer.setCacheDir(workdir);
    writer.compile(schema);
    const afterWarm = await fs.readdir(workdir);
    expect(afterWarm).toHaveLength(1);

    // A read-only consumer (`telo run --no-cache-write`) reuses the baked
    // validator and compiles an UNSEEN schema in-memory without writing.
    const reader = new SchemaValidator();
    reader.setCacheDir(workdir, { write: false });
    expect(reader.compile(schema).isValid({ name: "x" })).toBe(true);
    const fresh = reader.compile({ type: "object", properties: { other: { type: "number" } } });
    expect(fresh.isValid({ other: 1 })).toBe(true);

    // No new file appeared — the unseen schema stayed in-memory.
    expect(await fs.readdir(workdir)).toEqual(afterWarm);
  });

  it("keys on validation behaviour, not on x-telo-* annotations", async () => {
    // The warm pass bakes the analysis registry's copy of a definition schema,
    // where every ref constraint is canonical `<module>.<Kind>`; the kernel's
    // controller registry holds the definition as written, so at
    // `_createInstance` the same kind still reads `Self.X`. AJV
    // registers `x-telo-ref` as a no-op keyword, so both compile to the same
    // validator — and both must land on the same cache entry, or every kind
    // whose schema declares an alias-qualified ref misses the baked cache on
    // every boot and tries to rewrite it.
    const canonical = {
      type: "object",
      properties: {
        connection: { "x-telo-ref": { kind: "sql.Connection", use: "dependency" } },
      },
    };
    const aliased = {
      type: "object",
      properties: {
        connection: { "x-telo-ref": { kind: "Self.Connection", use: "dependency" } },
      },
    };

    const warm = new SchemaValidator();
    warm.setCacheDir(workdir);
    warm.compile(canonical);
    const baked = await fs.readdir(workdir);
    expect(baked).toHaveLength(1);

    const runtime = new SchemaValidator();
    runtime.setCacheDir(workdir, { write: false });
    expect(runtime.compile(aliased).isValid({ connection: { kind: "x", name: "db" } })).toBe(true);
    expect(await fs.readdir(workdir)).toEqual(baked);
  });

  it("keeps an x-telo-* key inside a const / default / enum value", () => {
    // Those keywords carry DATA, not a subschema: stripping inside them would
    // change what the validator matches and what it fills, and would collapse
    // two schemas that differ only there onto one key.
    const v = new SchemaValidator();
    v.setCacheDir(workdir);
    const withAnnotation = v.compile({
      type: "object",
      properties: { tag: { const: { "x-telo-ref": "kept" } } },
      required: ["tag"],
    });
    expect(withAnnotation.isValid({ tag: { "x-telo-ref": "kept" } })).toBe(true);
    expect(withAnnotation.isValid({ tag: {} })).toBe(false);

    // A different const value is a different validator, not a cache hit.
    const other = v.compile({
      type: "object",
      properties: { tag: { const: { "x-telo-ref": "other" } } },
      required: ["tag"],
    });
    expect(other.isValid({ tag: { "x-telo-ref": "kept" } })).toBe(false);

    // `default` is filled verbatim (the validator runs with useDefaults).
    const data: Record<string, unknown> = {};
    v.compile({ type: "object", properties: { t: { default: { "x-telo-ref": "d" } } } }).validate(
      data,
    );
    expect(data.t).toEqual({ "x-telo-ref": "d" });
  });

  it("a persist:false compile does not suppress a later persisting write", async () => {
    const schema = { type: "object", properties: { k: { type: "string" } }, required: ["k"] };
    const v = new SchemaValidator();
    v.setCacheDir(workdir);

    v.compile(schema, { persist: false });
    expect(await fs.readdir(workdir)).toEqual([]);

    // Same content through a persisting caller: the in-memory entry must not be
    // mistaken for a baked one, or this schema could never reach the cache.
    const persisted = v.compile({ ...schema }, { persist: true });
    expect(persisted.isValid({ k: "x" })).toBe(true);
    expect(await fs.readdir(workdir)).toHaveLength(1);
  });

  it("keeps a property literally named x-telo-* when stripping annotations", () => {
    // `properties` is keyed by author-chosen names, so the annotation strip must
    // not read a key there as a keyword and delete the property's schema.
    const v = new SchemaValidator();
    v.setCacheDir(workdir);
    const validator = v.compile({
      type: "object",
      properties: { "x-telo-ref": { type: "string" } },
      required: ["x-telo-ref"],
      additionalProperties: false,
    });
    expect(validator.isValid({ "x-telo-ref": "kept" })).toBe(true);
    expect(validator.isValid({})).toBe(false);
  });

  it("persist:false compiles in memory and touches no disk entry", async () => {
    // `ctx.createSchemaValidator` — an author-written schema in a resource
    // field, which the build-time warm never walks. A disk entry for it could
    // only ever miss and be rewritten every boot.
    const schema = { type: "object", properties: { k: { const: 1 } }, required: ["k"] };

    const v = new SchemaValidator();
    v.setCacheDir(workdir);
    const validator = v.compile(schema, { persist: false });
    expect(validator.isValid({ k: 1 })).toBe(true);
    expect(validator.isValid({ k: 2 })).toBe(false);
    expect(await fs.readdir(workdir)).toEqual([]);

    // The in-memory layer still collapses a repeat compile of the same content.
    expect(v.compile({ ...schema }, { persist: false })).toBe(validator);
    expect(await fs.readdir(workdir)).toEqual([]);
  });

  it("includes the AJV runtime version in the cache file name", async () => {
    // The hash incorporates AJV / ajv-formats versions, so an upgrade
    // to either invalidates the cache by name (the old hash isn't a
    // file path the new code ever looks at).
    const v = new SchemaValidator();
    v.setCacheDir(workdir);
    v.compile({ type: "object", properties: { x: { type: "string" } } });
    const files = await fs.readdir(workdir);
    expect(files).toHaveLength(1);
    // Sanity-check the file name is the expected 32-hex-char hash.
    expect(files[0]).toMatch(/^[0-9a-f]{32}\.cjs$/);
  });

  it("a Telo format survives the disk cache, and refuses with the checker's reason", async () => {
    const schema = {
      type: "object",
      properties: { selector: { type: "string", format: "css-selector" } },
    };
    const writer = new SchemaValidator();
    writer.setCacheDir(workdir);
    writer.compile(schema);
    const [file] = await fs.readdir(workdir);
    expect(await fs.readFile(path.join(workdir, file!), "utf-8")).toContain(
      'require("@telorun/analyzer").TELO_AJV_FORMATS',
    );

    const reader = new SchemaValidator();
    reader.setCacheDir(workdir);
    const cached = reader.compile(schema);
    expect(cached.isValid({ selector: ":scope > a" })).toBe(true);
    expect(() => cached.validate({ selector: "div[" })).toThrow(
      '/selector must be a css-selector: Expected attribute name at offset 3 of "div["',
    );
  });

  it("refuses a path template naming a variable twice with the reader's reason", () => {
    const validator = new SchemaValidator().compile({ type: "object", properties: { path: { type: "string", format: "path-template" } } });
    expect(validator.isValid({ path: "/plans/{id}" })).toBe(true);
    expect(() => validator.validate({ path: "/plans/{id}/revisions/{id}" })).toThrow(
      `/path must be a path-template: '{id}' appears twice — each variable names one segment at offset 22 of "/plans/{id}/revisions/{id}"`,
    );
  });

  it("keys the cache on the Telo format vocabulary", () => {
    const entry = [...TELO_FORMATS.values()][0]!;
    const changed = { ...entry, conformance: { ...entry.conformance, valid: [] } };
    expect(formatVocabularyDigest([entry])).not.toBe(formatVocabularyDigest([changed]));
    expect(formatVocabularyDigest([entry])).not.toBe(formatVocabularyDigest([]));
  });
  it("keys the cache on the RE2 that compiles every schema pattern", () => {
    // A key without it is the key every validator cached before patterns were RE2
    // was filed under, so none of those files is ever read.
    expect(VALIDATOR_RUNTIME_TAG).toMatch(/\+re2js@\d+\.\d+\.\d+\+/);
  });

  it("a schema pattern survives the disk cache as RE2", async () => {
    const schema = { type: "object", properties: { code: { type: "string", pattern: "^a.c$" } } };
    const writer = new SchemaValidator();
    writer.setCacheDir(workdir);
    writer.compile(schema);
    const [file] = await fs.readdir(workdir);
    expect(await fs.readFile(path.join(workdir, file!), "utf-8")).toContain('require("@telorun/sdk").schemaPattern');

    const reader = new SchemaValidator();
    reader.setCacheDir(workdir);
    const cached = reader.compile(schema);
    // RE2's `.` matches a carriage return, where the host's regular expressions do not.
    expect(cached.isValid({ code: "a\rc" })).toBe(true);
    expect(cached.isValid({ code: "a\nc" })).toBe(false);
  });

  it("does not serve a validator cached before `contains` and list-form `items` were corrected", async () => {
    const schema = { type: "object", properties: { lists: { items: { contains: { const: "a" } } } } };
    const fileOf = (runtime: string) =>
      `${createHash("sha256")
        .update(JSON.stringify({ runtime, schema, references: "compiled", referenced: [] }))
        .digest("hex")
        .slice(0, 32)}.cjs`;
    const previous = fileOf(VALIDATOR_RUNTIME_TAG.replace(/\+array-keywords@\d+$/, ""));
    const body = "module.exports = () => true;\n";
    await fs.writeFile(path.join(workdir, previous), `// sha256:${createHash("sha256").update(body).digest("hex")}\n${body}`);

    const writer = new SchemaValidator();
    writer.setCacheDir(workdir);
    expect(writer.compile(schema).isValid({ lists: [["a"], []] })).toBe(false);
    expect((await fs.readdir(workdir)).sort()).toEqual([previous, fileOf(VALIDATOR_RUNTIME_TAG)].sort());

    // The one read back off disk carries the correction too.
    const reader = new SchemaValidator();
    reader.setCacheDir(workdir);
    expect(reader.compile(schema).isValid({ lists: [["a"], []] })).toBe(false);
  });

  describe("a schema whose types refer to each other", () => {
    const shapes = {
      "telo:Probe/Folder": {
        type: "object",
        properties: { size: { type: "integer" }, entries: { type: "array", items: { $ref: "telo:Probe/Entry" } } },
      },
      "telo:Probe/Entry": {
        anyOf: [{ $ref: "telo:Probe/Folder" }, { type: "object", required: ["target"], properties: { target: { $ref: "telo:Probe/Folder" } } }],
      },
    };
    const contract = {
      type: "object",
      properties: { root: { $ref: "telo:Probe/Folder" }, tree: { $ref: "#/$defs/Tree" } },
      $defs: {
        Tree: { type: "object", properties: { left: { $ref: "#/$defs/Node" }, right: { $ref: "#/$defs/Node" } } },
        Node: { type: "object", required: ["label"], properties: { label: { type: "string" }, below: { $ref: "#/$defs/Tree" } } },
      },
    };
    const values = [
      { root: { size: 1, entries: [{ size: 2, entries: [] }, { target: { size: 3 } }] }, tree: { left: { label: "a", below: {} } } },
      { root: { size: "x" } },
      { root: { entries: [{ size: 1 }, { size: "x", target: { entries: [{ size: "y" }] } }] } },
      { tree: { left: { label: "a", below: { right: { label: "b", below: { left: {} } } } } } },
      { tree: { right: { label: 3 } } },
    ];
    const validatorOver = (dir: string | undefined): SchemaValidator => {
      const validator = new SchemaValidator();
      validator.setCacheDir(dir);
      for (const [id, shape] of Object.entries(shapes)) validator.addSchema(id, shape);
      return validator;
    };
    const answers = (validator: SchemaValidator) => {
      const compiled = validator.compile(contract);
      return values.map((value) => {
        try {
          compiled.validate(structuredClone(value));
          return "valid";
        } catch (error) {
          return error instanceof SchemaValidationError ? { findings: error.findings, issues: error.issues, message: error.message } : error;
        }
      });
    };

    it("answers alike read back from disk and compiled in memory, error records included", async () => {
      const compiled = answers(validatorOver(undefined));
      expect(compiled.map((answer) => answer === "valid")).toEqual([true, false, false, false, false]);
      expect(answers(validatorOver(workdir))).toEqual(compiled);
      const [file] = await fs.readdir(workdir);

      // The copy on disk is marked, so an answer carrying the mark was read from it.
      const cachePath = path.join(workdir, file!);
      const body = (await fs.readFile(cachePath, "utf-8")).replace(/^.*\n/, "").replaceAll('message:"must', 'message:"on disk must');
      await fs.writeFile(cachePath, `// sha256:${createHash("sha256").update(body).digest("hex")}\n${body}`);
      const readBack = JSON.stringify(answers(validatorOver(workdir)));
      expect(readBack).toContain("on disk must");
      expect(JSON.parse(readBack.replaceAll("on disk must", "must"))).toEqual(JSON.parse(JSON.stringify(compiled)));
    });
  });

  it.each([
    ["references were compiled ahead of their schema", /\+references@\d+/],
    ["the key held a digest of each shape", /\+cache-key@\d+/],
  ])("does not serve a validator cached before %s", async (_change, version) => {
    const schema = { type: "object", properties: { size: { type: "integer" } } };
    const fileOf = (runtime: string) =>
      `${createHash("sha256")
        .update(JSON.stringify({ runtime, schema, references: "compiled", referenced: [] }))
        .digest("hex")
        .slice(0, 32)}.cjs`;
    const previous = fileOf(VALIDATOR_RUNTIME_TAG.replace(version, ""));
    const body = "module.exports = () => true;\n";
    await fs.writeFile(path.join(workdir, previous), `// sha256:${createHash("sha256").update(body).digest("hex")}\n${body}`);

    const validator = new SchemaValidator();
    validator.setCacheDir(workdir);
    expect(validator.compile(schema).isValid({ size: "x" })).toBe(false);
    expect((await fs.readdir(workdir)).sort()).toEqual([previous, fileOf(VALIDATOR_RUNTIME_TAG)].sort());
  });
});
