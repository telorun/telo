import { dockerCredentials, OciClient as RegistryClient, type OciEndpoint } from "@telorun/oci-client";

import { hostEnv } from "../../host-env.js";
import { transportFetchOrThrow } from "../egress-guard.js";

const credentials = dockerCredentials(hostEnv);

/** The registry client as the kernel asks with it: under its egress policy, with
 *  the real environment's Docker configuration and the SDK's report of a host
 *  nothing could reach. */
export class OciClient extends RegistryClient {
  constructor(host: string, repo: string, endpoint?: OciEndpoint) {
    super(host, repo, {
      ...(endpoint ? { endpoint } : {}),
      credentials,
      request: (url, init, purpose) =>
        transportFetchOrThrow(url, init, {
          operation: purpose === "token" ? "OCI registry auth" : "OCI registry request",
          setting: endpoint?.namespace === undefined ? "the oci:// ref host" : "TELO_OCI_MIRRORS",
        }),
    });
  }
}
