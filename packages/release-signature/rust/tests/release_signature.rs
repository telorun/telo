//! Every vector of `conformance/vectors.json`, and what no vector holds: the embedded files and the guard.

use std::path::Path;
use std::process::Command;

use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use serde_json::Value;
use telorun_release_signature::*;

fn rows(name: &str) -> Vec<Value> {
    let vectors: Value = serde_json::from_str(include_str!("../../conformance/vectors.json")).unwrap();
    let rows = vectors[name].as_array().unwrap().clone();
    assert!(!rows.is_empty());
    rows
}

fn text<'a>(row: &'a Value, key: &str) -> &'a str {
    row[key].as_str().unwrap()
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap()).collect()
}

#[test]
fn the_ed25519_beneath_reproduces_rfc_8032() {
    for row in rows("rfc8032") {
        let key = SigningKey::from_bytes(&unhex(text(&row, "secret")).try_into().unwrap());
        let public = VerifyingKey::from_bytes(&unhex(text(&row, "publicKey")).try_into().unwrap()).unwrap();
        let (message, signature) = (unhex(text(&row, "message")), unhex(text(&row, "signature")));
        assert_eq!(key.verifying_key(), public, "{}", row["name"]);
        assert_eq!(key.sign(&message).to_bytes().to_vec(), signature, "{}", row["name"]);
        public.verify_strict(&message, &Signature::from_slice(&signature).unwrap()).unwrap();
    }
}

#[test]
fn payload_generations() {
    for row in rows("payloads") {
        let name = text(&row, "name");
        match validate_release_payload(&row["payload"]) {
            Err(error) => assert_eq!(error.code.as_str(), text(&row["expected"], "code"), "{name}"),
            Ok(payload) => {
                assert!(row["expected"].get("code").is_none(), "{name}: accepted");
                let files: Vec<Value> = payload
                    .files
                    .iter()
                    .map(|file| {
                        let mut out = serde_json::Map::new();
                        out.insert("name".into(), file.name.clone().into());
                        out.insert("role".into(), file.role.clone().into());
                        if let (Some(os), Some(arch)) = (&file.os, &file.arch) {
                            out.insert("os".into(), os.clone().into());
                            out.insert("arch".into(), arch.clone().into());
                        }
                        if let Some(libc) = &file.libc {
                            out.insert("libc".into(), libc.clone().map_or(Value::Null, Value::from));
                        }
                        out.insert("bytes".into(), file.bytes.into());
                        out.insert("sha256".into(), file.sha256.clone().into());
                        Value::Object(out)
                    })
                    .collect();
                assert_eq!(Value::Array(files), row["expected"]["files"], "{name}");
            }
        }
    }
}

#[test]
fn the_pre_authentication_encoding() {
    for row in rows("pae") {
        assert_eq!(pae(text(&row, "payloadType"), text(&row, "payload").as_bytes()), text(&row, "pae").as_bytes());
    }
}

#[test]
fn verification_vectors() {
    for row in rows("verify") {
        let name = text(&row, "name");
        let root = |root: &Value| ReleaseKey {
            keyid: text(root, "keyid").to_owned(),
            public_key: text(root, "publicKey").to_owned(),
        };
        let roots: Vec<_> = row["roots"].as_array().unwrap().iter().map(root).collect();
        let input = |name: &str| Some(&row[name]).filter(|value| !value.is_null()).map(EnvelopeInput::Json);
        let product = match text(&row["expected"], "product") {
            "telo" => ReleaseProduct::Telo,
            _ => ReleaseProduct::ControlPlane,
        };
        let keys = current_release_keys(CurrentReleaseKeysOptions {
            attached: input("attached"),
            accepted: input("accepted"),
            embedded: input("embedded"),
            roots: Some(&roots),
        });
        let learned = keys.as_ref().ok().and_then(|keys| keys.learned.as_ref());
        let learned = learned.and_then(|envelope| stated_keys_version(EnvelopeInput::Envelope(envelope)));
        let verified = keys.and_then(|keys| {
            verify_release(VerifyReleaseOptions {
                keys: &keys,
                release: EnvelopeInput::Json(&row["release"]),
                product,
                version: text(&row["expected"], "version"),
            })
        });
        let expect = &row["expect"];
        assert_eq!(learned, expect["learned"].as_u64(), "{name}");
        match verified {
            Ok(verified) => {
                assert_eq!(expect["ok"], true, "{name}");
                assert_eq!(Some(verified.keys_version), expect["keysVersion"].as_u64(), "{name}");
                assert_eq!(verified.signed_by, text(expect, "signedBy"), "{name}");
                assert_eq!(verified.release.product, product, "{name}");
            }
            Err(error) => assert_eq!(Some(error.code.as_str()), expect["code"].as_str(), "{name}: {error}"),
        }
    }
}

#[test]
fn never_backwards() {
    for row in rows("versions") {
        let (running, candidate) = (row["running"].as_str(), text(&row, "candidate"));
        let decided = match decide_version(running, candidate) {
            Ok(VersionDecision::Newer) => "newer",
            Ok(VersionDecision::Same) => "same",
            Err(error) => error.code.as_str(),
        };
        assert_eq!(decided, text(&row, "expect"), "{running:?} {candidate}");
    }
}

#[test]
fn a_fetched_file_is_held_to_its_signed_size_and_hash() {
    let mut file = ReleaseFile {
        name: "f".into(),
        role: "x".into(),
        os: None,
        arch: None,
        libc: None,
        bytes: 3,
        sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into(),
    };
    check_release_file(&file, b"abc").unwrap();
    assert_eq!(check_release_file(&file, b"abd").unwrap_err().code.as_str(), "release_signature_invalid");
    file.bytes = 4;
    assert_eq!(check_release_file(&file, b"abc").unwrap_err().code.as_str(), "release_signature_invalid");
}

#[test]
fn what_is_embedded_is_the_committed_files_and_verifies() {
    #[cfg(not(feature = "test-roots"))]
    let (roots, keys_file) = (include_str!("../../release-roots.json"), include_str!("../../release-keys.dsse.json"));
    #[cfg(feature = "test-roots")]
    let (roots, keys_file) = (include_str!("../../test-roots.json"), include_str!("../../test-release-keys.dsse.json"));
    let roots: Value = serde_json::from_str(roots).unwrap();
    assert_eq!(roots["testRoots"], embedded_roots_are_test_roots());
    assert_eq!(roots["testRoots"], cfg!(feature = "test-roots"));
    let listed: Vec<_> = roots["roots"].as_array().unwrap().iter().map(|root| text(root, "keyid")).collect();
    assert_eq!(embedded_roots().iter().map(|root| root.keyid.as_str()).collect::<Vec<_>>(), listed);
    let keys = current_release_keys(CurrentReleaseKeysOptions::default()).unwrap();
    assert_eq!(serialize_envelope(&keys.envelope), keys_file);
}

#[test]
fn a_build_that_requires_the_release_roots_refuses_the_test_roots() {
    let crate_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let built = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("guard{}", std::env::consts::EXE_SUFFIX));
    let status = Command::new("rustc")
        .args(["--edition", "2021", "-o"])
        .arg(&built)
        .arg(crate_dir.join("build.rs"))
        .status()
        .unwrap();
    assert!(status.success());
    let guard = |required: &str, test_roots: bool, feature: bool| {
        let package = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{test_roots}/rust"));
        std::fs::create_dir_all(&package).unwrap();
        let roots = format!("{{\n  \"testRoots\": {test_roots},\n  \"roots\": []\n}}\n");
        std::fs::write(package.join("../release-roots.json"), roots).unwrap();
        let mut command = Command::new(&built);
        command.env("CARGO_MANIFEST_DIR", package).env("TELO_REQUIRE_RELEASE_ROOTS", required);
        command.env_remove("CARGO_FEATURE_TEST_ROOTS");
        if feature {
            command.env("CARGO_FEATURE_TEST_ROOTS", "1");
        }
        command.output().unwrap()
    };
    assert!(guard("0", true, false).status.success());
    assert!(guard("1", false, false).status.success());
    assert!(guard("0", false, true).status.success());
    let refused = guard("1", true, false);
    assert!(!refused.status.success());
    assert!(String::from_utf8_lossy(&refused.stderr).contains("root ceremony"));
    let refused = guard("1", false, true);
    assert!(!refused.status.success());
    assert!(String::from_utf8_lossy(&refused.stderr).contains("`test-roots` feature"));
}
