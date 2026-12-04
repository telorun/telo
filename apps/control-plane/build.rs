//! A build that would run an unreleased telo is never a published one: with `TELO_REQUIRE_RELEASE_ROOTS=1`, as a
//! published build and an image build set it, the feature `unreleased-runtime` does not compile.

use std::{env, process};

fn main() {
    println!("cargo:rerun-if-env-changed=TELO_REQUIRE_RELEASE_ROOTS");
    let required = env::var_os("TELO_REQUIRE_RELEASE_ROOTS").is_some_and(|value| value == "1");
    if required && env::var_os("CARGO_FEATURE_UNRELEASED_RUNTIME").is_some() {
        eprintln!(
            "telo-control-plane is built with the feature unreleased-runtime and TELO_REQUIRE_RELEASE_ROOTS=1: a \
             build that is published or put in an image must never run a telo nobody signed. Build without the \
             feature, or, for a local development build only, with TELO_REQUIRE_RELEASE_ROOTS=0."
        );
        process::exit(1);
    }
}
