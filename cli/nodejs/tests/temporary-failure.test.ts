import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { check } from "../src/commands/check.js";
import { Output, installOutput } from "../src/output.js";
import { defaultTransportRegistry, Kernel } from "@telorun/kernel";
import { EXIT_TEMPORARY } from "../src/exit-status.js";
import { ManifestSourceFailure, type GraphLoadError } from "@telorun/analyzer";
import { diagnosticsStatus, failureStatus } from "../src/temporary-failure.js";

/** The exit status of a registry read by what the registry answers: a remote
 *  that is unreachable or answers 429 / 5xx is temporary, anything else is not. */
let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function statusOfRead(answer: number | "closed"): Promise<number> {
  server = createServer((_req, res) => {
    res.writeHead(answer === "closed" ? 200 : answer).end();
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  if (answer === "closed") {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  }
  try {
    await defaultTransportRegistry().listVersions(`oci://127.0.0.1:${port}/acme/mod`);
  } catch (error) {
    return failureStatus(error);
  }
  throw new Error("the read did not fail");
}

describe("exit status of a failed registry read", () => {
  it("is 75 when the registry cannot be reached", async () => {
    expect(await statusOfRead("closed")).toBe(EXIT_TEMPORARY);
  });

  it.each([429, 500, 503])("is 75 when the registry answers %i", async (status) => {
    expect(await statusOfRead(status)).toBe(EXIT_TEMPORARY);
  });

  it.each([400, 401, 403])("is 1 when the registry answers %i", async (status) => {
    expect(await statusOfRead(status)).toBe(1);
  });
});

describe("exit status of an unreachable import", () => {
  const location = "https://modules.test/acme/mod.yaml";
  const tlsCause = new TypeError("fetch failed", {
    cause: Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }),
  });
  const refusedCause = new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
  });
  const loadError = (cause: unknown): GraphLoadError => ({
    url: location,
    source: location,
    fromSource: "/app/telo.yaml",
    alias: "Mod",
    sourceFailure: "unreachable",
    error: new ManifestSourceFailure("unreachable", location, { cause }),
  });
  const diagnostic = {
    data: { filePath: "/app/telo.yaml", path: "imports.Mod", sourceFailure: "unreachable" },
  };

  it("is 75 when the host refused the connection", () => {
    expect(failureStatus(loadError(refusedCause).error)).toBe(EXIT_TEMPORARY);
    expect(diagnosticsStatus([diagnostic], [loadError(refusedCause)])).toBe(EXIT_TEMPORARY);
  });

  it("is 1 when the cause is a TLS refusal", () => {
    expect(failureStatus(loadError(tlsCause).error)).toBe(1);
    expect(diagnosticsStatus([diagnostic], [loadError(tlsCause)])).toBe(1);
  });
});

describe("exit status of `telo check` over an import the host answers with an error", () => {
  async function statusOfCheck(answer: number, scheme: "http" | "oci"): Promise<number | string | undefined> {
    server = createServer((_req, res) => {
      res.writeHead(answer).end();
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const source = scheme === "http" ? `http://127.0.0.1:${port}/foo/telo.yaml` : `oci://127.0.0.1:${port}/foo@1.0.0`;
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "telo-check-remote-"));
    const previous = process.exitCode;
    const restore = installOutput(
      new Output({
        format: "text",
        stdout: { isTTY: false, write: () => true },
        stderr: { isTTY: false, write: () => true },
        env: {},
      }),
    );
    try {
      fs.writeFileSync(
        path.join(scratch, "telo.yaml"),
        `kind: Telo.Application\nmetadata: { name: App }\nimports:\n  Foo: ${source}\n`,
      );
      process.exitCode = undefined;
      await check({ paths: [scratch], cacheWrite: false });
      return process.exitCode;
    } finally {
      restore();
      process.exitCode = previous;
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }

  it.each(["http", "oci"] as const)("is 75 over %s when the host answers 429 or 503", async (scheme) => {
    expect(await statusOfCheck(429, scheme)).toBe(EXIT_TEMPORARY);
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    expect(await statusOfCheck(503, scheme)).toBe(EXIT_TEMPORARY);
  });

  it.each(["http", "oci"] as const)("is 1 over %s when the host answers 404", async (scheme) => {
    expect(await statusOfCheck(404, scheme)).toBe(1);
  });
});

it("is 75 for an entry whose host cannot be reached, read along the load refusal's cause", async () => {
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const { port } = closed.address() as AddressInfo;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  const refused = await new Kernel({ env: {}, sources: [] })
    .load(`http://127.0.0.1:${port}/telo.yaml`, { cacheDir: null })
    .catch((e: unknown) => e);
  expect(refused).toMatchObject({ code: "ERR_MANIFEST_READ_FAILED" });
  expect(failureStatus(refused)).toBe(EXIT_TEMPORARY);
});
