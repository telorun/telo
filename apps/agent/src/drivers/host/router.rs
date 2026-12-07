//! The session router on this computer: the bundled `telo-router` as a contained child, listening on a loopback
//! port nothing else holds and controlled over its stdin and stdout, which this program alone holds. One runs at
//! a time and is never replaced while it runs. No Node twin.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, VecDeque};
use std::net::{SocketAddr, TcpListener};
use std::process::Stdio;
use std::rc::Rc;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::watch;
use tokio::task::spawn_local;

use super::HostProgram;
use crate::bounds::ENGINE_IDLE;
use crate::machine::caddy::host::end_of;
use crate::machine::instances::{Done, EngineError};
use crate::machine::ports::{free, LOOPBACK};
use crate::machine::router::{ControlStream, RouterHost, RouterProgram, RouterSpec, SeenRouter};
use crate::platform::containment::{Input, Owner};

const SAID_LINES: usize = 40;

struct Routed {
    sha256: String,
    running: Rc<Cell<bool>>,
    control: Option<ControlStream>,
    said: Rc<RefCell<VecDeque<String>>>,
    wanted: watch::Sender<bool>,
    gone: watch::Receiver<bool>,
}

pub struct HostRouter {
    owner: Owner,
    program: HostProgram,
    /// Where it listens: kept while nothing else holds it.
    address: Cell<SocketAddr>,
    routers: RefCell<BTreeMap<String, Routed>>,
}

/// A loopback port nothing listens on now.
fn any_port() -> std::io::Result<SocketAddr> {
    TcpListener::bind((LOOPBACK, 0)).and_then(|listener| listener.local_addr())
}

impl HostRouter {
    pub fn new(owner: Owner, program: HostProgram) -> std::io::Result<Self> {
        Ok(Self { owner, program, address: Cell::new(any_port()?), routers: RefCell::default() })
    }

    /// The router the bundled program is, by the SHA-256 of its bytes.
    pub fn program(program: &HostProgram) -> std::io::Result<RouterProgram> {
        Ok(RouterProgram::new(std::borrow::Cow::Owned(std::fs::read(&program.program)?)))
    }

    async fn end(&self, id: &str, grace: Duration) -> Result<(), EngineError> {
        let Some(routed) = self.routers.borrow_mut().remove(id) else { return Ok(()) };
        let mut gone = routed.gone.clone();
        if routed.wanted.send(false).is_err() {
            tracing::warn!(%id, "the session router's task was gone before it was asked to end");
        }
        let ended = tokio::time::timeout(grace + ENGINE_IDLE, gone.wait_for(|gone| *gone)).await;
        drop(routed);
        ended.map_err(|_| EngineError::Unavailable(format!("the session router {id} did not end"))).map(drop)
    }
}

impl RouterHost for HostRouter {
    fn seen(&self) -> Done<'_, Vec<SeenRouter>> {
        let routers = self.routers.borrow();
        let seen = routers.iter().map(|(id, routed)| SeenRouter {
            id: id.clone(),
            sha256: routed.sha256.clone(),
            running: routed.running.get(),
            named: true,
        });
        Box::pin(std::future::ready(Ok(seen.collect())))
    }

    fn start<'a>(&'a self, program: &'a RouterProgram, spec: &'a RouterSpec, _: bool) -> Done<'a, ()> {
        Box::pin(async move {
            let mut command = std::process::Command::new(&self.program.program);
            command.args(&self.program.arguments).args(&spec.arguments);
            command.stdout(Stdio::piped()).stderr(Stdio::piped());
            let mut child = self
                .owner
                .spawn(command, Input::Piped)
                .map_err(|error| EngineError::Refused(format!("the session router cannot be started: {error}")))?;
            let (stdin, stdout) = (child.take_stdin(), child.take_stdout());
            let (Some(stdin), Some(stdout)) = (stdin, stdout) else {
                return Err(EngineError::Refused("the session router has no control stream".to_owned()));
            };
            let said = Rc::new(RefCell::new(VecDeque::new()));
            if let Some(err) = child.take_stderr() {
                let said = Rc::clone(&said);
                spawn_local(async move {
                    let mut lines = BufReader::new(err).lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        let mut said = said.borrow_mut();
                        if said.len() == SAID_LINES {
                            said.pop_front();
                        }
                        said.push_back(line);
                    }
                });
            }
            let running = Rc::new(Cell::new(true));
            let (wanted, mut asked) = watch::channel(true);
            let (gone_sender, gone) = watch::channel(false);
            let (is_running, stop_seconds) = (Rc::clone(&running), spec.stop_seconds);
            spawn_local(async move {
                let stopping = tokio::select! {
                    _ = child.wait() => false,
                    _ = asked.wait_for(|wanted| !*wanted) => true,
                };
                if stopping {
                    if let Err(error) = child.terminate() {
                        tracing::warn!(%error, "the session router cannot be terminated");
                    }
                    if tokio::time::timeout(Duration::from_secs(stop_seconds), child.wait()).await.is_err() {
                        if let Err(error) = child.end() {
                            tracing::warn!(%error, "the session router cannot be ended");
                        }
                        if let Err(error) = child.wait().await {
                            tracing::warn!(%error, "how the session router ended is not known");
                        }
                    }
                }
                is_running.set(false);
                let _ = gone_sender.send(true);
            });
            let control = ControlStream { reader: Box::new(stdout), writer: Box::new(stdin) };
            let routed = Routed { sha256: program.sha256.clone(), running, control: Some(control), said, wanted, gone };
            self.routers.borrow_mut().insert(program.sha256.clone(), routed);
            Ok(())
        })
    }

    fn said<'a>(&'a self, id: &'a str) -> Done<'a, String> {
        let said = self.routers.borrow().get(id).map(|routed| routed.said.borrow().iter().cloned().collect::<Vec<_>>());
        Box::pin(std::future::ready(Ok(end_of(&said.unwrap_or_default().join("\n")))))
    }

    fn retire<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(self.end(id, crate::bounds::PROXY_GRACE))
    }

    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(self.end(id, Duration::ZERO))
    }

    fn name<'a>(&'a self, _: &'a str) -> Done<'a, ()> {
        Box::pin(std::future::ready(Ok(())))
    }

    fn remove_everything(&self) -> Done<'_, ()> {
        Box::pin(async move {
            let ids: Vec<String> = self.routers.borrow().keys().cloned().collect();
            for id in ids {
                self.end(&id, Duration::ZERO).await?;
            }
            Ok(())
        })
    }

    fn loopback(&self) -> Option<SocketAddr> {
        // Kept while it runs or nothing else holds it; another where somebody took it meanwhile.
        let running = self.routers.borrow().values().any(|routed| routed.running.get());
        if !running && !free(self.address.get().port()) {
            match any_port() {
                Ok(address) => self.address.set(address),
                Err(error) => tracing::warn!(%error, "a loopback port for the session router cannot be chosen; the one before is tried"),
            }
        }
        Some(self.address.get())
    }

    fn control<'a>(&'a self, sha256: &'a str) -> Done<'a, ControlStream> {
        let taken = self.routers.borrow_mut().get_mut(sha256).and_then(|routed| routed.control.take());
        let taken = taken.ok_or_else(|| EngineError::Unavailable("the session router's control stream is taken".to_owned()));
        Box::pin(std::future::ready(taken))
    }
}
