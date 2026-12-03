//! Which addresses a connection may be made to. No Node twin.

use std::fmt;
use std::net::IpAddr;
use std::sync::Arc;

/// Judges the addresses of a host as a connection resolves them: the name is resolved once, every
/// address it has is judged, and the connection goes to one of those, so a name that answers
/// differently a moment later leads nowhere else.
#[derive(Clone, Default)]
pub struct EgressPolicy(Option<Arc<dyn Fn(IpAddr) -> bool + Send + Sync>>);

impl EgressPolicy {
    /// Any address.
    pub fn open() -> Self {
        Self(None)
    }

    /// Only a host whose every address `admits`, asked as each connection is made.
    pub fn admitting(admits: impl Fn(IpAddr) -> bool + Send + Sync + 'static) -> Self {
        Self(Some(Arc::new(admits)))
    }

    pub(crate) fn refused(&self, addresses: impl IntoIterator<Item = IpAddr>) -> Option<IpAddr> {
        let admits = self.0.as_ref()?;
        addresses.into_iter().find(|address| !admits(*address))
    }
}

impl fmt::Debug for EgressPolicy {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(if self.0.is_some() { "EgressPolicy(judged)" } else { "EgressPolicy(open)" })
    }
}
