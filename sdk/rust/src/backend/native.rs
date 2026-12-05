//! Native backend — the controller half of the C ABI a Rust kernel loads.
//!
//! Active with `--features native`. The `#[controller]` macro emits a `static`
//! [`TeloController`] vtable whose slots are the generic shims below, so the
//! author writes no FFI and the unsafe surface lives here once.
//!
//! Every shim catches unwinds: an `extern "C"` frame aborts the process on a
//! panic, which would take the kernel down with the controller. A panic is
//! reported as `ERR_CONTROLLER_PANIC` so the kernel can tell "the controller
//! itself crashed" from "user code returned an error".

use std::ffi::c_void;

use serde_json::Value;
use telorun_abi::{
    TeloBuf, TeloController, TeloFunction, TeloFunctionHost, TeloHost, TELO_ABI_VERSION, TELO_ERR, TELO_OK,
};

use crate::{guard, ControllerError};
use crate::function_controller::{wire as function_wire, Function, FunctionContext};
use crate::logging::SeverityNumber;
use crate::{CancellationToken, InvokeContext};
use crate::meter::Meter;
use super::off_meter::OffMeter;
use crate::{Controller, ControllerContext, DataValidator, ResourceContext, Result, Timestamp};

pub use telorun_abi::TeloController as Vtable;

/// Process-level context. Nothing crosses the ABI for `register` yet, so this
/// carries no state.
pub struct NativeControllerContext;

impl ControllerContext for NativeControllerContext {}

/// Per-resource context backed by the host's callback table.
///
/// Holds the raw `TeloHost` for the duration of one `create` call only — the
/// kernel owns the table and it is not valid past the call.
pub struct NativeResourceContext {
    host: *const TeloHost,
}

impl NativeResourceContext {
    /// # Safety
    /// `host` must be non-null and valid for the duration of the `create` call
    /// this context is passed to.
    pub unsafe fn new(host: *const TeloHost) -> Self {
        Self { host }
    }

    /// Ask the kernel for the JSON Schema behind a named `Telo.Type`.
    fn resolve_named_type(&self, name: &str) -> Result<Value> {
        if self.host.is_null() {
            return Err(ControllerError::new("ERR_NO_HOST", "the controller was created with no host to resolve types through"));
        }
        let host = unsafe { &*self.host };
        let mut out = TeloBuf::empty();
        let status = unsafe {
            (host.resolve_type)(host.ctx, name.as_ptr(), name.len(), &mut out as *mut TeloBuf)
        };
        let bytes = unsafe { out.as_slice() }.to_vec();
        unsafe { (host.free)(out) };
        if status != TELO_OK {
            let message = String::from_utf8_lossy(&bytes).to_string();
            return Err(ControllerError::new("ERR_TYPE_NOT_FOUND", message));
        }
        Ok(serde_json::from_slice(&bytes)?)
    }
}

impl ResourceContext for NativeResourceContext {
    /// Resolve any of the forms a type field may take — a named reference, a
    /// resolved `{kind, name}` ref, an inline `{kind, schema}` declaration, or
    /// raw JSON Schema — to a compiled validator. Mirrors the analyzer's
    /// `resolveTypeFieldToSchema`.
    fn create_type_validator(&self, type_ref: &Value) -> Result<Box<dyn DataValidator>> {
        let schema = match type_ref {
            Value::String(name) => self.resolve_named_type(name)?,
            Value::Object(map) => match (map.get("schema"), map.get("name")) {
                (Some(schema), _) => schema.clone(),
                (None, Some(Value::String(name))) => self.resolve_named_type(name)?,
                _ => type_ref.clone(),
            },
            other => other.clone(),
        };
        Ok(Box::new(NativeDataValidator::compile(&schema)?))
    }

    /// The ABI this backend speaks (`abi=telo-3`) carries no session.
    fn kernel_instance_id(&self) -> Result<Option<String>> {
        Ok(None)
    }

    /// The ABI this backend speaks carries no session, so no clock offset: the system
    /// clock, which is the kernel's, since the Rust kernel refuses a shifted one.
    fn now(&self) -> Result<Timestamp> {
        system_now()
    }

    /// The Rust kernel does not implement the metrics signal and refuses `metrics:`,
    /// so no metric sink is ever attached there: every measurement is one the
    /// kernel would discard, and an observable callback is never asked for.
    fn meter(&self) -> Result<Box<dyn Meter>> {
        Ok(Box::new(OffMeter))
    }

    fn controller_meter(&self) -> Result<Box<dyn Meter>> {
        Ok(Box::new(OffMeter))
    }
}


/// JSON Schema validator over the `jsonschema` crate.
pub struct NativeDataValidator {
    validator: jsonschema::Validator,
}

impl NativeDataValidator {
    pub fn compile(schema: &Value) -> Result<Self> {
        let validator = jsonschema::validator_for(schema)
            .map_err(|err| ControllerError::new("ERR_SCHEMA_INVALID", err.to_string()))?;
        Ok(Self { validator })
    }
}

impl DataValidator for NativeDataValidator {
    fn validate(&self, data: &Value) -> Result<()> {
        let messages: Vec<String> = self
            .validator
            .iter_errors(data)
            .map(|err| format!("{}: {}", err.instance_path(), err))
            .collect();
        if messages.is_empty() {
            return Ok(());
        }
        Err(ControllerError::new(
            "ERR_VALIDATION_FAILED",
            messages.join("; "),
        ))
    }
}

// ---------------------------------------------------------------------------
// ABI shims. Referenced as function pointers from the macro-emitted vtable.
// ---------------------------------------------------------------------------

/// Build the vtable for `C`. Called from the `static` the macro emits, so the
/// vtable's storage is the controller crate's, not a leak. `init_present` says
/// the controller defines `init`, which this ABI cannot call: its `create` then
/// refuses rather than skipping it.
pub const fn vtable<C: Controller>(
    invoke: Option<
        unsafe extern "C" fn(*mut c_void, *const u8, usize, *const TeloHost, *mut TeloBuf) -> i32,
    >,
    snapshot: Option<unsafe extern "C" fn(*mut c_void, *mut TeloBuf) -> i32>,
    init_present: bool,
) -> TeloController {
    TeloController {
        abi_version: TELO_ABI_VERSION,
        register: register::<C>,
        create: if init_present { create_refusing_init } else { create::<C> },
        invoke,
        snapshot,
        destroy: destroy::<C>,
        free: free_buf,
    }
}

/// Release a buffer this crate allocated.
///
/// # Safety
/// `buf` must have been produced by [`TeloBuf::from_vec`] in this crate.
pub unsafe extern "C" fn free_buf(buf: TeloBuf) {
    drop(unsafe { buf.into_vec() });
}

/// # Safety
/// `out_err` must point at a writable [`TeloBuf`].
pub unsafe extern "C" fn register<C: Controller>(out_err: *mut TeloBuf) -> i32 {
    match guard(|| C::register(&NativeControllerContext)) {
        Ok(()) => TELO_OK,
        Err(err) => {
            unsafe { write_error(out_err, &err) };
            TELO_ERR
        }
    }
}

/// # Safety
/// `manifest` must point at `manifest_len` valid bytes, `host` at a live
/// [`TeloHost`], and `out_err` at a writable [`TeloBuf`].
pub unsafe extern "C" fn create<C: Controller>(
    manifest: *const u8,
    manifest_len: usize,
    host: *const TeloHost,
    out_err: *mut TeloBuf,
) -> *mut c_void {
    let result = guard(|| {
        let bytes = unsafe { input_bytes(manifest, manifest_len, "manifest") }?;
        let value: Value = serde_json::from_slice(bytes)?;
        if host.is_null() {
            return Err(ControllerError::new("ERR_NO_HOST", "create was called with no host table"));
        }
        let ctx = unsafe { NativeResourceContext::new(host) };
        C::create(value, &ctx)
    });
    match result {
        Ok(instance) => Box::into_raw(Box::new(instance)) as *mut c_void,
        Err(err) => {
            unsafe { write_error(out_err, &err) };
            std::ptr::null_mut()
        }
    }
}

/// The `create` of a controller defining `init`, which `abi=telo-3` cannot call.
///
/// # Safety
/// `out_err` must point at a writable [`TeloBuf`].
pub unsafe extern "C" fn create_refusing_init(
    manifest: *const u8,
    manifest_len: usize,
    host: *const TeloHost,
    out_err: *mut TeloBuf,
) -> *mut c_void {
    let _ = (manifest, manifest_len, host);
    let refusal = ControllerError::new(
        "ERR_CAPABILITY_UNSUPPORTED",
        "the controller defines init(), which a kernel loading it over abi=telo-3 cannot call; this kernel hosts \
         controllers through create() and invoke() only",
    );
    unsafe { write_error(out_err, &refusal) };
    std::ptr::null_mut()
}

/// # Safety
/// `handle` must be a live instance produced by [`create`] for the same `C`,
/// `input` must point at `input_len` valid bytes, and `out` must be writable.
pub unsafe extern "C" fn invoke<C: Controller>(
    handle: *mut c_void,
    input: *const u8,
    input_len: usize,
    host: *const TeloHost,
    out: *mut TeloBuf,
) -> i32 {
    let result = guard(|| {
        let instance = unsafe { instance_ref::<C>(handle) }?;
        let bytes = unsafe { input_bytes(input, input_len, "input") }?;
        let value: Value = serde_json::from_slice(bytes)?;
        let ctx = unsafe { invoke_context(host) };
        instance.invoke(value, &ctx)
    });
    unsafe { write_result(out, result) }
}

/// # Safety
/// `handle` must be a live instance produced by [`create`] for the same `C`.
pub unsafe extern "C" fn snapshot<C: Controller>(handle: *mut c_void, out: *mut TeloBuf) -> i32 {
    let result = guard(|| {
        let instance = unsafe { instance_ref::<C>(handle) }?;
        Ok(instance.snapshot())
    });
    unsafe { write_result(out, result) }
}

/// # Safety
/// `handle` must be a live instance produced by [`create`] for the same `C`,
/// and must not be used afterwards.
pub unsafe extern "C" fn destroy<C: Controller>(handle: *mut c_void, out_err: *mut TeloBuf) -> i32 {
    if handle.is_null() {
        return TELO_OK;
    }
    // A panic in `Drop` is reported, not discarded: teardown failing is exactly
    // the kind of thing a host needs to hear about, and the instance is gone
    // either way.
    match guard(|| {
        drop(unsafe { Box::from_raw(handle as *mut C) });
        Ok(())
    }) {
        Ok(()) => TELO_OK,
        Err(err) => {
            unsafe { write_error(out_err, &err) };
            TELO_ERR
        }
    }
}

// ---------------------------------------------------------------------------
// Function shims. Referenced from the vtable `#[function]` emits.
// ---------------------------------------------------------------------------

/// The function context backed by the host's table, valid for one `create`.
pub struct NativeFunctionContext {
    host: *const TeloFunctionHost,
}

impl FunctionContext for NativeFunctionContext {
    fn log(&self, severity: SeverityNumber, message: &str) -> Result<()> {
        if self.host.is_null() {
            return Err(ControllerError::new("ERR_NO_HOST", "the function was created with no host to log through"));
        }
        let host = unsafe { &*self.host };
        unsafe { (host.log)(host.ctx, severity as i32, message.as_ptr(), message.len()) };
        Ok(())
    }
}

/// Build the function vtable for `F`.
pub const fn function_vtable<F: Function>() -> TeloFunction {
    TeloFunction {
        abi_version: TELO_ABI_VERSION,
        create: function_create::<F>,
        call: function_call::<F>,
        destroy: function_destroy::<F>,
        free: free_buf,
    }
}

/// # Safety
/// `config` must point at `config_len` valid bytes, `host` at a live
/// [`TeloFunctionHost`] or be null, and `out_err` at a writable [`TeloBuf`].
pub unsafe extern "C" fn function_create<F: Function>(
    config: *const u8,
    config_len: usize,
    host: *const TeloFunctionHost,
    out_err: *mut TeloBuf,
) -> *mut c_void {
    let result = guard(|| {
        let bytes = unsafe { input_bytes(config, config_len, "config") }?;
        let config = function_wire::config::<F>(bytes)?;
        F::create(config, &NativeFunctionContext { host })
    });
    match result {
        Ok(instance) => Box::into_raw(Box::new(instance)) as *mut c_void,
        Err(err) => {
            unsafe { write_error(out_err, &err) };
            std::ptr::null_mut()
        }
    }
}

/// # Safety
/// `handle` must be a live instance produced by [`function_create`] for the
/// same `F`, `args` must point at `args_len` valid bytes, and `out` must be
/// writable.
pub unsafe extern "C" fn function_call<F: Function>(
    handle: *mut c_void,
    args: *const u8,
    args_len: usize,
    out: *mut TeloBuf,
) -> i32 {
    let result = guard(|| {
        let instance = unsafe { instance_ref::<F>(handle) }?;
        let bytes = unsafe { input_bytes(args, args_len, "arguments") }?;
        function_wire::call(instance, bytes)
    });
    match result {
        Ok(frame) => {
            if !out.is_null() {
                *out = TeloBuf::from_vec(frame.into_bytes());
            }
            TELO_OK
        }
        Err(err) => {
            write_error(out, &err);
            TELO_ERR
        }
    }
}

/// # Safety
/// `handle` must be a live instance produced by [`function_create`] for the
/// same `F`, and must not be used afterwards.
pub unsafe extern "C" fn function_destroy<F: Function>(handle: *mut c_void, out_err: *mut TeloBuf) -> i32 {
    if handle.is_null() {
        return TELO_OK;
    }
    match guard(|| {
        drop(unsafe { Box::from_raw(handle as *mut F) });
        Ok(())
    }) {
        Ok(()) => TELO_OK,
        Err(err) => {
            unsafe { write_error(out_err, &err) };
            TELO_ERR
        }
    }
}

/// The bytes the host handed over. An empty buffer may arrive as a null pointer,
/// which `from_slice` must not see; a null pointer with a length is refused.
///
/// # Safety
/// A non-null `ptr` must point at `len` initialised bytes that outlive the call.
unsafe fn input_bytes<'a>(ptr: *const u8, len: usize, what: &str) -> Result<&'a [u8]> {
    if len == 0 {
        return Ok(&[]);
    }
    if ptr.is_null() {
        return Err(ControllerError::new(
            "ERR_NULL_POINTER",
            format!("the host passed a null {what} buffer of length {len}"),
        ));
    }
    Ok(std::slice::from_raw_parts(ptr, len))
}

/// The live instance behind a handle; a null or misaligned handle is refused.
///
/// # Safety
/// A non-null, aligned `handle` must be a live `T` produced by this crate's `create`.
unsafe fn instance_ref<'a, T>(handle: *mut c_void) -> Result<&'a T> {
    if handle.is_null() || !(handle as *const T).is_aligned() {
        return Err(ControllerError::new(
            "ERR_INVALID_HANDLE",
            "the host passed a null or misaligned instance handle",
        ));
    }
    Ok(&*(handle as *const T))
}

/// Wire the host's cancellation poll into an [`InvokeContext`]. A null host
/// yields a token that never cancels rather than a dangling call.
unsafe fn invoke_context(host: *const TeloHost) -> InvokeContext {
    if host.is_null() {
        return InvokeContext::never();
    }
    let ctx = (*host).ctx;
    let poll = (*host).is_cancelled;
    // Raw pointers carry no lifetime, so the closure satisfies `'static`; the
    // token is documented as valid only for the duration of the call, which is
    // exactly how long the host guarantees the table.
    let ctx = ctx as usize;
    // `telo-3`'s host table carries no owner; the Rust kernel opens no scopes.
    InvokeContext {
        cancellation: CancellationToken::from_poll(move || poll(ctx as *mut c_void)),
        owner: None,
    }
}


unsafe fn write_result(out: *mut TeloBuf, result: Result<Value>) -> i32 {
    match result {
        Ok(value) => {
            if out.is_null() {
                return TELO_OK;
            }
            let bytes = serde_json::to_vec(&value).unwrap_or_else(|_| b"null".to_vec());
            *out = TeloBuf::from_vec(bytes);
            TELO_OK
        }
        Err(err) => {
            write_error(out, &err);
            TELO_ERR
        }
    }
}

unsafe fn write_error(out: *mut TeloBuf, err: &ControllerError) {
    if out.is_null() {
        return;
    }
    let payload = err.payload();
    let bytes = serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec());
    *out = TeloBuf::from_vec(bytes);
}

/// The system clock, as the SDK's instant.
fn system_now() -> Result<Timestamp> {
    let since = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|err| ControllerError::new("ERR_CLOCK_UNREADABLE", format!("the system clock is before the Unix epoch: {err}")))?;
    Timestamp::from_unix_nanos(since.as_nanos() as i128)
        .ok_or_else(|| ControllerError::new("ERR_CLOCK_UNREADABLE", "the system clock is outside the range of a timestamp"))
}
