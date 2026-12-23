use napi::{Env, JsObject, Result};
use napi_derive::napi;

#[napi]
pub fn create(_resource: JsObject, _ctx: JsObject) -> EchoInstance {
    EchoInstance {}
}

/// The same controller under a nested export, so a PURL `#echo` fragment has an
/// exports-object property to select.
#[napi(namespace = "echo", js_name = "create")]
pub fn echo_create(_resource: JsObject, _ctx: JsObject) -> EchoInstance {
    EchoInstance {}
}

#[napi]
// codeql[rust/access-invalid-pointer] napi-derive's generated unwrap starts from null_mut() and napi_unwrap fills it through an out-parameter, which this query cannot see
pub struct EchoInstance {}

#[napi]
impl EchoInstance {
    #[napi]
    pub fn invoke(&self, _env: Env, input: JsObject) -> Result<JsObject> {
        Ok(input)
    }
}

/// A controller answering the watch generation its `create` read off the context.
#[napi(namespace = "seer", js_name = "create")]
pub fn seer_create(env: Env, _resource: JsObject, ctx: JsObject) -> Result<JsObject> {
    let seen: Option<String> = ctx.get("watchGeneration")?;
    let mut seer = env.create_object()?;
    seer.set_named_property("invoke", env.create_function_from_closure("invoke", move |_| Ok(seen.clone()))?)?;
    Ok(seer)
}
