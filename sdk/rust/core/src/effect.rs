//! Revertible effects — the twin of `sdk/nodejs/src/effect.ts`; normative contract
//! `kernel/specs/revertible-effects.md`.
//!
//! `Controller::init` and `Controller::run` RETURN the effects they perform, as an
//! [`EffectChain`]. The kernel executes the chain, keeps each step's inverse in the
//! entry point's frame and unwinds the frame last-in-first-out; there is no
//! teardown hook. A chain is a description: nothing in it runs until the kernel
//! executes what the entry point returned.
//!
//! A step's body may wait (on a held socket's release, say): the hosting backend
//! runs bodies and inverses off the host's own thread.

use crate::traits::Result;

/// An action's undo, run when its frame unwinds.
pub type Inverse = Box<dyn FnOnce() -> Result<()> + Send>;

/// A step's forward action: its inverse, or `None` when it allocated nothing that
/// outlives a failure.
pub type EffectBody = Box<dyn FnOnce() -> Result<Option<Inverse>> + Send>;

/// `Some(f)` as an [`Inverse`] — what a body returns for the allocation it made.
pub fn inverse(undo: impl FnOnce() -> Result<()> + Send + 'static) -> Option<Inverse> {
    Some(Box::new(undo))
}

/// A lazy, ordered description of the effects a lifecycle entry point performs.
/// Steps do not hand results to each other: a body captures what its inverse
/// needs, and two steps sharing state share it through what they capture.
///
/// ```
/// use telorun_sdk_core::{inverse, EffectChain};
///
/// let chain = EffectChain::new()
///     .effect("connection pool", || Ok(inverse(|| Ok(()))))
///     .effect("warm cache", || Ok(None));
/// assert_eq!(chain.reasons().collect::<Vec<_>>(), ["connection pool", "warm cache"]);
/// ```
#[derive(Default)]
pub struct EffectChain {
    steps: Vec<(String, EffectBody)>,
}

impl EffectChain {
    /// A chain with no step: the entry point allocated nothing.
    pub fn new() -> Self {
        Self::default()
    }

    /// Extend the chain with a step the kernel runs after every earlier one.
    pub fn effect(
        mut self,
        reason: impl Into<String>,
        body: impl FnOnce() -> Result<Option<Inverse>> + Send + 'static,
    ) -> Self {
        self.steps.push((reason.into(), Box::new(body)));
        self
    }

    pub fn is_empty(&self) -> bool {
        self.steps.is_empty()
    }

    /// Each step's reason, in order.
    pub fn reasons(&self) -> impl Iterator<Item = &str> {
        self.steps.iter().map(|(reason, _)| reason.as_str())
    }

    /// The steps, for the backend that hands the chain to its kernel.
    #[doc(hidden)]
    pub fn into_steps(self) -> Vec<(String, EffectBody)> {
        self.steps
    }
}
