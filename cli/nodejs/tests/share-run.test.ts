import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ShareTunnel, ShareTunnelEnding, ShareTunnelOptions, SharePort } from "@telorun/share-tunnel";

import { run, type RunArgv } from "../src/commands/run.js";
import { createLogger } from "../src/logger.js";
import { createOpenUrlHook } from "../src/open-url-hook.js";
import { Output, installOutput } from "../src/output.js";
import { defaultCliServices, type StartShareTunnel } from "../src/share/cli-services.js";
import { userAppDirectory } from "../src/desktop/desktop-app-directory.js";
import { SHARE_NAMES_FILE } from "../src/share/share-names.js";
import { controlPlaneCredentials } from "../src/share/control-plane-credentials.js";
import { defaultDeployAccess } from "../src/deploy/control-plane-connection.js";
import { accountAddressesOf, DEFAULT_SHARE_CONTROL_PLANE, selectShareControlPlane } from "../src/share/share-control-plane-address.js";
import { ShareSession } from "../src/share/share-session.js";
import { takeShare } from "../src/share/take-share.js";
import { RunnerSignIn } from "../src/sign-in/runner-sign-in.js";
import { terminalSignInOffer } from "../src/sign-in/sign-in-offer.js";
import { FakeRunner, TestCredentialProvider } from "./__fixtures__/share/fake-runner.js";
import { FakeAccounts } from "./__fixtures__/sign-in/fake-accounts.js";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__/share");
const APP = path.join(FIXTURES, "app");
const SHARE = {
  id: "k3xqz2m7ahc4",
  application: "WebhookDemo",
  publicUrlTemplate: "https://{port}-k3xqz2m7ahc4.telorun.test",
  publicUrlSecondaryTemplate: "https://{label}--{port}-k3xqz2m7ahc4.telorun.test",
  tunnelUrl: "wss://tunnel.telorun.test/v1/shares/k3xqz2m7ahc4/tunnel",
};
const LIMITS = { maxPerOwner: 10, maxConnectedPerOwner: 3, retentionSeconds: 604800 };
const HOST_VALUES = ["TELO_HOST_PUBLIC_URL_TEMPLATE", "TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE"];

/** A tunnel the test drives: the ports it was told, and when and how it ends. */
function fakeTunnel() {
  const started: ShareTunnelOptions[] = [];
  const ports: SharePort[][] = [];
  const endings: Array<(ending: ShareTunnelEnding) => void> = [];
  const startTunnel: StartShareTunnel = (options) => {
    started.push(options);
    const ended = new Promise<ShareTunnelEnding>((resolve) => endings.push(resolve));
    const tunnel: ShareTunnel = {
      setPorts: (next) => void ports.push([...next]),
      close: async () => endings.forEach((end) => end({ outcome: "closed" })),
      ended,
    };
    return tunnel;
  };
  return {
    started,
    ports,
    end: (ending: ShareTunnelEnding) => endings.forEach((end) => end(ending)),
    startTunnel,
    loadTunnel: async () => startTunnel,
  };
}

let stderr: string[];
let restoreOutput: () => void;
let state: string;
const saved = new Map<string, string | undefined>();

beforeEach(() => {
  stderr = [];
  restoreOutput = installOutput(
    new Output({ format: "text", stdout: { write: () => true }, stderr: { write: (c: string) => stderr.push(c) }, env: {} }),
  );
  state = fs.mkdtempSync(path.join(os.tmpdir(), "telo-share-"));
  for (const name of ["XDG_DATA_HOME", "HOME", "LOCALAPPDATA", "TELO_NEED_SITE__URL", "TELO_RUNNER_URL", "TELO_SHARE_CONTROL_PLANE", "TELO_ACCOUNTS_URL", ...HOST_VALUES]) {
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
  process.env.XDG_DATA_HOME = state;
  process.env.HOME = state;
  process.env.LOCALAPPDATA = state;
  process.exitCode = undefined;
});

afterEach(() => {
  restoreOutput();
  for (const [name, value] of saved) value === undefined ? delete process.env[name] : (process.env[name] = value);
  fs.rmSync(state, { recursive: true, force: true });
  process.exitCode = undefined;
});

const text = () => stderr.join("");
const runArgv = (extra: Partial<RunArgv>): RunArgv => ({
  path: APP,
  verbose: false,
  debug: false,
  open: true,
  watch: false,
  cacheWrite: false,
  input: false,
  ...extra,
});

async function sharingRunner(onShare?: (name: string) => void) {
  return FakeRunner.start({
    shares: LIMITS,
    respond: (request) => {
      if (request.method !== "POST" || request.url !== "/v1/shares") return undefined;
      const { name } = request.body as { name: string };
      onShare?.(name);
      return { status: 201, body: { ...SHARE, name } };
    },
  });
}

describe("telo run --share before boot", () => {
  it("refuses a control plane that offers no shares before it asks for any credential", async () => {
    const runner = await FakeRunner.start();
    const credentials = new TestCredentialProvider();
    const taken = await takeShare({ manifest: APP, name: "", controlPlane: runner.url, env: process.env, services: { ...defaultCliServices(), credentialsFor: () => credentials }, log: createLogger(false) });
    await runner.close();
    expect(taken).toBe("refused");
    expect(credentials.requests).toEqual([]);
    expect(text()).toContain(`ERR_SHARE_CONTROL_PLANE_UNSUPPORTED: ${runner.url} offers no shares`);
    expect(process.exitCode).toBe(1);
  });

  it("refuses a root declaring Telo.DesktopHost", async () => {
    const taken = await takeShare({ manifest: path.join(FIXTURES, "desktop"), name: "", controlPlane: undefined, env: process.env, services: defaultCliServices(), log: createLogger(false) });
    expect(taken).toBe("refused");
    expect(text()).toContain("ERR_SHARE_APP_UNSUPPORTED: Hello declares Telo.DesktopHost, whose window admission answers every visitor 403");
  });

  it("refuses a root with no tcp port", async () => {
    const taken = await takeShare({ manifest: path.join(FIXTURES, "no-ports"), name: "", controlPlane: undefined, env: process.env, services: defaultCliServices(), log: createLogger(false) });
    expect(taken).toBe("refused");
    expect(text()).toContain("ERR_SHARE_APP_UNSUPPORTED: CliTool declares no tcp port");
  });

  it("refuses a root whose only tcp port is a provisioner's", async () => {
    const taken = await takeShare({ manifest: path.join(FIXTURES, "provisioner-only"), name: "", controlPlane: undefined, env: process.env, services: defaultCliServices(), log: createLogger(false) });
    expect(taken).toBe("refused");
    expect(text()).toContain("ERR_SHARE_APP_UNSUPPORTED: Broker declares no tcp port that can be shared");
  });

  it("refuses a public address need naming a provisioner's port", async () => {
    const taken = await takeShare({ manifest: path.join(FIXTURES, "provisioner-address"), name: "", controlPlane: undefined, env: process.env, services: defaultCliServices(), log: createLogger(false) });
    expect(taken).toBe("refused");
    expect(text()).toContain("ERR_SHARE_APP_UNSUPPORTED: Broker declares the address need site on port provisioner");
  });

  it.each(HOST_VALUES)("refuses a run with %s set", async (name) => {
    process.env[name] = "https://{label}.dev.acme.test";
    const taken = await takeShare({ manifest: APP, name: "", controlPlane: undefined, env: process.env, services: defaultCliServices(), log: createLogger(false) });
    expect(taken).toBe("refused");
    expect(text()).toContain(`ERR_SHARE_HOST_VALUE_CONFLICT: ${name} is set; --share is the host of this run's public addresses`);
  });

  it("answers sign-in required with the default wiring, naming the command", async () => {
    const runner = await FakeRunner.start({ shares: LIMITS });
    const taken = await takeShare({ manifest: APP, name: "", controlPlane: runner.url, env: process.env, services: defaultCliServices(), log: createLogger(false) });
    await runner.close();
    expect(taken).toBe("refused");
    expect(text()).toContain(`ERR_SHARE_SIGN_IN_REQUIRED: sharing through ${runner.url} needs an account sign-in there\n  run: telo auth login ${runner.url}\n`);
  });

  it("offers to sign in at a terminal, and creates the share once signed in, before any kernel is built", async () => {
    const accounts = await FakeAccounts.start();
    const identified = await FakeRunner.start({
      shares: LIMITS,
      issuer: accounts.url,
      respond: (request) => (request.method === "POST" && request.url === "/v1/shares" ? { status: 201, body: { ...SHARE, name: "demo" } } : undefined),
    });
    const env = { TELO_ACCOUNTS_URL: accounts.url, DISPLAY: ":0" };
    const signIn = new RunnerSignIn({ env, directory: path.join(state, "sign-in") });
    // A browser that follows the authorization redirect, on every OS.
    const access = { ...defaultDeployAccess(env, signIn), openBrowser: (url: string) => void fetch(url).then((response) => response.text()) };
    const stdin = Object.assign(new PassThrough(), { isTTY: true });
    stdin.write("\n");
    const services = { ...defaultCliServices(), signIn, access, credentialsFor: (controlPlane: Parameters<typeof controlPlaneCredentials>[0]) => controlPlaneCredentials(controlPlane, access), loadTunnel: fakeTunnel().loadTunnel };

    const taken = await takeShare({
      manifest: APP,
      name: "demo",
      controlPlane: identified.url,
      env: process.env,
      services,
      log: createLogger(false),
      offer: terminalSignInOffer({ stdin: stdin as unknown as NodeJS.ReadStream, stderr: { isTTY: true } }),
    });
    const created = identified.requests.find((request) => request.method === "POST");
    await identified.close();
    await accounts.close();

    expect(text()).toContain(`Sign in to ${identified.url} now? [Y/n] `);
    expect(text()).toContain(`Signed in to ${identified.url} as alice, usr_alice (admin)`);
    expect(taken).toBeInstanceOf(ShareSession);
    expect(created!.headers.authorization).toMatch(/^DPoP /);
    expect(process.exitCode).toBeUndefined();
    await (taken as ShareSession).close();
  }, 60_000);

  it("refuses with the provider's own words when it cannot answer", async () => {
    const runner = await FakeRunner.start({ shares: LIMITS });
    const credentials = { credential: async () => ({ outcome: "unavailable" as const, message: "the token endpoint answered 503" }) };
    const taken = await takeShare({ manifest: APP, name: "", controlPlane: runner.url, env: process.env, services: { ...defaultCliServices(), credentialsFor: () => credentials }, log: createLogger(false) });
    await runner.close();
    expect(taken).toBe("refused");
    expect(text()).toMatch(/error: the token endpoint answered 503\n$/);
  });

  it("surfaces the runner's own refusal of a share", async () => {
    const runner = await FakeRunner.start({
      shares: LIMITS,
      respond: () => ({ status: 429, body: { type: "about:blank", title: "Too many shares", status: 429, code: "too_many_shares", detail: "this control plane keeps at most 10 shares per owner; delete one with telo shares delete <id>" } }),
    });
    const services = { ...defaultCliServices(), credentialsFor: () => new TestCredentialProvider() };
    const taken = await takeShare({ manifest: APP, name: "", controlPlane: runner.url, env: process.env, services, log: createLogger(false) });
    await runner.close();
    expect(taken).toBe("refused");
    expect(text()).toContain("too_many_shares: this control plane keeps at most 10 shares per owner");
  });

  it("chooses the control plane by flag, then TELO_SHARE_CONTROL_PLANE, then the only non-loopback account sign-in, then the public one", () => {
    const pick = (flag: string | undefined, env: NodeJS.ProcessEnv, accountAddresses: string[]) =>
      selectShareControlPlane({ flag, flagName: "--share-control-plane", env, accountAddresses });
    const env = { TELO_SHARE_CONTROL_PLANE: "https://env.test" };
    expect(pick("https://FLAG.test/", env, ["https://held.test"])).toEqual({ address: "https://flag.test", source: "flag" });
    expect(pick(undefined, env, ["https://held.test"])).toEqual({ address: "https://env.test", source: "environment" });
    expect(pick(undefined, {}, ["https://held.test", "https://held.test/"])).toEqual({ address: "https://held.test", source: "sign-in" });
    expect(pick(undefined, {}, [])).toEqual({ address: DEFAULT_SHARE_CONTROL_PLANE, source: "default" });
    expect(DEFAULT_SHARE_CONTROL_PLANE).toBe("https://cp.telo.run");
    // A sign-in to this computer's own control plane is no place to share through.
    const loopback = ["http://localhost:7600", "http://dev.localhost:7600", "http://127.0.0.1:7600", "http://127.8.0.2", "http://[::1]:7600"];
    expect(pick(undefined, {}, loopback)).toEqual({ address: DEFAULT_SHARE_CONTROL_PLANE, source: "default" });
    expect(pick(undefined, {}, [...loopback, "https://held.test"])).toEqual({ address: "https://held.test", source: "sign-in" });
    expect(() => pick(undefined, {}, ["https://a.test", "https://b.test"])).toThrow(/signed in to more than one control plane \(https:\/\/a.test, https:\/\/b.test\).*--share-control-plane <address> or TELO_SHARE_CONTROL_PLANE/);
  });

  it("counts only an OAuth grant as an account sign-in, never a deploy token", () => {
    const grant = { issuer: "https://accounts.test", clientId: "telo-cli", resources: { "http://127.0.0.1:7600": "http://127.0.0.1:7600" } };
    const document = {
      version: 1 as const,
      controlPlanes: { "http://127.0.0.1:7601": { token: "tsc_x", expiresAt: null, signedInAt: "" } },
      grants: {},
    };
    expect(accountAddressesOf(document)).toEqual([]);
    expect(accountAddressesOf({ ...document, grants: { k: grant as never } })).toEqual(["http://127.0.0.1:7600"]);
  });
});

describe("telo run --share", () => {
  // First among the runs: once a kernel has booted in this process, it hides every need variable from `process.env`.
  it("lists a Telo.PublicUrl the environment sets as not shared, and keeps its value", async () => {
    process.env.TELO_NEED_SITE__URL = "https://hooks.acme.test";
    const runner = await sharingRunner();
    const services = { ...defaultCliServices(), credentialsFor: () => new TestCredentialProvider(), loadTunnel: fakeTunnel().loadTunnel };
    await run(runArgv({ share: "", shareControlPlane: runner.url }), services);
    await runner.close();
    expect(text()).toContain(
      [
        "  http   8080      https://8080-k3xqz2m7ahc4.telorun.test",
        "  admin  9090      https://9090-k3xqz2m7ahc4.telorun.test",
        "  stats  8125/udp  not shared: udp",
        "  site             https://hooks.acme.test                 not shared: set by TELO_NEED_SITE__URL",
      ].join("\n"),
    );
  }, 60_000);

  it("boots with the share's templates as host values, signs each request, and prints what is shared", async () => {
    const names: string[] = [];
    const runner = await sharingRunner((name) => names.push(name));
    const tunnel = fakeTunnel();
    const credentials = new TestCredentialProvider();
    await run(runArgv({ share: "", shareControlPlane: runner.url }), { ...defaultCliServices(), credentialsFor: () => credentials, loadTunnel: tunnel.loadTunnel });
    await runner.close();

    expect(text()).toContain(
      [
        `Shared through ${runner.url} (share k3xqz2m7ahc4):`,
        "  http   8080      https://8080-k3xqz2m7ahc4.telorun.test  site",
        "  admin  9090      https://9090-k3xqz2m7ahc4.telorun.test",
        "  stats  8125/udp  not shared: udp",
      ].join("\n"),
    );
    expect(tunnel.started[0]).toMatchObject({ tunnelUrl: SHARE.tunnelUrl, resource: runner.url });
    expect(tunnel.ports).toEqual([[{ name: "http", port: 8080, hosts: [] }, { name: "admin", port: 9090, hosts: [] }]]);

    const [discovery, capabilities, created] = runner.requests;
    expect(discovery!.path).toBe("/.well-known/telo-deploy");
    expect(capabilities!.path).toBe("/runner/v1/capabilities");
    expect(capabilities!.headers.authorization).toBeUndefined();
    expect(created!.body).toEqual({ name: names[0], application: "WebhookDemo" });
    expect(names[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(created!.headers.authorization).toBe("DPoP test-access-token");
    const proof = JSON.parse(Buffer.from(String(created!.headers.dpop).split(".")[1]!, "base64url").toString());
    expect(proof).toMatchObject({ htm: "POST", htu: `${runner.url}/runner/v1/shares` });
  }, 60_000);

  it("mints one name per real manifest path, and sends --share=<name> as given", async () => {
    const names: string[] = [];
    const runner = await sharingRunner((name) => names.push(name));
    const services = { ...defaultCliServices(), credentialsFor: () => new TestCredentialProvider(), loadTunnel: fakeTunnel().loadTunnel };
    const copy = path.join(state, "copy");
    fs.cpSync(APP, copy, { recursive: true });
    const take = (manifest: string, name: string) =>
      takeShare({ manifest, name, controlPlane: runner.url, env: process.env, services, log: createLogger(false) });
    for (const [manifest, name] of [[APP, ""], [APP, ""], [copy, ""], [APP, "demo"]] as const) {
      const taken = await take(manifest, name);
      expect(taken).not.toBe("refused");
      for (const host of HOST_VALUES) delete process.env[host];
    }
    await runner.close();
    expect(names[0]).toBe(names[1]);
    expect(names[2]).not.toBe(names[0]);
    expect(names[3]).toBe("demo");
    const kept = JSON.parse(fs.readFileSync(path.join(userAppDirectory("telo") ?? "", SHARE_NAMES_FILE), "utf8")) as Record<string, string>;
    expect(Object.values(kept).sort()).toEqual([names[0], names[2]].sort());
  }, 60_000);

  it("ends the run with status 1 when the share is lost", async () => {
    const runner = await sharingRunner();
    const tunnel = fakeTunnel();
    const services = {
      ...defaultCliServices(),
      credentialsFor: () => new TestCredentialProvider(),
      loadTunnel: async (): Promise<StartShareTunnel> => (options) => {
        const started = tunnel.startTunnel(options);
        queueMicrotask(() => tunnel.end({ outcome: "lost", reason: "superseded", code: 4409, detail: "" }));
        return started;
      },
    };
    try {
      await run(runArgv({ share: "", shareControlPlane: runner.url }), services);
    } finally {
      await runner.close();
    }
    expect(process.exitCode).toBe(1);
    expect(text()).toContain("ERR_SHARE_LOST: share k3xqz2m7ahc4 was taken over by another run");
  }, 60_000);
});

describe("the share session", () => {
  const kernelOf = (
    ports: Array<{ name: string; port: number; protocol?: string; transport?: "tcp" | "udp"; exposure?: "network" | "local" }>,
  ) => ({
    getResolvedPorts: () =>
      ports.map((port) => ({ protocol: "http", transport: "tcp" as const, exposure: "network" as const, ...port })),
  });

  it("tunnels no local port and names it in the table", () => {
    const tunnel = fakeTunnel();
    const session = new ShareSession({ ...SHARE, name: "n" }, "https://runner.test", LIMITS, { credentials: new TestCredentialProvider(), startTunnel: tunnel.startTunnel });
    session.loaded(kernelOf([{ name: "http", port: 8080 }, { name: "admin", port: 9090, exposure: "local" }]));
    expect(tunnel.ports).toEqual([[{ name: "http", port: 8080, hosts: [] }]]);
    expect(text()).toContain("  admin  9090  not shared: local");
  });

  it("tunnels no provisioner port and names it in the table", () => {
    const tunnel = fakeTunnel();
    const session = new ShareSession({ ...SHARE, name: "n" }, "https://runner.test", LIMITS, { credentials: new TestCredentialProvider(), startTunnel: tunnel.startTunnel });
    session.loaded(kernelOf([{ name: "http", port: 8080 }, { name: "provisioner", port: 8099, protocol: "telo.run/provisioner+http" }]));
    expect(tunnel.ports).toEqual([[{ name: "http", port: 8080, hosts: [] }]]);
    expect(text()).toContain("  provisioner  8099  not shared: provisioner protocol");
  });

  it("announces the ports on every load and prints only what a reload added", () => {
    const tunnel = fakeTunnel();
    const session = new ShareSession({ ...SHARE, name: "n" }, "https://runner.test", LIMITS, { credentials: new TestCredentialProvider(), startTunnel: tunnel.startTunnel });
    session.loaded(kernelOf([{ name: "http", port: 8080 }]));
    session.loaded(kernelOf([{ name: "http", port: 8080 }, { name: "metrics", port: 9100 }]));
    expect(tunnel.ports).toEqual([[{ name: "http", port: 8080, hosts: [] }], [{ name: "http", port: 8080, hosts: [] }, { name: "metrics", port: 9100, hosts: [] }]]);
    expect(text()).toBe(
      [
        "Shared through https://runner.test (share k3xqz2m7ahc4):",
        "  http  8080  https://8080-k3xqz2m7ahc4.telorun.test",
        "Reloaded: now also sharing",
        "  metrics  9100  https://9100-k3xqz2m7ahc4.telorun.test",
        "",
      ].join("\n"),
    );
  });

  it("words the tunnel's warnings, and says when the share is back", () => {
    const tunnel = fakeTunnel();
    new ShareSession({ ...SHARE, name: "n" }, "https://runner.test", LIMITS, { credentials: new TestCredentialProvider(), startTunnel: tunnel.startTunnel });
    const emit = tunnel.started[0]!.onEvent!;
    emit({ type: "warning", reason: "credential-refused", detail: "", code: 4401 });
    emit({ type: "connected", epoch: 1, reconnect: true, afterWarning: true });
    emit({ type: "warning", reason: "owner-limit", detail: "", code: 4429 });
    emit({ type: "warning", reason: "runner-capacity", detail: "", code: 4503 });
    emit({ type: "connected", epoch: 1, reconnect: true, afterWarning: true });
    expect(text()).toBe(
      [
        "warning: https://runner.test refused the share's credential; visitors get 503 until you run:",
        "  telo auth login https://runner.test",
        "Share k3xqz2m7ahc4 reconnected.",
        "warning: you already have 3 shares connected on https://runner.test; retrying (visitors get 503 meanwhile)",
        "warning: https://runner.test is at its connected-share capacity; retrying (visitors get 503 meanwhile)",
        "Share k3xqz2m7ahc4 reconnected.",
        "",
      ].join("\n"),
    );
  });

  it("turns a relay with no generation we offer into ERR_SHARE_CONTROL_PLANE_UNSUPPORTED", async () => {
    const tunnel = fakeTunnel();
    const session = new ShareSession({ ...SHARE, name: "n" }, "https://runner.test", LIMITS, { credentials: new TestCredentialProvider(), startTunnel: tunnel.startTunnel });
    const refusals: string[] = [];
    session.onFailure((refusal) => refusals.push(`${refusal.refusalCode}: ${refusal.message}`));
    tunnel.end({ outcome: "runner-unsupported", offered: ["telo-share-1"], cause: "no-subprotocol", detail: "" });
    await Promise.resolve();
    await Promise.resolve();
    expect(refusals).toEqual(["ERR_SHARE_CONTROL_PLANE_UNSUPPORTED: https://runner.test speaks no tunnel generation this telo offers (telo-share-1)"]);
  });

  it("words a protocol error as one and carries the cause, never a generation mismatch", async () => {
    const tunnel = fakeTunnel();
    const session = new ShareSession({ ...SHARE, name: "n" }, "https://runner.test", LIMITS, { credentials: new TestCredentialProvider(), startTunnel: tunnel.startTunnel });
    let lines: string[] = [];
    session.onFailure((refusal) => (lines = refusal.lines("error")));
    tunnel.end({ outcome: "runner-unsupported", offered: ["telo-share-1"], cause: "protocol-error", detail: "a binary message over 1048576 bytes" });
    await Promise.resolve();
    await Promise.resolve();
    expect(lines).toEqual([
      "error ERR_SHARE_CONTROL_PLANE_UNSUPPORTED: the tunnel to https://runner.test ended on a protocol error",
      "  a binary message over 1048576 bytes",
    ]);
  });

  it("warns once per distinct local forwarding failure until the port answers again", () => {
    const tunnel = fakeTunnel();
    new ShareSession({ ...SHARE, name: "n" }, "https://runner.test", LIMITS, { credentials: new TestCredentialProvider(), startTunnel: tunnel.startTunnel });
    const emit = tunnel.started[0]!.onEvent!;
    emit({ type: "forward-failed", port: 8080, message: "connect ECONNREFUSED 127.0.0.1:8080" });
    emit({ type: "forward-failed", port: 8080, message: "connect ECONNREFUSED 127.0.0.1:8080" });
    emit({ type: "forward-failed", port: 8080, message: "Parse Error" });
    emit({ type: "forward-recovered", port: 8080 });
    emit({ type: "forward-failed", port: 8080, message: "Parse Error" });
    expect(text()).toBe(
      [
        "warning: share k3xqz2m7ahc4: port 8080: connect ECONNREFUSED 127.0.0.1:8080",
        "warning: share k3xqz2m7ahc4: port 8080: Parse Error",
        "warning: share k3xqz2m7ahc4: port 8080: Parse Error",
        "",
      ].join("\n"),
    );
  });

  it("announces the secondary hosts of each shared port, and none the environment supplies", () => {
    const tunnel = fakeTunnel();
    const session = new ShareSession({ ...SHARE, name: "n" }, "https://runner.test", LIMITS, { credentials: new TestCredentialProvider(), startTunnel: tunnel.startTunnel }, { CUSTOM_URL: "https://app.acme.test" });
    session.loaded({
      getResolvedPorts: () => [
        {
          name: "http",
          port: 8080,
          protocol: "http",
          transport: "tcp" as const,
          exposure: "network" as const,
          publicUrls: [
            { need: "site", host: "8080-k3xqz2m7ahc4.telorun.test" },
            { need: "admin", host: "admin--8080-k3xqz2m7ahc4.telorun.test" },
            { need: "again", host: "admin--8080-k3xqz2m7ahc4.telorun.test" },
            { need: "custom", host: "app.acme.test" },
          ],
        },
      ],
      needTable: { environment: [{ path: ["custom"], fields: { url: { env: "CUSTOM_URL" } } }] } as never,
    });
    expect(tunnel.ports).toEqual([[{ name: "http", port: 8080, hosts: ["admin--8080-k3xqz2m7ahc4.telorun.test"] }]]);
  });

  describe("opening the application's pages", () => {
    const connected = { type: "connected" as const, epoch: 1, reconnect: false, afterWarning: false };
    function sharing() {
      const tunnel = fakeTunnel();
      const session = new ShareSession({ ...SHARE, name: "n" }, "https://runner.test", LIMITS, { credentials: new TestCredentialProvider(), startTunnel: tunnel.startTunnel });
      session.loaded(kernelOf([{ name: "http", port: 8080 }, { name: "stats", port: 8125, transport: "udp" }]));
      const opened: string[] = [];
      const asked: string[] = [];
      const tty = { isTTY: true };
      const hook = createOpenUrlHook({ stdin: tty, stderr: tty, emit: (url) => asked.push(url), open: (url) => session.open(url, (address) => opened.push(address)) })!;
      return { tunnel, session, opened, asked, hook, emit: tunnel.started[0]!.onEvent! };
    }

    it("opens a shared port's page at the share's address, once, when the tunnel first connects", () => {
      const { hook, opened, asked, emit, session } = sharing();
      hook("http://localhost:8080/ui?tab=1#top");
      expect(opened).toEqual([]);
      emit(connected);
      expect(opened).toEqual(["https://8080-k3xqz2m7ahc4.telorun.test/ui?tab=1#top"]);
      session.loaded(kernelOf([{ name: "http", port: 8080 }]));
      hook("http://localhost:8080/ui?tab=1#top");
      emit({ ...connected, reconnect: true });
      expect(opened).toHaveLength(1);
      hook("http://localhost:8080/other");
      expect(opened[1]).toBe("https://8080-k3xqz2m7ahc4.telorun.test/other");
      expect(asked).toEqual(["http://localhost:8080/ui?tab=1#top", "http://localhost:8080/ui?tab=1#top", "http://localhost:8080/other"]);
    });

    it.each([
      "http://localhost:9999/",
      "http://localhost:8125/",
      "https://localhost:8080/",
      "http://u:p@localhost:8080/",
      "https://auth.acme.test/consent?x=a%20b",
    ])("opens %s as asked, without waiting for the tunnel", (url) => {
      const { hook, opened } = sharing();
      hook(url);
      expect(opened).toEqual([url]);
    });

    it("judges the ports of the latest load", () => {
      const { hook, opened, emit, session } = sharing();
      emit(connected);
      session.loaded(kernelOf([{ name: "http", port: 9090 }]));
      hook("http://localhost:8080/");
      hook("http://localhost:9090/");
      expect(opened).toEqual(["http://localhost:8080/", "https://9090-k3xqz2m7ahc4.telorun.test/"]);
    });

    describe("the share's own https addresses", () => {
      const needed = (env: NodeJS.ProcessEnv = {}) => {
        const tunnel = fakeTunnel();
        const session = new ShareSession({ ...SHARE, name: "n" }, "https://runner.test", LIMITS, { credentials: new TestCredentialProvider(), startTunnel: tunnel.startTunnel }, env);
        session.loaded({
          getResolvedPorts: () => [
            {
              name: "http",
              port: 8080,
              protocol: "http",
              transport: "tcp" as const,
              exposure: "network" as const,
              publicUrls: [
                { need: "site", host: "8080-k3xqz2m7ahc4.telorun.test" },
                { need: "admin", host: "admin-k3xqz2m7ahc4.telorun.test" },
                { need: "custom", host: "app.acme.test" },
              ],
            },
          ],
          needTable: { environment: [{ path: ["custom"], fields: { url: { env: "CUSTOM_URL" } } }] } as never,
        });
        const opened: string[] = [];
        return { session, opened, emit: tunnel.started[0]!.onEvent!, open: (url: string) => session.open(url, (address) => opened.push(address)) };
      };

      it("holds a primary and a secondary address until the tunnel first connects, then opens it as written", () => {
        const { open, opened, emit } = needed();
        open("https://8080-k3xqz2m7ahc4.telorun.test/ui");
        open("https://admin-k3xqz2m7ahc4.telorun.test/x?y=1");
        expect(opened).toEqual([]);
        emit(connected);
        expect(opened).toEqual(["https://8080-k3xqz2m7ahc4.telorun.test/ui", "https://admin-k3xqz2m7ahc4.telorun.test/x?y=1"]);
      });

      it("does not hold a host whose need the environment supplies", () => {
        const { open, opened } = needed({ CUSTOM_URL: "https://app.acme.test" });
        open("https://app.acme.test/");
        expect(opened).toEqual(["https://app.acme.test/"]);
      });
    });

    it("drops what it held when the share ends before connecting", async () => {
      const { hook, opened, emit, session } = sharing();
      hook("http://localhost:8080/");
      await session.close();
      emit(connected);
      expect(opened).toEqual([]);
    });
  });
});
