//! The telo releases a machine runs by that it fetches: the release's own native archive for the machine's
//! platform — `os`, `arch`, and on Linux the C library — fetched through the control plane's mirror as the blob of
//! `ghcr.io/telorun/releases/telo` its SHA-256 names, held to that SHA-256, and its one executable kept under it
//! (`<state>/runtimes/<sha256>/telo`, `telo.exe` on Windows). Windows' archive is a `.zip` holding `telo.exe` at
//! its root, every other a `.tar.gz` holding `telo` in a directory. The way to the mirror is a loopback relay
//! admitting only this fetch's token. No registry, login or certificate of the machine's own has any part in it.
//! No Node twin.

use std::collections::BTreeSet;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use flate2::read::{DeflateDecoder, GzDecoder};
use telo_agent_protocol::{BinaryArtifact, Platform, Runtime, RuntimeArtifact};
use telorun_http_transport::{Deadlines, HttpClient};
use telorun_oci_client::{AsyncOciClient, OciEndpoint, OciFailure};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

use crate::bounds::{IMAGE_IDLE, RUNTIME_ARCHIVE_BYTES};
use crate::driver::Session;
use crate::files::{blocking, private_directory, remove_file, remove_tree};
use crate::machine::closures::MaterialError;
use crate::machine::instances::EngineError;
use crate::relay::{Onward, Serving};

/// Where Telo's releases are, as the mirror is asked for them.
const REGISTRY: &str = "ghcr.io";
const RELEASES: &str = "telorun/releases/telo";

pub struct Runtimes {
    directory: PathBuf,
    platform: Platform,
    /// One at a time.
    turn: Mutex<()>,
}

/// The artifact of a runtime a machine of `platform` runs: its os and arch, and on Linux its C library.
fn artifact_of<'a>(runtime: &'a Runtime, platform: &Platform) -> Option<&'a BinaryArtifact> {
    runtime.artifacts.iter().find_map(|artifact| match artifact {
        RuntimeArtifact::Binary(binary)
            if binary.os == platform.os
                && binary.arch == platform.arch
                && (platform.os != "linux" || binary.libc == platform.libc)
                && is_hash(&binary.sha256) =>
        {
            Some(binary)
        }
        _ => None,
    })
}

fn is_hash(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

impl Runtimes {
    pub fn new(state: &Path, platform: Platform) -> Self {
        Self { directory: state.join("runtimes"), platform, turn: Mutex::default() }
    }

    /// A Linux machine of glibc.
    pub fn linux_gnu(state: &Path, architecture: &str) -> Self {
        let platform = Platform { os: "linux".to_owned(), arch: architecture.to_owned(), libc: Some("gnu".to_owned()) };
        Self::new(state, platform)
    }

    fn executable_name(&self) -> &'static str {
        if self.platform.os == "windows" { "telo.exe" } else { "telo" }
    }

    /// Where a runtime's executable is here; `None` for one this machine does not run.
    pub fn name(&self, runtime: &Runtime) -> Option<String> {
        let artifact = artifact_of(runtime, &self.platform)?;
        Some(self.directory.join(&artifact.sha256).join(self.executable_name()).display().to_string())
    }

    /// Where the release kept under `sha256` has its executable, there or not.
    pub fn at(&self, sha256: &str) -> PathBuf {
        self.directory.join(sha256).join(self.executable_name())
    }

    /// The SHA-256 an executable at `path` is kept under; `None` for a path that is none of this directory's.
    pub fn sha256_of(&self, path: &Path) -> Option<String> {
        let sha256 = path.parent()?.file_name()?.to_str()?;
        (is_hash(sha256) && path == self.at(sha256)).then(|| sha256.to_owned())
    }

    /// Has a runtime's executable here, fetched where it is not, and answers its name.
    pub async fn load(&self, session: &Session, runtime: &Runtime) -> Result<String, MaterialError> {
        let unsupported = || {
            let Platform { os, arch, libc } = &self.platform;
            let wanted = match libc.as_deref().filter(|_| os == "linux") {
                Some(libc) => format!("{os}/{arch} ({libc})"),
                None => format!("{os}/{arch}"),
            };
            MaterialError::Unsupported(format!("telo {} has no executable for {wanted}", runtime.telo))
        };
        let artifact = artifact_of(runtime, &self.platform).ok_or_else(unsupported)?;
        let name = self.name(runtime).ok_or_else(unsupported)?;
        let turn = self.turn.lock().await;
        if Path::new(&name).is_file() {
            return Ok(name);
        }
        let directory = self.directory.join(&artifact.sha256);
        let fetching = self.directory.join(format!("{}.fetching", artifact.sha256));
        let done = self.fetch(session, &artifact.sha256, &fetching, &directory).await;
        let gone = fetching.clone();
        blocking(move || remove_tree(&gone)).await?;
        done?;
        drop(turn);
        Ok(name)
    }

    async fn fetch(&self, session: &Session, sha256: &str, fetching: &Path, into: &Path) -> Result<(), MaterialError> {
        blocking({
            let (above, fetching) = (self.directory.clone(), fetching.to_owned());
            move || {
                private_directory(&above)?;
                remove_tree(&fetching)?;
                private_directory(&fetching)
            }
        })
        .await?;
        // The one place that adds the agent's credential does so here, too.
        let token = crate::random::random_hex::<32>().map_err(|refusal| MaterialError::Unavailable(refusal.message))?;
        let (_serving, port) = Serving::loopback(Onward::to(&session.control_plane), token.clone()).await?;
        let endpoint = OciEndpoint {
            origin: format!("http://127.0.0.1:{port}"),
            prefix: Some(token),
            namespace: Some(REGISTRY.to_owned()),
        };
        let client = AsyncOciClient::new(HttpClient::tcp(None, telorun_http_transport::EgressPolicy::open()), REGISTRY, RELEASES)
            .with_endpoint(endpoint)
            .with_credentials(Arc::new(|_: &str| None))
            .with_deadlines(Deadlines { idle: IMAGE_IDLE, ..Deadlines::default() });
        let unread = |error: telorun_oci_client::OciError| match error.failure {
            Some(OciFailure::DigestMismatch { .. }) => MaterialError::Refused(error.message),
            _ => MaterialError::Unavailable(error.message),
        };
        let mut blob = client.open_blob(&format!("sha256:{sha256}")).await.map_err(unread)?;
        let archive = fetching.join("archive");
        let file = blocking({
            let archive = archive.clone();
            move || crate::platform::create_new(&archive, 0o600)
        })
        .await?;
        let mut file = tokio::fs::File::from_std(file);
        let mut had = 0u64;
        // Held to its digest once it ends; nothing of it is used before.
        while let Some(chunk) = blob.chunk().await.map_err(unread)? {
            had += chunk.len() as u64;
            if had > RUNTIME_ARCHIVE_BYTES {
                return Err(MaterialError::Refused("the runtime's archive is larger than any is taken".to_owned()));
            }
            file.write_all(&chunk).await?;
        }
        file.flush().await?;
        drop(file);
        let (into, unpacked) = (into.to_owned(), fetching.join("unpacked"));
        let (wanted, zipped) = (self.executable_name(), self.platform.os == "windows");
        blocking(move || {
            remove_tree(&into)?;
            crate::platform::make_directory(&unpacked, 0o755)?;
            let to = unpacked.join(wanted);
            let found = match zipped {
                true => zip_executable(&mut std::fs::File::open(&archive)?, wanted, &to)?,
                false => executable(&mut GzDecoder::new(std::fs::File::open(&archive)?), wanted, &to)?,
            };
            if !found {
                return Ok(Err(MaterialError::Refused(format!("the runtime's archive holds no {wanted}"))));
            }
            remove_file(&archive)?;
            std::fs::rename(&unpacked, &into)?;
            Ok(Ok(()))
        })
        .await?
    }

    /// Removes every runtime but those named.
    pub async fn retain(&self, keep: &BTreeSet<String>) -> Result<(), EngineError> {
        let (directory, keep, wanted) = (self.directory.clone(), keep.clone(), self.executable_name());
        let done = blocking(move || {
            let entries = match std::fs::read_dir(&directory) {
                Ok(entries) => entries,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(error),
            };
            for entry in entries {
                let path = entry?.path();
                if !keep.contains(&path.join(wanted).display().to_string()) {
                    remove_tree(&path)?;
                }
            }
            Ok(())
        });
        done.await.map_err(|error| EngineError::Unavailable(format!("a runtime cannot be removed: {error}")))
    }
}

/// Writes a new file, executable, from what `from` reads.
fn write_executable(from: &mut impl Read, to: &Path, size: u64) -> io::Result<()> {
    let mut file = crate::platform::with_mode(std::fs::OpenOptions::new().write(true).create_new(true), 0o755).open(to)?;
    let copied = io::copy(&mut from.take(size), &mut file)?;
    if copied != size {
        return Err(io::Error::other("the archive ends inside its executable"));
    }
    file.sync_all()
}

/// Writes the archive's `<anything>/<wanted>` regular file to `to`, executable; whether there was one.
pub fn executable(tar: &mut impl Read, wanted: &str, to: &Path) -> io::Result<bool> {
    let mut header = [0u8; 512];
    loop {
        if !read_whole(tar, &mut header)? || header.iter().all(|byte| *byte == 0) {
            return Ok(false);
        }
        let field = |range: std::ops::Range<usize>| {
            let bytes = &header[range];
            let end = bytes.iter().position(|byte| *byte == 0).unwrap_or(bytes.len());
            String::from_utf8_lossy(&bytes[..end]).into_owned()
        };
        let size = u64::from_str_radix(field(124..136).trim(), 8).map_err(|_| io::Error::other("a tar header does not read"))?;
        let name = field(0..100);
        let regular = matches!(header[156], b'0' | 0);
        let mut body = tar.by_ref().take(size);
        if regular && Path::new(&name).file_name().is_some_and(|file| file == wanted) {
            write_executable(&mut body, to, size)?;
            return Ok(true);
        }
        io::copy(&mut body, &mut io::sink())?;
        let padding = (512 - size % 512) % 512;
        io::copy(&mut tar.by_ref().take(padding), &mut io::sink())?;
    }
}

/// The zip's member `wanted` at its root, stored or deflated, written to `to`, executable; whether there was one.
/// Read by its central directory; a member of more than 4 GiB (Zip64) is refused.
pub fn zip_executable(zip: &mut (impl Read + Seek), wanted: &str, to: &Path) -> io::Result<bool> {
    const END: u32 = 0x0605_4b50;
    const ENTRY: u32 = 0x0201_4b50;
    const LOCAL: u32 = 0x0403_4b50;
    let unreadable = |what: &str| io::Error::other(format!("the zip archive's {what} does not read"));
    let u16_at = |bytes: &[u8], at: usize| u16::from_le_bytes([bytes[at], bytes[at + 1]]);
    let u32_at = |bytes: &[u8], at: usize| u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]);
    let length = zip.seek(SeekFrom::End(0))?;
    // The end record is 22 bytes and a comment of 65 535 at most.
    let tail_length = length.min(22 + 65_535);
    zip.seek(SeekFrom::Start(length - tail_length))?;
    let mut tail = vec![0u8; usize::try_from(tail_length).map_err(|_| unreadable("end"))?];
    zip.read_exact(&mut tail)?;
    let end = (0..=tail.len().saturating_sub(22)).rev().find(|at| u32_at(&tail, *at) == END).ok_or_else(|| unreadable("end"))?;
    let (entries, directory_at) = (u16_at(&tail, end + 10), u32_at(&tail, end + 16));
    zip.seek(SeekFrom::Start(u64::from(directory_at)))?;
    let mut reader = io::BufReader::new(&mut *zip);
    let mut found = None;
    for _ in 0..entries {
        let mut fixed = [0u8; 46];
        reader.read_exact(&mut fixed)?;
        if u32_at(&fixed, 0) != ENTRY {
            return Err(unreadable("central directory"));
        }
        let (method, size, unpacked) = (u16_at(&fixed, 10), u32_at(&fixed, 20), u32_at(&fixed, 24));
        let (name_length, rest) = (usize::from(u16_at(&fixed, 28)), u64::from(u16_at(&fixed, 30)) + u64::from(u16_at(&fixed, 32)));
        let at = u32_at(&fixed, 42);
        let mut name = vec![0u8; name_length];
        reader.read_exact(&mut name)?;
        io::copy(&mut reader.by_ref().take(rest), &mut io::sink())?;
        if name == wanted.as_bytes() {
            found = Some((method, size, unpacked, at));
            break;
        }
    }
    drop(reader);
    let Some((method, size, unpacked, at)) = found else { return Ok(false) };
    if [size, unpacked, at].contains(&u32::MAX) {
        return Err(io::Error::other(format!("{wanted} is a Zip64 member, which is not taken")));
    }
    zip.seek(SeekFrom::Start(u64::from(at)))?;
    let mut local = [0u8; 30];
    zip.read_exact(&mut local)?;
    if u32_at(&local, 0) != LOCAL {
        return Err(unreadable("member's header"));
    }
    let skip = i64::from(u16_at(&local, 26)) + i64::from(u16_at(&local, 28));
    zip.seek(SeekFrom::Current(skip))?;
    let mut body = zip.take(u64::from(size));
    match method {
        0 => write_executable(&mut body, to, u64::from(unpacked))?,
        8 => write_executable(&mut DeflateDecoder::new(body), to, u64::from(unpacked))?,
        other => return Err(io::Error::other(format!("{wanted} is compressed by method {other}, which is not taken"))),
    }
    Ok(true)
}

fn read_whole(from: &mut impl Read, into: &mut [u8]) -> io::Result<bool> {
    let mut had = 0;
    while had < into.len() {
        match from.read(&mut into[had..])? {
            0 if had == 0 => return Ok(false),
            0 => return Err(io::Error::other("the archive ends inside a header")),
            read => had += read,
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;

    fn tar(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut tar = Vec::new();
        for (name, content) in entries {
            let mut header = [0u8; 512];
            header[..name.len()].copy_from_slice(name.as_bytes());
            header[124..135].copy_from_slice(format!("{:011o}", content.len()).as_bytes());
            header[156] = b'0';
            tar.extend_from_slice(&header);
            tar.extend_from_slice(content);
            tar.resize(tar.len().next_multiple_of(512), 0);
        }
        tar.extend_from_slice(&[0; 1024]);
        tar
    }

    /// A zip of `entries` at its root, each stored (`false`) or deflated (`true`).
    fn zip(entries: &[(&str, &[u8], bool)]) -> Vec<u8> {
        let (mut zip, mut directory) = (Vec::new(), Vec::new());
        for (name, content, deflated) in entries {
            let body = match deflated {
                true => {
                    let mut encoder = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
                    encoder.write_all(content).unwrap();
                    encoder.finish().unwrap()
                }
                false => content.to_vec(),
            };
            let method: u16 = if *deflated { 8 } else { 0 };
            let at = u32::try_from(zip.len()).unwrap();
            let (size, unpacked, name_length) = (body.len() as u32, content.len() as u32, name.len() as u16);
            zip.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
            zip.extend_from_slice(&[20, 0, 0, 0]);
            zip.extend_from_slice(&method.to_le_bytes());
            zip.extend_from_slice(&[0; 8]);
            zip.extend_from_slice(&size.to_le_bytes());
            zip.extend_from_slice(&unpacked.to_le_bytes());
            zip.extend_from_slice(&name_length.to_le_bytes());
            zip.extend_from_slice(&[0, 0]);
            zip.extend_from_slice(name.as_bytes());
            zip.extend_from_slice(&body);
            directory.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
            directory.extend_from_slice(&[20, 0, 20, 0, 0, 0]);
            directory.extend_from_slice(&method.to_le_bytes());
            directory.extend_from_slice(&[0; 8]);
            directory.extend_from_slice(&size.to_le_bytes());
            directory.extend_from_slice(&unpacked.to_le_bytes());
            directory.extend_from_slice(&name_length.to_le_bytes());
            directory.extend_from_slice(&[0; 12]);
            directory.extend_from_slice(&at.to_le_bytes());
            directory.extend_from_slice(name.as_bytes());
        }
        let directory_at = u32::try_from(zip.len()).unwrap();
        zip.extend_from_slice(&directory);
        zip.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        zip.extend_from_slice(&[0; 4]);
        zip.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        zip.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        zip.extend_from_slice(&(directory.len() as u32).to_le_bytes());
        zip.extend_from_slice(&directory_at.to_le_bytes());
        zip.extend_from_slice(&[0, 0]);
        zip
    }

    #[test]
    fn the_executable_is_taken_out_of_a_tar_in_a_directory_and_out_of_a_zip_at_its_root() {
        let directory = tempfile::tempdir().unwrap();
        let archive = tar(&[("telo-1.0.0-linux-amd64-gnu/README", b"read me"), ("telo-1.0.0-linux-amd64-gnu/telo", b"ELF")]);
        let to = directory.path().join("telo");
        assert!(executable(&mut archive.as_slice(), "telo", &to).unwrap());
        assert_eq!(std::fs::read(&to).unwrap(), b"ELF");
        #[cfg(unix)]
        assert_eq!(crate::platform::mode_of(&std::fs::metadata(&to).unwrap()) & 0o777, 0o755);
        assert!(!executable(&mut tar(&[("x/README", b"")]).as_slice(), "telo", &directory.path().join("none")).unwrap());

        let program = b"MZ the program".repeat(100);
        for deflated in [false, true] {
            let archive = zip(&[("README.txt", b"read me", deflated), ("telo.exe", &program, deflated)]);
            let to = directory.path().join(format!("telo-{deflated}.exe"));
            assert!(zip_executable(&mut io::Cursor::new(archive), "telo.exe", &to).unwrap());
            assert_eq!(std::fs::read(&to).unwrap(), program);
        }
        // Only at its root.
        let nested = zip(&[("bin/telo.exe", &program, true)]);
        assert!(!zip_executable(&mut io::Cursor::new(nested), "telo.exe", &directory.path().join("nested.exe")).unwrap());
    }

    #[test]
    fn a_runtime_is_the_artifact_of_the_machine_s_own_os_arch_and_on_linux_its_c_library() {
        let directory = tempfile::tempdir().unwrap();
        let binary = |os: &str, arch: &str, libc: Option<&str>, hash: char| {
            RuntimeArtifact::Binary(BinaryArtifact {
                file: format!("telo-1.0.0-{os}-{arch}"),
                os: os.to_owned(),
                arch: arch.to_owned(),
                libc: libc.map(str::to_owned),
                sha256: hash.to_string().repeat(64),
            })
        };
        let runtime = Runtime {
            telo: "1.0.0".to_owned(),
            kernel: "node".to_owned(),
            artifacts: vec![
                binary("linux", "amd64", Some("musl"), 'a'),
                binary("linux", "amd64", Some("gnu"), 'b'),
                binary("darwin", "arm64", None, 'c'),
                binary("windows", "amd64", None, 'd'),
            ],
        };
        let at = |platform: Platform| Runtimes::new(directory.path(), platform).name(&runtime);
        let platform = |os: &str, arch: &str, libc: Option<&str>| Platform {
            os: os.to_owned(),
            arch: arch.to_owned(),
            libc: libc.map(str::to_owned),
        };
        let under = |hash: char, file: &str| Some(directory.path().join("runtimes").join(hash.to_string().repeat(64)).join(file).display().to_string());
        assert_eq!(Runtimes::linux_gnu(directory.path(), "amd64").name(&runtime), under('b', "telo"));
        assert_eq!(at(platform("linux", "amd64", Some("musl"))), under('a', "telo"));
        assert_eq!(at(platform("darwin", "arm64", None)), under('c', "telo"));
        assert_eq!(at(platform("windows", "amd64", None)), under('d', "telo.exe"));
        assert_eq!(at(platform("linux", "arm64", Some("gnu"))), None);
        assert_eq!(at(platform("darwin", "amd64", None)), None);
    }
}
