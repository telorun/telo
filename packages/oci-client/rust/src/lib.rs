//! `telorun-oci-client` — the OCI registry client Telo's tools share.
//!
//! The twin of `@telorun/oci-client` (`packages/oci-client/nodejs`), narrowed to its read
//! half: every file twins the Node file of its name, kebab-case becoming snake_case, and
//! this file twins `index.ts`. `OciClient` (feature `blocking`, the default) and `AsyncOciClient`
//! (feature `tokio`) drive the one state machine of `registry_exchange.rs`. Where a file covers two Node files its header says so. Node's
//! `oci-request.ts` and `host-environment.ts` have no counterpart: they are the seams a
//! guarded `process.env` and an injected `fetch` need.

#![forbid(unsafe_code)]
#![cfg_attr(not(any(feature = "blocking", feature = "tokio")), allow(dead_code))]

#[cfg(feature = "tokio")]
mod async_oci_client;
mod content_digest;
mod docker_credentials;
mod egress_guard;
#[cfg(feature = "blocking")]
mod localhost_names;
#[cfg(feature = "blocking")]
mod oci_client;
mod oci_endpoint;
mod oci_error;
mod registry_challenge;
mod registry_exchange;
mod verified_blob;

#[cfg(feature = "tokio")]
pub use async_oci_client::{egress_policy, AsyncOciBlob, AsyncOciClient, SharedRegistryCredentials};
pub use content_digest::blob_digest;
pub use docker_credentials::{docker_credentials, DockerCredential, RegistryCredentials};
#[cfg(feature = "blocking")]
pub use egress_guard::EgressAgent;
pub use egress_guard::EgressRefusal;
#[cfg(feature = "blocking")]
pub use localhost_names::{localhost_agent, LocalhostResolver};
#[cfg(feature = "blocking")]
pub use oci_client::OciClient;
pub use oci_endpoint::{percent_encode, OciEndpoint};
pub use oci_error::{OciError, OciFailure, RegistryRead};
pub use registry_exchange::{
    resolve_location, OciBlobHead, OciDescriptor, OciManifest, OciManifestHead, OciRawManifest, MAX_MANIFEST_BYTES,
    MAX_TAGS, MAX_TAGS_PAGES, MAX_TAGS_PAGE_BYTES, MAX_TOKEN_BYTES,
};
/// The rule of `kernel/specs/localhost-names.md`, which every client here resolves by.
pub use telorun_egress_policy::localhost_addresses;
#[cfg(feature = "blocking")]
pub use verified_blob::OciBlob;
