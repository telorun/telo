//! Trees on disk: one unpacked out of an archive nobody vouches for, and one packed that somebody else
//! wrote. Neither follows a link. No Node twin.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::fd::AsFd;
use std::os::unix::fs::{symlink, DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use rustix::fs::{openat2, AtFlags, Dir, FileType, Mode, OFlags, ResolveFlags, CWD};
use telorun_application_archive::{
    unpack_archive, ArchiveBuilder, ArchiveFile, ArchiveInput, ArchiveLink, ArchiveSink, PackOptions, PackResult,
    PackStep, Sha256Hasher, TransferError, UnpackOptions, UnpackResult, CLOSURE_BOUNDS,
};

use crate::bounds::TREE_DEPTH;
use crate::files::remove_tree;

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
        std::fs::DirBuilder::new().mode(0o755).create(&beside)?;
        std::fs::set_permissions(&beside, std::fs::Permissions::from_mode(0o755))?;
        Ok(Self { beside, into: into.to_owned(), file: None, links: Vec::new() })
    }

    /// The directories of a path are this sink's own: a path is never below a file or a link.
    fn made(&self, path: &str) -> io::Result<PathBuf> {
        let whole = self.beside.join(path);
        let mut directory = self.beside.clone();
        let above = path.rsplit_once('/').map(|(above, _)| above).into_iter().flat_map(|above| above.split('/'));
        for segment in above {
            directory.push(segment);
            match std::fs::DirBuilder::new().mode(0o755).create(&directory) {
                Ok(()) => std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o755))?,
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
        let no_follow = i32::try_from(OFlags::NOFOLLOW.bits()).unwrap_or(0);
        let file = OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(no_follow).open(path)?;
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
        file.set_permissions(std::fs::Permissions::from_mode(if executable { 0o755 } else { 0o644 }))
    }

    fn create_link(&mut self, path: &str, target: &str) -> io::Result<()> {
        self.links.push((path.to_owned(), target.to_owned()));
        Ok(())
    }

    fn commit(&mut self) -> io::Result<()> {
        for (path, target) in std::mem::take(&mut self.links) {
            let path = self.made(&path)?;
            symlink(target, path)?;
        }
        let directory = File::open(&self.beside)?;
        rustix::fs::syncfs(&directory)?;
        std::fs::rename(&self.beside, &self.into)?;
        File::open(self.into.parent().unwrap_or(Path::new("/")))?.sync_all()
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

/// How a path below a root somebody else wrote is opened: nothing on the way is a link.
pub fn confined() -> ResolveFlags {
    ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_MAGICLINKS | ResolveFlags::NO_XDEV
}

/// What a tree holds, following no link. Only files, directories and links are taken.
fn entries(root: &File) -> Result<Vec<ArchiveInput>, TreeError> {
    let mut found = Vec::new();
    let mut left = vec![(String::new(), 0)];
    while let Some((directory, depth)) = left.pop() {
        if depth > TREE_DEPTH {
            return Err(TreeError::Refused("the tree is too deep".to_owned()));
        }
        let at = if directory.is_empty() { "." } else { &directory };
        let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        let opened = openat2(root, at, flags, Mode::empty(), confined()).map_err(io::Error::from)?;
        for entry in Dir::read_from(opened.as_fd()).map_err(io::Error::from)? {
            let entry = entry.map_err(io::Error::from)?;
            let name = entry.file_name();
            if matches!(name.to_bytes(), b"." | b"..") {
                continue;
            }
            let name = name.to_str().map_err(|_| TreeError::Refused("the tree has a name that is not UTF-8".into()))?;
            let path = if directory.is_empty() { name.to_owned() } else { format!("{directory}/{name}") };
            let stat = rustix::fs::statat(opened.as_fd(), name, AtFlags::SYMLINK_NOFOLLOW).map_err(io::Error::from)?;
            match FileType::from_raw_mode(stat.st_mode) {
                FileType::Directory => left.push((path, depth + 1)),
                FileType::RegularFile => found.push(ArchiveInput::File(ArchiveFile {
                    path,
                    executable: stat.st_mode & 0o100 != 0,
                    size: u64::try_from(stat.st_size).unwrap_or(0),
                })),
                FileType::Symlink => {
                    let target = rustix::fs::readlinkat(opened.as_fd(), name, Vec::new()).map_err(io::Error::from)?;
                    let target = target.into_string().map_err(|_| TreeError::Refused("a link is not UTF-8".into()))?;
                    found.push(ArchiveInput::Link(ArchiveLink { path, target }));
                }
                _ => return Err(TreeError::Refused(format!("{path:?} is neither a file, a directory nor a link"))),
            }
            if found.len() as u64 > CLOSURE_BOUNDS.max_entries {
                return Err(TreeError::Refused("the tree holds too many files".to_owned()));
            }
        }
    }
    Ok(found)
}

/// A file of a tree somebody else wrote.
pub fn open_below(root: &File, path: &str) -> io::Result<File> {
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    let opened = openat2(root, path, flags, Mode::empty(), confined())?;
    let file = File::from(opened);
    if file.metadata()?.is_file() {
        Ok(file)
    } else {
        Err(io::Error::other(format!("{path:?} is no file")))
    }
}

pub fn open_root(path: &Path) -> io::Result<File> {
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    Ok(File::from(rustix::fs::openat(CWD, path, flags, Mode::empty())?))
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
/// nothing in it is a link that leads out; a link is given and not followed.
pub fn give(path: &Path, user: u32) -> io::Result<()> {
    if rustix::process::geteuid().as_raw() == user {
        return Ok(());
    }
    let (owner, group) = (rustix::fs::Uid::from_raw(user), rustix::fs::Gid::from_raw(user));
    rustix::fs::chownat(CWD, path, Some(owner), Some(group), AtFlags::SYMLINK_NOFOLLOW)?;
    if std::fs::symlink_metadata(path)?.is_dir() {
        for entry in std::fs::read_dir(path)? {
            give(&entry?.path(), user)?;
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
        let file = |path: &str| ArchiveInput::File(ArchiveFile { path: path.into(), executable: true, size: 5 });
        let link = ArchiveInput::Link(ArchiveLink { path: "a/link".into(), target: "../b/file".into() });
        let (digest, bytes) = packed(vec![file("b/file"), link]);
        let into = directory.path().join("tree");
        let result = unpack(&mut bytes.as_slice(), &digest, true, &into).unwrap();
        assert_eq!(result.entries, 2);
        assert_eq!(std::fs::read(into.join("a/link")).unwrap(), b"xxxxx");
        assert_eq!(std::fs::metadata(into.join("b/file")).unwrap().permissions().mode() & 0o777, 0o755);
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

    #[test]
    fn what_somebody_else_wrote_is_packed_without_leaving_its_tree() {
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
