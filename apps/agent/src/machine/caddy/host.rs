//! **The port to whatever runs the proxy** and the ACME client on a machine. Nothing here names a container.
//! No Node twin.

use std::path::PathBuf;

use crate::driver::Session;
use crate::machine::closures::MaterialError;
use crate::machine::instances::Done;
use crate::Work;

/// What each program of others is pinned under.
pub const PROXY_ROLE: &str = "deploy-proxy";
pub const CLIENT_ROLE: &str = "acme-client";

/// One of the programs of others that this release is pinned to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Upstream {
    Proxy,
    AcmeClient,
}

impl Upstream {
    pub fn role(self) -> &'static str {
        match self {
            Self::Proxy => PROXY_ROLE,
            Self::AcmeClient => CLIENT_ROLE,
        }
    }
}

/// Of what it said, where it does not answer.
const SAID_CHARACTERS: usize = 600;

/// The end of what a program said, on one line.
pub fn end_of(text: &str) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let skipped = text.chars().count().saturating_sub(SAID_CHARACTERS);
    text.chars().skip(skipped).collect()
}

/// A directory or file of the machine, as the program sees it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Given {
    pub from: PathBuf,
    pub at: String,
    pub writable: bool,
}

/// How a proxy is run: on the machine's own network, with no right but to listen on any port.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxySpec {
    pub generation: String,
    /// What it is made of, as one text: another one is another proxy.
    pub settings: String,
    /// What [`ProxyHost::load`] answered.
    pub program: String,
    /// The command, whose first word is the program's name: a host that runs the program by its path puts it there.
    pub arguments: Vec<String>,
    pub environment: Vec<(String, String)>,
    pub user: u32,
    pub group: u32,
    pub given: Vec<Given>,
    pub memory_mib: u64,
}

/// A proxy as it is there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeenProxy {
    pub id: String,
    pub generation: String,
    pub settings: String,
    pub running: bool,
    /// It has the name a person looks for.
    pub named: bool,
}

/// One run of the ACME client, to its end.
#[derive(Debug, Clone)]
pub struct ClientSpec {
    pub program: String,
    pub arguments: Vec<String>,
    pub environment: Vec<(String, String)>,
    pub given: Vec<Given>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientEnd {
    pub code: i64,
    /// The end of what it said.
    pub said: String,
}

pub trait ProxyHost {
    /// Has a program, verified by the digest this release pins it by, and answers its name here.
    fn load<'a>(&'a self, session: &'a Session, which: Upstream) -> Work<'a, Result<String, MaterialError>>;

    fn seen(&self) -> Done<'_, Vec<SeenProxy>>;

    /// Makes and starts one, which starts again whenever it ends, and with the machine. `named` where nothing
    /// else has the name.
    fn start<'a>(&'a self, spec: &'a ProxySpec, named: bool) -> Done<'a, ()>;

    /// What it last said, for a person.
    fn said<'a>(&'a self, id: &'a str) -> Done<'a, String>;

    /// Asks it to end, ends it after its grace, and removes it.
    fn retire<'a>(&'a self, id: &'a str) -> Done<'a, ()>;

    /// Removes it at once.
    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()>;

    /// Gives it the name.
    fn name<'a>(&'a self, id: &'a str) -> Done<'a, ()>;

    /// Runs the ACME client; dropping it ends it.
    fn run_client<'a>(&'a self, spec: &'a ClientSpec) -> Done<'a, ClientEnd>;

    /// Removes what an earlier run left of the ACME client.
    fn clear_clients(&self) -> Done<'_, ()>;
}
