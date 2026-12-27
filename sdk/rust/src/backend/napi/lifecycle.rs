//! The napi backend's `init` / `run` lifecycle and its [`RunContext`] — no Node
//! twin: a Node controller runs on the kernel's own thread and needs no bridge.
//!
//! A claim waits on the Node kernel (`ctx.claimListener` answers a promise), and
//! the JavaScript thread cannot wait on itself. So `run`, every effect body and
//! every inverse run on a thread of their own and answer a promise, and whatever
//! they ask of the kernel is posted to the JavaScript thread and waited for. A
//! JavaScript value they hold is reached only from that thread.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::io;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread::{self, ThreadId};

use napi::threadsafe_function::{ThreadSafeCallContext, ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{
    Env, JsFunction, JsObject, JsTypedArray, JsUndefined, JsUnknown, NapiRaw, NapiValue, Ref, TypedArrayType, ValueType,
};

use super::{controller_error, napi_failure, says_unretryable, NapiResourceContext};
use crate::effect::EffectBody;
use crate::host_listener::backend::{ConnectionIo, DatagramClaim, StreamClaim};
use crate::{
    guard, CancellationToken, ClaimedDatagramListener, ClaimedListener, CloseError, Controller, ControllerError,
    EffectChain, HandedConnection, HandedDatagram, Inverse, ListenerSupplier, Result, RunContext,
};

/// Connections handed over and not yet taken by `accept`, at most. One arriving
/// past it is closed with `ECONNREFUSED`, as a full listen backlog refuses one.
const ACCEPT_BACKLOG: usize = 128;

/// Bytes of datagrams handed over and not yet taken by `recv`, at most — the
/// bound a holder keeps per socket (§9.4). One that would exceed it is dropped, as
/// a full receive buffer drops one.
const HELD_DATAGRAM_BYTES: usize = 262_144;

type HostJob = Box<dyn FnOnce(Env) + Send>;
pub(super) type Answer<T> = SyncSender<Result<T>>;
type Resolver = Box<dyn FnOnce(Env) -> napi::Result<JsUnknown> + Send>;

/// Posts work to the JavaScript thread.
#[derive(Clone)]
pub(super) struct HostThread {
    jobs: ThreadsafeFunction<HostJob>,
    pub(super) js_thread: ThreadId,
}

impl HostThread {
    pub(super) fn new(env: &Env) -> napi::Result<Self> {
        let carrier = env.create_function_from_closure("teloHostJob", |_| Ok(()))?;
        let mut jobs = env.create_threadsafe_function(&carrier, 0, |cx: ThreadSafeCallContext<HostJob>| {
            (cx.value)(cx.env);
            Ok(Vec::<JsUndefined>::new())
        })?;
        // A posted job never keeps the application running; a hold or a pending
        // answer does.
        jobs.unref(env)?;
        Ok(Self { jobs, js_thread: thread::current().id() })
    }

    fn post(&self, job: impl FnOnce(Env) + Send + 'static) -> std::result::Result<(), napi::Status> {
        match self.jobs.call(Ok(Box::new(job)), ThreadsafeFunctionCallMode::NonBlocking) {
            napi::Status::Ok => Ok(()),
            status => Err(status),
        }
    }

    /// Run `job` on the JavaScript thread and wait for what it answers.
    pub(super) fn ask<T: Send + 'static>(&self, what: &str, job: impl FnOnce(Env, Answer<T>) + Send + 'static) -> Result<T> {
        if thread::current().id() == self.js_thread {
            return Err(ControllerError::new(
                "ERR_NAPI",
                format!(
                    "{what} was asked on the JavaScript thread, which it would wait on: ask it from `run`, an effect body, \
                     an inverse or a thread of the controller's own, never from `create`, `init` or `invoke`"
                ),
            ));
        }
        let (answer, answered) = sync_channel(1);
        self.post(move |env| job(env, answer)).map_err(|status| {
            ControllerError::new("ERR_NAPI", format!("{what} could not reach the JavaScript thread: {status:?}"))
        })?;
        answered.recv().map_err(|_| {
            ControllerError::new("ERR_NAPI", format!("{what} was dropped by the JavaScript thread before it answered"))
        })?
    }
}

/// Hand a job's answer to the thread waiting for it. That thread holds the
/// receiver until it has the answer, so a send fails only once it is gone, with
/// nobody left to tell.
pub(super) fn reply<T>(answer: &Answer<T>, value: Result<T>) {
    let _ = answer.send(value);
}

/// A JavaScript value held across threads and read only on the JavaScript thread.
pub(super) struct JsHandle {
    reference: Option<Ref<()>>,
    host: HostThread,
}

impl JsHandle {
    pub(super) fn new(env: &Env, value: impl NapiRaw, host: &HostThread) -> napi::Result<Self> {
        Ok(Self { reference: Some(env.create_reference(value)?), host: host.clone() })
    }

    pub(super) fn host(&self) -> HostThread {
        self.host.clone()
    }

    pub(super) fn get<T: NapiValue>(&self, env: &Env) -> napi::Result<T> {
        env.get_reference_value(self.reference.as_ref().expect("a handle holds its reference until dropped"))
    }
}

impl Drop for JsHandle {
    fn drop(&mut self) {
        if let Some(mut reference) = self.reference.take() {
            // Fails only while the environment shuts down, which frees every
            // reference itself.
            let _ = self.host.post(move |env| {
                if let Err(err) = reference.unref(env) {
                    eprintln!("telo: a Rust controller's handle on a JavaScript value could not be released: {}", err.reason);
                }
            });
        }
    }
}

/// `value` read again as `T`, within the same call.
fn same<T: NapiValue>(env: &Env, value: &impl NapiRaw) -> T {
    unsafe { T::from_raw_unchecked(env.raw(), value.raw()) }
}

fn text(value: JsUnknown) -> napi::Result<String> {
    value.coerce_to_string()?.into_utf8()?.into_owned()
}

/// A JavaScript rejection or throw as a controller error: its `code` when it
/// carries one as text, its `message`, else its text.
fn js_failure(reason: JsUnknown) -> ControllerError {
    let read = || -> napi::Result<ControllerError> {
        if reason.get_type()? == ValueType::Object {
            let object: JsObject = unsafe { reason.cast() };
            let code: JsUnknown = object.get_named_property("code")?;
            let message: JsUnknown = object.get_named_property("message")?;
            let coded = code.get_type()? == ValueType::String;
            let code = if coded { text(code)? } else { "ERR_NAPI".to_string() };
            let message = if message.get_type()? == ValueType::String {
                text(message)?
            } else {
                text(unsafe { reason.cast() })?
            };
            let mut error = ControllerError::new(code, message);
            error.unretryable = coded && says_unretryable(&object)?;
            return Ok(error);
        }
        Ok(ControllerError::new("ERR_NAPI", text(unsafe { reason.cast() })?))
    };
    read().unwrap_or_else(napi_failure)
}

/// Answer what `value` settles to — at once when it is not a promise.
fn answer_settled<T, F>(env: Env, value: JsUnknown, answer: Answer<T>, read: F)
where
    T: Send + 'static,
    F: FnOnce(Env, JsUnknown) -> Result<T> + 'static,
{
    let then = (|| -> napi::Result<Option<JsFunction>> {
        if value.get_type()? != ValueType::Object {
            return Ok(None);
        }
        let then: JsUnknown = unsafe { value.cast::<JsObject>() }.get_named_property("then")?;
        Ok((then.get_type()? == ValueType::Function).then(|| unsafe { then.cast() }))
    })();
    let then = match then {
        Ok(Some(then)) => then,
        Ok(None) => return reply(&answer, read(env, value)),
        Err(err) => return reply(&answer, Err(napi_failure(err))),
    };
    let read = Rc::new(RefCell::new(Some(read)));
    let (resolved, rejected) = (answer.clone(), answer.clone());
    let attached = (|| -> napi::Result<()> {
        let on_resolved = env.create_function_from_closure("resolved", move |cx| {
            let value: JsUnknown = cx.get(0)?;
            let outcome = match read.borrow_mut().take() {
                Some(read) => read(*cx.env, value),
                None => Err(ControllerError::new("ERR_NAPI", "a promise resolved twice")),
            };
            reply(&resolved, outcome);
            Ok(())
        })?;
        let on_rejected = env.create_function_from_closure("rejected", move |cx| {
            reply(&rejected, Err(js_failure(cx.get(0)?)));
            Ok(())
        })?;
        let promise: JsObject = unsafe { value.cast() };
        then.call(Some(&promise), &[on_resolved, on_rejected])?;
        Ok(())
    })();
    if let Err(err) = attached {
        reply(&answer, Err(napi_failure(err)));
    }
}

/// Call `method` on `target` with what `args` builds, and wait for what it
/// settles to.
fn settle_method(
    host: &HostThread,
    what: &str,
    target: &Arc<JsHandle>,
    method: &'static str,
    args: impl FnOnce(&Env) -> napi::Result<Vec<JsUnknown>> + Send + 'static,
) -> Result<()> {
    let target = target.clone();
    host.ask(what, move |env, answer| {
        let called = (|| -> napi::Result<JsUnknown> {
            let object: JsObject = target.get(&env)?;
            let function: JsFunction = object.get_named_property(method)?;
            let args = args(&env)?;
            function.call(Some(&object), &args)
        })();
        match called {
            Ok(settled) => answer_settled(env, settled, answer, |_, _| Ok(())),
            Err(err) => reply(&answer, Err(napi_failure(err))),
        }
    })
}

/// Run `work` on a thread of its own, answering a promise with what `answer`
/// makes of its outcome on the JavaScript thread.
fn off_js_thread<D: Send + 'static>(
    env: &Env,
    name: &str,
    work: impl FnOnce() -> Result<D> + Send + 'static,
    answer: impl FnOnce(Env, Result<D>) -> napi::Result<JsUnknown> + Send + 'static,
) -> napi::Result<JsObject> {
    let (deferred, promise) = env.create_deferred::<JsUnknown, Resolver>()?;
    let pending = Arc::new(Mutex::new(Some(deferred)));
    let taken = pending.clone();
    let spawned = thread::Builder::new().name(format!("telo {name}")).spawn(move || {
        let outcome = guard(work);
        if let Some(deferred) = taken.lock().unwrap_or_else(PoisonError::into_inner).take() {
            deferred.resolve(Box::new(move |env| answer(env, outcome)));
        }
    });
    if let Err(err) = spawned {
        if let Some(deferred) = pending.lock().unwrap_or_else(PoisonError::into_inner).take() {
            deferred.reject(napi::Error::from_reason(format!("could not start a thread for {name}: {err}")));
        }
    }
    Ok(promise)
}

/// The chain as the kernel's own: each step through `ctx.effect` / `.effect`, its
/// body and inverse run off the JavaScript thread. An empty chain is `undefined`.
fn chain_to_js(env: &Env, ctx: &JsObject, chain: EffectChain) -> napi::Result<JsUnknown> {
    let mut steps = chain.into_steps().into_iter();
    let Some(first) = steps.next() else {
        return Ok(env.get_undefined()?.into_unknown());
    };
    let mut current = add_step(env, ctx, first)?;
    for step in steps {
        current = add_step(env, &current, step)?;
    }
    Ok(current.into_unknown())
}

fn add_step(env: &Env, holder: &JsObject, (reason, body): (String, EffectBody)) -> napi::Result<JsObject> {
    let effect: JsFunction = holder.get_named_property("effect")?;
    let body = effect_body(env, &reason, body)?;
    effect
        .call(Some(holder), &[env.create_string(&reason)?.into_unknown(), body.into_unknown()])?
        .coerce_to_object()
}

fn effect_body(env: &Env, reason: &str, body: EffectBody) -> napi::Result<JsFunction> {
    let body = RefCell::new(Some(body));
    let name = reason.to_string();
    env.create_function_from_closure(reason, move |cx| {
        let body = body
            .borrow_mut()
            .take()
            .ok_or_else(|| napi::Error::from_reason(format!("the effect '{name}' was performed twice")))?;
        off_js_thread(cx.env, &name, body, |env, outcome| match outcome {
            Ok(inverse) => effect_outcome(&env, inverse),
            Err(err) => Err(controller_error(&env, err)),
        })
    })
}

fn effect_outcome(env: &Env, inverse: Option<Inverse>) -> napi::Result<JsUnknown> {
    let mut outcome = env.create_object()?;
    outcome.set_named_property("result", env.get_undefined()?)?;
    if let Some(inverse) = inverse {
        let inverse = RefCell::new(Some(inverse));
        let undo = env.create_function_from_closure("inverse", move |cx| {
            let inverse = inverse
                .borrow_mut()
                .take()
                .ok_or_else(|| napi::Error::from_reason("an effect's inverse ran twice"))?;
            off_js_thread(cx.env, "inverse", inverse, |env, outcome| match outcome {
                Ok(()) => Ok(env.get_undefined()?.into_unknown()),
                Err(err) => Err(controller_error(&env, err)),
            })
        })?;
        outcome.set_named_property("inverse", undo)?;
    }
    Ok(outcome.into_unknown())
}

/// The body of the `init` a `#[controller]` bridge exports: `Controller::init` on
/// the JavaScript thread, its chain handed to the kernel.
pub fn init_controller<T: Controller>(env: &Env, inner: &T, ctx: JsObject) -> napi::Result<JsUnknown> {
    let holder: JsObject = same(env, &ctx);
    let resource = NapiResourceContext::new(*env, ctx)?;
    match guard(|| inner.init(&resource)) {
        Ok(chain) => chain_to_js(env, &holder, chain),
        Err(err) => Err(controller_error(env, err)),
    }
}

/// The body of the `runWith` a `#[controller]` bridge exports, which the Node
/// loader projects as the instance's `run` with the resource's context: a promise
/// of `Controller::run`'s chain, the call made off the JavaScript thread.
pub fn run_controller<T: Controller + Send + Sync>(
    env: &Env,
    inner: &Arc<T>,
    ctx: JsObject,
    invoke_ctx: Option<JsObject>,
) -> napi::Result<JsObject> {
    let host = HostThread::new(env)?;
    let cancelled = Arc::new(AtomicBool::new(false));
    let unsubscribe = subscribe_cancellation(env, invoke_ctx, &cancelled, &host)?;
    let ctx = Arc::new(JsHandle::new(env, ctx, &host)?);
    let (run_host, run_ctx, inner) = (host.clone(), ctx.clone(), inner.clone());
    off_js_thread(
        env,
        "run",
        move || {
            let context = NapiRunContext {
                host: run_host,
                ctx: run_ctx,
                cancellation: CancellationToken::from_poll(move || cancelled.load(Ordering::SeqCst)),
            };
            inner.run(&context)
        },
        move |env, outcome| {
            if let Some(unsubscribe) = unsubscribe {
                let unsubscribe: JsFunction = unsubscribe.get(&env)?;
                unsubscribe.call_without_args(None)?;
            }
            match outcome {
                Ok(chain) => chain_to_js(&env, &ctx.get(&env)?, chain),
                Err(err) => Err(controller_error(&env, err)),
            }
        },
    )
}

/// Mirror the run's JavaScript cancellation token into a flag the run polls,
/// answering its unsubscribe function. No token, no cancellation.
fn subscribe_cancellation(
    env: &Env,
    invoke_ctx: Option<JsObject>,
    cancelled: &Arc<AtomicBool>,
    host: &HostThread,
) -> napi::Result<Option<JsHandle>> {
    let Some(invoke_ctx) = invoke_ctx else {
        return Ok(None);
    };
    let token: JsUnknown = invoke_ctx.get_named_property("cancellation")?;
    if token.get_type()? != ValueType::Object {
        return Ok(None);
    }
    let token: JsObject = unsafe { token.cast() };
    let on_cancelled: JsFunction = token.get_named_property("onCancelled")?;
    let flag = cancelled.clone();
    let listener = env.create_function_from_closure("cancelled", move |_| {
        flag.store(true, Ordering::SeqCst);
        Ok(())
    })?;
    let unsubscribe = on_cancelled.call(Some(&token), &[listener])?;
    Ok(Some(JsHandle::new(env, unsubscribe, host)?))
}

struct NapiRunContext {
    host: HostThread,
    ctx: Arc<JsHandle>,
    cancellation: CancellationToken,
}

impl RunContext for NapiRunContext {
    fn cancellation(&self) -> &CancellationToken {
        &self.cancellation
    }

    fn acquire_hold(&self, reason: &str) -> Result<Inverse> {
        let (ctx, host, reason) = (self.ctx.clone(), self.host.clone(), reason.to_string());
        let release = self.host.ask("acquire_hold", move |env, answer| {
            let held = (|| -> napi::Result<JsHandle> {
                let ctx: JsObject = ctx.get(&env)?;
                let acquire: JsFunction = ctx.get_named_property("acquireHold")?;
                let release = acquire.call(Some(&ctx), &[env.create_string(&reason)?])?;
                JsHandle::new(&env, release, &host)
            })();
            reply(&answer, held.map_err(napi_failure));
        })?;
        let host = self.host.clone();
        Ok(Box::new(move || {
            host.ask("a kernel hold's release", move |env, answer| {
                let released = (|| -> napi::Result<()> {
                    let release: JsFunction = release.get(&env)?;
                    release.call_without_args(None)?;
                    Ok(())
                })();
                reply(&answer, released.map_err(napi_failure));
            })
        }))
    }

    fn claim_listener(&self, port: u16) -> Result<Option<ClaimedListener>> {
        let connections = Arc::new(Handover::<PendingConnection>::default());
        let accepted = connections.clone();
        let claim = self.claim("claim_listener", "claimListener", port, move |env, host| {
            accept_function(env, accepted, host)
        })?;
        Ok(claim.map(|(address, supplied_by, claim)| {
            let host = self.host.clone();
            ClaimedListener::new(address, supplied_by, Box::new(NapiStreamClaim { host, claim, connections }))
        }))
    }

    fn claim_datagram_listener(&self, port: u16) -> Result<Option<ClaimedDatagramListener>> {
        let datagrams = Arc::new(Handover::<HandedDatagram>::default());
        let received = datagrams.clone();
        let claim = self.claim("claim_datagram_listener", "claimDatagramListener", port, move |env, _| {
            receive_function(env, received)
        })?;
        Ok(claim.map(|(address, supplied_by, claim)| {
            let host = self.host.clone();
            ClaimedDatagramListener::new(address, supplied_by, Box::new(NapiDatagramClaim { host, claim, datagrams }))
        }))
    }
}

type Claimed = Option<(String, ListenerSupplier, Arc<JsHandle>)>;

impl NapiRunContext {
    /// `ctx.<method>(port, handover)`, the claim it answers read.
    fn claim(
        &self,
        what: &'static str,
        method: &'static str,
        port: u16,
        handover: impl FnOnce(&Env, &HostThread) -> napi::Result<JsFunction> + Send + 'static,
    ) -> Result<Claimed> {
        let (ctx, host) = (self.ctx.clone(), self.host.clone());
        self.host.ask(what, move |env, answer| {
            let called = (|| -> napi::Result<JsUnknown> {
                let ctx: JsObject = ctx.get(&env)?;
                let claim: JsFunction = ctx.get_named_property(method)?;
                let handover = handover(&env, &host)?;
                claim.call(Some(&ctx), &[env.create_uint32(port.into())?.into_unknown(), handover.into_unknown()])
            })();
            match called {
                Ok(settled) => answer_settled(env, settled, answer, move |env, claim| read_claim(&env, claim, &host)),
                Err(err) => reply(&answer, Err(napi_failure(err))),
            }
        })
    }
}

fn read_claim(env: &Env, claim: JsUnknown, host: &HostThread) -> Result<Claimed> {
    let read = || -> napi::Result<std::result::Result<Claimed, String>> {
        match claim.get_type()? {
            ValueType::Null | ValueType::Undefined => return Ok(Ok(None)),
            ValueType::Object => {}
            other => return Ok(Err(format!("the kernel answered a claim with a {other:?}"))),
        }
        let object: JsObject = unsafe { claim.cast() };
        let address = text(object.get_named_property("address")?)?;
        let supplier = text(object.get_named_property("suppliedBy")?)?;
        let Some(supplied_by) = ListenerSupplier::from_wire(&supplier) else {
            return Ok(Err(format!("the kernel answered a claim supplied by '{supplier}', neither host nor kernel")));
        };
        Ok(Ok(Some((address, supplied_by, Arc::new(JsHandle::new(env, object, host)?)))))
    };
    read().map_err(napi_failure)?.map_err(|message| ControllerError::new("ERR_NAPI", message))
}

/// What the JavaScript thread hands over and a serving thread takes, bounded.
struct Handover<T> {
    state: Mutex<HandoverState<T>>,
    ready: Condvar,
}

struct HandoverState<T> {
    items: VecDeque<(T, usize)>,
    bytes: usize,
    released: bool,
}

impl<T> Default for Handover<T> {
    fn default() -> Self {
        Self { state: Mutex::new(HandoverState { items: VecDeque::new(), bytes: 0, released: false }), ready: Condvar::new() }
    }
}

impl<T> Handover<T> {
    /// Keep `item` of `size` bytes when `fits` admits it and the claim is held;
    /// otherwise hand it back.
    fn offer(&self, item: T, size: usize, fits: impl FnOnce(&HandoverState<T>) -> bool) -> std::result::Result<(), T> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if state.released || !fits(&state) {
            return Err(item);
        }
        state.items.push_back((item, size));
        state.bytes += size;
        self.ready.notify_one();
        Ok(())
    }

    /// The next item, waiting for one; `None` once released and drained.
    fn take(&self) -> Option<T> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        loop {
            if let Some((item, size)) = state.items.pop_front() {
                state.bytes -= size;
                return Some(item);
            }
            if state.released {
                return None;
            }
            state = self.ready.wait(state).unwrap_or_else(PoisonError::into_inner);
        }
    }

    fn release(&self) {
        self.state.lock().unwrap_or_else(PoisonError::into_inner).released = true;
        self.ready.notify_all();
    }
}

struct PendingConnection {
    peer: String,
    connection: Arc<JsHandle>,
    inbound: Arc<JsHandle>,
}

/// The `accept` a stream claim hands the kernel.
fn accept_function(env: &Env, connections: Arc<Handover<PendingConnection>>, host: &HostThread) -> napi::Result<JsFunction> {
    let host = host.clone();
    env.create_function_from_closure("accept", move |cx| {
        let connection: JsObject = cx.get(0)?;
        let taken = (|| -> napi::Result<bool> {
            let peer = text(connection.get_named_property("peer")?)?;
            let inbound: JsObject = connection.get_named_property("inbound")?;
            let inbound = Arc::new(JsHandle::new(cx.env, async_iterator(cx.env, &inbound)?, &host)?);
            let handle = Arc::new(JsHandle::new(cx.env, same::<JsObject>(cx.env, &connection), &host)?);
            let pending = PendingConnection { peer, connection: handle, inbound };
            Ok(connections.offer(pending, 0, |state| state.items.len() < ACCEPT_BACKLOG).is_ok())
        })();
        match taken {
            Ok(true) => Ok(()),
            Ok(false) => refuse(cx.env, &connection, "ECONNREFUSED", &format!(
                "the server's backlog of {ACCEPT_BACKLOG} connections not yet accepted is full"
            )),
            // Not left open with nobody to serve it; the failure is the kernel's to report.
            Err(err) => {
                refuse(cx.env, &connection, "ECONNRESET", &format!("the connection could not be handed to the server: {}", err.reason))?;
                Err(err)
            }
        }
    })
}

/// Close a handed connection no server takes, with `code`. A refusal's own
/// failure surfaces as its promise's unhandled rejection.
fn refuse(env: &Env, connection: &JsObject, code: &str, message: &str) -> napi::Result<()> {
    let close: JsFunction = connection.get_named_property("close")?;
    let mut error = env.create_object()?;
    error.set_named_property("code", env.create_string(code)?)?;
    error.set_named_property("message", env.create_string(message)?)?;
    close.call(Some(connection), &[error])?;
    Ok(())
}

/// `iterable[Symbol.asyncIterator]()`.
fn async_iterator(env: &Env, iterable: &JsObject) -> napi::Result<JsObject> {
    // `Symbol` is a function, read as the object it also is.
    let symbol: JsUnknown = env.get_global()?.get_named_property("Symbol")?;
    let symbol: JsObject = unsafe { symbol.cast() };
    let key: JsUnknown = symbol.get_named_property("asyncIterator")?;
    let method: JsFunction = iterable.get_property(key)?;
    method.call_without_args(Some(iterable))?.coerce_to_object()
}

/// The `receive` a datagram claim hands the kernel.
fn receive_function(env: &Env, datagrams: Arc<Handover<HandedDatagram>>) -> napi::Result<JsFunction> {
    env.create_function_from_closure("receive", move |cx| {
        let datagram: JsObject = cx.get(0)?;
        let peer = text(datagram.get_named_property("peer")?)?;
        let data = bytes_of(datagram.get_named_property("data")?)?;
        let size = data.len();
        // One that would pass the bound is dropped, as §9.4 has a holder drop it.
        let _ = datagrams.offer(HandedDatagram { peer, data }, size, |state| state.bytes + size <= HELD_DATAGRAM_BYTES);
        Ok(())
    })
}

fn bytes_of(value: JsUnknown) -> napi::Result<Vec<u8>> {
    if !value.is_typedarray()? {
        return Err(napi::Error::new(napi::Status::InvalidArg, "the kernel handed over bytes that are no Uint8Array"));
    }
    let view = unsafe { value.cast::<JsTypedArray>() }.into_value()?;
    if view.typedarray_type != TypedArrayType::Uint8 {
        return Err(napi::Error::new(
            napi::Status::InvalidArg,
            format!("the kernel handed over a {:?} array, not a Uint8Array", view.typedarray_type),
        ));
    }
    if view.length == 0 {
        return Ok(Vec::new());
    }
    Ok(AsRef::<[u8]>::as_ref(&view).to_vec())
}

fn buffer(env: &Env, data: Vec<u8>) -> napi::Result<JsUnknown> {
    Ok(env.create_buffer_with_data(data)?.into_raw().into_unknown())
}

struct NapiStreamClaim {
    host: HostThread,
    claim: Arc<JsHandle>,
    connections: Arc<Handover<PendingConnection>>,
}

impl StreamClaim for NapiStreamClaim {
    fn accept(&self) -> Result<Option<HandedConnection>> {
        Ok(self.connections.take().map(|pending| {
            let io = NapiConnection {
                host: self.host.clone(),
                connection: Some(pending.connection),
                inbound: pending.inbound,
                buffered: Vec::new(),
                at: 0,
                ended: false,
                failure: None,
            };
            HandedConnection::new(pending.peer, Box::new(io))
        }))
    }

    fn release(&self) -> Result<()> {
        let released = settle_method(&self.host, "a listener claim's release", &self.claim, "release", |_| Ok(vec![]));
        self.connections.release();
        released
    }
}

struct NapiDatagramClaim {
    host: HostThread,
    claim: Arc<JsHandle>,
    datagrams: Arc<Handover<HandedDatagram>>,
}

impl DatagramClaim for NapiDatagramClaim {
    fn recv(&self) -> Result<Option<HandedDatagram>> {
        Ok(self.datagrams.take())
    }

    fn send(&self, data: &[u8], peer: &str) -> Result<()> {
        let (data, peer) = (data.to_vec(), peer.to_string());
        settle_method(&self.host, "sending a datagram", &self.claim, "send", move |env| {
            Ok(vec![buffer(env, data)?, env.create_string(&peer)?.into_unknown()])
        })
    }

    fn release(&self) -> Result<()> {
        let released = settle_method(&self.host, "a listener claim's release", &self.claim, "release", |_| Ok(vec![]));
        self.datagrams.release();
        released
    }
}

/// One handed-over connection: `inbound` read through one outstanding `next()`
/// at a time, `write` and `close` waiting for the kernel's promise.
struct NapiConnection {
    host: HostThread,
    connection: Option<Arc<JsHandle>>,
    inbound: Arc<JsHandle>,
    buffered: Vec<u8>,
    at: usize,
    ended: bool,
    failure: Option<String>,
}

impl NapiConnection {
    fn next_chunk(&self) -> Result<Option<Vec<u8>>> {
        let inbound = self.inbound.clone();
        self.host.ask("reading a handed connection", move |env, answer| {
            let called = (|| -> napi::Result<JsUnknown> {
                let iterator: JsObject = inbound.get(&env)?;
                let next: JsFunction = iterator.get_named_property("next")?;
                next.call_without_args(Some(&iterator))
            })();
            match called {
                Ok(settled) => answer_settled(env, settled, answer, |_, step| read_step(step)),
                Err(err) => reply(&answer, Err(napi_failure(err))),
            }
        })
    }
}

/// An iterator step: `None` when done, else its chunk.
fn read_step(step: JsUnknown) -> Result<Option<Vec<u8>>> {
    (|| -> napi::Result<Option<Vec<u8>>> {
        let step = step.coerce_to_object()?;
        let done: JsUnknown = step.get_named_property("done")?;
        if done.get_type()? == ValueType::Boolean && done.coerce_to_bool()?.get_value()? {
            return Ok(None);
        }
        bytes_of(step.get_named_property("value")?).map(Some)
    })()
    .map_err(napi_failure)
}

impl ConnectionIo for NapiConnection {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        loop {
            if self.at < self.buffered.len() {
                let count = buf.len().min(self.buffered.len() - self.at);
                buf[..count].copy_from_slice(&self.buffered[self.at..self.at + count]);
                self.at += count;
                return Ok(count);
            }
            // A failed connection keeps reading as failed, never as its end.
            if let Some(failure) = &self.failure {
                return Err(io::Error::other(failure.clone()));
            }
            if self.ended {
                return Ok(0);
            }
            match self.next_chunk() {
                Ok(Some(chunk)) => {
                    self.buffered = chunk;
                    self.at = 0;
                }
                Ok(None) => self.ended = true,
                Err(err) => self.failure = Some(err.to_string()),
            }
        }
    }

    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let Some(connection) = &self.connection else {
            return Err(io::Error::new(io::ErrorKind::NotConnected, "the handed connection is closed"));
        };
        if buf.is_empty() {
            return Ok(0);
        }
        let data = buf.to_vec();
        settle_method(&self.host, "writing to a handed connection", connection, "write", move |env| {
            Ok(vec![buffer(env, data)?])
        })
        .map_err(|err| io::Error::other(err.to_string()))?;
        Ok(buf.len())
    }

    fn close(mut self: Box<Self>, error: Option<CloseError>) -> Result<()> {
        let connection = self.connection.take().expect("a connection is open until it is closed");
        settle_method(&self.host, "closing a handed connection", &connection, "close", move |env| {
            let Some(error) = error else {
                return Ok(vec![]);
            };
            let mut reason = env.create_object()?;
            reason.set_named_property("code", env.create_string(&error.code)?)?;
            reason.set_named_property("message", env.create_string(&error.message)?)?;
            Ok(vec![reason.into_unknown()])
        })
    }
}

impl Drop for NapiConnection {
    /// A connection dropped unclosed is ended, as a dropped socket is.
    fn drop(&mut self) {
        if let Some(connection) = self.connection.take() {
            // Fails only while the environment shuts down, which ends the connection itself.
            let _ = self.host.post(move |env| {
                let ended = (|| -> napi::Result<()> {
                    let object: JsObject = connection.get(&env)?;
                    let close: JsFunction = object.get_named_property("close")?;
                    close.call_without_args(Some(&object))?;
                    Ok(())
                })();
                if let Err(err) = ended {
                    eprintln!("telo: a handed connection a Rust controller dropped unclosed could not be ended: {}", err.reason);
                }
            });
        }
    }
}
