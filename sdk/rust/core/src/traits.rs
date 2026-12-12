use std::sync::Arc;

use crate::clock::Clock;
use crate::effect::{EffectChain, Inverse};
use crate::error::ControllerError;
use crate::host_listener::{ClaimedDatagramListener, ClaimedListener};
use crate::invoke_context::{CancellationToken, InvokeContext};
use crate::meter::Meter;
use crate::Value;
use crate::Timestamp;

pub type Result<T> = std::result::Result<T, ControllerError>;

/// Author-facing controller contract. Implement on your controller struct,
/// then add `#[controller]` to the impl block to generate FFI bindings for
/// the active backend.
pub trait Controller: Sized + 'static {
    /// Process-level init; called once per `.node` load before any `create`.
    /// Default: no-op. Override when the backing library needs one-time
    /// global setup (e.g. installing panic handlers, warming thread pools).
    fn register(_ctx: &dyn ControllerContext) -> Result<()> {
        Ok(())
    }

    /// Per-resource constructor. Called once per resource of this kind.
    fn create(manifest: Value, ctx: &dyn ResourceContext) -> Result<Self>;

    /// Initialization, after `create` (`Controller.Init`): allocates, performs no
    /// externally visible I/O, and RETURNS what undoes it. Bridged only when the
    /// impl block defines it. The Rust kernel (`abi=telo-3`) cannot call it, so a
    /// controller defining it is refused there at creation.
    fn init(&self, ctx: &dyn ResourceContext) -> Result<EffectChain> {
        let _ = ctx;
        Ok(EffectChain::new())
    }

    /// The `Telo.Service` / `Telo.Runnable` entry point (`Controller.Run`): makes
    /// the resource reachable — a service returns once it is — and RETURNS what
    /// undoes it. `ctx` is handed to `run` alone, so a held socket can be claimed
    /// nowhere else. Bridged only when the impl block defines it, and then only for
    /// a controller that is `Send + Sync`: the napi backend runs it off the host's
    /// thread, since a claim waits on the host. The native backend exports none.
    fn run(&self, ctx: &dyn RunContext) -> Result<EffectChain> {
        let _ = ctx;
        Ok(EffectChain::new())
    }

    /// One-shot invocation entry point. Default: not supported (the macro
    /// only emits an FFI binding when the impl block defines this method).
    ///
    /// `ctx` carries the cooperative cancellation token — poll
    /// `ctx.cancellation.is_cancelled()` between units of work to bail early.
    fn invoke(&self, _input: Value, _ctx: &InvokeContext) -> Result<Value> {
        Err(ControllerError::new(
            "ERR_NOT_INVOCABLE",
            "Controller did not implement invoke()",
        ))
    }

    /// Resource-state snapshot for `${{ resources.<name>.* }}` CEL access.
    /// Default: null. Override when peer resources read this resource's state.
    fn snapshot(&self) -> Value {
        Value::Null
    }
}

/// Process-level context passed to `Controller::register`. Reserved for
/// future use; no methods needed for the PoC.
pub trait ControllerContext {}

/// Per-resource context passed to `Controller::create`. The kernel-internal
/// implementation bridges JS calls into this trait.
pub trait ResourceContext {
    /// Resolve a type reference (named string or inline schema as a `Value`)
    /// to a `DataValidator`. Mirrors the JS-side `ctx.createTypeValidator`.
    fn create_type_validator(&self, type_ref: &Value) -> Result<Box<dyn DataValidator>>;

    /// The kernel instance that owns this resource — the controller protocol's
    /// session: opaque, unique in the process, fixed for the kernel's whole life
    /// and never reused. One process may run several kernels, so in-process
    /// state every resource of one application must share is keyed by this,
    /// never held in a `static`. Mirrors the JS-side `ctx.kernelInstanceId`.
    ///
    /// `None` from a host that carries no such id: a Node kernel released before
    /// it, and the Rust kernel, whose ABI (`abi=telo-3`) carries no session.
    fn kernel_instance_id(&self) -> Result<Option<String>>;

    /// The current instant on the kernel's clock — the one `clock.now` reads — read fresh
    /// on each call; equal to `self.clock()?.now()`. Mirrors the JS-side `ctx.now()`.
    /// Under the native backend (the Rust kernel, which refuses a shifted clock) it is
    /// the system clock.
    fn now(&self) -> Result<Timestamp>;

    /// The kernel's clock: read the time and arm timers on it from any thread the
    /// controller runs on, `run()`'s included. The handle outlives the call. Mirrors
    /// the JS-side `ctx.clock`.
    fn clock(&self) -> Result<Arc<dyn Clock>>;

    /// Instruments recorded under the scope of the module declaring this resource,
    /// exported through the root Application's `metrics.sinks`. The meter
    /// outlives the call that returned it: create instruments here or later, and
    /// record from `invoke`. Mirrors the JS-side `ctx.meter`. A host that does not
    /// implement the metrics signal (the Rust kernel, which refuses `metrics:`)
    /// answers a meter whose instruments record nothing.
    fn meter(&self) -> Result<Box<dyn Meter>>;

    /// As [`ResourceContext::meter`], under the scope of the module declaring this
    /// resource's kind: what a controller records about its own behaviour. Mirrors
    /// the JS-side `ctx.controllerMeter`.
    fn controller_meter(&self) -> Result<Box<dyn Meter>>;
}

/// What `Controller::run` is handed, and no other entry point: the run's
/// cancellation, kernel holds and the §9.4 claim of a held socket
/// (`kernel/specs/controller-protocol.md`). Borrowed for the call, so nothing
/// built on it outlives `run` except what it returns.
///
/// A kind typing an endpoint `Telo.ListenAddress` claims the endpoint's port
/// before binding it, and serves the held socket instead when the claim answers
/// one:
///
/// ```
/// use std::sync::Arc;
/// use telorun_sdk_core::{inverse, Controller, ControllerError, EffectChain, ResourceContext, Result, RunContext, Value};
///
/// struct Echo { port: u16 }
///
/// impl Controller for Echo {
///     fn create(manifest: Value, ctx: &dyn ResourceContext) -> Result<Self> { Ok(Echo { port: 8080 }) }
///     fn run(&self, ctx: &dyn RunContext) -> Result<EffectChain> {
///         let hold = ctx.acquire_hold("echo")?;
///         let Some(claim) = ctx.claim_listener(self.port)? else {
///             return Err(ControllerError::new("ERR_ECHO_UNHELD", "no socket is held; bind the port instead"));
///         };
///         let claim = Arc::new(claim);
///         let serving = claim.clone();
///         std::thread::spawn(move || while let Ok(Some(connection)) = serving.accept() { drop(connection) });
///         Ok(EffectChain::new()
///             .effect("kernel hold", move || Ok(Some(hold)))
///             .effect("held socket", move || Ok(inverse(move || claim.release()))))
///     }
/// }
/// ```
///
/// A claim written in `create` does not compile — its context has no claim:
///
/// ```compile_fail
/// use telorun_sdk_core::{Controller, ResourceContext, Result, Value};
///
/// struct Echo;
///
/// impl Controller for Echo {
///     fn create(manifest: Value, ctx: &dyn ResourceContext) -> Result<Self> {
///         ctx.claim_listener(8080)?;
///         Ok(Echo)
///     }
/// }
/// ```
///
/// Nor does one written in `init`, by keeping `run`'s context for later:
///
/// ```compile_fail
/// use std::sync::Mutex;
/// use telorun_sdk_core::{Controller, EffectChain, ResourceContext, Result, RunContext, Value};
///
/// struct Echo { kept: Mutex<Option<&'static dyn RunContext>> }
///
/// impl Controller for Echo {
///     fn create(manifest: Value, ctx: &dyn ResourceContext) -> Result<Self> { Ok(Echo { kept: Mutex::new(None) }) }
///     fn init(&self, ctx: &dyn ResourceContext) -> Result<EffectChain> {
///         if let Some(ctx) = *self.kept.lock().unwrap() { ctx.claim_listener(8080)?; }
///         Ok(EffectChain::new())
///     }
///     fn run(&self, ctx: &dyn RunContext) -> Result<EffectChain> {
///         *self.kept.lock().unwrap() = Some(ctx);
///         Ok(EffectChain::new())
///     }
/// }
/// ```
pub trait RunContext {
    /// The run's cancellation: poll it between units of work a `Telo.Runnable`
    /// performs inside `run`.
    fn cancellation(&self) -> &CancellationToken;

    /// Take a kernel hold, which keeps the application running while it is held,
    /// and answer the inverse that releases it — placed in the returned chain,
    /// never self-registered. Every inbound source takes one while it is armed.
    fn acquire_hold(&self, reason: &str) -> Result<Inverse>;

    /// Claim the socket held for a `tcp` port number (`Listener.Claim`) — the
    /// host's, or one a kernel bound for a port supplied `0` — so the server
    /// serves the connections admitted on it rather than binding the port itself.
    /// `None` when no socket is held for the port: bind as usual then.
    /// `ERR_LISTENER_CLAIMED` when another holder has it. Every connection
    /// admitted while the claim is held reaches its `accept`, those held before the
    /// claim included. Place its release in the returned chain.
    fn claim_listener(&self, port: u16) -> Result<Option<ClaimedListener>>;

    /// Claim the socket held for a `udp` port number (`Listener.Claim`, datagram
    /// form): the server receives the datagrams arriving on it and sends from it
    /// rather than binding the port itself. `None` when no socket is held for the
    /// port; `ERR_LISTENER_CLAIMED` when another holder has it. Place its release
    /// in the returned chain.
    fn claim_datagram_listener(&self, port: u16) -> Result<Option<ClaimedDatagramListener>>;
}

/// Schema/type validator. Returned by `ResourceContext::create_type_validator`.
/// `validate` returns Ok when `data` conforms; otherwise an error whose
/// message describes the violation.
pub trait DataValidator {
    fn validate(&self, data: &Value) -> Result<()>;
}
