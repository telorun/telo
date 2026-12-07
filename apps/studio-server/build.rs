//! Embeds what `telo-studio-server` bundles, each file a variable names, built or fetched for the server's own
//! target: `TELO_STUDIO_SERVER_TELO` (the telo executable), `TELO_STUDIO_SERVER_TELO_RELEASE` (its release's
//! signed `release.dsse.json`), `TELO_STUDIO_SERVER_TELO_LIBC` (`gnu` or `musl` on Linux), `TELO_STUDIO_SERVER_CADDY`
//! (the Caddy executable) and `TELO_STUDIO_SERVER_ROUTER` (`telo-router`, from `apps/router/scripts/build.sh`).
//! A plain checkout embeds none, and the program says so when it starts.

use std::path::PathBuf;

const FILES: [(&str, &str); 4] = [
    ("TELO_STUDIO_SERVER_TELO", "telo"),
    ("TELO_STUDIO_SERVER_TELO_RELEASE", "release.dsse.json"),
    ("TELO_STUDIO_SERVER_CADDY", "caddy"),
    ("TELO_STUDIO_SERVER_ROUTER", "telo-router"),
];

fn main() {
    let out = PathBuf::from(std::env::var_os("OUT_DIR").expect("cargo sets OUT_DIR"));
    let mut source = String::new();
    for (variable, name) in FILES {
        println!("cargo:rerun-if-env-changed={variable}");
        let constant = variable.trim_start_matches("TELO_STUDIO_SERVER_");
        let embedded = match std::env::var_os(variable).filter(|path| !path.is_empty()) {
            Some(path) => {
                let path = PathBuf::from(path);
                println!("cargo:rerun-if-changed={}", path.display());
                if let Err(error) = std::fs::copy(&path, out.join(name)) {
                    panic!("{variable} names {}, which cannot be read: {error}", path.display());
                }
                format!("Some(include_bytes!(concat!(env!(\"OUT_DIR\"), \"/{name}\")))")
            }
            None => "None".to_owned(),
        };
        source.push_str(&format!("pub const {constant}: Option<&[u8]> = {embedded};\n"));
    }
    println!("cargo:rerun-if-env-changed=TELO_STUDIO_SERVER_TELO_LIBC");
    let libc = std::env::var("TELO_STUDIO_SERVER_TELO_LIBC").unwrap_or_default();
    let linux = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux");
    let libc = match (libc.as_str(), linux) {
        ("gnu" | "musl", true) => format!("Some({libc:?})"),
        ("", false) => "None".to_owned(),
        ("", true) if std::env::var_os("TELO_STUDIO_SERVER_TELO").is_none() => "None".to_owned(),
        (given, true) => panic!("TELO_STUDIO_SERVER_TELO_LIBC is {given:?}: a Linux build names gnu or musl"),
        (given, false) => panic!("TELO_STUDIO_SERVER_TELO_LIBC is {given:?}: only a Linux build names a C library"),
    };
    source.push_str(&format!("pub const TELO_LIBC: Option<&str> = {libc};\n"));
    std::fs::write(out.join("bundled.rs"), source).expect("OUT_DIR is writable");
}
