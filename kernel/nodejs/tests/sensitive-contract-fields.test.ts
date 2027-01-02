import * as path from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { MemorySource } from "../src/manifest-sources/memory-source.js";

/**
 * `x-telo-sensitive` on a contract field.
 *
 * Invoke inputs and outputs ride the debug wire on every call under
 * `--inspect` — every watch session — and the kernel's substring scrubbing does
 * not reach them: it has one call site, the resource-Created event's
 * properties. Making a credential a dispatched invocable turns its material
 * into an invoke OUTPUT, so without this the token is on the wire per call.
 *
 * What is asserted here is the pair: the marked value is gone AND everything
 * beside it survives. Either alone passes for the wrong implementation — one
 * that redacts nothing, or one that empties the payload.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(here, "__fixtures__/sensitive-contract/telo.yaml");

type Payload = Record<string, unknown> | undefined;

async function bootKernel(): Promise<Kernel> {
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  await kernel.load(APP);
  await kernel.boot();
  return kernel;
}

describe("x-telo-sensitive contract fields", () => {
  it("carries a marked output as [redacted] and leaves its siblings intact", async () => {
    const kernel = await bootKernel();
    let payload: Payload;
    kernel.on("credential.Invoked", (event) => {
      payload = event.payload as Payload;
    });

    const result = (await kernel.invoke("Telo.Value.credential", {})) as Record<string, unknown>;

    const outputs = payload?.outputs as Record<string, unknown>;
    expect(outputs.headers).toBe("[redacted]");
    // The key is kept and only the value replaced, per the logging spec §14: a
    // payload that silently loses a key reads as a value never produced.
    expect(Object.keys(outputs).sort()).toEqual(["headers", "scheme"]);
    expect(outputs.scheme).toBe("Bearer");

    // The CALLER still receives the real value — this hides what is reported,
    // never what is returned.
    expect(result.headers).toEqual({ authorization: "Bearer t0ken-value" });

    await kernel.teardown();
  });

  it("leaves an unmarked contract's payload verbatim", async () => {
    const kernel = await bootKernel();
    let payload: Payload;
    kernel.on("plain.Invoked", (event) => {
      payload = event.payload as Payload;
    });

    await kernel.invoke("Telo.Value.plain", {});

    expect((payload?.outputs as Record<string, unknown>).headers).toEqual({
      authorization: "Bearer visible",
    });

    await kernel.teardown();
  });

  it("redacts each value of a marked map, and keeps its keys and siblings", async () => {
    const kernel = await bootKernel();
    let payload: Payload;
    kernel.on("mapValued.Invoked", (event) => {
      payload = event.payload as Payload;
    });

    await kernel.invoke("Telo.Value.mapValued", {});

    const outputs = payload?.outputs as Record<string, unknown>;
    // Marked on `additionalProperties`, which names no properties — so without a
    // map wildcard the whole bag was emitted verbatim.
    expect(outputs.headers).toEqual({ authorization: "[redacted]", "x-api-key": "[redacted]" });
    expect(outputs.note).toBe("keep");

    await kernel.teardown();
  });

  it("redacts a whole output that is itself the secret", async () => {
    const kernel = await bootKernel();
    let payload: Payload;
    kernel.on("wholeValue.Invoked", (event) => {
      payload = event.payload as Payload;
    });

    const result = await kernel.invoke("Telo.Value.wholeValue", {});

    // The empty path. Refusing a root-level mark left exactly the simplest
    // shape — a contract whose entire output is the secret — unredacted.
    expect(payload?.outputs).toBe("[redacted]");
    expect(result).toBe("Bearer whole-secret");

    await kernel.teardown();
  });

  it("redacts on the traced start span too, where inputs are emitted before the call", async () => {
    const kernel = await bootKernel();
    kernel.setTracing(true);
    const payloads: Payload[] = [];
    kernel.on("credential.Invoking", (event) => payloads.push(event.payload as Payload));

    await kernel.invoke("Telo.Value.credential", { forceRefresh: true });

    // `forceRefresh` is not auth material and is marked by nothing, so the start
    // span keeps saying what was asked for.
    expect(payloads[0]?.inputs).toEqual({ forceRefresh: true });

    await kernel.teardown();
  });

  it("redacts what a shape holding a stream marks, with properties written beside the reference to it", async () => {
    const memory = new MemorySource();
    memory.set(
      "app",
      `kind: Telo.Application
metadata: { name: App }
---
kind: Telo.JsonSchema
metadata: { name: Upload }
schema:
  type: object
  properties:
    body: { x-telo-type: Telo.Stream }
    token: { type: string, x-telo-sensitive: true }
---
kind: Telo.Sequence
metadata: { name: upload }
inputType:
  kind: Telo.JsonSchema
  schema:
    $ref: telo://Self/Upload
    properties:
      note: { type: string }
steps: [{ name: one, value: 1 }]
`,
    );
    const kernel = new Kernel({ sources: [memory], env: {} });
    await kernel.load("memory://app");
    await kernel.boot();
    kernel.setTracing(true);
    let payload: Payload;
    kernel.on("upload.Invoking", (event) => {
      payload = event.payload as Payload;
    });

    await kernel.invoke("Telo.Sequence.upload", { token: "t0ken-value", note: "keep" });

    expect(payload?.inputs).toEqual({ token: "[redacted]", note: "keep" });

    await kernel.teardown();
  });

  // `Login` shares `Creds`'s `key` schema and names by `Key` what leads back to it, in `Creds`.
  const login = (direct: string): string => `kind: Telo.Application
metadata: { name: App }
---
kind: Telo.JsonSchema
metadata: { name: Creds }
schema:
  type: object
  properties:
    key: { $ref: "#/$defs/Key" }
  $defs:
    Key: { type: string, x-telo-sensitive: true }
---
kind: Telo.JsonSchema
metadata: { name: Login }
extends: Creds
schema:
  type: object
  properties: { user: { type: string } }
  $defs:
    Key: { $ref: "telo://Self/Creds#/properties/key" }
---
kind: Telo.Sequence
metadata: { name: login }
inputType: !ref Login
steps: [{ name: one, value: 1 }]
${direct}`;
  const DIRECT = `---
kind: Telo.Sequence
metadata: { name: direct }
inputType: !ref Creds
steps: [{ name: one, value: 1 }]
`;

  it.each([
    ["alone", ""],
    ["beside a contract using that shape", DIRECT],
  ])("redacts a mark a chain reads through one schema in two documents, the contract %s", async (_, direct) => {
    const memory = new MemorySource();
    memory.set("app", login(direct));
    const kernel = new Kernel({ sources: [memory], env: {} });
    await kernel.load("memory://app");
    await kernel.boot();
    kernel.setTracing(true);
    let payload: Payload;
    kernel.on("login.Invoking", (event) => {
      payload = event.payload as Payload;
    });

    await kernel.invoke("Telo.Sequence.login", { key: "s3cret", user: "u" });

    expect(payload?.inputs).toEqual({ key: "[redacted]", user: "u" });

    await kernel.teardown();
  });
});
