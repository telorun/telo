import { Kernel, LocalFileSource } from "@telorun/kernel";
import * as fs from "node:fs/promises";
import { Agent, get } from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const MODULES = fileURLToPath(new URL("../../..", import.meta.url));

/** An application running `Child` and answering the state its instance reports. */
const PARENT = `kind: Telo.Application
metadata: { name: Parent }
imports: { App: ${MODULES}app, Http: ${MODULES}http-server }
ports: { http: { env: PORT, protocol: http, default: 0 } }
targets: [!ref web, !ref server]
---
kind: App.Instance
metadata: { name: web }
source: ./child
ports: { http: 0 }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts: [{ path: /, mount: !ref api }]
---
kind: Http.Api
metadata: { name: api }
routes:
  - request: { path: /status, method: GET }
    returns:
      - status: 200
        content:
          application/json:
            body: { port: !cel "resources.web.status.ports.http", exitCode: !cel "resources.web.status.exitCode" }
`;

const CHILD = `kind: Telo.Application
metadata: { name: Child }
imports: { Http: ${MODULES}http-server }
variables: { place: { env: PLACE, type: string, default: here } }
ports: { http: { env: PORT, protocol: http, default: 0 } }
targets: [!ref server]
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts: [{ path: /, mount: !ref api }]
---
kind: Http.Api
metadata: { name: api }
routes:
  - request: { path: /, method: GET }
    handler: !ref greet
    returns:
      - status: 200
        content:
          application/json:
            body: { said: !cel "result.said", place: !cel "variables.place" }
---
kind: Telo.Value
metadata: { name: greet }
value: { said: hello }
`;

const undo: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
});

/** Reads `path` over one kept-open connection, answering whether it was reused. */
function client() {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  undo.push(async () => agent.destroy());
  return (port: number, at: string) =>
    new Promise<{ body: unknown; reused: boolean }>((resolve, reject) => {
      const request = get({ host: "127.0.0.1", port, path: at, agent }, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => resolve({ body: JSON.parse(Buffer.concat(chunks).toString()), reused: request.reusedSocket }));
      });
      request.on("error", reject);
    });
}

describe("App.Instance under a reconcile", () => {
  it("keeps running while its application takes an edit, and is started anew when its application must be", async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-app-reconcile-")));
    undo.push(() => fs.rm(dir, { recursive: true, force: true }));
    const child = path.join(dir, "child", "telo.yaml");
    await fs.mkdir(path.dirname(child));
    await fs.writeFile(path.join(dir, "telo.yaml"), PARENT);
    await fs.writeFile(child, CHILD);

    const kernel = new Kernel({ sources: [new LocalFileSource()], env: {}, watchGeneration: "g1" });
    undo.push(() => kernel.teardown());
    await kernel.load(path.join(dir, "telo.yaml"));
    await kernel.boot();
    await kernel.runTargets();

    const own = kernel.getResolvedPorts().find(({ name }) => name === "http")!.port;
    const read = client();
    const status = async () => (await read(own, "/status")).body as { port: number; exitCode: number | null };
    const before = await status();
    expect(before.exitCode).toBeNull();
    const web = client();
    expect(await web(before.port, "/")).toEqual({ body: { said: "hello", place: "here" }, reused: false });

    await fs.writeFile(child, CHILD.replace("said: hello", "said: hi"));
    expect(await kernel.reconcile({ watchGeneration: "g2" })).toEqual({ reinitialized: ["Telo.Value/web/greet"], removed: [] });
    expect(await web(before.port, "/")).toEqual({ body: { said: "hi", place: "here" }, reused: true });
    expect(await status()).toEqual(before);

    await fs.writeFile(child, CHILD.replace("default: here", "default: there"));
    // The routes reading the instance's status are rebuilt with it.
    const { reinitialized } = await kernel.reconcile({ watchGeneration: "g3" });
    expect(reinitialized).toContain("App.Instance/web");
    // What the stopped application exited with is not this one's state.
    const after = await status();
    expect(after.exitCode).toBeNull();
    expect((await client()(after.port, "/")).body).toEqual({ said: "hello", place: "there" });
  }, 180_000);
});
