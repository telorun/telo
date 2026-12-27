export { isPublicAddress, literalAddress } from "./address.js";
export {
  DestinationEntryError,
  DestinationList,
  PUBLIC_DESTINATIONS,
  type Destination,
  type WrittenVerdict,
} from "./destination-list.js";
export { EgressDeniedError, egressDenialOf } from "./egress-denied-error.js";
export { connectGuarded, type GuardedConnectionOptions, type ResolveHost } from "./guarded-connection.js";
export type { GuardedConnectorOptions } from "./guarded-connector.js";
export { guardedFetch } from "./guarded-fetch.js";
export { localhostAddresses } from "./localhost-names.js";
