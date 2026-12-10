// Controller entry points. The abstracts' engine kinds select these by PURL fragment, each from
// its own bundle: the engine module re-exports a namespace from this specifier, so the
// implementation is one module across engines.
export * as RoleStore from "./role-store.js";
export * as AssignmentStore from "./assignment-store.js";
export type { StoreManifest } from "./storage.js";
