import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { overTransport, TRANSPORTS } from "../../control-plane/__tests__/fake-shell";
import { shellTransport } from "../../control-plane/shell-transport";

import { DeployClient, DeployRefusal } from "../deploy-client";
import { copiedVersion, creationWords, planDeploy } from "../deploy-flow";
import { deployRefusalWords } from "../deploy-refusals";
import { runDeploy } from "../deploy-run";
import { locateDiagnostics } from "../source-diagnostics";

const NOW = "2026-12-07T10:00:00Z";
const project = { id: "prj_1", name: "Api", slug: "api", defaultStageId: "stg_1", role: "deployer", version: "1", createdAt: NOW, updatedAt: NOW };
const stage = { id: "stg_1", projectId: "prj_1", name: "production", slug: "production", position: 1, isDefault: true, protected: false, placement: { kind: "target", targetId: "tgt_1", namespace: null, name: "here", provider: null }, version: "1", createdAt: NOW, updatedAt: NOW };
const app = { id: "app_1", projectId: "prj_1", name: "Api", slug: "api", source: { type: "workspace", name: "Api", path: "." }, deletedAt: null, restorableUntil: null, version: "1", createdAt: NOW, updatedAt: NOW };
const environment = { id: "env_1", projectId: "prj_1", appId: "app_1", stageId: "stg_1", suspended: false, currentDeploymentId: null, latestDeploymentId: null, url: null };
const FAILURE = {
  code: "preparation_failed",
  message: "The version could not be prepared.",
  detail: null,
  diagnostics: [{ severity: "error", code: "UNDEFINED_KIND", message: "unknown kind Acme.Nope", file: "apps/api/telo.yaml", line: 7, column: 5 }],
};
const deployment = (status: string, finished: boolean, error: unknown = null) => ({ id: "dep_1", environmentId: "env_1", status, trigger: "deploy", version: { type: "source", digest: "sha256:x", archive: null }, runtime: null, provenance: null, error, createdAt: NOW, startedAt: null, finishedAt: finished ? NOW : null });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const problem = (status: number, code: string, detail: string) =>
  new Response(JSON.stringify({ type: "about:blank", title: code, status, code, detail }), { status, headers: { "content-type": "application/problem+json" } });

/** A host with nothing on it yet, serving the requests a first deploy makes. */
function host(options: { suspended?: boolean; failing?: boolean; versionTypes?: string[] } = {}) {
  const seen: { method: string; path: string; headers: Headers; body: string | null }[] = [];
  let archive = false;
  let uploadedAs: string | null = null;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/v1/", "");
    const method = init?.method ?? "GET";
    seen.push({ method, path, headers: new Headers(init?.headers), body: typeof init?.body === "string" ? init.body : init?.body ? "<bytes>" : null });
    if (method === "GET" && path === "projects") return json({ items: [], nextCursor: null });
    if (method === "POST" && path === "projects") return json(project, 201);
    if (method === "GET" && path === "projects/prj_1/apps") return json({ items: [], nextCursor: null });
    if (method === "POST" && path === "projects/prj_1/apps") return json(app, 201);
    if (method === "GET" && path === "lookup") return json({ project, stage, app: url.searchParams.get("app") ? app : null, environment: null });
    if (method === "POST" && path === "apps/app_1/environments") return json(environment, 201);
    if (method === "HEAD") return new Response(null, { status: archive ? 200 : 404 });
    if (method === "PUT") {
      uploadedAs = new Headers(init?.headers).get("content-type");
      archive = true;
      return new Response(null, { status: 201 });
    }
    if (method === "POST" && path === "environments/env_1/deployments") {
      return options.suspended ? problem(409, "environment_suspended", "The environment is suspended.") : json(deployment("queued", false), 202);
    }
    if (path === "deployments/dep_1/events") return new Response(null, { status: 204 });
    if (path === "deployments/dep_1") return options.failing ? json(deployment("failed", true, FAILURE)) : json(deployment("healthy", true));
    throw new Error(`unexpected ${method} ${path}`);
  }) as typeof fetch;
  const client = new DeployClient(
    { address: "https://cp.test", name: "Acme", api: { url: "https://cp.test/v1/", features: ["projects.create", "stages.create", "apps.create", "archives", "events"], versionTypes: options.versionTypes ?? ["archive", "source"] } },
    { headers: async () => ({ authorization: "DPoP token" }) },
    carried(fetchImpl),
    async () => undefined,
  );
  return { client, seen, uploadedAs: () => uploadedAs };
}

const application = { name: "Api", path: "." };

/** The fetch a client is given for a host answering as `fetchImpl` does: that
 *  function itself, or the shell's transport carrying requests to it. */
let carried: (fetchImpl: typeof fetch) => typeof fetch = (fetchImpl) => fetchImpl;

describe.each(TRANSPORTS)("over the %s transport", (transport) => {
  let undo: () => void = () => undefined;
  beforeEach(() => {
    undo = overTransport(transport);
    carried =
      transport === "native"
        ? (fetchImpl) => fetchImpl
        : (fetchImpl) => {
            vi.stubGlobal("fetch", fetchImpl);
            return shellTransport("https://cp.test").fetch;
          };
  });
  afterEach(() => {
    undo();
    vi.unstubAllGlobals();
  });

  describe("deploying to a control plane with nothing on it", () => {
    it("plans what it creates, then creates it, uploads the archive, deploys it and follows it to healthy", async () => {
      const { client, seen, uploadedAs } = host();
      const plan = await planDeploy(client, { destination: { stage: null, project: null }, application, projectName: "Api", missingPaths: async () => [] });
      expect(creationWords(plan.creation)).toEqual(["project 'Api' with stage 'production'", "app 'api'"]);

      const lines: string[] = [];
      const { deployment: finished } = await runDeploy({
        client,
        plan,
        destination: { stage: null, project: null },
        source: { type: "workspace", version: { digest: "sha256:x", bytes: new Uint8Array([1, 2, 3]), provenance: undefined } },
        telo: "0.150.0",
        writeMarker: async (projectId) => void lines.push(`marker ${projectId}`),
        report: (line) => lines.push(line),
        onEvent: () => undefined,
      });
      expect(finished.status).toBe("healthy");
      expect(lines).toContain("marker prj_1");
      const posted = seen.find((request) => request.method === "POST" && request.path === "environments/env_1/deployments")!;
      expect(JSON.parse(posted.body!)).toEqual({ version: { type: "source", digest: "sha256:x" }, runtime: { telo: "0.150.0" } });
      expect(posted.headers.get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
      expect(posted.headers.get("authorization")).toBe("DPoP token");
      // The archive is uploaded before the deployment names it, and only once.
      const order = seen.map((request) => request.method);
      expect(order.indexOf("PUT")).toBeLessThan(order.lastIndexOf("POST"));
      expect(order.filter((method) => method === "PUT")).toHaveLength(1);
      expect(uploadedAs()).toBe("application/vnd.telo.source-archive.v1.tar+gzip");
    });

    it("follows a source that fails to build and maps its diagnostics to workspace files", async () => {
      const { client } = host({ failing: true });
      const plan = await planDeploy(client, { destination: { stage: null, project: null }, application, projectName: "Api", missingPaths: async () => [] });
      const { deployment: finished } = await runDeploy({
        client,
        plan,
        destination: { stage: null, project: null },
        source: { type: "workspace", version: { digest: "sha256:x", bytes: new Uint8Array([1]), provenance: undefined } },
        telo: "0.150.0",
        report: () => undefined,
        onEvent: () => undefined,
      });
      expect(finished.status).toBe("failed");
      expect(locateDiagnostics(finished.error)).toEqual([
        { severity: "error", code: "UNDEFINED_KIND", message: "unknown kind Acme.Nope", file: "apps/api/telo.yaml", line: 7, column: 5 },
      ]);
    });

    it("refuses a control plane that takes no source versions before anything is sent", async () => {
      const { client, seen } = host({ versionTypes: ["archive"] });
      const plan = await planDeploy(client, { destination: { stage: null, project: null }, application, projectName: "Api", missingPaths: async () => [] });
      seen.length = 0;
      const failure = await runDeploy({
        client,
        plan,
        destination: { stage: null, project: null },
        source: { type: "workspace", version: { digest: "sha256:x", bytes: new Uint8Array([1]), provenance: undefined } },
        telo: "0.150.0",
        report: () => undefined,
        onEvent: () => undefined,
      }).catch((error: unknown) => error);
      expect(deployRefusalWords(failure)).toMatch(/does not take source versions.*Upgrade the server/);
      expect(seen).toEqual([]);
    });

    it("reads a suspended environment's refusal by its code, and says to resume it", async () => {
      const { client } = host({ suspended: true });
      const plan = await planDeploy(client, { destination: { stage: null, project: null }, application, projectName: "Api", missingPaths: async () => [] });
      const failure = await runDeploy({
        client,
        plan,
        destination: { stage: null, project: null },
        source: { type: "workspace", version: { digest: "sha256:x", bytes: new Uint8Array([1]), provenance: undefined } },
        telo: undefined,
        report: () => undefined,
        onEvent: () => undefined,
      }).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(DeployRefusal);
      expect((failure as DeployRefusal).code).toBe("environment_suspended");
      expect(deployRefusalWords(failure)).toBe("The environment is suspended. Resume it in the Deployments tab, then deploy again. (environment_suspended)");
    });
  });

  describe("copying a version to another project", () => {
    const held = (version: unknown) => ({ ...deployment("healthy", true), version }) as never;
    function copyHost(destinationHolds: boolean) {
      const calls: string[] = [];
      const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        calls.push(`${init?.method ?? "GET"} ${decodeURIComponent(url.pathname.replace("/v1/", ""))}`);
        if (init?.method === "HEAD") return new Response(null, { status: destinationHolds ? 200 : 404 });
        if (init?.method === "PUT") return new Response(null, { status: 201 });
        return new Response(new Uint8Array([9]), { status: 200 });
      }) as typeof fetch;
      const client = new DeployClient(
        { address: "https://cp.test", name: "Acme", api: { url: "https://cp.test/v1/", features: ["archives"], versionTypes: ["archive", "source"] } },
        { headers: async () => ({}) },
        carried(fetchImpl),
        async () => undefined,
      );
      return { client, calls };
    }

    it("copies the archive a source was built into, as an archive version", async () => {
      const { client, calls } = copyHost(false);
      const choice = await copiedVersion(client, "prj_1", "prj_2", held({ type: "source", digest: "sha256:src", archive: "sha256:built" }));
      expect(choice).toEqual({ type: "archive", digest: "sha256:built" });
      expect(calls).toEqual(["HEAD projects/prj_2/archives/sha256:built", "GET projects/prj_1/archives/sha256:built", "PUT projects/prj_2/archives/sha256:built"]);
    });

    it("refuses a source that is not built yet", async () => {
      const { client } = copyHost(false);
      const failure = await copiedVersion(client, "prj_1", "prj_2", held({ type: "source", digest: "sha256:src", archive: null })).catch((error: unknown) => error);
      expect((failure as DeployRefusal).code).toBe("promotion_source_invalid");
    });

    it("copies an application archive by its own digest", async () => {
      const { client } = copyHost(true);
      expect(await copiedVersion(client, "prj_1", "prj_2", held({ type: "archive", digest: "sha256:a" }))).toEqual({ type: "archive", digest: "sha256:a" });
    });
  });
});
