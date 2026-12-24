//! The Rust Telo kernel.
//!
//! File layout mirrors `kernel/nodejs/src/` one-for-one (kebab-case becomes
//! snake_case, which Rust requires), so a change on either side has an obvious
//! counterpart on the other. Where a file has no Node twin the reason is stated
//! in its own header.
//!
//! Scope is deliberately narrow — see `plans/rust-kernel-hello-world.md`. It
//! runs `Telo.Operation` resources reached through local-path and anonymous
//! `oci://` imports, with controllers delivered as `pkg:cargo` crates or `dylib`
//! layers of a published artifact. No expression engine, no
//! `variables`/`secrets`/`ports`, no streams.

pub mod bundle;
pub mod cache_entries;
pub mod cache_path_segment;
pub mod controller_loader;
pub mod controller_loaders;
pub mod controller_registry;
pub mod controllers;
pub mod declared_display_messages;
pub mod error;
pub mod evaluation_context;
pub mod sentinel_pass;
pub mod host_paths;
pub mod invocation_contract_binding;
pub mod failure_trace;
pub mod invoke_dispatch;
pub mod kernel;
pub mod kernel_clock;
pub mod lexical_path;
pub mod members_values;
pub mod manifest_sources;
pub mod module_context;
pub mod module_file_resolution;
pub mod resolve_include_sentinels;
pub mod resource_context;
pub mod runtime_registry;
pub mod schema_validator;
pub mod schema_value_issues;
pub mod transports;
pub mod workspace_marker;

pub use error::KernelError;
pub use kernel::{Kernel, LoadOptions};
