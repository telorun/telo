use crate::error::ControllerError;
use crate::invoke_context::InvokeContext;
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

    /// The current instant on the kernel's clock — the one `clock.now` reads, which
    /// `TELO_HOST_CLOCK_START` shifts — read fresh on each call: the host's real time plus
    /// the session's clock offset. Mirrors the JS-side `ctx.now()`. A host whose ABI carries
    /// no session (the Rust kernel's `abi=telo-3`, which refuses a shifted clock) answers
    /// the system clock.
    fn now(&self) -> Result<Timestamp>;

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

/// Schema/type validator. Returned by `ResourceContext::create_type_validator`.
/// `validate` returns Ok when `data` conforms; otherwise an error whose
/// message describes the violation.
pub trait DataValidator {
    fn validate(&self, data: &Value) -> Result<()>;
}
