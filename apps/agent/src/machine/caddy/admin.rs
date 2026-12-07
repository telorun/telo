//! How the proxy is configured: over its socket, whole. On Unix that is the Unix socket of its generation's
//! directory; where there is none (Windows) a host asks it over a loopback port with [`Admin::loopback`]: the
//! proxy is run with `CADDY_ADMIN=127.0.0.1:<port>` on a port the host chose at random (bound and let go of),
//! whose configuration keeps Caddy's own `admin.origins` to that address so a page of a browser cannot reach it,
//! and `--resume` as ever. Nothing authenticates a program of the same machine that finds the port. No Node twin.

#[cfg(unix)]
use std::path::{Path, PathBuf};

use serde_json::Value;
use telorun_http_transport::http::header::CONTENT_TYPE;
use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient, Request};

#[cfg(unix)]
use super::configuration::ADMIN_SOCKET;
use crate::bounds::{PROXY_ANSWER_BYTES, PROXY_LOAD_IDLE};

/// Why a configuration is not in force.
#[derive(Debug, Clone)]
pub enum LoadError {
    Unreachable(String),
    /// What it said; the one before stays in force.
    Refused(String),
}

pub struct Admin {
    http: HttpClient,
    origin: String,
    /// Why it cannot be asked at all.
    absent: Option<String>,
}

impl Admin {
    /// Of the generation whose socket is in `directory`.
    #[cfg(unix)]
    pub fn at(directory: &Path) -> Self {
        let socket: PathBuf = directory.join(ADMIN_SOCKET);
        Self { http: HttpClient::unix(socket), origin: "http://proxy".to_owned(), absent: None }
    }

    /// Of the proxy that listens for its administration on `127.0.0.1:<port>`.
    pub fn loopback(port: u16) -> Self {
        let http = HttpClient::tcp(None, EgressPolicy::admitting(|address| address.is_loopback()));
        Self { http, origin: format!("http://127.0.0.1:{port}"), absent: None }
    }

    /// One that answers nothing, for want of what says where the proxy listens.
    pub fn absent(why: impl Into<String>) -> Self {
        Self { absent: Some(why.into()), ..Self::loopback(0) }
    }

    async fn ask(&self, method: Method, path: &str, body: Option<&Value>) -> Result<(StatusCode, Vec<u8>), LoadError> {
        if let Some(why) = &self.absent {
            return Err(LoadError::Unreachable(why.clone()));
        }
        let request = Request::builder().method(method).uri(format!("{}{path}", self.origin));
        let request = match body {
            Some(body) => request.header(CONTENT_TYPE, "application/json").body(Body::from(body.to_string())),
            None => request.body(Body::empty()),
        };
        let request = request.map_err(|error| LoadError::Unreachable(error.to_string()))?;
        let deadlines = Deadlines { idle: PROXY_LOAD_IDLE, ..Deadlines::default() };
        let answer = self.http.send(request, deadlines).await.map_err(|error| LoadError::Unreachable(error.message))?;
        let status = answer.status();
        let body = answer.into_body().read_to_end(PROXY_ANSWER_BYTES).await;
        Ok((status, body.map_err(|error| LoadError::Unreachable(error.message))?.to_vec()))
    }

    /// Whether it answers.
    pub async fn answers(&self) -> bool {
        matches!(self.ask(Method::GET, "/config/admin", None).await, Ok((status, _)) if status.is_success())
    }

    /// The configuration in force, as it keeps it.
    pub async fn configuration(&self) -> Result<Value, LoadError> {
        let (status, body) = self.ask(Method::GET, "/config/", None).await?;
        if !status.is_success() {
            return Err(LoadError::Unreachable(format!("it answered {status}")));
        }
        serde_json::from_slice(&body).map_err(|error| LoadError::Unreachable(error.to_string()))
    }

    /// Puts a configuration in force. One that is in force already changes nothing.
    pub async fn load(&self, configuration: &Value) -> Result<(), LoadError> {
        let (status, body) = self.ask(Method::POST, "/load", Some(configuration)).await?;
        if status.is_success() {
            return Ok(());
        }
        let said: Value = serde_json::from_slice(&body).unwrap_or_default();
        let why = said["error"].as_str().map_or_else(|| format!("it answered {status}"), str::to_owned);
        Err(LoadError::Refused(why))
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    #[tokio::test]
    async fn a_proxy_that_listens_on_a_loopback_port_is_asked_there() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut asked = vec![0u8; 1024];
            let read = stream.read(&mut asked).await.unwrap();
            let asked = String::from_utf8_lossy(&asked[..read]).into_owned();
            stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}").await.unwrap();
            asked
        });
        assert!(Admin::loopback(port).answers().await);
        let asked = server.await.unwrap();
        assert!(asked.starts_with("GET /config/admin HTTP/1.1"), "{asked}");
        assert!(asked.to_lowercase().contains(&format!("host: 127.0.0.1:{port}")), "{asked}");
    }
}
