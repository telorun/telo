//! A build that would run an unreleased telo is never a published one: with `TELO_REQUIRE_RELEASE_ROOTS=1`, as a
//! published build and an image build set it, the feature `unreleased-runtime` does not compile.
//!
//! Studio's web build is embedded from the directory `TELO_CONTROL_PLANE_STUDIO` names (`apps/studio/dist`, as the
//! image and the release build it); a plain checkout embeds none, and `/` says so.

use std::path::{Path, PathBuf};
use std::{env, fs, process};

fn main() {
    embed_studio();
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

/// Writes `studio.rs` into `OUT_DIR`: `STUDIO`, each file of the web build by its path from the origin's `/`, or
/// `None` where no directory is named.
fn embed_studio() {
    println!("cargo:rerun-if-env-changed=TELO_CONTROL_PLANE_STUDIO");
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("cargo sets OUT_DIR"));
    let source = match env::var_os("TELO_CONTROL_PLANE_STUDIO").filter(|directory| !directory.is_empty()) {
        None => "pub const STUDIO: Option<&[(&str, &[u8])]> = None;\n".to_owned(),
        Some(directory) => {
            let directory = PathBuf::from(directory);
            println!("cargo:rerun-if-changed={}", directory.display());
            let mut files = Vec::new();
            walk(&directory, &directory, &mut files);
            files.sort();
            if !files.iter().any(|(path, _)| path == "/index.html") {
                panic!("TELO_CONTROL_PLANE_STUDIO names {}, which holds no index.html: name Studio's web build", directory.display());
            }
            let entries: String = files
                .iter()
                .map(|(path, file)| format!("    ({path:?}, include_bytes!({:?})),\n", file.display().to_string()))
                .collect();
            format!("pub const STUDIO: Option<&[(&str, &[u8])]> = Some(&[\n{entries}]);\n")
        }
    };
    fs::write(out.join("studio.rs"), source).expect("OUT_DIR is writable");
}

fn walk(root: &Path, directory: &Path, files: &mut Vec<(String, PathBuf)>) {
    let entries = fs::read_dir(directory)
        .unwrap_or_else(|error| panic!("TELO_CONTROL_PLANE_STUDIO: {} cannot be read: {error}", directory.display()));
    for entry in entries {
        let entry = entry.unwrap_or_else(|error| panic!("TELO_CONTROL_PLANE_STUDIO: {}: {error}", directory.display()));
        let path = entry.path();
        if path.is_dir() {
            walk(root, &path, files);
            continue;
        }
        let relative = path.strip_prefix(root).expect("below the root");
        let named: Vec<&str> = relative
            .components()
            .map(|part| part.as_os_str().to_str().unwrap_or_else(|| panic!("{} is not named in UTF-8", path.display())))
            .collect();
        let absolute = fs::canonicalize(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
        files.push((format!("/{}", named.join("/")), absolute));
    }
}
