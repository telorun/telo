import { describe, expect, it } from "vitest";

import type { PortMapping } from "@telorun/runner-core";

import type { K8sRunnerConfig } from "../../config.js";
import type { KubeClient } from "../client.js";
import { buildSessionIngress, createIngressRouter } from "./ingress-router.js";
import { endpointsFor } from "./session-endpoints.js";

const config = {
  sessionNamespace: "telo-sessions",
  sessionRouting: {
    mode: "ingress",
    baseDomain: "telo.run",
    ingressClassName: "nginx",
    routeReadyTimeoutMs: 60_000,
  },
  managedByLabel: "telo-k8s-runner",
} as K8sRunnerConfig;

const sessionId = "hzyayvabgyvz";
const ports: PortMapping[] = [
  { port: 8080, protocol: "http", transport: "tcp", exposure: "network" },
  { port: 9090, protocol: "http", transport: "tcp", exposure: "network" },
  { port: 5000, protocol: "dns", transport: "udp", exposure: "network" },
];

function withRouting(patch: Partial<K8sRunnerConfig["sessionRouting"]>): K8sRunnerConfig {
  return { ...config, sessionRouting: { ...config.sessionRouting, ...patch } } as K8sRunnerConfig;
}

describe("endpointsFor", () => {
  it("gives every http port a <port>-<id>.<domain> host + url, a udp one host-less", () => {
    expect(endpointsFor(config, sessionId, ports, "ingress")).toEqual([
      {
        host: `8080-${sessionId}.telo.run`,
        port: 8080,
        protocol: "tcp",
        url: `https://8080-${sessionId}.telo.run`,
      },
      {
        host: `9090-${sessionId}.telo.run`,
        port: 9090,
        protocol: "tcp",
        url: `https://9090-${sessionId}.telo.run`,
      },
      { host: "", port: 5000, protocol: "udp" },
    ]);
  });

  it("leaves hosts blank when no routing base domain is configured", () => {
    expect(endpointsFor(withRouting({ baseDomain: undefined }), sessionId, ports, "ingress")).toEqual([
      { host: "", port: 8080, protocol: "tcp" },
      { host: "", port: 9090, protocol: "tcp" },
      { host: "", port: 5000, protocol: "udp" },
    ]);
  });

  it("advertises no url when nothing publishes routes, even with a base domain set", () => {
    // `SESSION_ROUTING_MODE=none` with a domain configured is documented and
    // valid. Keying on the domain alone handed the editor a URL nothing serves,
    // and the route watch never runs in that mode — so no event said so either.
    expect(endpointsFor(withRouting({ mode: "none" }), sessionId, ports, undefined)).toEqual([
      { host: "", port: 8080, protocol: "tcp" },
      { host: "", port: 9090, protocol: "tcp" },
      { host: "", port: 5000, protocol: "udp" },
    ]);
  });

  it("gives a url to http, https and grpc ports and none to any other protocol or a local port", () => {
    const mixed: PortMapping[] = [
      { port: 8080, protocol: "http", transport: "tcp", exposure: "network" },
      { port: 8443, protocol: "https", transport: "tcp", exposure: "network" },
      { port: 9000, protocol: "grpc", transport: "tcp", exposure: "network" },
      { port: 1883, protocol: "mqtt", transport: "tcp", exposure: "network" },
      { port: 9091, protocol: "http", transport: "tcp", exposure: "local" },
    ];
    expect(endpointsFor(config, sessionId, mixed, "ingress").map((e) => [e.port, e.url !== undefined])).toEqual([
      [8080, true],
      [8443, true],
      [9000, true],
      [1883, false],
    ]);
  });

  it("reads https and grpc as unknown tokens where the layer cannot reach a backend over TLS", () => {
    const secure = [{ port: 8443, protocol: "https", transport: "tcp", exposure: "network" }, { port: 9000, protocol: "grpc", transport: "tcp", exposure: "network" }];
    const viaGateway = withRouting({ mode: "gateway", gateway: { name: "gw", namespace: "gw-ns" } });
    expect(endpointsFor(viaGateway, sessionId, secure, "gateway").map((e) => e.url)).toEqual([undefined, undefined]);
  });

  it("keeps the host scheme identical whatever layer routes it", () => {
    const viaGateway = withRouting({ mode: "gateway", gateway: { name: "gw", namespace: "gw-ns" } });
    expect(endpointsFor(viaGateway, sessionId, ports, "ingress")).toEqual(
      endpointsFor(config, sessionId, ports, "ingress"),
    );
  });
});

describe("buildSessionIngress", () => {
  it("emits one rule per tcp port to the matching service port", () => {
    const { ingress, hosts } = buildSessionIngress(
      config,
      sessionId,
      `telo-run-${sessionId}`,
      "pod",
      "uid",
      ports,
    );
    expect(hosts).toEqual([`8080-${sessionId}.telo.run`, `9090-${sessionId}.telo.run`]);
    expect(ingress.spec?.ingressClassName).toBe("nginx");
    expect(ingress.spec?.rules).toEqual([
      {
        host: `8080-${sessionId}.telo.run`,
        http: {
          paths: [
            {
              path: "/",
              pathType: "Prefix",
              backend: { service: { name: `telo-run-${sessionId}`, port: { number: 8080 } } },
            },
          ],
        },
      },
      {
        host: `9090-${sessionId}.telo.run`,
        http: {
          paths: [
            {
              path: "/",
              pathType: "Prefix",
              backend: { service: { name: `telo-run-${sessionId}`, port: { number: 9090 } } },
            },
          ],
        },
      },
    ]);
  });

  it("produces no rules when there are no tcp ports", () => {
    const { ingress, hosts } = buildSessionIngress(
      config,
      sessionId,
      `telo-run-${sessionId}`,
      "pod",
      "uid",
      [{ port: 5000, protocol: "dns", transport: "udp", exposure: "network" }],
    );
    expect(hosts).toEqual([]);
    expect(ingress.spec?.rules).toEqual([]);
  });

  it("omits the tls block when no tls secret is configured", () => {
    const { ingress } = buildSessionIngress(
      config,
      sessionId,
      `telo-run-${sessionId}`,
      "pod",
      "uid",
      ports,
    );
    expect(ingress.spec?.tls).toBeUndefined();
  });

  it("presents the configured tls secret for every tcp host", () => {
    const { ingress } = buildSessionIngress(
      withRouting({ tlsSecretName: "telo-origin-tls" }),
      sessionId,
      `telo-run-${sessionId}`,
      "pod",
      "uid",
      ports,
    );
    expect(ingress.spec?.tls).toEqual([
      {
        hosts: [`8080-${sessionId}.telo.run`, `9090-${sessionId}.telo.run`],
        secretName: "telo-origin-tls",
      },
    ]);
  });

  it("omits the tls block when there are no tcp hosts to secure", () => {
    const { ingress } = buildSessionIngress(
      withRouting({ tlsSecretName: "telo-origin-tls" }),
      sessionId,
      `telo-run-${sessionId}`,
      "pod",
      "uid",
      [{ port: 5000, protocol: "dns", transport: "udp", exposure: "network" }],
    );
    expect(ingress.spec?.tls).toBeUndefined();
  });

  it("carries the session label and the pod ownerReference every routing object does", () => {
    const { ingress } = buildSessionIngress(
      config,
      sessionId,
      `telo-run-${sessionId}`,
      "pod",
      "uid",
      ports,
    );
    expect(ingress.metadata?.labels?.["telo.run/session-id"]).toBe(sessionId);
    expect(ingress.metadata?.ownerReferences?.[0]).toMatchObject({ kind: "Pod", name: "pod" });
  });
});

describe("buildSessionIngress backends", () => {
  const tls = [{ port: 8443, protocol: "https", transport: "tcp", exposure: "network" }, { port: 9000, protocol: "grpc", transport: "tcp", exposure: "network" }];

  it("routes an https port to an Ingress whose backend protocol is HTTPS and keeps it out of the plain one", () => {
    const https = buildSessionIngress(config, sessionId, `telo-run-${sessionId}`, "pod", "uid", [...ports, ...tls], "https");
    expect(https.hosts).toEqual([`8443-${sessionId}.telo.run`]);
    expect(https.ingress.metadata?.name).toBe(`telo-run-${sessionId}-https`);
    expect(https.ingress.metadata?.annotations).toEqual({ "nginx.ingress.kubernetes.io/backend-protocol": "HTTPS" });
    const plain = buildSessionIngress(config, sessionId, `telo-run-${sessionId}`, "pod", "uid", [...ports, ...tls]);
    expect(plain.hosts).toEqual([`8080-${sessionId}.telo.run`, `9090-${sessionId}.telo.run`]);
    expect(plain.ingress.metadata?.annotations).toBeUndefined();
  });

  it("routes a grpc port through the GRPC backend protocol", () => {
    const { ingress, hosts } = buildSessionIngress(config, sessionId, `telo-run-${sessionId}`, "pod", "uid", tls, "grpc");
    expect(hosts).toEqual([`9000-${sessionId}.telo.run`]);
    expect(ingress.metadata?.annotations).toEqual({ "nginx.ingress.kubernetes.io/backend-protocol": "GRPC" });
  });

  it("routes no mqtt port and no local port on any backend", () => {
    const quiet: PortMapping[] = [
      { port: 1883, protocol: "mqtt", transport: "tcp", exposure: "network" },
      { port: 9091, protocol: "http", transport: "tcp", exposure: "local" },
    ];
    for (const backend of ["http", "https", "grpc"] as const) {
      expect(buildSessionIngress(config, sessionId, "svc", "pod", "uid", quiet, backend).hosts).toEqual([]);
    }
  });
});

describe("createIngressRouter.publish", () => {
  function fakeKube() {
    const rec = { created: 0, deleted: [] as string[] };
    const kube = {
      networking: {
        createNamespacedIngress: async () => {
          rec.created += 1;
          return {};
        },
        deleteNamespacedIngress: async ({ name }: { name: string }) => {
          rec.deleted.push(name);
          return {};
        },
      },
    } as unknown as KubeClient;
    return { kube, rec };
  }

  const args = {
    sessionId,
    serviceName: `telo-run-${sessionId}`,
    podName: "pod",
    podUid: "uid",
  };

  it("deletes the session Ingress when a reload leaves no routable port", async () => {
    // Returning early left the previous Ingress serving a port nothing listens
    // on — the drop-all case the per-port gateway cleanup already handled.
    const { kube, rec } = fakeKube();
    const routes = await createIngressRouter(kube, config).publish({
      ...args,
      ports: [{ port: 5000, protocol: "dns", transport: "udp", exposure: "network" }],
    });
    expect(routes).toEqual([]);
    expect(rec.created).toBe(0);
    // One Ingress per backend: each is deleted so none keeps serving a dropped port.
    expect(rec.deleted).toEqual([`telo-run-${sessionId}`, `telo-run-${sessionId}-https`, `telo-run-${sessionId}-grpc`]);
  });

  it("treats an already-absent Ingress as nothing to delete", async () => {
    const kube = {
      networking: {
        deleteNamespacedIngress: async () => {
          throw Object.assign(new Error("not found"), { code: 404 });
        },
      },
    } as unknown as KubeClient;
    await expect(
      createIngressRouter(kube, config).publish({ ...args, ports: [] }),
    ).resolves.toEqual([]);
  });
});
