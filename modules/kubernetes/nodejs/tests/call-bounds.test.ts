import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCancellationSource, ManualClock, type ResourceContext } from "@telorun/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClusterConnection } from "../src/cluster-connection.js";

// A call is bounded and cancellable. These cases are not expressible in a manifest test: the
// bound is 30 s of the kernel's clock, which a test advances rather than waits out. The API
// server is a real HTTPS server on loopback that accepts a request and never answers.
const TLS = new URL("../../tests/__fixtures__/tls/", import.meta.url);

let directory: string;
let server: Server;
let arrived: Promise<void>;
let release: (() => unknown) | undefined;
let clock: ManualClock;
let connection: ClusterConnection;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "kubernetes-call-"));
  const tokenFile = join(directory, "token");
  await writeFile(tokenFile, "a-token\n");
  let signalArrival!: () => void;
  arrived = new Promise((resolve) => (signalArrival = resolve));
  server = createServer(
    { key: await readFile(new URL("server.key", TLS)), cert: await readFile(new URL("server.pem", TLS)) },
    () => signalArrival(),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };

  clock = new ManualClock(0);
  const ctx = {
    resolveNeed: () => ({
      fields: {
        server: `https://127.0.0.1:${port}`,
        namespace: "shop",
        caCertificate: readFileSync(new URL("ca.pem", TLS), "utf8"),
        tokenFile,
      },
    }),
    effect: (_reason: string, body: (input: undefined) => Promise<{ inverse?: () => unknown }>) => body(undefined),
    createCancellationSource: () => createCancellationSource(clock),
  } as unknown as ResourceContext;
  connection = new ClusterConnection({ metadata: { name: "shop" } }, ctx);
  const opened = (await connection.init(ctx)) as unknown as { inverse?: () => unknown };
  release = opened.inverse;
});

afterEach(async () => {
  await release?.();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(directory, { recursive: true });
});

describe("a call to the API server", () => {
  it("is unavailable once 30 seconds pass on the clock without an answer", async () => {
    const outcome = expect(connection.call({ method: "GET", path: "/api/v1" })).rejects.toMatchObject({
      code: "ERR_KUBERNETES_UNAVAILABLE",
      message: expect.stringMatching(/did not answer within 30 s$/),
    });
    await arrived;
    clock.advance(29_999);
    clock.advance(1);
    await outcome;
  });

  it("is cancelled with the caller's cancellation, not reported as unavailable", async () => {
    const caller = createCancellationSource(clock);
    const outcome = expect(connection.call({ method: "GET", path: "/api/v1" }, caller.context)).rejects.toMatchObject({
      code: "ERR_INVOKE_CANCELLED",
    });
    await arrived;
    caller.cancel("stop");
    await outcome;
  });
});
