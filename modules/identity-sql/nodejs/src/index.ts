// Controller entry point. The abstract's engine kinds select this by PURL fragment, each from
// its own bundle: the engine module re-exports the namespace from this specifier, so the
// implementation is one module across engines.
export * as UserStore from "./user-store.js";
export * as InvitationStore from "./invitation-store.js";
export type { UserStoreManifest } from "./user-storage.js";
export type { TableStoreManifest } from "./table-storage.js";
