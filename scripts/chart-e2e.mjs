#!/usr/bin/env node
// `node scripts/chart-e2e.mjs` — the hub chart (which carries hub-web as `web`) and the hub-web chart in each of their configurations.
//
//   node scripts/chart-e2e.mjs render
//       No cluster: every configuration of the two charts is linted and rendered as strictly as Flux's
//       post-render reads it (a repeated mapping key fails the upgrade there while `helm install`
//       accepts it), the pod, objects and secrets hub-web promises are read off the render, the values each
//       chart must refuse are refused, and the coverage check fails a values key (or enum value) of either
//       chart's schema no configuration turns on and off, the hub chart's `web.*` counted against hub-web's.
//   node scripts/chart-e2e.mjs install <configuration> [--hub-web-image <ref>]
//       On the current kube context: the hub-web chart alone (`hub-web-ingress`, shape `site`) is installed behind
//       ingress-nginx, and its pods are checked as uid 1000 on a read-only root and `/health` through the ingress
//       (`verifySite`). The hub chart is rendered only: its pod needs PostgreSQL, a bucket and an embedder.
//       Leaves the release running.
//   node scripts/chart-e2e.mjs all --shape site [--skip <configuration>]... [--hub-web-image <ref>]
//       Installs, checks and uninstalls each configuration of the cluster shape in turn.
//   node scripts/chart-e2e.mjs uninstall
//       Removes every release this script made.
//
//   cluster shapes: site (ingress-nginx). The image is loaded into the cluster's nodes and pulled only when absent.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parse, parseAllDocuments } from "yaml";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HUB_CHART = join(ROOT, "apps/hub/chart");
const HUB_WEB_CHART = join(ROOT, "apps/hub-web/chart");
const CHARTS = { hub: HUB_CHART, "hub-web": HUB_WEB_CHART };
const KUBE_VERSION = "1.31.0";
const INGRESS_NGINX = "https://raw.githubusercontent.com/kubernetes/ingress-nginx/controller-v1.12.1/deploy/static/provider/kind/deploy.yaml";
const SITE_HOST = "hub-web.e2e.test";

const work = mkdtempSync(join(tmpdir(), "chart-e2e-"));

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["pipe", "pipe", "inherit"], ...options });
}
function tryRun(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}`, stdout: result.stdout ?? "" };
}
const kubectl = (args, options) => run("kubectl", args, options);
const apply = (manifest) => kubectl(["apply", "-f", "-"], { input: manifest, stdio: ["pipe", "inherit", "inherit"] });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, seconds, probe) {
  const deadline = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < deadline) {
    last = await probe();
    if (last?.ok) return last;
    await sleep(3000);
  }
  throw new Error(`${what}: not within ${seconds} s${last?.detail ? `: ${last.detail}` : ""}`);
}

// ---------------------------------------------------------------------------------------------
// The configurations. `values(env)` is what the chart is given; `env` holds the image.

/** @typedef {{ name: string, chart: string, shape: string, release: string, values: (env: object) => object, expect: object, renderOnly?: string }} Configuration */

function configurations() {
  /** @type {Configuration[]} */
  return [
    {
      // The site alone behind ingress-nginx; the only configuration of either chart a cluster installs.
      name: "hub-web-ingress",
      chart: "hub-web",
      shape: "site",
      release: "hub-web",
      values: ({ hubWebImage }) => ({
        image: hubWebImage,
        hubApiOrigin: "http://telo-hub.hub.svc:8040",
        hubBrowserApiOrigin: "https://hub.e2e.test",
        resources: { requests: { cpu: "50m", memory: "64Mi" } },
        ingress: { enabled: true, className: "nginx", host: SITE_HOST },
      }),
      expect: { env: { HUB_API_ORIGIN: "http://telo-hub.hub.svc:8040", HUB_BROWSER_API_ORIGIN: "https://hub.e2e.test", SITE_ORIGIN: `https://${SITE_HOST}` }, route: "Ingress", replicas: 2 },
    },
    {
      // A Gateway route on a wildcard host (so the origin is given), one replica (no budget), a digest, sign-in and analytics.
      name: "hub-web-gateway",
      chart: "hub-web",
      shape: "none",
      release: "hub-web",
      renderOnly: "a digest names a published image, and a Gateway is not what the site's install runs on",
      values: () => ({
        image: { repository: "ghcr.io/acme/hub-web", digest: `sha256:${"2".repeat(64)}`, pullPolicy: "Always" },
        imagePullSecrets: [{ name: "acme-pull" }],
        hubApiOrigin: "http://telo-hub.hub.svc:8040",
        siteOrigin: "https://hub.example.com",
        oidc: { issuer: "https://auth.example.com", clientId: "hub-web" },
        plausibleScriptUrl: "https://plausible.example.com/js/script.js",
        replicas: 1,
        resources: { requests: { cpu: "100m", memory: "128Mi" }, limits: { memory: "512Mi" } },
        extraEnv: [{ name: "EXTRA", value: "1" }],
        httpRoute: { enabled: true, hostnames: ["*.example.com"], parentRefs: [{ name: "public", namespace: "gateway-system" }] },
      }),
      expect: { env: { HUB_API_ORIGIN: "http://telo-hub.hub.svc:8040", SITE_ORIGIN: "https://hub.example.com", OIDC_ISSUER: "https://auth.example.com", OIDC_CLIENT_ID: "hub-web", EXTRA: "1" }, route: "HTTPRoute", replicas: 1 },
    },
    {
      // Both routes on one host (the origin is derived), placed and pinned by tag, pulled never.
      name: "hub-web-both-routes",
      chart: "hub-web",
      shape: "none",
      release: "hub-web",
      renderOnly: "a pod placed on labels no CI node carries is never scheduled",
      values: () => ({
        image: { tag: "1.0.0", pullPolicy: "Never" },
        hubApiOrigin: "http://telo-hub.hub.svc:8040",
        podAnnotations: { "acme.example.com/owner": "web" },
        nodeSelector: { "kubernetes.io/os": "linux" },
        tolerations: [{ operator: "Exists", effect: "NoSchedule" }],
        ingress: { enabled: true, annotations: { "nginx.ingress.kubernetes.io/proxy-body-size": "1m" }, host: "hub.example.com", tlsSecretName: "hub-tls" },
        httpRoute: { enabled: true, hostnames: ["hub.example.com"], parentRefs: [{ name: "public" }] },
      }),
      expect: { env: { SITE_ORIGIN: "https://hub.example.com" }, route: "both", replicas: 2 },
    },
    {
      // The whole hub: the site on a host of its own, the origins filled in from the two settings the operator makes.
      name: "hub-full",
      chart: "hub",
      shape: "none",
      release: "hub",
      renderOnly: "the hub's pod needs PostgreSQL, a bucket and an embedder: the hub's own e2e suite runs it",
      values: () => ({
        ...hubRequired(1),
        ingress: { enabled: true, className: "nginx", annotations: { "nginx.ingress.kubernetes.io/proxy-body-size": "1m" }, host: "telo.example.com", tlsSecretName: "hub-tls" },
        web: { hubBrowserApiOrigin: "https://telo.example.com", ingress: { enabled: true, host: "hub.example.com" } },
      }),
      expect: { web: true, route: "Ingress", env: { HUB_API_ORIGIN: "http://telo-hub:8040", HUB_BROWSER_API_ORIGIN: "https://telo.example.com", SITE_ORIGIN: "https://hub.example.com" } },
    },
    {
      // The API alone, every other value set: no object of the site renders.
      name: "hub-alone",
      chart: "hub",
      shape: "none",
      release: "hub",
      renderOnly: "the hub's pod needs PostgreSQL, a bucket and an embedder: the hub's own e2e suite runs it",
      values: () => ({
        web: { enabled: false },
        image: { repository: "ghcr.io/acme/hub", tag: "9.9.9", pullPolicy: "Always" },
        imagePullSecrets: [{ name: "acme-pull" }],
        resources: { requests: { cpu: "500m", memory: "512Mi" }, limits: { memory: "2Gi" } },
        podAnnotations: { "acme.example.com/owner": "hub" },
        nodeSelector: { "kubernetes.io/os": "linux" },
        tolerations: [{ operator: "Exists", effect: "NoSchedule" }],
        database: { existingSecret: { name: "hub-db-2", key: "DATABASE_URL" } },
        bucket: { name: "telo-manifests-2", endpoint: "https://minio.example.com", forcePathStyle: true, existingSecret: { name: "hub-bucket-2", accessKeyIdKey: "ACCESS_KEY", secretAccessKeyKey: "SECRET_KEY" } },
        embedder: {
          baseUrl: "http://embedder-2/v1", model: "acme-embed", dimensions: 1024, batchSize: 16, queryPrompt: "query: {text}", passagePrompt: "passage: {text}",
          apiKey: { existingSecret: { name: "embedder-key", key: "KEY" } },
        },
        seedRefs: ["oci://ghcr.io/telorun/console"],
        manifestCaches: ["https://manifests.acme.dev"],
        tracking: { enabled: false, cron: "0 */6 * * *" },
        ingestRev: 2,
        vectorMinScore: 0.4,
        registerRateLimit: { limit: 10, window: "1m" },
        extraEnv: [{ name: "EXTRA", value: "1" }],
        httpRoute: { enabled: true, hostnames: ["telo.example.com"], parentRefs: [{ name: "public", namespace: "gateway-system" }] },
      }),
      expect: { web: false },
    },
    {
      // The hub by digest and never pulled, the site off.
      name: "hub-pinned-digest",
      chart: "hub",
      shape: "none",
      release: "hub",
      renderOnly: "a digest names a published image: no kind node holds one",
      values: () => ({
        ...hubRequired(3),
        web: { enabled: false },
        image: { digest: `sha256:${"3".repeat(64)}`, pullPolicy: "Never" },
      }),
      expect: { web: false },
    },
  ];
}

/** The hub's required values; `n` tells one configuration's from another's. */
function hubRequired(n) {
  return {
    database: { existingSecret: { name: `hub-db-${n}` } },
    bucket: { name: `telo-manifests-${n}`, endpoint: `https://s3-${n}.example.com`, existingSecret: { name: `hub-bucket-${n}` } },
    embedder: { baseUrl: `http://embedder-${n}/v1` },
  };
}

// Values hub-web must refuse, beside a hub address and an Ingress host unless a refusal sets its own. `says` is the
// key to set, and a schema refusal names the key it found wrong.
const HUB_WEB_BASE = ["hubApiOrigin=http://telo-hub:8040", "ingress.enabled=true", "ingress.host=hub.example.com"];
const HUB_WEB_REFUSALS = [
  { name: "no hub address", set: ["hubApiOrigin="], says: "hubApiOrigin is required" },
  { name: "a sign-in issuer without a client", set: ["oidc.issuer=https://auth.example.com"], says: "oidc.clientId is required when oidc.issuer is set" },
  { name: "a sign-in client without an issuer", set: ["oidc.clientId=hub-web"], says: "oidc.issuer is required when oidc.clientId is set" },
  { name: "an Ingress without a host", set: ["ingress.host="], says: "ingress.host is required when ingress.enabled is true" },
  { name: "an HTTPRoute without hostnames", set: ["httpRoute.enabled=true", "httpRoute.parentRefs[0].name=public"], says: "httpRoute.hostnames is required when httpRoute.enabled is true" },
  { name: "an HTTPRoute without parentRefs", set: ["httpRoute.enabled=true", "httpRoute.hostnames[0]=hub.example.com"], says: "httpRoute.parentRefs is required when httpRoute.enabled is true" },
  { name: "no route and no site origin", set: ["ingress.enabled=false"], says: "siteOrigin is required when neither ingress nor httpRoute is enabled" },
  { name: "two routes on different hosts and no site origin", set: ["httpRoute.enabled=true", "httpRoute.hostnames[0]=other.example.com", "httpRoute.parentRefs[0].name=public"], says: "siteOrigin is required when ingress.host and the first httpRoute.hostnames entry differ" },
  { name: "a wildcard route and no site origin", set: ["ingress.enabled=false", "httpRoute.enabled=true", "httpRoute.hostnames[0]=*.example.com", "httpRoute.parentRefs[0].name=public"], says: "siteOrigin is required when httpRoute.hostnames starts with a wildcard" },
  { name: "a hub address that is no origin", set: ["hubApiOrigin=telo-hub.example.com"], says: "hubApiOrigin" },
  { name: "a browser address with a path", set: ["hubBrowserApiOrigin=https://hub.example.com/api"], says: "hubBrowserApiOrigin" },
  { name: "a site origin with a path", set: ["siteOrigin=https://hub.example.com/site"], says: "siteOrigin" },
  { name: "a sign-in issuer that is no origin", set: ["oidc.issuer=auth.example.com", "oidc.clientId=hub-web"], says: "oidc.issuer" },
  { name: "a value nobody defines", set: ["bogus=1"], says: "bogus" },
];

// Values the hub chart must refuse, beside the settings it requires and the site off unless a refusal turns it on.
const HUB_BASE = ["database.existingSecret.name=hub-db", "bucket.name=telo-manifests", "bucket.endpoint=https://s3.example.com", "bucket.existingSecret.name=hub-bucket", "embedder.baseUrl=http://embedder/v1"];
const HUB_REFUSALS = [
  { name: "the site on with no settings", set: [], web: true, says: "siteOrigin is required when neither ingress nor httpRoute is enabled" },
  { name: "the site on with a route and no browser origin", set: ["web.ingress.enabled=true", "web.ingress.host=hub.example.com"], web: true, says: "web.hubBrowserApiOrigin is required while web.enabled is true" },
  { name: "the site on the hub's own host", set: ["web.hubBrowserApiOrigin=https://telo.example.com", "web.ingress.enabled=true", "web.ingress.host=telo.example.com", "ingress.enabled=true", "ingress.host=telo.example.com"], web: true, says: "web.ingress.host / web.httpRoute.hostnames must differ from the hub's own host" },
  { name: "a replica count", set: ["replicas=2"], says: "the hub runs as ONE instance and takes no replica count" },
  { name: "a replicaCount", set: ["replicaCount=2"], says: "the hub runs as ONE instance and takes no replica count" },
  { name: "a Service port", set: ["service.port=8080"], says: /additional propert\w* '?service'?( is| are)? not allowed/i },
  { name: "a value nobody defines", set: ["bogus=1"], says: "bogus" },
  { name: "a site value nobody defines", set: ["web.bogus=1"], web: true, says: "bogus" },
];

// ---------------------------------------------------------------------------------------------
// Rendering, and everything read off it.

// An image loaded into the nodes is never pulled; one a registry names (`<registry>/<repository>`) is, once.
const imageValues = (repository, tag = "e2e") => ({ repository, tag, pullPolicy: repository.includes("/") ? "IfNotPresent" : "Never" });
const renderEnv = { hubWebImage: imageValues("telorun/hub-web") };
const chartOf = (configuration) => CHARTS[configuration.chart];

// Rendering needs no cluster: an empty kubeconfig keeps the machine's own out of it (a context's namespace
// would otherwise win over --namespace).
const offline = { ...process.env, KUBECONFIG: "/dev/null" };

function helm(args) {
  return run("helm", args, { stdio: ["pipe", "pipe", "pipe"], env: offline });
}

const ready = new Set();
function once(name, body) {
  if (ready.has(name)) return;
  body();
  ready.add(name);
}

/** The hub chart carries hub-web of this tree: vendored once, with no network (`file://`). */
function vendorHubChart() {
  once("vendored-hub", () => helm(["dependency", "update", "--skip-refresh", HUB_CHART]));
}

function renderConfiguration(configuration, env = renderEnv) {
  const valuesFile = join(work, `${configuration.name}.json`);
  writeFileSync(valuesFile, JSON.stringify(configuration.values(env), null, 2));
  if (configuration.chart === "hub") vendorHubChart();
  const args = [chartOf(configuration), "-f", valuesFile, "--namespace", configuration.release];
  helm(["lint", ...args]);
  const rendered = helm(["template", configuration.release, ...args, "--kube-version", KUBE_VERSION]);
  // Flux's post-render refuses a repeated mapping key, which `helm install` accepts.
  const documents = parseAllDocuments(rendered);
  const errors = documents.flatMap((document) => document.errors);
  if (errors.length > 0) {
    throw new Error(`${configuration.name}: the chart renders YAML Flux's post-render refuses:\n${errors.map((error) => `  ${error.code}: ${error.message}`).join("\n")}`);
  }
  return documents.map((document) => document.toJS()).filter(Boolean);
}

/** What hub-web promises of its pod, its objects and its secrets, read off the render of either chart that carries it. */
function assertSiteRights(configuration, objects) {
  const name = "telo-hub-web";
  const { expect } = configuration;
  const values = configuration.values(renderEnv);
  const carried = configuration.chart === "hub";
  const web = carried ? expect.web : true;
  const mine = objects.filter((object) => object.metadata?.name === name);
  const problems = [];
  if (objects.some((object) => object.kind === "Secret")) problems.push("the chart renders a Secret: nothing it reads is a credential");
  if (JSON.stringify(mine).includes("secretKeyRef")) problems.push("the site's objects read a secretKeyRef");
  if (!web) {
    if (mine.length > 0) problems.push(`web.enabled is false and the render holds ${mine.map((object) => object.kind).join(", ")} of ${name}`);
  } else {
    const kinds = mine.map((object) => object.kind).sort().join();
    const deployment = mine.find((object) => object.kind === "Deployment");
    const replicas = (carried ? values.web?.replicas : values.replicas) ?? 2;
    const wantedKinds = ["Deployment", "Service", ...(replicas > 1 ? ["PodDisruptionBudget"] : []), ...(expect.route === "Ingress" || expect.route === "both" ? ["Ingress"] : []), ...(expect.route === "HTTPRoute" || expect.route === "both" ? ["HTTPRoute"] : [])].sort().join();
    if (kinds !== wantedKinds) problems.push(`the site renders ${kinds}, not ${wantedKinds}`);
    const spec = deployment?.spec.template.spec;
    const container = spec?.containers?.[0];
    if (deployment?.spec.replicas !== replicas) problems.push(`the site runs ${deployment?.spec.replicas} replicas, not ${replicas}`);
    if (spec?.automountServiceAccountToken !== false || spec?.serviceAccountName) problems.push("the site's pod mounts a service account token");
    if (spec?.securityContext?.runAsUser !== 1000 || spec?.securityContext?.runAsNonRoot !== true || spec?.securityContext?.seccompProfile?.type !== "RuntimeDefault") problems.push("the site's pod does not run as uid 1000, non-root, under the default seccomp profile");
    if (container?.securityContext?.readOnlyRootFilesystem !== true || container?.securityContext?.allowPrivilegeEscalation !== false || container?.securityContext?.capabilities?.drop?.join() !== "ALL") problems.push("the site's container is not read-only, without escalation and without capabilities");
    if (mine.find((object) => object.kind === "Service")?.spec.ports?.[0]?.port !== 8050) problems.push("the site's Service is not on port 8050");
    const env = Object.fromEntries((container?.env ?? []).map((entry) => [entry.name, entry.value]));
    for (const [key, value] of Object.entries(expect.env ?? {})) {
      if (env[key] !== value) problems.push(`${key} is ${env[key] ?? "unset"}, not ${value}`);
    }
  }
  if (carried) {
    const hub = objects.find((object) => object.kind === "Service" && object.metadata.name === "telo-hub");
    if (hub?.spec.ports?.[0]?.port !== 8040) problems.push("the hub's Service is not on port 8040, where the site reads it");
  }
  if (problems.length > 0) throw new Error(`${configuration.name}: ${problems.join("; ")}`);
}

// Helm names a schema failure's field dotted (`routing.mode`) or, from 3.18, as a JSON pointer (`/routing/mode`).
const refusalSays = (output, says) => {
  if (says instanceof RegExp) return says.test(output);
  return output.includes(says) || (/^\w+(\.\w+)+$/.test(says) && output.includes(`/${says.replaceAll(".", "/")}`));
};

function refusesBadValues() {
  const standalone = ["--namespace", "hub-web", "--kube-version", KUBE_VERSION];
  for (const refusal of HUB_WEB_REFUSALS) {
    const set = [...HUB_WEB_BASE, ...refusal.set].flatMap((value) => ["--set", value]);
    const result = tryRun("helm", ["template", "hub-web", HUB_WEB_CHART, ...standalone, ...set], { env: offline });
    if (result.ok) throw new Error(`hub-web renders ${refusal.name}; it must refuse it`);
    if (!refusalSays(result.output, refusal.says)) throw new Error(`hub-web refuses ${refusal.name} without saying "${refusal.says}":\n${result.output}`);
    console.log(`refused by hub-web: ${refusal.name}`);
  }
  vendorHubChart();
  for (const refusal of HUB_REFUSALS) {
    const set = [...HUB_BASE, ...(refusal.web ? [] : ["web.enabled=false"]), ...refusal.set].flatMap((value) => ["--set", value]);
    const result = tryRun("helm", ["template", "hub", HUB_CHART, "--namespace", "hub", "--kube-version", KUBE_VERSION, ...set], { env: offline });
    if (result.ok) throw new Error(`the hub chart renders ${refusal.name}; it must refuse it`);
    if (!refusalSays(result.output, refusal.says)) throw new Error(`the hub chart refuses ${refusal.name} without saying "${refusal.says}":\n${result.output}`);
    console.log(`refused by the hub chart: ${refusal.name}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Coverage: every values key is turned on and off, every enum value taken.

// Keys hold dots (labels), so a path is joined by a character no key holds.
const SEP = "\u0000";

function flatten(value, prefix = "", into = new Map()) {
  const plain = value !== null && typeof value === "object" && !Array.isArray(value);
  if (plain && Object.keys(value).length > 0) {
    for (const [key, child] of Object.entries(value)) flatten(child, prefix ? `${prefix}${SEP}${key}` : key, into);
  } else {
    into.set(prefix, value);
  }
  return into;
}

function lookup(value, path) {
  return path.split(SEP).reduce((found, key) => (found !== null && typeof found === "object" ? found[key] : undefined), value);
}

function enumsOf(schema, prefix = "", into = new Map()) {
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    const path = prefix ? `${prefix}${SEP}${key}` : key;
    if (child.enum) into.set(path, child.enum.filter((value) => value !== ""));
    enumsOf(child, path, into);
  }
  return into;
}

/** A deep merge of `over` onto `under`: what the chart's values.yaml says beneath what a configuration sets. */
function merged(under, over) {
  const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  if (!plain(under) || !plain(over)) return over === undefined ? under : over;
  const out = { ...under };
  for (const [key, value] of Object.entries(over)) out[key] = merged(under[key], value);
  return out;
}

function checkCoverage(all) {
  const read = (directory) => ({
    defaults: parse(readFileSync(join(directory, "values.yaml"), "utf8")),
    schema: JSON.parse(readFileSync(join(directory, "values.schema.json"), "utf8")),
  });
  const hub = read(HUB_CHART);
  const ofChart = (chart) => all.filter((configuration) => configuration.chart === chart).map((configuration) => configuration.values(renderEnv));
  // The hub chart's `web.*` are hub-web's values beneath its own defaults for them, counted against hub-web's schema;
  // the hub chart's own are `web.enabled` alone. A site that is off turns none of them on.
  const site = ofChart("hub").filter((values) => values.web?.enabled !== false).map((values) => {
    const { enabled, ...web } = merged(hub.defaults.web, values.web ?? {});
    return web;
  });
  const charts = [
    { chart: "hub", ...hub, given: ofChart("hub"), without: ["web", "global"], keep: [`web${SEP}enabled`] },
    { chart: "hub-web", ...read(HUB_WEB_CHART), given: [...ofChart("hub-web"), ...site], without: ["enabled", "global"], keep: [] },
  ];
  const problems = [];
  let counted = 0;
  for (const { chart, defaults, schema, given, without, keep } of charts) {
    const own = (path) => keep.includes(path) || !without.includes(path.split(SEP)[0]);
    const paths = new Set([...flatten(defaults).keys(), ...given.flatMap((values) => [...flatten(values).keys()])].filter(own));
    counted += paths.size;
    for (const path of paths) {
      const seen = new Set(given.map((values) => JSON.stringify(lookup(values, path) ?? lookup(defaults, path) ?? null)));
      if (seen.size < 2) problems.push(`${chart} ${path.replaceAll(SEP, ".")}: no configuration turns it on and another off (always ${[...seen][0]})`);
    }
    for (const [path, members] of [...enumsOf(schema)].filter(([path]) => own(path))) {
      const taken = new Set(given.map((values) => lookup(values, path) ?? lookup(defaults, path)));
      const missing = members.filter((member) => !taken.has(member));
      if (missing.length > 0) problems.push(`${chart} ${path.replaceAll(SEP, ".")}: no configuration takes ${missing.join(", ")}`);
    }
  }
  if (problems.length > 0) throw new Error(`the configurations leave values of the charts unexercised:\n  ${problems.join("\n  ")}`);
  console.log(`coverage: ${counted} values keys of the two charts, each on and off`);
}

// ---------------------------------------------------------------------------------------------
// The cluster.

function ensure(kind, name) {
  apply(`apiVersion: v1\nkind: Namespace\nmetadata: { name: ${name} }\n`);
}

function ensureIngressNginx() {
  once("ingress-nginx", () => {
    // Its kind manifest schedules the controller only on a node labelled `ingress-ready=true`.
    kubectl(["label", "node", "--all", "ingress-ready=true", "--overwrite"], { stdio: ["pipe", "inherit", "inherit"] });
    apply(run("curl", ["-fsSL", INGRESS_NGINX]));
    // The rollout, not its pod: a `wait` on a label fails at once while no pod is made yet.
    kubectl(["-n", "ingress-nginx", "rollout", "status", "deploy/ingress-nginx-controller", "--timeout=180s"], { stdio: ["pipe", "inherit", "inherit"] });
  });
}

function ensureShape(shape) {
  if (shape === "site") ensureIngressNginx();
}

// ---------------------------------------------------------------------------------------------
// Installing a configuration, and what is checked of it.

async function install(configuration, images) {
  console.log(`\n=== ${configuration.name}`);
  if (configuration.renderOnly) throw new Error(`${configuration.name} is render only: ${configuration.renderOnly}`);
  return installSite(configuration, images);
}

/** The site alone, installed from this tree on an ingress-nginx cluster that holds its image. */
async function installSite(configuration, images) {
  const { release } = configuration;
  const env = { ...renderEnv, hubWebImage: imageValues(images.hubWebRepository, images.hubWebTag) };
  ensureShape(configuration.shape);
  ensure("namespace", release);
  renderConfiguration(configuration, env);
  try {
    run("helm", ["install", release, HUB_WEB_CHART, "-f", join(work, `${configuration.name}.json`), "--namespace", release, "--wait", "--timeout", "5m"], { stdio: ["pipe", "inherit", "inherit"] });
    await verifySite(configuration);
  } catch (error) {
    showCluster(configuration);
    throw error;
  }
  console.log(`${configuration.name}: verified`);
}

/** Each pod Ready as uid 1000 on a root it cannot write (`/tmp` it can), and `/health` answered through the Ingress. */
async function verifySite({ release, expect }) {
  const pods = JSON.parse(kubectl(["-n", release, "get", "pods", "-l", "app.kubernetes.io/name=telo-hub-web", "-o", "json"])).items;
  if (pods.length !== expect.replicas) throw new Error(`the site runs ${pods.length} pods, not ${expect.replicas}`);
  for (const pod of pods) {
    const name = pod.metadata.name;
    if (!pod.status.conditions.some((condition) => condition.type === "Ready" && condition.status === "True")) throw new Error(`pod ${name} is not Ready`);
    const inside = (script) => tryRun("kubectl", ["-n", release, "exec", name, "-c", "hub-web", "--", "node", "-e", script]);
    const uid = inside("process.stdout.write(String(process.getuid()))");
    if (!uid.ok || uid.stdout !== "1000") throw new Error(`pod ${name} runs as uid ${uid.stdout || uid.output}, not 1000`);
    const root = inside("require('node:fs').writeFileSync('/e2e-probe', 'x')");
    if (root.ok || !root.output.includes("EROFS")) throw new Error(`pod ${name} can write to its root filesystem: ${root.output}`);
    const tmp = inside("require('node:fs').writeFileSync('/tmp/e2e-probe', 'x')");
    if (!tmp.ok) throw new Error(`pod ${name} cannot write /tmp: ${tmp.output}`);
  }
  console.log(`${pods.length} pods Ready as uid 1000 on a read-only root`);
  const forwarding = spawn("kubectl", ["-n", "ingress-nginx", "port-forward", "svc/ingress-nginx-controller", "18082:80"], { stdio: "ignore" });
  try {
    await until(`${SITE_HOST}/health answers 200 through the Ingress`, 120, async () => {
      const result = tryRun("curl", ["-sS", "-m", "5", "-o", "/dev/null", "-w", "%{http_code}", "-H", `Host: ${SITE_HOST}`, "http://127.0.0.1:18082/health"]);
      return { ok: result.stdout === "200", detail: result.output };
    });
  } finally {
    forwarding.kill();
  }
  console.log(`${SITE_HOST}/health answers 200 through the Ingress`);
}

function showCluster(configuration) {
  const release = configuration.release;
  for (const [command, args] of [
    ["helm", ["status", release, "-n", release]],
    ["kubectl", ["get", "pods,deployments,services,ingresses", "-A", "-o", "wide"]],
    ["kubectl", ["-n", release, "describe", "pods"]],
    ["kubectl", ["get", "events", "-A", "--sort-by=.lastTimestamp"]],
    ["kubectl", ["-n", release, "logs", "-l", "app.kubernetes.io/name=telo-hub-web", "--all-containers", "--prefix", "--tail", "200"]],
  ]) {
    console.log(`\n$ ${command} ${args.join(" ")}`);
    const result = spawnSync(command, args, { encoding: "utf8" });
    process.stdout.write(`${result.stdout ?? ""}${result.stderr ?? ""}`);
  }
}

function uninstallAll(configs) {
  for (const configuration of configs) {
    tryRun("helm", ["uninstall", configuration.release, "--namespace", configuration.release, "--wait", "--timeout", "3m"]);
  }
  const releases = [...new Set(configs.map((configuration) => configuration.release))];
  kubectl(["delete", "namespace", ...releases, "--ignore-not-found", "--wait", "--timeout=180s"], { stdio: ["pipe", "inherit", "inherit"] });
}

// ---------------------------------------------------------------------------------------------

const { positionals, values: options } = parseArgs({
  allowPositionals: true,
  options: {
    "hub-web-image": { type: "string", default: "telorun/hub-web:e2e" },
    shape: { type: "string" },
    skip: { type: "string", multiple: true, default: [] },
  },
});
const [command, name] = positionals;
const all = configurations();
const [hubWebRepository, hubWebTag] = options["hub-web-image"].split(/:(?=[^/]*$)/);
const images = { hubWebRepository, hubWebTag };

if (command === "render") {
  checkCoverage(all);
  for (const configuration of all) {
    assertSiteRights(configuration, renderConfiguration(configuration));
    console.log(`${configuration.name}: renders strictly${configuration.renderOnly ? " (render only)" : ""}`);
  }
  refusesBadValues();
} else if (command === "install") {
  const configuration = all.find((candidate) => candidate.name === name);
  if (!configuration) throw new Error(`no configuration '${name}'; there are ${all.map((candidate) => candidate.name).join(", ")}`);
  await install(configuration, images);
} else if (command === "all") {
  if (!options.shape) throw new Error(`--shape is one of ${[...new Set(all.map((candidate) => candidate.shape))].join(", ")}`);
  const chosen = all.filter((candidate) => candidate.shape === options.shape && !options.skip.includes(candidate.name));
  if (chosen.length === 0) throw new Error(`no configuration has the shape ${options.shape}`);
  for (const configuration of chosen) {
    await install(configuration, images);
    uninstallAll(all.filter((candidate) => candidate.shape === options.shape));
  }
  uninstallAll(all.filter((candidate) => candidate.shape === options.shape));
} else if (command === "uninstall") {
  uninstallAll(all);
} else {
  throw new Error("usage: chart-e2e.mjs render | install <configuration> | all --shape <shape> [--skip <configuration>]... | uninstall");
}
process.exit(0);
