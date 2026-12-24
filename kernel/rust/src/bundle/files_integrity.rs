//! A layer's file set and its content digest. Mirrors
//! `../../../nodejs/src/bundle/files-integrity.ts`.
//!
//! Read side only. `injectLayerIndex` serves publishing, and the pinned entry a
//! release digests a cold tree with never reaches a kernel, so neither has a
//! counterpart here. [`compute_layer_integrity`] reads a layer that holds native
//! directories.

use std::path::Path;

use sha2::{Digest, Sha256};
use telo_analyzer::native_entries::{native_directory_holding, NativeDirectory};
use telo_analyzer::sources::integrity::{sha256_base64url, to_base64url};
use telo_analyzer::DEFAULT_MANIFEST_FILENAME;

/// One entry of a payload layer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PayloadFile {
    /// A regular file; `executable` when it ships with an execute bit set.
    Regular {
        /// POSIX-relative path inside the layer.
        name: String,
        content: Vec<u8>,
        executable: bool,
    },
    /// A symbolic link; `link` is the target exactly as the link stores it.
    Link { name: String, link: String },
}

impl PayloadFile {
    pub fn name(&self) -> &str {
        match self {
            PayloadFile::Regular { name, .. } | PayloadFile::Link { name, .. } => name,
        }
    }
}

/// The line an entry contributes to a digest.
fn entry_line(name: &str, file: &PayloadFile, execute_bits: bool) -> String {
    match file {
        PayloadFile::Link { link, .. } => format!("{name}\0l\0{link}"),
        PayloadFile::Regular { content, executable, .. } => {
            let digest = sha256_base64url(content);
            if *executable && execute_bits {
                format!("{name}\0{digest}\0x")
            } else {
                format!("{name}\0{digest}")
            }
        }
    }
}

fn directory_line(path: &str, digest: &[u8]) -> String {
    format!("{path}\0d\0{}", to_base64url(digest))
}

fn digest_of_lines(mut lines: Vec<String>) -> Vec<u8> {
    // By UTF-16 code unit, which is how the Node half's `Array.prototype.sort`
    // orders strings; byte order disagrees with it for a path outside the BMP.
    lines.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    Sha256::digest(lines.join("\n").as_bytes()).to_vec()
}

/// The digest of one directory's files, their names relative to it, as lowercase
/// hex: SHA-256 over the sorted lines of its entries, each the line a layer's entry
/// of its kind has. Without `execute_bits` — a Windows directory — every file has
/// the plain file line.
pub fn compute_directory_digest(files: &[PayloadFile], execute_bits: bool) -> String {
    let lines = files.iter().map(|file| entry_line(file.name(), file, execute_bits)).collect();
    digest_of_lines(lines).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// [`compute_layer_integrity`] of a layer holding no native directory.
pub fn compute_files_integrity(files: &[PayloadFile]) -> String {
    compute_layer_integrity(files, &[])
}

/// The `integrity` of one layer (spec §3.3): SHA-256 over the sorted lines of
/// every entry, `telo.yaml` excluded, rendered `sha256-<base64url>`.
///
/// - regular file: `<path>\0<sha256(content)>`
/// - executable file: `<path>\0<sha256(content)>\0x`
/// - symbolic link: `<path>\0l\0<target>`
/// - native directory: `<path>\0d\0<digest>`, the [`compute_directory_digest`] of
///   everything beneath it, whose files have no line of their own
///
/// `directories` are the module's native directories; one the layer holds nothing of
/// contributes nothing.
pub fn compute_layer_integrity(files: &[PayloadFile], directories: &[NativeDirectory]) -> String {
    let mut lines = Vec::new();
    let mut held: Vec<(&NativeDirectory, Vec<String>)> = Vec::new();
    for file in files.iter().filter(|file| file.name() != DEFAULT_MANIFEST_FILENAME) {
        let Some(directory) = native_directory_holding(directories, file.name()) else {
            lines.push(entry_line(file.name(), file, true));
            continue;
        };
        let line = entry_line(&file.name()[directory.path.len() + 1..], file, directory.execute_bits);
        match held.iter_mut().find(|(holding, _)| holding.path == directory.path) {
            Some((_, inside)) => inside.push(line),
            None => held.push((directory, vec![line])),
        }
    }
    lines.extend(held.into_iter().map(|(directory, inside)| directory_line(&directory.path, &digest_of_lines(inside))));
    format!("sha256-{}", to_base64url(&digest_of_lines(lines)))
}

/// Every file and link beneath `dir`, by `dir`-relative POSIX path, sorted. A link
/// is listed, never followed.
pub fn list_payload_files(dir: &Path, prefix: &str) -> std::io::Result<Vec<String>> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir.join(prefix))? {
        let entry = entry?;
        let file_name = entry.file_name().to_string_lossy().into_owned();
        let name = if prefix.is_empty() { file_name } else { format!("{prefix}/{file_name}") };
        if entry.file_type()?.is_dir() {
            out.extend(list_payload_files(dir, &name)?);
        } else {
            out.push(name);
        }
    }
    out.sort();
    Ok(out)
}

/// The entry `name` of the tree at `dir`, read back as a layer would carry it.
pub fn read_payload_file(dir: &Path, name: &str) -> std::io::Result<PayloadFile> {
    let path = dir.join(name);
    let meta = std::fs::symlink_metadata(&path)?;
    if meta.file_type().is_symlink() {
        let link = std::fs::read_link(&path)?.to_string_lossy().replace('\\', "/");
        return Ok(PayloadFile::Link { name: name.to_string(), link });
    }
    if !meta.is_file() {
        return Err(std::io::Error::other(format!(
            "'{name}' is neither a regular file nor a symbolic link, so it cannot ship."
        )));
    }
    Ok(PayloadFile::Regular { name: name.to_string(), content: std::fs::read(&path)?, executable: is_executable(&meta) })
}

fn is_executable(meta: &std::fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    // Windows carries no execute bit.
    #[cfg(not(unix))]
    {
        let _ = meta;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// The `filesIntegrity` cases of the shared vector file, which
    /// `kernel/nodejs/tests/files-integrity-vectors.test.ts` runs too.
    #[test]
    fn agrees_with_the_shared_integrity_vectors() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../../analyzer/artifact-axes/layer-index-vectors.json"
        ))
        .expect("vector file is JSON");
        for case in vectors["filesIntegrity"].as_array().expect("filesIntegrity cases") {
            let directories: Vec<NativeDirectory> = case
                .get("directories")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .map(|directory| NativeDirectory {
                    path: directory["path"].as_str().unwrap().to_string(),
                    execute_bits: directory["executeBits"].as_bool().unwrap(),
                })
                .collect();
            let (mut files, mut pinned) = (Vec::new(), Vec::new());
            for file in case["files"].as_array().unwrap() {
                let name = file["name"].as_str().unwrap().to_string();
                if let Some(pin) = file.get("directorySha256").and_then(Value::as_str) {
                    pinned.push(directory_line(&name, &from_hex(pin)));
                } else if let Some(link) = file.get("link") {
                    files.push(PayloadFile::Link { name, link: link.as_str().unwrap().to_string() });
                } else {
                    files.push(PayloadFile::Regular {
                        name,
                        content: file["content"].as_str().unwrap().as_bytes().to_vec(),
                        executable: file.get("executable") == Some(&Value::Bool(true)),
                    });
                }
            }
            let actual = if pinned.is_empty() {
                compute_layer_integrity(&files, &directories)
            } else {
                // A release's entry, known by its pin alone: the line it contributes.
                pinned.extend(files.iter().map(|file| entry_line(file.name(), file, true)));
                format!("sha256-{}", to_base64url(&digest_of_lines(pinned)))
            };
            assert_eq!(actual, case["integrity"].as_str().unwrap(), "{}", case["name"]);
        }
    }

    fn from_hex(text: &str) -> Vec<u8> {
        (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap()).collect()
    }
}
