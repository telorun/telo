//! The supervisor's main loop: accepting a front's connections, reaping every
//! child, and shutting down when the container is told to stop. No Node twin —
//! the crate runs where no runtime is (see the crate README).

use std::io;
use std::sync::Arc;
use std::time::Duration;

use telo_process_containment::{Keeper, Owner, Settings};
use tokio::signal::unix::{signal, SignalKind};

use crate::slot::connection::serve_connection;
use crate::platform::{process, random};
use crate::slot::supervisor::Supervisor;
use crate::slot::supervisor_config::SupervisorConfig;
use crate::log;

/// How long a run is given after SIGTERM, should this supervisor end without stopping it, before SIGKILL.
const ORPHAN_GRACE: Duration = Duration::from_secs(10);

pub async fn serve(config: SupervisorConfig) -> io::Result<()> {
    process::become_subreaper()?;
    let containment = Owner::new(Settings { stop_grace: ORPHAN_GRACE, keeper: Keeper::ThisExecutable, report: Arc::new(log::warn) })?;
    let mut children = signal(SignalKind::child())?;
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let listener = config.listen.bind().await?;
    log::info(&format!("listening on {}", listener.local_addr()?));

    let supervisor = Arc::new(Supervisor::new(config.workspace, random::hex_id()?, containment));
    let token: Arc<[u8]> = config.token.into();
    let mut next_connection = 1u64;
    supervisor.reap();
    loop {
        tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok((stream, peer)) => {
                    let id = next_connection;
                    next_connection += 1;
                    log::info(&format!("connection {id} from {peer}"));
                    tokio::spawn(serve_connection(Arc::clone(&supervisor), stream, Arc::clone(&token), id));
                }
                Err(error) => {
                    log::error(&format!("accepting a connection failed: {error}"));
                    // Out of descriptors, typically: let a run end before trying again.
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            },
            _ = children.recv() => supervisor.reap(),
            _ = terminate.recv() => break,
            _ = interrupt.recv() => break,
        }
    }

    log::info("shutting down");
    if supervisor.begin_shutdown() {
        loop {
            tokio::select! {
                _ = children.recv() => supervisor.reap(),
                _ = supervisor.idle.notified() => break,
            }
        }
    }
    supervisor.end_connection(1001, "the supervisor is shutting down");
    // Lets the writer flush the ending and the close before the process exits.
    tokio::time::sleep(Duration::from_millis(100)).await;
    Ok(())
}
