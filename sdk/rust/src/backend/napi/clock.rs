//! The napi backend's clock: the Node kernel's `ctx.clock`, served or not. Every
//! reading and arm is made on the JavaScript thread — directly when the caller is on
//! it, posted and waited for from any other thread (the `run` thread among them).

use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::Duration;

use napi::{Env, JsFunction, JsNumber, JsObject, JsUnknown};

use super::lifecycle::{reply, HostThread, JsHandle};
use super::napi_failure;
use crate::{guard, Clock, ControllerError, Disarm, Fire, Result, ScheduleOptions, Timestamp};

/// An `Env` carried with the thread it is valid on.
#[derive(Clone, Copy)]
struct JsThreadEnv(Env);

// SAFETY: the env is read only when the current thread is the JavaScript thread the
// clock was made on (`NapiClock::on_js_thread`); every other thread goes through
// the posted job, which is handed its own.
unsafe impl Send for JsThreadEnv {}
unsafe impl Sync for JsThreadEnv {}

pub struct NapiClock {
    clock: Arc<JsHandle>,
    host: HostThread,
    env: JsThreadEnv,
}

impl NapiClock {
    /// Must be made on the JavaScript thread, from the resource context's `ctx.clock`.
    pub(super) fn new(env: &Env, clock: JsObject) -> napi::Result<Self> {
        let host = HostThread::new(env)?;
        let clock = Arc::new(JsHandle::new(env, clock, &host)?);
        Ok(Self { clock, host, env: JsThreadEnv(*env) })
    }

    fn on_js_thread<T: Send + 'static>(
        &self,
        what: &str,
        job: impl FnOnce(Env, &JsHandle) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        if thread::current().id() == self.host.js_thread {
            return job(self.env.0, &self.clock);
        }
        let clock = self.clock.clone();
        self.host.ask(what, move |env, answer| reply(&answer, job(env, &clock)))
    }
}

fn read_ms(env: Env, clock: &JsHandle, method: &str) -> Result<f64> {
    (|| -> napi::Result<f64> {
        let clock: JsObject = clock.get(&env)?;
        let read: JsFunction = clock.get_named_property(method)?;
        let ms: JsNumber = read.call_without_args(Some(&clock))?.coerce_to_number()?;
        ms.get_double()
    })()
    .map_err(napi_failure)
}

impl Clock for NapiClock {
    fn now(&self) -> Result<Timestamp> {
        let ms = self.on_js_thread("clock.now()", |env, clock| read_ms(env, clock, "now"))?;
        if !ms.is_finite() {
            return Err(ControllerError::new(
                "ERR_CONTROLLER_INVALID",
                format!("ctx.clock.now() answered {ms}, not a number of epoch milliseconds"),
            ));
        }
        let whole = ms.floor();
        Timestamp::from_unix_nanos(whole as i128 * 1_000_000 + ((ms - whole) * 1e6).round() as i128).ok_or_else(|| {
            ControllerError::new("ERR_CONTROLLER_INVALID", "ctx.clock.now() answered an instant outside the range of a timestamp")
        })
    }

    fn monotonic_now(&self) -> Result<Duration> {
        let ms = self.on_js_thread("clock.monotonicNow()", |env, clock| read_ms(env, clock, "monotonicNow"))?;
        if !ms.is_finite() || ms < 0.0 {
            return Err(ControllerError::new(
                "ERR_CONTROLLER_INVALID",
                format!("ctx.clock.monotonicNow() answered {ms}, not a non-negative number of milliseconds"),
            ));
        }
        Ok(Duration::from_secs_f64(ms / 1000.0))
    }

    fn schedule(&self, delay: Duration, fire: Fire, options: ScheduleOptions) -> Result<Disarm> {
        let disarm = self.on_js_thread("clock.schedule()", move |env, clock| {
            let fire = Mutex::new(Some(fire));
            (|| -> napi::Result<JsHandle> {
                let clock_object: JsObject = clock.get(&env)?;
                let schedule: JsFunction = clock_object.get_named_property("schedule")?;
                let on_due = env.create_function_from_closure("fire", move |_| {
                    let fire = fire.lock().unwrap_or_else(PoisonError::into_inner).take();
                    if let Some(fire) = fire {
                        if let Err(err) = guard(|| Ok(fire())) {
                            eprintln!("telo: a timer armed on a Rust controller's clock failed while firing: {err}");
                        }
                    }
                    Ok(())
                })?;
                let ms = env.create_double(delay.as_secs_f64() * 1000.0)?.into_unknown();
                let mut armed_as = env.create_object()?;
                armed_as.set_named_property("background", env.get_boolean(options.background)?)?;
                let disarm: JsUnknown =
                    schedule.call(Some(&clock_object), &[ms, on_due.into_unknown(), armed_as.into_unknown()])?;
                JsHandle::new(&env, disarm, &clock.host())
            })()
            .map_err(napi_failure)
        })?;
        let disarm = Arc::new(disarm);
        let clock = NapiClock { clock: self.clock.clone(), host: self.host.clone(), env: self.env };
        Ok(Disarm::new(move || {
            let called = clock.on_js_thread("a timer's disarm", move |env, _| {
                (|| -> napi::Result<()> {
                    let disarm: JsFunction = disarm.get(&env)?;
                    disarm.call_without_args(None)?;
                    Ok(())
                })()
                .map_err(napi_failure)
            });
            if let Err(err) = called {
                eprintln!("telo: a timer armed on a Rust controller's clock could not be disarmed: {err}");
            }
        }))
    }
}
