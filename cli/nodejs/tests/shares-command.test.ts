import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { main } from "../src/cli.js";
import { runSharesDelete, runSharesList } from "../src/commands/shares.js";
import { Output, installOutput } from "../src/output.js";
import { userAppDirectory } from "../src/desktop/desktop-app-directory.js";
import { DeployCredentialsFile, grantKey, type DeployGrant } from "../src/deploy/deploy-credentials-file.js";
import { defaultCliServices } from "../src/share/cli-services.js";
import { DpopKey } from "../src/sign-in/dpop-key.js";
import { FAKE_ISSUER, FakeRunner, runnerIdentity, TestCredentialProvider } from "./__fixtures__/share/fake-runner.js";

const LIMITS = { maxPerOwner: 10, maxConnectedPerOwner: 3, retentionSeconds: 604800 };
const SHARES = [
  { id: "p7d2wqe4r6tb", name: "demo", application: "WebhookDemo", connected: true, lastActiveAt: "2026-11-13T10:42:07Z" },
  { id: "k3xqz2m7ahc4", name: "6f1c2a9e-4b7d-4e0a-9c3f-2d8e5b1a7c40", application: "WebhookDemo", connected: false, lastActiveAt: "2026-11-13T10:41:15Z" },
];

let stdout: string[];
let stderr: string[];
let restore: () => void;
let state: string;
const saved = new Map<string, string | undefined>();

beforeEach(() => {
  // The default wiring reads the sign-in store of telo's per-user state directory.
  state = fs.mkdtempSync(path.join(os.tmpdir(), "telo-shares-"));
  for (const name of ["XDG_DATA_HOME", "HOME", "LOCALAPPDATA", "TELO_ACCOUNTS_URL", "TELO_RUNNER_URL", "TELO_SHARE_CONTROL_PLANE"]) {
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
  process.env.XDG_DATA_HOME = state;
  process.env.HOME = state;
  process.env.LOCALAPPDATA = state;
  stdout = [];
  stderr = [];
  restore = installOutput(
    new Output({ format: "text", stdout: { write: (c: string) => stdout.push(c) }, stderr: { write: (c: string) => stderr.push(c) }, env: {} }),
  );
  process.exitCode = undefined;
});

afterEach(() => {
  restore();
  for (const [name, value] of saved) value === undefined ? delete process.env[name] : (process.env[name] = value);
  fs.rmSync(state, { recursive: true, force: true });
  process.exitCode = undefined;
});

const signedIn = (credentials = new TestCredentialProvider()) => ({ ...defaultCliServices(), credentialsFor: () => credentials });

describe("telo shares", () => {
  it("lists the caller's shares as a table, signing the request", async () => {
    const runner = await FakeRunner.start({ shares: LIMITS, respond: (r) => (r.method === "GET" && r.url === "/v1/shares" ? { status: 200, body: { shares: SHARES } } : undefined) });
    await runSharesList({ controlPlane: runner.url }, signedIn());
    await runner.close();
    expect(stdout.join("")).toBe(
      [
        "ID            NAME                                  APPLICATION  CONNECTED  LAST ACTIVE",
        "p7d2wqe4r6tb  demo                                  WebhookDemo  yes        2026-11-13T10:42:07Z",
        "k3xqz2m7ahc4  6f1c2a9e-4b7d-4e0a-9c3f-2d8e5b1a7c40  WebhookDemo  no         2026-11-13T10:41:15Z",
        "",
      ].join("\n"),
    );
    expect(runner.requests.map((request) => request.path)).toEqual(["/.well-known/telo-deploy", "/runner/v1/capabilities", "/runner/v1/shares"]);
    expect(runner.requests.at(-1)!.headers.authorization).toBe("DPoP test-access-token");
    expect(process.exitCode).toBeUndefined();
  });

  it("sends a request again once with the nonce the control plane asks for", async () => {
    const runner = await FakeRunner.start({ shares: LIMITS, dpopNonce: "n-7", respond: (r) => (r.url === "/v1/shares" ? { status: 200, body: { shares: [] } } : undefined) });
    await runSharesList({ controlPlane: runner.url }, signedIn());
    await runner.close();
    const sent = runner.requests.filter((request) => request.url === "/v1/shares");
    expect(sent).toHaveLength(2);
    expect(process.exitCode).toBeUndefined();
  });

  it("deletes a share, and reads the control plane's Problem for an unknown one", async () => {
    const runner = await FakeRunner.start({
      shares: LIMITS,
      respond: (r) =>
        r.method === "DELETE" && r.url === "/v1/shares/k3xqz2m7ahc4"
          ? { status: 204 }
          : { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found", detail: `no share ${r.url.split("/").pop()}` } },
    });
    await runSharesDelete({ id: "k3xqz2m7ahc4", controlPlane: runner.url }, signedIn());
    expect(stdout.join("")).toBe("Deleted share k3xqz2m7ahc4\n");
    stdout.length = 0;
    await runSharesDelete({ id: "nope", controlPlane: runner.url }, signedIn());
    await runner.close();
    expect(stdout.join("")).toBe("");
    expect(stderr.join("")).toContain("not_found: no share nope");
    expect(process.exitCode).toBe(1);
  });

  it("refuses a control plane that offers no shares, for both verbs, and one that serves no runner protocol", async () => {
    const runner = await FakeRunner.start();
    const bare = await FakeRunner.start({ noRunner: true });
    await runSharesList({ controlPlane: runner.url }, signedIn());
    await runSharesDelete({ id: "k3xqz2m7ahc4", controlPlane: runner.url }, signedIn());
    await runSharesList({ controlPlane: bare.url }, signedIn());
    await runner.close();
    await bare.close();
    const refusal = `ERR_SHARE_CONTROL_PLANE_UNSUPPORTED: ${runner.url} offers no shares\n`;
    expect(stderr.join("")).toContain(refusal);
    expect(stderr.join("").split(refusal)).toHaveLength(3);
    expect(stderr.join("")).toContain(`ERR_SHARE_CONTROL_PLANE_UNSUPPORTED: ${bare.url} serves no runner protocol, so it offers no shares\n`);
    expect(process.exitCode).toBe(1);
  });

  it.each([
    ["names another resource than the address", (url: string) => runnerIdentity(url.replace("127.0.0.1", "localhost"))],
    ["accepts another issuer than its discovery names", (url: string) => runnerIdentity(url, "https://accounts.other.test")],
    ["accepts no ES256", (url: string) => ({ ...runnerIdentity(url), dpop_signing_alg_values_supported: ["EdDSA"] })],
  ])("recognizes no control plane whose identity %s, and asks for no credential", async (_why, identity) => {
    const runner = await FakeRunner.start({ shares: LIMITS, identity });
    const credentials = new TestCredentialProvider();
    await runSharesList({ controlPlane: runner.url }, signedIn(credentials));
    await runner.close();
    expect(credentials.requests).toEqual([]);
    expect(stderr.join("")).toContain(`ERR_SHARE_CONTROL_PLANE_UNRECOGNIZED: ${runner.url} is no control plane this telo recognizes: `);
    expect(stderr.join("")).toContain("Nothing was sent to it.");
    expect(process.exitCode).toBe(1);
  });

  it("recognizes no host whose discovery is unreadable, and asks for no credential", async () => {
    const host = await FakeRunner.start({ shares: LIMITS, noDiscovery: true });
    const credentials = new TestCredentialProvider();
    await runSharesList({ controlPlane: host.url }, signedIn(credentials));
    await host.close();
    expect(credentials.requests).toEqual([]);
    expect(host.requests.map((request) => request.path)).toEqual(["/.well-known/telo-deploy"]);
    expect(stderr.join("")).toContain(`ERR_SHARE_CONTROL_PLANE_UNRECOGNIZED: ${host.url} is no control plane this telo recognizes: `);
    expect(process.exitCode).toBe(1);
  });

  it("signs with the sign-in made for telo-cli, whichever client the control plane lists first", async () => {
    const runner = await FakeRunner.start({ shares: LIMITS, clients: ["studio", "telo-cli"], respond: (r) => (r.url === "/v1/shares" ? { status: 200, body: { shares: [] } } : undefined) });
    const grant = (clientId: string): DeployGrant => ({
      issuer: FAKE_ISSUER,
      clientId,
      dpopKey: DpopKey.generate().jwk,
      refreshToken: null,
      resources: { [runner.url]: runner.url },
      account: null,
      accessTokens: { [runner.url]: { token: `access-${clientId}`, tokenType: "DPoP", expiresAt: new Date(Date.now() + 3_600_000).toISOString() } },
      signedInAt: new Date().toISOString(),
    });
    await new DeployCredentialsFile(userAppDirectory("telo")!).update((document) => ({
      document: { ...document, grants: Object.fromEntries(["studio", "telo-cli"].map((clientId) => [grantKey(FAKE_ISSUER, clientId), grant(clientId)])) },
      result: undefined,
    }));
    await runSharesList({ controlPlane: runner.url }, defaultCliServices());
    await runner.close();
    expect(runner.requests.at(-1)!.headers.authorization).toBe("DPoP access-telo-cli");
    expect(process.exitCode).toBeUndefined();
  });

  it("is refused for a sign-in under the default wiring", async () => {
    const runner = await FakeRunner.start({ shares: LIMITS });
    await runSharesList({ controlPlane: runner.url }, defaultCliServices());
    await runner.close();
    expect(stderr.join("")).toContain(`ERR_SHARE_SIGN_IN_REQUIRED: sharing through ${runner.url} needs an account sign-in there\n  run: telo auth login ${runner.url}\n`);
  });

  it("goes to the control plane TELO_SHARE_CONTROL_PLANE names, and passes over loopback sign-ins", async () => {
    const a = await FakeRunner.start({ shares: LIMITS, respond: (r) => (r.url === "/v1/shares" ? { status: 200, body: { shares: [] } } : undefined) });
    const b = await FakeRunner.start({ shares: LIMITS });
    const file = new DeployCredentialsFile(userAppDirectory("telo")!);
    const grant = (address: string, issuer: string): DeployGrant => ({
      issuer,
      clientId: "telo-cli",
      dpopKey: { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" },
      refreshToken: null,
      resources: { [address]: address },
      account: null,
      accessTokens: {},
      signedInAt: new Date(0).toISOString(),
    });
    const keep = async (...grants: DeployGrant[]) =>
      file.update((document) => ({ document: { ...document, grants: Object.fromEntries(grants.map((one) => [grantKey(one.issuer, `${one.clientId}-${Object.keys(one.resources)[0]}`), { ...one, clientId: `${one.clientId}-${Object.keys(one.resources)[0]}` }])) }, result: undefined }));
    // Both fakes are loopback addresses, so neither sign-in is a candidate; the variable names one.
    await keep(grant(a.url, "https://accounts.acme.test"), grant(b.url, "https://accounts.acme.test"));
    process.env.TELO_SHARE_CONTROL_PLANE = a.url;
    stderr.length = 0;
    process.exitCode = undefined;
    await runSharesList({}, signedIn());
    expect(a.requests.some((request) => request.path === "/runner/v1/shares")).toBe(true);
    expect(b.requests).toEqual([]);
    await a.close();
    await b.close();
  });

  it("refuses the removed spellings as usage errors naming the replacement, and contacts no host", async () => {
    const runner = await FakeRunner.start({ shares: LIMITS });
    const refused = (args: string[], env: Record<string, string> = {}) => {
      const written: string[] = [];
      const write = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string) => written.push(chunk)) as never);
      Object.assign(process.env, env);
      process.exitCode = undefined;
      try {
        main(args);
      } finally {
        write.mockRestore();
        for (const name of Object.keys(env)) delete process.env[name];
      }
      return { status: process.exitCode as number | undefined, text: written.join("") };
    };
    const runnerFlag = refused(["shares", "list", "--runner", runner.url]);
    expect(runnerFlag.status).toBe(2);
    expect(runnerFlag.text).toMatch(/--runner was removed: use --control-plane <address>\n$/);
    const shareRunner = refused(["run", "--share", "--share-runner", runner.url, "x.yaml"]);
    expect(shareRunner.status).toBe(2);
    expect(shareRunner.text).toMatch(/--share-runner was removed: use --share-control-plane <address>\n$/);
    const bare = refused(["run", "--share-control-plane", runner.url, "x.yaml"]);
    expect(bare.status).toBe(2);
    expect(bare.text).toMatch(/--share-control-plane needs --share\n$/);

    // The parser's middleware swapped the ambient Output for one over the process streams.
    installOutput(new Output({ format: "text", stdout: { write: (c: string) => stdout.push(c) }, stderr: { write: (c: string) => stderr.push(c) }, env: {} }));
    process.env.TELO_RUNNER_URL = runner.url;
    await runSharesList({}, signedIn());
    expect(process.exitCode).toBe(2);
    expect(stderr.join("")).toContain("TELO_RUNNER_URL was removed: sharing goes through a control plane; name it with TELO_SHARE_CONTROL_PLANE or --control-plane <address>");
    await runner.close();
    expect(runner.requests).toEqual([]);
  });
});
