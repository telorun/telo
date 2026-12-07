//! A volume copy's receiving side: a chunk applied as it is read, inside the volume only and following nothing,
//! and a round verified once it ended by walking the tree and comparing its manifest with the sender's. Runs on a
//! blocking thread. No Node twin.

use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::Path;

use telo_agent_protocol::bounds::VOLUME_COPY_DISK_SPARE_PERCENT;
use telo_agent_protocol::{block_digest, ChunkEvent, ChunkReader, CopyEnd, EntryBody, ManifestDigest, Mtime};

use super::copy_send::CopyFiles;
use super::copy_tree::{Head, Kind, PathLog, RecordReader, RecordWriter, Walk};
use telo_agent_protocol::bounds::VOLUME_COPY_BLOCK_BYTES;

use crate::platform::dirfs::{gone, set_file_times, Dir, EntryKind};
use crate::platform::{self, set_file_mode};

/// Why a chunk or a round is not taken.
#[derive(Debug)]
pub enum ReceiveError {
    /// For good: the chunk, or the tree it made, is not what was sent.
    Refused(String),
    Io(io::Error),
}

impl From<io::Error> for ReceiveError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

fn refused(why: impl Into<String>) -> ReceiveError {
    ReceiveError::Refused(why.into())
}

impl CopyFiles {
    /// What a receiving round wrote the data of.
    pub fn touched(&self) -> PathLog {
        PathLog::new(&self.directory, "touched", self.limits.merge_runs)
    }

    /// The directories a round set, and their times, set again once the round ended.
    pub fn directory_times(&self) -> std::path::PathBuf {
        self.directory.join("directory-times")
    }
}

fn own(file: &File, owner: u32) -> io::Result<()> {
    if platform::effective_user() != owner {
        platform::own_file(file, owner, owner)?;
    }
    Ok(())
}

/// The directory a path is in, and its name there.
fn parent_of<'p>(root: &Dir, path: &'p [u8]) -> io::Result<(Dir, &'p [u8])> {
    match path.iter().rposition(|byte| *byte == b'/') {
        None => Ok((root.try_clone()?, path)),
        Some(at) => Ok((root.beneath_directory(&path[..at])?, &path[at + 1..])),
    }
}

/// Removes what is at `name`, a directory with everything beneath it, each entry unlinked as it is read; answers
/// the bytes of the regular files it unlinked.
fn remove_at(dir: &Dir, name: &[u8], depth: usize) -> io::Result<u64> {
    let Some(stat) = dir.stat(name)? else { return Ok(0) };
    match stat.kind {
        EntryKind::Directory => {}
        EntryKind::File => {
            dir.unlink(name)?;
            return Ok(stat.size);
        }
        _ => return dir.unlink(name).map(|()| 0),
    }
    if depth > crate::bounds::TREE_DEPTH {
        return Err(io::Error::other("a directory to remove is too deep"));
    }
    let below = dir.child(name)?;
    let mut bytes = 0u64;
    // Read again from its start until it reads empty: what unlinking moved is read on the next pass.
    loop {
        let mut removed = false;
        for entry in below.entries()? {
            bytes = bytes.saturating_add(remove_at(&below, &entry?, depth + 1)?);
            removed = true;
        }
        if !removed {
            break;
        }
    }
    dir.remove_directory(name)?;
    Ok(bytes)
}

/// Whether what is at `name` is of `kind`; what is there of another kind is removed, and the bytes of the regular
/// files that went with it are answered.
fn make_room(dir: &Dir, name: &[u8], kind: EntryKind) -> io::Result<(bool, u64)> {
    match dir.stat(name)? {
        Some(stat) if stat.kind == kind => Ok((true, 0)),
        Some(_) => remove_at(dir, name, 0).map(|bytes| (false, bytes)),
        None => Ok((false, 0)),
    }
}

/// A file being written by the range entries of a chunk.
struct Writing {
    file: File,
    at: u64,
    mode: u32,
    mtime: Mtime,
    size: u64,
}

/// Whether writing `length` more bytes would leave less of the disk free than a receiver keeps.
fn room_for(root: &Dir, length: u64) -> io::Result<bool> {
    // A platform that says nothing of its disk is not held to its room.
    let Some(space) = root.space()? else { return Ok(true) };
    Ok(space.free.saturating_sub(length) >= space.total / 100 * VOLUME_COPY_DISK_SPARE_PERCENT)
}

/// What a volume holds and what can hold it: the apparent bytes of its regular files, and the bytes of the
/// filesystem it is on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Holding {
    pub used: u64,
    pub capacity: u64,
}

impl Holding {
    /// The bytes of the filesystem the volume at `root` is on, beside what it holds; where the platform does not
    /// say, no volume is held to more than the disk it is on (`u64::MAX`).
    pub fn of(root: &Path, used: u64) -> io::Result<Self> {
        let space = super::tree::open_root(root)?.space()?;
        Ok(Self { used, capacity: space.map_or(u64::MAX, |space| space.total) })
    }
}

/// What one chunk did: the round's end, where the chunk holds it, and the apparent bytes of the volume's regular
/// files after it.
#[derive(Debug)]
pub struct Applied {
    pub end: Option<CopyEnd>,
    pub used: u64,
}

/// Applies one chunk to the volume at `root`: a file entry that would make it hold more than its filesystem can is
/// refused before anything of it is written.
/// What is written is `owner`'s, the user of the volume's environment.
pub fn apply_chunk(
    root: &Path,
    files: &CopyFiles,
    chunk: &Path,
    holding: Holding,
    owner: u32,
) -> Result<Applied, ReceiveError> {
    let root = super::tree::open_root(root)?;
    let mut input = BufReader::with_capacity(64 * 1024, File::open(chunk)?);
    let mut reader = ChunkReader::new();
    let touched = files.touched();
    let mut touched = touched.append()?;
    let mut times =
        BufWriter::new(std::fs::OpenOptions::new().create(true).append(true).open(files.directory_times())?);
    let mut writing: Option<Writing> = None;
    let (mut end, mut used) = (None, holding.used);
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let read = input.read(&mut buffer)?;
        let mut piece = &buffer[..read];
        loop {
            let event = reader
                .next_event(&mut piece)
                .map_err(|error| refused(format!("{} ({})", error.message, error.reason)))?;
            match event {
                ChunkEvent::NeedInput => break,
                ChunkEvent::Entry(entry) => {
                    let (dir, name) = match parent_of(&root, &entry.path) {
                        Ok(found) => found,
                        Err(_) if entry.body == EntryBody::Removed => continue,
                        Err(error) => {
                            let path = String::from_utf8_lossy(&entry.path);
                            return Err(refused(format!("{path}: its directory is not there ({error})")));
                        }
                    };
                    match entry.body {
                        EntryBody::Removed => used = used.saturating_sub(remove_at(&dir, name, 0)?),
                        EntryBody::Directory { mode, mtime } => {
                            let (there, removed) = make_room(&dir, name, EntryKind::Directory)?;
                            used = used.saturating_sub(removed);
                            if !there {
                                dir.make_directory(name, 0o700)?;
                            }
                            let made = dir.child(name)?;
                            if platform::effective_user() != owner {
                                made.own_self(owner, owner)?;
                            }
                            made.set_mode(mode)?;
                            for bytes in [&(entry.path.len() as u32).to_le_bytes()[..], &entry.path] {
                                times.write_all(bytes)?;
                            }
                            times.write_all(&mtime.seconds.to_le_bytes())?;
                            times.write_all(&mtime.nanos.to_le_bytes())?;
                        }
                        EntryBody::Symlink { target, mtime } => {
                            used = used.saturating_sub(remove_at(&dir, name, 0)?);
                            if let Err(error) = dir.symlink(&target, name) {
                                return Err(match error.kind() {
                                    // For good: this machine holds no links, whatever is sent again.
                                    io::ErrorKind::Unsupported => refused(error.to_string()),
                                    _ => error.into(),
                                });
                            }
                            if platform::effective_user() != owner {
                                dir.own(name, owner, owner)?;
                            }
                            dir.set_times(name, mtime)?;
                        }
                        EntryBody::File { mode, mtime, offset, length, size } => {
                            if !room_for(&root, length)? {
                                let message = format!(
                                    "writing {} would leave less than {VOLUME_COPY_DISK_SPARE_PERCENT} % of the disk free",
                                    String::from_utf8_lossy(&entry.path)
                                );
                                return Err(refused(message));
                            }
                            let (existed, removed) = make_room(&dir, name, EntryKind::File)?;
                            used = used.saturating_sub(removed);
                            let before = match existed {
                                true => dir.stat(name)?.map_or(0, |stat| stat.size),
                                false => 0,
                            };
                            let after = used.saturating_sub(before).saturating_add(size);
                            if after > holding.capacity {
                                let path = String::from_utf8_lossy(&entry.path);
                                let capacity = holding.capacity;
                                return Err(refused(format!(
                                    "after {path} the volume would hold {after} bytes, more than the {capacity} bytes of the disk it is on"
                                )));
                            }
                            used = after;
                            let file = dir.create_file(name)?;
                            if !existed {
                                own(&file, owner)?;
                            }
                            touched.add(&entry.path)?;
                            writing = Some(Writing { file, at: offset, mode, mtime, size });
                        }
                    }
                }
                ChunkEvent::Data(data) => {
                    let Some(file) = &mut writing else { return Err(refused("data of no file")) };
                    platform::write_all_at(&file.file, data, file.at)?;
                    file.at += data.len() as u64;
                }
                ChunkEvent::EntryEnd => {
                    if let Some(file) = writing.take() {
                        file.file.set_len(file.size)?;
                        set_file_mode(&file.file, file.mode)?;
                        set_file_times(&file.file, file.mtime)?;
                    }
                }
                ChunkEvent::End(read) => end = Some(read),
            }
        }
        if read == 0 {
            break;
        }
    }
    reader.finish().map_err(|error| refused(format!("{} ({})", error.message, error.reason)))?;
    touched.flush()?;
    times.flush()?;
    times.get_ref().sync_data()?;
    Ok(Applied { end, used })
}

/// Sets the times of the directories the round set, now that nothing more is made in them.
fn set_directory_times(root: &Dir, files: &CopyFiles) -> io::Result<()> {
    let mut input = match File::open(files.directory_times()) {
        Ok(file) => BufReader::new(file),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    loop {
        let mut length = [0u8; 4];
        match input.read_exact(&mut length) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(()),
            Err(error) => return Err(error),
        }
        let mut path = vec![0u8; u32::from_le_bytes(length) as usize];
        input.read_exact(&mut path)?;
        let (mut seconds, mut nanos) = ([0u8; 8], [0u8; 4]);
        input.read_exact(&mut seconds)?;
        input.read_exact(&mut nanos)?;
        let time = Mtime { seconds: i64::from_le_bytes(seconds), nanos: u32::from_le_bytes(nanos) };
        let Ok((dir, name)) = parent_of(root, &path) else { continue };
        match dir.set_times(name, time) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
}

/// Ends a round: the volume walked, its manifest compared with the sender's, and what it holds recorded as what
/// this side now is certain of. Answers the bytes of its regular files.
pub fn verify(root_path: &Path, files: &CopyFiles, end: &CopyEnd) -> Result<u64, ReceiveError> {
    let root = super::tree::open_root(root_path)?;
    set_directory_times(&root, files)?;
    let mut base = RecordReader::open(&files.base())?;
    let mut head: Option<Head> = match &mut base {
        Some(base) => base.head()?,
        None => None,
    };
    let mut touched = files.touched().read()?;
    let mut record = RecordWriter::create(&files.walked())?;
    let mut manifest = ManifestDigest::default();
    let mut walk = Walk::open(root_path, &files.spill())?;
    let mut bytes = 0u64;
    let mut block = vec![0u8; VOLUME_COPY_BLOCK_BYTES as usize];
    while let Some(found) = walk.next()? {
        while head.as_ref().is_some_and(|head| head.found.path < found.path) {
            head = base.as_mut().map(RecordReader::head).transpose()?.flatten();
        }
        found.manifest(&mut manifest)?;
        bytes = bytes.saturating_add(found.size);
        record.head(&Head { found: found.clone(), racy: false })?;
        if found.kind != Kind::File {
            continue;
        }
        let kept = head.as_ref().is_some_and(|head| head.found.path == found.path && head.found.same_as(&found));
        if kept && !touched.holds(&found.path)? {
            for _ in 0..found.blocks() {
                let digest = base.as_mut().ok_or_else(|| io::Error::other("no base"))?.block()?;
                record.block(&digest)?;
            }
            continue;
        }
        let mut file = root.beneath_file(&found.path)?;
        for index in 0..found.blocks() {
            let length = (found.size - index * VOLUME_COPY_BLOCK_BYTES).min(VOLUME_COPY_BLOCK_BYTES) as usize;
            file.read_exact(&mut block[..length])?;
            record.block(&block_digest(&block[..length]))?;
        }
    }
    record.finish()?;
    let held = manifest.finish();
    if held != end.manifest {
        return Err(refused(format!(
            "after round {} the volume is not what its sender walked: its manifest is {held}, the sender's {}",
            end.round, end.manifest
        )));
    }
    files.advance()?;
    files.touched().clear()?;
    match std::fs::remove_file(files.directory_times()) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
        _ => {}
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use std::cell::Cell;

    use super::super::copy_send::{send_round, CopyLimits, Sent};
    use super::super::copy_tree::Spill;
    use super::*;
    use telo_agent_protocol::CopyEntry;

    struct Side {
        _dir: tempfile::TempDir,
        volume: PathBuf,
        files: CopyFiles,
        /// What a receiver counts the volume holds, and what its disk holds at most.
        used: Cell<u64>,
        capacity: Cell<u64>,
    }

    /// What a test's receiver gives what it writes to: its own user.
    fn me() -> u32 {
        platform::effective_user()
    }

    fn side() -> Side {
        side_with(CopyLimits::default())
    }

    fn side_with(limits: CopyLimits) -> Side {
        let dir = tempfile::tempdir().unwrap();
        let volume = dir.path().join("volume");
        let work = dir.path().join("work");
        std::fs::create_dir_all(&volume).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let capacity = Holding::of(&volume, 0).unwrap().capacity;
        Side {
            files: CopyFiles::new(&work, limits),
            volume,
            _dir: dir,
            used: Cell::new(0),
            capacity: Cell::new(capacity),
        }
    }

    /// Applies a chunk as a receiver does.
    fn apply(to: &Side, chunk: &Path) -> Result<Applied, ReceiveError> {
        let applied =
            apply_chunk(&to.volume, &to.files, chunk, Holding { used: to.used.get(), capacity: to.capacity.get() }, me())?;
        to.used.set(applied.used);
        Ok(applied)
    }

    /// Verifies a round as a receiver does: what it counted is what the walk finds.
    fn verified(to: &Side, end: &CopyEnd) {
        let bytes = verify(&to.volume, &to.files, end).unwrap();
        assert_eq!(to.used.get(), bytes, "the volume holds what the receiver counted");
        to.used.set(bytes);
    }

    /// Sends a round from one side to the other, chunk by chunk; the bytes of the chunks and what was sent.
    fn round(from: &Side, to: &Side, round: u64) -> (u64, Sent) {
        let mut bytes = 0;
        let mut end = None;
        let sent = send_round(&from.volume, &from.files, round, &mut |chunk: &Path| {
            bytes += std::fs::metadata(chunk)?.len();
            if let Some(read) = apply(to, chunk).map_err(|error| io::Error::other(format!("{error:?}")))?.end {
                end = Some(read);
            }
            Ok(())
        })
        .unwrap();
        verified(to, &end.unwrap());
        from.files.advance().unwrap();
        (bytes, sent)
    }

    fn listing(root: &Path) -> Vec<(String, u32, Vec<u8>, i64)> {
        let sorting = tempfile::tempdir().unwrap();
        let spill = Spill { bytes: 1 << 20, runs: 16, directory: sorting.path().join("walk") };
        let mut walk = Walk::open(root, &spill).unwrap();
        let mut found = Vec::new();
        while let Some(one) = walk.next().unwrap() {
            let path = root.join(String::from_utf8(one.path.clone()).unwrap());
            let content = match &one.kind {
                Kind::File => std::fs::read(&path).unwrap(),
                Kind::Symlink(target) => target.clone(),
                Kind::Directory => Vec::new(),
            };
            found.push((String::from_utf8(one.path).unwrap(), one.mode, content, one.mtime.seconds));
        }
        found
    }

    /// Bytes no deflate shrinks.
    fn noise(length: usize, seed: u64) -> Vec<u8> {
        let mut state = seed | 1;
        (0..length)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                state as u8
            })
            .collect()
    }

    fn chunk_of(entries: &[CopyEntry], at: &Path) {
        let (mut writer, mut out) = (telo_agent_protocol::ChunkWriter::new(), Vec::new());
        for entry in entries {
            writer.entry(entry, &mut out).unwrap();
        }
        writer.finish(&mut out).unwrap();
        std::fs::write(at, out).unwrap();
    }

    #[test]
    fn rounds_carry_a_tree_and_then_only_what_changed() {
        let (source, destination) = (side(), side());
        let at = |path: &str| source.volume.join(path);
        std::fs::create_dir_all(at("db/wal")).unwrap();
        let big: Vec<u8> = (0..(3 * 1024 * 1024 + 17)).map(|index| (index % 251) as u8).collect();
        std::fs::write(at("db/data.sqlite"), &big).unwrap();
        std::fs::write(at("db/wal/0001"), b"log").unwrap();
        std::fs::write(at("sparse"), vec![0u8; 512 * 1024]).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(at("db/wal/0001"), std::fs::Permissions::from_mode(0o640)).unwrap();
            std::os::unix::fs::symlink("db/wal/0001", at("current")).unwrap();
        }
        std::fs::write(at("gone"), b"x").unwrap();
        let (first, sent) = round(&source, &destination, 1);
        assert_eq!(listing(&source.volume), listing(&destination.volume));
        assert!(sent.bytes >= big.len() as u64 && sent.bytes < big.len() as u64 + 1024, "zeros are not sent: {sent:?}");

        // One block of a large file changes, one file goes, one file comes.
        let mut changed = big.clone();
        changed[2 * 1024 * 1024 + 5] ^= 0xff;
        let file = std::fs::OpenOptions::new().write(true).open(at("db/data.sqlite")).unwrap();
        platform::write_all_at(&file, &changed[2 * 1024 * 1024..2 * 1024 * 1024 + 70_000], 2 * 1024 * 1024).unwrap();
        drop(file);
        std::fs::remove_file(at("gone")).unwrap();
        std::fs::write(at("db/new"), b"new").unwrap();
        // Rounds read a file written within two seconds of their walk again: the next one finds the same.
        let (second, sent) = round(&source, &destination, 2);
        assert_eq!(listing(&source.volume), listing(&destination.volume));
        assert!(sent.bytes <= 4 * 65_536 + 3, "only what changed is sent: {sent:?}");
        assert!(second < first / 4);
        let (_, sent) = round(&source, &destination, 3);
        assert!(sent.bytes <= 4 * 65_536 + 3, "{sent:?}");
        assert_eq!(std::fs::read(destination.volume.join("db/data.sqlite")).unwrap(), changed);
    }

    #[test]
    fn what_a_round_cut_short_sent_is_sent_again_though_it_is_as_the_base_was() {
        let (source, destination) = (side(), side());
        std::fs::write(source.volume.join("a"), b"base").unwrap();
        round(&source, &destination, 1);
        // Round 2 begins with another content, and is cut short after its first chunk reached the receiver.
        std::fs::write(source.volume.join("a"), b"changed").unwrap();
        std::fs::write(source.volume.join("b"), b"more").unwrap();
        let cut = send_round(&source.volume, &source.files, 2, &mut |chunk: &Path| {
            apply(&destination, chunk).map_err(|error| io::Error::other(format!("{error:?}")))?;
            Err(io::Error::other("the round is cut short"))
        });
        assert!(cut.is_err());
        // The file is as the base had it again; the receiver holds the other content.
        std::fs::write(source.volume.join("a"), b"base").unwrap();
        std::fs::remove_file(source.volume.join("b")).unwrap();
        round(&source, &destination, 2);
        assert_eq!(listing(&source.volume), listing(&destination.volume));
    }

    #[test]
    fn a_fake_agents_copies_and_this_agents_read_each_other() {
        use telo_agent_protocol::fake_copies::FakeTree;
        let mut fake = FakeTree::default();
        fake.write("db/data.sqlite", &(0..200_000u32).map(|at| at as u8).collect::<Vec<_>>());
        fake.write("db/wal/0001", b"log");
        fake.write("notes", b"");
        // What the fake sends, this agent verifies: the same tree is the same manifest.
        let destination = side();
        for chunk in fake.chunks(&Default::default(), 1).unwrap() {
            let path = destination.files.directory.join("incoming");
            std::fs::write(&path, &chunk).unwrap();
            if let Some(end) = apply(&destination, &path).unwrap().end {
                verified(&destination, &end);
            }
        }
        assert_eq!(std::fs::read(destination.volume.join("db/wal/0001")).unwrap(), b"log");
        // And the other way.
        let source = side();
        std::fs::create_dir_all(source.volume.join("a")).unwrap();
        std::fs::write(source.volume.join("a/b"), b"bytes").unwrap();
        #[cfg(unix)]
        for (path, mode) in [("a", 0o755), ("a/b", 0o644)] {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(source.volume.join(path), std::fs::Permissions::from_mode(mode)).unwrap();
        }
        let mut received = FakeTree::default();
        let mut end = None;
        send_round(&source.volume, &source.files, 1, &mut |chunk: &Path| {
            end = received.apply(&std::fs::read(chunk)?).map_err(io::Error::other)?.or(end.take());
            Ok(())
        })
        .unwrap();
        assert_eq!(received.manifest(), end.unwrap().manifest);
        assert_eq!(received.read("a/b"), Some(&b"bytes"[..]));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_on_the_receiving_side_is_never_followed_out_of_the_volume() {
        let (source, destination) = (side(), side());
        std::fs::write(source.volume.join("a"), b"x").unwrap();
        // A link inside the receiving volume, leading out, is never followed.
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), destination.volume.join("a-link")).unwrap();
        std::fs::create_dir(source.volume.join("a-link")).unwrap();
        std::fs::write(source.volume.join("a-link/inside"), b"y").unwrap();
        round(&source, &destination, 1);
        assert!(std::fs::read_dir(outside.path()).unwrap().next().is_none());
        assert_eq!(listing(&source.volume), listing(&destination.volume));
    }

    #[test]
    fn a_round_begun_again_above_a_restore_carries_what_its_lost_chunks_did_while_the_base_stays() {
        for advanced in [false, true] {
            let limits = CopyLimits { chunk_data_bytes: 64 * 1024, ..CopyLimits::default() };
            let (source, destination) = (side_with(limits), side_with(limits));
            let at = |path: &str| source.volume.join(path);
            std::fs::write(at("a"), noise(3 * 65_536, 1)).unwrap();
            std::fs::write(at("b"), noise(3 * 65_536, 2)).unwrap();
            round(&source, &destination, 1);
            // Round 2 changes a block of each; it is sent whole, and the receiver applies only its first chunk
            // before a restore forgets the others.
            let file = std::fs::OpenOptions::new().write(true).open(at("a")).unwrap();
            platform::write_all_at(&file, &noise(65_536, 3), 0).unwrap();
            let file = std::fs::OpenOptions::new().write(true).open(at("b")).unwrap();
            platform::write_all_at(&file, &noise(65_536, 4), 2 * 65_536).unwrap();
            drop(file);
            let mut chunks = 0;
            send_round(&source.volume, &source.files, 2, &mut |chunk: &Path| {
                chunks += 1;
                if chunks == 1 {
                    apply(&destination, chunk).map_err(|error| io::Error::other(format!("{error:?}")))?;
                }
                Ok(())
            })
            .unwrap();
            assert!(chunks >= 2, "b's change is in a later chunk");
            if advanced {
                source.files.advance().unwrap();
            }
            // Another block of b changes, its size and modification time as round 2 found them.
            let stamp = std::fs::metadata(at("b")).unwrap().modified().unwrap();
            let file = std::fs::OpenOptions::new().write(true).open(at("b")).unwrap();
            platform::write_all_at(&file, &noise(65_536, 5), 0).unwrap();
            file.set_modified(stamp).unwrap();
            drop(file);
            round(&source, &destination, 1_000_002);
            let (sent, received) =
                (std::fs::read(at("b")).unwrap(), std::fs::read(destination.volume.join("b")).unwrap());
            match advanced {
                false => assert!(sent == received, "the base stays the round both sides verified"),
                true => assert!(sent != received, "a base moved past what the receiver holds leaves b differing"),
            }
            assert_eq!(std::fs::read(destination.volume.join("a")).unwrap(), std::fs::read(at("a")).unwrap());
        }
    }

    #[test]
    fn a_file_entry_past_its_disk_is_refused_before_anything_of_it_is_written() {
        let destination = side();
        std::fs::write(destination.volume.join("f"), b"abc").unwrap();
        let capacity = 1u64 << 20;
        let mtime = Mtime { seconds: 1_700_000_000, nanos: 0 };
        let entry = CopyEntry {
            path: b"f".to_vec(),
            body: EntryBody::File { mode: 0o600, mtime, offset: 0, length: 0, size: capacity + 1 },
        };
        let chunk = destination.files.directory.join("incoming");
        chunk_of(&[entry], &chunk);
        let refused = apply_chunk(&destination.volume, &destination.files, &chunk, Holding { used: 3, capacity }, me());
        let Err(ReceiveError::Refused(why)) = refused else { panic!("{refused:?}") };
        let expected = format!(
            "after f the volume would hold {} bytes, more than the {capacity} bytes of the disk it is on",
            capacity + 1
        );
        assert_eq!(why, expected);
        assert_eq!(std::fs::read(destination.volume.join("f")).unwrap(), b"abc", "nothing grew");
    }

    #[test]
    fn a_removal_lowers_what_the_volume_holds_by_the_files_it_unlinked() {
        let destination = side();
        std::fs::create_dir(destination.volume.join("d")).unwrap();
        for (name, length) in [("1", 10), ("2", 20), ("3", 30)] {
            std::fs::write(destination.volume.join("d").join(name), vec![1u8; length]).unwrap();
        }
        std::fs::write(destination.volume.join("kept"), b"12345").unwrap();
        destination.used.set(65);
        let chunk = destination.files.directory.join("incoming");
        chunk_of(&[CopyEntry { path: b"d".to_vec(), body: EntryBody::Removed }], &chunk);
        assert_eq!(apply(&destination, &chunk).unwrap().used, 5);
        assert!(!destination.volume.join("d").exists());
    }

    #[test]
    fn a_round_trading_a_large_file_for_another_as_large_fits_a_disk_just_above_the_volume() {
        let (source, destination) = (side(), side());
        std::fs::write(source.volume.join("a-large"), noise(1 << 20, 6)).unwrap();
        std::fs::write(source.volume.join("small"), b"0123456789").unwrap();
        round(&source, &destination, 1);
        std::fs::remove_file(source.volume.join("a-large")).unwrap();
        std::fs::write(source.volume.join("z-large"), noise(1 << 20, 7)).unwrap();
        destination.capacity.set((1 << 20) + 10 + 1000);
        round(&source, &destination, 2);
        assert_eq!(listing(&source.volume), listing(&destination.volume));
    }

    #[test]
    fn a_directory_of_fifty_thousand_files_is_removed() {
        let dir = tempfile::tempdir().unwrap();
        let big = dir.path().join("big");
        std::fs::create_dir(&big).unwrap();
        for at in 0..50_000 {
            std::fs::write(big.join(at.to_string()), b"x").unwrap();
        }
        let parent = Dir::open(dir.path()).unwrap();
        assert_eq!(remove_at(&parent, b"big", 0).unwrap(), 50_000);
        assert!(!big.exists());
    }
}
