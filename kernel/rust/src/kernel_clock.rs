//! **The kernel's clock** — mirrors `../../nodejs/src/kernel-clock.ts` in what it refuses
//! only. Node's kernel reads `TELO_HOST_CLOCK_START` and shifts the clock every expansion,
//! `ctx.now()` and every child reads; this kernel evaluates no CEL and its ABI
//! (`abi=telo-3`) carries no session to hand a controller the offset, so a shifted clock
//! would reach nothing. It refuses the host value instead of ignoring it, before any
//! resource exists.

use crate::error::KernelError;

/// The host value a host shifts the kernel's clock with.
pub const CLOCK_START_HOST_VALUE: &str = "TELO_HOST_CLOCK_START";

/// The refusal of a set `TELO_HOST_CLOCK_START`, read by presence alone.
pub fn refuse_clock_start(value: Option<&std::ffi::OsStr>) -> Result<(), KernelError> {
    match value {
        None => Ok(()),
        Some(_) => Err(KernelError::new(
            "ERR_HOST_VALUE_UNSUPPORTED",
            format!(
                "Host value {CLOCK_START_HOST_VALUE} is set, and this kernel cannot shift the clock its controllers read; unset it or run under the Node kernel."
            ),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_a_set_clock_start_by_presence_alone() {
        assert!(refuse_clock_start(None).is_ok());
        for value in ["2026-03-01T09:00:00Z", "", "not an instant"] {
            let refusal = refuse_clock_start(Some(std::ffi::OsStr::new(value))).unwrap_err();
            assert_eq!(refusal.code, "ERR_HOST_VALUE_UNSUPPORTED");
            assert_eq!(
                refusal.message,
                "Host value TELO_HOST_CLOCK_START is set, and this kernel cannot shift the clock its controllers read; unset it or run under the Node kernel."
            );
        }
    }
}
