//! The Lease `agent` of `<prefix>-state`, which makes one agent the cluster's: taken before any driver opens,
//! renewed every `retry`, and let go of when its holder ends. Its holder that has not renewed it for its renew
//! deadline stops all work: it is shorter than the Lease's duration, and another takes the Lease only once it
//! saw it unrenewed for that duration by its own clock, so the one before has stopped by then whatever the
//! clocks say. It runs on a thread of its own, so neither a busy agent nor one between its runtimes (a teardown
//! after a run) keeps it renewed past its deadline or lets it lapse while it is held. No Node twin.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use time::macros::format_description;
use time::OffsetDateTime;
use tokio::sync::oneshot;
use tokio::time::{sleep, timeout, Instant};

use super::api::{ApiError, Cluster, Endpoint, Resource};
use super::MACHINE_LABEL;
use crate::bounds::{CLUSTER_LEASE_DURATION, CLUSTER_LEASE_RENEW_DEADLINE, CLUSTER_LEASE_RETRY};
use crate::error::Refusal;
use crate::instants::parse;

pub const LEASE: &str = "agent";

#[derive(Debug, Clone, Copy)]
pub struct Timing {
    pub duration: Duration,
    pub renew_deadline: Duration,
    pub retry: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self { duration: CLUSTER_LEASE_DURATION, renew_deadline: CLUSTER_LEASE_RENEW_DEADLINE, retry: CLUSTER_LEASE_RETRY }
    }
}

/// What its holder does once it lost the Lease, with why: it stops all work.
pub type Lost = Arc<dyn Fn(&str) + Send + Sync>;

/// The Lease of one namespace, as one holder asks for it.
pub struct Lease {
    pub namespace: String,
    /// Who asks: the pod's name and what tells this process apart from another in it.
    pub holder: String,
    /// The machine everything the agent makes is labelled with, where the identity named it yet.
    pub machine: Option<String>,
    pub timing: Timing,
    pub lost: Lost,
}

/// The Lease held: renewed until it is dropped, which lets go of it.
pub struct Holding {
    release: Option<oneshot::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Holding {
    fn drop(&mut self) {
        if let Some(release) = self.release.take() {
            // A thread that ended holds nothing to let go of.
            let _ = release.send(());
        }
        if let Some(thread) = self.thread.take() {
            // Bounded by `retry`, which is all letting go is given.
            drop(thread.join());
        }
    }
}

fn micro_time(at: OffsetDateTime) -> String {
    let form = format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:6]Z");
    at.format(form).unwrap_or_default()
}

fn now_text() -> String {
    micro_time(OffsetDateTime::now_utc())
}

fn seconds(duration: Duration) -> u64 {
    duration.as_secs() + u64::from(duration.subsec_nanos() > 0)
}

/// Whose a Lease is, `None` where nobody's.
fn holder_of(lease: &Value) -> Option<&str> {
    lease["spec"]["holderIdentity"].as_str().filter(|holder| !holder.is_empty())
}

/// How long a Lease is held without renewal: what it says, and never less than ours.
fn duration_of(lease: &Value, timing: &Timing) -> Duration {
    let said = lease["spec"]["leaseDurationSeconds"].as_u64().map(Duration::from_secs).unwrap_or_default();
    said.max(timing.duration)
}

/// Whether a Lease is held now by its own clock's account: what a look that takes nothing goes by.
pub fn held_now(lease: &Value, timing: &Timing) -> bool {
    let Some(_) = holder_of(lease) else { return false };
    let Some(renewed) = lease["spec"]["renewTime"].as_str().and_then(parse) else { return true };
    let until = renewed.saturating_add(i64::try_from(duration_of(lease, timing).as_millis()).unwrap_or(i64::MAX));
    until > crate::instants::now()
}

enum Take {
    Taken(Value),
    /// Another holds it.
    Busy(String),
}

/// A version of the Lease, and when this process first saw it.
struct Seen {
    version: String,
    at: Instant,
}

impl Lease {
    fn resource() -> Resource {
        Resource::leases()
    }

    /// Takes the Lease through `endpoint`: while another holds it, waits where `wait` says so (until the one
    /// holding it lets go or was seen unrenewed for its duration), else answers `None` at once, judging by the
    /// renewal it records.
    pub async fn take(self, endpoint: Endpoint, wait: bool) -> Result<Option<Holding>, Refusal> {
        let (answer, answered) = oneshot::channel();
        let (release, released) = oneshot::channel();
        let thread = std::thread::Builder::new()
            .name("telo-agent-lease".to_owned())
            .spawn(move || {
                let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build();
                match runtime {
                    Ok(runtime) => runtime.block_on(self.hold(endpoint, wait, answer, released)),
                    Err(error) => drop(answer.send(Err(format!("the Lease's runtime cannot be started: {error}")))),
                }
            })
            .map_err(|error| Refusal::other(format!("the Lease's thread cannot be started: {error}")))?;
        let holding = Holding { release: Some(release), thread: Some(thread) };
        match answered.await {
            Ok(Ok(true)) => Ok(Some(holding)),
            Ok(Ok(false)) => Ok(None),
            Ok(Err(why)) => Err(Refusal::other(why)),
            Err(_) => Err(Refusal::other("the Lease's thread ended before it said whether the Lease was taken")),
        }
    }

    async fn hold(
        self,
        endpoint: Endpoint,
        wait: bool,
        mut answer: oneshot::Sender<Result<bool, String>>,
        mut released: oneshot::Receiver<()>,
    ) {
        let cluster = Cluster::new(endpoint);
        let mut seen: Option<Seen> = None;
        let mut told = false;
        let (mut lease, mut renewed) = loop {
            let sent = Instant::now();
            match self.try_take(&cluster, &mut seen, !wait).await {
                Ok(Take::Taken(lease)) => break (lease, sent),
                Ok(Take::Busy(_)) if !wait => return drop(answer.send(Ok(false))),
                Ok(Take::Busy(other)) => {
                    if !told {
                        tracing::info!(holder = other, "another agent holds the cluster: this one waits for its Lease");
                        told = true;
                    }
                }
                Err(error) if !wait => return drop(answer.send(Err(format!("the Lease cannot be taken: {}", error.why())))),
                Err(error) => tracing::warn!(why = error.why(), "the Lease cannot be taken yet"),
            }
            tokio::select! {
                () = sleep(self.timing.retry) => {}
                // Nobody waits for it any more.
                () = answer.closed() => return,
            }
        };
        if answer.send(Ok(true)).is_err() {
            return self.release(&cluster, &lease).await;
        }
        loop {
            let deadline = renewed + self.timing.renew_deadline;
            let Some(left) = deadline.checked_duration_since(Instant::now()).filter(|left| !left.is_zero()) else {
                return (self.lost)("the Lease was not renewed within its deadline");
            };
            tokio::select! {
                _ = &mut released => return self.release(&cluster, &lease).await,
                () = sleep(self.timing.retry.min(left)) => {}
            }
            let Some(left) = deadline.checked_duration_since(Instant::now()).filter(|left| !left.is_zero()) else {
                return (self.lost)("the Lease was not renewed within its deadline");
            };
            let sent = Instant::now();
            match timeout(left, self.renew(&cluster, &lease)).await {
                Ok(Ok(Some(again))) => (lease, renewed) = (again, sent),
                Ok(Ok(None)) => return (self.lost)("another agent took the Lease"),
                Ok(Err(error)) => tracing::warn!(why = error.why(), "the Lease is not renewed yet"),
                Err(_) => tracing::warn!("the Lease is not renewed yet: the API server did not answer in time"),
            }
        }
    }

    fn spec(&self, transitions: u64, acquired: &str) -> Value {
        let now = now_text();
        json!({
            "holderIdentity": self.holder,
            "leaseDurationSeconds": seconds(self.timing.duration),
            "acquireTime": acquired,
            "renewTime": now,
            "leaseTransitions": transitions,
        })
    }

    async fn try_take(&self, cluster: &Cluster, seen: &mut Option<Seen>, by_clock: bool) -> Result<Take, ApiError> {
        let resource = Self::resource();
        let Some(mut lease) = cluster.read(&resource, Some(&self.namespace), LEASE).await? else {
            let mut lease = json!({
                "apiVersion": resource.api_version, "kind": resource.kind,
                "metadata": { "name": LEASE, "namespace": self.namespace },
                "spec": self.spec(0, &now_text()),
            });
            if let Some(machine) = &self.machine {
                lease["metadata"]["labels"] = json!({ MACHINE_LABEL: machine });
            }
            return match cluster.create(&resource, Some(&self.namespace), &lease).await {
                Ok(created) => Ok(Take::Taken(created)),
                Err(error) if error.is_conflict() => Ok(Take::Busy("another agent".to_owned())),
                Err(error) => Err(error),
            };
        };
        let other = holder_of(&lease).filter(|holder| *holder != self.holder).map(str::to_owned);
        if let Some(other) = &other {
            let version = lease["metadata"]["resourceVersion"].as_str().unwrap_or_default().to_owned();
            if seen.as_ref().is_none_or(|seen| seen.version != version) {
                *seen = Some(Seen { version, at: Instant::now() });
            }
            let live = match by_clock {
                true => held_now(&lease, &self.timing),
                false => seen.as_ref().is_some_and(|seen| seen.at.elapsed() < duration_of(&lease, &self.timing)),
            };
            if live {
                return Ok(Take::Busy(other.clone()));
            }
        }
        let transitions = lease["spec"]["leaseTransitions"].as_u64().unwrap_or(0) + u64::from(other.is_some());
        lease["spec"] = self.spec(transitions, &now_text());
        match cluster.replace(&resource, Some(&self.namespace), &lease).await {
            Ok(taken) => Ok(Take::Taken(taken)),
            Err(error) if error.is_conflict() => Ok(Take::Busy("another agent".to_owned())),
            Err(error) => Err(error),
        }
    }

    /// The Lease renewed, or `None` where another holds it now.
    async fn renew(&self, cluster: &Cluster, lease: &Value) -> Result<Option<Value>, ApiError> {
        let resource = Self::resource();
        let mut renewed = lease.clone();
        renewed["spec"]["renewTime"] = json!(now_text());
        match cluster.replace(&resource, Some(&self.namespace), &renewed).await {
            Ok(renewed) => Ok(Some(renewed)),
            // A renewal whose answer was lost changed its version: it is ours still, or another's.
            Err(error) if error.is_conflict() || error.is_not_found() => {
                let Some(there) = cluster.read(&resource, Some(&self.namespace), LEASE).await? else { return Ok(None) };
                match holder_of(&there) == Some(self.holder.as_str()) {
                    true => Ok(Some(there)),
                    false => Ok(None),
                }
            }
            Err(error) => Err(error),
        }
    }

    /// Lets go of the Lease, so the next holder need not wait out its duration.
    async fn release(&self, cluster: &Cluster, lease: &Value) {
        let mut released = lease.clone();
        released["spec"]["holderIdentity"] = json!("");
        released["spec"]["renewTime"] = json!(now_text());
        let resource = Self::resource();
        let let_go = cluster.replace(&resource, Some(&self.namespace), &released);
        match timeout(self.timing.retry, let_go).await {
            Ok(Ok(_)) => {}
            Ok(Err(error)) => tracing::warn!(why = error.why(), "the Lease is not let go of: the next agent waits it out"),
            Err(_) => tracing::warn!("the Lease is not let go of in time: the next agent waits it out"),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::super::fake_cluster::FakeCluster;
    use super::*;

    const NAMESPACE: &str = "telo-state";

    fn timing() -> Timing {
        Timing {
            duration: Duration::from_millis(1200),
            renew_deadline: Duration::from_millis(600),
            retry: Duration::from_millis(100),
        }
    }

    /// When each holder lost the Lease.
    #[derive(Clone, Default)]
    struct Losses(Arc<Mutex<Vec<(String, std::time::Instant)>>>);

    impl Losses {
        fn lease(&self, holder: &str) -> Lease {
            let losses = self.0.clone();
            let who = holder.to_owned();
            Lease {
                namespace: NAMESPACE.to_owned(),
                holder: holder.to_owned(),
                machine: Some("m1".to_owned()),
                timing: timing(),
                lost: Arc::new(move |_| losses.lock().unwrap().push((who.clone(), std::time::Instant::now()))),
            }
        }

        fn of(&self, holder: &str) -> Option<std::time::Instant> {
            self.0.lock().unwrap().iter().find(|(who, _)| who == holder).map(|(_, at)| *at)
        }
    }

    /// Letting go blocks the thread that drops it until the API server answered: the fake one answers apart.
    fn cluster() -> FakeCluster {
        let fake = FakeCluster::start_apart();
        let namespace = json!({ "apiVersion": "v1", "kind": "Namespace", "metadata": { "name": NAMESPACE } });
        fake.put(&Resource::namespaces(), None, namespace);
        fake
    }

    #[tokio::test]
    async fn one_agent_holds_the_lease_and_another_takes_it_only_once_it_is_let_go_of() {
        let fake = cluster();
        let losses = Losses::default();
        let first = losses.lease("a").take(fake.endpoint_as("a"), true).await.unwrap().unwrap();
        // While it is renewed, nobody else has it, by looking or by waiting.
        assert!(losses.lease("b").take(fake.endpoint_as("b"), false).await.unwrap().is_none());
        let waiting = losses.lease("b").take(fake.endpoint_as("b"), true);
        tokio::pin!(waiting);
        assert!(timeout(timing().duration * 2, &mut waiting).await.is_err(), "taken while it was renewed");
        let lease = fake.object(&Resource::leases(), Some(NAMESPACE), LEASE).unwrap();
        assert_eq!(lease["spec"]["holderIdentity"], "a");
        drop(first);
        let started = Instant::now();
        let second = waiting.await.unwrap().unwrap();
        // Let go of, it is taken at the next try, not after its duration.
        assert!(started.elapsed() < timing().duration, "{:?}", started.elapsed());
        assert_eq!(fake.object(&Resource::leases(), Some(NAMESPACE), LEASE).unwrap()["spec"]["holderIdentity"], "b");
        drop(second);
        assert_eq!(losses.0.lock().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn a_holder_cut_off_from_the_api_server_stops_before_another_takes_the_lease() {
        let fake = cluster();
        let losses = Losses::default();
        let held = losses.lease("a").take(fake.endpoint_as("a"), true).await.unwrap().unwrap();
        let waiting = tokio::spawn(losses.lease("b").take(fake.endpoint_as("b"), true));
        tokio::time::sleep(timing().retry * 3).await;
        let cut = std::time::Instant::now();
        fake.cut_off("a");
        let taken = waiting.await.unwrap().unwrap().unwrap();
        let taken_at = std::time::Instant::now();
        let stopped = losses.of("a").expect("the holder that was cut off stopped");
        assert!(stopped < taken_at, "it stopped after the other took the Lease");
        assert!(stopped.duration_since(cut) <= timing().renew_deadline + timing().retry);
        assert!(taken_at.duration_since(cut) >= timing().duration - timing().renew_deadline);
        assert_eq!(fake.object(&Resource::leases(), Some(NAMESPACE), LEASE).unwrap()["spec"]["leaseTransitions"], 1);
        drop((held, taken));
    }
}
