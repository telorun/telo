//! A controller recording through its context's meter, for asserting that what a
//! Rust controller records reaches the application's metric sinks. `create` makes
//! a counter `<prefix>.calls`, a histogram `<prefix>.size` and an observable gauge
//! `<prefix>.depth` that observes 7 for the queue `orders`, and a counter
//! `<prefix>.own` through its controller meter. An input setting
//! `conflict: true` creates a histogram under the counter's name and returns the
//! code the kernel refused it with; any other adds 1 to each counter and records
//! 42 to the histogram.

use telorun_sdk::{
    controller, Controller, ControllerError, Counter, Histogram, InstrumentAdvice,
    InstrumentOptions, InvokeContext, Meter, MetricAttributes, ObservableRegistration,
    ResourceContext, Result, Value,
};

pub struct MeterProbe {
    prefix: String,
    meter: Box<dyn Meter>,
    calls: Box<dyn Counter>,
    size: Box<dyn Histogram>,
    own: Box<dyn Counter>,
    // Held, never read: the gauge stays registered for the controller's life.
    #[allow(dead_code)]
    depth: Box<dyn ObservableRegistration>,
}

fn attributes(value: Value) -> MetricAttributes {
    match value {
        Value::Object(map) => map,
        _ => MetricAttributes::new(),
    }
}

#[controller]
// codeql[rust/access-invalid-pointer] napi-derive's generated unwrap starts from null_mut() and napi_unwrap fills it through an out-parameter, which this query cannot see
impl Controller for MeterProbe {
    fn create(manifest: Value, ctx: &dyn ResourceContext) -> Result<Self> {
        let prefix = manifest
            .get("prefix")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                ControllerError::new("ERR_FIXTURE_CREATE", "the probe needs a `prefix`")
            })?
            .to_string();
        let meter = ctx.meter()?;
        let calls = meter.create_counter(
            &format!("{prefix}.calls"),
            &InstrumentOptions {
                unit: Some("{call}".into()),
                ..Default::default()
            },
        )?;
        let size = meter.create_histogram(
            &format!("{prefix}.size"),
            &InstrumentOptions {
                unit: Some("By".into()),
                description: Some("Payload size.".into()),
                advice: InstrumentAdvice {
                    explicit_bucket_boundaries: Some(vec![10.0, 100.0]),
                },
            },
        )?;
        let depth = meter.create_observable_gauge(
            &format!("{prefix}.depth"),
            Box::new(|result| {
                result.observe(7.0, attributes(serde_json::json!({ "queue": "orders" })));
                Ok(())
            }),
            &InstrumentOptions::default(),
        )?;
        let own = ctx
            .controller_meter()?
            .create_counter(&format!("{prefix}.own"), &InstrumentOptions::default())?;
        Ok(Self {
            prefix,
            meter,
            calls,
            size,
            own,
            depth,
        })
    }

    #[allow(unused_variables)]
    fn invoke(&self, input: Value, ctx: &InvokeContext) -> Result<Value> {
        if input.get("conflict") == Some(&Value::Bool(true)) {
            return match self.meter.create_histogram(
                &format!("{}.calls", self.prefix),
                &InstrumentOptions::default(),
            ) {
                Ok(_) => Err(ControllerError::new(
                    "ERR_FIXTURE",
                    "a histogram under the counter's name was not refused",
                )),
                Err(refusal) => Ok(serde_json::json!({ "conflict": refusal.code })),
            };
        }
        self.calls
            .add(1.0, &attributes(serde_json::json!({ "channel": "web" })))?;
        self.size.record(42.0, &MetricAttributes::new())?;
        self.own.add(1.0, &MetricAttributes::new())?;
        Ok(serde_json::json!({ "recorded": true }))
    }
}
