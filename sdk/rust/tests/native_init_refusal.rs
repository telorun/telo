//! Under the native backend, whose ABI (`abi=telo-3`) has no slot for `init`, a
//! controller defining `init` is refused at creation rather than created with its
//! `init` never called. Run with `--features native`.
#![cfg(feature = "native")]

use telorun_abi::{TeloBuf, TeloController, TELO_ABI_VERSION};
use telorun_sdk::{controller, Controller, EffectChain, ResourceContext, Result, Value};

pub struct Initialized;

#[controller(entry = "initialized")]
// codeql[rust/access-invalid-pointer] the macro's shims refuse a null or misaligned handle before dereferencing it, and this test calls only create
impl Controller for Initialized {
    fn create(manifest: Value, ctx: &dyn ResourceContext) -> Result<Self> {
        let _ = (manifest, ctx);
        Ok(Initialized)
    }

    fn init(&self, ctx: &dyn ResourceContext) -> Result<EffectChain> {
        let _ = ctx;
        Ok(EffectChain::new())
    }
}

extern "C" {
    fn telo_controller__initialized() -> *const TeloController;
}

#[test]
fn a_controller_defining_init_is_refused_at_creation() {
    let vtable = unsafe { &*telo_controller__initialized() };
    assert_eq!(vtable.abi_version, TELO_ABI_VERSION);
    let manifest = b"{}";
    let mut error = TeloBuf::empty();
    let handle = unsafe { (vtable.create)(manifest.as_ptr(), manifest.len(), std::ptr::null(), &mut error) };
    assert!(handle.is_null());
    let payload: serde_json::Value =
        serde_json::from_slice(unsafe { std::slice::from_raw_parts(error.ptr, error.len) }).expect("an error payload");
    unsafe { (vtable.free)(error) };
    assert_eq!(payload["code"], "ERR_CONTROLLER_HOST_INCOMPATIBLE");
    assert_eq!(
        payload["message"],
        "the controller defines init(), which a kernel loading it over abi=telo-3 cannot call; this kernel hosts \
         controllers through create() and invoke() only"
    );
}
