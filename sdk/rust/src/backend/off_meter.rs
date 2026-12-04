//! The meter of a host whose metrics are always off: the Rust kernel, which
//! refuses `metrics:`, and a Node kernel released before `ctx.meter`. No metric
//! sink is ever attached there, so every measurement is one the kernel would
//! discard and no observable callback is ever asked for. Shared by both
//! backends, and like them it has no Node twin: a Node controller always runs on
//! the kernel's own `ctx.meter`.

use crate::meter::{
    Counter, Gauge, Histogram, InstrumentOptions, Meter, MetricAttributes, ObservableCallback,
    ObservableRegistration, UpDownCounter,
};
use crate::Result;

/// The meter of a kernel whose metrics are always off. **Polyglot debt:** it checks
/// no instrument identity, which a kernel hosting the signal does at creation.
pub(crate) struct OffMeter;

#[allow(unused_variables)]
impl Meter for OffMeter {
    fn create_counter(&self, name: &str, options: &InstrumentOptions) -> Result<Box<dyn Counter>> {
        Ok(Box::new(OffInstrument))
    }
    fn create_up_down_counter(
        &self,
        name: &str,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn UpDownCounter>> {
        Ok(Box::new(OffInstrument))
    }
    fn create_histogram(
        &self,
        name: &str,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn Histogram>> {
        Ok(Box::new(OffInstrument))
    }
    fn create_gauge(&self, name: &str, options: &InstrumentOptions) -> Result<Box<dyn Gauge>> {
        Ok(Box::new(OffInstrument))
    }
    fn create_observable_counter(
        &self,
        name: &str,
        callback: ObservableCallback,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn ObservableRegistration>> {
        Ok(Box::new(OffInstrument))
    }
    fn create_observable_up_down_counter(
        &self,
        name: &str,
        callback: ObservableCallback,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn ObservableRegistration>> {
        Ok(Box::new(OffInstrument))
    }
    fn create_observable_gauge(
        &self,
        name: &str,
        callback: ObservableCallback,
        options: &InstrumentOptions,
    ) -> Result<Box<dyn ObservableRegistration>> {
        Ok(Box::new(OffInstrument))
    }
}

struct OffInstrument;

#[allow(unused_variables)]
impl Counter for OffInstrument {
    fn add(&self, value: f64, attributes: &MetricAttributes) -> Result<()> {
        Ok(())
    }
}
#[allow(unused_variables)]
impl UpDownCounter for OffInstrument {
    fn add(&self, value: f64, attributes: &MetricAttributes) -> Result<()> {
        Ok(())
    }
}
#[allow(unused_variables)]
impl Histogram for OffInstrument {
    fn record(&self, value: f64, attributes: &MetricAttributes) -> Result<()> {
        Ok(())
    }
}
#[allow(unused_variables)]
impl Gauge for OffInstrument {
    fn record(&self, value: f64, attributes: &MetricAttributes) -> Result<()> {
        Ok(())
    }
}
impl ObservableRegistration for OffInstrument {
    fn remove(&self) -> Result<()> {
        Ok(())
    }
}
