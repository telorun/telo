//! Trees on disk: one unpacked out of an archive nobody vouches for, and one packed that somebody else
//! wrote. Neither follows a link. No Node twin.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use telorun_application_archive::{
    unpack_archive, unpack_source as unpack_source_archive, ArchiveBuilder, ArchiveFile, ArchiveInput, ArchiveLink,
    ArchiveSink, PackOptions, PackResult, PackStep, Sha256Hasher, SourceUnpackOptions, TransferError, UnpackOptions,
    UnpackResult, CLOSURE_BOUNDS,
};

use crate::bounds::TREE_DEPTH;
use crate::files::remove_tree;
use crate::platform::dirfs::{Dir, EntryKind};
use crate::platform::{self, make_directory, set_file_mode, set_mode};

/// SHA-256 as aws-lc has it.
pub struct Hasher(aws_lc_rs::digest::Context);

impl Sha256Hasher for Hasher {
    fn new() -> Self {
        Self(aws_lc_rs::digest::Context::new(&aws_lc_rs::digest::SHA256))
    }

    fn update(&mut self, data: &[u8]) {
        self.0.update(data);
    }

    fn finish(self) -> [u8; 32] {
        let mut out = [0; 32];
        out.copy_from_slice(self.0.finish().as_ref());
        out
    }
}

/// Writes below a fresh directory, which takes its name only once the whole is known good. A link is made
/// then, so none is there to be followed meanwhile.
struct TreeSink {
    beside: PathBuf,
    into: PathBuf,
    file: Option<(File, bool)>,
    links: Vec<(String, String)>,
}

impl TreeSink {
    fn new(into: &Path) -> io::Result<Self> {
        let mut name = into.file_name().unwrap_or_default().to_owned();
        name.push(".unpacking");
        let beside = into.with_file_name(name);
        // What a try before this one left.
        remove_tree(&beside)?;
        make_directory(&beside, 0o755)?;
        set_mode(&beside, 0o755)?;
        Ok(Self { beside, into: into.to_owned(), file: None, links: Vec::new() })
    }

    /// The directories of a path are this sink's own: a path is never below a file or a link.
    fn made(&self, path: &str) -> io::Result<PathBuf> {
        let whole = self.beside.join(path);
        let mut directory = self.beside.clone();
        let above = path.rsplit_once('/').map(|(above, _)| above).into_iter().flat_map(|above| above.split('/'));
        for segment in above {
            directory.push(segment);
            match make_directory(&directory, 0o755) {
                Ok(()) => set_mode(&directory, 0o755)?,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
        Ok(whole)
    }
}

impl ArchiveSink for TreeSink {
    fn open_file(&mut self, path: &str, executable: bool, _: u64) -> io::Result<()> {
        let path = self.made(path)?;
        let mut options = OpenOptions::new();
        let file = platform::no_follow(platform::with_mode(options.write(true).create_new(true), 0o600)).open(path)?;
        self.file = Some((file, executable));
        Ok(())
    }

    fn write(&mut self, chunk: &[u8]) -> io::Result<()> {
        match &mut self.file {
            Some((file, _)) => file.write_all(chunk),
            None => Err(io::Error::other("no file is open")),
        }
    }

    fn close_file(&mut self) -> io::Result<()> {
        let Some((file, executable)) = self.file.take() else { return Ok(()) };
        set_file_mode(&file, if executable { 0o755 } else { 0o644 })?;
        platform::finish_file(&file)
    }

    fn create_link(&mut self, path: &str, target: &str) -> io::Result<()> {
        self.links.push((path.to_owned(), target.to_owned()));
        Ok(())
    }

    fn commit(&mut self) -> io::Result<()> {
        for (path, target) in std::mem::take(&mut self.links) {
            let path = self.made(&path)?;
            platform::symlink(Path::new(&target), &path)?;
        }
        platform::sync_tree(&self.beside)?;
        std::fs::rename(&self.beside, &self.into)?;
        platform::sync_directory(self.into.parent().unwrap_or(Path::new("/")))
    }

    fn abort(&mut self, _: &TransferError) -> io::Result<()> {
        self.file = None;
        remove_tree(&self.beside)
    }
}

/// Why a tree is not there.
#[derive(Debug)]
pub enum TreeError {
    /// What was to be unpacked or packed is not what it has to be; another try meets the same.
    Refused(String),
    Io(io::Error),
}

impl std::fmt::Display for TreeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(why) => f.write_str(why),
            Self::Io(error) => error.fmt(f),
        }
    }
}

impl From<TransferError> for TreeError {
    fn from(error: TransferError) -> Self {
        match error {
            TransferError::Archive(error) => Self::Refused(format!("{}: {error}", error.code.as_str())),
            TransferError::Io(error) => Self::Io(error),
        }
    }
}

impl From<io::Error> for TreeError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

/// Unpacks an archive at `into`, which is not there before: a closure, or an application's archive.
pub fn unpack(source: &mut impl Read, digest: &str, closure: bool, into: &Path) -> Result<UnpackResult, TreeError> {
    let mut sink = TreeSink::new(into)?;
    let options = UnpackOptions { expected_digest: digest.to_owned(), links: closure, bounds: None };
    unpack_archive::<Hasher>(options, source, &mut sink).map_err(|failure| {
        if let Some(abort) = &failure.abort_failure {
            tracing::warn!(error = %abort, "what was unpacked of a refused archive could not be removed");
        }
        failure.error.into()
    })
}

/// Unpacks a source archive at `into`, which is not there before: its files lie below `src/`, and the result
/// carries its index.
pub fn unpack_source(source: &mut impl Read, digest: &str, into: &Path) -> Result<UnpackResult, TreeError> {
    let mut sink = TreeSink::new(into)?;
    let options = SourceUnpackOptions { expected_digest: digest.to_owned(), bounds: None };
    unpack_source_archive::<Hasher>(options, source, &mut sink).map_err(|failure| {
        if let Some(abort) = &failure.abort_failure {
            tracing::warn!(error = %abort, "what was unpacked of a refused archive could not be removed");
        }
        failure.error.into()
    })
}

/// Reads an application archive through and writes none of it: what it holds, once it is the archive of
/// `digest` and within the application bounds.
pub fn verify_application(source: &mut impl Read, digest: &str) -> Result<UnpackResult, TreeError> {
    let options = UnpackOptions { expected_digest: digest.to_owned(), links: false, bounds: None };
    unpack_archive::<Hasher>(options, source, &mut Discard).map_err(|failure| failure.error.into())
}

/// A sink that keeps nothing.
struct Discard;

impl ArchiveSink for Discard {
    fn open_file(&mut self, _: &str, _: bool, _: u64) -> io::Result<()> {
        Ok(())
    }

    fn write(&mut self, _: &[u8]) -> io::Result<()> {
        Ok(())
    }

    fn close_file(&mut self) -> io::Result<()> {
        Ok(())
    }

    fn create_link(&mut self, _: &str, _: &str) -> io::Result<()> {
        Ok(())
    }

    fn commit(&mut self) -> io::Result<()> {
        Ok(())
    }

    fn abort(&mut self, _: &TransferError) -> io::Result<()> {
        Ok(())
    }
}

/// What a tree holds, following no link. Only files, directories and links are taken.
fn entries(root: &Dir) -> Result<Vec<ArchiveInput>, TreeError> {
    let mut found = Vec::new();
    let mut left = vec![(String::new(), 0)];
    while let Some((directory, depth)) = left.pop() {
        if depth > TREE_DEPTH {
            return Err(TreeError::Refused("the tree is too deep".to_owned()));
        }
        let opened = root.beneath_directory(directory.as_bytes())?;
        for name in opened.entries()? {
            let name = name?;
            let name = std::str::from_utf8(&name)
                .map_err(|_| TreeError::Refused("the tree has a name that is not UTF-8".into()))?;
            let path = if directory.is_empty() { name.to_owned() } else { format!("{directory}/{name}") };
            let Some(stat) = opened.stat(name.as_bytes())? else { continue };
            match stat.kind {
                EntryKind::Directory => left.push((path, depth + 1)),
                EntryKind::File => found.push(ArchiveInput::File(ArchiveFile {
                    path,
                    executable: stat.mode & 0o100 != 0,
                    size: stat.size,
                })),
                EntryKind::Symlink => {
                    let Some(target) = opened.read_link(name.as_bytes())? else { continue };
                    let target = String::from_utf8(target).map_err(|_| TreeError::Refused("a link is not UTF-8".into()))?;
                    found.push(ArchiveInput::Link(ArchiveLink { path, target }));
                }
                EntryKind::Other => {
                    return Err(TreeError::Refused(format!("{path:?} is neither a file, a directory nor a link")))
                }
            }
            if found.len() as u64 > CLOSURE_BOUNDS.max_entries {
                return Err(TreeError::Refused("the tree holds too many files".to_owned()));
            }
        }
    }
    Ok(found)
}

/// A file of a tree somebody else wrote.
pub fn open_below(root: &Dir, path: &str) -> io::Result<File> {
    root.beneath_file(path.as_bytes())
}

pub fn open_root(path: &Path) -> io::Result<Dir> {
    Dir::open(path)
}

/// Packs a tree somebody else wrote, as one nobody trusts, into `out`.
pub fn pack(root: &Path, out: &mut impl Write) -> Result<PackResult, TreeError> {
    const CHUNK: usize = 64 * 1024;
    let root = open_root(root)?;
    let options = PackOptions { files: entries(&root)?, index: None, links: true, bounds: None };
    let mut builder = ArchiveBuilder::<Hasher>::new(options).map_err(TransferError::from)?;
    let (mut made, mut buffer) = (Vec::new(), vec![0; CHUNK]);
    loop {
        let mut file = match builder.step(&mut made).map_err(TransferError::from)? {
            PackStep::Entry => None,
            PackStep::File(file) => Some(open_below(&root, &file.path)?),
            PackStep::Done(result) => {
                out.write_all(&made)?;
                return Ok(result);
            }
        };
        out.write_all(&made)?;
        made.clear();
        while let Some(file) = &mut file {
            let read = file.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            builder.write(&buffer[..read], &mut made).map_err(TransferError::from)?;
            out.write_all(&made)?;
            made.clear();
        }
    }
}

/// Gives a tree of this agent's own making to another user. Nothing of it was anybody else's to write, so
/// nothing in it is a link that leads out; a link is given and not followed. Windows holds no owners.
pub fn give(path: &Path, user: u32) -> io::Result<()> {
    if platform::effective_user() == user {
        return Ok(());
    }
    platform::chown(path, user, user)?;
    if std::fs::symlink_metadata(path)?.is_dir() {
        for entry in std::fs::read_dir(path)? {
            give(&entry?.path(), user)?;
        }
    }
    Ok(())
}

/// Gives a tree somebody else wrote to another user, whatever is in it: each directory is opened beneath the
/// root with nothing on the way a link, and a link is given and not followed.
pub fn reown(root: &Path, user: u32) -> io::Result<()> {
    reown_as(root, user, user)
}

/// [`reown`], to a user and a group of another number.
pub fn reown_as(root: &Path, user: u32, group: u32) -> io::Result<()> {
    let root = open_root(root)?;
    root.own_self(user, group)?;
    let mut left = vec![Vec::<u8>::new()];
    while let Some(directory) = left.pop() {
        let opened = root.beneath_directory(&directory)?;
        for name in opened.entries()? {
            let name = name?;
            opened.own(&name, user, group)?;
            let Some(stat) = opened.stat(&name)? else { continue };
            if stat.kind == EntryKind::Directory {
                left.push(if directory.is_empty() { name } else { [&directory[..], b"/", &name].concat() });
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use telorun_application_archive::pack_archive;

    use super::*;

    fn packed(files: Vec<ArchiveInput>) -> (String, Vec<u8>) {
        let mut bytes = Vec::new();
        let options = PackOptions { files, index: None, links: true, bounds: None };
        let content = |file: &ArchiveFile| Ok(io::repeat(b'x').take(file.size));
        let result = pack_archive::<Hasher, _>(options, content, &mut bytes).unwrap();
        (result.digest, bytes)
    }

    #[test]
    fn a_tree_is_written_only_once_the_whole_is_known_good() {
        let directory = tempfile::tempdir().unwrap();
        // Windows holds no modes, so a tree there is packed again without the executable bit.
        let file = |path: &str| ArchiveInput::File(ArchiveFile { path: path.into(), executable: cfg!(unix), size: 5 });
        // A link is made where the platform lets an ordinary user make one.
        let mut inputs = vec![file("b/file")];
        if cfg!(unix) {
            inputs.push(ArchiveInput::Link(ArchiveLink { path: "a/link".into(), target: "../b/file".into() }));
        }
        let (digest, bytes) = packed(inputs.clone());
        let into = directory.path().join("tree");
        let result = unpack(&mut bytes.as_slice(), &digest, true, &into).unwrap();
        assert_eq!(result.entries, inputs.len() as u64);
        #[cfg(unix)]
        {
            assert_eq!(std::fs::read(into.join("a/link")).unwrap(), b"xxxxx");
            assert_eq!(platform::mode_of(&std::fs::metadata(into.join("b/file")).unwrap()) & 0o777, 0o755);
        }
        assert_eq!(std::fs::read(into.join("b/file")).unwrap(), b"xxxxx");
        // Packed again it is the same tree.
        let mut again = Vec::new();
        assert_eq!(pack(&into, &mut again).unwrap().digest, digest);

        let other = directory.path().join("other");
        for (bytes, digest) in [(bytes.as_slice(), "sha256:0"), (&bytes[..bytes.len() - 9], digest.as_str())] {
            assert!(matches!(unpack(&mut { bytes }, digest, true, &other), Err(TreeError::Refused(_))));
        }
        let left: Vec<_> =
            std::fs::read_dir(directory.path()).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        assert_eq!(left, ["tree"]);
    }

    #[cfg(unix)]
    #[test]
    fn what_somebody_else_wrote_is_packed_without_leaving_its_tree() {
        use std::os::unix::fs::symlink;
        let directory = tempfile::tempdir().unwrap();
        let secret = directory.path().join("secret");
        std::fs::write(&secret, "secret").unwrap();
        let tree = directory.path().join("tree");
        std::fs::create_dir(&tree).unwrap();
        for (target, why) in [(secret.as_path(), "link-target-absolute"), (Path::new("../secret"), "points above")] {
            symlink(target, tree.join("link")).unwrap();
            let refused = pack(&tree, &mut io::sink()).unwrap_err().to_string();
            assert!(refused.contains(why), "{refused}");
            std::fs::remove_file(tree.join("link")).unwrap();
        }
        let socket = std::os::unix::net::UnixListener::bind(tree.join("socket")).unwrap();
        assert!(pack(&tree, &mut io::sink()).unwrap_err().to_string().contains("neither a file"));
        drop(socket);
    }
}
