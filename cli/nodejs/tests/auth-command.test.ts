import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import yargs from "yargs";

import { authCommand, loginCommand, logoutCommand, runAuthLogin, runAuthLogout, runAuthStatus } from "../src/commands/auth.js";
import { main } from "../src/cli.js";
import { runSharesList } from "../src/commands/shares.js";
import { listen, TenRequestHost } from "@telorun/deploy-protocol/fixture-host";
import { connectControlPlane, defaultDeployAccess } from "../src/deploy/control-plane-connection.js";
import { DeployCredentialsFile } from "../src/deploy/deploy-credentials-file.js";
import { Output, installOutput } from "../src/output.js";
import { defaultCliServices, type CliServices } from "../src/share/cli-services.js";
import { controlPlaneCredentials } from "../src/share/control-plane-credentials.js";
import type { BrowserOpener } from "../src/sign-in/authorization-flows.js";
import { SignInError } from "../src/sign-in/sign-in-error.js";
import { RunnerSignIn, type SignInStatus } from "../src/sign-in/runner-sign-in.js";
import { FakeRunner } from "./__fixtures__/share/fake-runner.js";
import { FakeAccounts } from "./__fixtures__/sign-in/fake-accounts.js";

const LIMITS = { maxPerOwner: 10, maxConnectedPerOwner: 3, retentionSeconds: 604800 };
const CLOUD = "https://cloud.acme.test/api";

let directory: string;
let accounts: FakeAccounts;
let runner: FakeRunner;
let stdout: string[];
let stderr: string[];
let restoreOutput: () => void;
const savedEnv = new Map<string, string | undefined>();

function captureOutput(format: "text" | "json"): void {
  restoreOutput?.();
  stdout = [];
  stderr = [];
  restoreOutput = installOutput(
    new Output({ format, stdout: { write: (c: string) => stdout.push(c) }, stderr: { write: (c: string) => stderr.push(c) }, env: {} }),
  );
}

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "telo-auth-"));
  accounts = await FakeAccounts.start();
  runner = await FakeRunner.start({
    shares: LIMITS,
    issuer: accounts.url,
    respond: (request) => (request.method === "GET" && request.url === "/v1/shares" ? { status: 200, body: { shares: [] } } : undefined),
  });
  captureOutput("text");
  for (const [name, value] of Object.entries({ TELO_ACCOUNTS_URL: accounts.url, TELO_CLOUD_API_URL: CLOUD })) {
    savedEnv.set(name, process.env[name]);
    process.env[name] = value;
  }
  process.exitCode = undefined;
});

afterEach(async () => {
  restoreOutput();
  for (const [name, value] of savedEnv) value === undefined ? delete process.env[name] : (process.env[name] = value);
  savedEnv.clear();
  await accounts.close();
  await runner.close();
  fs.rmSync(directory, { recursive: true, force: true });
  process.exitCode = undefined;
});

/** A browser that follows the authorization redirect, and one that cannot be opened. */
function browsers(): { follows: BrowserOpener; fails: BrowserOpener } {
  return { follows: (url) => void fetch(url).then((response) => response.text()), fails: (url, onFailure) => onFailure("exit status 3") };
}

/** Services over the test's store; the browser follows the authorization redirect unless `browser` says otherwise. */
function services(options: { browser?: BrowserOpener; fetch?: typeof fetch } = {}): CliServices {
  const env = { TELO_ACCOUNTS_URL: accounts.url, TELO_CLOUD_API_URL: CLOUD, DISPLAY: ":0" };
  const signIn = new RunnerSignIn({ env, directory, openBrowser: browsers().follows });
  const access = { ...defaultDeployAccess(env, signIn), openBrowser: options.browser ?? browsers().follows, ...(options.fetch ? { fetch: options.fetch } : {}) };
  return { ...defaultCliServices(env), signIn, access, credentialsFor: (controlPlane) => controlPlaneCredentials(controlPlane, access) };
}

const stderrText = () => stderr.join("");
const json = (): SignInStatus => JSON.parse(stdout.join("")) as SignInStatus;

describe("telo auth", () => {
  it("signs in through the browser and says who and what the sign-in covers", async () => {
    const all = services();
    await runAuthLogin({}, all);
    expect(stderrText()).toMatch(new RegExp(`Opening your browser to sign in to ${accounts.url}\\. If it does not open, visit:\\n  ${accounts.url}/oauth2/authorize\\?`));
    expect(stderrText()).toContain(`Signed in to ${accounts.url} as alice\n`);
    expect(process.exitCode).toBeUndefined();

    captureOutput("text");
    await runAuthStatus(all);
    expect(stderrText()).toBe(`Signed in to ${accounts.url} as alice\n  cloud ${CLOUD}\n`);
    expect(process.exitCode).toBeUndefined();
  });

  it("signs in with a device code on request, and answers the status document under -o json", async () => {
    captureOutput("json");
    const login = runAuthLogin({ deviceCode: true }, services());
    const code = await until(() => /enter the code (ABCD-\d+)/.exec(stderrText())?.[1]);
    accounts.approveDevice(code);
    await login;

    expect(stderrText()).toContain(`open ${accounts.url}/device and enter the code ${code}`);
    expect(accounts.authorizations).toEqual([]);
    expect(JSON.parse(stdout.join(""))).toEqual({
      ok: true,
      signedIn: true,
      issuer: accounts.url,
      account: { sub: "usr_alice", username: "alice" },
      resources: { cloud: CLOUD },
      verified: true,
    });
    expect(process.exitCode).toBeUndefined();
  });

  it("serves a control plane offering oauth with the Cloud sign-in credentials.json keeps, authorizing nothing new", async () => {
    const all = services();
    await runAuthLogin({}, all);
    const authorized = accounts.authorizations.length + accounts.deviceAuthorizations.length;
    const proofs: string[] = [];
    const served = await listen((address) => {
      const host = new TenRequestHost({ address }, () => ({ authorization: [{ type: "oauth", issuer: accounts.url, clientId: "telo-cli", resource: CLOUD, scopes: ["openid", "offline_access"] }] }));
      const handle = host.handle.bind(host);
      // The fixture reads only Bearer deploy tokens: a DPoP-bound access token stands for its admin here.
      host.handle = async (request: Request) => {
        const authorization = request.headers.get("authorization") ?? "";
        if (!authorization.startsWith("DPoP access-")) return handle(request);
        proofs.push(request.headers.get("dpop") ?? "");
        const headers = new Headers(request.headers);
        headers.set("authorization", `Bearer ${host.token}`);
        return handle(new Request(request.url, { method: request.method, headers }));
      };
      return host;
    });
    try {
      const credentials = new DeployCredentialsFile(directory);
      const controlPlane = await connectControlPlane(served.address, { env: {}, credentials, signIn: all.signIn });
      expect((await controlPlane.call("getAccess")).body.role).toBe("admin");
      expect(proofs).toHaveLength(1);
      expect(accounts.authorizations.length + accounts.deviceAuthorizations.length).toBe(authorized);
      expect((await credentials.read()).grants).toEqual({});
    } finally {
      await served.close();
    }
  });

  it("names the account by its subject when it has no username", async () => {
    await accounts.close();
    accounts = await FakeAccounts.start({ account: { sub: "usr_bob" } });
    process.env.TELO_ACCOUNTS_URL = accounts.url;
    await runAuthLogin({}, services());
    expect(stderrText()).toContain(`Signed in to ${accounts.url} as usr_bob\n`);
  });

  it("exits 1 for a login that fails, with ERR_SIGN_IN_FAILED", async () => {
    const all = services();
    accounts.rotateNonce();
    await accounts.close();
    await runAuthLogin({}, all);
    expect(stderrText()).toMatch(/error ERR_SIGN_IN_FAILED: /);
    expect(process.exitCode).toBe(1);
  });

  it("writes the status document, with the problem, for a failed login and a failed logout under -o json", async () => {
    const all = services();
    captureOutput("json");
    accounts.rotateNonce();
    await runAuthLogin({ deviceCode: true }, { ...all, signIn: Object.assign(Object.create(all.signIn), { login: async () => { throw new SignInError("ERR_SIGN_IN_FAILED", "denied"); } }) });
    expect(JSON.parse(stdout.join(""))).toEqual({
      ok: false,
      signedIn: false,
      issuer: accounts.url,
      account: null,
      resources: null,
      verified: false,
      problem: { code: "ERR_SIGN_IN_FAILED", message: "denied" },
    });

    await all.signIn.login({ signal: new AbortController().signal, onEvent: () => {} });
    captureOutput("json");
    await runAuthLogout({ ...all, signIn: Object.assign(Object.create(all.signIn), { logout: async () => { throw new SignInError(undefined, "store locked"); } }) });
    expect(JSON.parse(stdout.join(""))).toEqual({ ok: false, signedIn: true, issuer: accounts.url, problem: { code: null, message: "store locked" } });
  });

  it("exits 1 from status when signed out or when accounts cannot confirm it, and 0 when it does", async () => {
    const all = services();
    await runAuthStatus(all);
    expect(stderrText()).toBe(`Not signed in to ${accounts.url}\n  run: telo auth login\n`);
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    captureOutput("json");
    await runAuthStatus(all);
    expect(json()).toEqual({ ok: false, signedIn: false, issuer: accounts.url, account: null, resources: null, verified: false, controlPlanes: [] });

    process.exitCode = undefined;
    captureOutput("text");
    accounts.accessTokenTtl = 10;
    await runAuthLogin({}, all);
    captureOutput("text");
    process.exitCode = undefined;
    await accounts.close();
    await runAuthStatus(all);
    expect(stderrText()).toContain(`Signed in to ${accounts.url} as alice`);
    expect(stderrText()).toMatch(/error: could not reach /);
    expect(process.exitCode).toBe(1);
  });

  it("signs out, says so when there is nothing to sign out of, and exits 1 only when the revoke failed", async () => {
    const all = services();
    await runAuthLogin({}, all);
    captureOutput("text");
    await runAuthLogout(all);
    expect(stderrText()).toBe(`Signed out of ${accounts.url} (was alice)\n`);
    expect(accounts.grants[0]!.revoked).toBe(true);

    captureOutput("text");
    await runAuthLogout(all);
    expect(stderrText()).toBe(`Not signed in to ${accounts.url}; nothing to sign out of.\n`);
    expect(process.exitCode).toBeUndefined();

    await runAuthLogin({}, all);
    accounts.revokeStatus = 503;
    captureOutput("text");
    await runAuthLogout(all);
    expect(stderrText()).toContain("error ERR_SIGN_IN_REVOKE_FAILED: signed out on this machine");
    expect(process.exitCode).toBe(1);
  });

  it("warns, and still succeeds, when a second login cannot revoke the first", async () => {
    const all = services();
    await runAuthLogin({}, all);
    accounts.revokeStatus = 503;
    captureOutput("json");
    await runAuthLogin({}, all);
    expect(stderrText()).toContain("warning ERR_SIGN_IN_REVOKE_FAILED: signed in, but the earlier sign-in");
    expect(json()).toMatchObject({ ok: true, signedIn: true, problem: { code: "ERR_SIGN_IN_REVOKE_FAILED" } });
    expect(process.exitCode).toBeUndefined();
  });

  it("is one command under telo auth login / logout and telo login / logout", async () => {
    const calls: string[] = [];
    const signIn = {
      issuer: "https://accounts.acme.test",
      login: async (options: { deviceCode?: boolean }) => {
        calls.push(`login ${options.deviceCode ?? false}`);
        return { ok: true, signedIn: true, issuer: "https://accounts.acme.test", account: { sub: "s", username: null }, resources: null, verified: true };
      },
      logout: async () => {
        calls.push("logout");
        return { outcome: "not-signed-in", issuer: "https://accounts.acme.test" };
      },
    } as unknown as RunnerSignIn;
    const fake = { ...defaultCliServices(), signIn } as CliServices;
    for (const args of [["auth", "login", "--device-code"], ["login", "--device-code"], ["auth", "logout"], ["logout"]]) {
      await authCommand(fake)(loginCommand(fake)(logoutCommand(fake)(yargs(args)))).parseAsync();
      calls.push("|");
    }
    expect(calls).toEqual([
      "login true", "|",
      "login true", "|",
      "logout", "|",
      "logout", "|",
    ]);
  });
});

describe("the sign-in offered at a terminal", () => {
  const terminal = (answer: string, tty = true) => {
    const stdin = Object.assign(new PassThrough(), { isTTY: tty });
    stdin.write(answer);
    return { stdin: stdin as unknown as NodeJS.ReadStream, stderr: { isTTY: tty } };
  };

  it("signs in to the control plane on Enter and carries the command on", async () => {
    await runSharesList({ controlPlane: runner.url }, services(), terminal("\n"));
    expect(stderrText()).toContain(`Sign in to ${runner.url} now? [Y/n] `);
    expect(stderrText()).toContain(`Signed in to ${runner.url} as alice (admin)\n`);
    expect(runner.requests.some((request) => request.url === "/v1/shares" && request.headers.authorization?.startsWith("DPoP "))).toBe(true);
    expect(stdout.join("")).toContain("ID");
    expect(process.exitCode).toBeUndefined();
    const grants = Object.values((await new DeployCredentialsFile(directory).read()).grants);
    expect(grants.map((grant) => Object.keys(grant.resources))).toEqual([[runner.url]]);
  });

  it("refuses with the hint on no, without --no-input or without a terminal, and never starts a login", async () => {
    const hint = `ERR_SHARE_SIGN_IN_REQUIRED: sharing through ${runner.url} needs an account sign-in there\n  run: telo auth login ${runner.url}\n`;

    await runSharesList({ controlPlane: runner.url }, services(), terminal("n\n"));
    expect(stderrText()).toContain(`Sign in to ${runner.url} now? [Y/n] `);
    expect(stderrText()).toContain(hint);
    expect(process.exitCode).toBe(1);

    for (const [argv, streams] of [[{ input: false }, terminal("\n")], [{}, terminal("\n", false)]] as const) {
      captureOutput("text");
      process.exitCode = undefined;
      await runSharesList({ controlPlane: runner.url, ...argv }, services(), streams);
      expect(stderrText()).not.toContain("now? [Y/n]");
      expect(stderrText()).toContain(hint);
      expect(process.exitCode).toBe(1);
    }
    expect(accounts.authorizations).toEqual([]);
  });

  it("exits 1 with what telo auth login reports when the login it was offered fails", async () => {
    const all = services({
      browser: browsers().fails,
      fetch: async (input, init) => {
        if (String(input).endsWith("/oauth2/device/code")) return new Response(JSON.stringify({ error: "access_denied" }), { status: 400 });
        return fetch(input, init);
      },
    });
    await runSharesList({ controlPlane: runner.url }, all, terminal("y\n"));
    expect(stderrText()).toMatch(/error ERR_SIGN_IN_FAILED: /);
    expect(process.exitCode).toBe(1);
  });
});

describe("the removed runner spelling of telo auth login", () => {
  it("is refused as a usage error that says telo auth login <address> signs in to a control plane", () => {
    const written: string[] = [];
    const write = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string) => written.push(chunk)) as never);
    try {
      main(["auth", "login", "--runner", "https://runner.acme.internal"]);
    } finally {
      write.mockRestore();
    }
    expect(process.exitCode).toBe(2);
    expect(written.join("")).toMatch(/--runner was removed: `telo auth login <address>` signs in to a control plane\n$/);
  });
});

async function until<T>(read: () => T | undefined): Promise<T> {
  for (let attempt = 0; attempt < 500; attempt++) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting");
}
