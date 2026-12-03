//! How the proxy is configured: over its socket, whole. No Node twin.

use std::path::{Path, PathBuf};

use serde_json::Value;
use telorun_http_transport::http::header::CONTENT_TYPE;
use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{Body, Deadlines, HttpClient, Request};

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
}

impl Admin {
    /// Of the generation whose socket is in `directory`.
    pub fn at(directory: &Path) -> Self {
        let socket: PathBuf = directory.join(ADMIN_SOCKET);
        Self { http: HttpClient::unix(socket) }
    }

    async fn ask(&self, method: Method, path: &str, body: Option<&Value>) -> Result<(StatusCode, Vec<u8>), LoadError> {
        let request = Request::builder().method(method).uri(format!("http://proxy{path}"));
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
