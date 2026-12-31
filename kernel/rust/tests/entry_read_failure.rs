//! What a load is refused with when its entry module cannot be read: one code, the source
//! failure's own words — the local rows of `kernel/nodejs/tests/entry-read-failure.test.ts`.

use std::path::Path;

use telo_analyzer::sources::source_failure::file_url;
use telo_kernel::Kernel;

fn refused(entry: &Path, message: String) {
    let err = Kernel::new().load(&entry.display().to_string()).expect_err("the entry cannot be read");
    assert_eq!((err.code.as_str(), err.message.as_str()), ("ERR_MANIFEST_READ_FAILED", message.as_str()));
    assert!(err.diagnostics.is_empty(), "{err}");
}

#[test]
fn an_entry_that_does_not_exist() {
    let dir = tempfile::tempdir().expect("temp dir");
    let entry = dir.path().join("absent.yaml");
    refused(&entry, format!("nothing exists at {}.", file_url(&entry)));
}

#[test]
fn an_entry_that_is_a_directory_without_telo_yaml() {
    let dir = tempfile::tempdir().expect("temp dir");
    refused(dir.path(), format!("{} is not a module: it holds no telo.yaml.", file_url(dir.path())));
}

#[test]
fn an_entry_that_is_not_utf_8() {
    let dir = tempfile::tempdir().expect("temp dir");
    let entry = dir.path().join("telo.yaml");
    std::fs::write(&entry, b"# caf\xe9\n").expect("write manifest");
    refused(
        &entry,
        format!(
            "{} exists but cannot be read: the byte 0xE9 at line 1, column 6 is not UTF-8, and a manifest is UTF-8 text; save the file as UTF-8, or name the manifest if this is another file.",
            file_url(&entry)
        ),
    );
}

#[test]
fn an_entry_that_holds_a_control_character() {
    let dir = tempfile::tempdir().expect("temp dir");
    let entry = dir.path().join("telo.yaml");
    std::fs::write(&entry, b"# \x07\n").expect("write manifest");
    refused(
        &entry,
        format!(
            "{} exists but cannot be read: it holds the control character U+0007 at line 1, column 3, which no manifest may hold; write it as an escape in a double-quoted value, or name the manifest if this is another file.",
            file_url(&entry)
        ),
    );
}
