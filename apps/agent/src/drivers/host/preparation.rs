//! A preparation on This computer: the telo release it asks for (`Instances::load_runtime`) run as a contained child, as the user, in the
//! preparation's tree. Nothing confines it: its one way out is the loopback relay the machine listens on for it,
//! and its time is the caller's. No Node twin.

use std::process::Stdio;

use tokio::io::{AsyncRead, AsyncReadExt};

use super::HostRuntime;
use crate::bounds::{PREPARATION_DOCUMENT_BYTES, PREPARATION_PROGRESS_BYTES};
use crate::machine::instances::{EngineError, LoopbackPreparation, PreparationEnd};
use crate::platform::containment::{Input, Owner};

/// Runs `spec` to its end. Dropping this ends the child with everything it started.
pub async fn run(owner: &Owner, telo: &HostRuntime, spec: &LoopbackPreparation) -> Result<PreparationEnd, EngineError> {
    let mut command = std::process::Command::new(&spec.runtime);
    command.args(telo.arguments_for(&spec.runtime)).args(&spec.arguments).current_dir(&spec.tree);
    // What is Telo's to say is said by the preparation alone.
    for (name, _) in std::env::vars_os() {
        if name.to_str().is_some_and(|name| name.starts_with("TELO_")) {
            command.env_remove(name);
        }
    }
    command.envs(spec.environment.iter().map(|(name, value)| (name, value)));
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = owner
        .spawn(command, Input::Null)
        .map_err(|error| EngineError::Refused(format!("{} cannot be started: {error}", spec.runtime)))?;
    let (Some(stdout), Some(stderr)) = (child.take_stdout(), child.take_stderr()) else {
        return Err(EngineError::Unavailable("its output cannot be read".to_owned()));
    };
    let (exit, document, progress) =
        tokio::join!(child.wait(), first(stdout, PREPARATION_DOCUMENT_BYTES), last(stderr, PREPARATION_PROGRESS_BYTES));
    let exit = exit.map_err(|error| EngineError::Unavailable(format!("how it ended is not known: {error}")))?;
    let unread = |error: std::io::Error| EngineError::Unavailable(format!("its output cannot be read: {error}"));
    let (document, document_cut) = document.map_err(unread)?;
    let progress = progress.map_err(unread)?;
    Ok(PreparationEnd {
        code: exit.status.code().map_or(-1, i64::from),
        out_of_memory: false,
        document,
        document_cut,
        progress: String::from_utf8_lossy(&progress).into_owned(),
    })
}

/// The first `most` bytes of a stream, and whether it held more; the rest is read and dropped.
async fn first(mut from: impl AsyncRead + Unpin, most: usize) -> std::io::Result<(Vec<u8>, bool)> {
    let (mut kept, mut cut) = (Vec::new(), false);
    let mut buffer = [0u8; 16 * 1024];
    loop {
        let read = from.read(&mut buffer).await?;
        if read == 0 {
            break;
        }
        let room = most.saturating_sub(kept.len()).min(read);
        kept.extend_from_slice(&buffer[..room]);
        cut |= room < read;
    }
    Ok((kept, cut))
}

/// The last `most` bytes of a stream.
async fn last(mut from: impl AsyncRead + Unpin, most: usize) -> std::io::Result<Vec<u8>> {
    let mut kept: Vec<u8> = Vec::new();
    let mut buffer = [0u8; 16 * 1024];
    loop {
        let read = from.read(&mut buffer).await?;
        if read == 0 {
            break;
        }
        kept.extend_from_slice(&buffer[..read]);
        if kept.len() > most * 2 {
            kept.drain(..kept.len() - most);
        }
    }
    let from = kept.len().saturating_sub(most);
    Ok(kept.split_off(from))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_document_is_cut_where_it_passes_its_bound_and_a_progress_keeps_its_end() {
        let bytes: Vec<u8> = (0..100_000u32).map(|at| (at % 251) as u8).collect();
        let (kept, cut) = first(&bytes[..], 10).await.unwrap();
        assert_eq!((kept.as_slice(), cut), (&bytes[..10], true));
        let (kept, cut) = first(&bytes[..], 100_000).await.unwrap();
        assert_eq!((kept.len(), cut), (100_000, false));
        assert_eq!(last(&bytes[..], 30).await.unwrap(), bytes[bytes.len() - 30..]);
        assert_eq!(last(&bytes[..5], 30).await.unwrap(), bytes[..5]);
    }
}
