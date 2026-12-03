//! Whether instances are healthy: `GET /readyz` answers 200 and the main port accepts connections. One loop
//! for all of them; nothing runs per instance. No Node twin.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

use telorun_http_transport::http::StatusCode;
use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient, Request};
use tokio::net::TcpStream;
use tokio::sync::{Notify, Semaphore};
use tokio::time::{sleep_until, timeout, Instant};

use crate::bounds::{HEALTH_CHECKS, HEALTH_RUNNING, HEALTH_STARTING, HEALTH_TIMEOUT};
use crate::instants::this_instant;

/// What is asked of one instance.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Asked {
    pub ready: SocketAddr,
    pub main: Option<SocketAddr>,
}

/// What it answered last.
#[derive(Debug, Clone, PartialEq)]
pub struct Answered {
    pub at: String,
    pub ready: bool,
    pub accepting: Option<bool>,
}

impl Answered {
    pub fn well(&self) -> bool {
        self.ready && self.accepting != Some(false)
    }
}

struct Watched {
    asked: Asked,
    /// Woken by another answer than the last, and while it starts by being healthy.
    wake: Rc<Notify>,
    starting: bool,
    next: Instant,
    answered: Option<Answered>,
    /// Since when it has been well without a break.
    well_since: Option<Instant>,
}

pub struct Health {
    watched: RefCell<BTreeMap<String, Watched>>,
    again: Notify,
    healthy_for: Duration,
}

impl Health {
    pub fn new(healthy_for: Duration) -> Self {
        Self { watched: RefCell::default(), again: Notify::new(), healthy_for }
    }

    /// Asks an instance from now on. A watched one of the same run goes on as it was.
    pub fn watch(&self, id: &str, asked: Asked, starting: bool, wake: &Rc<Notify>) {
        let mut watched = self.watched.borrow_mut();
        if let Some(held) = watched.get_mut(id) {
            if held.asked == asked {
                if held.starting != starting {
                    held.starting = starting;
                    held.next = held.next.min(Instant::now() + interval(starting));
                    self.again.notify_one();
                }
                return;
            }
        }
        let held =
            Watched { asked, wake: Rc::clone(wake), starting, next: Instant::now(), answered: None, well_since: None };
        watched.insert(id.to_owned(), held);
        self.again.notify_one();
    }

    /// Asks it no more: it ended, or is to.
    pub fn forget(&self, id: &str) {
        self.watched.borrow_mut().remove(id);
    }

    pub fn answered(&self, id: &str) -> Option<Answered> {
        self.watched.borrow().get(id).and_then(|watched| watched.answered.clone())
    }

    /// Whether it has been well for as long as being healthy takes.
    pub fn healthy(&self, id: &str) -> bool {
        let watched = self.watched.borrow();
        watched.get(id).and_then(|watched| watched.well_since).is_some_and(|since| since.elapsed() >= self.healthy_for)
    }

    /// Asks whatever is due, for as long as the agent runs.
    pub async fn run(self: Rc<Self>) {
        let http = HttpClient::tcp(None, EgressPolicy::open());
        let room = Arc::new(Semaphore::new(HEALTH_CHECKS));
        loop {
            let due: Vec<(String, Asked)> = {
                let mut watched = self.watched.borrow_mut();
                let now = Instant::now();
                let due = watched.iter_mut().filter(|(_, watched)| watched.next <= now);
                due.map(|(id, watched)| {
                    watched.next = now + interval(watched.starting);
                    (id.clone(), watched.asked.clone())
                })
                .collect()
            };
            for (id, asked) in due {
                // The semaphore is never closed.
                let Ok(permit) = Arc::clone(&room).acquire_owned().await else { return };
                let (health, http) = (Rc::clone(&self), http.clone());
                tokio::task::spawn_local(async move {
                    let answered = ask(&http, &asked).await;
                    health.note(&id, &asked, answered);
                    drop(permit);
                });
            }
            let next = self.watched.borrow().values().map(|watched| watched.next).min();
            let again = self.again.notified();
            match next {
                Some(next) => tokio::select! {
                    () = sleep_until(next) => {}
                    () = again => {}
                },
                None => again.await,
            }
        }
    }

    fn note(&self, id: &str, asked: &Asked, answered: Answered) {
        let mut watched = self.watched.borrow_mut();
        let Some(held) = watched.get_mut(id).filter(|held| held.asked == *asked) else { return };
        held.well_since = match answered.well() {
            true => held.well_since.or_else(|| Some(Instant::now())),
            false => None,
        };
        let other = held.answered.as_ref().is_none_or(|before| before.well() != answered.well());
        held.answered = Some(answered);
        let healthy = held.well_since.is_some_and(|since| since.elapsed() >= self.healthy_for);
        if other || (held.starting && healthy) {
            held.wake.notify_one();
        }
    }
}

fn interval(starting: bool) -> Duration {
    if starting {
        HEALTH_STARTING
    } else {
        HEALTH_RUNNING
    }
}

async fn ask(http: &HttpClient, asked: &Asked) -> Answered {
    let ready = async {
        let request = Request::get(format!("http://{}/readyz", asked.ready)).header("connection", "close");
        let Ok(request) = request.body(Body::empty()) else { return false };
        let deadlines = Deadlines { connect: HEALTH_TIMEOUT, idle: HEALTH_TIMEOUT, overall: Some(HEALTH_TIMEOUT) };
        http.send(request, deadlines).await.is_ok_and(|answer| answer.status() == StatusCode::OK)
    };
    let accepting = async {
        let connected = timeout(HEALTH_TIMEOUT, TcpStream::connect(asked.main?)).await;
        Some(matches!(connected, Ok(Ok(_))))
    };
    let (ready, accepting) = tokio::join!(ready, accepting);
    Answered { at: this_instant(), ready, accepting }
}
