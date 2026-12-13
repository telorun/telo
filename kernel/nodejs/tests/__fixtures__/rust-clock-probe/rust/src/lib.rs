//! A controller arming a timer on its context's clock: `invoke` with `arm` (ms) arms
//! one that sets a flag, as background when `background` is true, and any invoke
//! answers whether the flag is set.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use telorun_sdk::{controller, Clock, Controller, InvokeContext, ResourceContext, Result, ScheduleOptions, Value};

pub struct ClockProbe {
    clock: Arc<dyn Clock>,
    fired: Arc<AtomicBool>,
}

#[controller]
// codeql[rust/access-invalid-pointer] napi-derive's generated unwrap starts from null_mut() and napi_unwrap fills it through an out-parameter, which this query cannot see
impl Controller for ClockProbe {
    fn create(_manifest: Value, ctx: &dyn ResourceContext) -> Result<Self> {
        Ok(Self { clock: ctx.clock()?, fired: Arc::new(AtomicBool::new(false)) })
    }

    fn invoke(&self, input: Value, _ctx: &InvokeContext) -> Result<Value> {
        if let Some(ms) = input.get("arm").and_then(Value::as_u64) {
            let fired = self.fired.clone();
            let background = input.get("background").and_then(Value::as_bool).unwrap_or(false);
            self.clock.schedule(
                Duration::from_millis(ms),
                Box::new(move || fired.store(true, Ordering::SeqCst)),
                ScheduleOptions { background },
            )?;
        }
        Ok(serde_json::json!({ "fired": self.fired.load(Ordering::SeqCst) }))
    }
}
