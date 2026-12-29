//! How a static-analysis command loads a manifest graph: one loader per invocation, the
//! manifest cache ahead of the OCI source, and every mutable `oci://` tag revalidated before
//! a verdict is computed from it. Mirrors `../../nodejs/src/check-session.ts`, without the
//! sealed session (this build reads no packaged executable) and without a loader memo (this
//! loader keeps none, so a copy a moved tag no longer reaches is simply not read again).

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;

use telo_analyzer::{load_graph, LoadError, LoadedGraph};
use telo_kernel::kernel::SourcesImportPort;
use telo_kernel::manifest_sources::local_file_source::LocalFileSource;
use telo_kernel::manifest_sources::local_manifest_cache_source::{resolve_entry_dir, LocalManifestCacheSource};
use telo_kernel::manifest_sources::oci_source::OciSource;
use telo_kernel::manifest_sources::origin_digests::read_origin_digests;

use crate::manifest_freshness::{revalidate_mutable_oci_refs, CacheRecorder, RecordingCacheSource, StaleCopy};
use crate::manifest_input::ManifestInput;

/// Where one input path's manifest cache lives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CacheTarget {
    pub entry_dir: PathBuf,
    pub manifests_dir: PathBuf,
}

/// `None` for an entry with no local anchor to hang a `.telo` directory off.
pub fn cache_target_for(input: &ManifestInput) -> std::io::Result<Option<CacheTarget>> {
    let entry_dir = resolve_entry_dir(&input.entry_path)?;
    Ok(match (&input.cache_root, entry_dir) {
        (Some(root), Some(entry_dir)) => Some(CacheTarget { entry_dir, manifests_dir: root.join("manifests") }),
        _ => None,
    })
}

pub struct CheckSession {
    port: SourcesImportPort,
    /// One recorder per distinct cache root, so the freshness pass can tell which manifests
    /// were served from disk and from which file.
    recorders: Vec<CacheRecorder>,
    /// The `manifests` dir of every registered root, in the same order — the freshness pass
    /// judges a cached file against the record of the root it came from.
    manifests_dirs: Vec<PathBuf>,
    /// The registry source; what its reads by tag were served files their copies.
    pub oci: OciSource,
    /// Mutable tags already probed in this invocation, so a module imported by twenty
    /// manifests is asked once.
    verified: RefCell<HashMap<String, String>>,
}

/// A cache source for every input path's cache root, ahead of the OCI source: the entries
/// are content-addressed, so a hit under any root is as good as a hit under the one this
/// path would write to, and a miss falls through unchanged.
pub fn open_session(targets: &[CacheTarget]) -> CheckSession {
    let oci = OciSource::default();
    let mut sources: Vec<Box<dyn telo_analyzer::ManifestSource>> = vec![Box::new(LocalFileSource)];
    let mut recorders = Vec::new();
    for target in targets {
        let (source, recorder) = RecordingCacheSource::new(LocalManifestCacheSource::new(
            &target.entry_dir,
            target.manifests_dir.clone(),
        ));
        sources.push(Box::new(source));
        recorders.push(recorder);
    }
    sources.push(Box::new(oci.clone()));
    CheckSession {
        port: SourcesImportPort::new(sources),
        recorders,
        manifests_dirs: targets.iter().map(|t| t.manifests_dir.clone()).collect(),
        oci,
        verified: RefCell::new(HashMap::new()),
    }
}

/// Why a graph did not load.
#[derive(Debug)]
pub enum GraphFailure {
    /// The entry itself could not be read: the load failure Node reports for the path.
    Entry(String, Option<(usize, usize)>),
    /// The entry names a construct this build cannot read.
    Refused(String),
    /// The freshness pass could not ask the registry.
    Freshness(String),
}

/// Stop reading a copy its tag no longer reaches: every cache source of the session follows
/// the tag through the digest the registry answered — the copy under it when the cache holds
/// one, the registry otherwise — for the rest of the invocation, ahead of the index on disk,
/// and the record that the old copy was served is forgotten. Nothing is removed or written:
/// the old copy stays, and the cache write after the check publishes the new copy and then
/// its index entry, so a read-only cache stays correct.
fn follow_moved_tag(stale: &StaleCopy, session: &CheckSession) {
    for recorder in &session.recorders {
        recorder.cache.follow_index(&stale.key, stale.digest.clone());
        recorder.served.borrow_mut().retain(|_, served_file| *served_file != stale.file);
    }
}

/// The graph of `entry_path`, loaded through `session` and never from a moved tag. Returns
/// the digests observed, which a cache write records against what the origin serves now.
pub fn load_fresh_graph(
    entry_path: &str,
    session: &CheckSession,
) -> Result<(LoadedGraph, BTreeMap<String, String>), GraphFailure> {
    let load = || -> Result<LoadedGraph, GraphFailure> {
        load_graph(&session.port, entry_path).map_err(|error| match error {
            LoadError::Unsupported(message) => GraphFailure::Refused(message),
            other => {
                let position = match &other {
                    LoadError::Source(failure) => failure.text_problem.map(|problem| problem.position()),
                    _ => None,
                };
                GraphFailure::Entry(other.to_string(), position)
            }
        })
    };
    let graph = load()?;
    if session.recorders.is_empty() {
        return Ok((graph, BTreeMap::new()));
    }
    let mut served: HashMap<String, String> = HashMap::new();
    for recorder in &session.recorders {
        served.extend(recorder.served.borrow().iter().map(|(url, file)| (url.clone(), file.clone())));
    }
    let origins_by_root: HashMap<String, BTreeMap<String, String>> = session
        .manifests_dirs
        .iter()
        .map(|dir| (dir.to_string_lossy().into_owned(), read_origin_digests(dir)))
        .collect();
    let mut digest_of = |reference: &str| session.oci.manifest_digest(reference);
    let freshness = revalidate_mutable_oci_refs(
        &graph,
        &served,
        &origins_by_root,
        &mut session.verified.borrow_mut(),
        &mut digest_of,
    )
    .map_err(GraphFailure::Freshness)?;
    if freshness.stale.is_empty() {
        return Ok((graph, freshness.digests));
    }
    for stale in &freshness.stale {
        follow_moved_tag(stale, session);
    }
    Ok((load()?, freshness.digests))
}
