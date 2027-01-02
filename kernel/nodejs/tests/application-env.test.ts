import { demandingEvery } from "./input-demand.js";
import { effectiveAuthorSchema } from "@telorun/analyzer";
import {
  formatDuration,
  formatTimestamp,
  isCelDuration,
  isCelTimestamp,
  RuntimeError,
} from "@telorun/sdk";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  precompileDefinitionSchemas,
  precompileTypeSchemas,
  resolveApplicationEnv,
} from "../src/application-env.js";
import { SchemaValidator } from "../src/schema-validator.js";

function buildValidator(): SchemaValidator {
  return new SchemaValidator();
}

describe("precompileDefinitionSchemas", () => {
  let cacheDir: string;

  beforeEach(async () => {
    cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "telo-defwarm-"));
  });
  afterEach(async () => {
    await fs.rm(cacheDir, { recursive: true, force: true });
  });

  const defSchema = {
    type: "object",
    properties: { url: { type: "string" } },
    required: ["url"],
  };

  it("bakes a standalone validator for each Telo.Definition schema", async () => {
    const v = buildValidator();
    v.setCacheDir(cacheDir);
    precompileDefinitionSchemas(
      [{ kind: "Telo.Definition", metadata: { name: "Thing" }, schema: defSchema }],
      v,
    );
    const baked = await fs.readdir(cacheDir);
    expect(baked.filter((f) => f.endsWith(".cjs")).length).toBe(1);
  });

  it("warm-compiled validators are hash-stable across a fresh validator (runtime hits the cache)", async () => {
    // Warm with one validator instance, then a brand-new instance pointed at the
    // same cache must reuse the baked file — i.e. write nothing new. Mirrors the
    // build (`telo install`) → runtime (`telo run`) handoff across processes.
    const warm = buildValidator();
    warm.setCacheDir(cacheDir);
    precompileDefinitionSchemas([{ kind: "Telo.Definition", schema: defSchema }], warm);
    const afterWarm = (await fs.readdir(cacheDir)).sort();

    const runtime = buildValidator();
    runtime.setCacheDir(cacheDir);
    runtime.compile(defSchema).validate({ url: "x" });
    const afterRuntime = (await fs.readdir(cacheDir)).sort();
    expect(afterRuntime).toEqual(afterWarm);
  });

  // A contract is compiled at first dispatch from the RESOLVED schema, never
  // from the declaration. `{kind: Telo.JsonSchema, schema: …}` is not a JSON
  // Schema, so baking it produced a validator for `{kind, schema}` and every
  // contract-declaring kind missed the cache on every boot.
  describe("invocation contracts", () => {
    const inner = {
      type: "object",
      properties: { output: { type: "string" } },
      required: ["output"],
      additionalProperties: false,
    };

    it("bakes the schema the runtime compiles, not the declaration", async () => {
      const warm = buildValidator();
      warm.setCacheDir(cacheDir);
      precompileDefinitionSchemas(
        [
          {
            kind: "Telo.Definition",
            metadata: { name: "WriteLine" },
            schema: { type: "object", additionalProperties: false },
            inputType: { kind: "Telo.JsonSchema", schema: inner },
          },
        ],
        warm,
      );
      const afterWarm = (await fs.readdir(cacheDir)).sort();

      // What `resolveBoundContract` asks for at dispatch: the inner schema.
      const runtime = buildValidator();
      runtime.setCacheDir(cacheDir);
      runtime.compile(inner).validate({ output: "hi" });
      expect((await fs.readdir(cacheDir)).sort()).toEqual(afterWarm);
    });

    it("bakes a resource instance's own narrowing", async () => {
      // A per-instance `outputType` replaces the kind's, so it is what the
      // runtime compiles for that instance — the warm has to see resource docs,
      // not only `Telo.Definition` docs.
      const warm = buildValidator();
      warm.setCacheDir(cacheDir);
      precompileDefinitionSchemas(
        [{ kind: "Acme.Script", metadata: { name: "Narrowed" }, outputType: { schema: inner } }],
        warm,
      );

      const runtime = buildValidator();
      runtime.setCacheDir(cacheDir);
      const before = (await fs.readdir(cacheDir)).sort();
      runtime.compile(inner).validate({ output: "hi" });
      expect((await fs.readdir(cacheDir)).sort()).toEqual(before);
      expect(before.length).toBeGreaterThan(0);
    });

    it("bakes a contract that is a $ref to a named type", async () => {
      // The `{kind: Telo.JsonSchema, schema: {$ref: "telo:m/X"}}` form
      // `oauth-client` and `vector-store` use. The runtime follows the alias to
      // the schema X registered under that id and compiles THAT, so the warm
      // has to register the type first — otherwise it follows the alias to the
      // wrapper, AJV refuses the unresolvable reference, and nothing is baked.
      const tokenSet = {
        type: "object",
        required: ["accessToken"],
        properties: { accessToken: { type: "string" } },
      };
      const manifests = [
        {
          kind: "Telo.JsonSchema",
          metadata: { name: "TokenSet", module: "OAuthClient" },
          schema: tokenSet,
        },
        {
          kind: "Telo.Definition",
          metadata: { name: "TokenExchange" },
          schema: { type: "object" },
          outputType: {
            kind: "Telo.JsonSchema",
            schema: { $ref: "telo:OAuthClient/TokenSet" },
          },
        },
      ];

      const warm = buildValidator();
      warm.setCacheDir(cacheDir);
      await precompileTypeSchemas(manifests, warm);
      precompileDefinitionSchemas(manifests, warm);
      const afterWarm = (await fs.readdir(cacheDir)).sort();

      // Runtime: the type is registered by its own init, the contract resolves
      // through it, and the compile must hit what the warm baked.
      const runtime = buildValidator();
      runtime.setCacheDir(cacheDir);
      await precompileTypeSchemas(manifests, runtime);
      runtime
        .compile(runtime.getSchema("telo:OAuthClient/TokenSet") as any)
        .validate({ accessToken: "t" });
      expect((await fs.readdir(cacheDir)).sort()).toEqual(afterWarm);
    });

    it("skips a name no type in the manifest set declares", async () => {
      // `precompileTypeSchemas` registers every named type it can see, so a
      // resolvable name IS warmed. One nothing declares resolves to nothing —
      // baking a stand-in for it would be worse than a miss.
      const warm = buildValidator();
      warm.setCacheDir(cacheDir);
      precompileDefinitionSchemas(
        [{ kind: "Telo.Definition", metadata: { name: "Named" }, inputType: "RequestShape" }],
        warm,
      );
      expect(await fs.readdir(cacheDir)).toEqual([]);
    });
  });

  // An `extends` child without `base:` is validated at runtime against
  // merge(parent, own) — a different object, so a different cache key than its
  // raw `schema:`. The warm must bake that merged form or every inheriting kind
  // misses on every boot and, on a read-only image, can never persist.
  describe("extends-resolved schemas", () => {
    const parent = {
      kind: "Telo.Definition",
      metadata: { name: "Model", module: "embedding" },
      schema: {
        type: "object",
        properties: { queryPrompt: { type: "string" } },
      },
    };
    const child = {
      kind: "Telo.Definition",
      metadata: { name: "Model", module: "embedding-openai" },
      extends: "embedding.Model",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { model: { type: "string" } },
      },
    };
    const resolve = (kind: string) =>
      kind === "embedding.Model" ? (parent as never) : undefined;

    it("bakes the merged schema so the runtime hits the cache", async () => {
      const warm = buildValidator();
      warm.setCacheDir(cacheDir);
      precompileDefinitionSchemas([parent, child], warm, () => resolve);
      const afterWarm = (await fs.readdir(cacheDir)).sort();

      // What the runtime stamps and validates against.
      const merged = effectiveAuthorSchema(child as never, resolve);
      const runtime = buildValidator();
      runtime.setCacheDir(cacheDir);
      runtime.compile(merged).validate({ model: "m", queryPrompt: "q: {text}" });

      expect((await fs.readdir(cacheDir)).sort()).toEqual(afterWarm);
    });

    it("bakes the merged form in addition to the raw one, not instead of it", async () => {
      const warm = buildValidator();
      warm.setCacheDir(cacheDir);
      precompileDefinitionSchemas([parent, child], warm, () => resolve);
      const baked = (await fs.readdir(cacheDir)).filter((f) => f.endsWith(".cjs"));
      // parent schema + child raw schema + child merged schema
      expect(baked.length).toBe(3);
    });

    it("without a resolver, bakes only the raw schema (the merged form then misses)", async () => {
      const warm = buildValidator();
      warm.setCacheDir(cacheDir);
      precompileDefinitionSchemas([parent, child], warm);
      const afterWarm = (await fs.readdir(cacheDir)).sort();

      const runtime = buildValidator();
      runtime.setCacheDir(cacheDir);
      runtime.compile(effectiveAuthorSchema(child as never, resolve));

      // Documents the pre-fix behaviour this opt-in exists to close.
      expect((await fs.readdir(cacheDir)).length).toBeGreaterThan(afterWarm.length);
    });

    // The resolver is a FACTORY because `extends` aliases are lexically scoped
    // to the declaring module — `Cache.Store` reads against that library's
    // imports, `Self.Host` against its own name. Resolving them through one
    // global scope silently yields the un-merged schema, which is the exact
    // miss this whole mechanism exists to prevent (it put `CacheMemory.Store`
    // and `Shell.LocalHost` back on the runtime-write path).
    it("resolves each definition's extends in that definition's own module scope", async () => {
      const selfChild = {
        kind: "Telo.Definition",
        metadata: { name: "LocalHost", module: "shell" },
        extends: "Self.Host",
        schema: { type: "object", properties: { cwd: { type: "string" } } },
      };
      const selfParent = {
        kind: "Telo.Definition",
        metadata: { name: "Host", module: "shell" },
        schema: { type: "object", properties: { shell: { type: "string" } } },
      };
      // Only a shell-scoped resolver knows `Self` — a global one returns nothing.
      const scoped = (def: Record<string, any>) => (kind: string) =>
        def.metadata?.module === "shell" && kind === "Self.Host"
          ? (selfParent as never)
          : undefined;

      const warm = buildValidator();
      warm.setCacheDir(cacheDir);
      precompileDefinitionSchemas([selfParent, selfChild], warm, scoped);
      const afterWarm = (await fs.readdir(cacheDir)).sort();

      const runtime = buildValidator();
      runtime.setCacheDir(cacheDir);
      runtime.compile(effectiveAuthorSchema(selfChild as never, scoped(selfChild)));

      expect((await fs.readdir(cacheDir)).sort()).toEqual(afterWarm);
    });

    it("an unresolvable parent is skipped, not thrown", () => {
      const warm = buildValidator();
      warm.setCacheDir(cacheDir);
      expect(() =>
        precompileDefinitionSchemas([child], warm, () => () => undefined),
      ).not.toThrow();
    });
  });

  it("converges a parse-time tagged sentinel with the runtime compiled value of the same source", () => {
    // Build-time warm sees `{__tagged, engine, source}`; runtime sees
    // `{__compiled, source}`. Same `source` → one validator identity.
    const v = buildValidator();
    const tagged = {
      ...defSchema,
      examples: [{ url: { __tagged: true, engine: "cel", source: "req.id" } }],
    };
    const compiled = {
      ...defSchema,
      examples: [{ url: { __compiled: true, source: "req.id" } }],
    };
    expect(v.compile(tagged)).toBe(v.compile(compiled));
  });

  it("converges an inline-template string with its compiled form (same source)", () => {
    const v = buildValidator();
    const inline = { ...defSchema, description: "hi ${{ x }}" };
    const compiledInline = {
      ...defSchema,
      description: { __compiled: true, source: "hi ${{ x }}" },
    };
    expect(v.compile(inline)).toBe(v.compile(compiledInline));
  });

  it("does NOT collide schemas that differ by a property literally named 'description'", () => {
    // Regression guard: the cache key must not drop keys by name — `description`
    // here is a validated field, not an annotation keyword.
    const v = buildValidator();
    const withDesc = {
      type: "object",
      properties: { name: { type: "string" }, description: { type: "string" } },
      additionalProperties: false,
    };
    const withoutDesc = {
      type: "object",
      properties: { name: { type: "string" } },
      additionalProperties: false,
    };
    expect(v.compile(withDesc)).not.toBe(v.compile(withoutDesc));
    expect(v.compile(withDesc).isValid({ name: "x", description: "y" })).toBe(true);
    expect(v.compile(withoutDesc).isValid({ name: "x", description: "y" })).toBe(false);
  });
});

describe("resolveApplicationEnv", () => {
  it("populates variables and secrets from env", () => {
    const result = resolveApplicationEnv(
      {
        variables: {
          port: { env: "PORT", type: "integer", minimum: 1024 },
          logLevel: {
            env: "LOG_LEVEL",
            type: "string",
            enum: ["debug", "info", "warn", "error"],
          },
        },
        secrets: {
          databaseUrl: { env: "DATABASE_URL", type: "string" },
        },
      },
      { PORT: "1234", LOG_LEVEL: "info", DATABASE_URL: "postgres://x" },
      buildValidator(), demandingEvery(),
    );
    expect(result.variables).toEqual({ port: 1234, logLevel: "info" });
    expect(result.secrets).toEqual({ databaseUrl: "postgres://x" });
  });

  it("applies default when env var is unset", () => {
    const result = resolveApplicationEnv(
      {
        variables: {
          port: { env: "PORT", type: "integer", default: 3000 },
        },
      },
      {},
      buildValidator(), demandingEvery(),
    );
    expect(result.variables).toEqual({ port: 3000 });
  });

  it("decodes an instance-typed value from its plain encoding, whole, nested and as a default", () => {
    const result = resolveApplicationEnv(
      {
        variables: {
          opens: { env: "OPENS", type: "string", "x-telo-type": "Telo.Timestamp" },
          price: {
            env: "PRICE",
            type: "object",
            properties: { pricedAt: { "x-telo-type": "Telo.Timestamp" } },
          },
          lasts: { env: "LASTS", type: "string", "x-telo-type": "Telo.Duration", default: "1h30m" },
        },
      },
      { OPENS: "2026-01-15T09:30:00+02:00", PRICE: '{"pricedAt":"2026-01-15T07:30:00Z"}' },
      buildValidator(), demandingEvery(),
    );
    // An instant is a branded VALUE too, not a host `Date`, and it renders through the
    // engine — RFC 3339 in UTC with the fraction trimmed off a whole second.
    expect(isCelTimestamp(result.variables.opens)).toBe(true);
    expect(formatTimestamp(result.variables.opens as never)).toBe("2026-01-15T07:30:00Z");
    const pricedAt = (result.variables.price as { pricedAt: unknown }).pricedAt;
    expect(isCelTimestamp(pricedAt)).toBe(true);
    expect(formatTimestamp(pricedAt as never)).toBe("2026-01-15T07:30:00Z");
    expect(isCelDuration(result.variables.lasts)).toBe(true);
    // A CEL duration is a branded VALUE, not a class, so it renders through the engine
    // rather than through its own `toString`.
    expect(formatDuration(result.variables.lasts as never)).toBe("5400s");
  });

  it("refuses env text the plain encoding does not read, naming the form", () => {
    expect(() =>
      resolveApplicationEnv(
        { variables: { opens: { env: "OPENS", type: "string", "x-telo-type": "Telo.Timestamp" } } },
        { OPENS: "tomorrow" },
        buildValidator(), demandingEvery(),
      ),
    ).toThrow(/opens: .*must be a Telo\.Timestamp — text written in the manifest or an environment variable is read only as RFC 3339 text/);
  });

  it("aggregates errors for missing required env vars", () => {
    let thrown: unknown;
    try {
      resolveApplicationEnv(
        {
          variables: {
            port: { env: "PORT", type: "integer" },
            host: { env: "HOST", type: "string" },
          },
        },
        {},
        buildValidator(), demandingEvery(),
      );
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(RuntimeError);
    expect((thrown as RuntimeError).code).toBe("ERR_MANIFEST_VALIDATION_FAILED");
    expect((thrown as Error).message).toContain(
      "port: environment variable PORT is not set",
    );
    expect((thrown as Error).message).toContain(
      "host: environment variable HOST is not set",
    );
  });

  it("rejects non-integer env value for integer type", () => {
    expect(() =>
      resolveApplicationEnv(
        {
          variables: {
            port: { env: "PORT", type: "integer" },
          },
        },
        { PORT: "abc" },
        buildValidator(), demandingEvery(),
      ),
    ).toThrow(/value "abc" is not a valid integer/);
  });

  it("rejects boolean env values that aren't 'true' or 'false'", () => {
    expect(() =>
      resolveApplicationEnv(
        {
          variables: {
            on: { env: "ON", type: "boolean" },
          },
        },
        { ON: "yes" },
        buildValidator(), demandingEvery(),
      ),
    ).toThrow(/is not a valid boolean/);
  });

  it("rejects coerced value that violates the residual schema", () => {
    expect(() =>
      resolveApplicationEnv(
        {
          variables: {
            port: { env: "PORT", type: "integer", minimum: 1024 },
          },
        },
        { PORT: "80" },
        buildValidator(), demandingEvery(),
      ),
    ).toThrow(/port:/);
  });

  it("refuses a value whose defaults fill themselves again without end, never quoting it", () => {
    const growing = {
      type: "object",
      allOf: [{ properties: { a: { default: {} } } }, { properties: { a: { $ref: "#" } } }],
    };
    expect(() =>
      resolveApplicationEnv(
        { variables: { tree: { env: "TREE", ...growing } }, secrets: { key: { env: "KEY", ...growing } } },
        { TREE: "{}", KEY: '{"token":"hush"}' },
        buildValidator(), demandingEvery(),
      ),
    ).toThrow(
      expect.objectContaining({
        code: "ERR_MANIFEST_VALIDATION_FAILED",
        message:
          "Application input validation failed:\n" +
          "  - tree: the value cannot be validated — validating it nests past what this engine can follow: nest it less deeply.\n" +
          "  - key: the value cannot be validated — validating it nests past what this engine can follow: nest it less deeply.",
      }),
    );
  });

  it("parses object env values from JSON", () => {
    const result = resolveApplicationEnv(
      {
        variables: {
          tls: {
            env: "TLS",
            type: "object",
            properties: { cert: { type: "string" }, key: { type: "string" } },
            required: ["cert", "key"],
          },
        },
      },
      { TLS: '{"cert":"a","key":"b"}' },
      buildValidator(), demandingEvery(),
    );
    expect(result.variables).toEqual({ tls: { cert: "a", key: "b" } });
  });

  it("parses array env values from JSON", () => {
    const result = resolveApplicationEnv(
      {
        variables: {
          origins: {
            env: "ORIGINS",
            type: "array",
            items: { type: "string" },
          },
        },
      },
      { ORIGINS: '["x","y"]' },
      buildValidator(), demandingEvery(),
    );
    expect(result.variables).toEqual({ origins: ["x", "y"] });
  });

  it("rejects JSON value with wrong top-level type for type:object", () => {
    expect(() =>
      resolveApplicationEnv(
        {
          variables: {
            tls: { env: "TLS", type: "object" },
          },
        },
        { TLS: "[]" },
        buildValidator(), demandingEvery(),
      ),
    ).toThrow(/expected JSON object, got array/);
  });

  it("rejects JSON value with wrong top-level type for type:array", () => {
    expect(() =>
      resolveApplicationEnv(
        {
          variables: {
            origins: { env: "ORIGINS", type: "array" },
          },
        },
        { ORIGINS: '{"a":1}' },
        buildValidator(), demandingEvery(),
      ),
    ).toThrow(/expected JSON array, got object/);
  });

  it("rejects unparseable JSON for object/array types", () => {
    expect(() =>
      resolveApplicationEnv(
        {
          variables: {
            tls: { env: "TLS", type: "object" },
          },
        },
        { TLS: "not-json" },
        buildValidator(), demandingEvery(),
      ),
    ).toThrow(/value is not valid JSON/);
  });

  describe("secret redaction in error messages", () => {
    it("redacts secret raw values in integer coercion errors", () => {
      try {
        resolveApplicationEnv(
          {
            secrets: {
              port: { env: "SECRET_PORT", type: "integer" },
            },
          },
          { SECRET_PORT: "sk-live-abc123" },
          buildValidator(), demandingEvery(),
        );
        throw new Error("expected to throw");
      } catch (e) {
        const msg = (e as Error).message;
        expect(msg).toContain("SECRET_PORT");
        expect(msg).toContain("<redacted>");
        expect(msg).not.toContain("sk-live-abc123");
      }
    });

    it("redacts secret raw values in boolean coercion errors", () => {
      try {
        resolveApplicationEnv(
          {
            secrets: {
              flag: { env: "SECRET_FLAG", type: "boolean" },
            },
          },
          { SECRET_FLAG: "super-secret" },
          buildValidator(), demandingEvery(),
        );
        throw new Error("expected to throw");
      } catch (e) {
        const msg = (e as Error).message;
        expect(msg).toContain("SECRET_FLAG");
        expect(msg).toContain("<redacted>");
        expect(msg).not.toContain("super-secret");
      }
    });

    it("redacts the JSON parser's detail message for secret JSON entries", () => {
      try {
        resolveApplicationEnv(
          {
            secrets: {
              tls: { env: "SECRET_TLS", type: "object" },
            },
          },
          { SECRET_TLS: "not-json-cert-xyz" },
          buildValidator(), demandingEvery(),
        );
        throw new Error("expected to throw");
      } catch (e) {
        const msg = (e as Error).message;
        expect(msg).toContain("SECRET_TLS");
        expect(msg).toContain("value is not valid JSON");
        expect(msg).not.toContain("not-json-cert-xyz");
      }
    });

    it("redacts the coerced value in residual-schema validation errors", () => {
      try {
        resolveApplicationEnv(
          {
            secrets: {
              token: {
                env: "SECRET_TOKEN",
                type: "string",
                pattern: "^prod-",
              },
            },
          },
          { SECRET_TOKEN: "stg-leaky-token-value" },
          buildValidator(), demandingEvery(),
        );
        throw new Error("expected to throw");
      } catch (e) {
        const msg = (e as Error).message;
        expect(msg).toContain("token:");
        expect(msg).not.toContain("stg-leaky-token-value");
      }
    });

    it("keeps raw values for non-secret entries", () => {
      try {
        resolveApplicationEnv(
          {
            variables: {
              port: { env: "PORT", type: "integer" },
            },
          },
          { PORT: "abc" },
          buildValidator(), demandingEvery(),
        );
        throw new Error("expected to throw");
      } catch (e) {
        const msg = (e as Error).message;
        expect(msg).toContain("\"abc\"");
        expect(msg).not.toContain("<redacted>");
      }
    });
  });

  describe("ports", () => {
    it("resolves ports from env as integers", () => {
      const result = resolveApplicationEnv(
        {
          ports: {
            http: { env: "PORT", protocol: "http" },
            dns: { env: "DNS_PORT", protocol: "dns", transport: "udp" },
          },
        },
        { PORT: "8080", DNS_PORT: "5353" },
        buildValidator(), demandingEvery(),
      );
      expect(result.ports).toEqual({ http: 8080, dns: 5353 });
    });

    it("applies the port default when the env var is unset", () => {
      const result = resolveApplicationEnv(
        { ports: { http: { env: "PORT", default: 3000 } } },
        {},
        buildValidator(), demandingEvery(),
      );
      expect(result.ports).toEqual({ http: 3000 });
    });

    it("errors when a port env var is unset and has no default", () => {
      let thrown: unknown;
      try {
        resolveApplicationEnv(
          { ports: { http: { env: "PORT" } } },
          {},
          buildValidator(), demandingEvery(),
        );
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(RuntimeError);
      expect((thrown as RuntimeError).code).toBe("ERR_MANIFEST_VALIDATION_FAILED");
      expect((thrown as Error).message).toContain(
        "http: environment variable PORT is not set",
      );
    });

    it("admits 0–65535 from host text, 0 asking for a free port, and rejects a port outside it", () => {
      const read = (text: string) =>
        resolveApplicationEnv({ ports: { http: { env: "PORT" } } }, { PORT: text }, buildValidator(), demandingEvery());
      expect(read("0").ports).toEqual({ http: 0 });
      expect(read("65535").ports).toEqual({ http: 65535 });
      for (const text of ["-1", "65536"]) {
        let thrown: unknown;
        try {
          read(text);
        } catch (e) {
          thrown = e;
        }
        expect(thrown).toBeInstanceOf(RuntimeError);
        expect((thrown as Error).message).toContain("http:");
      }
    });

    it("rejects a non-integer port value", () => {
      expect(() =>
        resolveApplicationEnv(
          { ports: { http: { env: "PORT" } } },
          { PORT: "abc" },
          buildValidator(), demandingEvery(),
        ),
      ).toThrow(RuntimeError);
    });
  });
});

describe("an input that may be absent", () => {
  const manifest = {
    kind: "Telo.Application",
    metadata: { name: "Presence" },
    secrets: { key: { env: "PRESENCE_KEY", type: "string", default: null } },
  };

  it("is null when nothing supplies it, and its value when the environment does", () => {
    expect(resolveApplicationEnv(manifest, {}, buildValidator(), demandingEvery()).secrets).toEqual({ key: null });
    expect(resolveApplicationEnv(manifest, { PRESENCE_KEY: "k" }, buildValidator(), demandingEvery()).secrets).toEqual({ key: "k" });
  });

  it("may be supplied as absent by name", () => {
    expect(resolveApplicationEnv(manifest, {}, buildValidator(), demandingEvery(), { secrets: { key: null } }).secrets).toEqual({
      key: null,
    });
  });

  it("is never a port", () => {
    const ports = { kind: "Telo.Application", metadata: { name: "Ports" }, ports: { http: { env: "P", default: null } } };
    expect(() => resolveApplicationEnv(ports, {}, buildValidator(), demandingEvery())).toThrow(/a port never admits absence/);
  });
});
