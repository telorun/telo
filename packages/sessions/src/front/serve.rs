//! The front's main loop: both listeners, reaping (Unix), and the two ways it
//! ends — told to stop, or its lifetime over. No Node twin — the crate runs where
//! no runtime is (see the crate README).

use std::io;
use std::sync::Arc;
use std::time::Duration;

use telo_process_containment::{Keeper, Owner, Settings};
use time::OffsetDateTime;

use crate::front::config::FrontConfig;
use crate::front::{control, http, Front};
use crate::log;

/// How long runs are given to end when the front stops.
pub const STOP_GRACE: Duration = Duration::from_secs(10);

#[derive(Debug, PartialEq, Eq)]
pub enum Ending {
    /// SIGTERM or SIGINT (Ctrl-C on Windows).
    Stopped,
    /// Six hours after the workload's creation, at start or while running.
    LifetimeOver,
}

pub async fn serve(config: FrontConfig) -> io::Result<Ending> {
    let expires_at = config.created_at + super::LIFETIME;
    if OffsetDateTime::now_utc() >= expires_at {
        log::error(&format!("the front's lifetime ended at {expires_at}; it does not start"));
        return Ok(Ending::LifetimeOver);
    }
    crate::platform::process::become_subreaper()?;
    let containment = Owner::new(Settings { stop_grace: STOP_GRACE, keeper: Keeper::ThisExecutable, report: Arc::new(log::warn) })?;
    let listener = config.listen.bind().await?;
    let control_listener = config.control_listen.bind().await?;
    let front = Front::new(config.workspace, config.created_at, containment)?;
    log::info(&format!("listening on {}", listener.local_addr()?));
    log::info(&format!("control listening on {}", control_listener.local_addr()?));
    let token: Arc<[u8]> = config.token.into();
    let serving = tokio::spawn(http::serve(Arc::clone(&front), listener));
    let controlling = tokio::spawn(control::serve(Arc::clone(&front), control_listener, token));
    let remaining = (expires_at - OffsetDateTime::now_utc()).try_into().unwrap_or(Duration::ZERO);
    #[cfg(unix)]
    let ending = wait(&front, remaining).await?;
    #[cfg(windows)]
    let ending = wait(remaining).await?;
    let reason = match ending {
        Ending::Stopped => "the front is stopping",
        Ending::LifetimeOver => "the front's lifetime is over",
    };
    log::info(reason);
    front.shutdown(STOP_GRACE, reason).await;
    serving.abort();
    controlling.abort();
    // Lets the control writer flush the close before the process exits.
    tokio::time::sleep(Duration::from_millis(100)).await;
    Ok(ending)
}

#[cfg(unix)]
async fn wait(front: &Arc<Front>, remaining: Duration) -> io::Result<Ending> {
    use tokio::signal::unix::{signal, SignalKind};
    let mut children = signal(SignalKind::child())?;
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let deadline = tokio::time::sleep(remaining);
    tokio::pin!(deadline);
    front.reap();
    loop {
        tokio::select! {
            _ = children.recv() => front.reap(),
            _ = terminate.recv() => return Ok(Ending::Stopped),
            _ = interrupt.recv() => return Ok(Ending::Stopped),
            _ = &mut deadline => return Ok(Ending::LifetimeOver),
        }
    }
}

#[cfg(windows)]
async fn wait(remaining: Duration) -> io::Result<Ending> {
    tokio::select! {
        stopped = tokio::signal::ctrl_c() => stopped.map(|()| Ending::Stopped),
        _ = tokio::time::sleep(remaining) => Ok(Ending::LifetimeOver),
    }
}
