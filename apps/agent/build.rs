//! Embeds the session router (`telo-router`) the agent carries: the file `TELO_AGENT_ROUTER` names, built by
//! `apps/router/scripts/build.sh` for the agent's own target. Without it the agent carries none, and says so.

use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-env-changed=TELO_AGENT_ROUTER");
    let out = PathBuf::from(std::env::var_os("OUT_DIR").expect("cargo sets OUT_DIR"));
    let source = match std::env::var_os("TELO_AGENT_ROUTER").filter(|path| !path.is_empty()) {
        Some(path) => {
            let path = PathBuf::from(path);
            println!("cargo:rerun-if-changed={}", path.display());
            let copy = out.join("telo-router");
            if let Err(error) = std::fs::copy(&path, &copy) {
                panic!("TELO_AGENT_ROUTER names {}, which cannot be read: {error}", path.display());
            }
            "pub const EMBEDDED: Option<&[u8]> = Some(include_bytes!(concat!(env!(\"OUT_DIR\"), \"/telo-router\")));\n"
        }
        None => "pub const EMBEDDED: Option<&[u8]> = None;\n",
    };
    std::fs::write(out.join("router.rs"), source).expect("OUT_DIR is writable");
}
