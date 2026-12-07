//! The edge's proxy on this computer: the bundled Caddy as a contained child, on the machine's own files, so a
//! path the proxy is given is put in place of where it would see it, and started again whenever it ends by
//! itself. No ACME client: the edge listens on loopback in plain HTTP and obtains no certificate. No Node twin.

use std::cell::RefCell;
use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;
use std::process::Stdio;
use std::rc::Rc;
use std::time::{Duration, Instant};

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::{mpsc, watch};
use tokio::task::spawn_local;

use crate::bounds::{ENGINE_IDLE, PROXY_GRACE, PROXY_PAUSE};
use crate::driver::Session;
use crate::machine::caddy::host::{end_of, ClientEnd, ClientSpec, Given, ProxyHost, ProxySpec, SeenProxy, Upstream};
use crate::machine::caddy::proxy_files::ProxyFiles;
use crate::machine::closures::MaterialError;
use crate::machine::instances::{Done, EngineError};
use crate::platform::containment::{Input, Owner};
use crate::Work;

/// What a proxy said last, for a person.
const SAID_LINES: usize = 40;
/// Where its own data and resumed configuration are, as Caddy reads them from its environment.
const DATA_AT: &str = "/data";
const CONFIG_AT: &str = "/config";

/// One proxy this program started.
struct Proxied {
    settings: String,
    named: bool,
    /// Turns false once it is to run no more; dropping it ends the proxy.
    wanted: watch::Sender<bool>,
    running: Rc<std::cell::Cell<bool>>,
    said: Rc<RefCell<VecDeque<String>>>,
    gone: watch::Receiver<bool>,
}

pub struct NativeProxy {
    owner: Owner,
    caddy: PathBuf,
    files: ProxyFiles,
    proxies: RefCell<BTreeMap<String, Proxied>>,
}

impl NativeProxy {
    pub fn new(owner: Owner, caddy: PathBuf, files: &ProxyFiles) -> Self {
        Self { owner, caddy, files: files.clone(), proxies: RefCell::default() }
    }

    /// Ends one, gracefully for `grace`, and forgets it.
    async fn end(&self, id: &str, grace: Duration) -> Result<(), EngineError> {
        let Some(proxied) = self.proxies.borrow_mut().remove(id) else { return Ok(()) };
        let mut gone = proxied.gone.clone();
        if proxied.wanted.send(false).is_err() {
            tracing::warn!(%id, "the proxy's task was gone before it was asked to end");
        }
        let ended = tokio::time::timeout(grace + ENGINE_IDLE, gone.wait_for(|gone| *gone)).await;
        drop(proxied);
        ended.map_err(|_| EngineError::Unavailable(format!("the proxy {id} did not end"))).map(drop)
    }
}

/// `text` with a path the proxy is given in place of where it would see it.
fn placed(text: &str, given: &[Given]) -> String {
    for of in given {
        if let Some(rest) = text.strip_prefix(&of.at) {
            if rest.is_empty() || rest.starts_with('/') {
                return format!("{}{rest}", of.from.display());
            }
        }
    }
    text.to_owned()
}

impl ProxyHost for NativeProxy {
    fn load<'a>(&'a self, _: &'a Session, which: Upstream) -> Work<'a, Result<String, MaterialError>> {
        let loaded = match which {
            Upstream::Proxy => Ok(self.caddy.display().to_string()),
            Upstream::AcmeClient => {
                Err(MaterialError::Unsupported("This computer's edge obtains no certificate.".to_owned()))
            }
        };
        Box::pin(std::future::ready(loaded))
    }

    fn seen(&self) -> Done<'_, Vec<SeenProxy>> {
        let proxies = self.proxies.borrow();
        let seen = proxies.iter().map(|(id, proxied)| SeenProxy {
            id: id.clone(),
            generation: id.clone(),
            settings: proxied.settings.clone(),
            running: proxied.running.get(),
            named: proxied.named,
        });
        Box::pin(std::future::ready(Ok(seen.collect())))
    }

    fn start<'a>(&'a self, spec: &'a ProxySpec, named: bool) -> Done<'a, ()> {
        Box::pin(async move {
            if self.proxies.borrow().contains_key(&spec.generation) {
                return Ok(());
            }
            let given = &spec.given;
            let arguments: Vec<String> = spec.arguments.iter().skip(1).map(|argument| placed(argument, given)).collect();
            let mut environment: Vec<(String, String)> =
                spec.environment.iter().map(|(name, value)| (name.clone(), placed(value, given))).collect();
            environment.push(("XDG_DATA_HOME".to_owned(), placed(DATA_AT, given)));
            environment.push(("XDG_CONFIG_HOME".to_owned(), placed(CONFIG_AT, given)));
            let (wanted, mut asked) = watch::channel(true);
            let (gone_sender, gone) = watch::channel(false);
            let running = Rc::new(std::cell::Cell::new(false));
            let said = Rc::new(RefCell::new(VecDeque::new()));
            let (owner, program, directory) = (self.owner.clone(), PathBuf::from(&spec.program), self.files.root().to_owned());
            let (is_running, has_said) = (Rc::clone(&running), Rc::clone(&said));
            let (first, started) = mpsc::channel::<Result<(), String>>(1);
            spawn_local(async move {
                let mut first = Some(first);
                loop {
                    let mut command = std::process::Command::new(&program);
                    command.args(&arguments).current_dir(&directory);
                    for (name, _) in std::env::vars_os() {
                        if name.to_str().is_some_and(|name| name.starts_with("TELO_")) {
                            command.env_remove(name);
                        }
                    }
                    command.envs(environment.iter().map(|(name, value)| (name, value)));
                    command.stdout(Stdio::null()).stderr(Stdio::piped());
                    let mut child = match owner.spawn(command, Input::Null) {
                        Ok(child) => child,
                        Err(error) => {
                            if let Some(first) = first.take() {
                                let _ = first.send(Err(format!("{} cannot be started: {error}", program.display()))).await;
                                break;
                            }
                            tracing::warn!(%error, "the proxy cannot be started again");
                            tokio::time::sleep(PROXY_PAUSE * 10).await;
                            continue;
                        }
                    };
                    if let Some(first) = first.take() {
                        let _ = first.send(Ok(())).await;
                    }
                    is_running.set(true);
                    if let Some(err) = child.take_stderr() {
                        let said = Rc::clone(&has_said);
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
                    let began = Instant::now();
                    let stopping = tokio::select! {
                        _ = child.wait() => false,
                        _ = asked.wait_for(|wanted| !*wanted) => true,
                    };
                    if stopping {
                        if let Err(error) = child.terminate() {
                            tracing::warn!(%error, "the proxy cannot be terminated");
                        }
                        if tokio::time::timeout(PROXY_GRACE, child.wait()).await.is_err() {
                            if let Err(error) = child.end() {
                                tracing::warn!(%error, "the proxy cannot be ended");
                            }
                            if let Err(error) = child.wait().await {
                                tracing::warn!(%error, "how the proxy ended is not known");
                            }
                        }
                    }
                    is_running.set(false);
                    if stopping || !*asked.borrow() {
                        break;
                    }
                    // Ended by itself: started again, at once unless it keeps ending.
                    if began.elapsed() < Duration::from_secs(1) {
                        tokio::time::sleep(PROXY_PAUSE * 10).await;
                    }
                }
                let _ = gone_sender.send(true);
            });
            let mut started = started;
            match started.recv().await {
                Some(Ok(())) | None => {}
                Some(Err(why)) => return Err(EngineError::Refused(why)),
            }
            let proxied = Proxied { settings: spec.settings.clone(), named, wanted, running, said, gone };
            self.proxies.borrow_mut().insert(spec.generation.clone(), proxied);
            Ok(())
        })
    }

    fn said<'a>(&'a self, id: &'a str) -> Done<'a, String> {
        let said = self.proxies.borrow().get(id).map(|proxied| proxied.said.borrow().iter().cloned().collect::<Vec<_>>());
        Box::pin(std::future::ready(Ok(end_of(&said.unwrap_or_default().join("\n")))))
    }

    fn retire<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(self.end(id, PROXY_GRACE))
    }

    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(self.end(id, Duration::ZERO))
    }

    fn name<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        let mut proxies = self.proxies.borrow_mut();
        for (of, proxied) in proxies.iter_mut() {
            proxied.named = of == id;
        }
        Box::pin(std::future::ready(Ok(())))
    }

    fn run_client<'a>(&'a self, _: &'a ClientSpec) -> Done<'a, ClientEnd> {
        let why = "This computer's edge obtains no certificate.".to_owned();
        Box::pin(std::future::ready(Err(EngineError::Refused(why))))
    }

    fn clear_clients(&self) -> Done<'_, ()> {
        Box::pin(std::future::ready(Ok(())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_the_proxy_is_given_is_put_in_place_of_where_it_would_see_it() {
        let given = vec![
            Given { from: "/home/ana/root/proxy/bootstrap.json".into(), at: "/etc/telo/bootstrap.json".into(), writable: false },
            Given { from: "/home/ana/root/proxy/data".into(), at: "/data".into(), writable: true },
        ];
        assert_eq!(placed("/etc/telo/bootstrap.json", &given), "/home/ana/root/proxy/bootstrap.json");
        assert_eq!(placed("/data/caddy", &given), "/home/ana/root/proxy/data/caddy");
        assert_eq!(placed("/database", &given), "/database");
        assert_eq!(placed("--resume", &given), "--resume");
    }
}
