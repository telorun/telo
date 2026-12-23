import { fileURLToPath } from "node:url";
import { Kernel, LocalFileSource } from "@telorun/kernel";
import { sessionDigest } from "@telorun/playwright";
import { afterAll, beforeAll, expect, it } from "vitest";

interface LogRecord {
  msg: string;
  event_name?: string;
  attributes?: Record<string, unknown>;
}
interface Payload {
  inputs?: Record<string, unknown>;
  outputs?: Record<string, unknown>;
}

const MANIFEST = fileURLToPath(new URL("./__fixtures__/logged-wire.yaml", import.meta.url));

const written: string[] = [];
const kernel = new Kernel({
  sources: [new LocalFileSource()],
  env: {},
  stdout: { write: (chunk: string) => void written.push(String(chunk)) } as never,
});
const payloads: Record<string, Payload> = {};
let visit: { session: string; refused: string };

beforeAll(async () => {
  await kernel.load(MANIFEST);
  await kernel.boot();
  await kernel.runTargets();
  for (const event of ["open.Invoked", "navigate.Invoking"]) {
    kernel.on(event, ({ payload }) => void (payloads[event] ??= payload as Payload));
  }
  visit = (await kernel.invoke("Telo.Sequence.visit", {})) as typeof visit;
  await kernel.teardown();
}, 120_000);
afterAll(() => kernel.teardown());

it("names a session by its digest in every log record and span of both ends", () => {
  const records = written.join("").trim().split("\n").map((line) => JSON.parse(line) as LogRecord);
  const pathsOf = (said: string) => records.filter(({ msg, event_name }) => (event_name ?? msg) === said).map(({ attributes }) => attributes?.["url.path"]);
  const path = `/browsers/sessions/${sessionDigest(visit.session)}`;
  expect(visit.refused).toBe("ERR_PLAYWRIGHT_HOST_OVERLOADED");
  // Everything that writes an address or an operation did: the server, the client, the tracer.
  expect(pathsOf("http.server.request.started")).toContain(`${path}/navigate`);
  expect(pathsOf("Server rejected the credential; re-acquiring and retrying once")).toContain(`${path}/navigate`);
  expect(pathsOf("Request returned a retryable status; retrying")).toEqual([expect.stringMatching(/^\/browsers\/sessions\/[0-9a-f]{64}$/)]);
  expect(records.filter(({ event_name }) => event_name === "telo.span").map(({ msg }) => msg)).toContain("invoke navigate");
  expect(written.join("")).not.toContain("pws_");
});

it("redacts a session's id in what a debugger is shown of an operation", () => {
  expect(payloads["open.Invoked"]!.outputs).toMatchObject({ session: "[redacted]", tabs: [{ tab: "t1" }] });
  expect(payloads["navigate.Invoking"]!.inputs).toMatchObject({ session: "[redacted]", url: expect.anything() });
});
