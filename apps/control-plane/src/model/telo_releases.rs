//! The telo releases there are to run on. No Node twin.

use std::cmp::Ordering;
use std::future::Future;
use std::pin::Pin;

use telorun_release_signature::{compare_semver, is_semver};

use crate::error::Failure;
use crate::store::leases::{guard, Lease};
use crate::store::records::{insert, select};
use crate::store::{Store, Tx};
use crate::{in_write, record, values};

/// Where the published releases are listed.
pub trait ReleaseIndex: Send + Sync {
    /// Versions, in any order; why they could not be listed otherwise.
    fn versions(&self) -> Pin<Box<dyn Future<Output = Result<Vec<String>, String>> + Send + '_>>;
}

record! {
    pub struct TeloReleaseRow of "telo_releases" {
        version: String,
        kernels_json: String,
        published: bool,
        stored: bool,
        envelope: Option<String>,
    }
}

const KERNELS: &str = "[\"node\"]";

/// Every known release, newest first.
pub async fn telo_releases(tx: &Tx<'_>) -> Result<Vec<TeloReleaseRow>, Failure> {
    let mut rows: Vec<TeloReleaseRow> = select(tx, "", values![]).await?;
    rows.sort_by(|left, right| compare_semver(&right.version, &left.version).unwrap_or(Ordering::Equal));
    Ok(rows)
}

/// The lowest release there is to run on; `None` while none is known.
pub async fn minimum_telo(tx: &Tx<'_>) -> Result<Option<String>, Failure> {
    Ok(telo_releases(tx).await?.pop().map(|row| row.version))
}

pub fn is_below(version: &str, other: &str) -> bool {
    compare_semver(version, other) == Some(Ordering::Less)
}

/// Keeps a release's signed envelope: it is known from then on, published or not.
pub async fn keep_envelope(store: &Store, version: &str, envelope: &str) -> Result<(), Failure> {
    in_write!(store, tx => keep_envelope_in(&tx, version, envelope).await)
}

/// [`keep_envelope`], in a transaction of the caller's.
pub async fn keep_envelope_in(tx: &Tx<'_>, version: &str, envelope: &str) -> Result<(), Failure> {
    let row = TeloReleaseRow {
        version: version.to_owned(),
        kernels_json: KERNELS.to_owned(),
        published: false,
        stored: false,
        envelope: Some(envelope.to_owned()),
    };
    insert(tx, &row, "ON CONFLICT (version) DO UPDATE SET envelope = excluded.envelope").await?;
    Ok(())
}

/// Records what is published now. One whose envelope is held here stays known when it is not.
pub async fn record_published(store: &Store, lease: &Lease, versions: &[String]) -> Result<(), Failure> {
    in_write!(store, tx => {
        guard(&tx, lease).await?;
        let known: Vec<TeloReleaseRow> = select(&tx, "", values![]).await?;
        for version in versions.iter().filter(|version| is_release(version)) {
            match known.iter().find(|row| &row.version == version) {
                None => {
                    let row = TeloReleaseRow {
                        version: version.clone(),
                        kernels_json: KERNELS.to_owned(),
                        published: true,
                        stored: false,
                        envelope: None,
                    };
                    insert(&tx, &row, "ON CONFLICT (version) DO NOTHING").await?;
                }
                Some(row) if !row.published => {
                    tx.run("UPDATE telo_releases SET published = 1 WHERE version = ?", values![version]).await?;
                }
                Some(_) => {}
            }
        }
        for row in known.iter().filter(|row| row.published && !versions.contains(&row.version)) {
            let sql = match row.envelope.is_some() {
                true => "UPDATE telo_releases SET published = 0 WHERE version = ?",
                false => "DELETE FROM telo_releases WHERE version = ?",
            };
            tx.run(sql, values![&row.version]).await?;
        }
        Ok(())
    })
}

/// `0.150.0` or `0.150.0-rc.2`: a registry may hold other tags.
fn is_release(version: &str) -> bool {
    let candidate = version.split_once('-').is_none_or(|(_, rest)| rest.starts_with("rc."));
    is_semver(version) && candidate && !version.contains('+')
}
