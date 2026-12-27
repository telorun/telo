//! N-API backend: bridges the Rust [`Controller`] contract to JS-callable
//! exports via napi-rs. Active when the `napi` feature is enabled.

use napi::{
    sys, Env, JsBigInt, JsError, JsFunction, JsObject, JsUnknown, NapiRaw, NapiValue, Property, PropertyAttributes, Ref,
};
use std::sync::Arc;

use serde_json::Value;

use crate::{guard, ControllerError};
use crate::function_controller::{wire as function_wire, Function, FunctionContext};
use crate::{CancellationToken, InvokeContext};
use crate::logging::SeverityNumber;
use crate::meter::{
    Counter, Gauge, Histogram, InstrumentOptions, Meter, MetricAttributes, ObservableCallback, ObservableRegistration,
    ObservableResult, UpDownCounter,
};
use super::off_meter::OffMeter;
use crate::{Clock, ControllerContext, DataValidator, ResourceContext, Result, Timestamp};

mod clock;
mod lifecycle;
pub use clock::NapiClock;
pub use lifecycle::{init_controller, run_controller};

// A function, not `From`: `ControllerError` lives in `telorun-sdk-core`, and the
// orphan rule forbids implementing a foreign trait between two foreign types.
fn napi_failure(err: napi::Error) -> ControllerError {
    ControllerError::new("ERR_NAPI", err.reason)
}

/// Property the thrown JS error carries when it is a controller's OWN error,
/// which is what the Node loader keys on to re-raise it as an `InvokeError`.
/// Everything else the bridge can throw — a value napi cannot convert, a
/// napi-derive argument check — lacks it and stays a plain failure.
pub const CONTROLLER_ERROR_MARKER: &str = "teloControllerError";

/// The error thrown for a [`ControllerError`] a controller returned: a JS
/// `Error` whose `.code` is the controller's code, whose `.message` is its
/// plain message and whose `.data` / `.displayMessage` are its payload and
/// display message when it
/// carries them — the fields the native ABI carries — marked with
/// [`CONTROLLER_ERROR_MARKER`]. Built here and thrown as that object, so napi
/// never derives anything from a status.
pub fn controller_error(env: &Env, err: ControllerError) -> napi::Error {
    match marked_error(env, &err) {
        Ok(raised) => napi::Error::from(raised),
        // A call back into JavaScript that threw leaves its exception pending,
        // which fails these calls, and napi then throws that exception instead
        // of this one. Otherwise nothing is dropped: the fallback still says
        // what was returned and why it could not be raised as such.
        Err(build) => napi::Error::new(
            napi::Status::GenericFailure,
            format!(
                "[{}] {} (not raised as a controller error: {})",
                err.code, err.message, build.reason
            ),
        ),
    }
}

fn marked_error(env: &Env, err: &ControllerError) -> napi::Result<JsUnknown> {
    let error = JsError::from(napi::Error::new(err.code.clone(), err.message.clone()))
        .into_unknown(*env);
    let mut object = error.coerce_to_object()?;
    object.define_properties(&[Property::new(CONTROLLER_ERROR_MARKER)?
        .with_value(&env.get_boolean(true)?)
        .with_property_attributes(PropertyAttributes::Default)])?;
    // `data` and `displayMessage` cross as the members the Node loader reads, so
    // a failure keeps its payload and its display message across the bridge.
    if let Some(data) = &err.data {
        object.set_named_property("data", value_to_js(env, data)?)?;
    }
    if let Some(display_message) = &err.display_message {
        let display_message = serde_json::to_value(display_message)
            .map_err(|e| napi::Error::new(napi::Status::GenericFailure, e.to_string()))?;
        object.set_named_property("displayMessage", value_to_js(env, &display_message)?)?;
    }
    // The trace a controller carries survives its return (protocol §3.2).
    if !err.trace.frames.is_empty() {
        let frames = serde_json::to_value(&err.trace.frames)
            .map_err(|e| napi::Error::new(napi::Status::GenericFailure, e.to_string()))?;
        object.set_named_property("frames", value_to_js(env, &frames)?)?;
    }
    if err.trace.dropped_frames_count > 0 {
        let dropped = serde_json::Value::from(err.trace.dropped_frames_count);
        object.set_named_property("droppedFramesCount", value_to_js(env, &dropped)?)?;
    }
    if let Some(host_stack) = &err.host_stack {
        object.set_named_property("hostStack", value_to_js(env, &serde_json::Value::from(host_stack.clone()))?)?;
    }
    if err.unretryable {
        object.set_named_property("retryable", env.get_boolean(false)?)?;
    }
    Ok(object.into_unknown())
}

/// Concrete `ControllerContext` for the napi backend. Reserved for future
/// methods; today register() takes a context but doesn't call into it.
pub struct NapiControllerContext;

impl ControllerContext for NapiControllerContext {}

/// Concrete `ResourceContext` backed by a JS `ResourceContext` object.
/// Holds an Env+Reference pair so it can call back into JS during create().
///
/// Refs are intentionally leaked at drop time: napi-rs's own `Ref<T>` has no
/// release-build Drop (it leaks in release and asserts in debug), and the
/// process-exit ordering between Rust drops and napi env teardown is
/// undefined — calling `unref` on a torn-down env segfaults Node. Resources
/// live for the kernel's lifetime, so the leak is bounded.
pub struct NapiResourceContext {
    env: Env,
    ctx_ref: Ref<()>,
    clock: std::cell::OnceCell<Arc<NapiClock>>,
}

impl NapiResourceContext {
    pub fn new(env: Env, ctx_obj: JsObject) -> napi::Result<Self> {
        let ctx_ref = env.create_reference(ctx_obj)?;
        Ok(Self { env, ctx_ref, clock: std::cell::OnceCell::new() })
    }
}

impl ResourceContext for NapiResourceContext {
    fn create_type_validator(&self, type_ref: &Value) -> Result<Box<dyn DataValidator>> {
        let validator_ref = (|| -> napi::Result<Ref<()>> {
            let ctx_obj: JsObject = self.env.get_reference_value(&self.ctx_ref)?;
            let create_fn: JsFunction = ctx_obj.get_named_property("createTypeValidator")?;
            let arg = value_to_js(&self.env, type_ref)?;
            let result: JsUnknown = create_fn.call(Some(&ctx_obj), &[arg])?;
            let validator_obj = result.coerce_to_object()?;
            self.env.create_reference(validator_obj)
        })()
        .map_err(napi_failure)?;
        Ok(Box::new(NapiDataValidator {
            env: self.env,
            validator_ref,
        }))
    }

    /// `ctx.kernelInstanceId`; a kernel released before it leaves the member
    /// undefined.
    fn kernel_instance_id(&self) -> Result<Option<String>> {
        (|| -> napi::Result<Option<String>> {
            let ctx_obj: JsObject = self.env.get_reference_value(&self.ctx_ref)?;
            let id: JsUnknown = ctx_obj.get_named_property("kernelInstanceId")?;
            match id.get_type()? {
                napi::ValueType::Undefined => Ok(None),
                napi::ValueType::String => Ok(Some(id.coerce_to_string()?.into_utf8()?.into_owned()?)),
                other => Err(napi::Error::new(
                    napi::Status::StringExpected,
                    format!("ctx.kernelInstanceId is a {other:?}, not a string"),
                )),
            }
        })()
        .map_err(napi_failure)
    }

    /// `ctx.now()`, the Node kernel's clock: a CEL timestamp, read as its seconds and nanos.
    fn now(&self) -> Result<Timestamp> {
        let read = (|| -> napi::Result<(i64, u32)> {
            let ctx_obj: JsObject = self.env.get_reference_value(&self.ctx_ref)?;
            let now_fn: JsFunction = ctx_obj.get_named_property("now")?;
            let instant = now_fn.call_without_args(Some(&ctx_obj))?.coerce_to_object()?;
            let seconds: JsBigInt = instant.get_named_property("seconds")?;
            let (seconds, lossless) = seconds.get_i64()?;
            if !lossless {
                return Err(napi::Error::new(napi::Status::InvalidArg, "ctx.now().seconds is not an int64"));
            }
            let nanos: napi::JsNumber = instant.get_named_property("nanos")?;
            Ok((seconds, nanos.get_uint32()?))
        })()
        .map_err(napi_failure)?;
        Timestamp::new(read.0, read.1).ok_or_else(|| {
            ControllerError::new("ERR_CONTROLLER_INVALID", "ctx.now() answered an instant outside the range of a timestamp")
        })
    }

    /// `ctx.clock`, the Node kernel's clock, served or not. Made once, on the JavaScript
    /// thread, and usable from any thread afterwards.
    fn clock(&self) -> Result<Arc<dyn Clock>> {
        if let Some(clock) = self.clock.get() {
            return Ok(clock.clone());
        }
        let made = (|| -> napi::Result<NapiClock> {
            let ctx_obj: JsObject = self.env.get_reference_value(&self.ctx_ref)?;
            let clock: JsUnknown = ctx_obj.get_named_property("clock")?;
            match clock.get_type()? {
                napi::ValueType::Object => NapiClock::new(&self.env, clock.coerce_to_object()?),
                other => Err(napi::Error::new(
                    napi::Status::ObjectExpected,
                    format!("ctx.clock is a {other:?}, not an object: the Node kernel predates it"),
                )),
            }
        })()
        .map_err(napi_failure)?;
        Ok(self.clock.get_or_init(|| Arc::new(made)).clone())
    }

    /// `ctx.meter`; a kernel released before it has no metrics signal, so its meter
    /// is one whose metrics are always off.
    fn meter(&self) -> Result<Box<dyn Meter>> {
        self.meter_named("meter")
    }

    /// `ctx.controllerMeter`; a kernel released before it answers a meter whose
    /// metrics are always off.
    fn controller_meter(&self) -> Result<Box<dyn Meter>> {
        self.meter_named("controllerMeter")
    }
}

impl NapiResourceContext {
    /// The meter at `ctx.<property>`, or an off meter where the kernel has none.
    fn meter_named(&self, property: &str) -> Result<Box<dyn Meter>> {
        let meter = (|| -> napi::Result<Option<Ref<()>>> {
            let ctx_obj: JsObject = self.env.get_reference_value(&self.ctx_ref)?;
            let meter: JsUnknown = ctx_obj.get_named_property(property)?;
            match meter.get_type()? {
                napi::ValueType::Undefined => Ok(None),
                napi::ValueType::Object => Ok(Some(self.env.create_reference(meter.coerce_to_object()?)?)),
                other => Err(napi::Error::new(
                    napi::Status::ObjectExpected,
                    format!("ctx.{property} is a {other:?}, not an object"),
                )),
            }
        })()
        .map_err(napi_failure)?;
        Ok(match meter {
            Some(meter_ref) => Box::new(NapiMeter { env: self.env, meter_ref }),
            None => Box::new(OffMeter),
        })
    }
}

/// `ctx.meter`, the Node kernel's meter for the resource's scope. Every call runs
/// on the JavaScript thread that called the controller, as `create` and `invoke`
/// do. Refs are leaked as `NapiResourceContext`'s are.
pub struct NapiMeter {
    env: Env,
    meter_ref: Ref<()>,
}

impl NapiMeter {
    /// Call `ctx.meter.<method>(name, [callback,] options)`, answering the object
    /// it returns — refused by the kernel with its own code.
    fn create(&self, method: &str, name: &str, callback: Option<JsFunction>, options: &InstrumentOptions) -> Result<Ref<()>> {
        let (meter, create_fn, mut args) = (|| -> napi::Result<(JsObject, JsFunction, Vec<JsUnknown>)> {
            let meter: JsObject = self.env.get_reference_value(&self.meter_ref)?;
            let create_fn: JsFunction = meter.get_named_property(method)?;
            let mut args = vec![self.env.create_string(name)?.into_unknown()];
            if let Some(callback) = callback {
                args.push(callback.into_unknown());
            }
            Ok((meter, create_fn, args))
        })()
        .map_err(napi_failure)?;
        args.push(options_to_js(&self.env, options).map_err(napi_failure)?);
        let created = call_into_kernel(&self.env, &meter, &create_fn, &args)?;
        (|| self.env.create_reference(created.coerce_to_object()?))().map_err(napi_failure)
    }

    fn instrument(&self, method: &str, name: &str, options: &InstrumentOptions, records: &'static str) -> Result<NapiInstrument> {
        let instrument_ref = self.create(method, name, None, options)?;
        Ok(NapiInstrument { env: self.env, instrument_ref, records })
    }

    fn observable(
        &self,
        method: &str,
        name: &str,
        callback: ObservableCallback,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn ObservableRegistration>> {
        let function = observable_callback(&self.env, callback).map_err(napi_failure)?;
        let registration_ref = self.create(method, name, Some(function), options)?;
        Ok(Box::new(NapiRegistration { env: self.env, registration_ref }))
    }
}

impl Meter for NapiMeter {
    fn create_counter(&self, name: &str, options: &InstrumentOptions) -> Result<Box<dyn Counter>> {
        Ok(Box::new(self.instrument("createCounter", name, options, "add")?))
    }
    fn create_up_down_counter(&self, name: &str, options: &InstrumentOptions) -> Result<Box<dyn UpDownCounter>> {
        Ok(Box::new(self.instrument("createUpDownCounter", name, options, "add")?))
    }
    fn create_histogram(&self, name: &str, options: &InstrumentOptions) -> Result<Box<dyn Histogram>> {
        Ok(Box::new(self.instrument("createHistogram", name, options, "record")?))
    }
    fn create_gauge(&self, name: &str, options: &InstrumentOptions) -> Result<Box<dyn Gauge>> {
        Ok(Box::new(self.instrument("createGauge", name, options, "record")?))
    }
    fn create_observable_counter(
        &self,
        name: &str,
        callback: ObservableCallback,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn ObservableRegistration>> {
        self.observable("createObservableCounter", name, callback, options)
    }
    fn create_observable_up_down_counter(
        &self,
        name: &str,
        callback: ObservableCallback,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn ObservableRegistration>> {
        self.observable("createObservableUpDownCounter", name, callback, options)
    }
    fn create_observable_gauge(
        &self,
        name: &str,
        callback: ObservableCallback,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn ObservableRegistration>> {
        self.observable("createObservableGauge", name, callback, options)
    }
}

/// A synchronous instrument the Node kernel created; `records` is its JS method,
/// `add` for a counter or up-down counter, `record` for a histogram or gauge.
pub struct NapiInstrument {
    env: Env,
    instrument_ref: Ref<()>,
    records: &'static str,
}

impl NapiInstrument {
    fn measure(&self, value: f64, attributes: &MetricAttributes) -> Result<()> {
        let (instrument, record_fn, args) = (|| -> napi::Result<(JsObject, JsFunction, [JsUnknown; 2])> {
            let instrument: JsObject = self.env.get_reference_value(&self.instrument_ref)?;
            let record_fn: JsFunction = instrument.get_named_property(self.records)?;
            let args = [self.env.create_double(value)?.into_unknown(), attributes_to_js(&self.env, attributes)?];
            Ok((instrument, record_fn, args))
        })()
        .map_err(napi_failure)?;
        call_into_kernel(&self.env, &instrument, &record_fn, &args).map(|_| ())
    }
}

impl Counter for NapiInstrument {
    fn add(&self, value: f64, attributes: &MetricAttributes) -> Result<()> {
        self.measure(value, attributes)
    }
}
impl UpDownCounter for NapiInstrument {
    fn add(&self, value: f64, attributes: &MetricAttributes) -> Result<()> {
        self.measure(value, attributes)
    }
}
impl Histogram for NapiInstrument {
    fn record(&self, value: f64, attributes: &MetricAttributes) -> Result<()> {
        self.measure(value, attributes)
    }
}
impl Gauge for NapiInstrument {
    fn record(&self, value: f64, attributes: &MetricAttributes) -> Result<()> {
        self.measure(value, attributes)
    }
}

/// An observable instrument's registration the Node kernel returned.
pub struct NapiRegistration {
    env: Env,
    registration_ref: Ref<()>,
}

impl ObservableRegistration for NapiRegistration {
    fn remove(&self) -> Result<()> {
        let (registration, remove_fn) = (|| -> napi::Result<(JsObject, JsFunction)> {
            let registration: JsObject = self.env.get_reference_value(&self.registration_ref)?;
            let remove_fn: JsFunction = registration.get_named_property("remove")?;
            Ok((registration, remove_fn))
        })()
        .map_err(napi_failure)?;
        call_into_kernel(&self.env, &registration, &remove_fn, &[]).map(|_| ())
    }
}

/// The JS callback the kernel runs once per collection: the Rust callback fills an
/// [`ObservableResult`], whose observations are reported into the kernel's
/// `result`. A callback's error or panic is thrown as the controller's own error,
/// which the kernel logs before leaving the callback's observations out.
fn observable_callback(env: &Env, callback: ObservableCallback) -> napi::Result<JsFunction> {
    env.create_function_from_closure("observe", move |cx| {
        let result: JsObject = cx.get(0)?;
        let mut observed = ObservableResult::default();
        if let Err(err) = guard(|| callback(&mut observed)) {
            return Err(controller_error(cx.env, err));
        }
        let observe: JsFunction = result.get_named_property("observe")?;
        for observation in observed.into_observations() {
            let value = cx.env.create_double(observation.value)?.into_unknown();
            let attributes = attributes_to_js(cx.env, &observation.attributes)?;
            observe.call(Some(&result), &[value, attributes])?;
        }
        Ok(())
    })
}

/// `{ unit?, description?, advice?: { explicitBucketBoundaries? } }`, as
/// `InstrumentOptions` reads on the JS side.
fn options_to_js(env: &Env, options: &InstrumentOptions) -> napi::Result<JsUnknown> {
    let mut object = env.create_object()?;
    if let Some(unit) = &options.unit {
        object.set_named_property("unit", env.create_string(unit)?)?;
    }
    if let Some(description) = &options.description {
        object.set_named_property("description", env.create_string(description)?)?;
    }
    if let Some(boundaries) = &options.advice.explicit_bucket_boundaries {
        let mut list = env.create_array_with_length(boundaries.len())?;
        for (index, boundary) in boundaries.iter().enumerate() {
            let index = u32::try_from(index)
                .map_err(|_| napi::Error::new(napi::Status::InvalidArg, "more than 2^32-1 bucket boundaries"))?;
            list.set_element(index, env.create_double(*boundary)?)?;
        }
        let mut advice = env.create_object()?;
        advice.set_named_property("explicitBucketBoundaries", list)?;
        object.set_named_property("advice", advice)?;
    }
    Ok(object.into_unknown())
}

fn attributes_to_js(env: &Env, attributes: &MetricAttributes) -> napi::Result<JsUnknown> {
    let mut object = env.create_object()?;
    for (key, value) in attributes {
        object.set_named_property(key, value_to_js(env, value)?)?;
    }
    Ok(object.into_unknown())
}

/// Call a kernel function on the JavaScript thread. What it throws is read as the
/// kernel's refusal — its `code` and `message` — so a coded error such as
/// `ERR_METRIC_INSTRUMENT_CONFLICT` reaches the controller under its own code; a
/// throw carrying no string `code` is `ERR_NAPI` with its text, as every other
/// bridge failure is.
fn call_into_kernel(env: &Env, this: &JsObject, function: &JsFunction, args: &[JsUnknown]) -> Result<JsUnknown> {
    let raw_args: Vec<sys::napi_value> = args.iter().map(|arg| unsafe { arg.raw() }).collect();
    let mut returned = std::ptr::null_mut();
    // SAFETY: every handle was made in `env` on this thread during the current call.
    let status = unsafe {
        sys::napi_call_function(env.raw(), this.raw(), function.raw(), raw_args.len(), raw_args.as_ptr(), &mut returned)
    };
    match status {
        sys::Status::napi_ok => Ok(unsafe { JsUnknown::from_raw_unchecked(env.raw(), returned) }),
        sys::Status::napi_pending_exception => {
            let mut thrown = std::ptr::null_mut();
            let cleared = unsafe { sys::napi_get_and_clear_last_exception(env.raw(), &mut thrown) };
            if cleared != sys::Status::napi_ok {
                return Err(napi_failure(napi::Error::new(
                    napi::Status::from(cleared),
                    "the kernel threw, and its exception could not be read".to_string(),
                )));
            }
            Err(thrown_failure(unsafe { JsUnknown::from_raw_unchecked(env.raw(), thrown) }))
        }
        other => Err(napi_failure(napi::Error::new(
            napi::Status::from(other),
            "calling into the kernel failed".to_string(),
        ))),
    }
}

/// Whether a failure read from JavaScript is marked `retryable: false`.
fn says_unretryable(failure: &JsObject) -> napi::Result<bool> {
    let mark: JsUnknown = failure.get_named_property("retryable")?;
    Ok(mark.get_type()? == napi::ValueType::Boolean && !mark.coerce_to_bool()?.get_value()?)
}

/// A value the kernel threw, as a controller error.
fn thrown_failure(thrown: JsUnknown) -> ControllerError {
    let read = (|| -> napi::Result<ControllerError> {
        if thrown.get_type()? == napi::ValueType::Object {
            let object = thrown.coerce_to_object()?;
            let code: JsUnknown = object.get_named_property("code")?;
            if code.get_type()? == napi::ValueType::String {
                let code = code.coerce_to_string()?.into_utf8()?.into_owned()?;
                let message: JsUnknown = object.get_named_property("message")?;
                let message = message.coerce_to_string()?.into_utf8()?.into_owned()?;
                let mut error = ControllerError::new(code, message);
                error.unretryable = says_unretryable(&object)?;
                return Ok(error);
            }
            let text = object.into_unknown().coerce_to_string()?.into_utf8()?.into_owned()?;
            return Ok(ControllerError::new("ERR_NAPI", text));
        }
        Ok(ControllerError::new("ERR_NAPI", thrown.coerce_to_string()?.into_utf8()?.into_owned()?))
    })();
    read.unwrap_or_else(napi_failure)
}

/// Concrete `DataValidator` backed by a JS validator object with a `validate`
/// method. Same Drop policy as `NapiResourceContext` — Refs are leaked.
pub struct NapiDataValidator {
    env: Env,
    validator_ref: Ref<()>,
}

impl DataValidator for NapiDataValidator {
    fn validate(&self, data: &Value) -> Result<()> {
        (|| -> napi::Result<()> {
            let validator_obj: JsObject = self.env.get_reference_value(&self.validator_ref)?;
            let validate_fn: JsFunction = validator_obj.get_named_property("validate")?;
            let arg = value_to_js(&self.env, data)?;
            // The JS validate() throws on invalid input — napi-rs converts the
            // thrown Error into Err(napi::Error), which `napi_failure` maps to
            // ControllerError so the caller surfaces it as a controller error.
            validate_fn.call(Some(&validator_obj), &[arg])?;
            Ok(())
        })()
        .map_err(napi_failure)
    }
}

/// Convert a JS value into `serde_json::Value` via napi-rs's serde-json
/// feature. The macro uses this on the input/output of every napi-bound
/// method so the user's controller code only ever sees `Value`. A failure is
/// napi's own error, thrown unmarked: the bridge refusing a value it cannot
/// represent (bytes, a stream, a function) is not an error the controller
/// returned.
pub fn js_to_value(env: &Env, val: JsUnknown) -> napi::Result<Value> {
    env.from_js_value(val)
}

/// The largest integer a JS number holds exactly, `Number.MAX_SAFE_INTEGER`.
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

/// Convert `serde_json::Value` to a JS value. Fails unmarked, like
/// [`js_to_value`].
///
/// An integer within ±(2^53−1) is a number and any other is a `BigInt`, whatever
/// its sign — one rule, where napi's serializer makes a positive integer above
/// `u32::MAX` a `BigInt` and leaves a negative one a number.
pub fn value_to_js(env: &Env, val: &Value) -> napi::Result<JsUnknown> {
    Ok(match val {
        Value::Null => env.get_null()?.into_unknown(),
        Value::Bool(b) => env.get_boolean(*b)?.into_unknown(),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                if i.unsigned_abs() <= MAX_SAFE_INTEGER {
                    env.create_int64(i)?.into_unknown()
                } else {
                    env.create_bigint_from_i64(i)?.into_unknown()?
                }
            } else if let Some(u) = n.as_u64() {
                env.create_bigint_from_u64(u)?.into_unknown()?
            } else {
                let f = n.as_f64().expect("a JSON number is an integer or a double");
                env.create_double(f)?.into_unknown()
            }
        }
        Value::String(s) => env.create_string(s)?.into_unknown(),
        Value::Array(items) => {
            let mut array = env.create_array_with_length(items.len())?;
            for (index, item) in items.iter().enumerate() {
                let index = u32::try_from(index).map_err(|_| {
                    napi::Error::new(napi::Status::InvalidArg, "an array longer than 2^32-1 elements")
                })?;
                array.set_element(index, value_to_js(env, item)?)?;
            }
            array.into_unknown()
        }
        Value::Object(members) => {
            let mut object = env.create_object()?;
            for (key, member) in members {
                object.set_named_property(key, value_to_js(env, member)?)?;
            }
            object.into_unknown()
        }
    })
}

/// The function context backed by the JS `FunctionContext` object `create`
/// received, valid for the synchronous duration of that call.
pub struct NapiFunctionContext<'a> {
    env: &'a Env,
    ctx: &'a JsObject,
}

impl<'a> NapiFunctionContext<'a> {
    pub fn new(env: &'a Env, ctx: &'a JsObject) -> Self {
        Self { env, ctx }
    }
}

impl FunctionContext for NapiFunctionContext<'_> {
    fn log(&self, severity: SeverityNumber, message: &str) -> Result<()> {
        (|| -> napi::Result<()> {
            let logger: JsObject = self.ctx.get_named_property("log")?;
            let log: JsFunction = logger.get_named_property("log")?;
            let severity = self.env.create_int64(severity)?.into_unknown();
            let message = self.env.create_string(message)?.into_unknown();
            log.call(Some(&logger), &[severity, message])?;
            Ok(())
        })()
        .map_err(napi_failure)
    }
}

/// Build a function instance from its resource's plain JSON — the body of the
/// `create` a `#[function]` bridge exports, with a panic reported as
/// `ERR_CONTROLLER_PANIC`.
pub fn create_function<F: Function>(env: &Env, config_json: &str, ctx: &JsObject) -> Result<F> {
    guard(|| {
        let config = function_wire::config::<F>(config_json.as_bytes())?;
        F::create(config, &NapiFunctionContext::new(env, ctx))
    })
}

/// Call a function instance with the typed frame of its arguments, returning the
/// typed frame of its result — the body of the bridge's `callFrame`.
pub fn call_function<F: Function>(instance: Option<&F>, args_frame: &str) -> Result<String> {
    guard(|| {
        let instance = instance.ok_or_else(|| {
            ControllerError::new("ERR_FUNCTION_DESTROYED", "the function instance was destroyed and cannot be called")
        })?;
        function_wire::call(instance, args_frame.as_bytes())
    })
}

/// Drop a function instance the garbage collector released before the kernel
/// destroyed it. There is no caller to hand a failure to, and a panic unwinding
/// into the collector's finalizer aborts the process, so a panic in its `Drop`
/// is caught and written to stderr — the one place left to report it.
pub fn finalize_function<F: Function>(instance: Option<F>) {
    if instance.is_none() {
        return;
    }
    if let Err(err) = destroy_function(instance) {
        eprintln!(
            "telo: a Rust function released by the garbage collector without being destroyed failed in its Drop: {err}"
        );
    }
}

/// Drop a function instance, reporting a panic in its `Drop`.
pub fn destroy_function<F: Function>(instance: Option<F>) -> Result<()> {
    guard(|| {
        drop(instance);
        Ok(())
    })
}

/// Build an [`InvokeContext`] whose token polls the JS `InvokeContext` object
/// passed as the invoke's second argument. Each `is_cancelled()` reads
/// `ctx.cancellation.isCancelled` (a getter) — a per-poll callback into JS,
/// valid for the synchronous duration of the controller's `invoke()`. With no
/// object (a direct napi call), the token is never cancelled.
pub fn invoke_context_from_js(ctx: Option<JsObject>) -> InvokeContext {
    match ctx {
        // In process the owner is an object, not an id: there is none to carry.
        Some(obj) => InvokeContext {
            cancellation: CancellationToken::from_poll(move || poll_cancelled(&obj)),
            owner: None,
        },
        None => InvokeContext::never(),
    }
}

fn poll_cancelled(ctx: &JsObject) -> bool {
    fn read(ctx: &JsObject) -> napi::Result<bool> {
        let cancellation: JsObject = ctx.get_named_property("cancellation")?;
        let cancelled: bool = cancellation.get_named_property("isCancelled")?;
        Ok(cancelled)
    }
    // A read failure (shape drift, torn-down handle) defaults to "not cancelled"
    // rather than spuriously aborting live work.
    read(ctx).unwrap_or(false)
}
