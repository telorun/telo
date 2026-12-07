//! Named points of a handover, where a test ends the router as a kill would. Unix only, as handovers are.

use std::fmt;
use std::sync::Arc;

type Dies = Arc<dyn Fn(&str) -> bool + Send + Sync>;

/// Asked at each point; where it says so, the router goes no further and drops everything it holds.
#[derive(Clone, Default)]
pub struct Faults(Option<Dies>);

impl Faults {
    pub fn at(dies: impl Fn(&str) -> bool + Send + Sync + 'static) -> Self {
        Self(Some(Arc::new(dies)))
    }

    #[cfg(unix)]
    pub(crate) fn dies(&self, point: &str) -> bool {
        self.0.as_ref().is_some_and(|dies| dies(point))
    }
}

impl fmt::Debug for Faults {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(if self.0.is_some() { "Faults(some)" } else { "Faults(none)" })
    }
}
