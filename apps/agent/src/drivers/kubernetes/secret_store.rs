//! Documents kept as Secrets of one namespace (`<prefix>-state`), each whole or not there, whatever is killed
//! when. A document `(collection, id)` is one mutable **pointer** Secret: it holds the document inline where it
//! fits, otherwise the digests of immutable **content** Secrets (`immutable: true`, named by the pointer and the
//! digest), each under the API server's size of a Secret. A write creates the content first (one that exists is
//! already right), then updates the pointer once, preconditioned on the `resourceVersion` this store last saw:
//! that update is the commit, so a writer that is not the one holding the cluster fails there. Content no
//! pointer names is collected after each commit and at the start, never content a pointer names. The store never
//! reads what a document says. The ledger is its first user (`ClusterLedger`); the agent's own state is another,
//! the collection `agent` (`state.rs`). One store serves a namespace: another's `open` would collect content a
//! write of this one has yet to commit.
//! No Node twin.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Value};

use super::api::{ApiError, Cluster, Resource};
use super::{INSTALL_LABEL, MACHINE_LABEL, ROLE_LABEL};
use crate::bounds::SECRET_PART_BYTES;
use crate::driver::Faults;
use crate::ledger::{Kind, Ledger, LedgerError};
use crate::Work;

const PART_LABEL: &str = "deploy.telo.run/part";
const COLLECTION_LABEL: &str = "deploy.telo.run/collection";
/// On content, the pointer it belongs to.
const POINTER_LABEL: &str = "deploy.telo.run/pointer";
const ID_ANNOTATION: &str = "deploy.telo.run/id";
/// On a pointer whose document is in content Secrets: their digests, in order, comma-separated.
const PARTS_ANNOTATION: &str = "deploy.telo.run/parts";
const DOCUMENT_KEY: &str = "document";
const CONTENT_KEY: &str = "content";

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, bytes);
    digest.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The pointer of a document: its collection and what its id hashes to, since an id is no Secret name.
fn pointer_name(collection: &str, id: &str) -> String {
    format!("{collection}-{}", &sha256_hex(id.as_bytes())[..40])
}

fn content_name(pointer: &str, digest: &str) -> String {
    format!("{pointer}-{digest}")
}

pub struct SecretStore {
    cluster: Rc<Cluster>,
    namespace: String,
    machine: String,
    install: String,
    faults: Faults,
    /// Each pointer's `resourceVersion` as this store last saw it.
    versions: RefCell<BTreeMap<String, String>>,
    /// One write or removal at a time, so that a collection never takes content a write has yet to commit.
    turn: tokio::sync::Mutex<()>,
}

impl SecretStore {
    /// The store in `namespace`, made where it is not there, with what a kill left unnamed collected.
    pub async fn open(cluster: Rc<Cluster>, namespace: &str, machine: &str, install: &str, faults: Faults) -> Result<Self, ApiError> {
        let store = Self::unopened(cluster, namespace, machine, install, faults);
        store.ensure_namespace().await?;
        store.collect_all().await?;
        Ok(store)
    }

    /// The store as it is, with nothing made or collected: what reads a document before it is known whose the
    /// store is.
    pub fn unopened(cluster: Rc<Cluster>, namespace: &str, machine: &str, install: &str, faults: Faults) -> Self {
        Self {
            cluster,
            namespace: namespace.to_owned(),
            machine: machine.to_owned(),
            install: install.to_owned(),
            faults,
            versions: RefCell::default(),
            turn: tokio::sync::Mutex::default(),
        }
    }

    async fn ensure_namespace(&self) -> Result<(), ApiError> {
        let namespace = json!({
            "apiVersion": "v1", "kind": "Namespace",
            "metadata": {
                "name": self.namespace,
                "labels": {
                    MACHINE_LABEL: self.machine, INSTALL_LABEL: self.install, ROLE_LABEL: "state",
                    "pod-security.kubernetes.io/enforce": "restricted",
                },
            },
        });
        // Applied, so one made before it was known whose it is carries the machine too.
        self.cluster.apply(&Resource::namespaces(), &namespace).await.map(drop)
    }

    fn secrets() -> Resource {
        Resource::secrets()
    }

    fn selector(&self, part: &str, more: &[(&str, &str)]) -> String {
        let mut terms = vec![format!("{MACHINE_LABEL}={}", self.machine), format!("{PART_LABEL}={part}")];
        terms.extend(more.iter().map(|(key, value)| format!("{key}={value}")));
        terms.join(",")
    }

    fn remember(&self, pointer: &Value) {
        let metadata = &pointer["metadata"];
        if let (Some(name), Some(version)) = (metadata["name"].as_str(), metadata["resourceVersion"].as_str()) {
            self.versions.borrow_mut().insert(name.to_owned(), version.to_owned());
        }
    }

    /// The ids of a collection's documents.
    pub async fn ids(&self, collection: &str) -> Result<Vec<String>, ApiError> {
        let selector = self.selector("pointer", &[(COLLECTION_LABEL, collection)]);
        let listed = self.cluster.list_metadata(&Self::secrets(), Some(&self.namespace), &selector).await?;
        let mut ids = Vec::new();
        for pointer in &listed.items {
            self.remember(pointer);
            if let Some(id) = pointer["metadata"]["annotations"][ID_ANNOTATION].as_str() {
                ids.push(id.to_owned());
            }
        }
        Ok(ids)
    }

    /// Every document of every collection, as `(collection, id)`.
    pub async fn documents(&self) -> Result<Vec<(String, String)>, ApiError> {
        let listed = self.cluster.list_metadata(&Self::secrets(), Some(&self.namespace), &self.selector("pointer", &[])).await?;
        let mut documents = Vec::new();
        for pointer in &listed.items {
            self.remember(pointer);
            let metadata = &pointer["metadata"];
            if let (Some(collection), Some(id)) =
                (metadata["labels"][COLLECTION_LABEL].as_str(), metadata["annotations"][ID_ANNOTATION].as_str())
            {
                documents.push((collection.to_owned(), id.to_owned()));
            }
        }
        Ok(documents)
    }

    /// A document, whole, or `None`.
    pub async fn read(&self, collection: &str, id: &str) -> Result<Option<Vec<u8>>, String> {
        let name = pointer_name(collection, id);
        let pointer =
            self.cluster.read(&Self::secrets(), Some(&self.namespace), &name).await.map_err(|error| error.why())?;
        let Some(pointer) = pointer else {
            self.versions.borrow_mut().remove(&name);
            return Ok(None);
        };
        self.remember(&pointer);
        let at = format!("{collection}/{id}");
        if pointer["metadata"]["annotations"][ID_ANNOTATION].as_str() != Some(id) {
            return Err(format!("{at}: its pointer {name} is another document's"));
        }
        if let Some(document) = pointer["data"][DOCUMENT_KEY].as_str() {
            return STANDARD.decode(document).map(Some).map_err(|_| format!("{at}: its pointer does not read"));
        }
        let parts = pointer["metadata"]["annotations"][PARTS_ANNOTATION].as_str().unwrap_or_default();
        let mut document = Vec::new();
        for digest in parts.split(',').filter(|digest| !digest.is_empty()) {
            let content = content_name(&name, digest);
            let read = self.cluster.read(&Self::secrets(), Some(&self.namespace), &content).await;
            let Some(secret) = read.map_err(|error| error.why())? else {
                return Err(format!("{at}: its content {content} is not there"));
            };
            let bytes = secret["data"][CONTENT_KEY].as_str().and_then(|data| STANDARD.decode(data).ok());
            let bytes = bytes.ok_or_else(|| format!("{at}: its content {content} does not read"))?;
            if sha256_hex(&bytes) != digest {
                return Err(format!("{at}: its content {content} is not what its digest says"));
            }
            document.extend_from_slice(&bytes);
        }
        Ok(Some(document))
    }

    /// Writes a document whole: its content, then its pointer, which commits it.
    pub async fn write(&self, collection: &str, id: &str, document: &[u8]) -> Result<(), String> {
        let turn = self.turn.lock().await;
        let name = pointer_name(collection, id);
        let mut digests = Vec::new();
        if document.len() > SECRET_PART_BYTES {
            for part in document.chunks(SECRET_PART_BYTES) {
                let digest = sha256_hex(part);
                let content = json!({
                    "apiVersion": "v1", "kind": "Secret", "type": "Opaque", "immutable": true,
                    "metadata": {
                        "name": content_name(&name, &digest),
                        "namespace": self.namespace,
                        "labels": { MACHINE_LABEL: self.machine, PART_LABEL: "content", POINTER_LABEL: name },
                    },
                    "data": { CONTENT_KEY: STANDARD.encode(part) },
                });
                match self.cluster.create(&Self::secrets(), Some(&self.namespace), &content).await {
                    Ok(_) => {}
                    Err(error) if error.is_conflict() => {}
                    Err(error) => return Err(error.why()),
                }
                digests.push(digest);
            }
        }
        self.faults.reached("ledger.pointer").await;
        let mut pointer = json!({
            "apiVersion": "v1", "kind": "Secret", "type": "Opaque",
            "metadata": {
                "name": name,
                "namespace": self.namespace,
                "labels": { MACHINE_LABEL: self.machine, PART_LABEL: "pointer", COLLECTION_LABEL: collection },
                "annotations": { ID_ANNOTATION: id },
            },
        });
        match digests.is_empty() {
            true => pointer["data"] = json!({ DOCUMENT_KEY: STANDARD.encode(document) }),
            false => pointer["metadata"]["annotations"][PARTS_ANNOTATION] = json!(digests.join(",")),
        }
        self.commit(&name, collection, id, pointer).await?;
        let named: BTreeSet<String> = digests.iter().map(|digest| content_name(&name, digest)).collect();
        self.collect(&name, &named).await.map_err(|error| error.why())?;
        drop(turn);
        Ok(())
    }

    /// The one update that makes a write true, against the pointer as this store last saw it.
    async fn commit(&self, name: &str, collection: &str, id: &str, mut pointer: Value) -> Result<(), String> {
        let secrets = Self::secrets();
        let known = self.versions.borrow().get(name).cloned();
        let known = match known {
            Some(version) => Some(version),
            None => {
                let read =
                    self.cluster.read(&secrets, Some(&self.namespace), name).await.map_err(|error| error.why())?;
                read.and_then(|there| there["metadata"]["resourceVersion"].as_str().map(str::to_owned))
            }
        };
        let written = match known {
            Some(version) => {
                pointer["metadata"]["resourceVersion"] = json!(version);
                self.cluster.replace(&secrets, Some(&self.namespace), &pointer).await
            }
            None => self.cluster.create(&secrets, Some(&self.namespace), &pointer).await,
        };
        match written {
            Ok(written) => {
                self.remember(&written);
                Ok(())
            }
            // The version seen stays: every later write of this store is refused as well.
            Err(error) if error.is_conflict() || error.is_not_found() => Err(format!(
                "{collection}/{id} was written by another agent since this one read it: this agent no longer holds \
                     the cluster"
            )),
            Err(error) => Err(error.why()),
        }
    }

    /// Removes a document: its pointer, then its content.
    pub async fn remove(&self, collection: &str, id: &str) -> Result<(), String> {
        let turn = self.turn.lock().await;
        let name = pointer_name(collection, id);
        let known = self.versions.borrow().get(&name).cloned();
        let known = match known {
            Some(version) => Some(version),
            None => {
                let read = self.cluster.read(&Self::secrets(), Some(&self.namespace), &name).await;
                let read = read.map_err(|error| error.why())?;
                read.and_then(|there| there["metadata"]["resourceVersion"].as_str().map(str::to_owned))
            }
        };
        let removed = match &known {
            Some(version) => self.cluster.delete(&Self::secrets(), Some(&self.namespace), &name, Some(version)).await,
            None => Ok(()),
        };
        match removed {
            Ok(()) => {}
            Err(error) if error.is_conflict() => {
                return Err(format!(
                    "{collection}/{id} was written by another agent since this one read it: this agent no longer holds \
                     the cluster"
                ));
            }
            Err(error) => return Err(error.why()),
        }
        self.versions.borrow_mut().remove(&name);
        self.collect(&name, &BTreeSet::new()).await.map_err(|error| error.why())?;
        drop(turn);
        Ok(())
    }

    /// Removes the content of a pointer that is not `named`.
    async fn collect(&self, pointer: &str, named: &BTreeSet<String>) -> Result<(), ApiError> {
        let selector = self.selector("content", &[(POINTER_LABEL, pointer)]);
        let contents = self.cluster.list_metadata(&Self::secrets(), Some(&self.namespace), &selector).await?;
        for content in &contents.items {
            let name = content["metadata"]["name"].as_str().unwrap_or_default();
            if !named.contains(name) {
                self.cluster.delete(&Self::secrets(), Some(&self.namespace), name, None).await?;
            }
        }
        Ok(())
    }

    /// Removes every content no pointer names: what a write killed before its commit left.
    async fn collect_all(&self) -> Result<(), ApiError> {
        let secrets = Self::secrets();
        let pointers =
            self.cluster.list_metadata(&secrets, Some(&self.namespace), &self.selector("pointer", &[])).await?;
        let mut named = BTreeSet::new();
        for pointer in &pointers.items {
            self.remember(pointer);
            let name = pointer["metadata"]["name"].as_str().unwrap_or_default();
            let parts = pointer["metadata"]["annotations"][PARTS_ANNOTATION].as_str().unwrap_or_default();
            named.extend(parts.split(',').filter(|digest| !digest.is_empty()).map(|digest| content_name(name, digest)));
        }
        let contents =
            self.cluster.list_metadata(&secrets, Some(&self.namespace), &self.selector("content", &[])).await?;
        for content in &contents.items {
            let name = content["metadata"]["name"].as_str().unwrap_or_default();
            if !named.contains(name) {
                self.cluster.delete(&secrets, Some(&self.namespace), name, None).await?;
            }
        }
        Ok(())
    }
}

/// The ledger, one collection of the store per kind of document.
pub struct ClusterLedger(pub Rc<SecretStore>);

impl Ledger for ClusterLedger {
    fn ids(&self, kind: Kind) -> Work<'_, Result<Vec<String>, LedgerError>> {
        Box::pin(async move { self.0.ids(kind.as_str()).await.map_err(|error| LedgerError(error.why())) })
    }

    fn read<'a>(&'a self, kind: Kind, id: &'a str) -> Work<'a, Result<Option<Vec<u8>>, LedgerError>> {
        Box::pin(async move { self.0.read(kind.as_str(), id).await.map_err(LedgerError) })
    }

    fn write<'a>(&'a self, kind: Kind, id: &'a str, document: Vec<u8>) -> Work<'a, Result<(), LedgerError>> {
        Box::pin(async move { self.0.write(kind.as_str(), id, &document).await.map_err(LedgerError) })
    }

    fn remove<'a>(&'a self, kind: Kind, id: &'a str) -> Work<'a, Result<(), LedgerError>> {
        Box::pin(async move { self.0.remove(kind.as_str(), id).await.map_err(LedgerError) })
    }
}

#[cfg(test)]
mod tests {
    use std::rc::Rc;

    use tokio::sync::Notify;

    use super::super::fake_cluster::FakeCluster;
    use super::*;

    const NAMESPACE: &str = "telo-state";

    /// Bytes no part of which repeats another.
    fn document(bytes: usize, seed: u64) -> Vec<u8> {
        let mut state = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1;
        (0..bytes)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                state as u8
            })
            .collect()
    }

    async fn open(fake: &FakeCluster, faults: Faults) -> SecretStore {
        SecretStore::open(fake.cluster(), NAMESPACE, "m1", "acme", faults).await.unwrap()
    }

    fn contents(fake: &FakeCluster) -> BTreeSet<String> {
        let names = fake.names(&Resource::secrets(), Some(NAMESPACE));
        let pointer = pointer_name("environments", "env_0000000000000001");
        names.into_iter().filter(|name| name.starts_with(&format!("{pointer}-"))).collect()
    }

    #[tokio::test]
    async fn a_large_document_is_kept_in_parts_and_read_whole() {
        let fake = FakeCluster::start().await;
        let ledger = ClusterLedger(Rc::new(open(&fake, Faults::default()).await));
        let large = document(5 * 1024 * 1024, 7);
        ledger.write(Kind::Environment, "env_0000000000000001", large.clone()).await.unwrap();
        assert_eq!(ledger.read(Kind::Environment, "env_0000000000000001").await.unwrap().unwrap(), large);
        assert_eq!(contents(&fake).len(), 10);
        let small = b"{\"generation\":2}".to_vec();
        ledger.write(Kind::Environment, "env_0000000000000001", small.clone()).await.unwrap();
        assert_eq!(ledger.read(Kind::Environment, "env_0000000000000001").await.unwrap().unwrap(), small);
        // What the document no longer names is gone with the commit.
        assert!(contents(&fake).is_empty());
        ledger.remove(Kind::Environment, "env_0000000000000001").await.unwrap();
        assert_eq!(ledger.read(Kind::Environment, "env_0000000000000001").await.unwrap(), None);
        assert_eq!(ledger.ids(Kind::Environment).await.unwrap(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn a_write_killed_before_its_commit_leaves_the_document_before_and_its_content_is_collected() {
        let fake = FakeCluster::start().await;
        let first = document(1024 * 1024 + 1, 1);
        open(&fake, Faults::default()).await.write("environments", "env_0000000000000001", &first).await.unwrap();
        let kept = contents(&fake);
        let reached = Rc::new(Notify::new());
        let at = Rc::clone(&reached);
        let killed = open(
            &fake,
            Faults::at(move |point| {
                point == "ledger.pointer" && {
                    at.notify_one();
                    true
                }
            }),
        )
        .await;
        let second = document(3 * 1024 * 1024, 2);
        tokio::select! {
            _ = killed.write("environments", "env_0000000000000001", &second) => panic!("the write went past its fault"),
            () = reached.notified() => {}
        }
        drop(killed);
        assert!(contents(&fake).len() > kept.len());
        let started = open(&fake, Faults::default()).await;
        assert_eq!(started.read("environments", "env_0000000000000001").await.unwrap().unwrap(), first);
        assert_eq!(contents(&fake), kept);
    }

    #[tokio::test]
    async fn a_writer_that_another_wrote_after_is_refused_at_its_commit() {
        let fake = FakeCluster::start().await;
        let stale = open(&fake, Faults::default()).await;
        stale.write("runs", "env_0000000000000001", b"one").await.unwrap();
        let holder = open(&fake, Faults::default()).await;
        holder.write("runs", "env_0000000000000001", b"two").await.unwrap();
        let refused = stale.write("runs", "env_0000000000000001", b"three").await.unwrap_err();
        assert!(refused.contains("no longer holds the cluster"), "{refused}");
        assert!(stale.remove("runs", "env_0000000000000001").await.is_err());
        assert_eq!(holder.read("runs", "env_0000000000000001").await.unwrap().unwrap(), b"two");
    }

    #[tokio::test]
    async fn a_thousand_documents_are_listed_in_pages() {
        let fake = FakeCluster::start().await;
        let store = open(&fake, Faults::default()).await;
        for at in 0..1000 {
            store.write("volumes", &format!("vol_{at:016}"), b"{}").await.unwrap();
        }
        let before = fake.pages_read();
        let mut ids = store.ids("volumes").await.unwrap();
        ids.sort();
        assert_eq!(ids.len(), 1000);
        assert_eq!(ids[999], "vol_0000000000000999");
        assert_eq!(fake.pages_read() - before, 2);
        assert!(store.ids("environments").await.unwrap().is_empty());
    }
}
