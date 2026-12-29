//! `telo check` end to end: the binary, real manifests, the envelope and text Node's
//! `telo check` writes, its exit status, and the inputs this build holds back.

#[path = "../../../kernel/rust/tests/support/mod.rs"]
mod support;

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use serde_json::{json, Value};

const CLEAN: &str = "kind: Telo.Application\nmetadata: { name: Clean }\n";

/// The reference-form refusal of `analyzer/check-conformance/vectors/reference-form-target`.
const REFUSED: &str = "kind: Telo.Application\nmetadata: { name: TargetApp }\ntargets:\n  - { invoke: { kind: Self.Greeter, name: greeter } }\n---\nkind: Telo.Definition\nmetadata: { name: Greeter }\nextends: Telo.Operation\ncontrollers: [pkg:npm/greeter@1.0.0]\n---\nkind: Self.Greeter\nmetadata: { name: greeter }\n";
const REFUSED_MESSAGE: &str = "Telo.Application/TargetApp: object reference '{ kind, name }' at 'targets[0].invoke' is not supported; write it as '!ref greeter'";

/// `telo` run in `dir`, with colour off and a cache of its own.
fn telo(dir: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_telo"))
        .current_dir(dir)
        .env("NO_COLOR", "1")
        .env("TELO_CACHE_DIR", dir.join("cache"))
        .args(args)
        .output()
        .expect("telo runs")
}

fn write(dir: &Path, name: &str, content: &[u8]) -> PathBuf {
    let path = dir.join(name);
    std::fs::write(&path, content).unwrap();
    path
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

fn envelope(output: &Output) -> Value {
    serde_json::from_slice(&output.stdout).unwrap_or_else(|err| panic!("stdout is JSON: {err}: {}", stdout(output)))
}

#[test]
fn a_clean_manifest_is_no_issues_and_an_empty_envelope() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "telo.yaml", CLEAN.as_bytes());

    let text = telo(dir.path(), &["check", "telo.yaml"]);
    assert_eq!(text.status.code(), Some(0), "{}", stderr(&text));
    assert_eq!(stdout(&text), "✓  No issues found\n");
    assert_eq!(stderr(&text), "");

    let json_run = telo(dir.path(), &["check", "-o", "json", "telo.yaml"]);
    assert_eq!(json_run.status.code(), Some(0));
    assert_eq!(
        stdout(&json_run),
        "{\n  \"ok\": true,\n  \"errorCount\": 0,\n  \"warnCount\": 0,\n  \"diagnostics\": []\n}\n"
    );
}

#[test]
fn a_refused_manifest_is_a_located_diagnostic_in_both_forms_and_exits_one() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "telo.yaml", REFUSED.as_bytes());

    let text = telo(dir.path(), &["check", "telo.yaml"]);
    assert_eq!(text.status.code(), Some(1));
    assert_eq!(
        stdout(&text),
        format!("telo.yaml:4:15  error  {REFUSED_MESSAGE}  INVALID_REFERENCE_FORM\n\n1 error\n")
    );

    let json_run = telo(dir.path(), &["check", "telo.yaml", "--output", "json"]);
    assert_eq!(json_run.status.code(), Some(1));
    let payload = envelope(&json_run);
    assert_eq!(
        payload,
        json!({
            "ok": false,
            "errorCount": 1,
            "warnCount": 0,
            "diagnostics": [{
                "file": "telo.yaml",
                "line": 4,
                "column": 15,
                "severity": "error",
                "code": "INVALID_REFERENCE_FORM",
                "message": REFUSED_MESSAGE,
                "resource": "Telo.Application/TargetApp",
                "path": "targets[0].invoke",
            }]
        })
    );
    // Node's key order, which `Value` equality does not see.
    let keys: Vec<&String> = payload["diagnostics"][0].as_object().unwrap().keys().collect();
    assert_eq!(keys, ["file", "line", "column", "severity", "code", "message", "resource", "path"]);
    // stdout carries the payload and nothing else under json.
    assert!(stdout(&json_run).starts_with("{\n"));
}

/// An import whose host nothing listens on: the one failure is a remote that is unavailable.
#[test]
fn an_unreachable_import_alone_exits_seventy_five_and_any_other_error_exits_one() {
    let dir = tempfile::tempdir().unwrap();
    let import = "imports:\n  Foo: oci://127.0.0.1:1/foo@1.0.0\n";
    write(dir.path(), "temporary.yaml", format!("kind: Telo.Application\nmetadata: {{ name: T }}\n{import}").as_bytes());
    let temporary = telo(dir.path(), &["check", "temporary.yaml"]);
    assert_eq!(temporary.status.code(), Some(75), "{}", stderr(&temporary));
    assert!(stdout(&temporary).contains("IMPORT_UNRESOLVED"), "{}", stdout(&temporary));

    write(dir.path(), "terminal.yaml", REFUSED.as_bytes());
    let mixed = telo(dir.path(), &["check", "terminal.yaml", "temporary.yaml"]);
    assert_eq!(mixed.status.code(), Some(1), "{}", stderr(&mixed));
}

#[test]
fn a_path_that_does_not_exist_is_a_load_failure_diagnostic() {
    let dir = tempfile::tempdir().unwrap();
    let output = telo(dir.path(), &["check", "-o", "json", "missing.yaml"]);
    assert_eq!(output.status.code(), Some(1));
    let payload = envelope(&output);
    assert_eq!(payload["errorCount"], 1);
    assert_eq!(payload["diagnostics"][0]["file"], "missing.yaml");
    let message = payload["diagnostics"][0]["message"].as_str().unwrap();
    assert!(message.starts_with("nothing exists at file://") && message.ends_with("/missing.yaml."), "{payload}");
    // The reason is on stderr in both formats.
    assert!(stderr(&output).starts_with("missing.yaml  error  nothing exists at file://"), "{}", stderr(&output));
}

#[test]
fn a_construct_this_reader_cannot_hold_is_held_back_and_reported_on_stderr_while_other_paths_are_judged() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "old.yaml", format!("ratio: .inf\n{CLEAN}").as_bytes());
    write(dir.path(), "refused.yaml", REFUSED.as_bytes());

    let output = telo(dir.path(), &["check", "-o", "json", "old.yaml", "refused.yaml"]);
    assert_eq!(output.status.code(), Some(1));
    let reported = stderr(&output);
    assert!(reported.starts_with("[ERR_UNSUPPORTED_MANIFEST_FEATURE] 'old.yaml', document 1, line "), "{reported}");
    assert!(reported.contains("no JSON representation"), "{reported}");
    let payload = envelope(&output);
    assert_eq!(payload["ok"], false);
    assert_eq!(payload["errorCount"], 1, "{payload}");
    assert_eq!(payload["diagnostics"][0]["file"], "refused.yaml");

    // Alone, it is no diagnostic and no "No issues found" either.
    let alone = telo(dir.path(), &["check", "old.yaml"]);
    assert_eq!(alone.status.code(), Some(1));
    assert_eq!(stdout(&alone), "");
}

#[test]
fn a_boot_entry_retried_as_a_step_is_a_host_refusal() {
    let dir = tempfile::tempdir().unwrap();
    write(
        dir.path(),
        "retry.yaml",
        b"kind: Telo.Application\nmetadata: { name: Retries }\ntargets:\n  - invoke: !ref greeter\n    retry: { attempts: 2 }\n---\nkind: Telo.Definition\nmetadata: { name: Greeter }\nextends: Telo.Operation\ncontrollers: [pkg:npm/greeter@1.0.0]\n---\nkind: Self.Greeter\nmetadata: { name: greeter }\n",
    );
    let output = telo(dir.path(), &["check", "retry.yaml"]);
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(
        stderr(&output),
        "[ERR_UNSUPPORTED_MANIFEST_FEATURE] 'retry.yaml', document 1, line 5, column 12: targets[0].retry declares a step's `retry:`; this kernel does not run the step grammar yet\n"
    );
}

/// A library renaming `beforeMigrations:` to `prepare:` on its `Schema` kind.
const MIGRATING_LIBRARY: &str = "kind: Telo.Library\nmetadata: { name: Store }\nexports: { kinds: [Schema] }\nmigrations:\n  STORE_BEFORE_RENAMED:\n    reason: Renamed.\n    rules:\n      - { rewrite: Self.Schema, match: { type: object, required: [beforeMigrations] }, move: { /beforeMigrations: /prepare } }\n---\nkind: Telo.Definition\nmetadata: { name: Schema }\nextends: Telo.Provider\ncontrollers: [pkg:cargo/acme-store?local_path=./rust#schema]\nschema: { type: object, properties: { prepare: { type: array } }, additionalProperties: false }\n";

fn consumer(schema_field: &str) -> String {
    format!("kind: Telo.Application\nmetadata: {{ name: Shop }}\nimports: {{ Db: ./store }}\n---\nkind: Db.Schema\nmetadata: {{ name: schema }}\n{schema_field}: []\n")
}

#[test]
fn a_library_migration_that_may_apply_is_a_host_refusal_and_current_spelling_checks() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("store")).unwrap();
    write(&dir.path().join("store"), "telo.yaml", MIGRATING_LIBRARY.as_bytes());
    write(dir.path(), "legacy.yaml", consumer("beforeMigrations").as_bytes());
    write(dir.path(), "current.yaml", consumer("prepare").as_bytes());

    let legacy = telo(dir.path(), &["check", "-o", "json", "legacy.yaml"]);
    assert_eq!(legacy.status.code(), Some(1));
    assert_eq!(
        stderr(&legacy),
        "[ERR_UNSUPPORTED_MANIFEST_FEATURE] 'legacy.yaml', imports.Db: Store (store) declares the manifest migration STORE_BEFORE_RENAMED, which may apply at legacy.yaml:5:1, and this build does not apply library migrations\n"
    );
    assert_eq!(envelope(&legacy), json!({ "ok": false, "errorCount": 0, "warnCount": 0, "diagnostics": [] }));

    let current = telo(dir.path(), &["check", "-o", "json", "current.yaml"]);
    assert_eq!(stderr(&current), "");
    assert_eq!(current.status.code(), Some(0));
}

/// A packaged executable's trailer: version, length, sha256 and the magic.
fn trailer() -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&1u32.to_le_bytes());
    bytes.extend_from_slice(&0u64.to_le_bytes());
    bytes.extend_from_slice(&[0u8; 32]);
    bytes.extend_from_slice(b"TELOAPP1");
    bytes
}

fn macho_with_payload() -> Vec<u8> {
    let (header, command, section) = (32usize, 152usize, 72usize);
    let mut bytes = vec![0u8; header + command];
    bytes[0..4].copy_from_slice(&0xfeed_facfu32.to_le_bytes());
    bytes[16..20].copy_from_slice(&1u32.to_le_bytes());
    bytes[20..24].copy_from_slice(&(command as u32).to_le_bytes());
    let at = header;
    bytes[at..at + 4].copy_from_slice(&0x19u32.to_le_bytes());
    bytes[at + 4..at + 8].copy_from_slice(&(command as u32).to_le_bytes());
    bytes[at + 8..at + 8 + 8].copy_from_slice(b"TELO_APP");
    bytes[at + 64..at + 68].copy_from_slice(&1u32.to_le_bytes());
    let section_at = at + section;
    bytes[section_at..section_at + 16].copy_from_slice(b"TELO_APP_PAYLOAD");
    let payload_at = (header + command) as u32;
    bytes[section_at + 40..section_at + 48].copy_from_slice(&52u64.to_le_bytes());
    bytes[section_at + 48..section_at + 52].copy_from_slice(&payload_at.to_le_bytes());
    bytes.extend_from_slice(&trailer());
    // What follows the segment, so the magic does not end the file.
    bytes.extend_from_slice(&[0u8; 100]);
    bytes
}

fn pe_with_payload() -> Vec<u8> {
    let put32 = |bytes: &mut Vec<u8>, at: usize, value: u32| bytes[at..at + 4].copy_from_slice(&value.to_le_bytes());
    let put16 = |bytes: &mut Vec<u8>, at: usize, value: u16| bytes[at..at + 2].copy_from_slice(&value.to_le_bytes());
    let (section_va, section_file, section_len) = (0x1000u32, 264usize, 0x200usize);
    let mut bytes = vec![0u8; section_file + section_len];
    bytes[0..2].copy_from_slice(b"MZ");
    put32(&mut bytes, 60, 64);
    put32(&mut bytes, 64, 0x0000_4550);
    put16(&mut bytes, 64 + 4 + 2, 1);
    put16(&mut bytes, 64 + 4 + 16, 136);
    let optional = 88;
    put16(&mut bytes, optional, 0x20b);
    put32(&mut bytes, optional + 108, 3);
    // Data directory 2, the resources: the start of the one section.
    put32(&mut bytes, optional + 112 + 2 * 8, section_va);
    put32(&mut bytes, optional + 116 + 2 * 8, section_len as u32);
    let table = optional + 136;
    put32(&mut bytes, table + 12, section_va);
    put32(&mut bytes, table + 16, section_len as u32);
    put32(&mut bytes, table + 20, section_file as u32);
    // The tree: type RT_RCDATA (10) → name TELO_APP_PAYLOAD → one language → data.
    let tree = section_file;
    put16(&mut bytes, tree + 14, 1);
    put32(&mut bytes, tree + 16, 10);
    put32(&mut bytes, tree + 20, 0x8000_0000 | 24);
    put16(&mut bytes, tree + 24 + 12, 1);
    put32(&mut bytes, tree + 24 + 16, 0x8000_0000 | 72);
    put32(&mut bytes, tree + 24 + 20, 0x8000_0000 | 48);
    put16(&mut bytes, tree + 48 + 14, 1);
    put32(&mut bytes, tree + 48 + 16, 0);
    put32(&mut bytes, tree + 48 + 20, 108);
    let name: Vec<u16> = "TELO_APP_PAYLOAD".encode_utf16().collect();
    put16(&mut bytes, tree + 72, name.len() as u16);
    for (i, unit) in name.iter().enumerate() {
        put16(&mut bytes, tree + 74 + i * 2, *unit);
    }
    put32(&mut bytes, tree + 108, section_va + 128);
    put32(&mut bytes, tree + 112, 52);
    bytes[tree + 128..tree + 128 + 52].copy_from_slice(&trailer());
    bytes
}

#[test]
fn an_input_this_build_cannot_open_is_refused_by_what_it_is() {
    let dir = tempfile::tempdir().unwrap();
    let mut appended = b"just some executable bytes".to_vec();
    appended.extend_from_slice(&trailer());
    for (name, bytes, what) in [
        ("appended", appended, "packaged executable"),
        ("macho", macho_with_payload(), "packaged executable"),
        ("pe", pe_with_payload(), "packaged executable"),
    ] {
        write(dir.path(), name, &bytes);
        let output = telo(dir.path(), &["check", "-o", "json", name]);
        assert_eq!(output.status.code(), Some(1), "{name}: {}", stderr(&output));
        let reported = stderr(&output);
        assert!(
            reported.starts_with(&format!("[ERR_UNSUPPORTED_MANIFEST_FEATURE] '{name}' is a {what}")),
            "{name}: {reported}"
        );
        assert_eq!(envelope(&output)["ok"], false, "{name}");
        assert_eq!(envelope(&output)["diagnostics"], json!([]), "{name}");
    }

    let url = telo(dir.path(), &["check", "https://example.invalid/telo.yaml"]);
    assert_eq!(url.status.code(), Some(1));
    assert!(
        stderr(&url).starts_with("[ERR_UNSUPPORTED_MANIFEST_FEATURE] 'https://example.invalid/telo.yaml' is an http(s) manifest URL"),
        "{}",
        stderr(&url)
    );
}

#[test]
fn an_ordinary_file_carries_no_payload_even_with_a_mach_o_magic() {
    let dir = tempfile::tempdir().unwrap();
    let mut bytes = macho_with_payload();
    // The same Mach-O without its payload section's magic.
    let at = 32 + 152;
    bytes[at + 44..at + 52].copy_from_slice(b"XXXXXXXX");
    write(dir.path(), "plain", &bytes);
    let output = telo(dir.path(), &["check", "-o", "json", "plain"]);
    // Read as a manifest, which is what it is: not one the YAML reader holds.
    assert!(envelope(&output)["diagnostics"].is_array(), "{}", stderr(&output));
    assert!(!stderr(&output).contains("ERR_UNSUPPORTED_MANIFEST_FEATURE"), "{}", stderr(&output));
}

#[test]
fn refuses_a_command_line_with_exit_two_naming_the_reason() {
    let dir = tempfile::tempdir().unwrap();
    for (args, reason) in [
        (&["check"][..], "Not enough non-option arguments: got 0, need at least 1"),
        (&["check", "-o", "yaml", "telo.yaml"][..], "Invalid values:\n  Argument: output, Given: \"yaml\", Choices: \"text\", \"json\""),
    ] {
        let output = telo(dir.path(), args);
        assert_eq!(output.status.code(), Some(2), "{args:?}");
        assert_eq!(stdout(&output), "");
        assert!(stderr(&output).trim_end().ends_with(reason), "{args:?}: {}", stderr(&output));
    }
}

/// Every file under `dir`, with its modification time.
fn files_under(dir: &Path) -> Vec<(PathBuf, std::time::SystemTime)> {
    let mut found = Vec::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(next) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&next) else { continue };
        for entry in entries.flatten() {
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => pending.push(entry.path()),
                _ => found.push((entry.path(), entry.metadata().unwrap().modified().unwrap())),
            }
        }
    }
    found.sort();
    found
}

/// The digest the index entry of `name` names in the manifest cache under `cache`.
fn indexed(cache: &Path, name: &str) -> Option<String> {
    files_under(&cache.join("manifests/index")).into_iter().find_map(|(file, _)| {
        let entry: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        (entry["name"] == name).then(|| entry["digest"].as_str().unwrap().to_string())
    })
}

/// The copy of `repo`'s manifest filed under `digest`.
fn copy_under(cache: &Path, host: &str, repo: &str, digest: &str) -> PathBuf {
    cache.join("manifests/oci").join(host.replace(':', "%3A")).join(repo).join(digest.replace(':', "-")).join("telo.yaml")
}

#[test]
fn writes_the_manifest_cache_unless_told_not_to_and_a_warmed_one_not_again() {
    let registry = support::TestRegistry::start(false);
    let library = registry
        .publish("acme/lib", "1.0.0", "kind: Telo.Library\nmetadata:\n  name: Lib\n  version: 1.0.0\n", "", &[])
        .pinned;
    let app = format!("kind: Telo.Application\nmetadata:\n  name: App\nimports:\n  Lib: {library}\n");

    let ephemeral = tempfile::tempdir().unwrap();
    write(ephemeral.path(), "telo.yaml", app.as_bytes());
    let output = telo(ephemeral.path(), &["check", "--no-cache-write", "telo.yaml"]);
    assert_eq!(output.status.code(), Some(0), "{}{}", stdout(&output), stderr(&output));
    assert_eq!(files_under(&ephemeral.path().join("cache")), Vec::new());

    let persistent = tempfile::tempdir().unwrap();
    write(persistent.path(), "telo.yaml", app.as_bytes());
    let output = telo(persistent.path(), &["check", "telo.yaml"]);
    assert_eq!(output.status.code(), Some(0), "{}{}", stdout(&output), stderr(&output));
    let cache = persistent.path().join("cache");
    let digest = indexed(&cache, &format!("oci://{}/acme/lib@1.0.0", registry.host())).expect("the tag is indexed");
    let written: Vec<PathBuf> = files_under(&cache).into_iter().map(|(file, _)| file).collect();
    assert_eq!(written.len(), 2, "{written:?}");
    assert!(written.contains(&copy_under(&cache, registry.host(), "acme/lib", &digest)), "{written:?}");

    let warmed = files_under(&cache);
    let output = telo(persistent.path(), &["check", "telo.yaml"]);
    assert_eq!(output.status.code(), Some(0), "{}{}", stdout(&output), stderr(&output));
    assert_eq!(files_under(&cache), warmed);
}

/// A tag the registry moved since its copy was cached is followed to what it reaches now
/// for the check's verdict; nothing is removed, and the new copy and its index entry are
/// written for the next one.
#[test]
fn follows_a_moved_tag_and_removes_nothing() {
    let registry = support::TestRegistry::start(false);
    let owner = "kind: Telo.Library\nmetadata:\n  name: Lib\n  version: 1.0.0\n";
    registry.publish("acme/lib", "1.0.0", owner, "", &[]);
    let dir = tempfile::tempdir().unwrap();
    let source = format!("oci://{}/acme/lib@1.0.0", registry.host());
    write(dir.path(), "telo.yaml", format!("kind: Telo.Application\nmetadata:\n  name: App\nimports:\n  Lib: {source}\n").as_bytes());
    let cache = dir.path().join("cache");

    let first = telo(dir.path(), &["check", "telo.yaml"]);
    assert_eq!(first.status.code(), Some(0), "{}{}", stdout(&first), stderr(&first));
    let before = indexed(&cache, &source).expect("the tag is indexed");

    registry.publish("acme/lib", "1.0.0", owner, "---\nkind: Telo.Definition\nmetadata: { name: Gadget }\nextends: Telo.Template\n", &[]);
    let moved = telo(dir.path(), &["check", "-o", "json", "telo.yaml"]);
    assert_eq!(moved.status.code(), Some(1), "{}", stderr(&moved));
    assert_eq!(envelope(&moved)["diagnostics"][0]["code"], json!("EXTENDS_NOT_DECLARABLE"));

    let after = indexed(&cache, &source).expect("the tag is indexed");
    assert_ne!(after, before);
    assert!(copy_under(&cache, registry.host(), "acme/lib", &before).is_file());
    assert!(copy_under(&cache, registry.host(), "acme/lib", &after).is_file());
}

/// Processes checking and running one application at once over one cache, with no lock
/// between them, all succeed and leave no temporary behind.
#[test]
fn concurrent_checks_and_runs_share_one_cache() {
    let registry = support::TestRegistry::start(false);
    let library = registry
        .publish(
            "acme/lib",
            "1.0.0",
            "kind: Telo.Library\nmetadata:\n  name: Lib\n  version: 1.0.0\n",
            "---\nkind: Telo.Definition\nmetadata:\n  name: Thing\n  description: !include-text NOTICE.txt\nextends: Telo.Operation\ncontrollers: [pkg:npm/thing@1.0.0]\n",
            &[support::Layer { role: "common", selector: None, files: vec![support::regular("NOTICE.txt", b"MIT\n")] }],
        )
        .pinned;
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "telo.yaml", format!("kind: Telo.Application\nmetadata:\n  name: App\nimports:\n  Lib: {library}\n").as_bytes());

    let processes: Vec<_> = (0..8)
        .map(|i| {
            Command::new(env!("CARGO_BIN_EXE_telo"))
                .current_dir(dir.path())
                .env("NO_COLOR", "1")
                .env("TELO_CACHE_DIR", dir.path().join("cache"))
                .args(if i % 2 == 0 { ["check", "telo.yaml"] } else { ["run", "telo.yaml"] })
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn()
                .expect("telo starts")
        })
        .collect();
    for process in processes {
        let output = process.wait_with_output().unwrap();
        assert_eq!(output.status.code(), Some(0), "{}{}", stdout(&output), stderr(&output));
    }
    let cache = dir.path().join("cache");
    let temporaries: Vec<PathBuf> = files_under(&cache)
        .into_iter()
        .map(|(file, _)| file)
        .filter(|file| {
            let inside = file.strip_prefix(&cache).unwrap();
            inside.components().any(|part| part.as_os_str().to_string_lossy().ends_with(".tmp"))
        })
        .collect();
    assert_eq!(temporaries, Vec::<PathBuf>::new());
}

/// `analyzer/nodejs/tests/__fixtures__/dependency-verdicts/`, relative to the repo root.
const VERDICTS: &str = "analyzer/nodejs/tests/__fixtures__/dependency-verdicts";

/// The role defect of `dependency-verdicts/capability`, as `telo check` prints it at the library's
/// own line.
fn role_line() -> String {
    format!(
        "{VERDICTS}/capability/telo.yaml:8:10  error  Telo.Definition/Gadget: 'extends: Telo.Template' names no role a kind declared in a module can be: The lifecycle of a document that declares rather than runs: an application, a library, an import, a kind or a need type. Read by the kernel while it loads a module, never instantiated, and reserved for the built-in vocabulary — a kind declared in a module never takes this role. Extend one of: Telo.Callable, Telo.Component, Telo.Mount, Telo.Operation, Telo.Provider, Telo.Service, Telo.Sink, Telo.Task, Telo.Type.  EXTENDS_NOT_DECLARABLE"
    )
}

/// `telo check` run at the repo root, with a cache of its own.
fn check_at_root(paths: &[&str]) -> Output {
    let cache = tempfile::tempdir().unwrap();
    Command::new(env!("CARGO_BIN_EXE_telo"))
        .current_dir(support::repo_root())
        .env("NO_COLOR", "1")
        .env("TELO_CACHE_DIR", cache.path())
        .arg("check")
        .arg("--no-cache-write")
        .args(paths.iter().map(|path| format!("{VERDICTS}/{path}")))
        .output()
        .expect("telo runs")
}

#[test]
fn reports_a_path_imported_library_finding_at_its_own_line_once_however_deep() {
    for entry in ["capability-app.yaml", "chain.yaml"] {
        let output = check_at_root(&[entry]);
        assert_eq!(output.status.code(), Some(1), "{entry}: {}", stderr(&output));
        assert_eq!(stdout(&output), format!("{}\n\n1 error\n", role_line()), "{entry}");
    }
}

#[test]
fn reports_a_finding_several_paths_reach_once() {
    let output = check_at_root(&["capability-app.yaml", "chain.yaml", "capability/telo.yaml"]);
    assert_eq!(output.status.code(), Some(1), "{}", stderr(&output));
    assert_eq!(stdout(&output), format!("{}\n\n1 error\n", role_line()));
}

/// An application importing `library`, published to a loopback registry, by its pinned ref.
fn importing_published(registry: &support::TestRegistry, library: &str) -> tempfile::TempDir {
    let (owner, rest) = library.split_once("---\n").expect("a module document, then the rest");
    let pinned = registry.publish("acme/lib", "1.0.0", owner, &format!("---\n{rest}"), &[]).pinned;
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), "telo.yaml", format!("kind: Telo.Application\nmetadata:\n  name: App\nimports:\n  Lib: {pinned}\n").as_bytes());
    dir
}

#[test]
fn reports_a_published_library_error_as_a_warning_at_the_import_reaching_it() {
    let registry = support::TestRegistry::start(false);
    let dir = importing_published(
        &registry,
        "kind: Telo.Library\nmetadata:\n  name: Lib\n  version: 1.0.0\n---\nkind: Telo.Definition\nmetadata: { name: Greeter }\nextends: Telo.Operation\ncontrollers: [pkg:npm/greeter@1.0.0]\n---\nkind: Telo.Definition\nmetadata: { name: Router }\nextends: Telo.Operation\ncontrollers: [pkg:npm/router@1.0.0]\nschema:\n  type: object\n  properties: { handler: { x-telo-ref: { kind: Telo.Operation, use: call } } }\n---\nkind: Self.Greeter\nmetadata: { name: greeter }\n---\nkind: Self.Router\nmetadata: { name: router }\nhandler: { kind: Self.Greeter, name: greeter }\n",
    );
    let output = telo(dir.path(), &["check", "--no-cache-write", "-o", "json", "telo.yaml"]);
    assert_eq!(output.status.code(), Some(0), "{}", stderr(&output));
    let payload = envelope(&output);
    assert_eq!((payload["ok"].clone(), payload["errorCount"].clone(), payload["warnCount"].clone()), (json!(true), json!(0), json!(1)));
    let found = &payload["diagnostics"][0];
    assert_eq!(
        (found["file"].clone(), found["line"].clone(), found["severity"].clone(), found["code"].clone(), found["path"].clone()),
        (json!("telo.yaml"), json!(5), json!("warning"), json!("INVALID_REFERENCE_FORM"), json!("imports.Lib"))
    );
    assert!(
        found["message"].as_str().unwrap().starts_with("Imported library 'Lib', reached through import 'Lib': Self.Router (Lib.Router)/router: "),
        "{found}"
    );
}

#[test]
fn keeps_the_entry_refusal_at_a_published_import_without_the_library_warning_it_covers() {
    let registry = support::TestRegistry::start(false);
    let dir = importing_published(
        &registry,
        "kind: Telo.Library\nmetadata:\n  name: Lib\n  version: 1.0.0\n---\nkind: Telo.Definition\nmetadata: { name: Gadget }\nextends: Telo.Template\n",
    );
    let output = telo(dir.path(), &["check", "--no-cache-write", "-o", "json", "telo.yaml"]);
    assert_eq!(output.status.code(), Some(1), "{}", stderr(&output));
    let payload = envelope(&output);
    assert_eq!((payload["errorCount"].clone(), payload["warnCount"].clone()), (json!(1), json!(0)));
    let found = &payload["diagnostics"][0];
    assert_eq!(
        (found["severity"].clone(), found["code"].clone(), found["path"].clone()),
        (json!("error"), json!("EXTENDS_NOT_DECLARABLE"), json!("imports.Lib"))
    );
}

#[test]
fn an_entry_that_is_not_utf8_is_positioned_in_both_forms_and_exits_one() {
    let dir = tempfile::tempdir().unwrap();
    let path = write(dir.path(), "telo.yaml", b"kind: Telo.Application\n# caf\xe9\n");
    let message = format!(
        "{} exists but cannot be read: the byte 0xE9 at line 2, column 6 is not UTF-8, and a manifest is UTF-8 \
         text; save the file as UTF-8, or name the manifest if this is another file.",
        telo_analyzer::sources::source_failure::file_url(&path.canonicalize().unwrap())
    );

    let text = telo(dir.path(), &["check", "telo.yaml"]);
    assert_eq!(text.status.code(), Some(1));
    assert_eq!(stderr(&text), format!("telo.yaml:2:6  error  {message}\n"));

    let json_run = telo(dir.path(), &["check", "-o", "json", "telo.yaml"]);
    assert_eq!(json_run.status.code(), Some(1));
    assert_eq!(
        envelope(&json_run)["diagnostics"],
        json!([{ "file": "telo.yaml", "line": 2, "column": 6, "severity": "error", "message": message }])
    );
}
