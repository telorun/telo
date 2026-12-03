//! The day-one guard, no Node needed: with `TELO_REQUIRE_RELEASE_ROOTS=1`, as a published build and an
//! image build set it, a crate embedding the committed test roots does not compile.

use std::{env, fs, path::Path, process};

fn main() {
    println!("cargo:rerun-if-env-changed=TELO_REQUIRE_RELEASE_ROOTS");
    println!("cargo:rerun-if-changed=../release-roots.json");
    if env::var_os("TELO_REQUIRE_RELEASE_ROOTS").is_none_or(|value| value != "1") {
        return;
    }
    let file = Path::new(&env::var_os("CARGO_MANIFEST_DIR").expect("cargo sets it")).join("../release-roots.json");
    let text = fs::read_to_string(&file).unwrap_or_else(|error| panic!("{}: {error}", file.display()));
    let packed: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    if !packed.contains("\"testRoots\":false") {
        eprintln!(
            "packages/release-signature/release-roots.json still holds the committed TEST root keys, so a build \
             published or put in an image would trust signatures anyone can forge. The maintainer must create the \
             offline root keys (the root ceremony in the package README), replace both keys in that file, set \
             testRoots to false and run node packages/release-signature/scripts/embed.mjs."
        );
        process::exit(1);
    }
}
