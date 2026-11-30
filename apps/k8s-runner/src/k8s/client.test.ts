import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { KubeConfig } from "@kubernetes/client-node";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiRequestTimeout } from "./api-error.js";
import { API_REQUEST_TIMEOUT_MS, kubeClientOf, type KubeClient } from "./client.js";

const servers: Server[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function clientOf(answer: RequestListener, timeoutMs?: number): Promise<KubeClient> {
  const server = createServer(answer);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const kc = new KubeConfig();
  kc.loadFromClusterAndUser(
    { name: "test", server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, skipTLSVerify: true },
    { name: "test" },
  );
  return kubeClientOf(kc, timeoutMs);
}

const requests: Record<string, (kube: KubeClient) => Promise<unknown>> = {
  core: (kube) => kube.core.readNamespace({ name: "ns" }),
  networking: (kube) => kube.networking.listIngressClass(),
  custom: (kube) => kube.custom.getNamespacedCustomObject({ group: "g", version: "v", namespace: "ns", plural: "p", name: "n" }),
  apis: (kube) => kube.apis.getAPIVersions(),
};

describe("a request of a typed API client", () => {
  it.each(Object.keys(requests))("rejects at the deadline when %s never answers", async (api) => {
    const kube = await clientOf(() => {}, 50);
    await expect(requests[api]!(kube)).rejects.toThrow(ApiRequestTimeout);
  });

  it("rejects at the deadline when the body never ends", async () => {
    const kube = await clientOf((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write("{");
    }, 50);
    await expect(requests.core!(kube)).rejects.toThrow(ApiRequestTimeout);
  });

  it("is given 30 s, and answers or fails as the API did within them", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const kube = await clientOf((req, res) => {
      res.writeHead(req.url === "/api/v1/namespaces/ns" ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify({ metadata: { name: "ns" } }));
    });
    expect(await requests.core!(kube)).toMatchObject({ metadata: { name: "ns" } });
    await expect(requests.networking!(kube)).rejects.toMatchObject({ code: 404 });
    expect(timeout.mock.calls).toEqual([[API_REQUEST_TIMEOUT_MS], [API_REQUEST_TIMEOUT_MS]]);
    expect(API_REQUEST_TIMEOUT_MS).toBe(30_000);
  });
});
