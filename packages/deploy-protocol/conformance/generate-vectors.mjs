#!/usr/bin/env node
// Writes requests.json, refusals.json and tokens.json: node generate-vectors.mjs. The example
// resources are written once here. It reads the schema for nothing, so the vectors check it.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const write = (name, value) => writeFileSync(join(here, name), JSON.stringify(value, null, 2) + "\n");

const id = (prefix, letter) => `${prefix}_${letter.repeat(22)}`;
const ids = { project: id("prj", "1"), production: id("stg", "1"), staging: id("stg", "2"), app: id("app", "1"), environment: id("env", "1"), stagingEnvironment: id("env", "2"), deployment: id("dpl", "1"), previous: id("dpl", "2"), source: id("dpl", "3"), volume: id("vol", "1"), needOffering: id("nof", "1"), provisioner: id("env", "3"), claim: "clm_c8f3k2m1x7qz4n6t0w5y9r3hb2", detachedClaim: "clm_c9a1c7p4w2hd5s8j3v6g1k0xe7", domain: id("dom", "1"), baseDomain: id("bdm", "1"), target: id("tgt", "1"), token: id("tok", "1"), trust: id("tru", "1"), subscription: id("sub", "1"), audit: id("aud", "1") };
const at = "2026-12-01T10:00:00.000Z";
const later = "2026-12-01T10:01:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const address = "https://telo.apps.example.com";
const born = { version: 1, createdAt: at, updatedAt: at };
const principal = { type: "token", id: ids.token, name: "ci" };
const placement = { kind: "target", targetId: ids.target, namespace: null, name: "eu-1", provider: null };
const subscription = { kind: "subscription", subscriptionId: ids.subscription, status: "active", endsAt: null, name: "Standard", provider: { name: "Acme Hosting", verified: true } };
const limits = { instances: { min: 1, max: 20 }, cpuMillicores: { min: 50, max: 8000 }, memoryMiB: { min: 128, max: 16384 }, scaleToZero: "optional" };
const offering = { id: "directory", name: "Directory", access: ["single-writer", "shared"], defaultFor: ["single-writer", "shared"], expandable: true, guarantee: "single-machine", performance: "standard" };
const storage = { offerings: [offering], sizeGib: { min: 1, max: 1024 }, totalGib: null };
const project = { id: ids.project, name: "Acme", slug: "acme", defaultStageId: ids.staging, role: "admin", ...born };
const stage = (over = {}) => ({ id: ids.production, projectId: ids.project, name: "Production", slug: "production", position: 2, isDefault: false, protected: true, placement, ...born, ...over });
const staging = stage({ id: ids.staging, name: "Staging", slug: "staging", position: 1, isDefault: true, protected: false });
const app = { id: ids.app, projectId: ids.project, name: "Shop", slug: "shop", source: { type: "workspace", path: "apps/shop", name: "Shop" }, deletedAt: null, restorableUntil: null, ...born };
const deleted = { deletedAt: later, restorableUntil: "2026-12-31T10:01:00.000Z" };
const environment = { id: ids.environment, projectId: ids.project, appId: ids.app, stageId: ids.production, protected: true, placement, limits, storage, needOfferings: [], label: "shop-production-k3x9q2", url: "https://shop-production-k3x9q2.apps.example.com", replicas: 1, readyReplicas: 1, cpuMillicores: 1000, memoryMiB: 512, timeouts: { startSeconds: 300, drainSeconds: 10, stopSeconds: 60 }, suspended: false, suspendedReason: null, health: "healthy", healthCheckedAt: later, scaleToZero: false, scaledToZero: false, scaleStatus: "applied", scaleErrorCode: null, scaleErrorMessage: null, scaleErrorDetail: null, currentDeploymentId: ids.deployment, latestDeploymentId: ids.deployment, configurationChanged: { variables: ["STRIPE_KEY"], needs: [], resources: [], volumes: [] }, deletedAt: null, restorableUntil: null, ...born };
const archive = { type: "archive", digest };
const source = { type: "source", digest: `sha256:${"5".repeat(64)}` };
const oci = { type: "oci", ref: "registry.example.com/acme/shop", version: "1.4.0", digest, integrity: `sha256-${"b".repeat(64)}` };
const runtime = { telo: "0.150.0", kernel: "node", artifacts: [{ type: "image", reference: "docker.io/telorun/node:0.150.0-slim", digest }, { type: "binary", file: "telo-0.150.0-linux-x64-gnu.tar.gz", os: "linux", arch: "amd64", libc: "gnu", sha256: "c".repeat(64) }] };
const provenance = { repository: "https://github.com/acme/shop", commit: "4f2c9a1".padEnd(40, "0"), path: "apps/shop", dirty: false, gitIgnoredFiles: 214 };
const spec = { application: { name: "Shop", version: "1.4.0" }, inputs: { variables: {}, secrets: {}, ports: {} }, needsReport: { needs: [] }, variables: [{ name: "REGION", secret: false, value: "eu" }, { name: "STRIPE_KEY", secret: true, value: null }], needs: [{ need: "databaseAccess", fields: ["url"] }], valuesRevision: 7, replicas: 1, cpuMillicores: 1000, memoryMiB: 512, ports: [{ name: "http", env: "PORT", port: 8080, protocol: "tcp" }], closure: digest };
const deployment = (over = {}) => ({ id: ids.deployment, environmentId: ids.environment, placement, trigger: "deploy", status: "queued", version: archive, runtime, provenance, origin: null, sourceDeploymentId: null, spec: null, error: null, createdBy: principal, createdAt: at, startedAt: null, finishedAt: null, ...over });
const healthy = deployment({ status: "healthy", spec, startedAt: at, finishedAt: later });
const summary = { id: ids.deployment, trigger: "deploy", status: "healthy", version: archive, runtime, provenance, errorCode: null, createdAt: at, finishedAt: later };
const option = { placement, limits, defaults: { replicas: 1, cpuMillicores: 1000, memoryMiB: 512 }, storage, allowedNamespaces: [], isDefault: true };
const defaultPlacement = { placement, limits, storage, usable: true, setAt: at, setBy: principal };
const variable = { name: "REGION", secret: false, value: "eu", updatedAt: at, updatedBy: principal };
const need = { need: "databaseAccess", fields: ["url"], offering: null, updatedAt: at, updatedBy: principal };
const publicAddress = { need: "site", type: "Telo.PublicUrl", port: "http", primary: true, customDomains: true, value: environment.url, wanted: { value: "https://shop.example.com", error: null }, domains: [{ domain: "shop.example.com", use: "address", routing: "routed", tls: "ready", error: null }], routing: "routed", tls: "ready", error: null, dnsRecord: null, observedAt: later };
const challenge = { type: "TXT", name: "_telo.shop.example.com", value: "telo-verify=9k2" };
const domain = { id: ids.domain, environmentId: ids.environment, domain: "shop.example.com", verified: false, verifiedAt: null, challenge, assignment: { need: "site", use: "address" }, lastCheck: { at: later, code: "record_missing" }, recordMissingSince: null, detachedAt: null, expiresAt: "2026-12-08T10:00:00.000Z", createdAt: at };
const volume = { id: ids.volume, environmentId: ids.environment, appId: ids.app, need: "data", access: "single-writer", sizeGib: 1, capacityGib: 1, offering, directory: "/var/lib/telo-agent/volumes/shop/data", state: "ready", detachedAt: null, detachedFrom: null, deletesAt: null, environmentDeletedAt: null, createdAt: at, updatedAt: at };
const detached = { ...volume, need: null, detachedAt: later, detachedFrom: "data", deletesAt: "2026-12-31T10:01:00.000Z" };
const postgres = { module: "oci://ghcr.io/telorun/postgres", name: "DatabaseAccess" };
const needOffering = { id: ids.needOffering, name: "postgres", environmentId: ids.provisioner, targetId: ids.target, allowedProjectIds: [ids.project], type: postgres, version: "17.2.0", features: [], external: false, available: true, message: null };
const claim = { id: ids.claim, environmentId: ids.environment, appId: ids.app, need: "db", detachedAt: null, detachedFrom: null, offering: "postgres", state: "ready", message: null, deletesAt: null };
const detachedClaim = { ...claim, id: ids.detachedClaim, need: null, detachedAt: later, detachedFrom: "reports", deletesAt: "2027-01-13T09:12:00.000Z" };
const driver = { name: "docker", label: "Docker", connection: "agent", settingsSchema: { type: "object" }, credentialsSchema: null, requirements: ["Docker Engine 1.45 or newer on Linux."], setup: null };
const target = { id: ids.target, name: "eu-1", driver: "docker", isolated: true, settings: { memoryBudgetMiB: 8192 }, facts: { engine: "28.3" }, credentialsSetAt: null, grants: ["prepare"], update: "automatic", agent: { state: "connected", version: "0.3.0", generation: 1, supported: true, enrolledAt: at, lastSeenAt: later, enrollmentExpiresAt: null }, status: "ready", checkedAt: later, checks: [{ code: "agent_connected", status: "pass", message: "The agent is connected." }], capabilities: { logs: { status: "available", code: null, message: "Output is read." }, sessions: { status: "available", code: null, message: "wildcard *.apps.example.com" }, shares: { status: "available", code: null, message: "wildcard *.apps.example.com" }, desktopHost: { status: "unavailable", code: "desktop_host_unavailable", message: "Only This computer runs desktop apps." } }, platform: { os: "linux", arch: "amd64", libc: null }, allowedProjectIds: null, allowedNamespaces: null, baseDomains: ["apps.example.com"], defaultBaseDomain: "apps.example.com", routingAddresses: ["203.0.113.7"], storageOfferings: [offering], capacity: { cpuMillicores: 4000, memoryMiB: 8192 }, ...born, deletedAt: null, drain: null, forwarding: 0, sessions: { max: 4, running: 1 } };
const baseDomain = { id: ids.baseDomain, domain: "eu.example.com", verified: true, verifiedAt: at, challenge: null, lastCheck: null, targetIds: [ids.target], createdAt: at };
const token = { id: ids.token, name: "ci", role: "deployer", projects: [ids.project], stages: [ids.staging], createdBy: principal, createdAt: at, lastUsedAt: null, expiresAt: null };
const trust = { id: ids.trust, name: "main", type: "github", issuer: "https://token.actions.githubusercontent.com", claims: { repository: ["acme/shop"], ref: ["refs/heads/main"] }, role: "deployer", projects: [ids.project], stages: null, createdBy: principal, createdAt: at, lastUsedAt: null };
const entry = { id: ids.audit, at, actor: principal, action: "deployment.created", target: { type: "deployment", id: ids.deployment }, projectId: ids.project, clientAddress: "203.0.113.9", userAgent: "telo/0.150.0", metadata: { trigger: "deploy" } };

const base64url = (text) => Buffer.from(text, "utf8").toString("base64url");
const secret = Buffer.alloc(32, 7).toString("base64url");
const tokenOf = (prefix, value) => prefix + base64url(typeof value === "string" ? value : JSON.stringify(value));
const ca = "d".repeat(64);
const deployToken = tokenOf("tdt_", { address, ca, secret });
const enrollmentToken = tokenOf("tet_", { address, ca, secret });

const discovery = { protocol: "telo-deploy", address, generations: [{ generation: 1, url: `${address}/deploy/v1` }], runner: `${address}/runner/v1/`, name: "Acme control plane", version: "0.3.0", features: ["sessions", "apps.create", "archives", "variables"], versionTypes: ["archive", "source", "oci"], authorization: [{ type: "token" }, { type: "sign-in-code", url: `${address}/deploy/sign-in-code` }, { type: "id-token", url: `${address}/deploy/id-token` }, { type: "oauth", issuer: "https://accounts.example.com", clientId: "telo-cli", resource: "https://console.example.com/acme", scopes: ["deploy"] }, { type: "carrier-pigeon" }] };

const page = (item, more = {}) => ({ items: [item], nextCursor: null, ...more });
const vectors = [];
/** name, request, what it sends, what it is answered. */
const v = (name, request, { parameters = {}, query = {}, headers = {}, body } = {}, status, answer, more = {}) =>
  vectors.push({ name, request, parameters, query, headers, ...(body === undefined ? {} : { body }), response: { status, ...(more.headers ? { headers: more.headers } : {}), ...(answer === undefined ? {} : { body: answer }), ...(more.text ? { text: more.text } : {}) } });
const P = { project: ids.project }, S = { stage: ids.production }, A = { app: ids.app }, E = { environment: ids.environment }, D = { deployment: ids.deployment }, T = { target: ids.target };
const match = { "If-Match": '"1"' }, key = { "Idempotency-Key": "9b1f6c1e-2f0a-4a51-9a0c-6f8e7b1d2c33" };
const etag = { ETag: '"1"' };

v("discover", "discover", {}, 200, discovery);
v("get-access", "getAccess", {}, 200, { principal, role: "deployer", projects: [ids.project], stages: [ids.staging], expiresAt: null });
v("get-access-per-project", "getAccess", {}, 200, { principal: { type: "user", id: "usr_1", name: "Ada" }, role: null, projects: null, stages: null, expiresAt: later });
v("lookup-names", "lookup", { query: { project: "acme", stage: "production", app: "shop" } }, 200, { project, stage: stage(), app, environment });
v("lookup-default-stage", "lookup", { query: { project: ids.project, app: "shop" } }, 200, { project, stage: staging, app, environment: null });
v("lookup-missing", "lookup", { query: { project: "nothing" } }, 200, { project: null, stage: null, app: null, environment: null });
v("list-projects", "listProjects", { query: { limit: "1" } }, 200, { items: [project], nextCursor: "opaque" });
v("list-stages", "listStages", { parameters: P }, 200, { items: [staging, stage()] });
v("list-apps", "listApps", { parameters: P }, 200, page(app));
v("list-apps-deleted", "listApps", { parameters: P, query: { deleted: "true" } }, 200, page({ ...app, ...deleted }));
v("get-environment", "getEnvironment", { parameters: E }, 200, environment, { headers: etag });
v("get-environment-unknown-words", "getEnvironment", { parameters: E }, 200, { ...environment, health: "dreaming", scaleStatus: "napping", placement: { kind: "orbit", satellite: 4 }, memberOfTomorrow: true }, { headers: etag });
v("get-environment-changed-unnamed", "getEnvironment", { parameters: E }, 200, { ...environment, configurationChanged: { variables: [], needs: [], resources: [], volumes: [] } }, { headers: etag });
v("list-deployments", "listDeployments", { parameters: E }, 200, page({ ...healthy, spec: null }));
v("deploy-archive", "createDeployment", { parameters: E, headers: key, body: { version: archive, runtime: { telo: "0.150.0", kernel: "node" }, provenance } }, 202, deployment({ runtime: null }));
v("deploy-oci", "createDeployment", { parameters: E, headers: key, body: { version: { type: "oci", version: "1.4.0" } } }, 202, deployment({ version: { ...oci, digest: null, integrity: null }, provenance: null }));
v("deploy-oci-pinned", "createDeployment", { parameters: E, headers: key, body: { version: { type: "oci", version: digest, ref: oci.ref, integrity: oci.integrity }, runtime: { telo: "0.150.0-rc.2" } } }, 202, deployment({ version: oci }));
v("deploy-source", "createDeployment", { parameters: E, headers: key, body: { version: source, runtime: { telo: "0.150.0" }, provenance: { path: "apps/shop" } } }, 202, deployment({ version: { ...source, archive: null }, runtime: null, provenance: { repository: null, commit: null, path: "apps/shop", dirty: false, gitIgnoredFiles: null } }));
v("source-built", "getDeployment", { parameters: D }, 200, deployment({ status: "healthy", version: { ...source, archive: digest } }));
v("deploy-content-without-git", "createDeployment", { parameters: E, headers: key, body: { version: archive, provenance: { path: "apps/shop" } } }, 202, deployment({ provenance: { repository: null, commit: null, path: "apps/shop", dirty: false, gitIgnoredFiles: null } }));
v("deploy-dirty", "createDeployment", { parameters: E, headers: key, body: { version: archive, provenance: { ...provenance, dirty: true, gitIgnoredFiles: 0 } } }, 202, deployment({ provenance: { ...provenance, dirty: true, gitIgnoredFiles: 0 } }));
v("deploy-copied-between-control-planes", "createDeployment", { parameters: E, headers: key, body: { version: archive, runtime: { telo: "0.150.0" }, provenance, origin: { address: "https://telo.other.example.com", deploymentId: ids.source, stage: "staging" } } }, 202, deployment({ origin: { address: "https://telo.other.example.com", deploymentId: ids.source, stage: "staging" } }));
v("get-deployment", "getDeployment", { parameters: D }, 200, healthy);
v("get-deployment-failed", "getDeployment", { parameters: D }, 200, deployment({ status: "failed", startedAt: at, finishedAt: later, error: { code: "preparation_failed", message: "The version could not be prepared.", detail: "telo check found 1 error.", diagnostics: [{ severity: "error", code: "UNDEFINED_KIND", message: "No kind Http.Serverr.", file: "app/telo.yaml", line: 12, column: 3 }] } }));
v("get-deployment-claims", "getDeployment", { parameters: D }, 200, deployment({ trigger: "claims", status: "healthy", sourceDeploymentId: ids.previous, spec, startedAt: at, finishedAt: later }));
v("get-deployment-need-claim-unavailable", "getDeployment", { parameters: D }, 200, deployment({ status: "failed", startedAt: at, finishedAt: later, error: { code: "need_claim_unavailable", message: "A service this app needs could not be supplied.", detail: "db: offering postgres carries no feature pgvector", diagnostics: [] } }));
v("get-deployment-claim-need-renamed", "getDeployment", { parameters: D }, 200, deployment({ status: "failed", startedAt: at, finishedAt: later, error: { code: "claim_need_renamed", message: "The app no longer declares a need whose claim holds data, and declares a new one of the same type.", detail: "db is gone and store is new. Keep the name db to keep its data, or start empty with `telo deploy needs set shop store --offering postgres -s production`", diagnostics: [] } }));
v("get-deployment-provisioner-port-not-routed", "getDeployment", { parameters: D }, 200, deployment({ status: "failed", startedAt: at, finishedAt: later, error: { code: "routing_unavailable", message: "The app declares a public address, and it cannot be routed where this environment runs.", detail: "The port provisioner has the protocol telo.run/provisioner+http, which no host routes.", diagnostics: [] } }));
v("get-deployment-unknown-status", "getDeployment", { parameters: D }, 200, deployment({ status: "warming", startedAt: at }));

v("create-project", "createProject", { headers: key, body: { name: "Acme" } }, 201, { ...project, defaultStageId: ids.production }, { headers: etag });
v("create-project-placed", "createProject", { body: { name: "Acme", slug: "acme", placement: { kind: "target", targetId: ids.target }, stage: { name: "Staging", slug: "staging" } } }, 201, project, { headers: etag });
v("get-project", "getProject", { parameters: P }, 200, project, { headers: etag });
v("update-project", "updateProject", { parameters: P, headers: match, body: { name: "Acme Shop" } }, 200, { ...project, name: "Acme Shop", version: 2 }, { headers: { ETag: '"2"' } });
v("delete-project", "deleteProject", { parameters: P }, 204);
v("list-project-placements", "listProjectPlacements", {}, 200, page(option));
v("create-stage", "createStage", { parameters: P, headers: key, body: { name: "Staging", placement: { kind: "target", targetId: ids.target } } }, 201, staging, { headers: etag });
v("create-stage-protected-namespace", "createStage", { parameters: P, body: { name: "Production", slug: "production", protected: true, placement: { kind: "target", targetId: ids.target, namespace: "shop-production" } } }, 201, stage({ placement: { ...placement, namespace: "shop-production" } }), { headers: etag });
v("create-stage-subscription", "createStage", { parameters: P, body: { name: "Production", placement: { kind: "subscription", subscriptionId: ids.subscription } } }, 201, stage({ placement: subscription }), { headers: etag });
v("get-stage", "getStage", { parameters: S }, 200, stage(), { headers: etag });
v("update-stage", "updateStage", { parameters: S, headers: match, body: { protected: true } }, 200, stage({ version: 2 }), { headers: { ETag: '"2"' } });
v("update-stage-namespace", "updateStage", { parameters: S, headers: match, body: { placement: { kind: "target", targetId: ids.target, namespace: "shop-next" } } }, 200, stage({ version: 2, placement: { ...placement, namespace: "shop-next" } }), { headers: { ETag: '"2"' } });
v("update-stage-from-an-ended-subscription", "updateStage", { parameters: S, headers: match, body: { placement: { kind: "target", targetId: ids.target } } }, 200, stage({ version: 2 }), { headers: { ETag: '"2"' } });
const destination = { ...placement, targetId: id("tgt", "2"), name: "eu-2" };
const movedStage = stage({ protected: false, placement: destination, version: 5 });
const toDestination = { placement: { kind: "target", targetId: destination.targetId } };
v("move-stage", "moveStage", { parameters: S, headers: { "If-Match": '"4"' }, body: toDestination }, 202, movedStage, { headers: { ETag: '"5"' } });
const move = { ...summary, trigger: "move", status: "failed", errorCode: "capacity_exceeded" };
const noRoom = { code: "capacity_exceeded", message: "There is no room for this where the environment runs.", detail: "512 MiB asked, 128 MiB free", diagnostics: [] };
const inStage = (over) => ({ environment: { ...environment, protected: false }, project, app, stage: movedStage, ...over });
v("list-stage-environments", "listStageEnvironments", { parameters: S, query: { limit: "1" } }, 200, { items: [inStage({ move: { status: "blocked", deployment: move, error: noRoom } })], nextCursor: "opaque" });
v("list-stage-environments-moved", "listStageEnvironments", { parameters: S }, 200, { items: [inStage({ environment: { ...environment, placement: destination }, move: { status: "moved", deployment: { ...move, status: "healthy", errorCode: null }, error: null } }), inStage({ environment: { ...environment, id: ids.stagingEnvironment, placement: destination }, move: null })], nextCursor: null });
v("delete-stage", "deleteStage", { parameters: S }, 204);
v("set-stage-order", "setStageOrder", { parameters: P, headers: match, body: { stageIds: [ids.staging, ids.production] } }, 200, { items: [staging, stage()] });
v("set-default-stage", "setDefaultStage", { parameters: P, headers: match, body: { stageId: ids.staging } }, 200, { ...project, version: 2 }, { headers: { ETag: '"2"' } });
v("list-placements", "listPlacements", { parameters: P }, 200, page({ ...option, placement: subscription, isDefault: false }));
v("create-app", "createApp", { parameters: P, headers: key, body: { name: "Shop", source: { type: "workspace", path: "apps/shop", name: "Shop" }, missingPaths: [] } }, 201, app, { headers: etag });
v("create-app-accepted", "createApp", { parameters: P, body: { name: "Store", slug: "store", source: { type: "workspace", path: "apps/store", name: "Store" }, missingPaths: ["apps/shop"], acceptSource: true } }, 201, { ...app, name: "Store", slug: "store", source: { type: "workspace", path: "apps/store", name: "Store" } }, { headers: etag });
v("create-app-oci", "createApp", { parameters: P, body: { name: "Status", source: { type: "oci", ref: "ghcr.io/acme/status" } } }, 201, { ...app, name: "Status", slug: "status", source: { type: "oci", ref: "ghcr.io/acme/status" } }, { headers: etag });
v("get-app", "getApp", { parameters: A }, 200, app, { headers: etag });
v("update-app-moved", "updateApp", { parameters: A, headers: match, body: { source: { type: "workspace", path: "apps/store", name: "Shop" } } }, 200, { ...app, source: { type: "workspace", path: "apps/store", name: "Shop" }, version: 2 }, { headers: { ETag: '"2"' } });
v("delete-app", "deleteApp", { parameters: A }, 202, { ...app, ...deleted });
v("delete-app-purged", "deleteApp", { parameters: A, query: { purge: "true" } }, 202, { ...app, deletedAt: later });
v("restore-app", "restoreApp", { parameters: A }, 200, app);
v("list-environments", "listEnvironments", { parameters: A }, 200, page(environment));
v("list-environments-deleted", "listEnvironments", { parameters: A, query: { deleted: "true" } }, 200, page({ ...environment, ...deleted }));
v("create-environment", "createEnvironment", { parameters: A, headers: key, body: { stageId: ids.production, replicas: 2, cpuMillicores: 500, memoryMiB: 256 } }, 201, { ...environment, replicas: 2, readyReplicas: null, cpuMillicores: 500, memoryMiB: 256, currentDeploymentId: null, latestDeploymentId: null, configurationChanged: null, url: null, health: "unknown", healthCheckedAt: null }, { headers: etag });
v("update-environment", "updateEnvironment", { parameters: E, headers: match, body: { memoryMiB: 1024, timeouts: { startSeconds: 600 } } }, 200, { ...environment, memoryMiB: 1024, version: 2 }, { headers: { ETag: '"2"' } });
v("delete-environment", "deleteEnvironment", { parameters: E }, 202, { ...environment, ...deleted });
v("restore-environment", "restoreEnvironment", { parameters: E }, 200, { ...environment, suspended: true, suspendedReason: "restored" });
v("get-deployment-state", "getDeploymentState", { parameters: P }, 200, page({ app, environments: [{ environment, currentDeployment: summary, latestDeployment: { ...summary, id: ids.previous, status: "failed", errorCode: "rollout_failed" } }] }));
v("get-default-placement", "getDefaultPlacement", {}, 200, defaultPlacement);
v("set-default-placement", "setDefaultPlacement", { body: { placement: { kind: "target", targetId: ids.target } } }, 200, defaultPlacement);
v("clear-default-placement", "clearDefaultPlacement", {}, 204);

v("promote", "promote", { parameters: E, headers: key, body: { sourceEnvironmentId: ids.stagingEnvironment, sourceDeploymentId: ids.source } }, 202, deployment({ trigger: "promote", sourceDeploymentId: ids.source }));
v("promote-another-telo", "promote", { parameters: E, headers: key, body: { sourceEnvironmentId: ids.stagingEnvironment, sourceDeploymentId: ids.source, runtime: { telo: "0.151.0" } } }, 202, deployment({ trigger: "promote", sourceDeploymentId: ids.source, runtime: { ...runtime, telo: "0.151.0" } }));
v("rollback", "rollback", { parameters: E, headers: key, body: {} }, 202, deployment({ trigger: "rollback", sourceDeploymentId: ids.previous }));
v("rollback-named", "rollback", { parameters: E, headers: key, body: { deploymentId: ids.previous } }, 202, deployment({ trigger: "rollback", sourceDeploymentId: ids.previous }));
v("redeploy", "redeploy", { parameters: E, headers: key, body: {} }, 202, deployment({ trigger: "redeploy", sourceDeploymentId: ids.previous }));
v("restart", "restart", { parameters: E, headers: key }, 202, deployment({ trigger: "restart", sourceDeploymentId: ids.previous }));
v("suspend", "suspend", { parameters: E }, 200, { ...environment, suspended: true, suspendedReason: "requested", scaleStatus: "pending" });
v("resume", "resume", { parameters: E }, 200, { ...environment, scaleStatus: "pending" });
v("scale", "scale", { parameters: E, body: { replicas: 3 } }, 200, { ...environment, replicas: 3, scaleStatus: "pending" });
v("scale-to-zero-on", "scale", { parameters: E, body: { scaleToZero: true } }, 200, { ...environment, scaleToZero: true });
v("scale-to-zero-on-no-version", "scale", { parameters: E, body: { scaleToZero: true } }, 200, { ...environment, scaleToZero: true, readyReplicas: null, health: "unknown", healthCheckedAt: null, currentDeploymentId: null, latestDeploymentId: null, configurationChanged: null });
v("scale-to-zero-off-at-zero", "scale", { parameters: E, body: { replicas: 1, scaleToZero: false } }, 200, { ...environment, scaleToZero: false, scaledToZero: false, readyReplicas: 0, scaleStatus: "pending" });
v("get-environment-scale-to-zero-off-failing", "getEnvironment", { parameters: E }, 200, { ...environment, readyReplicas: 0, scaleStatus: "failing", scaleErrorCode: "rollout_failed", scaleErrorMessage: "The app's instances keep exiting (exit code 1).", scaleErrorDetail: "Error: connect ECONNREFUSED 10.0.3.7:5432" }, { headers: etag });
const scaledToZero = { ...environment, scaleToZero: true, scaledToZero: true, readyReplicas: 0 };
v("get-environment-scaled-to-zero", "getEnvironment", { parameters: E }, 200, scaledToZero, { headers: etag });
v("get-environment-start-failed", "getEnvironment", { parameters: E }, 200, { ...scaledToZero, scaleStatus: "failing", scaleErrorCode: "rollout_failed", scaleErrorMessage: "The app's instances keep exiting (exit code 1).", scaleErrorDetail: "Error: connect ECONNREFUSED 10.0.3.7:5432" }, { headers: etag });
v("get-environment-suspended-scaling-to-zero", "getEnvironment", { parameters: E }, 200, { ...environment, scaleToZero: true, suspended: true, suspendedReason: "requested", readyReplicas: 0 }, { headers: etag });
v("get-environment-required", "getEnvironment", { parameters: E }, 200, { ...environment, limits: { ...limits, scaleToZero: "required" }, scaleToZero: true }, { headers: etag });
v("get-environment-required-lifted", "getEnvironment", { parameters: E }, 200, environment, { headers: etag });
v("get-environment-version-not-wakeable", "getEnvironment", { parameters: E }, 200, { ...environment, limits: { ...limits, scaleToZero: "required" }, scaleToZero: true, scaleStatus: "failing", scaleErrorCode: "version_not_wakeable", scaleErrorMessage: "Nothing can start this app on demand: it declares no TCP port open to the network.", scaleErrorDetail: null }, { headers: etag });
v("get-environment-without-scale-to-zero", "getEnvironment", { parameters: E }, 200, { ...environment, limits: { ...limits, scaleToZero: "unavailable" } }, { headers: etag });
v("get-environment-need-offerings", "getEnvironment", { parameters: E }, 200, { ...environment, needOfferings: [{ name: "postgres", type: postgres, version: "17.2.0", features: ["pgvector"] }] }, { headers: etag });
v("cancel-deployment", "cancelDeployment", { parameters: D }, 200, deployment({ status: "canceled", finishedAt: later }));
const event = (seq, status, more = {}) => `id: ${seq}\ndata: ${JSON.stringify({ seq, at, status, message: `The deployment is ${status}.`, code: null, detail: null, ...more })}\n\n`;
v("stream-deployment-events", "streamDeploymentEvents", { parameters: D, headers: { "Last-Event-ID": "1" } }, 200, undefined, { headers: { "Content-Type": "text/event-stream" }, text: event(2, "applying") + ": keepalive\n\n" + event(3, "failed", { message: "The app's instances keep exiting (exit code 1).", code: "rollout_failed", detail: "exit code 1" }) });
v("stream-deployment-events-over", "streamDeploymentEvents", { parameters: D, headers: { "Last-Event-ID": "3" } }, 204);
const line = (n, data) => `${n === null ? "" : `id: ${n}\n`}data: ${JSON.stringify(data)}\n\n`;
v("stream-logs", "streamLogs", { parameters: E, query: { follow: "true", tail: "100", instance: ["a1", "b2"], minSeverity: "9", q: "refund" } }, 200, undefined, { headers: { "Content-Type": "text/event-stream" }, text:
  line("c1", { type: "line", time: "2026-12-01T10:00:00.123456789Z", instance: "a1", deploymentId: ids.deployment, run: 0, stream: "stdout", truncated: false, kind: "text", text: "refund sent" }) +
  line("c2", { type: "line", time: at, instance: "a1", deploymentId: ids.deployment, run: 0, stream: null, truncated: false, kind: "record", severity: 9, level: "info", message: "refund", record: { body: "refund" } }) +
  line(null, { type: "gap", at, instance: null, reason: "rate_limited", dropped: 12 }) + line(null, { type: "live", at }) + line(null, { type: "instance", instance: "a1", deploymentId: ids.deployment, state: "stopped", run: 0, at }) + line(null, { type: "weather", sky: "clear" }) + line(null, { type: "end", code: "environment_deleted", message: "The environment was deleted." }) });
v("stream-logs-until", "streamLogs", { parameters: E, query: { follow: "false", since: "2026-12-01T09:00:00Z", until: "2026-12-01T10:00:00Z" } }, 200, undefined, { headers: { "Content-Type": "text/event-stream" }, text: line(null, { type: "end", code: "complete", message: "That is all." }) });

v("list-variables", "listVariables", { parameters: E }, 200, { items: [variable, { ...variable, name: "STRIPE_KEY", secret: true, value: null }], nextCursor: null, revision: 7 }, { headers: { ETag: '"7"' } });
v("list-variables-named", "listVariables", { parameters: E, query: { name: "REGION" } }, 200, { items: [variable], nextCursor: null, revision: 7 }, { headers: { ETag: '"7"' } });
v("set-variables", "writeVariables", { parameters: E, headers: { "If-Match": '"7"' }, body: { set: { STRIPE_KEY: { value: "sk_live", secret: true }, REGION: { value: "eu" } } } }, 200, { revision: 8, configurationChanged: { variables: ["REGION", "STRIPE_KEY"], needs: [], resources: [], volumes: [] } }, { headers: { ETag: '"8"' } });
v("unset-variable-erased", "writeVariables", { parameters: E, body: { unset: ["STRIPE_KEY"], eraseRecorded: ["STRIPE_KEY"] } }, 200, { revision: 9, configurationChanged: { variables: ["STRIPE_KEY"], needs: [], resources: [], volumes: [] } }, { headers: { ETag: '"9"' } });
v("list-needs", "listNeeds", { parameters: E }, 200, page(need));
v("get-need", "getNeed", { parameters: { ...E, need: "Orders.databaseAccess" } }, 200, { ...need, need: "Orders.databaseAccess" });
v("set-need", "setNeed", { parameters: { ...E, need: "databaseAccess" }, body: { values: { url: "postgres://db.example.com/shop" } } }, 200, need);
v("set-need-offering", "setNeed", { parameters: { ...E, need: "db" }, body: { offering: "postgres" } }, 200, { need: "db", fields: [], offering: "postgres", updatedAt: at, updatedBy: principal });
v("get-need-from-offering", "getNeed", { parameters: { ...E, need: "db" } }, 200, { need: "db", fields: [], offering: "postgres", updatedAt: at, updatedBy: principal });
v("list-needs-with-offering", "listNeeds", { parameters: E }, 200, { items: [need, { need: "db", fields: [], offering: "postgres", updatedAt: at, updatedBy: principal }], nextCursor: null });
v("unset-need", "unsetNeed", { parameters: { ...E, need: "databaseAccess" } }, 204);
v("list-addresses", "listAddresses", { parameters: E }, 200, page(publicAddress));
v("list-addresses-unreachable", "listAddresses", { parameters: E }, 200, page({ ...publicAddress, domains: [{ domain: "shop.example.com", use: "address", routing: "routed", tls: "failed", error: { code: "public_url_unreachable", message: "The address is routed, and it has no valid certificate.", detail: null } }], tls: "failed", error: { code: "public_url_unreachable", message: "The address is routed, and it has no valid certificate.", detail: "acme: the CA refused the order: no TXT record found at _acme-challenge.shop.example.com (dns)" } }));
v("list-addresses-routing-unavailable", "listAddresses", { parameters: E }, 200, page({ ...publicAddress, need: "tenants", type: "Telo.PublicHostPattern", primary: false, customDomains: false, value: null, wanted: { value: "https://*.tenants--shop-production-k3x9q2.apps.example.com", error: { code: "routing_unavailable", message: "The app declares a public address, and it cannot be routed where this environment runs.", detail: "no certificate covers *.tenants--shop-production-k3x9q2.apps.example.com" } }, domains: [], routing: "refused", tls: "unknown", error: { code: "routing_unavailable", message: "The address cannot be routed where this environment runs.", detail: "no certificate covers *.tenants--shop-production-k3x9q2.apps.example.com" } }));
v("list-addresses-pattern", "listAddresses", { parameters: E }, 200, page({ ...publicAddress, need: "tenants", type: "Telo.PublicHostPattern", primary: false, customDomains: false, value: null, wanted: { value: "https://*.tenants--shop-production-k3x9q2.apps.example.com", error: null }, domains: [], routing: "pending", tls: "issuing", dnsRecord: { type: "CNAME", name: "_acme-challenge.tenants.example.com", value: "challenge.example.net", status: "missing", note: null, checkedAt: null } }));
v("set-address", "setAddress", { parameters: { ...E, need: "site" }, body: { domain: "shop.example.com", extraDomains: ["www.example.com", "*.shop.example.com"] } }, 200, publicAddress);
v("list-domains", "listDomains", { parameters: E }, 200, page(domain));
v("create-domain", "createDomain", { parameters: E, headers: key, body: { domain: "shop.example.com" } }, 201, { ...domain, assignment: null, lastCheck: null });
v("create-domain-assigned", "createDomain", { parameters: E, body: { domain: "shop.example.com", assign: { need: "site", use: "address" } } }, 201, domain);
v("create-domain-extra", "createDomain", { parameters: E, body: { domain: "*.brand.example.com", assign: { use: "extra" } } }, 201, { ...domain, domain: "*.brand.example.com", assignment: { need: "site", use: "extra" } });
v("get-domain", "getDomain", { parameters: { ...E, domain: ids.domain } }, 200, { ...domain, verified: true, verifiedAt: later, expiresAt: null, lastCheck: { at: later, code: "verified" } });
v("delete-domain", "deleteDomain", { parameters: { ...E, domain: ids.domain } }, 204);
v("verify-domain", "verifyDomain", { parameters: { ...E, domain: ids.domain } }, 200, domain);
v("connect-domain", "connectDomain", { parameters: { ...E, domain: ids.domain } }, 200, { records: [{ ...challenge, note: null }, { type: "CNAME", name: "shop.example.com", value: "shop-production-k3x9q2.apps.example.com", note: null }], connect: { providerName: "Example DNS", url: "https://dns.example.com/connect" } });
v("list-volumes", "listVolumes", { parameters: E }, 200, { items: [volume, detached], nextCursor: null });
v("set-volume", "setVolume", { parameters: { ...E, need: "data" }, body: { sizeGib: 10, offering: "directory" } }, 200, { ...volume, sizeGib: 10, state: "resizing" });
v("delete-volume", "deleteVolume", { parameters: { ...E, volume: ids.volume } }, 202, { ...detached, state: "deleting" });
v("move-volume", "moveVolume", { parameters: { ...E, volume: ids.volume }, body: { need: "files" } }, 200, { ...volume, need: "files" });
v("list-need-claims", "listNeedClaims", { parameters: E }, 200, { items: [claim, detachedClaim], nextCursor: null });
v("list-need-claims-failing", "listNeedClaims", { parameters: E }, 200, page({ ...claim, state: "failing", message: "The provisioner refused the need: the field url is not one it supplies." }));
v("list-need-claims-deleting", "listNeedClaims", { parameters: E }, 200, page({ ...detachedClaim, state: "deleting", message: "The server is shutting down." }));
v("delete-need-claim", "deleteNeedClaim", { parameters: { ...E, claim: ids.detachedClaim } }, 202, { ...detachedClaim, state: "deleting" });
v("list-project-need-claims", "listProjectNeedClaims", { parameters: P }, 200, { items: [claim, detachedClaim], nextCursor: null });
v("list-project-volumes", "listProjectVolumes", { parameters: P, query: { app: ids.app } }, 200, page({ ...volume, environmentDeletedAt: later }));

v("head-archive", "headArchive", { parameters: { ...P, digest } }, 200);
v("put-archive", "putArchive", { parameters: { ...P, digest }, headers: { "Content-Type": "application/vnd.telo.application-archive.v1.tar+gzip" } }, 201);
v("put-archive-held", "putArchive", { parameters: { ...P, digest }, headers: { "Content-Type": "application/vnd.telo.application-archive.v1.tar+gzip" } }, 200);
v("put-source-archive", "putArchive", { parameters: { ...P, digest: source.digest }, headers: { "Content-Type": "application/vnd.telo.source-archive.v1.tar+gzip" } }, 201);
v("get-source-archive", "getArchive", { parameters: { ...P, digest: source.digest } }, 200, undefined, { headers: { "Content-Type": "application/vnd.telo.source-archive.v1.tar+gzip" } });
v("get-archive", "getArchive", { parameters: { ...P, digest } }, 200, undefined, { headers: { "Content-Type": "application/vnd.telo.application-archive.v1.tar+gzip" } });
v("get-archive-resumed", "getArchive", { parameters: { ...P, digest }, headers: { Range: "bytes=1048576-" } }, 206, undefined, { headers: { "Content-Type": "application/vnd.telo.application-archive.v1.tar+gzip", "Content-Range": "bytes 1048576-2097151/2097152" } });
v("list-telo-versions", "listTeloVersions", {}, 200, { items: [{ version: "0.150.0", kernels: ["node"], stored: true }], nextCursor: null, minimum: "0.150.0" });

v("list-targets", "listTargets", {}, 200, page(target, { drivers: [driver, { ...driver, name: "k8s-direct", label: "Kubernetes", connection: "direct", credentialsSchema: { type: "object" }, setup: { manifest: "apiVersion: v1\n", serviceAccount: { name: "telo", namespace: "telo" } } }] }));
v("list-targets-drivers", "listTargets", { query: { limit: "1" } }, 200, { items: [], nextCursor: null, drivers: [driver] });
v("create-target", "createTarget", { headers: key, body: { name: "eu-1", baseDomains: ["eu.example.com"] } }, 201, { ...target, driver: null, isolated: null, sessions: { max: 0, running: 0 }, settings: {}, facts: {}, agent: { state: "awaiting", version: null, generation: null, supported: false, enrolledAt: null, lastSeenAt: null, enrollmentExpiresAt: null }, status: "unverified", checkedAt: null, checks: null, capabilities: {}, platform: null }, { headers: etag });
v("create-target-direct", "createTarget", { body: { name: "cluster", driver: "k8s-direct", settings: { server: "https://k8s.example.com" }, credentials: { token: "secret" }, allowedProjectIds: [ids.project] } }, 201, { ...target, name: "cluster", driver: "k8s-direct", agent: null, credentialsSetAt: at, allowedProjectIds: [ids.project], allowedNamespaces: ["shop-*"] }, { headers: etag });
v("get-target", "getTarget", { parameters: T }, 200, target, { headers: etag });
v("update-target", "updateTarget", { parameters: T, headers: match, body: { settings: { memoryBudgetMiB: 4096 }, defaultBaseDomain: "apps.example.com", update: "manual", grants: ["prepare"], allowedProjectIds: null } }, 200, { ...target, update: "manual", version: 2 }, { headers: { ETag: '"2"' } });
v("update-target-sessions", "updateTarget", { parameters: T, headers: match, body: { sessions: { max: 4 } } }, 200, { ...target, version: 2 }, { headers: { ETag: '"2"' } });
v("list-target-sessions", "listTargetSessions", { parameters: T }, 200, page({ id: "k3x9q2", workspace: "shop", owner: { type: "user", id: "acc_1", name: "ana@example.com" }, status: "running", createdAt: at, lastActiveAt: later }));
v("delete-target", "deleteTarget", { parameters: T }, 202, { ...target, deletedAt: later });
v("test-target", "testTarget", { parameters: T }, 202, { requestedAt: at });
v("create-enrollment", "createEnrollment", { parameters: T }, 201, { token: enrollmentToken, expiresAt: later, commands: [{ driver: "docker", command: "curl -fsSL https://telo.example.com/agent/docker.sh -o docker.sh && sudo sh docker.sh" }] });
v("revoke-agent", "revokeAgent", { parameters: T }, 204);
const drain = { toTargetId: id("tgt", "2"), startedAt: later, startedBy: principal, remaining: 2, moving: 1, blocked: 0 };
v("drain-target", "drainTarget", { parameters: T, body: { toTargetId: id("tgt", "2") } }, 200, { ...target, drain });
v("drain-target-chosen", "drainTarget", { parameters: T, body: {} }, 200, { ...target, drain });
v("drain-target-forwarding", "drainTarget", { parameters: T, body: { toTargetId: id("tgt", "2") } }, 200, { ...target, drain: { ...drain, remaining: 0, moving: 0 }, forwarding: 2 });
v("undrain-target", "undrainTarget", { parameters: T }, 200, target);
v("list-target-environments", "listTargetEnvironments", { parameters: T }, 200, page({ environment, project, app, stage: stage(), move: { status: "moving", deployment: { ...summary, trigger: "drain", status: "preparing", finishedAt: null }, error: null } }));
v("list-forwards", "listForwards", { parameters: T }, 200, page({ environmentId: environment.id, project, app, stage: stage(), address: "https://shop.apps.example.com", record: "*.apps.example.com", resolvesHere: true, checkedAt: later, error: null }));
v("list-forwards-of-a-moved-stage", "listForwards", { parameters: T }, 200, page({ environmentId: environment.id, project, app, stage: movedStage, address: environment.url, record: new URL(environment.url).host, resolvesHere: true, checkedAt: later, error: null }));
v("list-need-offerings", "listNeedOfferings", {}, 200, page(needOffering));
v("create-need-offering", "createNeedOffering", { body: { name: "postgres", environmentId: ids.provisioner, allowedProjectIds: [ids.project] } }, 201, { ...needOffering, type: null, version: null, features: null, external: null, available: false });
v("create-need-offering-open-to-all", "createNeedOffering", { body: { name: "postgres", environmentId: ids.provisioner } }, 201, { ...needOffering, allowedProjectIds: null, type: null, version: null, features: null, external: null, available: false });
v("get-need-offering", "getNeedOffering", { parameters: { offering: ids.needOffering } }, 200, needOffering);
v("get-need-offering-unavailable", "getNeedOffering", { parameters: { offering: ids.needOffering } }, 200, { ...needOffering, available: false, message: "offering postgres supplies oci://ghcr.io/telorun/postgres DatabaseAccess; its environment now answers oci://ghcr.io/acme/queue QueueAccess" });
v("update-need-offering-closed", "updateNeedOffering", { parameters: { offering: ids.needOffering }, body: { allowedProjectIds: [] } }, 200, { ...needOffering, allowedProjectIds: [] });
v("update-need-offering-open-to-all", "updateNeedOffering", { parameters: { offering: ids.needOffering }, body: { allowedProjectIds: null } }, 200, { ...needOffering, allowedProjectIds: null });
v("delete-need-offering", "deleteNeedOffering", { parameters: { offering: ids.needOffering } }, 204);
v("list-base-domains", "listBaseDomains", {}, 200, page(baseDomain));
v("create-base-domain", "createBaseDomain", { headers: key, body: { domain: "eu.example.com" } }, 201, { ...baseDomain, verified: false, verifiedAt: null, challenge: { ...challenge, name: "_telo.eu.example.com" }, targetIds: [] });
v("get-base-domain", "getBaseDomain", { parameters: { baseDomain: ids.baseDomain } }, 200, baseDomain);
v("delete-base-domain", "deleteBaseDomain", { parameters: { baseDomain: ids.baseDomain } }, 204);
v("verify-base-domain", "verifyBaseDomain", { parameters: { baseDomain: ids.baseDomain } }, 200, { ...baseDomain, lastCheck: { at: later, code: "dns_unavailable" } });
v("list-tokens", "listTokens", {}, 200, page(token));
v("create-token", "createToken", { body: { name: "ci", role: "deployer", projects: [ids.project], stages: [ids.staging], expiresAt: "2027-01-01T00:00:00Z" } }, 201, { token: deployToken, record: { ...token, expiresAt: "2027-01-01T00:00:00Z" } });
v("revoke-token", "revokeToken", { parameters: { token: ids.token } }, 204);
v("list-trusts", "listTrusts", {}, 200, page(trust));
v("list-trusts-bound", "listTrusts", {}, 200, page({ ...trust, claims: { repository: ["Acme/Shop"], ref: ["refs/heads/main"], repository_id: ["74"], repository_owner_id: ["1"] }, lastUsedAt: later }));
v("create-trust-github", "createTrust", { headers: key, body: { type: "github", name: "main", repository: "acme/shop", ref: "refs/heads/main", role: "deployer", projects: [ids.project] } }, 201, trust);
v("create-trust-oidc", "createTrust", { body: { type: "oidc", name: "ci", issuer: "https://ci.example.com", claims: { sub: ["pipeline:acme/shop:main"] }, jwks: { keys: [] }, role: "deployer", stages: [ids.staging] } }, 201, { ...trust, name: "ci", type: "oidc", issuer: "https://ci.example.com", claims: { sub: ["pipeline:acme/shop:main"] }, projects: null, stages: [ids.staging] });
v("delete-trust", "deleteTrust", { parameters: { trust: ids.trust } }, 204);
v("list-audit", "listAudit", { query: { action: "deployment.created", actorId: ids.token, since: at, until: later } }, 200, page(entry));
v("list-audit-stage-moved", "listAudit", { query: { action: "stage.moved" } }, 200, page({ ...entry, action: "stage.moved", target: { type: "stage", id: ids.production }, metadata: { toTargetId: id("tgt", "2") } }));

// ---- members
const account = { type: "user", id: id("acc", "1"), name: "Ana" };
const newcomer = id("acc", "2");
const M = { ...P, account: newcomer };
const member = { accountId: newcomer, name: "Cleo", email: "cleo@example.net", role: "viewer", stages: null, status: "active", addedBy: account, addedAt: at };
const invitation = { id: id("inv", "1"), role: "deployer", stages: [ids.staging], createdBy: account, createdAt: at, expiresAt: "2026-12-08T10:00:00.000Z" };
const invitationToken = tokenOf("tpi_", { address, secret });
const offer = { projectName: "Shop", role: "deployer", stageNames: ["Staging"], invitedBy: account, expiresAt: invitation.expiresAt };
const signIn = (clientId) => ({ type: "oauth", issuer: address, clientId, resource: address, scopes: [] });
const isolated = { ...placement, isolated: true };
v("discover-one-sign-in-per-client", "discover", {}, 200, { ...discovery, features: ["members"], versionTypes: ["oci"], authorization: [signIn("telo-cli"), signIn("studio"), { type: "token" }] });
v("get-access-of-a-member", "getAccess", {}, 200, { principal: account, role: null, projects: null, stages: null, expiresAt: later, canCreateProjects: true, consoleUrl: null });
v("get-access-of-the-host-admin", "getAccess", {}, 200, { principal: account, role: "admin", projects: null, stages: null, expiresAt: later, canCreateProjects: true, consoleUrl: `${address}/console` });
v("list-stages-with-the-callers-role", "listStages", { parameters: P }, 200, { items: [stage({ role: "viewer", protected: true, placement: isolated }), { ...staging, role: "deployer", placement: { ...placement, isolated: null } }] });
v("list-members", "listMembers", { parameters: P, query: { limit: "1" } }, 200, { items: [{ ...member, accountId: account.id, name: "Ana", email: null, role: "admin" }], nextCursor: "opaque" });
v("list-members-limited-and-blocked", "listMembers", { parameters: P }, 200, page({ ...member, role: "deployer", stages: [], status: "blocked" }));
v("add-member", "addMember", { parameters: P, headers: key, body: { accountId: newcomer, role: "viewer" } }, 201, member);
v("add-member-limited", "addMember", { parameters: P, body: { accountId: newcomer, role: "deployer", stages: [ids.staging] } }, 201, { ...member, role: "deployer", stages: [ids.staging] });
v("update-member", "updateMember", { parameters: M, body: { stages: [ids.staging, ids.production] } }, 200, { ...member, role: "deployer", stages: [ids.staging, ids.production], email: null });
v("update-member-lifting-the-limit", "updateMember", { parameters: M, body: { role: "admin", stages: null } }, 200, { ...member, role: "admin" });
v("remove-member", "removeMember", { parameters: M }, 204);
v("list-invitations", "listInvitations", { parameters: P }, 200, page(invitation));
v("create-invitation", "createInvitation", { parameters: P, body: { role: "deployer", stages: [ids.staging] } }, 201, { token: invitationToken, url: `${address}/#invitation=${invitationToken}`, record: invitation });
v("create-invitation-of-a-host-with-no-page", "createInvitation", { parameters: P, body: { role: "viewer" } }, 201, { token: invitationToken, url: null, record: { ...invitation, role: "viewer", stages: null } });
v("revoke-invitation", "revokeInvitation", { parameters: { invitation: invitation.id } }, 204);
v("read-invitation", "readInvitation", { body: { token: invitationToken } }, 200, offer);
v("read-invitation-with-no-limit", "readInvitation", { body: { token: invitationToken } }, 200, { ...offer, stageNames: null });
v("accept-invitation", "acceptInvitation", { headers: key, body: { token: invitationToken } }, 200, { ...project, role: "deployer" });
v("list-audit-invitation-accepted", "listAudit", { query: { action: "invitation.accepted" } }, 200, page({ ...entry, actor: account, action: "invitation.accepted", target: { type: "invitation", id: invitation.id }, metadata: {} }));
write("requests.json", vectors);

// ---- refusals
const refusals = [];
const r = (code, request, status, send = {}, extensions = {}, errors) => refusals.push({ name: `${code.replaceAll("_", "-")}${refusals.some((one) => one.response.body.code === code) ? `-${status}-${refusals.length}` : ""}`, request, ...send, response: { status, headers: { "Content-Type": "application/problem+json", ...(status === 401 ? { "WWW-Authenticate": 'Bearer realm="telo-deploy"' } : {}), ...(status === 429 || status === 503 ? { "Retry-After": "5" } : {}) }, body: { type: "about:blank", title: code.replaceAll("_", " "), status, code, ...extensions, ...(errors ? { errors } : {}) } } });
r("validation_failed", "listProjects", 400, { query: { limit: "0" } }, {}, [{ pointer: "/query/limit", code: "out_of_range", message: "is less than 1" }]);
r("validation_failed", "setDefaultStage", 422, { parameters: P, body: { stageId: ids.production } }, {}, [{ pointer: "/body/stageId", code: "invalid_value", message: "A protected stage cannot be the default." }]);
r("validation_failed", "createTarget", 422, { body: { name: "eu-1", baseDomains: ["telo.lab.internal"] } }, {}, [{ pointer: "/body/baseDomains/0", code: "invalid", message: "is the control plane's own host (telo.lab.internal), which only the target of the machine it runs on may hold while its authority signs the certificates of other machines" }]);
r("idempotency_key_required", "restart", 400, { parameters: E });
r("unauthorized", "getAccess", 401);
r("origin_not_allowed", "getAccess", 403, { headers: { Origin: "https://studio.attacker.example" } });
r("insufficient_role", "createDeployment", 403, { parameters: E, headers: key, body: { version: archive } }, { requiredRole: "admin", stageId: ids.production });
r("not_found", "getEnvironment", 404, { parameters: E });
r("feature_unsupported", "promote", 404, { parameters: E, headers: key }, { feature: "promote" });
r("stage_required", "lookup", 422, { query: { project: "acme" } }, { stages: [{ id: ids.staging, name: "Staging", slug: "staging" }] });
r("slug_taken", "createApp", 409, { parameters: P, body: { name: "Shop", source: { type: "workspace", name: "Shop" } } });
r("app_source_mismatch", "createApp", 409, { parameters: P, body: { name: "Store", source: { type: "workspace", path: "apps/store", name: "Store" }, missingPaths: ["apps/shop"] } }, { apps: [{ id: ids.app, name: "Shop", slug: "shop", source: app.source }] });
r("placement_required", "createStage", 422, { parameters: P, body: { name: "Staging" } });
r("placement_required", "drainTarget", 422, { parameters: T, body: {} });
const inUse = "An app was deployed in the stage, so its placement is changed by moving it.";
r("stage_in_use", "updateStage", 409, { parameters: S, headers: match, body: { placement: { kind: "target", targetId: id("tgt", "2") } } }, { detail: inUse }, [{ pointer: "/body/placement", code: "stage_in_use", message: inUse }]);
const noSlug = "The name gives no slug; send one.";
r("validation_failed", "createProject", 422, { headers: key, body: { name: "日本" } }, { detail: noSlug }, [{ pointer: "/body/slug", code: "required", message: noSlug }]);
r("feature_unsupported", "moveStage", 404, { parameters: S, headers: match, body: { placement: { kind: "target", targetId: id("tgt", "2") } } }, { feature: null, detail: "The stage has apps on a subscription, and only apps on a target are moved." });
r("need_offering_exists", "moveStage", 409, { parameters: S, headers: match, body: { placement: { kind: "target", targetId: id("tgt", "2") } } }, { detail: "An app in the stage holds a need offering, so the stage is not moved.", needOfferingIds: [ids.needOffering] });
r("environment_exists", "deleteTarget", 409, { parameters: T }, { detail: "Apps on several targets have addresses under eu.example.com, a base domain of this target.", environmentIds: [ids.environment, ids.stagingEnvironment] });
r("validation_failed", "scale", 400, { parameters: E, body: {} }, {}, [{ pointer: "/body", code: "validation_failed", message: "names neither replicas nor scaleToZero" }]);
r("validation_failed", "scale", 422, { parameters: E, body: { scaleToZero: false } }, {}, [{ pointer: "/body/scaleToZero", code: "validation_failed", message: "this placement scales every environment to zero" }]);
r("validation_failed", "scale", 422, { parameters: E, body: { scaleToZero: true } }, {}, [{ pointer: "/body/scaleToZero", code: "validation_failed", message: "this placement cannot scale an environment to zero" }]);
r("version_not_wakeable", "scale", 409, { parameters: E, body: { scaleToZero: true } });
r("validation_failed", "createNeedOffering", 422, { body: { name: "analytics", environmentId: ids.environment } }, {}, [{ pointer: "/body/environmentId", code: "validation_failed", message: "shop's version 1.0.0 in production declares no telo.run/provisioner+http port" }]);
r("validation_failed", "setNeed", 422, { parameters: { ...E, need: "db" }, body: { values: { url: "postgres://db.example.com/shop" }, offering: "postgres" } }, {}, [{ pointer: "/body", code: "validation_failed", message: "names values and an offering; give one of them" }]);
r("validation_failed", "setNeed", 422, { parameters: { ...E, need: "db" }, body: { offering: "postgress" } }, {}, [{ pointer: "/body/offering", code: "validation_failed", message: "No offering postgress is open to this project; open are postgres, reporting." }]);
r("slug_taken", "createNeedOffering", 409, { body: { name: "postgres", environmentId: ids.provisioner } });
r("need_offering_exists", "createNeedOffering", 409, { body: { name: "postgres-two", environmentId: ids.provisioner } }, { detail: "The environment holds the need offering postgres.", needOfferingIds: [ids.needOffering] });
r("need_offering_exists", "deleteEnvironment", 409, { parameters: { environment: ids.provisioner } }, { detail: "The environment holds the need offering postgres.", needOfferingIds: [ids.needOffering] });
r("need_offering_exists", "deleteApp", 409, { parameters: A, query: { purge: "true" } }, { detail: "An environment of the app holds the need offering postgres.", needOfferingIds: [ids.needOffering] });
r("need_offering_exists", "drainTarget", 409, { parameters: T, body: { toTargetId: id("tgt", "2") } }, { detail: "The target holds the environment of the need offering postgres.", needOfferingIds: [ids.needOffering] });
r("need_claim_exists", "deleteNeedOffering", 409, { parameters: { offering: ids.needOffering } }, { detail: `The offering holds need claims. ${ids.claim}, ${ids.detachedClaim} is being deleted: the server is shutting down`, needClaimIds: [ids.claim, ids.detachedClaim] });
r("need_claim_attached", "deleteNeedClaim", 409, { parameters: { ...E, claim: ids.claim } }, { detail: "The claim is attached to the need db." });
r("environment_suspended", "redeploy", 409, { parameters: E, headers: key, body: {} });
r("environment_exists", "createEnvironment", 409, { parameters: A, body: { stageId: ids.production } }, { environmentIds: [ids.environment] });
r("target_hosts_control_plane", "deleteTarget", 409, { parameters: T });
r("current_deployment_missing", "restart", 409, { parameters: E, headers: key });
r("rollback_candidate_missing", "rollback", 409, { parameters: E, headers: key, body: {} });
r("promotion_source_invalid", "promote", 422, { parameters: E, headers: key, body: { sourceEnvironmentId: ids.environment, sourceDeploymentId: ids.source } });
r("source_deployment_changed", "promote", 409, { parameters: E, headers: key, body: { sourceEnvironmentId: ids.stagingEnvironment, sourceDeploymentId: ids.source } }, { currentDeploymentId: ids.previous });
r("deployment_not_cancelable", "cancelDeployment", 409, { parameters: D }, { deploymentStatus: "applying" });
r("recorded_value_erased", "rollback", 409, { parameters: E, headers: key, body: { deploymentId: ids.previous } }, { names: ["STRIPE_KEY"], redeployDeploymentId: ids.previous });
r("variable_reserved", "writeVariables", 422, { parameters: E, body: { set: { TELO_HOST_STATE_DIR: { value: "/x" } } } }, {}, [{ pointer: "/body/set/TELO_HOST_STATE_DIR", code: "variable_reserved", message: "The host sets it." }]);
r("variable_name_invalid", "writeVariables", 422, { parameters: E, body: { set: { "NOT-A-NAME": { value: "x" } } } }, {}, [{ pointer: "/body/set/NOT-A-NAME", code: "variable_name_invalid", message: "It is no variable's name." }]);
r("address_in_use", "createDomain", 409, { parameters: E, body: { domain: "shop.example.com" } });
r("base_domain_in_use", "deleteBaseDomain", 409, { parameters: { baseDomain: ids.baseDomain } });
r("domain_not_assignable", "setAddress", 422, { parameters: { ...E, need: "site" }, body: { domain: "shop.example.com", extraDomains: [] } }, {}, [{ pointer: "/body/domain", code: "domain_unverified", message: "The domain is not verified." }]);
r("volume_attached", "deleteVolume", 409, { parameters: { ...E, volume: ids.volume } }, { need: "data" });
r("archive_missing", "createDeployment", 409, { parameters: E, headers: key, body: { version: archive } }, { digest });
r("archive_missing", "createDeployment", 409, { parameters: E, headers: key, body: { version: source } }, { digest: source.digest });
r("archive_digest_mismatch", "putArchive", 422, { parameters: { ...P, digest } }, { actualDigest: `sha256:${"e".repeat(64)}` });
r("archive_too_large", "putArchive", 413, { parameters: { ...P, digest } });
r("version_unavailable", "createDeployment", 422, { parameters: E, headers: key, body: { version: { type: "oci", version: "9.9.9" } } });
r("version_type_unsupported", "createDeployment", 422, { parameters: E, headers: key, body: { version: archive } }, { versionTypes: ["oci"] });
r("telo_version_required", "createDeployment", 422, { parameters: E, headers: key, body: { version: archive } });
r("telo_version_unsupported", "createDeployment", 422, { parameters: E, headers: key, body: { version: archive, runtime: { telo: "0.1.0" } } }, { minimum: "0.150.0" });
r("telo_version_unsupported", "createDeployment", 422, { parameters: E, headers: key, body: { version: archive, runtime: { telo: "0.150.0+unreleased" } } }, { minimum: null });
r("telo_version_unsupported", "createDeployment", 422, { parameters: E, headers: key, body: { version: source, runtime: { telo: "0.150.0" } } }, { minimum: null });
r("release_signature_invalid", "createDeployment", 422, { parameters: E, headers: key, body: { version: archive, runtime: { telo: "0.150.0" } } });
r("release_older", "createDeployment", 409, { parameters: E, headers: key, body: { version: archive, runtime: { telo: "0.149.0" } } });
r("version_mismatch", "updateApp", 412, { parameters: A, headers: match, body: { name: "Store" } }, { currentVersion: 4 });
r("precondition_required", "updateApp", 428, { parameters: A, body: { name: "Store" } });
r("idempotency_key_reused", "redeploy", 422, { parameters: E, headers: key, body: { deploymentId: ids.previous } });
r("storage_full", "putArchive", 507, { parameters: { ...P, digest } });
r("rate_limited", "verifyDomain", 429, { parameters: { ...E, domain: ids.domain } });
r("overloaded", "putArchive", 503, { parameters: { ...P, digest } });
r("internal_error", "getAccess", 500);
r("internal_error", "getAccess", 503);
const accept = { body: { token: tokenOf("tpi_", { address, secret }) } };
r("account_required", "acceptInvitation", 403, accept, { detail: "A deploy token is nobody's account: sign in to accept an invitation." });
r("invitation_invalid", "readInvitation", 404, accept, { detail: "This invitation cannot be used. Ask for another." });
r("member_exists", "acceptInvitation", 409, accept, { detail: "Cleo is a member of Shop already." });
r("member_exists", "addMember", 409, { parameters: P, body: { accountId: id("acc", "2"), role: "viewer" } }, { detail: "Cleo is a member of Shop already." });
const strange = id("stg", "9");
const noStage = (pointer, message = "is no stage of the project") => ({ pointer, code: "invalid_value", message });
const limited = { detail: "The limit names a stage this project does not have." };
r("validation_failed", "addMember", 422, { parameters: P, body: { accountId: newcomer, role: "deployer", stages: [ids.staging, strange] } }, limited, [noStage("/body/stages/1")]);
r("validation_failed", "updateMember", 422, { parameters: M, body: { stages: [strange] } }, limited, [noStage("/body/stages/0")]);
r("validation_failed", "createInvitation", 422, { parameters: P, body: { role: "deployer", stages: [strange] } }, limited, [noStage("/body/stages/0")]);
r("validation_failed", "createToken", 422, { body: { name: "ci", role: "deployer", projects: [ids.project], stages: [strange] } }, { detail: "The limit names a stage or a project that is not there." }, [noStage("/body/stages/0", "is a stage of none of the projects")]);
r("validation_failed", "createTrust", 422, { body: { type: "github", name: "main", repository: "acme/shop", role: "deployer", projects: [id("prj", "9")] } }, { detail: "The limit names a stage or a project that is not there." }, [{ pointer: "/body/projects/0", code: "invalid_value", message: "is no project" }]);
r("last_project_admin", "removeMember", 409, { parameters: { ...P, account: id("acc", "1") } }, { detail: "Ana is the last admin of Shop: make somebody else its admin first." });
r("last_project_admin", "updateMember", 409, { parameters: { ...P, account: id("acc", "1") }, body: { role: "viewer" } }, { detail: "Ana is the last admin of Shop who is not blocked: make somebody else its admin first." });
r("insufficient_role", "createProject", 403, { headers: key, body: { name: "Shop" } }, { detail: "This account may not create projects here. Ask for an invitation to one, or ask the host's admin to let you create them.", requiredRole: null, stageId: null });
r("insufficient_role", "listTargets", 403, {}, { detail: "Only the host's admin, with a credential limited to nothing, may do this.", requiredRole: null, stageId: null });

const bad = [];
const b = (name, definition, value, pointer) => bad.push({ name, definition, value, pointer });
b("unknown-member", "CreateDeployment", { version: archive, force: true }, "/force");
b("no-version", "CreateDeployment", {}, "/version");
b("archive-with-a-tag", "CreateDeployment", { version: { ...archive, version: "1.0.0" } }, "/version/version");
b("version-of-no-type", "CreateDeployment", { version: { type: "tarball", digest } }, "/version/type");
b("source-with-its-archive", "CreateDeployment", { version: { ...source, archive: digest } }, "/version/archive");
b("telo-range", "CreateDeployment", { version: archive, runtime: { telo: ">=0.150.0" } }, "/runtime/telo");
b("telo-of-other-build-metadata", "CreateDeployment", { version: archive, runtime: { telo: "0.150.0+build.1" } }, "/runtime/telo");
b("runtime-artifacts", "CreateDeployment", { version: archive, runtime }, "/runtime/artifacts");
b("commit-without-ignored-count", "CreateDeployment", { version: archive, provenance: { commit: provenance.commit } }, "/provenance/gitIgnoredFiles");
b("ignored-count-without-commit", "CreateDeployment", { version: archive, provenance: { gitIgnoredFiles: 0 } }, "/provenance/commit");
b("ignored-count-negative", "CreateDeployment", { version: archive, provenance: { ...provenance, gitIgnoredFiles: -1 } }, "/provenance/gitIgnoredFiles");
b("short-commit", "CreateDeployment", { version: archive, provenance: { commit: "4f2c9a1", gitIgnoredFiles: 0 } }, "/provenance/commit");
b("promotion-without-what-was-seen", "Promote", { sourceEnvironmentId: ids.stagingEnvironment }, "/sourceDeploymentId");
b("empty-change", "UpdateApp", {}, "");
b("empty-write", "WriteVariables", {}, "");
b("value-not-text", "WriteVariables", { set: { REGION: { value: 1 } } }, "/set/REGION/value");
b("no-instances", "Scale", { replicas: 0 }, "/replicas");
b("id-of-another-shape", "SetDefaultStage", { stageId: "production" }, "/stageId");
b("wildcard-base-domain", "CreateBaseDomain", { domain: "*.example.com" }, "/domain");
b("trust-of-a-github-claim-map", "CreateTrust", { type: "github", name: "ci", repository: "acme/shop", claims: { sub: ["x"] }, role: "deployer" }, "/claims");
b("role-nobody-has", "CreateToken", { name: "ci", role: "owner" }, "/role");
b("name-ending-in-a-no-break-space", "CreateProject", { name: "Acme\u00a0" }, "/name");
b("name-in-two-lines", "CreateProject", { name: "Acme\nShop" }, "/name");
b("name-too-long", "CreateProject", { name: "\u{1f600}".repeat(101) }, "/name");
b("ref-in-two-lines", "CreateTrust", { type: "github", name: "ci", repository: "acme/shop", ref: "refs/heads/a\u2028b", role: "deployer" }, "/ref");
b("expiry-on-no-day", "CreateToken", { name: "ci", role: "deployer", expiresAt: "2027-02-30T00:00:00Z" }, "/expiresAt");
b("expiry-without-a-zone", "CreateToken", { name: "ci", role: "deployer", expiresAt: "2027-02-28T00:00:00" }, "/expiresAt");
b("project-named-twice", "CreateToken", { name: "ci", role: "deployer", projects: [ids.project, ids.project] }, "/projects");
b("offering-name-in-capitals", "SetNeedValues", { offering: "Postgres" }, "/offering");
b("offering-name-too-long", "CreateNeedOffering", { name: "a".repeat(25), environmentId: ids.provisioner }, "/name");
b("offering-without-an-environment", "CreateNeedOffering", { name: "postgres" }, "/environmentId");
b("offering-project-named-twice", "UpdateNeedOffering", { allowedProjectIds: [ids.project, ids.project] }, "/allowedProjectIds");
b("offering-update-without-projects", "UpdateNeedOffering", {}, "/allowedProjectIds");
b("empty-scale", "Scale", {}, "");
b("move-with-a-namespace", "MoveStage", { placement: { kind: "target", targetId: ids.target, namespace: "shop" } }, "/placement/namespace");
b("instances-in-parts", "Scale", { replicas: 1.5 }, "/replicas");
b("member-without-an-account", "AddMember", { role: "viewer" }, "/accountId");
b("member-change-of-nothing", "UpdateMember", {}, "");
b("invitation-to-a-role-nobody-has", "CreateInvitation", { role: "owner" }, "/role");
b("invitation-without-its-token", "InvitationToken", {}, "/token");
write("refusals.json", { refusals, requests: bad });

// ---- tokens
write("tokens.json", {
  valid: [
    { name: "deploy-with-ca", text: deployToken, content: { kind: "deploy", address, ca, secret } },
    { name: "deploy-with-a-path", text: tokenOf("tdt_", { address: "https://console.telo.cloud/acme", secret }), content: { kind: "deploy", address: "https://console.telo.cloud/acme", secret } },
    { name: "enrollment", text: enrollmentToken, content: { kind: "enrollment", address, ca, secret } },
    { name: "sign-in-code", text: tokenOf("tsc_", { address, ca, secret }), content: { kind: "sign-in-code", address, ca, secret } },
    { name: "invite", text: tokenOf("tin_", { address, secret }), content: { kind: "invite", address, secret } },
    { name: "refresh", text: tokenOf("trt_", { address, ca, secret }), content: { kind: "refresh", address, ca, secret } },
    { name: "project-invitation", text: tokenOf("tpi_", { address, secret }), content: { kind: "project-invitation", address, secret } },
    { name: "project-invitation-with-ca", text: tokenOf("tpi_", { address, ca, secret }), content: { kind: "project-invitation", address, ca, secret } },
    { name: "loopback", text: tokenOf("tdt_", { address: "http://127.0.0.1:8080", secret }), content: { kind: "deploy", address: "http://127.0.0.1:8080", secret } },
    { name: "unknown-member-ignored", text: tokenOf("tdt_", { address, hint: "x", secret }), content: { kind: "deploy", address, secret }, reencodes: false },
  ],
  invalid: [
    { name: "empty", text: "" },
    { name: "no-prefix", text: deployToken.slice(4) },
    { name: "unknown-prefix", text: `txx_${deployToken.slice(4)}` },
    { name: "cut-short", text: deployToken.slice(0, -5) },
    { name: "padded", text: `${tokenOf("tdt_", { address, secret })}=` },
    { name: "invite-padded", text: `${tokenOf("tin_", { address, secret })}=` },
    { name: "invite-cut-short", text: tokenOf("tin_", { address, secret }).slice(0, -5) },
    { name: "refresh-padded", text: `${tokenOf("trt_", { address, secret })}=` },
    { name: "refresh-cut-short", text: tokenOf("trt_", { address, secret }).slice(0, -5) },
    { name: "project-invitation-padded", text: `${tokenOf("tpi_", { address, secret })}=` },
    { name: "project-invitation-cut-short", text: tokenOf("tpi_", { address, secret }).slice(0, -5) },
    { name: "standard-base64-alphabet", text: "tdt_+/+/" },
    { name: "spaces", text: `${deployToken} ` },
    { name: "not-json", text: tokenOf("tdt_", "not json") },
    { name: "not-an-object", text: tokenOf("tdt_", "[]") },
    { name: "null", text: tokenOf("tdt_", "null") },
    { name: "no-address", text: tokenOf("tdt_", { secret }) },
    { name: "address-not-a-string", text: tokenOf("tdt_", { address: 1, secret }) },
    { name: "address-not-https", text: tokenOf("tdt_", { address: "http://telo.apps.example.com", secret }) },
    { name: "address-with-credentials", text: tokenOf("tdt_", { address: "https://a:b@telo.apps.example.com", secret }) },
    { name: "address-not-normalized", text: tokenOf("tdt_", { address: `${address}/`, secret }) },
    { name: "no-secret", text: tokenOf("tdt_", { address }) },
    { name: "short-secret", text: tokenOf("tdt_", { address, secret: Buffer.alloc(31, 7).toString("base64url") }) },
    { name: "ca-uppercase", text: tokenOf("tdt_", { address, ca: ca.toUpperCase(), secret }) },
    { name: "ca-not-sha256", text: tokenOf("tdt_", { address, ca: "d".repeat(40), secret }) },
  ],
  several: [
    { name: "two-addresses", text: `${deployToken}\n  ${tokenOf("tdt_", { address: "https://console.telo.cloud/acme", secret })}\n`, addresses: [address, "https://console.telo.cloud/acme"] },
    { name: "none", text: " \n", addresses: [] },
    { name: "one-address-twice", text: `${deployToken} ${deployToken}`, refused: true },
    { name: "one-bad", text: `${deployToken} tdt_x`, refused: true },
  ],
});
