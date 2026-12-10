import { encodeToken } from "@telorun/deploy-protocol";
import { startFixtureHost, type ListeningHost } from "@telorun/deploy-protocol/fixture-host";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { connectControlPlane, type DeployAccess } from "../src/deploy/control-plane-connection.js";
import { discover } from "../src/deploy/control-plane-client.js";
import { DeployCredentialsFile } from "../src/deploy/deploy-credentials-file.js";
import { DeployError } from "../src/deploy/deploy-error.js";
import { RunnerSignIn } from "../src/sign-in/runner-sign-in.js";

/**
 * The deploy client's own refusals: a host it does not recognize, a credential it never sends, an
 * authority it pins, and what it keeps on this machine.
 */

const SECRET = Buffer.alloc(32).toString("base64url");

let dir: string;
const closers: (() => Promise<void>)[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-client-"));
});

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function access(env: NodeJS.ProcessEnv): DeployAccess {
  return { env, credentials: new DeployCredentialsFile(dir), signIn: new RunnerSignIn({ env, signInCommand: () => "telo auth login", directory: dir }) };
}

async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof DeployError) return error.code;
    throw error;
  }
  return "none";
}

describe("discovery", () => {
  it.each([
    ["another address", (self: string) => ({ protocol: "telo-deploy", address: "http://localhost:1", generations: [{ generation: 1, url: `${self}/deploy/v1` }] }), "ERR_DEPLOY_CONTROL_PLANE_MISMATCH"],
    ["only an unknown generation", (self: string) => ({ protocol: "telo-deploy", address: self, generations: [{ generation: 9, url: `${self}/deploy/v9` }] }), "ERR_DEPLOY_PROTOCOL_UNSUPPORTED"],
    ["a generation off its origin", (self: string) => ({ protocol: "telo-deploy", address: self, generations: [{ generation: 1, url: "http://localhost:2/deploy/v1" }] }), "ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED"],
    ["no discovery at all", () => ({ hello: "world" }), "ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED"],
  ])("refuses a host answering %s, sending it nothing more", async (_name, answer, code) => {
    const asked: string[] = [];
    let self = "";
    self = await serve((request, response) => {
      asked.push(request.url!);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(answer(self)));
    });
    expect(await codeOf(discover(self))).toBe(code);
    expect(asked).toEqual(["/.well-known/telo-deploy"]);
  });

  it("follows no redirect", async () => {
    const asked: string[] = [];
    const self = await serve((request, response) => {
      asked.push(request.url!);
      response.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" }).end();
    });
    expect(await codeOf(discover(self))).toBe("ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED");
    expect(asked).toEqual(["/.well-known/telo-deploy"]);
  });

  it("asks again when the connection is lost before an answer", async () => {
    let asked = 0;
    let self = "";
    self = await serve((request, response) => {
      if (++asked === 1) return request.socket.resetAndDestroy();
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ protocol: "telo-deploy", address: self, generations: [{ generation: 1, url: `${self}/deploy/v1` }] }));
    });
    expect((await discover(self)).address).toBe(self);
    expect(asked).toBe(2);
  });
});

describe("credentials", () => {
  let host: ListeningHost;
  beforeEach(async () => {
    host = await startFixtureHost();
    closers.push(() => host.close());
  });

  it("sends a TELO_DEPLOY_TOKEN token only to the address it is for", async () => {
    const elsewhere = encodeToken({ kind: "deploy", address: "https://telo.other.test", secret: SECRET });
    const only = access({ TELO_DEPLOY_TOKEN: elsewhere });
    expect(await codeOf(connectControlPlane(host.address, only))).toBe("ERR_DEPLOY_NOT_SIGNED_IN");
    const both = await connectControlPlane(host.address, access({ TELO_DEPLOY_TOKEN: `${elsewhere} ${host.token}` }));
    expect((await both.call("getAccess")).body.role).toBe("admin");
  });

  it("sends TELO_DEPLOY_ID_TOKEN only to the address its aud names, compared normalized", async () => {
    const exchanged: string[] = [];
    let self = "";
    self = await serve((request, response) => {
      response.setHeader("content-type", "application/json");
      if (request.url === "/.well-known/telo-deploy") {
        response.end(JSON.stringify({
          protocol: "telo-deploy", address: self, generations: [{ generation: 1, url: `${self}/deploy/v1` }], features: [], versionTypes: [],
          authorization: [{ type: "id-token", url: `${self}/deploy/id-token` }],
        }));
        return;
      }
      let body = "";
      request.setEncoding("utf8").on("data", (chunk: string) => (body += chunk)).on("end", () => {
        exchanged.push(JSON.parse(body).token);
        response.end(JSON.stringify({ token: encodeToken({ kind: "deploy", address: self, secret: SECRET }), expiresAt: null }));
      });
    });
    const idToken = (aud: unknown) => `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify({ aud })).toString("base64url")}.signature`;
    const elsewhere = idToken("https://telo.example.com");
    const error = await connectControlPlane(self, access({ TELO_DEPLOY_ID_TOKEN: elsewhere })).catch((caught: unknown) => caught);
    expect((error as DeployError).code).toBe("ERR_DEPLOY_NOT_SIGNED_IN");
    expect((error as DeployError).message).toContain("sent only to the address its audience names, https://telo.example.com");
    expect(exchanged).toEqual([]);
    const own = idToken(["https://telo.example.com", `${self.toUpperCase()}/`]);
    await connectControlPlane(self, access({ TELO_DEPLOY_ID_TOKEN: own }));
    expect(exchanged).toEqual([own]);
  });

  it("refuses a TELO_DEPLOY_TOKEN that is no token, quoting none of it", async () => {
    const error = await connectControlPlane(host.address, access({ TELO_DEPLOY_TOKEN: "tdt_not-a-token" })).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DeployError);
    expect((error as DeployError).code).toBe("ERR_DEPLOY_TOKEN_INVALID");
    expect((error as DeployError).message).not.toContain("not-a-token");
  });

  it("refuses a kept sign-in whose token is for another address than its key", async () => {
    const elsewhere = encodeToken({ kind: "deploy", address: "https://telo.other.test", secret: SECRET });
    fs.writeFileSync(path.join(dir, "deploy-credentials.json"), JSON.stringify({ version: 1, controlPlanes: { [host.address]: { token: elsewhere, expiresAt: null, signedInAt: "2026-12-01T00:00:00Z" } }, grants: {} }));
    await expect(new DeployCredentialsFile(dir).read()).rejects.toThrow(`holds a sign-in under ${host.address} whose token is for another address`);
  });
});

describe("TELO_DEPLOY_CA_SHA256", () => {
  it("is held to 64 lowercase hex digits before anything is sent", async () => {
    expect(await codeOf(connectControlPlane("https://telo.example.test", access({ TELO_DEPLOY_CA_SHA256: "AB" })))).toBe("ERR_DEPLOY_CA_SHA256_INVALID");
  });

  it("refuses an authority other than the one the token pins", async () => {
    const token = encodeToken({ kind: "deploy", address: "https://telo.example.test", ca: "a".repeat(64), secret: SECRET });
    expect(await codeOf(connectControlPlane("https://telo.example.test", access({ TELO_DEPLOY_TOKEN: token, TELO_DEPLOY_CA_SHA256: "b".repeat(64) })))).toBe("ERR_DEPLOY_CONTROL_PLANE_MISMATCH");
  });

  it("pins the certificate the host serves whose hash it names, and nothing else", async () => {
    const key = path.join(dir, "key.pem");
    const certificate = path.join(dir, "certificate.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", key, "-out", certificate, "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1", "-addext", "basicConstraints=critical,CA:TRUE"], { stdio: "ignore" });
    const pem = fs.readFileSync(certificate, "utf8");
    const fingerprint = createHash("sha256").update(new X509Certificate(pem).raw).digest("hex");
    let address = "";
    const server = https.createServer({ key: fs.readFileSync(key), cert: pem }, (request, response) => {
      if (request.url === "/.well-known/telo-ca.pem") return void response.end(pem);
      if (request.url === "/.well-known/telo-deploy") {
        response.setHeader("content-type", "application/json");
        return void response.end(JSON.stringify({ protocol: "telo-deploy", address, generations: [{ generation: 1, url: `${address}/deploy/v1` }], name: "pinned", version: "1", features: [], versionTypes: ["oci"], authorization: [{ type: "token" }] }));
      }
      response.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => server.close(() => resolve())));
    address = `https://localhost:${(server.address() as AddressInfo).port}`;
    const pinned = await connectControlPlane(address, access({ TELO_DEPLOY_TOKEN: encodeToken({ kind: "deploy", address, ca: fingerprint, secret: SECRET }) }));
    expect(pinned.name).toBe("pinned");
    const wrong = encodeToken({ kind: "deploy", address, ca: "c".repeat(64), secret: SECRET });
    expect(await codeOf(connectControlPlane(address, access({ TELO_DEPLOY_TOKEN: wrong })))).toBe("ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED");
  });
});
