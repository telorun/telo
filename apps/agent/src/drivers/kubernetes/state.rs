//! The agent's own state in the cluster it runs in: each entry a document of the collection `agent` of the
//! Secret store of `<prefix>-state`, beside the ledger, held by the Lease `agent` there. The store is opened once
//! the identity is known, since the identity names the machine everything is labelled with: read before, written
//! first. The namespace is set up as every namespace of the agent's is — made under `restricted`, then the agent's
//! RoleBinding there — before the Lease is taken; an agent that runs answers its readiness from the moment it waits
//! for the Lease (`readiness.rs`). No Node twin.

use std::cell::{Cell, RefCell};
use std::rc::{Rc, Weak};
use std::sync::Arc;

use serde_json::json;
use tokio::net::TcpListener;

use super::api::{Cluster, Endpoint, Resource};
use super::bindings::{self, Bindings};
use super::lease::{held_now, Lease, Lost, Timing, LEASE};
use super::readiness::{Leased, Readiness, Sources, READINESS_PORT};
use super::secret_store::{ClusterLedger, SecretStore};
use super::settings::{Settings, OWN_IMAGE_VARIABLE};
use super::{INSTALL_LABEL, ROLE_LABEL};
use crate::agent_state::{StateStore, IDENTITY};
use crate::config::Config;
use crate::driver::Faults;
use crate::error::Refusal;
use crate::identity::Identity;
use crate::ledger::{Kind, Ledger};
use crate::random::random_hex;
use crate::state_lock::StateLock;
use crate::Work;

pub const COLLECTION: &str = "agent";

thread_local! {
    /// The states opened in this process, the driver's ledger taken from the one that holds its Lease: one store
    /// per namespace.
    static OPENED: RefCell<Vec<Weak<ClusterState>>> = RefCell::default();
}

pub struct ClusterState {
    cluster: Rc<Cluster>,
    namespace: String,
    /// Whose install this is, which labels the namespace and tells another's.
    settings: Settings,
    /// What reads before the store is opened.
    reader: SecretStore,
    /// Opened, its unnamed content collected, only by the holder of the Lease.
    store: RefCell<Option<Rc<SecretStore>>>,
    locked: Cell<bool>,
    faults: Faults,
    /// What the Lease is asked through, on a thread of its own.
    endpoint: Box<dyn Fn() -> Result<Endpoint, String>>,
    holder: String,
    timing: Timing,
    lost: Lost,
    /// The ClusterRole bound in the namespace before the Lease is taken, or why there is none; nothing is bound
    /// where this is `None`.
    binding: Option<Result<String, String>>,
    /// What an agent that runs answers its readiness with, and its answering once it began.
    readiness: RefCell<Option<ReadySetup>>,
    ready: RefCell<Option<Readiness>>,
}

/// What readiness is answered at and by.
pub struct ReadySetup {
    pub port: u16,
    /// Whether the driver's settings are what it opens with.
    pub settings: Result<(), String>,
    pub config: Rc<Config>,
    pub certificates: Option<std::path::PathBuf>,
}

/// The state of the cluster this pod runs in, whose holder exits once it lost the Lease.
pub async fn open(config: &Config) -> Result<Rc<dyn StateStore>, Refusal> {
    let settings = Settings::of(config).map_err(Refusal::other)?;
    settings.install().map_err(Refusal::other)?;
    let endpoint = Endpoint::in_cluster().map_err(Refusal::other)?;
    let pod = std::env::var("HOSTNAME").ok().filter(|name| !name.is_empty()).unwrap_or_else(|| "agent".to_owned());
    let lost: Lost = Arc::new(|why: &str| {
        tracing::error!(why, "this agent no longer holds the cluster: it stops all work and exits");
        std::process::exit(1)
    });
    let mut checked = settings.clone();
    checked.own_image = std::env::var(OWN_IMAGE_VARIABLE).ok().filter(|image| !image.trim().is_empty());
    let ready = ReadySetup {
        port: READINESS_PORT,
        settings: checked.required(),
        config: Rc::new(config.clone()),
        certificates: std::env::var("SSL_CERT_FILE").ok().filter(|file| !file.is_empty()).map(Into::into),
    };
    let state = ClusterState::new(
        Rc::new(Cluster::new(endpoint)),
        &settings,
        Box::new(Endpoint::in_cluster),
        format!("{pod}_{}", random_hex::<8>()?),
        Timing::default(),
        lost,
    )
    .bound_to(settings.namespace_role().map(str::to_owned))
    .answering(ready);
    Ok(opened(Rc::new(state)))
}

/// A state, known from now on to whoever looks for the one that holds its namespace's Lease.
pub fn opened(state: Rc<ClusterState>) -> Rc<ClusterState> {
    OPENED.with(|opened| {
        let mut opened = opened.borrow_mut();
        opened.retain(|state| state.strong_count() > 0);
        opened.push(Rc::downgrade(&state));
    });
    state
}

/// The state of `namespace` whose Lease this process holds: the store the driver keeps its ledger in.
pub fn held(namespace: &str) -> Option<Rc<ClusterState>> {
    OPENED.with(|opened| {
        let opened = opened.borrow();
        opened.iter().filter_map(Weak::upgrade).find(|state| state.namespace == namespace && state.locked.get())
    })
}

impl ClusterState {
    pub fn new(
        cluster: Rc<Cluster>,
        settings: &Settings,
        endpoint: Box<dyn Fn() -> Result<Endpoint, String>>,
        holder: String,
        timing: Timing,
        lost: Lost,
    ) -> Self {
        let namespace = settings.state_namespace();
        Self {
            reader: SecretStore::unopened(Rc::clone(&cluster), &namespace, "", &settings.install, Faults::default()),
            cluster,
            namespace,
            settings: settings.clone(),
            store: RefCell::default(),
            locked: Cell::new(false),
            faults: Faults::default(),
            endpoint,
            holder,
            timing,
            lost,
            binding: None,
            readiness: RefCell::default(),
            ready: RefCell::default(),
        }
    }

    /// Binds `role` in the namespace before the Lease is taken; where it is why there is none, nothing is taken.
    pub fn bound_to(mut self, role: Result<String, String>) -> Self {
        self.binding = Some(role);
        self
    }

    /// Answers readiness once it waits for the Lease.
    pub fn answering(self, ready: ReadySetup) -> Self {
        *self.readiness.borrow_mut() = Some(ready);
        self
    }

    /// Puts the agent's RoleBinding in the namespace, as in every namespace it makes, before anything is read there.
    async fn bind(&self) -> Result<(), Refusal> {
        let Some(role) = &self.binding else { return Ok(()) };
        let role = role.as_ref().map_err(|why| Refusal::other(why.clone()))?;
        let subject = bindings::subject(&self.cluster).await.map_err(Refusal::other)?;
        let namespace = self.namespace.clone();
        let bindings = Bindings::new(Rc::clone(&self.cluster), subject, role, None, move |name| name == namespace);
        let bound = bindings.ensure(&self.namespace).await;
        bound.map_err(|error| Refusal::other(format!("the agent cannot bind its role in {}: {}", self.namespace, error.why())))
    }

    /// Begins answering readiness, where it is to be answered and is not yet.
    async fn ready(&self, lease: Leased) -> Result<(), Refusal> {
        if let Some(ready) = self.ready.borrow().as_ref() {
            ready.leased(lease);
            return Ok(());
        }
        let Some(setup) = self.readiness.borrow_mut().take() else { return Ok(()) };
        let port = setup.port;
        let bound = match TcpListener::bind(("::", port)).await {
            Ok(listener) => Ok(listener),
            Err(_) => TcpListener::bind(("0.0.0.0", port)).await,
        };
        let listener = bound.map_err(|error| Refusal::other(format!("readiness cannot be answered on port {port}: {error}")))?;
        let sources = Sources {
            cluster: Rc::clone(&self.cluster),
            namespace: self.namespace.clone(),
            collection: COLLECTION,
            settings: setup.settings,
            config: setup.config,
            certificates: setup.certificates,
        };
        let readiness = Readiness::start(listener, sources);
        readiness.leased(lease);
        *self.ready.borrow_mut() = Some(readiness);
        Ok(())
    }

    /// The machine the identity names, `None` before there is one.
    async fn machine(&self) -> Result<Option<String>, String> {
        let Some(bytes) = self.reader.read(COLLECTION, IDENTITY).await? else { return Ok(None) };
        let identity = Identity::parse(&bytes).map_err(|why| format!("{IDENTITY} {why}"))?;
        Ok(Some(identity.machine))
    }

    /// The store, opened for `machine` where it is not yet. One that does not hold the Lease (a status beside the
    /// agent that runs) reads through the store as it is, and collects nothing another's write has yet to commit.
    async fn store_of(&self, machine: Option<String>) -> Result<Rc<SecretStore>, String> {
        if let Some(store) = self.store.borrow().clone() {
            return Ok(store);
        }
        let machine = match machine {
            Some(machine) => machine,
            None => self.machine().await?.ok_or_else(|| {
                format!("{} holds no identity yet, which is written before anything else", self.place())
            })?,
        };
        if !self.locked.get() {
            return Ok(Rc::new(SecretStore::unopened(Rc::clone(&self.cluster), &self.namespace, &machine, &self.settings.install, self.faults.clone())));
        }
        let opened = SecretStore::open(Rc::clone(&self.cluster), &self.namespace, &machine, &self.settings.install, self.faults.clone()).await;
        let store = Rc::new(opened.map_err(|error| error.why())?);
        *self.store.borrow_mut() = Some(Rc::clone(&store));
        Ok(store)
    }

    /// Makes the namespace where it is not there, for the Lease to be taken in; the store labels it with the
    /// machine once it is known. One another install made, or none did, is refused: this agent does not open.
    async fn ensure_namespace(&self) -> Result<(), Refusal> {
        let namespace = json!({
            "apiVersion": "v1", "kind": "Namespace",
            "metadata": {
                "name": self.namespace,
                "labels": { ROLE_LABEL: "state", INSTALL_LABEL: self.settings.install, "pod-security.kubernetes.io/enforce": "restricted" },
            },
        });
        match self.cluster.create(&Resource::namespaces(), None, &namespace).await {
            Ok(_) => Ok(()),
            Err(error) if error.is_conflict() => self.owned().await,
            Err(error) => Err(Refusal::other(format!("{} cannot be made: {}", self.namespace, error.why()))),
        }
    }
}

impl ClusterState {
    /// The namespace that was there is this install's.
    async fn owned(&self) -> Result<(), Refusal> {
        let read = self.cluster.read(&Resource::namespaces(), None, &self.namespace).await;
        let there = read.map_err(|error| Refusal::other(format!("{} cannot be read: {}", self.namespace, error.why())))?;
        match there {
            Some(namespace) => self.settings.foreign(&namespace).map_or(Ok(()), |why| Err(Refusal::other(why))),
            None => Err(Refusal::other(format!("{} was removed as it was being made", self.namespace))),
        }
    }
}

impl StateStore for ClusterState {
    fn read<'a>(&'a self, entry: &'a str) -> Work<'a, Result<Option<Vec<u8>>, String>> {
        Box::pin(async move { self.reader.read(COLLECTION, entry).await })
    }

    fn write<'a>(&'a self, entry: &'a str, bytes: &'a [u8]) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            // The identity is the first document, and says whose the store is.
            let machine = match entry == IDENTITY {
                true => Some(Identity::parse(bytes).map_err(|why| format!("{IDENTITY} {why}"))?.machine),
                false => None,
            };
            self.store_of(machine).await?.write(COLLECTION, entry, bytes).await
        })
    }

    fn remove<'a>(&'a self, entry: &'a str) -> Work<'a, Result<(), String>> {
        Box::pin(async move { self.store_of(None).await?.remove(COLLECTION, entry).await })
    }

    fn ledger(&self) -> Work<'_, Result<Rc<dyn Ledger>, Refusal>> {
        Box::pin(async move {
            let store = self.store_of(None).await.map_err(Refusal::other)?;
            Ok(Rc::new(ClusterLedger(store)) as Rc<dyn Ledger>)
        })
    }

    fn lock(&self, wait: bool) -> Work<'_, Result<Option<StateLock>, Refusal>> {
        Box::pin(async move {
            self.ensure_namespace().await?;
            self.bind().await?;
            // Only the agent that runs waits for the Lease, and answers readiness while it does.
            if wait {
                self.ready(Leased::Waiting).await?;
            }
            let machine = self.machine().await.map_err(Refusal::other)?;
            let endpoint = (self.endpoint)().map_err(Refusal::other)?;
            let lease = Lease {
                namespace: self.namespace.clone(),
                holder: self.holder.clone(),
                machine,
                timing: self.timing,
                lost: Arc::clone(&self.lost),
            };
            let held = lease.take(endpoint, wait).await?;
            self.locked.set(self.locked.get() || held.is_some());
            if wait && held.is_some() {
                self.ready(Leased::Held).await?;
            }
            Ok(held.map(|held| StateLock::lease(Box::new(held))))
        })
    }

    fn held(&self) -> Work<'_, Result<bool, Refusal>> {
        Box::pin(async move {
            let lease = self.cluster.read(&Resource::leases(), Some(&self.namespace), LEASE).await;
            let lease = lease.map_err(|error| Refusal::other(format!("the Lease cannot be read: {}", error.why())))?;
            Ok(lease.is_some_and(|lease| held_now(&lease, &self.timing)))
        })
    }

    fn forget<'a>(&'a self, purge: bool, kept: &'a [&'a str]) -> Work<'a, Result<(), Refusal>> {
        Box::pin(async move {
            let failed = |why: String| Refusal::other(format!("the agent's records cannot be removed: {why}"));
            if purge {
                let deleted = self.cluster.delete(&Resource::namespaces(), None, &self.namespace, None).await;
                return deleted.map_err(|error| failed(error.why()));
            }
            let store = self.store_of(None).await.map_err(failed)?;
            let mut documents = store.documents().await.map_err(|error| failed(error.why()))?;
            documents.retain(|(collection, id)| collection != COLLECTION || !kept.contains(&id.as_str()));
            // Its own records, then the ledger, its teardown last.
            documents.sort_by_key(|(collection, _)| (collection != COLLECTION, collection == Kind::Teardown.as_str()));
            for (collection, id) in documents {
                store.remove(&collection, &id).await.map_err(failed)?;
            }
            Ok(())
        })
    }

    fn place(&self) -> String {
        format!("Secrets of {}", self.namespace)
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use serde_json::Value;

    use super::super::fake_cluster::FakeCluster;
    use super::*;
    use crate::agent_state::{AgentState, RELEASE_KEYS, SETTINGS};
    use crate::identity::Enrolled;
    use crate::ledger::{read_document, write_document};
    use crate::teardown::{carry_out, Begun, KEPT};

    const NAMESPACE: &str = "telo-state";
    const MACHINE: &str = super::super::MACHINE_LABEL;

    fn state(fake: &FakeCluster, holder: &str) -> AgentState {
        let endpoint = fake.endpoint_as(holder);
        let (base, token) = (endpoint.base.clone(), endpoint.token.clone());
        let lost: Lost = Arc::new(|why: &str| panic!("the Lease was lost: {why}"));
        let store = ClusterState::new(
            Rc::new(Cluster::new(endpoint)),
            &Settings { install: "acme".into(), ..Settings::default() },
            Box::new(move || Ok(Endpoint { base: base.clone(), token: token.clone(), tls: None })),
            holder.to_owned(),
            Timing::default(),
            lost,
        );
        AgentState::in_store(Path::new("/nonexistent"), Rc::new(store))
    }

    fn sha256_hex(text: &str) -> String {
        let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, text.as_bytes());
        digest.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
    }

    fn secrets(fake: &FakeCluster) -> Vec<Value> {
        let names = fake.names(&Resource::secrets(), Some(NAMESPACE));
        names.iter().map(|name| fake.object(&Resource::secrets(), Some(NAMESPACE), name).unwrap()).collect()
    }

    /// An agent enrolled with the token `spent`, holding an environment, as `helm uninstall` leaves it.
    async fn enrolled(fake: &FakeCluster) -> Identity {
        let first = state(fake, "a");
        let lock = first.lock().await.unwrap();
        let mut identity = Identity::load_or_create(&first).await.unwrap();
        identity.enrolled = Some(Enrolled {
            agent_id: "agt_1".into(),
            secret: "s".into(),
            target_id: "tgt_1".into(),
            target_name: "k8s-1".into(),
            control_plane: "https://cp.acme.example".into(),
            certificates: None,
            sealing_key: "k".into(),
            token: sha256_hex("spent"),
            driver: Some("kubernetes".into()),
        });
        identity.store(&first).await.unwrap();
        first.write(SETTINGS, b"{}").await.unwrap();
        first.write(RELEASE_KEYS, b"{}").await.unwrap();
        let ledger = first.ledger().await.unwrap();
        write_document(&*ledger, Kind::Run, "env_1", &json!({ "generation": 1 })).await.unwrap();
        drop(lock);
        identity
    }

    #[tokio::test]
    async fn an_agent_installed_again_is_the_target_it_was_and_holds_what_it_held() {
        let fake = FakeCluster::start_apart();
        let before = enrolled(&fake).await;
        let machine = before.machine.clone();
        // Everything is labelled with the machine the identity names, the namespace too.
        assert!(secrets(&fake).iter().all(|secret| secret["metadata"]["labels"][MACHINE] == machine.as_str()));
        let namespace = fake.object(&Resource::namespaces(), None, NAMESPACE).unwrap();
        assert_eq!(namespace["metadata"]["labels"][MACHINE], machine.as_str());
        let again = state(&fake, "b");
        // The pod before let go of the Lease, so it is taken at once.
        let _lock = again.lock().await.unwrap();
        let identity = Identity::load(&again).await.unwrap().unwrap();
        assert_eq!(identity.machine, machine);
        let enrolled = identity.enrolled.unwrap();
        assert_eq!(enrolled.target_id, "tgt_1");
        // The token of the enrollment Secret installed again is the one already taken: it is not used again.
        assert!(crate::enrollment::took(&enrolled, "spent"));
        let ledger = again.ledger().await.unwrap();
        let held: Option<Value> = read_document(&*ledger, Kind::Run, "env_1").await.unwrap();
        assert_eq!(held, Some(json!({ "generation": 1 })));
    }

    #[tokio::test]
    async fn a_state_namespace_another_install_made_or_none_did_is_not_opened() {
        let cases = [(json!({ "deploy.telo.run/install": "rival" }), "rival"), (json!({}), "none of Telo's installs")];
        for (labels, said) in cases {
            let fake = FakeCluster::start_apart();
            fake.put(&Resource::namespaces(), None, json!({ "metadata": { "name": NAMESPACE, "labels": labels } }));
            let refused = state(&fake, "a").lock().await.err().expect("the agent does not open").to_string();
            for named in [NAMESPACE, "kubernetes.namespacePrefix", said] {
                assert!(refused.contains(named), "{named}: {refused}");
            }
        }
    }

    #[tokio::test]
    async fn an_agent_told_no_install_refuses_to_open_before_it_reaches_the_cluster() {
        let config = Config::load(Some("kubernetes: { relayService: relay }")).unwrap();
        let refused = open(&config).await.err().expect("the agent does not open").to_string();
        assert!(refused.contains("kubernetes.install"), "{refused}");
    }

    #[tokio::test]
    async fn a_look_beside_the_agent_that_runs_writes_nothing() {
        let fake = FakeCluster::start_apart();
        enrolled(&fake).await;
        let holder = state(&fake, "a");
        let _lock = holder.lock().await.unwrap();
        fake.clear_writes();
        let status = crate::status::status(&state(&fake, "b")).await.unwrap();
        assert!(status.running);
        assert_eq!(status.target.unwrap().id, "tgt_1");
        assert_eq!(fake.writes(), Vec::<String>::new());
    }

    #[tokio::test]
    async fn a_teardown_keeps_who_the_target_is_and_a_purge_removes_the_namespace_last() {
        for purge in [false, true] {
            let fake = FakeCluster::start_apart();
            enrolled(&fake).await;
            let state = state(&fake, "c");
            let lock = state.lock().await.unwrap();
            let ledger = state.ledger().await.unwrap();
            let begun = Begun { purge, tell: false, ends_agent: true };
            crate::teardown::begin(&*ledger, begun).await.unwrap();
            carry_out(&state, &*ledger, begun, lock, async |_| Ok(()), async |_| {}).await.unwrap();
            if purge {
                assert!(fake.object(&Resource::namespaces(), None, NAMESPACE).is_none());
                continue;
            }
            let mut kept: Vec<String> = secrets(&fake)
                .iter()
                .map(|secret| secret["metadata"]["annotations"]["deploy.telo.run/id"].as_str().unwrap().to_owned())
                .collect();
            kept.sort();
            assert_eq!(kept, [IDENTITY, RELEASE_KEYS]);
            assert!(KEPT.contains(&IDENTITY) && KEPT.contains(&RELEASE_KEYS));
            // Let go of, so the next install takes it at once.
            let lease = fake.object(&Resource::leases(), Some(NAMESPACE), LEASE).unwrap();
            assert_eq!(lease["spec"]["holderIdentity"], "");
        }
    }
}
