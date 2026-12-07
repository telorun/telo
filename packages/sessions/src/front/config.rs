//! What a front is started with: `supervisor front --workspace <dir>` and four
//! variables, each removed from the environment once read so no run inherits
//! them. No Node twin — the crate runs where no runtime is (see the crate README).

use std::ffi::OsString;
use std::path::PathBuf;

use time::OffsetDateTime;

use crate::listen_address::ListenAddress;

pub const LISTEN_VARIABLE: &str = "TELO_FRONT_LISTEN";
pub const CONTROL_LISTEN_VARIABLE: &str = "TELO_FRONT_CONTROL_LISTEN";
pub const TOKEN_VARIABLE: &str = "TELO_FRONT_TOKEN";
pub const CREATED_AT_VARIABLE: &str = "TELO_FRONT_CREATED_AT";

pub struct FrontConfig {
    /// The session origin's listener, the one the edge routes to.
    pub listen: ListenAddress,
    /// The agent's control listener, never routed from the edge.
    pub control_listen: ListenAddress,
    pub token: Vec<u8>,
    /// When the session's workload was created, as recorded in the store.
    pub created_at: OffsetDateTime,
    /// The session directory: what the workspace routes serve and runs start in.
    pub workspace: PathBuf,
}

fn take(name: &str) -> Result<String, String> {
    let value = std::env::var_os(name);
    std::env::remove_var(name);
    value.ok_or_else(|| format!("{name} is required"))?.into_string().map_err(|_| format!("{name} is not text"))
}

fn address(name: &str) -> Result<ListenAddress, String> {
    let text = take(name)?;
    text.parse().map_err(|error| format!("{name} {text:?} is not an ip:port or :port address: {error}"))
}

/// Reads the configuration; `args` are those after `front`. Called before any
/// thread starts.
pub fn from_process(args: impl Iterator<Item = OsString>) -> Result<FrontConfig, String> {
    let listen = address(LISTEN_VARIABLE);
    let control_listen = address(CONTROL_LISTEN_VARIABLE);
    let token = take(TOKEN_VARIABLE);
    let created_at = take(CREATED_AT_VARIABLE);
    let workspace = workspace_from(args)?;
    let token = token?;
    if token.trim().is_empty() {
        return Err(format!("{TOKEN_VARIABLE} must not be empty"));
    }
    let created_at = created_at?;
    let created_at = OffsetDateTime::parse(&created_at, &time::format_description::well_known::Rfc3339)
        .map_err(|error| format!("{CREATED_AT_VARIABLE} {created_at:?} is not an RFC 3339 time: {error}"))?;
    Ok(FrontConfig { listen: listen?, control_listen: control_listen?, token: token.into_bytes(), created_at, workspace })
}

fn workspace_from(mut args: impl Iterator<Item = OsString>) -> Result<PathBuf, String> {
    let mut workspace = None;
    while let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--workspace") => workspace = Some(PathBuf::from(args.next().ok_or("--workspace takes a directory")?)),
            _ => return Err(format!("unknown argument {arg:?}; usage: supervisor front --workspace <dir>")),
        }
    }
    let workspace = workspace.ok_or("--workspace <dir> is required")?;
    if !workspace.is_absolute() {
        return Err(format!("--workspace {} must be an absolute path", workspace.display()));
    }
    Ok(workspace)
}
