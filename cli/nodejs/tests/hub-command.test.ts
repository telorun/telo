import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runAuthLogin, runAuthLogout, runAuthStatus } from "../src/commands/auth.js";
import { runHubLogin, runHubLogout, runHubStatus, type HubCommandContext } from "../src/commands/hub.js";
import { defaultDeployAccess } from "../src/deploy/control-plane-connection.js";
import { Output, installOutput } from "../src/output.js";
import { defaultCliServices, type CliServices } from "../src/share/cli-services.js";
import { RunnerSignIn } from "../src/sign-in/runner-sign-in.js";
import { FakeHub } from "./__fixtures__/hub/fake-hub.js";
import { FakeAccounts } from "./__fixtures__/sign-in/fake-accounts.js";

const KEY = "apk_live_Zm9vYmFy";
const HOLDER = { id: "acme-ci", keyId: "apk_7hD2mQ9x" };

let home: string;
let stdout: string[];
let stderr: string[];
let restoreOutput: () => void;
const hubs: FakeHub[] = [];

function captureOutput(format: "text" | "json" = "text"): void {
  restoreOutput?.();
  stdout = [];
  stderr = [];
  restoreOutput = installOutput(
    new Output({ format, stdout: { write: (c: string) => stdout.push(c) }, stderr: { write: (c: string) => stderr.push(c) }, env: {} }),
  );
}

const stderrText = () => stderr.join("");
const document = () => JSON.parse(stdout.join(""));
const storeFile = () => path.join(env().XDG_DATA_HOME!, "telo", "hub-credentials.json");
const stored = () => JSON.parse(fs.readFileSync(storeFile(), "utf8"));

/** The per-user directory of every platform inside the test's own. */
function env(more: Record<string, string> = {}): NodeJS.ProcessEnv {
  const data = process.platform === "darwin" ? path.join(home, "Library", "Application Support") : path.join(home, "data");
  return { HOME: home, XDG_DATA_HOME: data, LOCALAPPDATA: data, ...more };
}

/** A terminal that answers the prompt with `typed`. */
function context(typed: string | null, more: Record<string, string> = {}, send?: typeof fetch): HubCommandContext {
  const input = Object.assign(new PassThrough(), { isTTY: typed !== null });
  if (typed !== null) input.write(`${typed}\n`);
  return { env: env(more), input, stderr: { isTTY: true }, ...(send ? { fetch: send } : {}) };
}

/** Sends what is addressed to `address` to `hub` instead: the public hub, without the network. */
function standingFor(address: string, hub: FakeHub): typeof fetch {
  return (input, init) => fetch(String(input).replace(address, hub.url), init);
}

async function hub(options: Parameters<typeof FakeHub.start>[0] = { keys: { [KEY]: HOLDER } }): Promise<FakeHub> {
  const started = await FakeHub.start(options);
  hubs.push(started);
  return started;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "telo-hub-"));
  captureOutput();
  process.exitCode = undefined;
});

afterEach(async () => {
  restoreOutput();
  await Promise.all(hubs.splice(0).map((each) => each.close()));
  fs.rmSync(home, { recursive: true, force: true });
  process.exitCode = undefined;
});

describe("telo hub login", () => {
  it("with no address signs in to https://telo.sh, names it in the prompt and keeps the key for it", async () => {
    const publicHub = await hub();
    await runHubLogin({}, context(KEY, {}, standingFor("https://telo.sh", publicHub)));

    expect(process.exitCode).toBeUndefined();
    expect(stderrText()).toBe("API key for https://telo.sh (its operator issues one): \nSigned in to https://telo.sh as acme-ci (apk_7hD2mQ9x)\n");
    expect(stored()).toEqual({
      version: 1,
      hubs: { "https://telo.sh": { apiKey: KEY, keyId: HOLDER.keyId, expiresAt: null, signedInAt: expect.any(String) } },
    });
    if (process.platform !== "win32") expect(fs.statSync(storeFile()).mode & 0o777).toBe(0o600);
  });

  it("with no address signs in to TELO_HUB_URL and answers its document under -o json", async () => {
    const own = await hub();
    captureOutput("json");
    await runHubLogin({}, context(KEY, { TELO_HUB_URL: `${own.url}/` }));

    expect(document()).toEqual({
      ok: true,
      address: own.url,
      verified: true,
      principal: { type: "organization", id: "acme-ci" },
      keyId: HOLDER.keyId,
      scopes: ["register"],
      expiresAt: null,
    });
    expect(stderrText()).not.toContain(KEY);
  });

  it("keeps nothing of a key the hub refuses, and exits 1", async () => {
    const own = await hub();
    captureOutput("json");
    await runHubLogin({ address: own.url }, context("apk_revoked"));

    expect(process.exitCode).toBe(1);
    expect(document()).toMatchObject({ ok: false, address: own.url, problem: { code: "ERR_HUB_API_KEY_REFUSED" } });
    expect(fs.existsSync(storeFile())).toBe(false);
    expect(stderrText()).not.toContain("apk_revoked");
  });

  it.each([
    ["a hub that announces no sign-in", { older: true }, "ERR_HUB_SIGN_IN_UNSUPPORTED", 1],
    ["an address that serves no discovery document", { respond: () => ({ status: 404 }) }, "ERR_HUB_UNRECOGNIZED", 1],
    ["a hub that does not answer for now", { respond: () => ({ status: 503 }) }, "ERR_HUB_UNREACHABLE", 75],
  ])("asks for no key at %s", async (_what, options, code, status) => {
    const own = await hub(options);
    captureOutput("json");
    await runHubLogin({ address: own.url }, context(KEY));

    expect(document().problem.code).toBe(code);
    expect(process.exitCode).toBe(status);
    expect(stderrText()).not.toContain("API key for");
  });

  it("names `telo auth login` at an address that is no hub", async () => {
    const other = await hub({ respond: () => ({ status: 404 }) });
    await runHubLogin({ address: other.url }, context(KEY));
    expect(stderrText()).toContain(`telo auth login ${other.url}`);
  });

  it("is refused without a terminal, naming TELO_HUB_API_KEY, and sends nothing", async () => {
    const own = await hub();
    await runHubLogin({ address: own.url }, context(null));

    expect(process.exitCode).toBe(2);
    expect(stderrText()).toContain("TELO_HUB_API_KEY");
    expect(own.requests).toEqual([]);
  });

  it("is refused for plain http off this machine", async () => {
    await runHubLogin({}, context(KEY, { TELO_HUB_URL: "http://hub.acme.test" }));
    expect(process.exitCode).toBe(2);
  });
});

describe("telo hub logout", () => {
  it("forgets one hub's key, keeps the others and names the key that stays valid", async () => {
    const first = await hub();
    const second = await hub();
    await runHubLogin({ address: first.url }, context(KEY));
    await runHubLogin({ address: second.url }, context(KEY));
    const sent = first.requests.length;

    captureOutput();
    await runHubLogout({ address: first.url }, context(null));

    expect(Object.keys(stored().hubs)).toEqual([second.url]);
    expect(stderrText()).toContain(HOLDER.keyId);
    expect(first.requests).toHaveLength(sent);
    expect(process.exitCode).toBeUndefined();
  });
});

describe("telo hub status", () => {
  it("confirms each hub with its own key, from the environment before the kept sign-in", async () => {
    const first = await hub({ keys: { [KEY]: HOLDER, "key-ci": { id: "acme-env", keyId: "apk_env" } } });
    const second = await hub({ keys: { "key-two": { id: "acme-two", keyId: "apk_two" } } });
    await runHubLogin({ address: first.url }, context(KEY));
    first.requests.length = 0;

    captureOutput("json");
    await runHubStatus(context(null, { TELO_HUB_API_KEY: `${first.url}=key-ci\n${second.url}=key-two` }));

    expect(process.exitCode).toBeUndefined();
    expect(document().ok).toBe(true);
    expect(Object.fromEntries(document().hubs.map((entry: { address: string }) => [entry.address, entry]))).toMatchObject({
      [first.url]: { credential: "environment", verified: true, keyId: "apk_env" },
      [second.url]: { credential: "environment", verified: true, keyId: "apk_two" },
    });
    const sentTo = (each: FakeHub) => [...new Set(each.requests.map((request) => request.authorization).filter(Boolean))];
    expect(sentTo(first)).toEqual(["Bearer key-ci"]);
    expect(sentTo(second)).toEqual(["Bearer key-two"]);
  });

  it("shows a revoked key as a problem, keeps it, and exits 1", async () => {
    const own = await hub();
    await runHubLogin({ address: own.url }, context(KEY));
    delete own.keys[KEY];

    captureOutput("json");
    await runHubStatus(context(null));

    expect(process.exitCode).toBe(1);
    expect(document()).toMatchObject({
      ok: false,
      hubs: [{ address: own.url, credential: "sign-in", verified: false, keyId: HOLDER.keyId, problem: { code: "ERR_HUB_API_KEY_REFUSED" } }],
    });
    expect(Object.keys(stored().hubs)).toEqual([own.url]);
  });

  it("exits 75 when every failure is a hub that did not answer", async () => {
    const own = await hub();
    const { url } = own;
    await own.close();
    hubs.length = 0;
    captureOutput("json");
    await runHubStatus(context(null, { TELO_HUB_API_KEY: `${url}=${KEY}` }));

    expect(process.exitCode).toBe(75);
    expect(document().hubs[0].problem.code).toBe("ERR_HUB_UNREACHABLE");
  });

  it("is refused by a malformed TELO_HUB_API_KEY, quoting none of it", async () => {
    captureOutput("json");
    await runHubStatus(context(null, { TELO_HUB_API_KEY: "apk_bare_secret" }));

    expect(process.exitCode).toBe(2);
    expect(document()).toMatchObject({ ok: false, problem: { code: "ERR_HUB_API_KEY_INVALID" } });
    expect(stdout.join("") + stderrText()).not.toContain("apk_bare_secret");
  });
});

describe("the wrong command", () => {
  let accounts: FakeAccounts;
  let services: CliServices;

  beforeEach(async () => {
    accounts = await FakeAccounts.start();
    const own = env({ TELO_ACCOUNTS_URL: accounts.url, TELO_CLOUD_API_URL: "https://cloud.acme.test/api" });
    const signIn = new RunnerSignIn({ env: own, directory: path.join(env().XDG_DATA_HOME!, "telo") });
    services = { ...defaultCliServices(own), signIn, access: defaultDeployAccess(own, signIn) };
  });
  afterEach(() => accounts.close());

  it("`telo auth login` and `logout` given a hub's address name the `telo hub` command", async () => {
    const own = await hub();
    await runAuthLogin({ target: own.url }, services);
    expect(process.exitCode).toBe(1);
    expect(stderrText()).toContain(`telo hub login ${own.url}`);
    expect(stderrText()).toContain("ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED");

    process.exitCode = undefined;
    captureOutput();
    await runAuthLogout(services, own.url);
    expect(stderrText()).toContain(`telo hub logout ${own.url}`);
    expect(process.exitCode).toBeUndefined();
  });

  it("`telo auth status` points to `telo hub status` when a hub key is kept, its document and status unchanged", async () => {
    captureOutput("json");
    await runAuthStatus(services, services.access);
    const before = { document: stdout.join(""), status: process.exitCode };
    expect(stderrText()).not.toContain("telo hub status");

    const own = await hub();
    await runHubLogin({ address: own.url }, context(KEY));
    process.exitCode = undefined;
    captureOutput("json");
    await runAuthStatus(services, services.access);

    expect({ document: stdout.join(""), status: process.exitCode }).toEqual(before);
    expect(stderrText()).toContain("Hub sign-ins: telo hub status\n");
  });
});
