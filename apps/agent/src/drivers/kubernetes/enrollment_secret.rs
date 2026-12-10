//! The local agent's enrollment token, carried from the file the control plane keeps (`<state>/run/enrollment-token`)
//! into the Secret a cluster's agent reads it from: the container `enrollment` of every control-plane pod runs it
//! (`telo-agent enrollment-secret --file <path> --secret <name>`), its account allowed to read and update that one
//! Secret of its own namespace. The Secret's `token` is the newest file's text. Each replica keeps a file of its own,
//! so the Secret records when what it holds was written (`deploy.telo.run/token-written-at`, milliseconds): a file
//! older than that never replaces it, and replicas do not write over each other. The control plane empties its file
//! once the token is spent, which empties the Secret; a file not there yet says nothing, so it leaves another
//! replica's token. Nothing is written where nothing changed. No Node twin.

use std::io;
use std::path::Path;
use std::time::UNIX_EPOCH;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::json;

use super::api::{Cluster, Endpoint, Resource};
use crate::bounds::{ENROLLMENT_SECRET_EVERY, TOKEN_BYTES};
use crate::files::read_bounded;

/// The Secret's member holding the token.
const TOKEN: &str = "token";
/// When what the Secret holds was written: the modification of the file it came from.
const WRITTEN_AT: &str = "deploy.telo.run/token-written-at";

/// The token the file holds, trimmed, and when it was written; `None` where it is not there.
fn held(file: &Path) -> Result<Option<(String, u128)>, String> {
    let failed = |error: io::Error| format!("{}: {error}", file.display());
    let Some(read) = read_bounded(file, TOKEN_BYTES).map_err(failed)? else { return Ok(None) };
    let text = String::from_utf8(read).map_err(|_| format!("{} is not UTF-8", file.display()))?;
    let modified = std::fs::metadata(file).and_then(|metadata| metadata.modified()).map_err(failed)?;
    let at = modified.duration_since(UNIX_EPOCH).map(|since| since.as_millis()).unwrap_or_default();
    Ok(Some((text.trim().to_owned(), at)))
}

/// Puts the file's token in the Secret where it says otherwise and is newer, an empty file emptying it; whether it
/// wrote.
pub async fn mirror_once(cluster: &Cluster, namespace: &str, secret: &str, file: &Path) -> Result<bool, String> {
    let Some((token, at)) = held(file)? else { return Ok(false) };
    let read = cluster.read(&Resource::secrets(), Some(namespace), secret).await;
    let read = read.map_err(|error| format!("the Secret {secret} of {namespace} cannot be read: {}", error.why()))?;
    let mut object = read.ok_or_else(|| format!("the Secret {secret} of {namespace} is not there: the chart makes it"))?;
    let kept = object["data"][TOKEN].as_str().and_then(|data| STANDARD.decode(data).ok()).unwrap_or_default();
    let written_at: u128 = object["metadata"]["annotations"][WRITTEN_AT].as_str().and_then(|at| at.parse().ok()).unwrap_or(0);
    if token.as_bytes() == kept || at <= written_at {
        return Ok(false);
    }
    if !object["data"].is_object() {
        object["data"] = json!({});
    }
    object["data"][TOKEN] = json!(STANDARD.encode(&token));
    if !object["metadata"]["annotations"].is_object() {
        object["metadata"]["annotations"] = json!({});
    }
    object["metadata"]["annotations"][WRITTEN_AT] = json!(at.to_string());
    // Held to the version read: a replica that wrote meanwhile is read again at the next round.
    let written = cluster.replace(&Resource::secrets(), Some(namespace), &object).await;
    written.map_err(|error| format!("the Secret {secret} of {namespace} cannot be written: {}", error.why()))?;
    Ok(true)
}

/// Mirrors the file into the Secret every `ENROLLMENT_SECRET_EVERY`, for ever: a round that fails is logged and the
/// next one tries again.
pub async fn mirror(file: &Path, secret: &str) -> Result<(), String> {
    crate::log::start();
    let cluster = Cluster::new(Endpoint::in_cluster()?);
    let namespace = Endpoint::own_namespace()?;
    loop {
        match mirror_once(&cluster, &namespace, secret, file).await {
            Ok(true) => tracing::info!(secret, "the local agent's enrollment token was carried into its Secret"),
            Ok(false) => {}
            Err(why) => tracing::error!(why, "the local agent's enrollment token is not carried into its Secret"),
        }
        tokio::time::sleep(ENROLLMENT_SECRET_EVERY).await;
    }
}

#[cfg(test)]
mod tests {
    use super::super::fake_cluster::FakeCluster;
    use super::*;

    #[tokio::test]
    async fn the_secret_holds_the_newest_file_s_token_and_nothing_once_that_file_is_emptied() {
        let fake = FakeCluster::start().await;
        let cluster = fake.cluster();
        let directory = tempfile::tempdir().unwrap();
        let (file, other) = (directory.path().join("enrollment-token"), directory.path().join("another-replica"));
        let secret = || fake.object(&Resource::secrets(), Some("telo"), "telo-enrollment");
        let token = || STANDARD.decode(secret().unwrap()["data"][TOKEN].as_str().unwrap_or_default()).unwrap();
        std::fs::write(&file, "tet_newer\n").unwrap();
        let refused = mirror_once(&cluster, "telo", "telo-enrollment", &file).await.unwrap_err();
        assert!(refused.contains("is not there"), "{refused}");
        let made = json!({ "apiVersion": "v1", "kind": "Secret", "metadata": { "name": "telo-enrollment", "namespace": "telo" } });
        fake.put(&Resource::secrets(), Some("telo"), made);
        std::fs::remove_file(&file).unwrap();
        assert!(!mirror_once(&cluster, "telo", "telo-enrollment", &file).await.unwrap(), "no file, and the Secret holds none");
        std::fs::write(&other, "tet_older\n").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&file, "tet_newer\n").unwrap();
        assert!(mirror_once(&cluster, "telo", "telo-enrollment", &file).await.unwrap());
        assert_eq!(token(), b"tet_newer");
        assert!(!mirror_once(&cluster, "telo", "telo-enrollment", &file).await.unwrap(), "nothing is written again");
        // Another replica's older file does not replace it, nor does that file going.
        assert!(!mirror_once(&cluster, "telo", "telo-enrollment", &other).await.unwrap());
        std::fs::remove_file(&other).unwrap();
        assert!(!mirror_once(&cluster, "telo", "telo-enrollment", &other).await.unwrap());
        assert_eq!(token(), b"tet_newer");
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&file, "").unwrap();
        assert!(mirror_once(&cluster, "telo", "telo-enrollment", &file).await.unwrap());
        assert_eq!(token(), b"");
        assert!(!mirror_once(&cluster, "telo", "telo-enrollment", &file).await.unwrap(), "nothing is written again");
    }

    #[tokio::test]
    async fn a_replica_whose_file_is_not_there_yet_or_older_leaves_another_s_token() {
        let fake = FakeCluster::start().await;
        let cluster = fake.cluster();
        let directory = tempfile::tempdir().unwrap();
        let (first, second) = (directory.path().join("first"), directory.path().join("second"));
        let made = json!({ "apiVersion": "v1", "kind": "Secret", "metadata": { "name": "telo-enrollment", "namespace": "telo" } });
        fake.put(&Resource::secrets(), Some("telo"), made);
        let token = || {
            let secret = fake.object(&Resource::secrets(), Some("telo"), "telo-enrollment").unwrap();
            STANDARD.decode(secret["data"][TOKEN].as_str().unwrap_or_default()).unwrap()
        };
        // An emptied file older than the token the Secret holds does not empty it.
        std::fs::write(&second, "").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&first, "tet_first\n").unwrap();
        assert!(mirror_once(&cluster, "telo", "telo-enrollment", &first).await.unwrap());
        assert!(!mirror_once(&cluster, "telo", "telo-enrollment", &second).await.unwrap());
        assert_eq!(token(), b"tet_first");
        // Nor does a file not there yet; a token the second replica writes later counts.
        std::fs::remove_file(&second).unwrap();
        assert!(!mirror_once(&cluster, "telo", "telo-enrollment", &second).await.unwrap());
        assert_eq!(token(), b"tet_first");
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&second, "tet_second\n").unwrap();
        assert!(mirror_once(&cluster, "telo", "telo-enrollment", &second).await.unwrap());
        assert_eq!(token(), b"tet_second");
    }
}
