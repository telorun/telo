use std::fs;
use std::path::PathBuf;

use serde_json::Value;
use telorun_secret_seed::*;

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../conformance/secret-seed.json")).unwrap()
}

fn variable() -> SecretSeedSource {
    SecretSeedSource::Variable("TELO_HOST_SECRET_SEED".into())
}

#[test]
fn decode_vectors() {
    let vectors = vectors();
    for row in vectors["decode"].as_array().unwrap() {
        let text = row["text"].as_str().unwrap();
        let decoded = decode_secret_seed(text, variable());
        if row["refused"] == true {
            assert_eq!(decoded.unwrap_err().to_string(), vectors["refusals"]["variable"], "{}", row["name"]);
            continue;
        }
        let seed = decoded.unwrap();
        let hex: String = seed.iter().map(|byte| format!("{byte:02x}")).collect();
        assert_eq!(hex, row["bytesHex"], "{}", row["name"]);
        assert_eq!(encode_secret_seed(&seed), text, "{}", row["name"]);
    }
}

#[test]
fn derive_vectors() {
    for row in vectors()["derive"].as_array().unwrap() {
        let seed = decode_secret_seed(row["seed"].as_str().unwrap(), variable()).unwrap();
        assert_eq!(encode_secret_seed(&derive_child_seed(&seed, row["label"].as_str().unwrap())), row["child"]);
    }
}

#[test]
fn a_file_is_refused_naming_its_path() {
    let error = decode_secret_seed("x", SecretSeedSource::File(PathBuf::from("/a/secret-seed"))).unwrap_err();
    let sentence = vectors()["refusals"]["file"].as_str().unwrap().replace("<path>", "/a/secret-seed");
    assert_eq!(error.to_string(), sentence);
}

#[test]
fn a_generated_seed_survives_encode_and_decode() {
    let seed = generate_secret_seed().unwrap();
    assert_eq!(decode_secret_seed(&encode_secret_seed(&seed), variable()).unwrap(), seed);
    assert_ne!(generate_secret_seed().unwrap(), seed);
}

#[test]
fn the_file_is_private_created_once_and_read_from_then_on() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("nested").join(SECRET_SEED_FILE_NAME);
    let seed = read_or_create_secret_seed_file(&path).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), format!("{}\n", encode_secret_seed(&seed)));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }
    assert_eq!(read_or_create_secret_seed_file(&path).unwrap(), seed);
    assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1, "the temporary file is removed");
}

#[test]
fn a_file_without_the_trailing_newline_is_read() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join(SECRET_SEED_FILE_NAME);
    let seed = generate_secret_seed().unwrap();
    fs::write(&path, encode_secret_seed(&seed)).unwrap();
    assert_eq!(read_or_create_secret_seed_file(&path).unwrap(), seed);
}

#[test]
fn a_malformed_file_is_refused_and_left_untouched() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join(SECRET_SEED_FILE_NAME);
    fs::write(&path, "truncated\n").unwrap();
    let error = read_or_create_secret_seed_file(&path).unwrap_err();
    assert_eq!(error.to_string(), format!("{} does not hold 32 bytes of unpadded base64url", path.display()));
    assert_eq!(fs::read_to_string(&path).unwrap(), "truncated\n");
}

#[test]
fn writers_racing_for_the_file_all_answer_the_one_seed_in_it() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join(SECRET_SEED_FILE_NAME);
    let seeds: Vec<SecretSeed> = std::thread::scope(|scope| {
        let writers: Vec<_> =
            (0..16).map(|_| scope.spawn(|| read_or_create_secret_seed_file(&path).unwrap())).collect();
        writers.into_iter().map(|writer| writer.join().unwrap()).collect()
    });
    let held = read_or_create_secret_seed_file(&path).unwrap();
    assert!(seeds.iter().all(|seed| *seed == held));
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[cfg(unix)]
#[test]
fn an_existing_file_in_a_directory_it_cannot_write_is_read() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join(SECRET_SEED_FILE_NAME);
    let seed = generate_secret_seed().unwrap();
    fs::write(&path, format!("{}\n", encode_secret_seed(&seed))).unwrap();
    fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o500)).unwrap();
    let read = read_or_create_secret_seed_file(&path);
    fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(read.unwrap(), seed);
}
