import { listen, type TenRequestHost } from "@telorun/deploy-protocol/fixture-host";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runAuthLogin } from "../src/commands/auth.js";
import { connectControlPlane, type DeployAccess } from "../src/deploy/control-plane-connection.js";
import { DeployCredentialsFile, grantKey, type DeployGrant } from "../src/deploy/deploy-credentials-file.js";
import { Output, installOutput } from "../src/output.js";
import { loginAtTerminal } from "../src/share/control-plane-login.js";
import { defaultCliServices } from "../src/share/cli-services.js";
import { DpopKey } from "../src/sign-in/dpop-key.js";
import { RunnerSignIn } from "../src/sign-in/runner-sign-in.js";
import { FakeAccounts } from "./__fixtures__/sign-in/fake-accounts.js";
// The deploy protocol's own host of every feature, in memory: what a full control plane answers.
import { fullHost, fullHostWorld } from "../../../packages/deploy-protocol/nodejs/tests/full-host.js";

/** Which `oauth` entry the CLI signs in by, and what an account sign-in does to a kept deploy token. */

let dir: string;
let stderr: string[];
let restoreOutput: () => void;
let accounts: FakeAccounts;
let served: { address: string; close(): Promise<void> };
let host: TenRequestHost;
let address: string;
let access: DeployAccess;
let account: { id: string; token: string };
/** Whether the host knows the account an access token of `accounts` was issued to. */
let admitted: boolean;

/** A control plane listing the `oauth` entries of `clients`, which answers an access token of the account. */
async function serve(clients: readonly string[]): Promise<{ address: string; close(): Promise<void> }> {
  return listen((at) => {
    host = fullHost(at, undefined, {
      authorization: clients.map((clientId) => ({ type: "oauth", issuer: accounts.url, clientId, resource: at, scopes: ["openid", "offline_access"] })),
    });
    return {
      handle: async (request: Request) => {
        if (!admitted || !(request.headers.get("authorization") ?? "").startsWith("DPoP access-")) return host.handle(request);
        const headers = new Headers(request.headers);
        headers.set("authorization", `Bearer ${account.token}`);
        return host.handle(new Request(request.url, { method: request.method, headers }));
      },
    };
  });
}

beforeEach(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-account-sign-in-")));
  stderr = [];
  restoreOutput = installOutput(new Output({ format: "text", stdout: { write: () => true }, stderr: { write: (chunk: string) => stderr.push(chunk) }, env: { NO_COLOR: "1" } }));
  accounts = await FakeAccounts.start();
  admitted = true;
  // The editor's entry first: the CLI takes its own wherever it is listed.
  served = await serve(["studio", "telo-cli"]);
  address = served.address;
  account = fullHostWorld(host).account("octocat");
  const env = { SSH_CONNECTION: "203.0.113.7 22" };
  access = { env, credentials: new DeployCredentialsFile(dir), signIn: new RunnerSignIn({ env, signInCommand: () => "telo auth login", directory: dir }) };
});

afterEach(async () => {
  restoreOutput();
  process.exitCode = undefined;
  await served.close();
  await accounts.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Runs a sign-in, approving the code it shows. */
async function approving(signIn: () => Promise<void>): Promise<string[]> {
  stderr.length = 0;
  const approve = setInterval(() => {
    const shown = /Enter the code (\S+) at/.exec(stderr.join(""));
    if (shown) accounts.approveDevice(shown[1]!);
  }, 20);
  try {
    await signIn();
  } finally {
    clearInterval(approve);
  }
  return stderr.join("").split("\n").slice(1, -1);
}

const login = () => approving(() => runAuthLogin({ target: address, deviceCode: true }, defaultCliServices({}), access));

/** A deploy token kept for the host, which ended a day ago. */
const keepEndedToken = async (): Promise<void> => {
  const held = { version: 1, grants: {}, controlPlanes: { [address]: { token: host.token, expiresAt: new Date(Date.now() - 86_400_000).toISOString(), signedInAt: new Date().toISOString() } } };
  fs.writeFileSync(access.credentials!.file, JSON.stringify(held));
};
const kept = async (): Promise<string[]> => Object.keys((await access.credentials!.read()).controlPlanes);
const signedInClients = async (): Promise<string[]> => Object.values((await access.credentials!.read()).grants).map((grant) => grant.clientId);

describe("telo auth login with an account", () => {
  it("signs in by the CLI's entry and replaces the deploy token kept for the address, saying so", async () => {
    await keepEndedToken();
    expect(await login()).toEqual([
      `Signed in to ${address} as octocat, ${account.id}`,
      "  the deploy token kept for it is no longer used here; it stays valid until it is revoked",
    ]);
    expect(await kept()).toEqual([]);
    expect(await signedInClients()).toEqual(["telo-cli"]);
    // The command after it works as the account.
    const { body } = await (await connectControlPlane(address, access)).call("getAccess");
    expect(body.principal.id).toBe(account.id);
  });

  it("removes nothing when the host refuses the sign-in", async () => {
    await keepEndedToken();
    admitted = false;
    await login();
    expect(process.exitCode).toBe(1);
    expect(await kept()).toEqual([address]);
    expect(await signedInClients()).toEqual([]);
    expect(accounts.revocations).toHaveLength(1);
  });

  it("leaves the kept token alone where `telo run --share` offers the sign-in", async () => {
    await keepEndedToken();
    // The write that keeps the grant drops a token that has ended, whoever writes: this one has not.
    const document = await access.credentials!.read();
    fs.writeFileSync(access.credentials!.file, JSON.stringify({ ...document, controlPlanes: { [address]: { ...document.controlPlanes[address]!, expiresAt: null } } }));
    expect(await approving(() => loginAtTerminal(address, access))).toEqual([`Signed in to ${address} as octocat, ${account.id}`]);
    expect(await kept()).toEqual([address]);
  });
});

describe("a kept sign-in", () => {
  it("is looked for under the CLI's entry alone: one made for an editor is not sent", async () => {
    const grant: DeployGrant = {
      issuer: accounts.url,
      clientId: "studio",
      dpopKey: DpopKey.generate().jwk,
      refreshToken: null,
      resources: { [address]: address },
      account: null,
      accessTokens: { [address]: { token: "access-studio", tokenType: "DPoP", expiresAt: new Date(Date.now() + 3_600_000).toISOString() } },
      signedInAt: new Date().toISOString(),
    };
    await access.credentials!.update((document) => ({ document: { ...document, grants: { [grantKey(accounts.url, "studio")]: grant } }, result: undefined }));
    await expect(connectControlPlane(address, access)).rejects.toThrow(`Not signed in to ${address}, which signs in by oauth, oauth. Run \`telo auth login ${address}\``);
  });

  it("is used when the host lists that client alone, with nothing asked", async () => {
    await served.close();
    served = await serve(["studio"]);
    address = served.address;
    account = fullHostWorld(host).account("octocat");
    const grant: DeployGrant = {
      issuer: accounts.url,
      clientId: "studio",
      dpopKey: DpopKey.generate().jwk,
      refreshToken: null,
      resources: { [address]: address },
      account: null,
      accessTokens: { [address]: { token: "access-studio", tokenType: "DPoP", expiresAt: new Date(Date.now() + 3_600_000).toISOString() } },
      signedInAt: new Date().toISOString(),
    };
    await access.credentials!.update((document) => ({ document: { ...document, grants: { [grantKey(accounts.url, "studio")]: grant } }, result: undefined }));
    const { body } = await (await connectControlPlane(address, access)).call("getAccess");
    expect(body.principal.id).toBe(account.id);
    expect(stderr).toEqual([]);
  });
});
