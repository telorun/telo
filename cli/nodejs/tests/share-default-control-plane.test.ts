import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WireRequest } from "../src/deploy/control-plane-wire.js";

const sent: string[] = [];

vi.mock("../src/deploy/control-plane-wire.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/deploy/control-plane-wire.js")>()),
  openRequest: async (request: WireRequest) => {
    sent.push(`${request.method} ${request.url}`);
    const answer = (body: unknown) => ({ status: 200, header: () => null, body: Readable.from([Buffer.from(JSON.stringify(body))]) });
    if (request.url === "https://cp.telo.run/.well-known/telo-deploy") {
      return answer({
        protocol: "telo-deploy",
        address: "https://cp.telo.run",
        generations: [{ generation: 1, url: "https://cp.telo.run/deploy/v1/" }],
        runner: "https://cp.telo.run/runner/v1/",
        name: "hosted",
        version: "0.0.0",
        features: [],
        versionTypes: [],
        authorization: [{ type: "oauth", issuer: "https://accounts.telo.run", clientId: "telo-cli", resource: "https://cp.telo.run", scopes: [] }],
      });
    }
    // Capabilities whose identity names another resource: nothing may be asked of the issuer after it.
    return answer({
      features: { shares: { maxPerOwner: 10, maxConnectedPerOwner: 3, retentionSeconds: 604800 } },
      identity: { resource: "https://other.telo.run", authorization_servers: ["https://accounts.telo.run"], dpop_bound_access_tokens_required: true, dpop_signing_alg_values_supported: ["ES256"] },
    });
  },
}));

const { runSharesList } = await import("../src/commands/shares.js");
const { defaultCliServices } = await import("../src/share/cli-services.js");
const { Output, installOutput } = await import("../src/output.js");
const { selectShareControlPlane } = await import("../src/share/share-control-plane-address.js");

let state: string;
let stderr: string[];
let restore: () => void;
const saved = new Map<string, string | undefined>();

beforeEach(() => {
  state = fs.mkdtempSync(path.join(os.tmpdir(), "telo-default-cp-"));
  for (const name of ["XDG_DATA_HOME", "HOME", "LOCALAPPDATA", "TELO_SHARE_CONTROL_PLANE", "TELO_ACCOUNTS_URL", "TELO_DEPLOY_CA_SHA256"]) {
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
  process.env.XDG_DATA_HOME = state;
  process.env.HOME = state;
  process.env.LOCALAPPDATA = state;
  sent.length = 0;
  stderr = [];
  restore = installOutput(new Output({ format: "text", stdout: { write: () => true }, stderr: { write: (c: string) => stderr.push(c) }, env: {} }));
  process.exitCode = undefined;
});

afterEach(() => {
  restore();
  for (const [name, value] of saved) value === undefined ? delete process.env[name] : (process.env[name] = value);
  fs.rmSync(state, { recursive: true, force: true });
  process.exitCode = undefined;
});

describe("telo shares with nothing naming a control plane", () => {
  it("asks the public one for its discovery, then its runner protocol's capabilities, and trusts no mismatching identity", async () => {
    await runSharesList({}, defaultCliServices());
    expect(sent).toEqual(["GET https://cp.telo.run/.well-known/telo-deploy", "GET https://cp.telo.run/runner/v1/capabilities"]);
    expect(stderr.join("")).toContain("ERR_SHARE_CONTROL_PLANE_UNRECOGNIZED: https://cp.telo.run is no control plane this telo recognizes: ");
    expect(process.exitCode).toBe(1);
  });
});

describe("the share control plane a sign-in chooses", () => {
  const choose = (accountAddresses: string[]) =>
    selectShareControlPlane({ flag: undefined, flagName: "--control-plane", env: {}, accountAddresses });

  it("is the one non-loopback control plane signed in to, passing over this computer's own", () => {
    expect(choose(["https://cp.acme.test"])).toEqual({ address: "https://cp.acme.test", source: "sign-in" });
    expect(choose(["http://127.0.0.1:7600", "http://cp.telo.localhost:8060", "https://cp.acme.test"])).toEqual({ address: "https://cp.acme.test", source: "sign-in" });
  });

  it("is the public one when only loopback control planes are signed in to", () => {
    expect(choose(["http://127.0.0.1:7600", "http://localhost:8060", "http://[::1]:7600"])).toEqual({ address: "https://cp.telo.run", source: "default" });
  });

  it("is refused as ambiguous between two non-loopback ones", () => {
    expect(() => choose(["https://cp.acme.test", "https://cp.other.test"])).toThrow(/ERR_SHARE_CONTROL_PLANE_AMBIGUOUS|more than one control plane/);
  });
});
