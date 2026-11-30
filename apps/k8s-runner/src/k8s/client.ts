import {
  ApisApi,
  Attach,
  CoreV1Api,
  createConfiguration,
  CustomObjectsApi,
  KubeConfig,
  Log,
  NetworkingV1Api,
  ResponseContext,
  ServerConfiguration,
  Watch,
  wrapHttpLibrary,
  type Configuration,
  type HttpLibrary,
} from "@kubernetes/client-node";

import { ApiRequestTimeout } from "./api-error.js";

/** How long one request of a typed API client may take, its body included. */
export const API_REQUEST_TIMEOUT_MS = 30_000;

export interface KubeClient {
  kc: KubeConfig;
  core: CoreV1Api;
  networking: NetworkingV1Api;
  /** Gateway API has no typed client in `@kubernetes/client-node`, so HTTPRoutes
   *  are read and written as unstructured custom objects. */
  custom: CustomObjectsApi;
  /** API-group discovery, used to decide whether Gateway API is served at all
   *  when the routing mode is `auto`. */
  apis: ApisApi;
  attach: Attach;
  /** Pod logs as a stream — what a session container's engine answers logs with. */
  log: Log;
  watch: Watch;
}

/**
 * Loads kube config — in-cluster (projected ServiceAccount token + CA) when
 * running as a Pod, falling back to the local kubeconfig for out-of-cluster
 * development.
 */
export function createKubeClient(): KubeClient {
  const kc = new KubeConfig();
  if (process.env.KUBERNETES_SERVICE_HOST) {
    kc.loadFromCluster();
  } else {
    kc.loadFromDefault();
  }
  return kubeClientOf(kc);
}

/** The clients of one cluster. A request of a typed client that has no answer
 *  within the deadline rejects with `ApiRequestTimeout`; watches, attaches and
 *  log streams open their own connections and are unbounded. */
export function kubeClientOf(kc: KubeConfig, requestTimeoutMs = API_REQUEST_TIMEOUT_MS): KubeClient {
  const cluster = kc.getCurrentCluster();
  if (!cluster) throw new Error("the kube config names no active cluster");
  const client = <T>(api: new (configuration: Configuration) => T): T => {
    const configuration = {
      baseServer: new ServerConfiguration(cluster.server, {}),
      authMethods: { default: kc },
    };
    const { httpApi } = createConfiguration(configuration);
    return new api(createConfiguration({ ...configuration, httpApi: withDeadline(httpApi, requestTimeoutMs) }));
  };
  return {
    kc,
    core: client(CoreV1Api),
    networking: client(NetworkingV1Api),
    custom: client(CustomObjectsApi),
    apis: client(ApisApi),
    attach: new Attach(kc),
    log: new Log(kc),
    watch: new Watch(kc),
  };
}

function withDeadline(transport: HttpLibrary, timeoutMs: number): HttpLibrary {
  return wrapHttpLibrary({
    send: async (request) => {
      const deadline = AbortSignal.timeout(timeoutMs);
      request.setSignal(deadline);
      const bounded = <T>(part: Promise<T>): Promise<T> =>
        part.catch((err) => {
          throw deadline.aborted ? new ApiRequestTimeout(timeoutMs, { cause: err }) : err;
        });
      const response = await bounded(transport.send(request).toPromise());
      return new ResponseContext(response.httpStatusCode, response.headers, {
        text: () => bounded(response.body.text()),
        binary: () => bounded(response.body.binary()),
      });
    },
  });
}
