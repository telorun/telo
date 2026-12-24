import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { buildCelEnvironment, buildTypedCelEnvironment } from "../src/cel-environment.js";
import { BYTES, INT, STRING, type CelType } from "@telorun/cel";
import {
  brandOfSchema,
  celValueTypeSatisfiesJsonSchema,
  jsonSchemaToCelType,
} from "../src/schema-compat.js";

/** A host's named type over a base, as the environment registers a brand. */
const named = (name: string, base: CelType): CelType => ({ kind: "nominal", name, base, args: [] });
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

describe("value brands (x-telo-type)", () => {
  it("jsonSchemaToCelType returns the brand when present", () => {
    expect(jsonSchemaToCelType({ type: "integer", "x-telo-type": "Telo.TcpPort" })).toBe("Telo.TcpPort");
    expect(jsonSchemaToCelType({ type: "integer" })).toBe("int");
    // Unrecognized brand falls back to the base type, not the brand string.
    expect(jsonSchemaToCelType({ type: "integer", "x-telo-type": "Bogus" })).toBe("int");
  });

  it("brandOfSchema reads only recognized brands", () => {
    expect(brandOfSchema({ "x-telo-type": "Telo.TcpPort" })).toBe("Telo.TcpPort");
    expect(brandOfSchema({ "x-telo-type": "Bogus" })).toBeUndefined();
    expect(brandOfSchema({ type: "integer" })).toBeUndefined();
  });

  describe("celValueTypeSatisfiesJsonSchema", () => {
    const tcpField = { type: "integer", "x-telo-type": "Telo.TcpPort" };
    const plainIntField = { type: "integer" };

    it("accepts a matching brand", () => {
      expect(celValueTypeSatisfiesJsonSchema(named("Telo.TcpPort", INT), tcpField)).toBe(true);
    });

    it("rejects a conflicting brand", () => {
      expect(celValueTypeSatisfiesJsonSchema(named("Telo.UdpPort", INT), tcpField)).toBe(false);
    });

    it("accepts a branded value into an unbranded field of the base type", () => {
      expect(celValueTypeSatisfiesJsonSchema(named("Telo.TcpPort", INT), plainIntField)).toBe(true);
    });

    it("accepts a plain base value into a branded field (gradual typing)", () => {
      expect(celValueTypeSatisfiesJsonSchema(INT, tcpField)).toBe(true);
    });

    it("still rejects a base-type mismatch on a branded field", () => {
      expect(celValueTypeSatisfiesJsonSchema(STRING, tcpField)).toBe(false);
    });

    it("judges no expression at a live slot, which dispatch does not validate", () => {
      expect(celValueTypeSatisfiesJsonSchema(BYTES, { "x-telo-type": "Telo.Stream" })).toBe(true);
    });
  });
});

describe("ports namespace typing", () => {
  function appWithPorts(): ResourceManifest {
    return {
      kind: "Telo.Application",
      metadata: { name: "app" },
      ports: {
        http: { env: "PORT", protocol: "http", transport: "tcp" },
        dns: { env: "DNS_PORT", protocol: "dns", transport: "udp" },
        plain: { env: "PLAIN", protocol: "http" }, // transport defaults to tcp
      },
    } as unknown as ResourceManifest;
  }

  it("types ports.<name> by the entry's transport brand", () => {
    const env = buildTypedCelEnvironment(buildCelEnvironment(), appWithPorts());
    expect(env.check("ports.http").typeName).toBe("Telo.TcpPort");
    expect(env.check("ports.dns").typeName).toBe("Telo.UdpPort");
    expect(env.check("ports.plain").typeName).toBe("Telo.TcpPort");
  });

  it("flags an unknown port name", () => {
    const env = buildTypedCelEnvironment(buildCelEnvironment(), appWithPorts());
    expect(env.check("ports.typo").valid).toBe(false);
  });

  it("renders a branded port as text, as the integer it is at runtime", () => {
    const env = buildTypedCelEnvironment(buildCelEnvironment(), appWithPorts());
    expect(env.check("string(ports.http)").typeName).toBe("string");
    expect(env.check("string(ports.dns)").typeName).toBe("string");
  });
});

describe("cross-doc port wiring", () => {
  /** A Service definition whose `port` field is branded TcpPort. */
  const serverDef: ResourceManifest = {
    kind: "Telo.Definition",
    metadata: { name: "Server", module: "srv" },
    extends: "Telo.Service", controllers: ["pkg:npm/acme@1.0.0"],
    schema: {
      type: "object",
      properties: {
        port: {
          type: "integer",
          "x-telo-eval": "compile",
          "x-telo-type": "Telo.TcpPort",
          minimum: 1,
          maximum: 65535,
        },
      },
    },
  } as unknown as ResourceManifest;

  function analyzeWith(port: unknown) {
    const manifests = [
      {
        kind: "Telo.Application",
        metadata: { name: "app", source: "telo.yaml" },
        ports: {
          http: { env: "PORT", protocol: "http" },
          dns: { env: "DNS_PORT", protocol: "dns", transport: "udp" },
        },
      },
      serverDef,
      {
        kind: "srv.Server",
        metadata: { name: "main", source: "telo.yaml" },
        port,
      },
    ] as unknown as ResourceManifest[];
    return new StaticAnalyzer()
      .analyze(withSyntheticPositions(manifests))
      .filter((d) => d.code === "CEL_TYPE_ERROR");
  }

  it("accepts a TcpPort wired into a TcpPort field", () => {
    expect(analyzeWith({ __tagged: true, engine: "cel", source: "ports.http" })).toHaveLength(0);
  });

  it("rejects a UdpPort wired into a TcpPort field", () => {
    const diags = analyzeWith({ __tagged: true, engine: "cel", source: "ports.dns" });
    expect(diags.length).toBeGreaterThan(0);
    expect(diags.some((d) => d.message.includes("Telo.UdpPort") && d.message.includes("Telo.TcpPort"))).toBe(
      true,
    );
  });

  // `!cel`-tagged values must behave identically to the `${{ … }}` string form.
  it("rejects a UdpPort via a !cel-tagged value", () => {
    const diags = analyzeWith(makeTaggedSentinel("cel", "ports.dns"));
    expect(diags.some((d) => d.message.includes("Telo.UdpPort") && d.message.includes("Telo.TcpPort"))).toBe(
      true,
    );
  });

  it("accepts a TcpPort via a !cel-tagged value", () => {
    expect(analyzeWith(makeTaggedSentinel("cel", "ports.http"))).toHaveLength(0);
  });
});

describe("port protocol argument", () => {
  function analyzeWith(slotProtocol: unknown) {
    const manifests = [
      {
        kind: "Telo.Application",
        metadata: { name: "App", source: "telo.yaml" },
        ports: { http: { env: "PORT", protocol: "http" } },
      },
      {
        kind: "Telo.Definition",
        metadata: { name: "Broker", module: "App" },
        extends: "Telo.Service", controllers: ["pkg:npm/acme@1.0.0"],
        schema: {
          type: "object",
          properties: {
            port: { "x-telo-eval": "compile", "x-telo-type": { name: "Telo.TcpPort", protocol: slotProtocol } },
          },
        },
      },
      {
        kind: "App.Broker",
        metadata: { name: "main", source: "telo.yaml" },
        port: makeTaggedSentinel("cel", "ports.http"),
      },
    ] as unknown as ResourceManifest[];
    return new StaticAnalyzer()
      .analyze(withSyntheticPositions(manifests))
      .filter((d) => d.severity === 1)
      .map((d) => d.code);
  }

  it("refuses a port whose protocol disagrees with the slot's", () => {
    expect(analyzeWith("mqtt")).toEqual(["CEL_TYPE_ARGUMENT_MISMATCH"]);
  });

  it("accepts a port whose protocol is the slot's", () => {
    expect(analyzeWith("http")).toEqual([]);
  });

  it("refuses a protocol argument that is no token", () => {
    expect(analyzeWith("Not A Token")).toContain("X_TELO_TYPE_ARGUMENT_INVALID");
  });
});

describe("port protocol token set", () => {
  function refusalsOf(portProtocol: string, slot: unknown, tls = false) {
    const manifests = [
      { kind: "Telo.Application", metadata: { name: "App", source: "telo.yaml" }, ports: { api: { env: "PORT", protocol: portProtocol } } },
      {
        kind: "Telo.Definition",
        metadata: { name: "Broker", module: "App" },
        extends: "Telo.Service", controllers: ["pkg:npm/acme@1.0.0"],
        schema: { type: "object", properties: { listen: { "x-telo-eval": "compile", "x-telo-type": slot } } },
      },
      {
        kind: "App.Broker",
        metadata: { name: "main", source: "telo.yaml" },
        listen: { port: makeTaggedSentinel("cel", "ports.api"), ...(tls ? { tls: {} } : {}) },
      },
    ] as unknown as ResourceManifest[];
    return new StaticAnalyzer()
      .analyze(withSyntheticPositions(manifests))
      .filter((d) => d.severity === 1)
      .map((d) => ({ code: d.code, message: d.message }));
  }
  const listen = (protocol: unknown) => ({ name: "Telo.ListenAddress", protocol, tlsProtocol: "https" });
  const mismatch = (refusal: string) => [
    {
      code: "CEL_TYPE_ARGUMENT_MISMATCH",
      message: `App.Broker/main: CEL at 'listen.port' produces a value whose type arguments disagree with the field's: <protocol>: ${refusal}.`,
    },
  ];

  it("accepts a port whose protocol, or the protocol carrying it, is one of the slot's", () => {
    expect(refusalsOf("http", listen(["mqtt", "http"]))).toEqual([]);
    expect(refusalsOf("acme.example/sync+http", listen("http"))).toEqual([]);
    expect(refusalsOf("acme.example/sync+http", listen(["mqtt", "http"]))).toEqual([]);
    expect(refusalsOf("acme.example/sync+http", listen("acme.example/sync+http"))).toEqual([]);
    expect(refusalsOf("acme.example/sync+https", listen("http"), true)).toEqual([]);
  });

  it("refuses a port neither whose protocol nor whose carrier is one of the slot's", () => {
    expect(refusalsOf("http", listen(["mqtt", "amqp"]))).toEqual(mismatch('source names a "http", target expects one of ["mqtt","amqp"]'));
    expect(refusalsOf("http", listen("acme.example/sync+http"))).toEqual(mismatch('source names a "http", target expects a "acme.example/sync+http"'));
    expect(refusalsOf("acme.example/sync+http", listen("http"), true)).toEqual(mismatch('source names a "acme.example/sync+http", target expects a "https"'));
    expect(refusalsOf("acme.example/sync+http", listen("acme.example/sync"))).toEqual(mismatch('source names a "acme.example/sync+http", target expects a "acme.example/sync"'));
    expect(refusalsOf("dns", listen("http"))).toEqual(mismatch('source names a "dns", target expects a "http"'));
  });

  it("gives the carried spelling of a domain-prefixed protocol the slot would take", () => {
    expect(refusalsOf("acme.example/sync", listen("http"))).toEqual(
      mismatch('source names a "acme.example/sync", target expects a "http"; a protocol carried over http is declared "acme.example/sync+http"'),
    );
  });

  it("refuses a list that is empty, a carrier on a bare name and a second carrier", () => {
    for (const protocol of [[], "mqtt+http", "acme.example/a+http+x"]) {
      expect(refusalsOf("http", listen(protocol)).map((d) => d.code)).toContain("X_TELO_TYPE_ARGUMENT_INVALID");
    }
  });
});
