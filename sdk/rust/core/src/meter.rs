//! The metrics signal's controller surface — `ResourceContext::meter` — the
//! recording half of `sdk/nodejs/src/meter.ts` (`kernel/specs/metrics.md` §9).
//!
//! A controller creates instruments and records to them; the aggregation, the
//! views and the export are the kernel's, so a controller never sees a point and
//! the export shapes a metric sink receives have no twin here. Each backend
//! supplies the implementations: napi reaches the Node kernel's `ctx.meter`, and
//! the protocol's carriers cross as the `Meter.*` messages
//! (`kernel/specs/controller-protocol.md` §9.5).

use serde_json::{Map, Value};

use crate::traits::Result;

/// A measurement's attributes: each value a scalar or a homogeneous list of
/// scalars, keyed by attribute name.
pub type MetricAttributes = Map<String, Value>;

/// What an instrument is created with besides its name.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct InstrumentOptions {
    /// A UCUM unit (`s`, `By`, `{request}`). Part of the instrument's identity;
    /// absent is the empty unit.
    pub unit: Option<String>,
    pub description: Option<String>,
    pub advice: InstrumentAdvice,
}

/// Advisory parameters a view may override.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct InstrumentAdvice {
    /// Bucket upper bounds of a histogram's default aggregation, strictly increasing.
    pub explicit_bucket_boundaries: Option<Vec<f64>>,
}

/// A monotonic sum: `add` takes a non-negative value.
pub trait Counter {
    fn add(&self, value: f64, attributes: &MetricAttributes) -> Result<()>;
}

/// A sum that rises and falls (items in flight, a pool's size).
pub trait UpDownCounter {
    fn add(&self, value: f64, attributes: &MetricAttributes) -> Result<()>;
}

/// A distribution of measurements (a latency, a payload size).
pub trait Histogram {
    fn record(&self, value: f64, attributes: &MetricAttributes) -> Result<()>;
}

/// A value whose latest measurement is what matters (a temperature).
pub trait Gauge {
    fn record(&self, value: f64, attributes: &MetricAttributes) -> Result<()>;
}

/// One value an observable callback reports.
#[derive(Debug, Clone, PartialEq)]
pub struct Observation {
    pub value: f64,
    pub attributes: MetricAttributes,
}

/// What an observable instrument's callback reports into, once per collection.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ObservableResult {
    observations: Vec<Observation>,
}

impl ObservableResult {
    /// An observable counter or up-down counter reports its cumulative total, an
    /// observable gauge its current value, once per attribute set.
    pub fn observe(&mut self, value: f64, attributes: MetricAttributes) {
        self.observations.push(Observation { value, attributes });
    }

    pub fn into_observations(self) -> Vec<Observation> {
        self.observations
    }
}

/// Called once per collection. A callback returning an error is reported on the
/// kernel's log and its observations are left out of that collection.
pub type ObservableCallback = Box<dyn Fn(&mut ObservableResult) -> Result<()>>;

/// An observable instrument's callback, registered. `remove` is the registration's
/// inverse: no later collection runs the callback.
pub trait ObservableRegistration {
    fn remove(&self) -> Result<()>;
}

/// Creates instruments under the instrumentation scope of the module declaring the
/// resource's kind. Creating an instrument again with the same name, kind and unit
/// answers the same instrument; the same name with another kind or unit, or a name
/// under the runtime's reserved `telo.` prefix, is refused with
/// `ERR_METRIC_INSTRUMENT_CONFLICT`. Recording costs nothing while the application
/// lists no metric sink.
pub trait Meter {
    fn create_counter(&self, name: &str, options: &InstrumentOptions) -> Result<Box<dyn Counter>>;
    fn create_up_down_counter(
        &self,
        name: &str,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn UpDownCounter>>;
    fn create_histogram(
        &self,
        name: &str,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn Histogram>>;
    fn create_gauge(&self, name: &str, options: &InstrumentOptions) -> Result<Box<dyn Gauge>>;
    fn create_observable_counter(
        &self,
        name: &str,
        callback: ObservableCallback,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn ObservableRegistration>>;
    fn create_observable_up_down_counter(
        &self,
        name: &str,
        callback: ObservableCallback,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn ObservableRegistration>>;
    fn create_observable_gauge(
        &self,
        name: &str,
        callback: ObservableCallback,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn ObservableRegistration>>;
}
