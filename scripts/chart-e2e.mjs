#!/usr/bin/env node
// `node scripts/chart-e2e.mjs` — the telo-agent and telo-control-plane charts in each of their configurations.
//
//   node scripts/chart-e2e.mjs render
//       No cluster: every configuration of either chart is linted and rendered as strictly as Flux's
//       post-render reads it (a repeated mapping key fails the upgrade there while `helm install`
//       accepts it), the rights each chart promises are read off the render, the values each must
//       refuse are refused, and the coverage check fails a values key (or enum value) of either
//       chart's schema no configuration turns on and off — telo-control-plane's `agent.*` counted
//       against telo-agent's schema.
//   node scripts/chart-e2e.mjs install <configuration> [options]
//       On the current kube context: a configuration of telo-agent enrolls against the control plane of
//       the `control-plane-only` configuration (telo-control-plane installed from this tree, once, and
//       fronted by a TLS terminator of the script's whose certificate is issued by that control plane's own
//       authority); the chart is installed, and what the configuration expects is checked (see `verify`).
//       A configuration of telo-control-plane is installed and checked as a whole stack (`verifyStack`).
//       Leaves the release running.
//   node scripts/chart-e2e.mjs all --shape <shape> [--skip <configuration>]... [options]
//       Installs, checks and uninstalls each configuration of the cluster shape in turn.
//       `--ipv6` is for a kind cluster that is IPv6-only: only the configurations that name it run (`stack-sqlite`), and
//       it also checks the share relay at the pod's IPv6 address.
//   node scripts/chart-e2e.mjs uninstall
//       Removes every release this script made and every namespace the agents made.
//
//   cluster shapes: ingress (ingress-nginx, no Gateway API), gateway (Gateway API and one
//   implementation that programs routes), both (the two), unenforced (a CNI that does not enforce
//   NetworkPolicy), rwx (ingress, and a provisioner that serves ReadWriteMany).
//
//   options: --agent-image <ref> --control-plane-image <ref> --runtime-image <ref>
//            --next-control-plane-image <ref> --next-agent-image <ref> --broken-control-plane-image <ref>
//            --broken-agent-image <ref> --next-version <v> --broken-version <v> --registry-origin <url>
//   The images are loaded into the cluster's nodes; the agent's and the control plane's run with pull
//   policy Never. The `ingress` and `gateway` configurations also run an editor session through the
//   control plane's `/runner/v1`, signed in at its own sign-in page with a DPoP key of the script's, and
//   reach it over the routing layer: they read the newest published http-server, docker and container
//   modules this runtime accepts (the version `telo upgrade` of this tree's CLI selects), so the cluster's nodes reach ghcr.io and Docker Hub. The runtime image is what deployed applications run, pushed to a registry both the
//   control plane and the nodes reach. The two `next` images are the control plane at the next
//   release and at one whose agent image no node holds: the self-update and its rollback; the stack's
//   `helm upgrade` moves to the next control plane image and the next agent image.
//   The self-update needs the agent installed from a registry (`--agent-image <registry>/<repository>:<tag>`,
//   so its pod runs a digest), the next agent image in that repository and the broken one in another, both read
//   at `--registry-origin` under `--runtime-ca`. The control plane is given the two releases as an operator
//   gives an air-gapped one (`release import --bundle -`), signed by the test release key the images built
//   with the cargo feature `test-roots` trust: `--next-version` and `--broken-version` are their crate versions.
//
//   The machine this runs on reaches the control plane the way a person does, by its address:
//     - every host a configuration answers at resolves to this machine (`/etc/hosts`: control-plane.e2e.test,
//       telo.apps.e2e.test, cp.apps.e2e.test, studio.other.e2e.test), and
//     - port 443 of this machine leads to the script's port-forward on 19443:
//       `iptables -t nat -A OUTPUT -d 127.0.0.1 -p tcp --dport 443 -j REDIRECT --to-ports 19443`.
//   Sessions' hosts, which no hosts file names, are reached through a port-forward of their own. The IPv6 check
//   adds its share's host (`<share id>.apps.e2e.test`), which the CLI's tunnel dials, with `sudo -n`.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign as signBytes } from "node:crypto";
import { lookup as resolveHost } from "node:dns/promises";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parse, parseAllDocuments } from "yaml";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHART = join(ROOT, "apps/agent/chart");
const CONTROL_PLANE_CHART = join(ROOT, "apps/control-plane/chart");
const CHARTS = { agent: CHART, "control-plane": CONTROL_PLANE_CHART };
const APP = join(CHART, "ci/app");
const KUBE_VERSION = "1.31.0";
// The control plane the agent configurations enroll against: the `control-plane-only` configuration, a release
// of its own beside the stack configurations' (`telo`).
const CONTROL_PLANE_RELEASE = "telo-e2e-cp";
const CONTROL_PLANE_NAMESPACE = CONTROL_PLANE_RELEASE;
const CONTROL_PLANE_DEPLOYMENT = `${CONTROL_PLANE_RELEASE}-control-plane`;
const CONTROL_PLANE_HOST = "control-plane.e2e.test";
const STUDIO_HOST = "studio.other.e2e.test";
const BASE_DOMAIN = "apps.e2e.test";
// Where this machine's port 443 leads (see the header): a port-forward to whatever answers the current plane's host.
const FRONT_PORT = 19443;
const STATE_DIR = "/var/lib/telo-control-plane";
// Images the script runs itself, by digest.
const POSTGRES_IMAGE = "postgres:17@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9";
const MINIO_IMAGE = "bitnamilegacy/minio:2025.7.23@sha256:8935e75fa5d11295c17171e4aa49efe390a1193cd7f12e4d21b92af9ffef09d7";
const NGINX_IMAGE = "nginx:1.27-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10";
const BUSYBOX_IMAGE = "busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec";
const STUDIO_TLS_SECRET = "telo-studio-tls";
const INGRESS_NGINX = "https://raw.githubusercontent.com/kubernetes/ingress-nginx/controller-v1.12.1/deploy/static/provider/kind/deploy.yaml";
// Envoy Gateway brings the Gateway API CRDs of its own release, so the pair is always one that was released together.
const ENVOY_GATEWAY = { chart: "oci://docker.io/envoyproxy/gateway-helm", version: "v1.5.0", namespace: "envoy-gateway-system", class: "eg" };
const NFS_PROVISIONER = { repo: "https://kubernetes-sigs.github.io/nfs-ganesha-server-and-external-provisioner/", chart: "nfs-server-provisioner", version: "1.8.0" };
const PULL_SECRET = "e2e-pull";
const TLS_SECRET = "telo-wildcard";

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
// The configurations. `values(env)` is what the chart is given; `env` holds the image and the
// token the control plane issued (a placeholder when only rendering).

/** @typedef {{ name: string, shape: string, release: string, values: (env: object) => object, prepare?: () => void, expect: object, renderOnly?: string, baseDomain?: string }} Configuration */

/** An image reference without its tag or digest; a registry's port stays. */
const repositoryOf = (reference) => reference.replace(/@.*$/, "").replace(/:[^/:]*$/, "");

function configurations() {
  // A pod requests what it is limited to, and the CI cluster's nodes have 4 CPUs each: a preparation asks for what
  // fits beside everything else.
  const preparation = { cpuMillicores: 500 };
  /** @type {Configuration[]} */
  return [
    {
      // The plan's values-ingress.yaml, with the cluster's own classes: ingress only, certificates held outside Telo.
      name: "ingress",
      shape: "ingress",
      release: "telo-agent",
      values: ({ image, enrollmentSecret }) => ({
        image,
        enrollment: { existingSecret: enrollmentSecret },
        namespacePrefix: "telo",
        routing: { mode: "auto", ingressClassName: "nginx", ingressTlsSecret: TLS_SECRET },
        certificates: { external: true },
        storage: { storageClass: "standard" },
        closures: { storageClass: "standard", size: "2Gi", accessMode: "ReadWriteOnce" },
        limits: { memoryMiB: 4096, preparation },
        sessions: { size: "1Gi", containers: { max: 2 } },
        resources: { requests: { cpu: "50m", memory: "64Mi" } },
      }),
      prepare: () => selfSignedSecret("telo-agent", TLS_SECRET),
      expect: { checks: "pass", route: "ingress", deploy: true, selfUpdate: true, sessionHosts: true, sessions: true },
    },
    {
      // The plan's values-gateway.yaml: a Gateway of the operator's with an HTTPS listener for the base domain (the one
      // the chart makes listens on HTTP alone, which takes no session), instances placed and sandboxed, sessions,
      // limits, a mirror.
      name: "gateway",
      shape: "gateway",
      release: "telo-agent",
      values: ({ image, enrollmentSecret, runtimeImage }) => ({
        image,
        enrollment: { existingSecret: enrollmentSecret },
        namespacePrefix: "telo",
        instances: {
          architecture: "amd64",
          nodeSelector: { pool: "apps" },
          tolerations: [{ key: "dedicated", value: "apps", effect: "NoSchedule" }],
          runtimeClassName: "gvisor",
        },
        runtimeImage: { repository: repositoryOf(runtimeImage) },
        routing: { mode: "auto" },
        gateway: { name: "public", namespace: "gateway-system", dataPlaneNamespaces: [ENVOY_GATEWAY.namespace] },
        certificates: { dns01Issuer: "letsencrypt-dns", internalIssuer: "telo-internal-ca" },
        storage: { storageClass: "standard" },
        closures: { storageClass: "standard", size: "2Gi", accessMode: "ReadWriteOnce" },
        network: { egressExcept: ["169.254.169.254/32"] },
        limits: {
          memoryMiB: 8192,
          instance: { cpuMillicores: 500 },
          preparation: { ...preparation, timeoutSeconds: 900, memoryMiB: 1536 },
          grants: ["prepare"],
        },
        sessions: { storageClass: "standard", size: "1Gi", user: { uid: 1000, gid: 1000 }, resources: { memoryMiB: 2048, cpuMillicores: 500 }, containers: { max: 4 } },
      }),
      prepare: () => {
        selfSignedSecret("gateway-system", TLS_SECRET);
        apply(publicGateway());
        // gVisor's class, handled by the runtime every kind node has.
        apply("apiVersion: node.k8s.io/v1\nkind: RuntimeClass\nmetadata: { name: gvisor }\nhandler: runc\n");
        kubectl(["label", "nodes", "--all", "pool=apps", "--overwrite"]);
      },
      expect: { checks: "pass", route: "gateway", deploy: true, sessions: true },
    },
    {
      // Both layers installed; this configuration names its layer, and makes the Gateway it names.
      name: "both-named",
      shape: "both",
      release: "telo-agent",
      values: ({ image, enrollmentSecret }) => ({
        image,
        enrollment: { existingSecret: enrollmentSecret, existingSecretKey: "enrollment-token" },
        routing: { mode: "gateway" },
        gateway: { name: "public", create: true, className: ENVOY_GATEWAY.class, dataPlaneNamespaces: [ENVOY_GATEWAY.namespace] },
        storage: { storageClass: "standard" },
        closures: { storageClass: "standard", size: "2Gi", accessMode: "ReadWriteOnce" },
        limits: { preparation },
      }),
      expect: { checks: "pass", route: "gateway", deploy: true },
    },
    {
      // A second release beside the first, under another prefix, on the layer the first did not take.
      name: "both-second",
      shape: "both",
      release: "acme-agent",
      values: ({ image, enrollmentSecret }) => ({
        image: { ...image, pullPolicy: "IfNotPresent" },
        enrollment: { existingSecret: enrollmentSecret },
        namespacePrefix: "acme",
        routing: { mode: "ingress", ingressClassName: "nginx" },
        certificates: { http01Issuer: "letsencrypt-http", internalIssuer: "acme-internal-ca" },
        storage: { storageClass: "standard" },
        closures: { storageClass: "standard", size: "2Gi", accessMode: "ReadWriteOnce" },
        limits: { preparation },
      }),
      sideBySideWith: "both-named",
      // A base domain is one target's, and the shape's targets stay on its control plane.
      baseDomain: "second.e2e.test",
      expect: { checks: "pass", route: "ingress", deploy: true },
    },
    {
      // Two usable layers and none configured: the agent refuses at boot, saying so.
      name: "both-unconfigured",
      shape: "both",
      release: "telo-agent",
      values: ({ image, enrollmentSecret }) => ({ image, enrollment: { existingSecret: enrollmentSecret }, routing: { mode: "auto" } }),
      baseDomain: "unconfigured.e2e.test",
      expect: { refusal: "routing.mode auto found two usable layers" },
    },
    {
      // A network that does not enforce policies: nothing is scheduled. Updates are the operator's.
      name: "unenforced",
      shape: "unenforced",
      release: "telo-agent",
      values: ({ image, enrollmentSecret }) => ({
        image,
        enrollment: { existingSecret: enrollmentSecret },
        routing: { mode: "none" },
        update: "manual",
        closures: { storageClass: "standard", size: "2Gi", accessMode: "ReadWriteOnce" },
        nodeSelector: { "kubernetes.io/arch": "amd64" },
        tolerations: [{ operator: "Exists", effect: "NoSchedule" }],
      }),
      expect: { checks: "network-policy-fails", deploy: false },
    },
    {
      // ReadWriteMany closures on a cluster that serves them; the chart keeps the token, and the pull secrets are used.
      name: "rwx",
      shape: "rwx",
      release: "telo-agent",
      values: ({ image, token, runtimeImage }) => ({
        image: { ...image, pullSecrets: [PULL_SECRET] },
        enrollment: { token },
        routing: { mode: "ingress", ingressClassName: "nginx" },
        runtimeImage: { repository: repositoryOf(runtimeImage), pullSecrets: [PULL_SECRET] },
        storage: { storageClass: "nfs" },
        closures: { storageClass: "nfs", size: "2Gi", accessMode: "ReadWriteMany" },
        limits: { preparation },
      }),
      prepare: () => kubectl(["-n", "telo-agent", "create", "secret", "docker-registry", PULL_SECRET, "--docker-server=kind-registry:5000", "--docker-username=e2e", "--docker-password=e2e"]),
      expect: { checks: "pass", route: "ingress", deploy: true, rwx: true },
    },
    {
      // An image by digest and the other architecture, which no kind node on CI has: rendered, never installed.
      name: "pinned-digest",
      shape: "none",
      release: "telo-agent",
      renderOnly: "a digest names a published image and an arm64 node is not what CI has: no kind node holds either",
      values: ({ image, enrollmentSecret }) => ({
        image: { digest: `sha256:${"0".repeat(64)}`, pullPolicy: "Always" },
        enrollment: { existingSecret: enrollmentSecret },
        instances: { architecture: "arm64" },
      }),
      expect: {},
    },
    {
      // The whole stack on one cluster, SQLite on its claim, behind ingress-nginx with a wildcard certificate of the
      // operator's; agent values beside it.
      name: "stack-sqlite",
      chart: "control-plane",
      shape: "ingress",
      release: "telo",
      values: ({ controlPlaneImage, image }) => ({
        baseDomain: BASE_DOMAIN,
        name: "Acme Cloud",
        image: controlPlaneImage,
        // The pod CIDR of a kind cluster: IPv4, and IPv6-only (kind's default of that family).
        trustedProxies: ["10.244.0.0/16", "fd00:10:244::/56"],
        persistence: { storageClass: "standard", size: "2Gi" },
        sessions: { maxPerOwner: 2 },
        shares: { maxConnectedPerOwner: 3, maxBytesPerSecond: 1048576 },
        resources: { requests: { cpu: "50m", memory: "64Mi" } },
        agent: {
          image,
          routing: { mode: "auto", ingressClassName: "nginx", ingressTlsSecret: TLS_SECRET },
          certificates: { external: true },
          storage: { storageClass: "standard" },
          closures: { storageClass: "standard", size: "2Gi", accessMode: "ReadWriteOnce" },
          sessions: { size: "1Gi" },
        },
      }),
      prepare: () => selfSignedSecret("telo", TLS_SECRET),
      expect: { stack: "sqlite", route: "ingress", ipv6: true },
    },
    {
      // Replicas on an in-cluster PostgreSQL and MinIO, behind the operator's Gateway, Studio at a host of its own.
      name: "stack-postgres",
      chart: "control-plane",
      shape: "gateway",
      release: "telo",
      values: ({ controlPlaneImage, image, runtimeImage }) => ({
        baseDomain: BASE_DOMAIN,
        controlPlane: { host: `cp.${BASE_DOMAIN}` },
        studio: { host: STUDIO_HOST },
        image: { ...controlPlaneImage, pullPolicy: "IfNotPresent", pullSecrets: [PULL_SECRET] },
        replicas: 2,
        database: { existingSecret: "telo-database", existingSecretKey: "database-url" },
        encryptionKey: { existingSecret: "telo-encryption", existingSecretKey: "encryption-key" },
        blobs: { url: "s3://telo/blobs?endpoint=http://minio.telo.svc:9000&region=us-east-1", existingSecret: "telo-blobs" },
        backups: { url: "s3://telo/backups?endpoint=http://minio.telo.svc:9000&region=us-east-1" },
        packageUpstream: "https://registry.npmjs.org/",
        nodeSelector: { "kubernetes.io/os": "linux" },
        tolerations: [{ operator: "Exists", effect: "NoSchedule" }],
        agent: {
          image,
          runtimeImage: { repository: repositoryOf(runtimeImage) },
          routing: { mode: "auto" },
          gateway: { name: "public", namespace: "gateway-system", dataPlaneNamespaces: [ENVOY_GATEWAY.namespace] },
          certificates: { internalIssuer: "telo-internal-ca" },
          storage: { storageClass: "standard" },
          closures: { storageClass: "standard", size: "2Gi", accessMode: "ReadWriteOnce" },
        },
      }),
      prepare: () => {
        ensure("namespace", "telo");
        kubectl(["-n", "telo", "create", "secret", "docker-registry", PULL_SECRET, "--docker-server=kind-registry:5000", "--docker-username=e2e", "--docker-password=e2e"]);
        secret("telo", "telo-database", { "database-url": "postgres://telo:telo@postgres.telo.svc:5432/telo" });
        secret("telo", "telo-encryption", { "encryption-key": randomBytes(32).toString("base64url") });
        secret("telo", "telo-blobs", { AWS_ACCESS_KEY_ID: "telo-e2e", AWS_SECRET_ACCESS_KEY: "telo-e2e-secret-key" });
        applyBackingServices();
        selfSignedSecret("gateway-system", TLS_SECRET);
        selfSignedSecret("gateway-system", STUDIO_TLS_SECRET, [STUDIO_HOST]);
        apply(publicGateway([{ hostname: STUDIO_HOST, secret: STUDIO_TLS_SECRET }]));
      },
      expect: { stack: "postgres", route: "gateway" },
    },
    {
      // Studio turned off: what Studio desktop needs is all served.
      name: "stack-no-studio",
      chart: "control-plane",
      shape: "ingress",
      release: "telo",
      values: ({ controlPlaneImage, image }) => ({
        baseDomain: BASE_DOMAIN,
        studio: { enabled: false },
        image: { ...controlPlaneImage, digest: "" },
        sessionAgent: {
          definition: { name: "assistant", title: "Assistant", description: "Edits this workspace.", port: 8790, portEnv: "PORT", tokenEnv: "ASSISTANT_TOKEN", source: "oci://ghcr.io/telorun/authoring-agent:0.12.0", secrets: ["ANTHROPIC_API_KEY"] },
          existingSecret: "telo-session-agent",
        },
        agent: {
          image,
          routing: { mode: "ingress", ingressClassName: "nginx" },
          certificates: { internalIssuer: "telo-internal-ca" },
          storage: { storageClass: "standard" },
          closures: { storageClass: "standard", size: "2Gi", accessMode: "ReadWriteOnce" },
        },
      }),
      prepare: () => {
        ensure("namespace", "telo");
        secret("telo", "telo-session-agent", { ANTHROPIC_API_KEY: "e2e-not-a-key" });
      },
      expect: { stack: "no-studio", route: "ingress" },
    },
    {
      // A control plane alone, routed by the operator; the agent configurations above enroll against it. The script's
      // own TLS terminator is the operator's route to its Service, and its certificate is issued by the control plane's authority.
      name: "control-plane-only",
      chart: "control-plane",
      shape: "none",
      release: CONTROL_PLANE_RELEASE,
      values: ({ controlPlaneImage }) => ({
        agent: { enabled: false },
        studio: { enabled: false },
        controlPlane: { host: CONTROL_PLANE_HOST },
        image: controlPlaneImage,
      }),
      expect: { stack: "control-plane-only" },
    },
    {
      // The control plane by digest, always pulled: no kind node holds an image by a digest of the registry's.
      name: "control-plane-pinned-digest",
      chart: "control-plane",
      shape: "none",
      release: "telo",
      renderOnly: "a digest names a published image: no kind node holds one",
      values: () => ({
        agent: { enabled: false },
        studio: { enabled: false },
        controlPlane: { host: "control-plane.e2e.test" },
        image: { digest: `sha256:${"1".repeat(64)}`, pullPolicy: "Always" },
      }),
      expect: {},
    },
  ];
}

// Values the chart must refuse, and the words it must refuse them in.
const REFUSALS = [
  { name: "the old imagePullSecrets", set: ["imagePullSecrets[0]=x"], says: "imagePullSecrets" },
  { name: "no enrollment", set: [], enrollment: false, says: "exactly one of enrollment.token and enrollment.existingSecret" },
  { name: "two enrollments", set: ["enrollment.token=a", "enrollment.existingSecret=b"], enrollment: false, says: "exactly one of enrollment.token and enrollment.existingSecret" },
  { name: "a release namespace the agent makes namespaces under", set: [], namespace: "telo-state", says: "is a name the agent makes namespaces under" },
  { name: "an app namespace", set: [], namespace: "telo-app-shop", says: "is a name the agent makes namespaces under" },
  { name: "mode gateway without a gateway", set: ["routing.mode=gateway"], says: "routing.mode gateway needs gateway.name" },
  { name: "an Ingress secret under a Gateway", set: ["routing.mode=gateway", "gateway.name=g", "routing.ingressTlsSecret=t"], says: "routing.ingressTlsSecret is for Ingress" },
  { name: "an issuer beside external certificates", set: ["certificates.external=true", "certificates.dns01Issuer=i"], says: "certificates.external means certificates are held outside Telo" },
  { name: "a Gateway to make with no class", set: ["gateway.create=true", "gateway.name=g"], says: "gateway.create needs gateway.name and gateway.className" },
  { name: "a limit the agent does not know", set: ["limits.cpuMillicores=1"], says: "cpuMillicores" },
  { name: "an unknown mode", set: ["routing.mode=sometimes"], says: "routing.mode" },
  { name: "the old agent.resources", set: ["agent.resources.limits.cpu=1"], says: "top-level values now" },
  { name: "an upstream that is no Service address", set: ["controlPlane.upstream=https://cp.example.com:443"], says: "controlPlane.upstream" },
];

// Values telo-control-plane must refuse, beside a base domain unless the refusal is of its absence.
const CONTROL_PLANE_REFUSALS = [
  { name: "no host at all", set: [], base: false, says: "the control plane answers at no host" },
  { name: "an agent with no base domain", set: ["controlPlane.host=cp.example.com"], base: false, says: "baseDomain is unset" },
  { name: "a Studio host with Studio off", set: ["studio.enabled=false", "studio.host=studio.example.com"], says: "studio.enabled is false" },
  { name: "a Studio host that is the control plane's", set: [`studio.host=telo.${BASE_DOMAIN}`], says: "the control plane's own host" },
  { name: "an IP address for the control plane", set: ["controlPlane.host=10.0.0.1"], says: "an IP address" },
  { name: "an IP address for Studio", set: ["studio.host=10.0.0.2"], says: "an IP address" },
  { name: "replicas on SQLite", set: ["replicas=2"], says: "replicas above 1 need" },
  { name: "replicas on file blobs", set: ["replicas=2", "database.existingSecret=d", "encryptionKey.existingSecret=k", "backups.url=s3://b"], says: "replicas above 1 need" },
  { name: "a database without a key", set: ["database.existingSecret=d"], says: "encryptionKey.existingSecret is unset" },
  { name: "an agent that updates itself", set: ["agent.update=automatic"], says: "`helm upgrade` moves the agent with its control plane" },
  { name: "an enrollment token beside the chart's Secret", set: ["agent.enrollment.token=tet_x"], says: "enrollment.token" },
  { name: "the agent's own refusal: a release namespace it makes", set: [], namespace: "telo-state", says: "is a name the agent makes namespaces under" },
  { name: "a session agent file key nobody reads", set: ["sessionAgent.definition.portEnvv=PORT"], says: "portEnvv" },
  { name: "a session agent file without its port", set: ["sessionAgent.definition.name=assistant"], says: "port" },
  { name: "a value nobody defines", set: ["studio.url=https://studio.example.com"], says: "studio" },
];

// ---------------------------------------------------------------------------------------------
// Rendering, and everything read off it.

// An image loaded into the nodes is never pulled; one a registry names (`<registry>/<repository>`) is, once.
const imageValues = (repository = "telo-agent", tag = "e2e") => ({ repository, tag, pullPolicy: repository.includes("/") ? "IfNotPresent" : "Never" });
const renderEnv = {
  image: imageValues(),
  controlPlaneImage: imageValues("telo-control-plane"),
  enrollmentSecret: "telo-agent-enrollment",
  token: "tet_render",
  runtimeImage: "kind-registry:5000/telo:e2e",
};
const chartOf = (configuration) => CHARTS[configuration.chart ?? "agent"];

// Rendering needs no cluster: an empty kubeconfig keeps the machine's own out of it (a context's namespace
// would otherwise win over --namespace).
const offline = { ...process.env, KUBECONFIG: "/dev/null" };

function helm(args) {
  return run("helm", args, { stdio: ["pipe", "pipe", "pipe"], env: offline });
}

/** telo-control-plane carries telo-agent of this tree: vendored once, with no network (`file://`). */
function vendorAgentChart() {
  once("vendored", () => helm(["dependency", "update", "--skip-refresh", CONTROL_PLANE_CHART]));
}

function renderConfiguration(configuration, env = renderEnv) {
  const valuesFile = join(work, `${configuration.name}.json`);
  writeFileSync(valuesFile, JSON.stringify(configuration.values(env), null, 2));
  if (configuration.chart === "control-plane") vendorAgentChart();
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

const FORBIDDEN_VERBS = ["bind", "escalate", "impersonate"];
const FORBIDDEN_RESOURCES = ["pods/exec", "pods/attach", "pods/portforward", "serviceaccounts/token"];

/** What the chart promises of its rights, read off the render. */
function assertRights(configuration, objects) {
  const release = configuration.release;
  const problems = [];
  const role = objects.find((object) => object.kind === "ClusterRole" && object.metadata.name === `${release}-namespace`);
  if (!role) problems.push(`no ClusterRole ${release}-namespace`);
  for (const rule of role?.rules ?? []) {
    if (rule.verbs.some((verb) => FORBIDDEN_VERBS.includes(verb) || verb === "*")) problems.push(`${release}-namespace holds ${rule.verbs} on ${rule.resources}`);
    if (rule.resources.some((resource) => FORBIDDEN_RESOURCES.includes(resource) || resource === "*")) problems.push(`${release}-namespace reaches ${rule.resources}`);
    if (rule.resources.includes("rolebindings") && rule.verbs.some((verb) => verb !== "get")) problems.push(`${release}-namespace writes rolebindings`);
  }
  for (const object of objects) {
    const bound = ["ClusterRoleBinding", "RoleBinding"].includes(object.kind) && object.roleRef.name === `${release}-namespace`;
    if (bound) problems.push(`${object.kind} ${object.metadata.name} binds ${release}-namespace: only the agent does`);
  }
  const bind = objects.find((object) => object.kind === "ClusterRole" && object.metadata.name === `${release}-cluster`)?.rules.find((rule) => rule.verbs.includes("bind"));
  if (JSON.stringify(bind?.resourceNames) !== JSON.stringify([`${release}-namespace`])) problems.push(`${release}-cluster binds more than ${release}-namespace`);
  const deployment = objects.find((object) => object.kind === "Deployment" && object.metadata.name === release);
  const annotations = deployment?.spec.template.metadata.annotations ?? {};
  if (!annotations["deploy.telo.run/image"] || !annotations["deploy.telo.run/release"]) problems.push("the pod template names no image and release");
  if (deployment?.spec.template.spec.containers[0].name !== "agent") problems.push("the container is not named agent");
  if (deployment?.spec.template.metadata.labels["deploy.telo.run/role"] !== "agent") problems.push("the pod has no role label");
  const relay = objects.find((object) => object.kind === "NetworkPolicy" && object.metadata.name === release);
  const install = "deploy.telo.run/install";
  if (deployment?.spec.template.metadata.labels[install] !== release) problems.push("the pod does not carry the install label");
  if (relay?.spec.podSelector.matchLabels[install] !== release) problems.push("the relay's policy does not select this install's pod alone");
  const sources = (relay?.spec.ingress ?? []).flatMap((rule) => rule.from);
  if (sources.some((peer) => peer.namespaceSelector.matchLabels[install] !== release)) problems.push("the relay admits a namespace of another install");
  const peers = sources.map((peer) => `${Object.values(peer.namespaceSelector.matchLabels).filter((value) => value !== release).join()}/${peer.podSelector.matchLabels["deploy.telo.run/role"]}`);
  const admitted = peers.length === 3 && /-closures\/preparation$/.test(peers[0]) && peers[1] === "environment/copy" && peers[2] === "session/session-slot";
  if (!admitted) problems.push(`the relay admits ${peers.join(", ")}: only preparation, copy and session slot pods`);
  const policy = objects.find((object) => object.kind === "ValidatingAdmissionPolicy");
  if (policy?.spec.failurePolicy !== "Fail" || objects.find((object) => object.kind === "ValidatingAdmissionPolicyBinding")?.spec.validationActions?.join() !== "Deny") problems.push("the confinement does not deny and fail closed");
  const namespacesRule = policy?.spec.matchConstraints.resourceRules.find((rule) => rule.resources.includes("namespaces"));
  if (!namespacesRule?.operations.includes("DELETE")) problems.push("the confinement does not judge the deletion of a namespace");
  const routed = (kind) => policy?.spec.matchConstraints.resourceRules.find((rule) => rule.resources.includes(kind));
  for (const kind of ["ingresses", "httproutes"]) {
    if (!["CREATE", "UPDATE", "DELETE"].every((operation) => routed(kind)?.operations.includes(operation))) problems.push(`the confinement does not judge the creation, change and deletion of ${kind}`);
  }
  const routeRule = policy?.spec.validations.find((validation) => validation.expression.includes("startsWith('control-plane-')"))?.expression ?? "";
  if (!routeRule.includes("request.namespace != '") || !routeRule.includes("path.backend.service.name ==") || !routeRule.includes("ref.name ==")) problems.push("the confinement does not hold the release namespace's routes to a name and a backend");
  const agentContainer = deployment?.spec.template.spec.containers[0];
  const hardened = agentContainer?.securityContext;
  const podSecurity = deployment?.spec.template.spec.securityContext;
  if (!podSecurity?.runAsNonRoot || !(podSecurity.runAsUser > 0) || !hardened?.readOnlyRootFilesystem || hardened.allowPrivilegeEscalation !== false || hardened.capabilities?.drop?.join() !== "ALL" || podSecurity.seccompProfile?.type !== "RuntimeDefault") problems.push("the agent's pod does not run as a non-root user with a read-only root, no capability and no escalation");
  const relayService = objects.find((object) => object.kind === "Service" && object.metadata.name === `${release}-relay`);
  if (relayService?.spec.selector) problems.push(`Service ${release}-relay selects pods: a waiting agent would be sent the relay`);
  if (objects.some((object) => object.kind === "EndpointSlice")) problems.push("the chart renders an EndpointSlice: the agent makes and owns the relay's, and Helm would conflict with it");
  if (problems.length > 0) throw new Error(`${configuration.name}: ${problems.join("; ")}`);
}

/** What telo-control-plane promises of its rights and its reach, read off the render. */
function assertControlPlaneRights(configuration, objects) {
  const name = `${configuration.release}-control-plane`;
  const values = configuration.values(renderEnv);
  const agent = values.agent?.enabled !== false;
  const problems = [];
  const account = objects.find((object) => object.kind === "ServiceAccount" && object.metadata.name === name);
  if (account?.automountServiceAccountToken !== false) problems.push(`ServiceAccount ${name} mounts its token in every container`);
  const role = objects.find((object) => object.kind === "Role" && object.metadata.name === name);
  const enrollment = `${configuration.release}-enrollment`;
  const only = [{ apiGroups: [""], resources: ["secrets"], verbs: ["get", "update"], resourceNames: [enrollment] }];
  if (agent && JSON.stringify(role?.rules) !== JSON.stringify(only)) problems.push(`Role ${name} may do more than get and update Secret ${enrollment}`);
  if (!agent && role) problems.push(`Role ${name} is made with no agent to enroll`);
  if (objects.some((object) => ["ClusterRole", "ClusterRoleBinding"].includes(object.kind) && object.metadata.name.startsWith(name))) problems.push(`${name} holds rights across the cluster`);
  const deployment = objects.find((object) => object.kind === "Deployment" && object.metadata.name === name);
  const containers = (deployment?.spec.template.spec.containers ?? []).map((container) => container.name);
  const wanted = agent ? ["control-plane", "relay", "enrollment"] : ["control-plane"];
  if (JSON.stringify(containers) !== JSON.stringify(wanted)) problems.push(`the pod runs ${containers.join(", ")}, not ${wanted.join(", ")}`);
  const mounted = (deployment?.spec.template.spec.containers ?? []).filter((container) => (container.volumeMounts ?? []).some((mount) => mount.name === "account"));
  if (mounted.some((container) => container.name !== "enrollment")) problems.push("the account's token reaches a container but enrollment");
  const claim = objects.find((object) => object.kind === "PersistentVolumeClaim" && object.metadata.name === `${name}-state`);
  const fileBacked = !values.database?.existingSecret || !values.blobs?.url?.startsWith("s3://") || !values.backups?.url?.startsWith("s3://");
  if (fileBacked !== Boolean(claim)) problems.push(`the state claim is ${claim ? "made" : "not made"} where the store, blobs or backups are ${fileBacked ? "" : "not "}in files`);
  if (claim && claim.metadata.annotations?.["helm.sh/resource-policy"] !== "keep") problems.push("the state claim is not kept by an uninstall");
  if (deployment?.spec.strategy.type !== (fileBacked ? "Recreate" : "RollingUpdate")) problems.push(`the strategy is ${deployment?.spec.strategy.type}`);
  const policy = objects.find((object) => object.kind === "NetworkPolicy" && object.metadata.name === name);
  const ports = (policy?.spec.ingress ?? []).map((rule) => rule.ports.map((port) => port.port).join()).join(" ");
  if (ports !== (agent ? "8080 8095" : "8080")) problems.push(`the NetworkPolicy admits ports ${ports}`);
  const routers = policy?.spec.ingress?.[1]?.from?.[0]?.podSelector?.matchLabels?.["deploy.telo.run/role"];
  if (agent && routers !== "router") problems.push("the share relay is reached by pods other than the session routers");
  const prefix = values.agent?.namespacePrefix ?? "telo";
  const relayFrom = policy?.spec.ingress?.[1]?.from?.[0]?.namespaceSelector?.matchLabels?.["kubernetes.io/metadata.name"];
  if (agent && relayFrom !== `${prefix}-edge`) problems.push(`the share relay is reached from ${relayFrom ?? "every namespace"}, not ${prefix}-edge alone`);
  const install = "deploy.telo.run/install";
  const sourceAgent = policy?.spec.ingress?.[0]?.from?.find((peer) => peer.podSelector?.matchLabels?.["deploy.telo.run/role"] === "agent");
  if (sourceAgent?.podSelector.matchLabels[install] !== configuration.release) problems.push("the NetworkPolicy admits an agent pod of another install");
  const relaySource = policy?.spec.ingress?.[1]?.from?.[0]?.namespaceSelector?.matchLabels?.[install];
  if (agent && relaySource !== configuration.release) problems.push("the NetworkPolicy admits an edge namespace of another install to the share relay");
  const named = (deployment?.spec.template.spec.containers ?? []).find((container) => container.name === "control-plane")?.env?.find((entry) => entry.name === "TELO_CONTROL_PLANE_NAME")?.value;
  if (named !== values.name) problems.push(`the control plane is named ${named ?? "nothing"}, not ${values.name ?? "nothing"}`);
  const containerNamed = (container) => (deployment?.spec.template.spec.containers ?? []).find((candidate) => candidate.name === container);
  const relayEnv = JSON.stringify(containerNamed("relay") ?? {});
  if (agent && (relayEnv.includes("SESSION_AGENT_SECRET") || (relayEnv.includes(values.sessionAgent?.existingSecret ?? "\u0000")))) problems.push("the share relay is given the session agent's secrets");
  const enrolling = containerNamed("enrollment");
  if (agent && enrolling?.imagePullPolicy !== (values.agent?.image?.pullPolicy ?? "IfNotPresent")) problems.push(`the enrollment container pulls with ${enrolling?.imagePullPolicy}, not the agent image's policy`);
  const pulls = (deployment?.spec.template.spec.imagePullSecrets ?? []).map((pull) => pull.name).sort().join();
  const wantedPulls = [...new Set([...(values.image?.pullSecrets ?? []), ...(agent ? values.agent?.image?.pullSecrets ?? [] : [])])].sort().join();
  if (pulls !== wantedPulls) problems.push(`the pod pulls with ${pulls || "no secret"}, not ${wantedPulls || "none"}`);
  for (const container of deployment?.spec.template.spec.containers ?? []) {
    const hardened = container.securityContext;
    if (hardened?.readOnlyRootFilesystem !== true || hardened.allowPrivilegeEscalation !== false || hardened.capabilities?.drop?.join() !== "ALL") problems.push(`container ${container.name} is not read-only, without escalation and without capabilities`);
  }
  const podSecurity = deployment?.spec.template.spec.securityContext;
  if (!podSecurity?.runAsNonRoot || podSecurity.seccompProfile?.type !== "RuntimeDefault") problems.push("the pod does not run as non-root under the default seccomp profile");
  if (objects.some((object) => ["Ingress", "HTTPRoute"].includes(object.kind))) problems.push("the chart routes the control plane itself: the agent does");
  if (problems.length > 0) throw new Error(`${configuration.name}: ${problems.join("; ")}`);
}

// Helm names a schema failure's field dotted (`routing.mode`) or, from 3.18, as a JSON pointer (`/routing/mode`).
const refusalSays = (output, says) => output.includes(says) || (/^\w+(\.\w+)+$/.test(says) && output.includes(`/${says.replaceAll(".", "/")}`));

function refusesBadValues() {
  const base = ["--set", "enrollment.existingSecret=x", "--kube-version", KUBE_VERSION];
  for (const refusal of REFUSALS) {
    const set = refusal.set.flatMap((value) => ["--set", value]);
    const result = tryRun("helm", ["template", "telo-agent", CHART, "--namespace", refusal.namespace ?? "telo-agent", ...(refusal.enrollment === false ? ["--kube-version", KUBE_VERSION] : base), ...set], { env: offline });
    if (result.ok) throw new Error(`the chart renders ${refusal.name}; it must refuse it`);
    if (!refusalSays(result.output, refusal.says)) throw new Error(`the chart refuses ${refusal.name} without saying "${refusal.says}":\n${result.output}`);
    console.log(`refused: ${refusal.name}`);
  }
  vendorAgentChart();
  for (const refusal of CONTROL_PLANE_REFUSALS) {
    const set = [...(refusal.base === false ? [] : [`baseDomain=${BASE_DOMAIN}`]), ...refusal.set].flatMap((value) => ["--set", value]);
    const args = ["template", "telo", CONTROL_PLANE_CHART, "--namespace", refusal.namespace ?? "telo", "--kube-version", KUBE_VERSION, ...set];
    const result = tryRun("helm", args, { env: offline });
    if (result.ok) throw new Error(`telo-control-plane renders ${refusal.name}; it must refuse it`);
    if (!refusalSays(result.output, refusal.says)) throw new Error(`telo-control-plane refuses ${refusal.name} without saying "${refusal.says}":\n${result.output}`);
    console.log(`refused by telo-control-plane: ${refusal.name}`);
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
  const stack = read(CONTROL_PLANE_CHART);
  const ofChart = (chart) => all.filter((configuration) => (configuration.chart ?? "agent") === chart).map((configuration) => configuration.values(renderEnv));
  // telo-control-plane's `agent.*` are telo-agent's values, beneath its own defaults for them.
  const carried = ofChart("control-plane").map((values) => merged(stack.defaults.agent, values.agent ?? {}));
  const charts = [
    { chart: "telo-agent", ...read(CHART), given: [...ofChart("agent"), ...carried], without: [] },
    { chart: "telo-control-plane", ...stack, given: ofChart("control-plane"), without: ["agent", "global"] },
  ];
  const problems = [];
  let counted = 0;
  for (const { chart, defaults, schema, given, without } of charts) {
    const own = (path) => !without.includes(path.split(SEP)[0]);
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
  console.log(`coverage: ${counted} values keys of both charts, each on and off`);
}

// ---------------------------------------------------------------------------------------------
// The cluster.

function ensure(kind, name) {
  apply(`apiVersion: v1\nkind: Namespace\nmetadata: { name: ${name} }\n`);
}

/** A Secret of literals, made or replaced. */
function secret(namespace, name, literals) {
  ensure("namespace", namespace);
  const flags = Object.entries(literals).map(([key, value]) => `--from-literal=${key}=${value}`);
  apply(kubectl(["-n", namespace, "create", "secret", "generic", name, ...flags, "--dry-run=client", "-o", "yaml"]));
}

/** A `kubernetes.io/tls` Secret, made or replaced (a certificate issued later takes the place of a stand-in). */
function tlsSecret(namespace, name, crt, key) {
  ensure("namespace", namespace);
  apply(kubectl(["-n", namespace, "create", "secret", "tls", name, "--cert", crt, "--key", key, "--dry-run=client", "-o", "yaml"]));
}

function selfSignedSecret(namespace, name, hosts = [`*.${BASE_DOMAIN}`]) {
  const key = join(work, `${namespace}-${name}.key`);
  const crt = join(work, `${namespace}-${name}.crt`);
  run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${hosts[0]}`, "-addext", `subjectAltName=${hosts.map((host) => `DNS:${host}`).join(",")}`, "-keyout", key, "-out", crt], { stdio: ["pipe", "pipe", "pipe"] });
  tlsSecret(namespace, name, crt, key);
}

/** The operator's Gateway: HTTP, an HTTPS listener for the base domain, and one per other host. */
function publicGateway(others = []) {
  const https = (name, hostname, secretName) => `    - name: ${name}
      protocol: HTTPS
      port: 443
      hostname: "${hostname}"
      tls: { mode: Terminate, certificateRefs: [{ name: ${secretName} }] }
      allowedRoutes: { namespaces: { from: All } }
`;
  return `apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata: { name: public, namespace: gateway-system }
spec:
  gatewayClassName: ${ENVOY_GATEWAY.class}
  listeners:
    - { name: http, protocol: HTTP, port: 80, allowedRoutes: { namespaces: { from: All } } }
${https("https", `*.${BASE_DOMAIN}`, TLS_SECRET)}${others.map((other, index) => https(`https-${index}`, other.hostname, other.secret)).join("")}`;
}

/** The PostgreSQL and the S3 store `stack-postgres` runs on, in the release namespace. */
function applyBackingServices() {
  const service = (name, port) => `apiVersion: v1
kind: Service
metadata: { name: ${name}, namespace: telo }
spec: { selector: { app: ${name} }, ports: [{ port: ${port} }] }
`;
  apply(`apiVersion: apps/v1
kind: Deployment
metadata: { name: postgres, namespace: telo }
spec:
  replicas: 1
  strategy: { type: Recreate }
  selector: { matchLabels: { app: postgres } }
  template:
    metadata: { labels: { app: postgres } }
    spec:
      containers:
        - name: postgres
          image: ${POSTGRES_IMAGE}
          env:
            - { name: POSTGRES_USER, value: telo }
            - { name: POSTGRES_PASSWORD, value: telo }
            - { name: POSTGRES_DB, value: telo }
            - { name: PGDATA, value: /var/lib/postgresql/data/pgdata }
          ports: [{ containerPort: 5432 }]
          readinessProbe: { exec: { command: [pg_isready, -U, telo] }, periodSeconds: 3 }
          volumeMounts: [{ name: data, mountPath: /var/lib/postgresql/data }]
      volumes: [{ name: data, emptyDir: {} }]
---
${service("postgres", 5432)}---
apiVersion: apps/v1
kind: Deployment
metadata: { name: minio, namespace: telo }
spec:
  replicas: 1
  strategy: { type: Recreate }
  selector: { matchLabels: { app: minio } }
  template:
    metadata: { labels: { app: minio } }
    spec:
      securityContext: { fsGroup: 1001 }
      containers:
        - name: minio
          image: ${MINIO_IMAGE}
          env:
            - { name: MINIO_ROOT_USER, value: telo-e2e }
            - { name: MINIO_ROOT_PASSWORD, value: telo-e2e-secret-key }
            - { name: MINIO_DEFAULT_BUCKETS, value: telo }
          ports: [{ containerPort: 9000 }]
          readinessProbe: { httpGet: { path: /minio/health/ready, port: 9000 }, periodSeconds: 3 }
          volumeMounts: [{ name: data, mountPath: /bitnami/minio/data }]
      volumes: [{ name: data, emptyDir: {} }]
---
${service("minio", 9000)}`);
  for (const name of ["postgres", "minio"]) {
    kubectl(["-n", "telo", "rollout", "status", `deploy/${name}`, "--timeout=240s"], { stdio: ["pipe", "inherit", "inherit"] });
  }
}

const ready = new Set();
function once(name, body) {
  if (ready.has(name)) return;
  body();
  ready.add(name);
}

function ensureIngressNginx() {
  once("ingress-nginx", () => {
    // Its kind manifest schedules the controller only on a node labelled `ingress-ready=true`.
    kubectl(["label", "node", "--all", "ingress-ready=true", "--overwrite"], { stdio: ["pipe", "inherit", "inherit"] });
    // Its kind manifest names IPv4 as the controller Service's one family, which an IPv6-only cluster refuses.
    const manifest = run("curl", ["-fsSL", INGRESS_NGINX]);
    apply(options.ipv6 ? manifest.replace(/(ipFamilies:\n\s*)- IPv4/g, "$1- IPv6") : manifest);
    // The rollout, not its pod: a `wait` on a label fails at once while no pod is made yet.
    kubectl(["-n", "ingress-nginx", "rollout", "status", "deploy/ingress-nginx-controller", "--timeout=180s"], { stdio: ["pipe", "inherit", "inherit"] });
  });
}

function ensureGatewayImplementation() {
  once("gateway", () => {
    run("helm", ["upgrade", "--install", "eg", ENVOY_GATEWAY.chart, "--version", ENVOY_GATEWAY.version, "--namespace", ENVOY_GATEWAY.namespace, "--create-namespace", "--wait", "--timeout", "5m"], { stdio: ["pipe", "inherit", "inherit"] });
    apply(`apiVersion: gateway.networking.k8s.io/v1\nkind: GatewayClass\nmetadata: { name: ${ENVOY_GATEWAY.class} }\nspec: { controllerName: gateway.envoyproxy.io/gatewayclass-controller }\n`);
    kubectl(["wait", "--for=condition=accepted", `gatewayclass/${ENVOY_GATEWAY.class}`, "--timeout=120s"], { stdio: ["pipe", "inherit", "inherit"] });
  });
}

function ensureNfs() {
  once("nfs", () => {
    run("helm", ["repo", "add", "nfs-ganesha", NFS_PROVISIONER.repo], { stdio: ["pipe", "inherit", "inherit"] });
    run("helm", ["upgrade", "--install", "nfs", `nfs-ganesha/${NFS_PROVISIONER.chart}`, "--version", NFS_PROVISIONER.version, "--namespace", "nfs", "--create-namespace",
      "--set", "storageClass.name=nfs", "--set", "persistence.enabled=true", "--set", "persistence.size=10Gi", "--wait", "--timeout", "5m"], { stdio: ["pipe", "inherit", "inherit"] });
  });
}

function ensureShape(shape) {
  if (shape === "ingress" || shape === "rwx" || shape === "both") ensureIngressNginx();
  if (shape === "gateway" || shape === "both") ensureGatewayImplementation();
  if (shape === "rwx") ensureNfs();
}

/**
 * What a configuration of telo-control-plane answers at, and how this machine's CLI is pointed at it: `lax` where the
 * certificate is a stand-in the machine cannot verify.
 */
function planeOf(configuration, env) {
  const values = configuration.values(env);
  const host = values.controlPlane?.host || `telo.${values.baseDomain}`;
  return { release: configuration.release, namespace: configuration.release, deployment: `${configuration.release}-control-plane`, host, address: `https://${host}`, studioHost: values.studio?.host, lax: configuration.name !== "control-plane-only" };
}

/** The plane `teloCli` and `telo` speak to: every `telo deploy` is given its address, so several signed-in control planes never make it ambiguous. */
let currentPlane;
const planeArgs = (args) => (currentPlane && args[0] === "deploy" ? [...args, "--control-plane", currentPlane.address] : args);
const cliEnvironment = () => ({ ...process.env, ...(currentPlane?.lax ? { NODE_TLS_REJECT_UNAUTHORIZED: "0" } : {}) });
const teloCli = (args, options = {}) => run("pnpm", ["run", "--silent", "telo", ...planeArgs(args)], { cwd: ROOT, env: cliEnvironment(), ...options });
/** This checkout's telo (`X+unreleased`), which the control plane runs as its development image. */
let teloVersion;
const thisTelo = () => (teloVersion ??= run("pnpm", ["run", "--silent", "telo", "--version"], { cwd: ROOT }).trim());
const telo = (args) => tryRun("pnpm", ["run", "--silent", "telo", ...planeArgs(args)], { cwd: ROOT, env: cliEnvironment() });
/** The id of the target `name`, as `telo deploy targets show` reports it. */
async function targetId(name) {
  const shown = await until(`telo deploy targets show ${name} answers`, 60, () => {
    const result = telo(["deploy", "targets", "show", name, "-o", "json"]);
    return { ok: result.ok, id: result.ok ? JSON.parse(result.stdout).target.id : undefined, detail: result.output };
  });
  return shown.id;
}

function installEnvironment(images) {
  if (!images.controlPlane || !images.runtime) throw new Error("--control-plane-image and --runtime-image are needed to install");
  const [repository, tag] = images.controlPlane.split(/:(?=[^/]*$)/);
  return { image: imageValues(images.agentRepository, images.agentTag), controlPlaneImage: imageValues(repository, tag), enrollmentSecret: "telo-agent-enrollment", token: "", runtimeImage: images.runtime };
}

/** Every host answers at this machine (see the header); said plainly before anything waits on it. */
async function requireResolvable(hosts) {
  for (const host of hosts) {
    const found = await resolveHost(host).catch((error) => ({ address: error.code }));
    if (found.address !== "127.0.0.1") throw new Error(`${host} must resolve to 127.0.0.1 here (it resolves to ${found.address}): add it to /etc/hosts, and send port 443 to ${FRONT_PORT} (see the header)`);
  }
}

/** The one port-forward port 443 of this machine leads to; the plane being checked is what it points at. */
let front;
function pointFront(args) {
  front?.stop();
  // `kubectl port-forward` exits on the first broken stream. A shell of its own starts it again, so a restart never
  // waits for this script's event loop, which every synchronous CLI call blocks.
  const loop = spawn("sh", ["-c", 'while :; do kubectl "$@"; sleep 0.2; done', "front", ...args], { stdio: "ignore", detached: true });
  front = {
    stop() {
      try {
        process.kill(-loop.pid, "SIGTERM");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    },
  };
}
process.on("exit", () => front?.stop());

function gatewayDataPlaneService() {
  const found = tryRun("kubectl", ["-n", ENVOY_GATEWAY.namespace, "get", "svc", "-l", "gateway.envoyproxy.io/owning-gateway-name=public", "-o", "jsonpath={.items[0].metadata.name}"]);
  if (!found.ok || !found.output.trim()) throw new Error(`the Gateway's data plane Service is not there: ${found.output}`);
  return found.output.trim();
}

const frontOfRoute = (route) => (route === "gateway"
  ? ["-n", ENVOY_GATEWAY.namespace, "port-forward", `svc/${gatewayDataPlaneService()}`, `${FRONT_PORT}:443`]
  : ["-n", "ingress-nginx", "port-forward", "svc/ingress-nginx-controller", `${FRONT_PORT}:443`]);

/** helm installs the control plane chart, and the development build is told the runtime image it deploys on. */
function installRelease(configuration, plane, images) {
  vendorAgentChart();
  try {
    run("helm", ["install", configuration.release, CONTROL_PLANE_CHART, "-f", join(work, `${configuration.name}.json`), "--namespace", configuration.release, "--wait", "--timeout", "5m"], { stdio: ["pipe", "inherit", "inherit"] });
  } catch (error) {
    showCluster(configuration);
    throw error;
  }
  keepRuntimeImage(plane, images);
}

// A development build deploys on a telo that is no release only on the images named here; no chart value does.
function keepRuntimeImage(plane, images) {
  // The runtime's registry speaks TLS under an authority of the run's own, which the control plane is given as
  // its one root, as the Compose stack does: it speaks plain HTTP to a loopback registry only.
  if (images.runtimeCa) {
    apply(JSON.stringify({ apiVersion: "v1", kind: "Secret", metadata: { name: "telo-runtime-ca", namespace: plane.namespace }, stringData: { "ca.crt": readFileSync(images.runtimeCa, "utf8") } }));
    const patch = {
      spec: { template: { spec: {
        volumes: [{ name: "runtime-ca", secret: { secretName: "telo-runtime-ca" } }],
        containers: [{ name: "control-plane", env: [{ name: "SSL_CERT_FILE", value: "/etc/telo-runtime-ca/ca.crt" }], volumeMounts: [{ name: "runtime-ca", mountPath: "/etc/telo-runtime-ca", readOnly: true }] }],
      } } },
    };
    kubectl(["-n", plane.namespace, "patch", `deploy/${plane.deployment}`, "--type", "strategic", "-p", JSON.stringify(patch)]);
  }
  kubectl(["-n", plane.namespace, "set", "env", `deploy/${plane.deployment}`, "-c", "control-plane", `TELO_CONTROL_PLANE_UNRELEASED_IMAGES=${images.runtime}`]);
  kubectl(["-n", plane.namespace, "rollout", "status", `deploy/${plane.deployment}`, "--timeout=240s"], { stdio: ["pipe", "inherit", "inherit"] });
}

/** A sign-in code, by the command the chart's NOTES print (`helm get notes`), run as printed. */
function signInFromNotes(plane) {
  const notes = run("helm", ["get", "notes", plane.release, "--namespace", plane.namespace]);
  const line = notes.match(/^\s*(kubectl .+ sign-in)\s*$/m)?.[1];
  if (!line) throw new Error(`the NOTES of ${plane.release} print no sign-in command:\n${notes}`);
  const [command, ...args] = line.split(/\s+/);
  const code = run(command, args).match(/tsc_[A-Za-z0-9_-]+/)?.[0];
  if (!code) throw new Error(`the sign-in command of the NOTES printed no code: ${line}`);
  return code;
}

function signInCode(plane) {
  const line = kubectl(["-n", plane.namespace, "exec", `deploy/${plane.deployment}`, "-c", "control-plane", "--", "/telo-control-plane", "sign-in"]);
  return line.match(/tsc_[A-Za-z0-9_-]+/)?.[0] ?? (() => { throw new Error(`no sign-in code in: ${line}`); })();
}

/** The control plane's own authority, certificate and key, read from its state directory by a debug container (the image has no shell). */
function readAuthority(plane) {
  const pod = kubectl(["-n", plane.namespace, "get", "pod", "-l", "app.kubernetes.io/name=telo-control-plane", "-o", "jsonpath={.items[0].metadata.name}"]).trim();
  kubectl(["-n", plane.namespace, "debug", pod, "-c", "authority", `--image=${BUSYBOX_IMAGE}`, "--target=control-plane", "--profile=general", "--", "sleep", "600"], { stdio: ["pipe", "ignore", "inherit"] });
  // The target's root, through the process namespace the debug container shares with it.
  const read = (file) => tryRun("kubectl", ["-n", plane.namespace, "exec", pod, "-c", "authority", "--", "sh", "-c",
    `for p in /proc/[0-9]*; do f=$p/root${STATE_DIR}/ca/${file}; if [ -r "$f" ]; then cat "$f"; exit 0; fi; done; exit 1`]);
  const files = {};
  for (const file of ["root.crt", "root.key"]) {
    let found;
    const deadline = Date.now() + 120_000;
    do {
      found = read(file);
      if (found.ok) break;
      execFileSync("sleep", ["3"]);
    } while (Date.now() < deadline);
    if (!found.ok) throw new Error(`${file} of the control plane's authority could not be read through a debug container: ${found.output}`);
    files[file] = join(work, `authority-${file}`);
    writeFileSync(files[file], found.output, { mode: 0o600 });
  }
  return { crt: files["root.crt"], key: files["root.key"], pem: readFileSync(files["root.crt"], "utf8") };
}

/** A server certificate for `hosts`, issued by `authority`. */
function issueCertificate(authority, name, hosts) {
  const key = join(work, `${name}.key`);
  const request = join(work, `${name}.csr`);
  const extensions = join(work, `${name}.ext`);
  const crt = join(work, `${name}.crt`);
  writeFileSync(extensions, `subjectAltName=${hosts.map((host) => `DNS:${host}`).join(",")}\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\n`);
  const quiet = { stdio: ["pipe", "pipe", "pipe"] };
  run("openssl", ["req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-subj", `/CN=${hosts[0]}`, "-keyout", key, "-out", request], quiet);
  run("openssl", ["x509", "-req", "-in", request, "-CA", authority.crt, "-CAkey", authority.key, "-CAcreateserial", "-days", "2", "-extfile", extensions, "-out", crt], quiet);
  return { crt, key };
}

/** The agents of other releases reach the control plane's host inside the cluster: CoreDNS answers it with the TLS terminator's Service. */
function rewriteHostInCluster() {
  const rule = `rewrite name exact ${CONTROL_PLANE_HOST} tls-front.${CONTROL_PLANE_NAMESPACE}.svc.cluster.local`;
  const corefile = JSON.parse(kubectl(["-n", "kube-system", "get", "configmap", "coredns", "-o", "json"])).data.Corefile;
  if (corefile.includes(rule)) return;
  if (!corefile.includes(".:53 {\n")) throw new Error(`the Corefile of CoreDNS has no server block to put ${rule} in:\n${corefile}`);
  kubectl(["-n", "kube-system", "patch", "configmap", "coredns", "--type", "merge", "-p", JSON.stringify({ data: { Corefile: corefile.replace(".:53 {\n", `.:53 {\n    ${rule}\n`) } })]);
  kubectl(["-n", "kube-system", "rollout", "restart", "deploy/coredns"]);
  kubectl(["-n", "kube-system", "rollout", "status", "deploy/coredns", "--timeout=120s"], { stdio: ["pipe", "inherit", "inherit"] });
}

/** nginx, ending TLS for the control plane's host and leading to its Service: the operator's route to it, here. */
function applyTlsFront() {
  const service = `${CONTROL_PLANE_DEPLOYMENT}.${CONTROL_PLANE_NAMESPACE}.svc`;
  const config = `events {}
http {
  map $http_upgrade $connection_upgrade { default upgrade; "" close; }
  server {
    listen 443 ssl;
    ssl_certificate /tls/tls.crt;
    ssl_certificate_key /tls/tls.key;
    client_max_body_size 0;
    location / {
      proxy_pass http://${service}:80;
      proxy_http_version 1.1;
      proxy_set_header Host $host;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection $connection_upgrade;
      proxy_buffering off;
      proxy_request_buffering off;
      proxy_read_timeout 3600s;
    }
  }
}
`;
  apply(`apiVersion: v1
kind: ConfigMap
metadata: { name: tls-front, namespace: ${CONTROL_PLANE_NAMESPACE} }
data:
  nginx.conf: |
${config.split("\n").map((line) => `    ${line}`).join("\n")}
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: tls-front, namespace: ${CONTROL_PLANE_NAMESPACE} }
spec:
  replicas: 1
  selector: { matchLabels: { app: tls-front } }
  template:
    metadata: { labels: { app: tls-front } }
    spec:
      containers:
        - name: nginx
          image: ${NGINX_IMAGE}
          ports: [{ containerPort: 443 }]
          readinessProbe: { tcpSocket: { port: 443 }, periodSeconds: 3 }
          volumeMounts:
            - { name: config, mountPath: /etc/nginx/nginx.conf, subPath: nginx.conf }
            - { name: tls, mountPath: /tls }
      volumes:
        - { name: config, configMap: { name: tls-front } }
        - { name: tls, secret: { secretName: tls-front } }
---
apiVersion: v1
kind: Service
metadata: { name: tls-front, namespace: ${CONTROL_PLANE_NAMESPACE} }
spec: { selector: { app: tls-front }, ports: [{ port: 443 }] }
`);
  kubectl(["-n", CONTROL_PLANE_NAMESPACE, "rollout", "status", "deploy/tls-front", "--timeout=120s"], { stdio: ["pipe", "inherit", "inherit"] });
}

let authority;

/**
 * The control plane the agent configurations enroll against: the chart with no agent and no Studio, installed once
 * from this tree, its host led to by the script's TLS terminator under a certificate its own authority issued. Every
 * call points the machine's port 443 and its CLI at it.
 */
async function ensureControlPlane(images) {
  const configuration = configurations().find((candidate) => candidate.name === "control-plane-only");
  const env = installEnvironment(images);
  const plane = planeOf(configuration, env);
  if (!ready.has("control-plane")) {
    await requireResolvable([CONTROL_PLANE_HOST]);
    ensure("namespace", plane.namespace);
    renderConfiguration(configuration, env);
    installRelease(configuration, plane, images);
    authority = readAuthority(plane);
    const issued = issueCertificate(authority, "tls-front", [CONTROL_PLANE_HOST]);
    tlsSecret(plane.namespace, "tls-front", issued.crt, issued.key);
    applyTlsFront();
    rewriteHostInCluster();
    ready.add("control-plane");
  }
  pointFront(["-n", plane.namespace, "port-forward", "svc/tls-front", `${FRONT_PORT}:443`]);
  currentPlane = plane;
  if (!ready.has("control-plane-checked")) {
    await checkControlPlaneOnly(plane);
    teloCli(["auth", "login", signInCode(plane)]);
    ready.add("control-plane-checked");
  }
}

/** Served as a control plane alone: its address verified by its own authority, Studio's paths saying how desktop connects. */
async function checkControlPlaneOnly(plane) {
  await until(`${plane.address} answers under the control plane's own authority`, 120, async () => {
    const answer = await exchange("GET", `${plane.address}/healthz`, { ca: authority.pem }).catch((error) => ({ status: 0, text: `${error.code ?? error.message}` }));
    return { ok: answer.status === 200, detail: `${answer.status} ${answer.text}` };
  });
  await checkNoStudio(plane, authority.pem);
  const containers = kubectl(["-n", plane.namespace, "get", "deploy", plane.deployment, "-o", "jsonpath={.spec.template.spec.containers[*].name}"]).trim();
  if (containers !== "control-plane") throw new Error(`a control plane alone runs ${containers}, not control-plane alone`);
  console.log("control-plane-only: served alone, its address verified by its own authority");
}

// ---------------------------------------------------------------------------------------------
// Installing a configuration, and what is checked of it.

function releaseNamespaces(prefix) {
  return kubectl(["get", "namespaces", "-o", "name"]).split("\n").map((line) => line.replace("namespace/", "")).filter((name) => name.startsWith(`${prefix}-app-`));
}

async function install(configuration, images) {
  console.log(`\n=== ${configuration.name}`);
  if (configuration.renderOnly) throw new Error(`${configuration.name} is render only: ${configuration.renderOnly}`);
  if (configuration.name === "control-plane-only") return ensureControlPlane(images);
  if (configuration.chart === "control-plane") return installStack(configuration, images);
  const env = installEnvironment(images);
  ensureShape(configuration.shape);
  await ensureControlPlane(images);
  ensure("namespace", configuration.release);
  const target = `e2e-${configuration.name}`;
  const enrolled = teloCli(["deploy", "targets", "enroll", target, "--base-domain", configuration.baseDomain ?? BASE_DOMAIN, "--grant", "prepare"]);
  env.token = enrolled.match(/tet_[A-Za-z0-9_-]+/)?.[0] ?? (() => { throw new Error(`no enrollment token in: ${enrolled}`); })();
  renderConfiguration(configuration, env);
  configuration.prepare?.();
  if (configuration.values(env).enrollment.existingSecret) {
    const key = configuration.values(env).enrollment.existingSecretKey ?? "token";
    // A file, not /dev/stdin: a child's piped standard input is a socket, which cannot be opened by path.
    const tokenFile = join(work, `${configuration.name}.token`);
    writeFileSync(tokenFile, env.token, { mode: 0o600 });
    kubectl(["-n", configuration.release, "create", "secret", "generic", env.enrollmentSecret, `--from-file=${key}=${tokenFile}`]);
  }
  const valuesFile = join(work, `${configuration.name}.json`);
  const installArgs = ["install", configuration.release, CHART, "-f", valuesFile, "--namespace", configuration.release, ...(configuration.expect.refusal ? [] : ["--wait", "--timeout", "5m"])];
  try {
    run("helm", installArgs, { stdio: ["pipe", "inherit", "inherit"] });
    await verify(configuration, { ...images, target, env });
  } catch (error) {
    showCluster(configuration);
    throw error;
  }
  console.log(`${configuration.name}: verified`);
}

const agentAccount = (release) => `system:serviceaccount:${release}:${release}`;

async function verify(configuration, { target, env, ...images }) {
  const { release, expect } = configuration;
  const prefix = configuration.values(env).namespacePrefix ?? "telo";
  if (expect.refusal) {
    await until(`the agent says ${expect.refusal}`, 120, () => {
      const logs = `${tryRun("kubectl", ["-n", release, "logs", `deploy/${release}`]).output}${tryRun("kubectl", ["-n", release, "logs", `deploy/${release}`, "--previous"]).output}`;
      return { ok: logs.includes(expect.refusal), detail: logs.split("\n").slice(-3).join(" | ") };
    });
    return;
  }
  await checkTarget(target, expect.checks);
  checkRights(release, prefix);
  if (expect.deploy) {
    const host = await deployApp(configuration, target, prefix);
    await checkRelayUnreachable(prefix, release);
    await checkRelaySlices(release);
    await checkAnswers(host, expect.route);
    if (expect.sessionHosts) await checkSessionHosts(prefix);
    if (expect.sessions) await checkSessions({ name: configuration.name, plane: currentPlane, target, prefix, route: expect.route });
    await checkUninstallKeepsApps(configuration, target, prefix, env);
    if (expect.selfUpdate) await checkSelfUpdate(configuration, images);
  } else {
    await checkNothingScheduled(configuration, target, prefix);
  }
}

/** `telo deploy targets test`: the four checks, each with what the configuration expects of it. */
async function checkTarget(target, mode) {
  // `telo deploy targets test` prints each check as `<pass | its status>  <code>  <message>`.
  const expected = { cluster_version: "pass", cluster_rights: "pass", cluster_network_policy: mode === "pass" ? "pass" : "fail", cluster_closure_storage: "pass" };
  // A failed network check also says why: the network enforces nothing.
  await until(`the checks of ${target} are as expected`, 180, () => {
    const output = telo(["deploy", "targets", "test", target]).output;
    const wrong = Object.entries(expected).filter(([check, outcome]) => !new RegExp(`^\\s*${outcome}\\s+${check}\\b`, "m").test(output));
    if (mode !== "pass" && !output.includes("does not enforce policies")) wrong.push(["the reason of cluster_network_policy"]);
    return { ok: wrong.length === 0, detail: `${wrong.map(([check]) => check)} in\n${output}` };
  });
}

/** The agent's account as the cluster sees it: nothing beyond its confinement. */
function checkRights(release, prefix) {
  const as = `--as=${agentAccount(release)}`;
  for (const [verb, what, ...where] of [["get", "secrets", "-n", "kube-system"], ["list", "secrets", "-A"], ["create", "pods", "-n", "kube-system"], ["bind", "clusterroles"]]) {
    const answer = tryRun("kubectl", ["auth", "can-i", verb, what, as, ...where]).output.trim();
    if (!answer.startsWith("no")) throw new Error(`${as} can ${verb} ${what} ${where.join(" ")}: ${answer}`);
  }
  const refused = (name, manifest, ...says) => {
    const result = tryRun("kubectl", ["create", "--dry-run=server", as, "-f", "-"], { input: JSON.stringify(manifest) });
    if (result.ok) throw new Error(`the dry run of ${name} as the agent succeeded; it must be refused`);
    if (says.length > 0 && !says.some((by) => result.output.includes(by))) throw new Error(`${name} is refused, but not by ${says.join(" or ")}:\n${result.output}`);
    console.log(`refused as the agent: ${name}`);
  };
  const policy = `ValidatingAdmissionPolicy '${release}-confinement'`;
  const binding = (namespace, roleName, subject) => ({
    apiVersion: "rbac.authorization.k8s.io/v1", kind: "RoleBinding", metadata: { name: "agent", namespace },
    roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "ClusterRole", name: roleName },
    subjects: [subject ?? { kind: "ServiceAccount", name: release, namespace: release }],
  });
  const state = `${prefix}-state`;
  refused("a privileged pod", { apiVersion: "v1", kind: "Pod", metadata: { name: "p", namespace: state }, spec: { containers: [{ name: "c", image: "busybox", securityContext: { privileged: true } }] } });
  refused("a claim with a volumeName", { apiVersion: "v1", kind: "PersistentVolumeClaim", metadata: { name: "c", namespace: `${prefix}-closures` }, spec: { accessModes: ["ReadWriteOnce"], resources: { requests: { storage: "1Gi" } }, volumeName: "some-volume" } }, policy);
  refused("a RoleBinding in kube-system", binding("kube-system", `${release}-namespace`), policy);
  refused("a RoleBinding in the release namespace", binding(release, `${release}-namespace`), policy);
  // RBAC refuses a role the agent may not bind before any admission policy is asked.
  refused("a RoleBinding to another role", binding(state, "cluster-admin"), policy, "attempting to grant RBAC permissions not currently held");
  refused("a RoleBinding to another subject", binding(state, `${release}-namespace`, { kind: "ServiceAccount", name: "default", namespace: "default" }), policy);
  // The release namespace is where the Role gives the agent routes, which the policy holds to the control plane's.
  const ingress = (name, service, namespace = release, annotations = {}) => ({ apiVersion: "networking.k8s.io/v1", kind: "Ingress", metadata: { name, namespace, annotations }, spec: { rules: [{ host: "x.example.com", http: { paths: [{ path: "/", pathType: "Prefix", backend: { service: { name: service, port: { number: 80 } } } }] } }] } });
  refused("an Ingress x in the release namespace", ingress("x", "x"), policy);
  refused("a route of the release namespace to another Service", ingress("control-plane-x", "x"), policy);
  refused("an Ingress that configures the controller", ingress("control-plane-x", "x", state, { "nginx.ingress.kubernetes.io/server-snippet": "location /x { return 200; }" }), policy);
  refused("a Service with an external address", { apiVersion: "v1", kind: "Service", metadata: { name: "s", namespace: state }, spec: { ports: [{ port: 80 }], externalIPs: ["192.0.2.1"] } }, policy);
  // A namespace the agent did not make, which its rights alone let it delete: the release's own. (`default` would prove
  // nothing: the API server keeps it from deletion itself, before the policy is asked.)
  const deleted = tryRun("kubectl", ["delete", "namespace", release, "--dry-run=server", as]);
  if (deleted.ok) throw new Error(`the dry run deleting namespace ${release} as the agent succeeded; it must be refused`);
  if (!deleted.output.includes(policy)) throw new Error(`deleting namespace ${release} is refused, but not by ${policy}:\n${deleted.output}`);
  console.log(`refused as the agent: deleting namespace ${release}`);
}

/** Deploys the probe application to the target and returns the host it is routed at. */
async function deployApp(configuration, target, prefix) {
  const project = `e2e-${configuration.name}`;
  teloCli(["deploy", APP, "--create", "--project", project, "-s", "production", "--target", target, "--telo", thisTelo()], { stdio: ["ignore", "pipe", "inherit"] });
  const space = await until("an application namespace is made", 120, () => {
    const found = releaseNamespaces(prefix);
    return { ok: found.length > 0, found, detail: "none yet" };
  }).then(() => releaseNamespaces(prefix)[0]);
  await until(`the application of ${space} is available`, 240, () => ({
    ok: tryRun("kubectl", ["-n", space, "wait", "--for=condition=available", "deploy", "--all", "--timeout=5s"]).ok,
  }));
  return { namespace: space, host: `${space.slice(`${prefix}-app-`.length)}.${configuration.baseDomain ?? BASE_DOMAIN}` };
}

/** A pod of an application cannot connect to `what`: each of the `addresses` (host:port) is refused or dropped. */
async function checkUnreachable(prefix, what, addresses) {
  await until("an application namespace", 30, () => ({ ok: releaseNamespaces(prefix).length > 0 }));
  const namespace = releaseNamespaces(prefix)[0];
  const probe = {
    apiVersion: "v1", kind: "Pod", metadata: { name: "reach-probe", namespace },
    spec: {
      restartPolicy: "Never",
      securityContext: { runAsNonRoot: true, runAsUser: 1000, seccompProfile: { type: "RuntimeDefault" } },
      containers: [{ name: "probe", image: BUSYBOX_IMAGE, command: ["sh", "-c", addresses.map((address) => `nc -z -w 3 ${address.replace(/:(?=[^:]*$)/, " ")} && echo "REACHED ${address}" || echo "BLOCKED ${address}"`).join("; ")], securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ["ALL"] } } }],
    },
  };
  kubectl(["create", "-f", "-"], { input: JSON.stringify(probe) });
  await until("the reach probe ends", 120, () => ({ ok: /Succeeded|Failed/.test(kubectl(["-n", namespace, "get", "pod", "reach-probe", "-o", "jsonpath={.status.phase}"])) }));
  const said = kubectl(["-n", namespace, "logs", "reach-probe"]);
  kubectl(["-n", namespace, "delete", "pod", "reach-probe", "--wait=false"]);
  const blocked = said.split("\n").filter((line) => line.startsWith("BLOCKED")).length;
  if (blocked !== addresses.length) throw new Error(`an application pod reached ${what}: ${said}`);
  console.log(`an application pod cannot reach ${what}`);
}

const checkRelayUnreachable = (prefix, release) =>
  checkUnreachable(prefix, "the agent's relay", [`${kubectl(["-n", release, "get", "service", `${release}-relay`, "-o", "jsonpath={.spec.clusterIP}"]).trim()}:8443`]);

/** The agent that holds the Lease made the relay's EndpointSlice: it alone manages it and the relay Service owns it. */
async function checkRelaySlices(release) {
  await until(`the relay's EndpointSlice is made by the agent and owned by Service ${release}-relay`, 120, () => {
    const listed = tryRun("kubectl", ["-n", release, "get", "endpointslices", "-l", `kubernetes.io/service-name=${release}-relay`, "-o", "json", "--show-managed-fields"]);
    if (!listed.ok) return { ok: false, detail: listed.output };
    const slices = JSON.parse(listed.stdout).items.filter((slice) => (slice.endpoints ?? []).length > 0);
    const managers = slices.flatMap((slice) => (slice.metadata.managedFields ?? []).map((entry) => entry.manager));
    const owners = slices.flatMap((slice) => (slice.metadata.ownerReferences ?? []).map((owner) => `${owner.kind}/${owner.name}`));
    const ok = slices.length > 0 && managers.every((manager) => manager === "telo-agent") && owners.every((owner) => owner === `Service/${release}-relay`);
    return { ok, detail: `${slices.length} slice(s), managers ${managers.join(",")}, owners ${owners.join(",")}` };
  });
}

/** The application answers through its route, over whichever layer the configuration routes on. */
async function checkAnswers({ host }, route) {
  const target = route === "gateway"
    ? ["-n", ENVOY_GATEWAY.namespace, "port-forward", `svc/${kubectl(["-n", ENVOY_GATEWAY.namespace, "get", "svc", "-l", "gateway.envoyproxy.io/owning-gateway-name", "-o", "jsonpath={.items[0].metadata.name}"])}`, "18081:80"]
    : ["-n", "ingress-nginx", "port-forward", "svc/ingress-nginx-controller", "18081:80", "18443:443"];
  const forwarding = spawn("kubectl", target, { stdio: "ignore" });
  try {
    await until(`${host} answers through ${route}`, 180, async () => {
      for (const url of ["https://127.0.0.1:18443/probe", "http://127.0.0.1:18081/probe"]) {
        const result = tryRun("curl", ["-fsS", "-k", "-m", "5", "-H", `Host: ${host}`, url]);
        if (result.ok && result.output.includes("probe")) return { ok: true };
      }
      return { ok: false, detail: "no answer" };
    });
  } finally {
    forwarding.kill();
  }
}

/**
 * Session hosts reach the session router: its two pods ready (each once it holds the agent's table), and a host
 * below the base domain that no session holds answered `404 host_unrouted` by the router through the one wildcard
 * Ingress, under the wildcard certificate of `routing.ingressTlsSecret`.
 */
async function checkSessionHosts(prefix) {
  const edge = `${prefix}-edge`;
  await until(`the session router's pods ready in ${edge}`, 240, () => {
    const result = tryRun("kubectl", ["-n", edge, "get", "deploy", "router", "-o", "jsonpath={.status.readyReplicas}"]);
    return { ok: result.ok && result.output.trim() === "2", detail: result.output };
  });
  const ingress = JSON.parse(kubectl(["-n", edge, "get", "ingress", "router", "-o", "json"]));
  if (ingress.spec.rules?.[0]?.host !== `*.${BASE_DOMAIN}` || ingress.spec.tls?.length !== 1) {
    throw new Error(`the session hosts' Ingress is not one wildcard rule with one certificate: ${JSON.stringify(ingress.spec)}`);
  }
  const forwarding = spawn("kubectl", ["-n", "ingress-nginx", "port-forward", "svc/ingress-nginx-controller", "18444:443"], { stdio: "ignore" });
  try {
    await until("an unknown session host is answered by the session router", 180, () => {
      const result = tryRun("curl", ["-sS", "-k", "-m", "5", "-o", "-", "-w", "\n%{http_code}", "-H", `Host: k3x9q2nosess.${BASE_DOMAIN}`, "https://127.0.0.1:18444/"]);
      const lines = result.output.trim().split("\n");
      return { ok: lines.at(-1) === "404" && result.output.includes("host_unrouted"), detail: result.output };
    });
  } finally {
    forwarding.kill();
  }
}

// ---------------------------------------------------------------------------------------------
// Sessions: the control plane's `/runner/v1`, as a client signed in to its own accounts speaks it.

const base64url = (bytes) => Buffer.from(bytes).toString("base64url");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest();

/** One HTTP exchange, read whole. `connectTo` sends it to another place than the URL's host (a port-forward), the
 *  URL itself — the Host, the TLS server name, what a DPoP proof names — unchanged. */
function exchange(method, url, { headers = {}, body, connectTo, ca } = {}) {
  const target = new URL(url);
  const secure = target.protocol === "https:";
  const send = secure ? httpsRequest : httpRequest;
  const options = {
    method,
    host: connectTo?.host ?? target.hostname,
    port: connectTo?.port ?? (target.port || (secure ? 443 : 80)),
    path: `${target.pathname}${target.search}`,
    headers: { host: target.host, ...headers },
    // The routing layer's certificate is the e2e's own, self-signed, unless `ca` is the authority it must chain to.
    ...(secure ? { servername: target.hostname, rejectUnauthorized: ca !== undefined, ...(ca !== undefined ? { ca } : {}) } : {}),
    timeout: 30_000,
  };
  return new Promise((resolve, reject) => {
    const sent = send(options, (answer) => {
      const chunks = [];
      answer.on("data", (chunk) => chunks.push(chunk));
      answer.on("end", () => resolve({ status: answer.statusCode, headers: answer.headers, text: Buffer.concat(chunks).toString("utf8") }));
      answer.on("error", reject);
    });
    sent.on("timeout", () => sent.destroy(new Error(`${method} ${url}: no answer within 30 s`)));
    sent.on("error", reject);
    if (body !== undefined) sent.write(body);
    sent.end();
  });
}

function jsonOf(answer) {
  try {
    return JSON.parse(answer.text);
  } catch {
    return undefined;
  }
}

/**
 * A client of the control plane's runner protocol (`packages/runner-protocol/README.md`): signed in as the
 * control plane's owner at its own sign-in page with a sign-in code, its tokens bound to an ES256 key of its own
 * (RFC 9449), one access token per audience — the control plane, and each session origin.
 */
class RunnerClient {
  /** `origin`: the page the client plays, whose Origin its token requests carry and whose callback it signs in to. */
  constructor(address, { origin } = {}) {
    this.address = address;
    this.origin = origin;
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.key = privateKey;
    const { kty, crv, x, y } = publicKey.export({ format: "jwk" });
    this.jwk = { kty, crv, x, y };
    // The last DPoP nonce each origin gave, and the access token held for each audience.
    this.nonces = new Map();
    this.tokens = new Map();
    this.allowedOrigin = undefined;
  }

  proof(method, url, accessToken) {
    const target = new URL(url);
    const claims = { htm: method, htu: `${target.origin}${target.pathname}`, iat: Math.floor(Date.now() / 1000), jti: base64url(randomBytes(16)) };
    if (accessToken) claims.ath = base64url(sha256(accessToken));
    const nonce = this.nonces.get(target.origin);
    if (nonce) claims.nonce = nonce;
    const signed = `${base64url(JSON.stringify({ typ: "dpop+jwt", alg: "ES256", jwk: this.jwk }))}.${base64url(JSON.stringify(claims))}`;
    const signature = signBytes("sha256", Buffer.from(signed), { key: this.key, dsaEncoding: "ieee-p1363" });
    return `${signed}.${base64url(signature)}`;
  }

  noted(url, answer) {
    const nonce = answer.headers["dpop-nonce"];
    if (typeof nonce === "string") this.nonces.set(new URL(url).origin, nonce);
  }

  /** One token request as a page of `origin` (this client's where left out) sends it, whatever the answer. */
  async rawToken(fields, origin = this.origin) {
    const url = `${this.address}/oauth/token`;
    const answer = await exchange("POST", url, {
      headers: { "content-type": "application/x-www-form-urlencoded", dpop: this.proof("POST", url), ...(origin ? { origin } : {}) },
      body: new URLSearchParams(fields).toString(),
    });
    this.noted(url, answer);
    return answer;
  }

  /** A token request, sent again once with the nonce its refusal gives. */
  async token(fields, origin = this.origin) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const answer = await this.rawToken(fields, origin);
      const said = jsonOf(answer);
      if (said?.error === "use_dpop_nonce" && attempt === 0) continue;
      if (answer.status !== 200 || said?.token_type !== "DPoP") throw new Error(`the token endpoint answered ${answer.status}: ${answer.text}`);
      this.allowedOrigin = answer.headers["access-control-allow-origin"];
      return said;
    }
    throw new Error("the token endpoint refused the nonce it gave");
  }

  /** The authorization request of Studio's client (PKCE), redirecting to `redirect`: its request id and verifier. */
  async authorize(redirect) {
    const verifier = base64url(randomBytes(32));
    const authorize = new URLSearchParams({
      response_type: "code", client_id: "studio", redirect_uri: redirect, state: "e2e",
      code_challenge: base64url(sha256(verifier)), code_challenge_method: "S256",
    });
    const begun = await exchange("GET", `${this.address}/oauth/authorize?${authorize}`);
    if (begun.status !== 303) throw new Error(`the authorization request was answered ${begun.status}: ${begun.text}`);
    const request = new URL(begun.headers.location, this.address).searchParams.get("request");
    return { request, verifier, redirect };
  }

  /** A sign-in code redeemed at the sign-in page for the authorization request `begun`: the page's answer. */
  redeem(begun, code) {
    return exchange("POST", `${this.address}/sign-in`, {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ request: begun.request, code }).toString(),
    });
  }

  /**
   * Signs in at the sign-in page with `code` (`telo-control-plane sign-in`), as a page does: authorization code and
   * PKCE, redirected to `redirect` (this client's origin's callback, else the control plane's own Studio's).
   */
  async signIn(code, redirect = `${this.origin ?? this.address}/studio/callback`) {
    const begun = await this.authorize(redirect);
    const page = await this.redeem(begun, code);
    if (page.status !== 303) throw new Error(`the sign-in page answered ${page.status}: ${page.text}`);
    if (!page.headers.location.startsWith(redirect)) throw new Error(`the sign-in page redirected to ${page.headers.location}, not to ${redirect}`);
    const granted = new URL(page.headers.location).searchParams.get("code");
    if (!granted) throw new Error(`the sign-in page sent no code: ${page.headers.location}`);
    const issued = await this.token({ grant_type: "authorization_code", client_id: "studio", code: granted, redirect_uri: redirect, code_verifier: begun.verifier, resource: this.address });
    this.refresh = issued.refresh_token;
    this.tokens.set(this.address, { token: issued.access_token, until: Date.now() + (issued.expires_in - 60) * 1000 });
  }

  /** An access token whose audience is `resource`: the control plane, or a session origin its owner holds. */
  async accessFor(resource) {
    const held = this.tokens.get(resource);
    if (held && held.until > Date.now()) return held.token;
    const issued = await this.token({ grant_type: "refresh_token", client_id: "studio", refresh_token: this.refresh, resource });
    this.tokens.set(resource, { token: issued.access_token, until: Date.now() + (issued.expires_in - 60) * 1000 });
    return issued.access_token;
  }

  /** A request with the access token for `resource` and its proof, sent again once with the nonce a refusal gives. */
  async call(method, url, { resource = this.address, body, connectTo } = {}) {
    const token = await this.accessFor(resource);
    let answer;
    for (let attempt = 0; attempt < 2; attempt++) {
      const headers = { authorization: `DPoP ${token}`, dpop: this.proof(method, url, token) };
      if (body !== undefined) headers["content-type"] = "application/json";
      answer = await exchange(method, url, { headers, body: body === undefined ? undefined : JSON.stringify(body), connectTo });
      const retry = answer.status === 401 && typeof answer.headers["dpop-nonce"] === "string";
      this.noted(url, answer);
      if (!retry) break;
    }
    return { ...answer, json: jsonOf(answer) };
  }

  runner(method, path, body) {
    return this.call(method, `${this.address}/runner/v1${path}`, { body });
  }

  /** Reads a session's events from the start until `done(state)` holds, `state` folded from them; within `seconds`. */
  async watch(sessionId, what, seconds, done) {
    const url = `${this.address}/runner/v1/sessions/${sessionId}/events`;
    const deadline = Date.now() + seconds * 1000;
    let last = "no event";
    while (Date.now() < deadline) {
      const token = await this.accessFor(this.address);
      const state = { apps: {}, endpoints: [] };
      const outcome = await new Promise((resolve) => {
        const target = new URL(url);
        const headers = { accept: "text/event-stream", authorization: `DPoP ${token}`, dpop: this.proof("GET", url, token) };
        const secure = target.protocol === "https:";
        // codeql[js/disabling-certificate-validation] the e2e's routing layer serves the run's own self-signed certificate, inside the CI cluster.
        const sent = (secure ? httpsRequest : httpRequest)({ method: "GET", host: target.hostname, port: target.port || (secure ? 443 : 80), path: target.pathname, headers, ...(secure ? { servername: target.hostname, rejectUnauthorized: false } : {}) }, (answer) => {
          this.noted(url, answer);
          if (answer.statusCode !== 200) {
            answer.resume();
            resolve({ refused: answer.statusCode });
            return;
          }
          let held = "";
          answer.setEncoding("utf8");
          answer.on("data", (chunk) => {
            held += chunk;
            let end;
            while ((end = held.indexOf("\n\n")) >= 0) {
              const message = held.slice(0, end);
              held = held.slice(end + 2);
              const data = message.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
              if (!data) continue;
              last = data;
              const event = JSON.parse(data);
              if (event.type === "status") {
                state.status = event.status;
                if (event.status.kind === "running" && event.status.endpoints) state.endpoints = [...event.status.endpoints];
              }
              if (event.type === "app") state.apps[event.app] = event;
              if (event.type === "endpoints") state.endpoints = [...state.endpoints, ...(event.added ?? [])];
              if (done(state)) {
                sent.destroy();
                resolve({ state });
                return;
              }
            }
          });
          answer.on("end", () => resolve({}));
          answer.on("error", () => resolve({}));
        });
        sent.setTimeout(Math.max(1000, deadline - Date.now()), () => sent.destroy());
        sent.on("error", () => resolve({}));
        sent.end();
      });
      if (outcome.state) return outcome.state;
      // 401 is a nonce to send next time; any other refusal is the answer.
      if (outcome.refused && outcome.refused !== 401) throw new Error(`the events of session ${sessionId} were refused: ${outcome.refused}`);
      await sleep(3000);
    }
    throw new Error(`${what}: not within ${seconds} s; the last event: ${last}`);
  }
}

/** The import line of the newest published version of `repository` this runtime accepts, pinned, and its module document (the first).
 *  The selection is `telo upgrade`'s over this tree's CLI: a pin no registry holds is moved to the newest version the runtime
 *  accepts, which a release published ahead of this tree's record is not. */
function published(repository) {
  const probe = join(work, `select-${repository.split("/").pop()}.yaml`);
  writeFileSync(probe, `kind: Telo.Application\nmetadata: { name: Select, version: 1.0.0 }\nimports:\n  Module: ${repository}@0.0.0\ntargets: []\n`);
  const said = JSON.parse(teloCli(["upgrade", probe, "-o", "json"]));
  const held = said.heldBack.flatMap((entry) => entry.lines);
  const chosen = said.upgrades.find((entry) => entry.packagePath === repository);
  if (!chosen) throw new Error(`no published version of ${repository} is accepted by ${thisTelo()}${held.length ? `:\n  ${held.join("\n  ")}` : said.errorCount ? " (the registry could not be read)" : " (none is published)"}`);
  console.log(`${repository}: reading ${chosen.to}${held.length ? `; ${held.join(" ")}` : ""}`);
  const source = parse(readFileSync(probe, "utf8")).imports.Module;
  const manifest = JSON.parse(teloCli(["module", "manifest", `${repository}@${chosen.to}`, "--json"])).manifest;
  return { source, manifest: parseAllDocuments(manifest)[0].toJS() };
}

/** An application of a session: a page at its port, and, `withContainer`, one container through the session's
 *  container engine, which only a target giving sessions containers serves. */
function sessionApplication(withContainer) {
  const http = `  Http: ${published("oci://ghcr.io/telorun/http-server").source}`;
  let imports = http;
  let container = "";
  if (withContainer) {
    const docker = published("oci://ghcr.io/telorun/docker");
    // The container module the docker module was published with, so the closure holds one of it.
    const imported = docker.manifest.imports.Container;
    imports += `\n  Docker: ${docker.source}\n  Container: ${typeof imported === "string" ? imported : imported.source}`;
    container = `variables:
  engineUrl: { env: TELO_HOST_CONTAINER_ENGINE_URL, type: string }
secrets:
  engineToken: { env: TELO_HOST_CONTAINER_ENGINE_TOKEN, type: string }
`;
  }
  const box = withContainer
    ? `---
kind: Container.Instance
metadata: { name: box }
engine: { kind: Docker.Engine, endpoint: !cel "variables.engineUrl", token: !cel "secrets.engineToken" }
image: busybox:1.37
user: "1000:1000"
command: [sleep, "3600"]
lifetime: 1h
`
    : "";
  return `kind: Telo.Application
metadata: { name: SessionProbe, version: 1.0.0 }
imports:
${imports}
${container}ports: { http: { env: PORT, protocol: http, default: 8080 } }
targets:
  - !ref server
${box}---
kind: Telo.Value
metadata: { name: answer }
value: { answer: session-probe }
---
kind: Http.Api
metadata: { name: api }
routes:
  - request: { path: /probe, method: GET }
    handler: !ref answer
    returns:
      - status: 200
        content:
          application/json:
            schema: { type: object, properties: { answer: { type: string } }, required: [answer] }
            body: { answer: !cel "result.answer" }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /, mount: !ref api }
`;
}

/** Where the routing layer answers HTTPS here: a port-forward to its data plane's port 443. */
function forwardRoutingLayer(route, port) {
  const target = route === "gateway"
    ? ["-n", ENVOY_GATEWAY.namespace, "port-forward", `svc/${kubectl(["-n", ENVOY_GATEWAY.namespace, "get", "svc", "-l", "gateway.envoyproxy.io/owning-gateway-name=public", "-o", "jsonpath={.items[0].metadata.name}"])}`, `${port}:443`]
    : ["-n", "ingress-nginx", "port-forward", "svc/ingress-nginx-controller", `${port}:443`];
  return spawn("kubectl", target, { stdio: "ignore" });
}

/**
 * An editor session runs on the cluster and is reached over its routing layer alone: made through the control
 * plane's `/runner/v1`, its application written to its workspace at its `sessionUrl`, run, answering at its port
 * host, and starting one container through `TELO_HOST_CONTAINER_ENGINE_URL` — a pod of the session's namespace.
 */
async function checkSessions({ name, plane, target, prefix, route, maxSessions = 2, mode = "full", client: given, during }) {
  teloCli(["deploy", "targets", "update", target, "--max-sessions", String(maxSessions)]);
  const application = sessionApplication(mode === "full");
  let client = given;
  if (!client) {
    client = new RunnerClient(plane.address);
    await client.signIn(signInCode(plane));
  }
  const created = await until("the control plane places a session on the cluster", 180, async () => {
    const answer = await client.runner("POST", "/sessions", {
      workspace: `e2e-${name}`,
      // This tree's telo, as a deployment names it: the runtime image here holds it alone.
      apps: [{ name: "probe", entryRelativePath: "telo.yaml", telo: thisTelo(), ports: [{ port: 8080, env: "PORT", protocol: "http", transport: "tcp", exposure: "network" }] }],
    });
    // A target whose capability `sessions` its agent has not reported yet is skipped: asked again.
    return { ok: answer.status === 201, answer, detail: `${answer.status} ${answer.text}` };
  });
  const sessionId = created.answer.json.sessionId;
  const space = `${prefix}-session-${sessionId}`;
  const forwardPort = 18446;
  const forwarding = forwardRoutingLayer(route, forwardPort);
  const connectTo = { host: "127.0.0.1", port: forwardPort };
  try {
    const started = await client.watch(sessionId, `session ${sessionId} running with app probe ready`, 600, (state) =>
      state.status?.kind === "running" && Boolean(state.status.sessionUrl) && state.apps.probe?.state === "ready");
    const sessionUrl = started.status.sessionUrl;
    if (new URL(sessionUrl).host !== `${sessionId}.${BASE_DOMAIN}`) throw new Error(`the session is not at its host below the base domain: ${sessionUrl}`);
    if (mode === "running") {
      console.log(`session ${sessionId}: running at ${sessionUrl}`);
      return;
    }
    // The session origin, through the routing layer, the session router and the front: the workspace written there.
    await until(`${sessionUrl} takes the application`, 240, async () => {
      const written = await client
        .call("POST", `${sessionUrl}/v1/sessions/${sessionId}/workspace`, { resource: sessionUrl, body: { write: [{ path: "telo.yaml", content: application }] }, connectTo })
        .catch((error) => ({ status: 0, text: error.message }));
      return { ok: written.status === 200, detail: `${written.status} ${written.text}` };
    });
    const ran = await client.runner("POST", `/sessions/${sessionId}/apps/probe/run`, { env: {}, io: "streams" });
    if (ran.status !== 202) throw new Error(`the run of app probe was refused: ${ran.status} ${ran.text}`);
    const running = await client.watch(sessionId, "app probe running with its port's endpoint", 600, (state) =>
      state.apps.probe?.state === "running" && state.endpoints.some((endpoint) => endpoint.port === 8080 && endpoint.url));
    const endpoint = running.endpoints.find((endpoint) => endpoint.port === 8080 && endpoint.url);
    // Its port host, through the routing layer and the session router to the app's slot.
    await until(`${endpoint.url} answers through ${route}`, 240, async () => {
      const answer = await exchange("GET", `${endpoint.url}/probe`, { connectTo }).catch((error) => ({ status: 0, text: error.message }));
      return { ok: answer.status === 200 && answer.text.includes("session-probe"), detail: `${answer.status} ${answer.text}` };
    });
    await during?.({ client, sessionId, sessionUrl, endpoint, connectTo });
    if (mode === "full") {
      // The container the app started through the session's engine: a pod of the session's own namespace.
      await until(`the session's container runs in ${space}`, 300, () => {
        const phases = tryRun("kubectl", ["-n", space, "get", "pods", "-l", "deploy.telo.run/role=session-container", "-o", "jsonpath={.items[*].status.phase}"]).output;
        return { ok: phases.split(/\s+/).includes("Running"), detail: phases || "no container pod" };
      });
    }
    console.log(`session ${sessionId}: its origin and its port host answer through ${route}${mode === "full" ? ", and its app ran a container" : ""}`);
  } finally {
    forwarding.kill();
    const deleted = await client.runner("DELETE", `/sessions/${sessionId}`).catch((error) => ({ status: 0, text: error.message }));
    if (deleted.status !== 204) console.log(`the session ${sessionId} was not deleted: ${deleted.status} ${deleted.text}`);
  }
  await until(`${space} is removed with its session`, 240, () => ({ ok: !tryRun("kubectl", ["get", "namespace", space]).ok }));
}

/** `helm uninstall` leaves applications able to restart, and installing again is the same target. */
async function checkUninstallKeepsApps(configuration, target, prefix, env) {
  const { release } = configuration;
  const before = await targetId(target);
  run("helm", ["uninstall", release, "--namespace", release, "--wait", "--timeout", "3m"], { stdio: ["pipe", "inherit", "inherit"] });
  const space = releaseNamespaces(prefix)[0];
  kubectl(["-n", space, "delete", "pod", "--all", "--wait=false"]);
  await until(`the application restarts in ${space} with no agent`, 240, () => ({ ok: tryRun("kubectl", ["-n", space, "wait", "--for=condition=available", "deploy", "--all", "--timeout=5s"]).ok }));
  if (configuration.values(env).enrollment.token === undefined) kubectl(["-n", release, "get", "secret", env.enrollmentSecret]);
  run("helm", ["install", release, CHART, "-f", join(work, `${configuration.name}.json`), "--namespace", release, "--wait", "--timeout", "5m"], { stdio: ["pipe", "inherit", "inherit"] });
  await checkTarget(target, "pass");
  const after = await targetId(target);
  if (before !== after) throw new Error(`installing again made another target: ${before}, then ${after}`);
  console.log("helm uninstall left the application running, and installing again is the same target");
}

/** A request to a registry the run's own authority vouches for, read at `origin` whatever the name its images carry. */
function authorityRequest(ca) {
  return (url, init) =>
    new Promise((resolve, reject) => {
      const headers = Object.fromEntries(new Headers(init.headers ?? {}));
      const request = httpsRequest(new URL(url), { method: init.method ?? "GET", headers, ca }, (reply) => {
        const said = new Headers();
        for (const [name, value] of Object.entries(reply.headers)) said.set(name, Array.isArray(value) ? value.join(", ") : String(value));
        const bodyless = init.method === "HEAD" || reply.statusCode === 204 || reply.statusCode === 304;
        resolve(new Response(bodyless ? null : Readable.toWeb(reply), { status: reply.statusCode, headers: said }));
      });
      request.on("error", reject);
      request.end(init.body);
    });
}

/** The test trust: seeds anyone can derive, which the images built with `test-roots` embed (`packages/release-signature/README.md`). */
const testSeed = (label) => createHash("sha256").update(`telo-release-signature-test/${label}`).digest().toString("base64url");

/**
 * The control plane's releases `versions` (each `{ version, agent }`, `agent` a reference in the registry the nodes
 * pull from), signed by the test release key and brought in by the operator's air-gapped way: one bundle each, piped
 * to `release import --bundle -` in the running control plane. The payload names the agent image by the digest its
 * registry serves, which is what the Kubernetes successor writes under the agent's own repository.
 */
async function importReleases(versions, images) {
  if (!images.registryOrigin || !images.runtimeCa) throw new Error("--registry-origin and --runtime-ca are needed to import the releases of the self-update");
  const toolbox = (file) => import(pathToFileURL(join(ROOT, file)).href);
  const [signature, signing, bundle, registry] = await Promise.all([
    toolbox("packages/release-signature/nodejs/dist/index.js"),
    toolbox("scripts/release-signing.mjs"),
    toolbox("scripts/release-bundle.mjs"),
    toolbox("scripts/release-registry.mjs"),
  ]);
  const trust = { keys: readFileSync(join(ROOT, "packages/release-signature/test-release-keys.dsse.json"), "utf8"), roots: JSON.parse(readFileSync(join(ROOT, "packages/release-signature/test-roots.json"), "utf8")).roots };
  const options = { endpoints: {}, request: authorityRequest(readFileSync(images.runtimeCa)), credentials: async () => null };
  for (const { version, agent } of versions) {
    const { registry: host, repository, tag } = registry.parseReference(agent);
    options.endpoints[host] = { origin: images.registryOrigin };
    const client = registry.registryClient(host, repository, options);
    const pulled = await client.pullManifestBytes(tag);
    const served = JSON.parse(Buffer.from(pulled.bytes).toString("utf8"));
    let image;
    if (Array.isArray(served.manifests)) {
      image = signing.imageEntry({ role: "deploy-agent", repository: `${host}/${repository}`, tag, bytes: pulled.bytes, mediaType: pulled.mediaType, libc: null });
    } else {
      // One platform's manifest, which is then the image's index too.
      const config = JSON.parse((await client.pullBlob(served.config.digest)).toString("utf8"));
      image = { role: "deploy-agent", repository: `${host}/${repository}`, tag, digest: pulled.digest, platforms: [{ os: config.os, arch: config.architecture, libc: null, digest: pulled.digest }] };
    }
    const payload = signing.releasePayload({
      product: "control-plane", version, publishedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      images: [image], files: [], generations: signing.agentGenerations(),
    });
    const directory = join(work, `release-${version}`);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "release.dsse.json"), signature.serializeEnvelope(signing.signPayload(payload, testSeed("release-key"), trust)));
    writeFileSync(join(directory, "release-keys.dsse.json"), trust.keys);
    const file = join(work, `release-${version}.tar`);
    await bundle.writeBundle({ out: file, platform: `linux/${image.platforms[0].arch}`, releases: [directory], options });
    const imported = tryRun("kubectl", ["-n", CONTROL_PLANE_NAMESPACE, "exec", "-i", `deploy/${CONTROL_PLANE_DEPLOYMENT}`, "-c", "control-plane", "--", "/telo-control-plane", "release", "import", "--bundle", "-"], { input: readFileSync(file), maxBuffer: 1 << 24 });
    if (!imported.ok) throw new Error(`the control plane refused release ${version}:\n${imported.output}`);
    console.log(`imported control-plane ${version}, its agent ${image.repository}@${image.digest}`);
  }
}

/** The control plane moves to the next release: the agent follows by moving its own Deployment, and an unpullable one is put back. */
async function checkSelfUpdate({ release }, images) {
  if (!images.nextControlPlane || !images.brokenControlPlane) throw new Error("--next-control-plane-image and --broken-control-plane-image are needed for the self-update");
  if (!images.nextAgent || !images.brokenAgent || !images.nextVersion || !images.brokenVersion) throw new Error("--next-agent-image, --broken-agent-image, --next-version and --broken-version are needed for the self-update");
  const annotation = (name) => kubectl(["-n", release, "get", "deploy", release, "-o", `jsonpath={.spec.template.metadata.annotations.deploy\\.telo\\.run/${name}}`]).trim();
  const moveControlPlane = (image) => {
    kubectl(["-n", CONTROL_PLANE_NAMESPACE, "set", "image", `deploy/${CONTROL_PLANE_DEPLOYMENT}`, `control-plane=${image}`]);
    kubectl(["-n", CONTROL_PLANE_NAMESPACE, "rollout", "status", `deploy/${CONTROL_PLANE_DEPLOYMENT}`, "--timeout=180s"], { stdio: ["pipe", "inherit", "inherit"] });
  };
  await importReleases([{ version: images.nextVersion, agent: images.nextAgent }, { version: images.brokenVersion, agent: images.brokenAgent }], images);
  const first = annotation("release");
  // Installed by tag, an unpullable release is put back by the digest the agent's pod runs: the confinement refuses
  // the tag, and only the put-back writes a digest under the first release.
  if (!annotation("image").endsWith(`:${images.agentTag}`)) throw new Error(`the agent is not installed by its tag: ${annotation("image")}`);
  moveControlPlane(images.brokenControlPlane);
  const digestOfFirst = new RegExp(`^${images.agentRepositoryRef}@sha256:[0-9a-f]{64}$`);
  await until("the agent installed by tag puts the unpullable release back, by digest", 600, () => ({
    ok: annotation("release") === first && digestOfFirst.test(annotation("image")),
    detail: `release ${annotation("release")}, image ${annotation("image")}`,
  }));
  kubectl(["-n", release, "rollout", "status", `deploy/${release}`, "--timeout=180s"], { stdio: ["pipe", "inherit", "inherit"] });
  moveControlPlane(images.nextControlPlane);
  await until("the agent moves its own Deployment to the next release", 420, () => ({ ok: annotation("release") !== first, detail: `still ${first}` }));
  if (!new RegExp(`^${images.agentRepositoryRef ?? ""}.*@sha256:[0-9a-f]{64}$`).test(annotation("image"))) throw new Error(`the agent's image is not a digest of its repository: ${annotation("image")}`);
  kubectl(["-n", release, "rollout", "status", `deploy/${release}`, "--timeout=180s"], { stdio: ["pipe", "inherit", "inherit"] });
  const updated = annotation("release");
  moveControlPlane(images.brokenControlPlane);
  const said = await until("the agent puts the unpullable release back, naming what the kubelet said", 600, () => {
    const logs = tryRun("kubectl", ["-n", release, "logs", `deploy/${release}`]).output;
    return { ok: /ImagePullBackOff|ErrImagePull|ErrImageNeverPull/.test(logs) && annotation("release") === updated, detail: `release ${annotation("release")}` };
  });
  void said;
  console.log("the agent updated itself, and put back what could not start");
}

/** A network that enforces nothing schedules nothing: a deploy fails and no application namespace holds a pod. */
async function checkNothingScheduled(configuration, target, prefix) {
  const project = `e2e-${configuration.name}`;
  const attempt = tryRun("timeout", ["120", "pnpm", "run", "--silent", "telo", ...planeArgs(["deploy", APP, "--create", "--project", project, "-s", "production", "--target", target, "--telo", thisTelo()])], { cwd: ROOT, env: cliEnvironment() });
  if (attempt.ok) throw new Error(`a deployment succeeded on a network that enforces no policy:\n${attempt.output}`);
  const pods = releaseNamespaces(prefix).flatMap((space) => kubectl(["-n", space, "get", "pods", "-o", "name"]).split("\n").filter(Boolean));
  if (pods.length > 0) throw new Error(`pods were scheduled on a network that enforces no policy: ${pods}`);
  console.log("nothing was scheduled");
}

// ---------------------------------------------------------------------------------------------
// The whole stack: a configuration of telo-control-plane, installed, signed in to and used the way an operator does.

async function installStack(configuration, images) {
  const env = installEnvironment(images);
  const plane = planeOf(configuration, env);
  ensureShape(configuration.shape);
  await requireResolvable([plane.host, ...(plane.studioHost ? [plane.studioHost] : [])]);
  ensure("namespace", configuration.release);
  renderConfiguration(configuration, env);
  configuration.prepare?.();
  currentPlane = plane;
  try {
    installRelease(configuration, plane, images);
    pointFront(frontOfRoute(configuration.expect.route));
    await verifyStack(configuration, plane, images);
  } catch (error) {
    showCluster(configuration);
    throw error;
  }
  console.log(`${configuration.name}: verified`);
}

const readyReplicas = (plane) => Number(tryRun("kubectl", ["-n", plane.namespace, "get", "deploy", plane.deployment, "-o", "jsonpath={.status.readyReplicas}"]).output.trim() || 0);

async function untilServed(plane, route) {
  await until(`${plane.address} answers through ${route}`, 240, async () => {
    const answer = await exchange("GET", `${plane.address}/healthz`).catch((error) => ({ status: 0, text: `${error.code ?? error.message} (does port 443 lead to ${FRONT_PORT}? see the header)` }));
    return { ok: answer.status === 200, detail: `${answer.status} ${answer.text}` };
  });
}

async function verifyStack(configuration, plane, images) {
  const { stack, route } = configuration.expect;
  await untilServed(plane, route);
  if (stack === "sqlite") await verifySqlite(configuration, plane, images);
  else if (stack === "postgres") await verifyPostgres(configuration, plane);
  else if (stack === "no-studio") await verifyNoStudio(configuration, plane);
  else throw new Error(`no checks for the stack ${stack}`);
}

/** Signs in at the sign-in page with the code the chart's NOTES give, as the owner; and signs the machine's CLI in too. */
async function signInOwner(plane, { origin } = {}) {
  const client = new RunnerClient(plane.address, { origin });
  const code = signInFromNotes(plane);
  await client.signIn(code);
  teloCli(["auth", "login", signInCode(plane)]);
  return { client, code };
}

/**
 * Signs the machine's CLI in to the control plane's account (`telo auth login <address>`, its `oauth` way), which a
 * share needs: a sign-in code alone gives a deploy token, which holds no account. `$BROWSER` is a stand-in that
 * redeems a sign-in code at the sign-in page the authorization request leads to and follows it to the CLI's callback.
 */
function signInCliAccount(plane) {
  const browser = join(work, "sign-in-browser.mjs");
  const log = join(work, "sign-in-browser.log");
  writeFileSync(browser, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { request as http } from "node:http";
import { request as https } from "node:https";
const send = (method, url, body) => new Promise((resolve, reject) => {
  const target = new URL(url);
  const sent = (target.protocol === "https:" ? https : http)(target, { method, rejectUnauthorized: false, headers: body ? { "content-type": "application/x-www-form-urlencoded" } : {} }, (answer) => {
    answer.resume();
    answer.on("end", () => resolve(answer));
  });
  sent.on("error", reject);
  if (body) sent.write(body);
  sent.end();
});
try {
  const authorize = process.argv[2];
  const begun = await send("GET", authorize);
  const page = new URL(begun.headers.location ?? "", authorize);
  const request = page.searchParams.get("request");
  if (begun.statusCode !== 303 || !request) throw new Error("the authorization request was answered " + begun.statusCode + " " + (begun.headers.location ?? ""));
  const signedIn = await send("POST", new URL("/sign-in", page), new URLSearchParams({ request, code: process.env.E2E_SIGN_IN_CODE }).toString());
  if (signedIn.statusCode !== 303) throw new Error("the sign-in page answered " + signedIn.statusCode);
  await send("GET", new URL(signedIn.headers.location, page));
} catch (error) {
  appendFileSync(${JSON.stringify(log)}, String(error && error.stack || error) + "\\n");
  process.exit(1);
}
`, { mode: 0o755 });
  try {
    teloCli(["auth", "login", plane.address], { env: { ...cliEnvironment(), BROWSER: browser, E2E_SIGN_IN_CODE: signInCode(plane) } });
  } catch (error) {
    let said = "";
    try { said = readFileSync(log, "utf8"); } catch {}
    throw new Error(`telo auth login ${plane.address} did not sign in${said ? `; the stand-in browser said: ${said}` : ""}`, { cause: error });
  }
  console.log(`the CLI is signed in to ${plane.address}'s account`);
}

/** Makes `host` resolve to this machine as the header's hosts do, for a host known only once something is made. */
function resolveHere(host) {
  const named = readFileSync("/etc/hosts", "utf8").split("\n").some((line) => line.trim().split(/\s+/).slice(1).includes(host));
  if (!named) run("sudo", ["-n", "tee", "-a", "/etc/hosts"], { input: `127.0.0.1 ${host}\n`, stdio: ["pipe", "ignore", "inherit"] });
}

/** A sign-in code is good once: redeeming it again is refused, and sends no authorization code. */
async function checkCodeIsSingleUse(plane, client, code) {
  const begun = await client.authorize(`${client.origin ?? plane.address}/studio/callback`);
  const again = await client.redeem(begun, code);
  const location = again.headers.location ? new URL(again.headers.location, plane.address) : undefined;
  if (again.status < 400 || location?.searchParams.has("code")) throw new Error(`a sign-in code was redeemed twice: ${again.status} ${again.headers.location ?? again.text}`);
  console.log(`a sign-in code is single-use (the second redemption was answered ${again.status})`);
}

/** The target `local` is ready with no token handled by anyone: its agent works, and the Secret it was enrolled by is empty. */
async function checkLocalTarget(plane) {
  await checkTarget("local", "pass");
  await until(`Secret ${plane.release}-enrollment is empty once the agent works`, 180, () => {
    const token = tryRun("kubectl", ["-n", plane.namespace, "get", "secret", `${plane.release}-enrollment`, "-o", "jsonpath={.data.token}"]);
    return { ok: token.ok && token.output.trim() === "", detail: token.ok ? "a token is still in it" : token.output };
  });
  console.log("the target local is ready, and its enrollment Secret is empty");
}

/** Studio, served at the address's own `/`: its index, and a config naming the control plane's address. */
async function checkStudioAt(host, plane) {
  const index = await exchange("GET", `https://${host}/`);
  if (index.status !== 200 || !/<!doctype html/i.test(index.text)) throw new Error(`Studio's index.html is not answered at https://${host}/: ${index.status} ${index.text.slice(0, 200)}`);
  const config = await exchange("GET", `https://${host}/config.json`);
  const named = jsonOf(config)?.controlPlaneUrl;
  if (config.status !== 200 || named?.replace(/\/$/, "") !== plane.address) throw new Error(`/config.json at ${host} does not name ${plane.address}: ${config.status} ${config.text}`);
}

/** A control plane that serves no Studio says how Studio desktop connects, and serves everything desktop needs. */
async function checkNoStudio(plane, ca) {
  for (const path of ["/", "/config.json"]) {
    const answer = await exchange("GET", `${plane.address}${path}`, { ca });
    if (answer.status !== 404 || !answer.text.includes("Add server")) throw new Error(`${path} is not a 404 saying how Studio desktop connects: ${answer.status} ${answer.text.slice(0, 300)}`);
  }
  for (const path of ["/.well-known/telo-deploy", "/.well-known/oauth-authorization-server"]) {
    const answer = await exchange("GET", `${plane.address}${path}`, { ca });
    if (answer.status !== 200) throw new Error(`${path} is answered ${answer.status}`);
  }
}

/** Discovery names the control plane as the chart's `name` set it. */
async function checkDiscoveryName(plane, name) {
  const answer = await exchange("GET", `${plane.address}/.well-known/telo-deploy`);
  if (answer.status !== 200 || jsonOf(answer)?.name !== name) throw new Error(`discovery names the control plane ${jsonOf(answer)?.name}, not ${name}: ${answer.status}`);
  console.log(`discovery names the control plane ${name}`);
}

/** A share relay is registered and serving: the control plane offers shares. */
async function checkSharesOffered(client, maxConnectedPerOwner) {
  const offered = await until("a share relay is registered: the control plane offers shares", 240, async () => {
    const answer = await client.runner("GET", "/capabilities");
    return { ok: answer.status === 200 && Boolean(answer.json?.features?.shares), shares: answer.json?.features?.shares, detail: `${answer.status} ${answer.text}` };
  });
  if (maxConnectedPerOwner !== undefined && offered.shares.maxConnectedPerOwner !== maxConnectedPerOwner) throw new Error(`shares.maxConnectedPerOwner reached the control plane as ${offered.shares.maxConnectedPerOwner}, not ${maxConnectedPerOwner}`);
  console.log("a share relay is registered");
}

function podsOf(plane) {
  return kubectl(["-n", plane.namespace, "get", "pods", "-l", "app.kubernetes.io/name=telo-control-plane", "-o", "jsonpath={range .items[*]}{.metadata.name} {.status.podIP}{\"\\n\"}{end}"]).split("\n").filter(Boolean).map((line) => line.split(" "));
}

/** The control plane's pod answers application pods nothing: not on 8080 (the agent's and the routing layer's), not on 8095 (the session routers'). */
async function checkControlPlaneUnreachable(plane, prefix) {
  const [[, podIp]] = podsOf(plane);
  const serviceIp = kubectl(["-n", plane.namespace, "get", "service", plane.deployment, "-o", "jsonpath={.spec.clusterIP}"]).trim();
  await checkUnreachable(prefix, "the control plane's pod", [`${podIp}:8080`, `${podIp}:8095`, `${serviceIp}:80`, `${serviceIp}:8080`]);
}

async function verifySqlite(configuration, plane, images) {
  const prefix = "telo";
  const { client, code } = await signInOwner(plane);
  await checkCodeIsSingleUse(plane, client, code);
  await checkStudioAt(plane.host, plane);
  await checkLocalTarget(plane);
  checkRights(plane.release, prefix);
  const app = await deployApp(configuration, "local", prefix);
  await checkControlPlaneUnreachable(plane, prefix);
  await checkRelayUnreachable(prefix, plane.release);
  await checkRelaySlices(plane.release);
  await checkAnswers(app, "ingress");
  await checkSessionHosts(prefix);
  await checkSharesOffered(client, 3);
  await checkDiscoveryName(plane, configuration.values(renderEnv).name);
  if (options.ipv6) await checkIpv6Relay(plane, client);
  await checkSessions({ name: configuration.name, plane, target: "local", prefix, route: "ingress", maxSessions: 1, mode: "running", client });
  await checkStackReinstall(configuration, plane, images, app);
  await checkStackUpgrade(configuration, plane, images, app);
}

/** `helm uninstall` leaves the applications and the state, and installing again brings back the same control plane and target. */
async function checkStackReinstall(configuration, plane, images, app) {
  const before = await targetId("local");
  run("helm", ["uninstall", plane.release, "--namespace", plane.namespace, "--wait", "--timeout", "3m"], { stdio: ["pipe", "inherit", "inherit"] });
  kubectl(["-n", app.namespace, "delete", "pod", "--all", "--wait=false"]);
  await until(`the application restarts in ${app.namespace} with no control plane and no agent`, 240, () => ({ ok: tryRun("kubectl", ["-n", app.namespace, "wait", "--for=condition=available", "deploy", "--all", "--timeout=5s"]).ok }));
  kubectl(["-n", plane.namespace, "get", "pvc", `${plane.deployment}-state`]);
  installRelease(configuration, plane, images);
  await untilServed(plane, configuration.expect.route);
  await checkTarget("local", "pass");
  const after = await targetId("local");
  if (before !== after) throw new Error(`installing again made another target: ${before}, then ${after}`);
  await checkAnswers(app, configuration.expect.route);
  console.log("helm uninstall left the application running, and installing again restored the control plane and its target");
}

/** `helm upgrade` moves the control plane and its agent to the next release together. */
async function checkStackUpgrade(configuration, plane, images, app) {
  if (!images.nextControlPlane || !images.nextAgent) throw new Error("--next-control-plane-image and --next-agent-image are needed for the upgrade");
  const tagOf = (reference) => reference.split(/:(?=[^/]*$)/)[1];
  run("helm", ["upgrade", plane.release, CONTROL_PLANE_CHART, "-f", join(work, `${configuration.name}.json`), "--set", `image.tag=${tagOf(images.nextControlPlane)}`, "--set", `agent.image.tag=${tagOf(images.nextAgent)}`, "--namespace", plane.namespace, "--wait", "--timeout", "8m"], { stdio: ["pipe", "inherit", "inherit"] });
  keepRuntimeImage(plane, images);
  const imageOf = (deployment) => kubectl(["-n", plane.namespace, "get", "deploy", deployment, "-o", "jsonpath={.spec.template.spec.containers[0].image}"]).trim();
  if (!imageOf(plane.deployment).endsWith(`:${tagOf(images.nextControlPlane)}`)) throw new Error(`the control plane was not moved: ${imageOf(plane.deployment)}`);
  await until("the agent follows its control plane to the next release", 300, () => ({ ok: imageOf(plane.release).includes(`:${tagOf(images.nextAgent)}`) || imageOf(plane.release).includes("@sha256:"), detail: imageOf(plane.release) }));
  kubectl(["-n", plane.namespace, "rollout", "status", `deploy/${plane.release}`, "--timeout=240s"], { stdio: ["pipe", "inherit", "inherit"] });
  await untilServed(plane, configuration.expect.route);
  await checkTarget("local", "pass");
  await checkAnswers(app, configuration.expect.route);
  console.log("helm upgrade moved the control plane and its agent to the next release");
}

/**
 * On an IPv6-only cluster the share relay listens at the pod's IPv6 address and registers it; a run shared with
 * `telo run --share` is answered to a visitor through the session router and the relay, and the router's Service answers a session host.
 */
async function checkIpv6Relay(plane, client) {
  const [[pod, podIp]] = podsOf(plane);
  if (!podIp.includes(":")) throw new Error(`the control plane's pod has no IPv6 address (${podIp}): is this cluster IPv6-only?`);
  const relay = kubectl(["-n", plane.namespace, "get", "pod", pod, "-o", "jsonpath={.status.containerStatuses[?(@.name==\"relay\")].ready}"]).trim();
  if (relay !== "true") throw new Error(`the relay container of ${pod} is not ready: ${relay}`);
  signInCliAccount(plane);
  const sharing = spawn("pnpm", ["run", "--silent", "telo", "run", "--share=e2e-ipv6", "--share-control-plane", plane.address, join(APP, "telo.yaml")], { cwd: ROOT, env: cliEnvironment(), stdio: ["ignore", "inherit", "inherit"] });
  const forwarding = forwardRoutingLayer("ingress", 18447);
  try {
    const shared = await until("the share of the run is listed", 180, async () => {
      const answer = await client.runner("GET", "/shares");
      const id = JSON.stringify(answer.json ?? null).match(/"(?:id|shareId)"\s*:\s*"([a-z0-9]{12})"/)?.[1];
      return { ok: answer.status === 200 && Boolean(id), id, detail: `${answer.status} ${answer.text}` };
    });
    // The CLI's tunnel dials the share's own host, which exists only now.
    resolveHere(`${shared.id}.${BASE_DOMAIN}`);
    await until(`a visitor reaches the shared app through the router and the relay at [${podIp}]:8095`, 240, async () => {
      const answer = await exchange("GET", `https://8080-${shared.id}.${BASE_DOMAIN}/probe`, { connectTo: { host: "127.0.0.1", port: 18447 } }).catch((error) => ({ status: 0, text: error.message }));
      return { ok: answer.status === 200 && answer.text.includes("probe"), detail: `${answer.status} ${answer.text}` };
    });
  } finally {
    sharing.kill();
    forwarding.kill();
  }
  console.log(`the relay of ${pod} serves at [${podIp}]:8095, and a visitor reached a shared run through it`);
}

async function verifyPostgres(configuration, plane) {
  const prefix = "telo";
  const studio = `https://${plane.studioHost}`;
  await until("both replicas of the control plane are ready", 240, () => ({ ok: readyReplicas(plane) === 2, detail: `${readyReplicas(plane)} ready` }));
  if (tryRun("kubectl", ["-n", plane.namespace, "get", "pvc", `${plane.deployment}-state`]).ok) throw new Error("a state claim was made for a control plane on PostgreSQL and S3");
  await checkStudioAt(plane.studioHost, plane);
  const moved = await exchange("GET", `${plane.address}/`);
  if (moved.status !== 302 || moved.headers.location !== `${studio}/`) throw new Error(`/ at the control plane's host is not redirected to Studio: ${moved.status} ${moved.headers.location}`);
  const { client } = await signInOwner(plane, { origin: studio });
  if (client.allowedOrigin !== studio) throw new Error(`the token endpoint answered Studio's origin with allow-origin ${client.allowedOrigin}`);
  const origins = kubectl(["-n", plane.namespace, "exec", `deploy/${plane.deployment}`, "-c", "control-plane", "--", "/telo-control-plane", "origins", "list"]);
  if (!origins.includes(studio) || !origins.includes("(this control plane's Studio)")) throw new Error(`origins list does not show Studio as this control plane's own:\n${origins}`);
  await checkLocalTarget(plane);
  await checkSharesOffered(client);
  await checkSessions({
    name: configuration.name, plane, target: "local", prefix, route: "gateway", maxSessions: 1, mode: "app", client,
    during: (session) => checkReplicaKill(plane, studio, session),
  });
}

/** A session front admits Studio's origin and no other; and a replica killed mid-session loses nothing. */
async function checkReplicaKill(plane, studio, { client, sessionId, sessionUrl, endpoint, connectTo }) {
  const preflight = (origin) => exchange("OPTIONS", `${sessionUrl}/v1/sessions/${sessionId}/workspace`, {
    headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "authorization,content-type,dpop" },
    connectTo,
  });
  const admitted = await preflight(studio);
  if (admitted.headers["access-control-allow-origin"] !== studio) throw new Error(`the session front does not admit Studio's origin: ${admitted.status} ${JSON.stringify(admitted.headers)}`);
  const refused = await preflight("https://elsewhere.example");
  if (refused.headers["access-control-allow-origin"] !== undefined) throw new Error("the session front admits an origin nobody listed");
  const [[killed]] = podsOf(plane);
  kubectl(["-n", plane.namespace, "delete", "pod", killed, "--grace-period=0", "--force", "--wait=false"]);
  await until("the control plane is back at two replicas", 300, () => ({ ok: readyReplicas(plane) === 2 && !podsOf(plane).some(([name]) => name === killed), detail: `${readyReplicas(plane)} ready` }));
  await until("the session is running and its app answers after the replica was killed", 240, async () => {
    const listed = await client.runner("GET", "/sessions").catch((error) => ({ status: 0, text: error.message }));
    const entry = listed.json?.sessions?.find((candidate) => candidate.sessionId === sessionId);
    const state = typeof entry?.status === "string" ? entry.status : entry?.status?.kind;
    const answer = await exchange("GET", `${endpoint.url}/probe`, { connectTo }).catch((error) => ({ status: 0, text: error.message }));
    return { ok: state === "running" && answer.status === 200 && answer.text.includes("session-probe"), detail: `session ${state}; app ${answer.status} ${answer.text}` };
  });
  console.log(`a replica was killed mid-session (${killed}) and the session lost nothing`);
}

async function verifyNoStudio(configuration, plane) {
  const prefix = "telo";
  await checkNoStudio(plane);
  const { client } = await signInOwner(plane);
  // The sign-in page of a request, and a sign-in redirected to a loopback port, as Studio desktop does it.
  const loopback = "http://127.0.0.1:53682/callback";
  const begun = await client.authorize(loopback);
  const page = await exchange("GET", `${plane.address}/sign-in?request=${begun.request}`);
  if (page.status !== 200) throw new Error(`/sign-in?request=… is answered ${page.status}`);
  const desktop = new RunnerClient(plane.address);
  await desktop.signIn(signInFromNotes(plane), loopback);
  // Studio desktop's webview: a token request from its origin gets CORS; a page nobody admitted is refused.
  await desktop.token({ grant_type: "refresh_token", client_id: "studio", refresh_token: desktop.refresh, resource: plane.address }, "tauri://localhost");
  if (desktop.allowedOrigin !== "tauri://localhost") throw new Error(`a token request from tauri://localhost got allow-origin ${desktop.allowedOrigin}`);
  const refused = await desktop.rawToken({ grant_type: "refresh_token", client_id: "studio", refresh_token: desktop.refresh, resource: plane.address }, "https://elsewhere.example");
  if (refused.status !== 403 || !refused.text.includes("origin_not_allowed")) throw new Error(`a token request from an unlisted page was answered ${refused.status} ${refused.text}`);
  await checkLocalTarget(plane);
  await checkSessions({ name: configuration.name, plane, target: "local", prefix, route: "ingress", maxSessions: 1, mode: "running", client: desktop });
  console.log("Studio is off: everything Studio desktop needs is served");
}

function showCluster(configuration) {
  const release = configuration.release;
  for (const [command, args] of [
    ["helm", ["status", release, "-n", release]],
    ["kubectl", ["get", "pods,deployments,services,pvc,validatingadmissionpolicies", "-A", "-o", "wide"]],
    ["kubectl", ["-n", release, "describe", "pods"]],
    ["kubectl", ["get", "events", "-A", "--sort-by=.lastTimestamp"]],
    ["kubectl", ["-n", "local-path-storage", "logs", "deploy/local-path-provisioner", "--tail", "50"]],
    ["kubectl", ["-n", "kube-flannel", "logs", "ds/kube-flannel-ds", "--tail", "50"]],
    ["kubectl", ["-n", release, "logs", `deploy/${release}`, "--tail", "200"]],
    ["kubectl", ["-n", release, "logs", `deploy/${release}`, "--previous", "--tail", "200"]],
    ["kubectl", ["-n", CONTROL_PLANE_NAMESPACE, "logs", `deploy/${CONTROL_PLANE_DEPLOYMENT}`, "-c", "control-plane", "--tail", "100"]],
    ["kubectl", ["-n", "telo", "logs", "-l", "app.kubernetes.io/name=telo-control-plane", "--all-containers", "--prefix", "--max-log-requests", "12", "--tail", "100"]],
    // The local agent's token: when it was carried and how long it is, never its text.
    ["kubectl", ["-n", "telo", "get", "secret", "telo-enrollment", "-o", 'go-template={{.metadata.annotations}} token bytes: {{len (or .data.token "")}}{{"\\n"}}']],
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
  const labelled = kubectl(["get", "namespaces", "-l", "deploy.telo.run/machine", "-o", "name"]).split("\n").filter(Boolean);
  // The agent removes its own check namespaces, so one listed may be gone by now.
  if (labelled.length > 0) kubectl(["delete", ...labelled, "--ignore-not-found", "--wait", "--timeout=180s"], { stdio: ["pipe", "inherit", "inherit"] });
  const releases = [...new Set(configs.map((configuration) => configuration.release))];
  kubectl(["delete", "namespace", ...releases, "--ignore-not-found", "--wait", "--timeout=180s"], { stdio: ["pipe", "inherit", "inherit"] });
}

// ---------------------------------------------------------------------------------------------

const { positionals, values: options } = parseArgs({
  allowPositionals: true,
  options: {
    "agent-image": { type: "string", default: "telo-agent:e2e" },
    "control-plane-image": { type: "string" },
    "runtime-image": { type: "string" },
    "runtime-ca": { type: "string" },
    "next-control-plane-image": { type: "string" },
    "next-agent-image": { type: "string" },
    ipv6: { type: "boolean", default: false },
    "broken-control-plane-image": { type: "string" },
    "broken-agent-image": { type: "string" },
    "next-version": { type: "string" },
    "broken-version": { type: "string" },
    "registry-origin": { type: "string" },
    shape: { type: "string" },
    skip: { type: "string", multiple: true, default: [] },
  },
});
const [command, name] = positionals;
const all = configurations();
const [agentRepository, agentTag] = options["agent-image"].split(/:(?=[^/]*$)/);
const images = {
  agentRepository, agentTag, agentRepositoryRef: agentRepository.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  controlPlane: options["control-plane-image"], runtime: options["runtime-image"], runtimeCa: options["runtime-ca"],
  nextControlPlane: options["next-control-plane-image"], nextAgent: options["next-agent-image"], brokenControlPlane: options["broken-control-plane-image"],
  brokenAgent: options["broken-agent-image"], nextVersion: options["next-version"], brokenVersion: options["broken-version"], registryOrigin: options["registry-origin"],
};

if (command === "render") {
  checkCoverage(all);
  for (const configuration of all) {
    const objects = renderConfiguration(configuration);
    if (configuration.chart === "control-plane") assertControlPlaneRights(configuration, objects);
    if (configuration.values(renderEnv).agent?.enabled !== false) assertRights(configuration, objects);
    console.log(`${configuration.name}: renders strictly${configuration.renderOnly ? " (render only)" : ""}`);
  }
  refusesBadValues();
} else if (command === "install") {
  const configuration = all.find((candidate) => candidate.name === name);
  if (!configuration) throw new Error(`no configuration '${name}'; there are ${all.map((candidate) => candidate.name).join(", ")}`);
  await install(configuration, images);
} else if (command === "all") {
  if (!options.shape) throw new Error(`--shape is one of ${[...new Set(all.map((candidate) => candidate.shape))].join(", ")}`);
  // An IPv6-only cluster runs the configurations that name it; every other run is of the IPv4 cluster.
  const chosen = all.filter((candidate) => candidate.shape === options.shape && !options.skip.includes(candidate.name) && (!options.ipv6 || candidate.expect.ipv6));
  if (chosen.length === 0) throw new Error(`no configuration has the shape ${options.shape}`);
  for (const configuration of chosen) {
    await install(configuration, images);
    // A side-by-side pair stays until both are in.
    if (!chosen.some((other) => other.sideBySideWith === configuration.name)) uninstallAll(all.filter((candidate) => candidate.shape === options.shape));
  }
  uninstallAll(all.filter((candidate) => candidate.shape === options.shape));
} else if (command === "uninstall") {
  uninstallAll(all);
} else {
  throw new Error("usage: chart-e2e.mjs render | install <configuration> | all --shape <shape> [--skip <configuration>]... [--ipv6] | uninstall");
}
process.exit(0);
