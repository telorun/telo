import { createHash, generateKeyPairSync, randomUUID, sign, type JsonWebKey } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";

import type { ProtectedResourceMetadata } from "@telorun/runner-protocol";
import type { RunnerCredentialAnswer, RunnerCredentialProvider, RunnerCredentialRequest } from "@telorun/share-tunnel";

/** A credential provider holding a generated ES256 key, as a sign-in would: opaque tokens, real RFC 9449 proofs. */
export class TestCredentialProvider implements RunnerCredentialProvider {
  readonly requests: RunnerCredentialRequest[] = [];
  private readonly keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  private readonly jwk: JsonWebKey = this.keys.publicKey.export({ format: "jwk" });

  async credential(request: RunnerCredentialRequest): Promise<RunnerCredentialAnswer> {
    this.requests.push(request);
    const accessToken = "test-access-token";
    return {
      outcome: "credential",
      credential: {
        accessToken,
        expiresAt: new Date(Date.now() + 600_000),
        proof: async ({ htm, htu, nonce }) => {
          const header = Buffer.from(JSON.stringify({ typ: "dpop+jwt", alg: "ES256", jwk: this.jwk })).toString("base64url");
          const ath = createHash("sha256").update(accessToken, "ascii").digest("base64url");
          const payload = Buffer.from(JSON.stringify({ jti: randomUUID(), htm, htu, iat: Math.floor(Date.now() / 1000), ath, ...(nonce === undefined ? {} : { nonce }) })).toString("base64url");
          const signature = sign("sha256", Buffer.from(`${header}.${payload}`), { key: this.keys.privateKey, dsaEncoding: "ieee-p1363" });
          return `${header}.${payload}.${signature.toString("base64url")}`;
        },
      },
    };
  }
}

export interface RecordedRequest {
  method: string;
  /** The path as the runner protocol names it (`/v1/shares`), without the control plane's `/runner` prefix. */
  url: string;
  /** The path as it was sent. */
  path: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

export interface FakeRunnerOptions {
  /** `features.shares` of `/v1/capabilities`; absent offers no shares. */
  shares?: { maxPerOwner: number; maxConnectedPerOwner: number; retentionSeconds: number };
  /** Answers one request; the default serves the share routes from `shareList`. */
  respond?: (request: RecordedRequest) => { status: number; body?: unknown } | undefined;
  /** The RFC 9728 identity it advertises, given its own URL; `null` advertises none.
   *  The default names the control plane itself, the issuer its discovery names and ES256. */
  identity?: ((url: string) => ProtectedResourceMetadata) | null;
  /** The issuer its discovery's `oauth` way names. */
  issuer?: string;
  /** The client ids its discovery lists an `oauth` way for, in order; `telo-cli` alone when left out. */
  clients?: readonly string[];
  /** Answers no discovery, as a host that is no control plane does. */
  noDiscovery?: boolean;
  /** Leaves `runner` out of its discovery. */
  noRunner?: boolean;
  /** Answers a share route `401` with this `DPoP-Nonce` until a proof carries it. */
  dpopNonce?: string;
}

/** The identity a runner at `url` advertises when it trusts `issuer`. */
export function runnerIdentity(url: string, issuer = FAKE_ISSUER): ProtectedResourceMetadata {
  return { resource: url, authorization_servers: [issuer], dpop_bound_access_tokens_required: true, dpop_signing_alg_values_supported: ["ES256"] };
}

/** The issuer a fake control plane names unless told another. */
export const FAKE_ISSUER = "https://accounts.acme.test";

/** A control plane on loopback: its discovery, and the runner protocol at `/runner/v1` answering capabilities, shares, and whatever `respond` takes over. */
export class FakeRunner {
  readonly url: string;

  private constructor(
    private readonly server: http.Server,
    port: number,
    readonly requests: RecordedRequest[],
  ) {
    this.url = `http://127.0.0.1:${port}`;
  }

  static async start(options: FakeRunnerOptions = {}): Promise<FakeRunner> {
    const requests: RecordedRequest[] = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const text = Buffer.concat(chunks).toString();
        const path = req.url!;
        const recorded: RecordedRequest = {
          method: req.method!,
          url: path.startsWith("/runner/") ? path.slice("/runner".length) : path,
          path,
          headers: req.headers,
          body: text ? JSON.parse(text) : undefined,
        };
        requests.push(recorded);
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const issuer = options.issuer ?? FAKE_ISSUER;
        const identity = options.identity === null ? undefined : (options.identity ?? ((own) => runnerIdentity(own, issuer)))(url);
        const headers: Record<string, string> = { "content-type": "application/json" };
        let answer: { status: number; body?: unknown } | undefined;
        if (path === "/.well-known/telo-deploy" && options.noDiscovery) {
          answer = { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } };
        } else if (path === "/.well-known/telo-deploy") {
          answer = {
            status: 200,
            body: {
              protocol: "telo-deploy",
              address: url,
              generations: [{ generation: 1, url: `${url}/deploy/v1/` }],
              ...(options.noRunner ? {} : { runner: `${url}/runner/v1/` }),
              name: "fake",
              version: "0.0.0",
              features: [],
              versionTypes: [],
              authorization: (options.clients ?? ["telo-cli"]).map((clientId) => ({ type: "oauth", issuer, clientId, resource: url, scopes: [] })),
            },
          };
        } else if (path === "/deploy/v1/access") {
          answer = { status: 200, body: { principal: { type: "user", id: "usr_alice", name: "alice" }, role: "admin", projects: null, stages: null, expiresAt: null } };
        } else if (recorded.url === "/v1/capabilities") {
          answer = { status: 200, body: { displayName: "fake", description: "", config: { schema: {} }, features: { io: [], ports: false, ...(options.shares ? { shares: options.shares } : {}) }, ...(identity ? { identity } : {}) } };
        } else if (options.dpopNonce !== undefined && recorded.url.startsWith("/v1/shares") && proofNonce(recorded.headers.dpop) !== options.dpopNonce) {
          headers["dpop-nonce"] = options.dpopNonce;
          answer = { status: 401, body: { type: "about:blank", title: "A nonce is required", status: 401, code: "use_dpop_nonce" } };
        } else {
          answer = options.respond?.(recorded) ?? { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } };
        }
        if (answer.status >= 400) headers["content-type"] = "application/problem+json";
        res.writeHead(answer.status, headers);
        res.end(answer.body === undefined ? undefined : JSON.stringify(answer.body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return new FakeRunner(server, (server.address() as AddressInfo).port, requests);
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

function proofNonce(proof: string | string[] | undefined): string | undefined {
  if (typeof proof !== "string") return undefined;
  return (JSON.parse(Buffer.from(proof.split(".")[1]!, "base64url").toString()) as { nonce?: string }).nonce;
}
