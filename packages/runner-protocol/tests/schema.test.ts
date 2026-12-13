import Ajv from "ajv";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { IO_CLOSE } from "../src/index.js";

const schema = JSON.parse(readFileSync(new URL("../runner-protocol-schema.json", import.meta.url), "utf8"));

describe("runner-protocol-schema.json", () => {
  it("compiles and resolves every shape the route table names", () => {
    const ajv = new Ajv({ strict: false, validateFormats: false });
    ajv.addSchema(schema);
    const names = new Set<string>();
    for (const route of Object.values(schema["x-telo-routes"] as Record<string, any>)) {
      if (route.request) names.add(route.request);
      for (const name of Object.values(route.responses)) if (name) names.add(name as string);
    }
    for (const name of names) {
      expect(ajv.getSchema(`${schema.$id}#/$defs/${name}`), name).toBeTypeOf("function");
    }
  });

  it("closes every object shape a runner answers, bar the error and open bags", () => {
    const open = new Set(["Problem", "DebugFrame", "JsonSchema", "SessionConfig"]);
    const unclosed = Object.entries(schema.$defs as Record<string, any>)
      .filter(([name, def]) => !open.has(name) && def.type === "object" && def.properties)
      .filter(([, def]) => def.additionalProperties === undefined)
      .map(([name]) => name);
    expect(unclosed).toEqual([]);
  });

  it("accepts an openUrl event of a page the runner serves, and no reach outside the list", () => {
    const ajv = new Ajv({ strict: false, validateFormats: false });
    ajv.addSchema(schema);
    const accepts = ajv.getSchema(`${schema.$id}#/$defs/RunEvent`)!;
    const event = { type: "openUrl", app: "web", generation: 1, url: "https://a--3000-s1.run.test/x", port: 3000 };
    expect(accepts({ ...event, reach: "public" })).toBe(true);
    expect(accepts({ ...event, reach: "elsewhere" })).toBe(false);
  });

  it("requires an env on a port mapping and carries the front's address on a running status", () => {
    const ajv = new Ajv({ strict: false, validateFormats: false });
    ajv.addSchema(schema);
    const port = ajv.getSchema(`${schema.$id}#/$defs/PortMapping`)!;
    const mapping = { port: 8080, protocol: "http", transport: "tcp", exposure: "network" };
    expect(port({ ...mapping, env: "PORT" })).toBe(true);
    expect(port(mapping)).toBe(false);
    expect(port({ ...mapping, env: "1PORT" })).toBe(false);
    const event = ajv.getSchema(`${schema.$id}#/$defs/RunEvent`)!;
    const running = { kind: "running", sessionUrl: "https://k3x9q2.apps.example.com", sessionFeatures: ["workspace", "io", "debug"] };
    expect(event({ type: "status", status: running })).toBe(true);
    expect(event({ type: "debug", app: "shop", frame: { timestamp: "t" } })).toBe(false);
  });

  it("holds the agent's status in each state, its endpoint present exactly while it is available", () => {
    const ajv = new Ajv({ strict: false, validateFormats: false });
    ajv.addSchema(schema);
    const status = ajv.getSchema(`${schema.$id}#/$defs/RunStatus`)!;
    const vectors = JSON.parse(readFileSync(new URL("../vectors/agent-status.json", import.meta.url), "utf8"));
    for (const { name, status: body } of vectors.valid) {
      expect(status(body), `${name}: ${JSON.stringify(status.errors)}`).toBe(true);
    }
    for (const { why, status: body } of vectors.invalid) {
      expect(status(body), why).toBe(false);
    }
    const reason = (length: number) => ({ kind: "running", agentStatus: { state: "unavailable", restarts: 0, code: "agent_exited", reason: "x".repeat(length) } });
    expect(status(reason(1024))).toBe(true);
    expect(status(reason(1025))).toBe(false);
  });

  it("holds a route event of an app port's host and of the session origin, which has no port", () => {
    const ajv = new Ajv({ strict: false, validateFormats: false });
    ajv.addSchema(schema);
    const event = ajv.getSchema(`${schema.$id}#/$defs/RunEvent`)!;
    const vectors = JSON.parse(readFileSync(new URL("../vectors/route-events.json", import.meta.url), "utf8"));
    for (const { name, event: body } of vectors.valid) {
      expect(event(body), `${name}: ${JSON.stringify(event.errors)}`).toBe(true);
    }
    for (const { why, event: body } of vectors.invalid) {
      expect(event(body), why).toBe(false);
    }
  });

  it("states the byte channel's close codes the TypeScript does", () => {
    expect(schema["x-telo-byte-channel"].closeCodes).toEqual(IO_CLOSE);
  });

  it("holds every refusal of the problem vectors to its shape", () => {
    const ajv = new Ajv({ strict: false, validateFormats: false });
    ajv.addSchema(schema);
    const vectors = JSON.parse(readFileSync(new URL("../vectors/problems.json", import.meta.url), "utf8"));
    for (const { name, schema: shape, body } of vectors.problems) {
      const holds = ajv.getSchema(`${schema.$id}#/$defs/${shape}`)!;
      expect(holds(body), `${name}: ${JSON.stringify(holds.errors)}`).toBe(true);
    }
    const problem = ajv.getSchema(`${schema.$id}#/$defs/Problem`)!;
    expect(problem({ type: "about:blank", title: "t", status: 400, code: "x", errors: [{ pointer: "/apps/0", code: "c", message: "m" }] })).toBe(false);
    expect(problem({ error: "x", message: "m" })).toBe(false);
  });
});
