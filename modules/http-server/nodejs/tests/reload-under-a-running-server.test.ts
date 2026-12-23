import { Kernel, LocalFileSource } from "@telorun/kernel";
import { promises as fs } from "node:fs";
import { Agent, get } from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const MODULES = fileURLToPath(new URL("../../..", import.meta.url));
const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
});

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

const manifest = (dir: string, port: number, text: string) => `kind: Telo.Application
metadata: { name: Greeting }
imports: { Http: ${path.relative(dir, MODULES)}/http-server }
targets: [!ref server]
---
kind: Http.Server
metadata: { name: server }
listen: { address: 127.0.0.1, port: ${port} }
mounts: [{ path: /, mount: !ref api }]
---
kind: Http.Api
metadata: { name: api }
routes:
  - request: { path: /hello, method: GET }
    handler: !ref greet
    returns: [{ status: 200, content: { application/json: { body: !cel "result" } } }]
---
kind: Telo.Value
metadata: { name: greet }
value: { text: ${text} }
`;

/** The application `written` for the directory and port it gets, running its targets. */
async function running(written: (dir: string, port: number) => string) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-reload-")));
  undo.push(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "telo.yaml");
  const port = await freePort();
  await fs.writeFile(file, written(dir, port));
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {}, watchGeneration: "g1" });
  undo.push(() => kernel.teardown());
  await kernel.load(file);
  await kernel.boot();
  await kernel.runTargets();
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  undo.push(() => agent.destroy());
  return {
    kernel,
    port,
    rewrite: (next: (dir: string, port: number) => string) => fs.writeFile(file, next(dir, port)),
    /** One request, on the connection every other uses. */
    asked: (headers: Record<string, string> = {}) =>
      new Promise<{ status: number; body: string; reused: boolean }>((resolve, reject) => {
        const request = get({ host: "127.0.0.1", port, path: "/hello", agent, headers }, (response) => {
          let body = "";
          response.setEncoding("utf-8").on("data", (chunk) => (body += chunk));
          response.on("end", () => resolve({ status: response.statusCode!, body, reused: request.reusedSocket }));
        }).on("error", reject);
      }),
  };
}

it("answers from an edited handler on the connections it has, and says so on an open event stream", async () => {
  const { kernel, port, rewrite, asked } = await running((dir, at) => manifest(dir, at, "Hello"));
  const events = (await fetch(`http://127.0.0.1:${port}/_telo/live-reload/events`)).body!.getReader();
  const said = async () => new TextDecoder().decode((await events.read()).value);
  expect(await said()).toBe('event: hello\ndata: {"generation":"g1"}\n\n');
  expect(await asked()).toMatchObject({ body: '{"text":"Hello"}', reused: false });

  await rewrite((dir, at) => manifest(dir, at, "Hi"));
  expect(await kernel.reconcile({ watchGeneration: "g2" })).toEqual({ reinitialized: ["Telo.Value/greet"], removed: [] });
  expect(await said()).toBe('event: hello\ndata: {"generation":"g2"}\n\n');
  expect(await asked()).toMatchObject({ body: '{"text":"Hi"}', reused: true });
}, 120_000);

it("counts refused credentials against an edited budget, on the connections it has", async () => {
  const guarded = (limit: number) => (dir: string, port: number) => {
    const modules = path.relative(dir, MODULES);
    return `${manifest(dir, port, "Hello")
      .replace("/http-server }", `/http-server, AuthBasic: ${modules}/auth-basic, Identity: ${modules}/identity, Crypto: ${modules}/crypto, RateLimit: ${modules}/rate-limit, CacheMemory: ${modules}/cache-memory }`)
      .replace(
        "mounts: [{ path: /, mount: !ref api }]",
        `mounts:
  - path: /
    mount: !ref api
    authentication:
      throttle: { budget: !ref guesses }
      verifiers:
        - verifier:
            kind: AuthBasic.Verifier
            realm: acme
            passwords:
              kind: Identity.PasswordVerifier
              hasher: { kind: Crypto.PasswordHash, algorithm: bcrypt }
              lookups: [{ kind: Identity.DeclaredUsers, users: { ann: { passwordHash: "$2a$04$bWQ5OzYiRTH.LdL6b33ZJuPX1wW1ae1I6UZ2AOsrVwTEZZpEt2lUy" } } }]
          from: { kind: Http.FromAuthorization, schemes: [Basic] }`,
      )}---
kind: CacheMemory.Store
metadata: { name: counters }
---
kind: RateLimit.Budget
metadata: { name: guesses }
store: !ref counters
limit: ${limit}
window: 10m
`;
  };
  const { kernel, rewrite, asked } = await running(guarded(1));
  const guessed = () => asked({ authorization: `Basic ${Buffer.from("ann:wrong").toString("base64")}` });
  expect([(await guessed()).status, (await guessed()).status]).toEqual([401, 429]);

  await rewrite(guarded(3));
  expect(await kernel.reconcile()).toEqual({ reinitialized: ["RateLimit.Budget/guesses"], removed: [] });
  expect(await guessed()).toMatchObject({ status: 401, reused: true });
}, 120_000);
