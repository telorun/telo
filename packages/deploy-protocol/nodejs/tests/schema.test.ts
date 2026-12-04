import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Ajv } from "ajv";
import { describe, expect, it } from "vitest";
import { EventStreamDecoder } from "../src/event-stream.js";
import { matchRequest, queryViolations, REQUESTS, requestNamed, requestUrl, violations, type RequestId } from "../src/index.js";
import { read, schema } from "./vectors.js";

/** Through `Date`, which rolls a day its month does not have over into the next. */
const isInstant = (text: string): boolean => /(Z|[+-]\d\d:\d\d)$/i.test(text) && !Number.isNaN(Date.parse(text)) && new Date(`${text.slice(0, 10)}T00:00:00Z`).getUTCDate() === Number(text.slice(8, 10)) && !/[Tt]24/.test(text);
const ajv = new Ajv({ strict: false, allErrors: true, formats: { "date-time": isInstant } }).addSchema(schema);
const judge = (definition: string) => ajv.getSchema(`${schema.$id}#/$defs/${definition}`)!;
/** Both validators, which must agree. */
const valid = (definition: string, value: unknown): boolean => {
  const accepts = judge(definition)(value) as boolean;
  expect(violations(definition, value).length === 0, `${definition}: ${JSON.stringify(violations(definition, value))}`).toBe(accepts);
  return accepts;
};

const named = (vectors: any[]): [string, any][] => vectors.map((vector) => [vector.name ?? vector.cloud, vector]);
const requests: any[] = read("conformance/requests.json");
const { refusals, requests: badRequests } = read("conformance/refusals.json");

describe("deploy-protocol-schema.json", () => {
  it("compiles every definition", () => {
    for (const name of Object.keys(schema.$defs)) expect(judge(name), name).toBeTypeOf("function");
  });

  it("closes every request body and opens every answer", () => {
    const reached = (name: string, found = new Set<string>()): Set<string> => {
      if (found.has(name)) return found;
      found.add(name);
      for (const [, next] of JSON.stringify(schema.$defs[name]).matchAll(/#\/\$defs\/(\w+)/g)) reached(next!, found);
      return found;
    };
    const objects = (node: any): any[] => (node === null || typeof node !== "object" ? [] : [...(node.type === "object" && node.properties ? [node] : []), ...Object.values(node).flatMap(objects)]);
    const of = (names: string[]) => [...new Set(names.flatMap((name) => [...reached(name)]))];
    const sent = of(REQUESTS.flatMap(({ request }) => (typeof request === "string" ? [request] : [])));
    const answered = of(REQUESTS.flatMap(({ responses }) => Object.values(responses).flatMap((entry) => (typeof entry === "string" ? [entry] : entry !== null && "stream" in entry ? [entry.stream] : []))));
    for (const name of sent) for (const node of objects(schema.$defs[name])) expect(node.additionalProperties, name).toBe(false);
    for (const name of answered) for (const node of objects(schema.$defs[name])) expect(node.additionalProperties, name).toBeUndefined();
  });

  it("names no audience: an identity token's is the host's address", () => {
    expect(schema.$defs.Authorization.properties).not.toHaveProperty("audience");
    expect(schema.$defs.Trust.properties).not.toHaveProperty("audience");
  });

  it("is what the generated files and the README's tables hold", () => {
    execFileSync(process.execPath, [fileURLToPath(new URL("../../scripts/render.mjs", import.meta.url)), "--check"]);
  });
});

describe("request vectors", () => {
  it("cover every request and every answer it has", () => {
    const covered = new Set(requests.map(({ request, response }) => `${request} ${response.status}`));
    const missing = REQUESTS.flatMap(({ id, responses }) => Object.keys(responses).map((status) => `${id} ${status}`)).filter((name) => !covered.has(name) && name !== "streamLogs 204");
    expect(missing).toEqual([]);
  });

  it.each(named(requests))("%s", (_, vector) => {
    const definition = requestNamed(vector.request);
    const body = "body" in vector ? vector.body : typeof definition.request === "string" ? {} : undefined;
    if (typeof definition.request === "string") expect(valid(definition.request, body)).toBe(true);
    else expect(body).toBeUndefined();
    if (definition.ifMatch === "required") expect(vector.headers).toHaveProperty("If-Match");
    if (definition.idempotencyKey === "required") expect(vector.headers).toHaveProperty("Idempotency-Key");
    if (vector.request !== "discover") {
      const base = "https://telo.apps.example.com/deploy/v1";
      const url = new URL(requestUrl(base, vector.request, vector.parameters, vector.query));
      expect(queryViolations(vector.request, url.searchParams)).toEqual([]);
      const matched = matchRequest(definition.method, (url.origin + url.pathname).slice(base.length));
      expect(matched).toMatchObject({ request: { id: vector.request }, parameters: vector.parameters });
    }
    const shape = definition.responses[String(vector.response.status)];
    if (typeof shape === "string") expect(valid(shape, vector.response.body)).toBe(true);
    else expect(vector.response.body).toBeUndefined();
    if (definition.etag) expect(vector.response.headers).toHaveProperty("ETag");
    if (shape !== null && typeof shape === "object" && "stream" in shape) {
      const events = new EventStreamDecoder().push(new TextEncoder().encode(vector.response.text));
      expect(events.length).toBeGreaterThan(0);
      for (const { data } of events) expect(valid(shape.stream, JSON.parse(data))).toBe(true);
    }
  });
});

describe("refusal vectors", () => {
  it("cover every refusal code and every status of it", () => {
    const covered = new Set(refusals.map(({ response }: any) => `${response.body.code} ${response.status}`));
    const codes = Object.entries<any>(schema["x-telo-problems"]).flatMap(([code, { status }]) => status.map((one: number) => `${code} ${one}`));
    expect(codes.filter((code) => !covered.has(code) && !/^internal_error 50[24]$/.test(code))).toEqual([]);
  });

  it.each(named(refusals))("%s", (_, vector: any) => {
    const { body, status } = vector.response;
    const entry = schema["x-telo-problems"][body.code];
    expect(valid("Problem", body)).toBe(true);
    expect(entry.status).toContain(status);
    expect(body.status).toBe(status);
    for (const extension of Object.keys(entry.extensions)) expect(body).toHaveProperty(extension);
    requestNamed(vector.request as RequestId);
  });

  it.each(named(badRequests))("refuses %s", (_, { definition, value, pointer }: any) => {
    expect(valid(definition, value)).toBe(false);
    expect(violations(definition, value).map((violation) => violation.pointer)).toContain(pointer);
  });
});

describe("cloud-parity.json", () => {
  const parity = read("cloud-parity.json");

  it.each(named(parity.rows))("%s has a request and a vector of it", (_, row: any) => {
    expect(requests.find(({ name }) => name === row.vector)?.request).toBe(row.request);
  });

  it("maps every code to one of the protocol's", () => {
    const codes = new Set([...Object.keys(schema["x-telo-problems"]), ...Object.keys(schema["x-telo-outcomes"])]);
    for (const { protocol } of parity.codes) expect(protocol === null || codes.has(protocol), protocol).toBe(true);
  });
});
