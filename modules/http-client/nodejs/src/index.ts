// Controller entry points. Each kind's `controllers:` candidate selects one of
// these by PURL fragment, so the whole module is one bundle and its shared
// state is one module scope.
export * as ApiKeyHeaderController from "./api-key-header-controller.js";
export * as BasicAuthController from "./basic-auth-controller.js";
export * as BearerTokenController from "./bearer-token-controller.js";
export * as HttpClientController from "./http-client-controller.js";
export * as HttpRequestController from "./http-request-controller.js";
export * as QueryKeyController from "./query-key-controller.js";

// The client contract another module's code sends through, as the
// `@telorun/http-client` specifier (docs/client-contract.md).
export { defaultClient, isHttpClient, type HttpClient } from "./http-client-controller.js";
export type {
  CredentialApplier,
  HttpResponse,
  ResponseClassifier,
  ResponseFacts,
  ResponseType,
  RetryFailure,
  RetryPolicy,
  SendOptions,
  SendRequest,
} from "./client-send.js";
