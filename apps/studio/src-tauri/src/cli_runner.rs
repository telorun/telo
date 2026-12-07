//! The local stack's supervisor: runs `telo-studio-server` — shipped inside this
//! application — as a child process the shell holds by its standard input, and
//! hands the control plane it announces to `control_planes`, which lists it as
//! "This computer" and redeems its sign-in code. The editor then dials that
//! control plane through the ordinary http-runner adapter; this module only owns
//! the process's lifecycle (`local_server.rs` is its Tauri-free half).
//!
//! **Which server is not a question about the machine.** The executable is the
//! sidecar bundled beside this binary, or one the user named explicitly in the
//! runner's settings — never a `PATH` lookup and never a version comparison. A
//! second install at another version silently driving a session is exactly what
//! that rules out.
//!
//! **A server is quit by closing its standard input**, on every OS: the server
//! ends everything it started within 10 seconds of that, and is terminated only
//! where it did not.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::control_planes::ControlPlanesState;
use crate::local_server::{self, Failure, Running, Spec};
use crate::local_server_rules::{Refusal, Timing, PREFERRED_PORT, ROOT_IN_USE};

/// The server's root, under the app's local data directory: the control plane's
/// accounts and sessions, the agent's deployments, every session's storage. Kept
/// across editor launches so a suspended workspace resumes with its files.
const STATE_DIR_NAME: &str = "local";

/// The dev server the shell loads in a development build, which is another
/// origin and only exists there. The webview's own origins are admitted by
/// every control plane, so none is passed.
#[cfg(debug_assertions)]
const DEV_ORIGIN: &str = "http://localhost:5173";

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum AvailabilityReport {
    Ready,
    Unavailable {
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        remediation: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliRunnerStatus {
    pub state: &'static str, // "stopped" | "starting" | "ready"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    /// The executable behind a running server, so the editor can report WHAT it
    /// is running rather than assert it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub executable: Option<String>,
}

#[derive(Default)]
struct StateInner {
    running: Option<Running>,
    starting: bool,
    /// Why the last start failed because another server holds the root, until
    /// the next start.
    held: Option<Refusal>,
}

#[derive(Clone, Default)]
pub struct CliRunnerState {
    inner: Arc<Mutex<StateInner>>,
    /// Serializes concurrent `ensure` calls (settings button + run banner).
    ensure_lock: Arc<tokio::sync::Mutex<()>>,
}

/// The server this editor runs: the explicit override, else the bundled sidecar.
fn resolve_executable(override_path: Option<String>) -> Result<PathBuf, String> {
    if let Some(path) = override_path.filter(|p| !p.trim().is_empty()) {
        let path = PathBuf::from(path.trim());
        if !path.exists() {
            return Err(format!("The configured telo-studio-server executable does not exist: {}", path.display()));
        }
        return Ok(path);
    }

    // Tauri places an `externalBin` sidecar beside the application binary, with
    // the target triple stripped.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sidecar = dir.join(if cfg!(windows) { "telo-studio-server.exe" } else { "telo-studio-server" });
            if sidecar.exists() {
                return Ok(sidecar);
            }
        }
    }

    Err("This build carries no telo-studio-server executable.".into())
}

#[tauri::command]
pub async fn cli_runner_probe(
    state: State<'_, CliRunnerState>,
    executable: Option<String>,
) -> Result<AvailabilityReport, String> {
    if let Some(refusal) = state.inner.lock().unwrap().held.clone() {
        return Ok(AvailabilityReport::Unavailable {
            message: refusal.message.clone(),
            remediation: refusal.remediation().map(str::to_owned),
        });
    }
    Ok(match resolve_executable(executable) {
        Ok(_) => AvailabilityReport::Ready,
        Err(message) => AvailabilityReport::Unavailable {
            message,
            remediation: Some(
                "Reinstall Telo Studio: the telo-studio-server it ships is missing or cannot run.".into(),
            ),
        },
    })
}

#[tauri::command]
pub async fn cli_runner_status(state: State<'_, CliRunnerState>) -> Result<CliRunnerStatus, String> {
    let mut inner = state.inner.lock().unwrap();
    if inner.starting {
        return Ok(CliRunnerStatus { state: "starting", base_url: None, executable: None });
    }
    // The process can die out from under the cached address (a crash, an OOM
    // kill): the editor is never pointed at an address nothing serves.
    if inner.running.as_mut().is_some_and(|running| !running.alive()) {
        inner.running = None;
    }
    Ok(match &inner.running {
        Some(running) => CliRunnerStatus {
            state: "ready",
            base_url: Some(running.stack.address.clone()),
            executable: Some(running.executable.to_string_lossy().into_owned()),
        },
        None => CliRunnerStatus { state: "stopped", base_url: None, executable: None },
    })
}

#[tauri::command]
pub async fn cli_runner_ensure(
    app: AppHandle,
    state: State<'_, CliRunnerState>,
    executable: Option<String>,
) -> Result<CliRunnerStatus, String> {
    let state = state.inner().clone();
    let _guard = state.ensure_lock.lock().await;

    // Already up and still alive: starting a second server would be refused by
    // the first's root.
    {
        let mut inner = state.inner.lock().unwrap();
        if inner.running.as_mut().is_some_and(|running| !running.alive()) {
            inner.running = None;
        }
        if let Some(running) = &inner.running {
            return Ok(CliRunnerStatus {
                state: "ready",
                base_url: Some(running.stack.address.clone()),
                executable: Some(running.executable.to_string_lossy().into_owned()),
            });
        }
        inner.starting = true;
        inner.held = None;
    }

    let started = start(&app, executable).await;
    let mut inner = state.inner.lock().unwrap();
    inner.starting = false;
    match started {
        Ok(running) => {
            let status = CliRunnerStatus {
                state: "ready",
                base_url: Some(running.stack.address.clone()),
                executable: Some(running.executable.to_string_lossy().into_owned()),
            };
            inner.running = Some(running);
            Ok(status)
        }
        Err(failure) => {
            if let Failure::Unavailable(_) = &failure {
                inner.held = Some(Refusal {
                    code: ROOT_IN_USE.to_owned(),
                    message: failure.message().to_owned(),
                });
            }
            Err(failure.message().to_owned())
        }
    }
}

#[tauri::command]
pub async fn cli_runner_teardown(state: State<'_, CliRunnerState>) -> Result<(), String> {
    // Serialize with `ensure` so a Stop during a slow start waits for the start
    // to settle and then stops what it created, rather than racing it.
    stop(state.inner().clone()).await;
    Ok(())
}

/// Quits the server — its standard input closed, ten seconds to end, then
/// terminated — serialized with `ensure`.
pub(crate) async fn stop(state: CliRunnerState) {
    drop(stop_and_hold(&state).await);
}

/// Quits the server and keeps `ensure` out until the guard drops, so nothing starts one while the caller
/// deletes its root.
pub(crate) async fn stop_and_hold(state: &CliRunnerState) -> tokio::sync::OwnedMutexGuard<()> {
    let guard = state.ensure_lock.clone().lock_owned().await;
    let running = state.inner.lock().unwrap().running.take();
    if let Some(running) = running {
        running.quit(&Timing::SHELL).await;
    }
    guard
}

/// Hook for Tauri's `WindowEvent::CloseRequested`: whether a server runs that
/// must be quit first. When it does, the close is the caller's to hold back, and
/// the app exits once the server has ended; where none runs, nothing is held.
pub fn quit_before_exit(app: AppHandle, state: CliRunnerState) -> bool {
    if state.inner.lock().unwrap().running.is_none() {
        return false;
    }
    tauri::async_runtime::spawn(async move {
        stop(state).await;
        app.exit(0);
    });
    true
}

/// The local stack's root: what **Remove local data…** deletes.
pub(crate) fn state_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|dir| dir.join(STATE_DIR_NAME))
        .map_err(|e| format!("The app's data directory, where the local stack keeps its state, is unknown: {e}"))
}

async fn start(app: &AppHandle, executable: Option<String>) -> Result<Running, Failure> {
    let program = resolve_executable(executable).map_err(Failure::Failed)?;
    let state_dir = state_dir(app).map_err(Failure::Failed)?;
    #[cfg(debug_assertions)]
    let origins: &[&str] = &[DEV_ORIGIN];
    #[cfg(not(debug_assertions))]
    let origins: &[&str] = &[];
    let spec = Spec { program: &program, prefix: &[], state_dir: &state_dir, origins };
    let running = local_server::start(&spec, PREFERRED_PORT, pick_free_loopback_port, &Timing::SHELL).await?;
    // Listed as "This computer", its sign-in code held for the first token request.
    let state = app.state::<ControlPlanesState>();
    if let Err(error) = state.local_stack_announced(app, running.stack.clone()).await {
        running.quit(&Timing::SHELL).await;
        return Err(Failure::Failed(format!("This computer could not be listed: {}", error.message)));
    }
    Ok(running)
}

/// A free loopback port, for where another program holds the preferred one.
fn pick_free_loopback_port() -> Option<u16> {
    std::net::TcpListener::bind("127.0.0.1:0")
        .ok()
        .and_then(|listener| listener.local_addr().ok())
        .map(|addr| addr.port())
}
