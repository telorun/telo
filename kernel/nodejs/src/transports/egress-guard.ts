import { egressGuard } from "@telorun/oci-client";

import { hostEnv } from "../host-env.js";

export { EgressDeniedError } from "@telorun/oci-client";

/** The `TELO_EGRESS` policy every transport fetch follows. Read through
 *  `hostEnv()`: a manifest binding `env: TELO_EGRESS` must not be able to switch
 *  this security control off. */
export const assertPublicEgress = egressGuard(hostEnv);
