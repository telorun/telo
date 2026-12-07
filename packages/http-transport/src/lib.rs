//! `telorun-http-transport` — HTTP for programs that share a small machine with what they serve.
//!
//! An [`HttpClient`] and a [`serve`] loop over hyper, speaking HTTP/1.1 and HTTP/2 with every buffer,
//! queue and wait bounded by a named constant ([`bounds`]). It follows no redirect, decodes no
//! content, writes no error body and reads no environment; `README.md` is the reference.
//!
//! Rust only: there is no Node twin.

#![forbid(unsafe_code)]

mod accepted_stream;
mod body;
pub mod bounds;
mod client;
mod connection_pool;
mod connector;
mod egress_policy;
mod incoming_body;
mod localhost_names;
mod server;
mod tls;
mod transport_error;
mod upgrade;

pub use body::{Body, BodyError, BodySender};
pub use client::{Deadlines, HttpClient};
pub use egress_policy::EgressPolicy;
pub use incoming_body::IncomingBody;
pub use server::{serve, Listener, Peer, ServerOptions, Shutdown};
pub use tls::{ClientTls, Roots};
pub use transport_error::{Deadline, TransportError, TransportFailure};
pub use upgrade::{Upgrade, Upgraded};

pub use bytes::Bytes;
pub use hyper::http;
pub use hyper::{Request, Response};
pub use rustls;
