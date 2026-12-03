use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use crate::seed_encoding::{
    decode_secret_seed, encode_secret_seed, generate_secret_seed, SecretSeed, SecretSeedError, SecretSeedSource,
};

pub const SECRET_SEED_FILE_NAME: &str = "secret-seed";

/// A seed file that could not be read or created, or whose content is refused.
#[derive(Debug)]
pub enum SecretSeedFileError {
    Io { path: PathBuf, error: io::Error },
    Refused(SecretSeedError),
}

impl fmt::Display for SecretSeedFileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io { path, error } => write!(f, "{}: {error}", path.display()),
            Self::Refused(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for SecretSeedFileError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io { error, .. } => Some(error),
            Self::Refused(error) => Some(error),
        }
    }
}

type Result<T> = std::result::Result<T, SecretSeedFileError>;

fn at(path: &Path) -> impl FnOnce(io::Error) -> SecretSeedFileError + '_ {
    |error| SecretSeedFileError::Io { path: path.to_owned(), error }
}

fn read_seed_file(path: &Path) -> Result<Option<SecretSeed>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(at(path)(error)),
    };
    let text = String::from_utf8_lossy(&bytes);
    let text = text.strip_suffix('\n').unwrap_or(&text);
    decode_secret_seed(text, SecretSeedSource::File(path.to_owned()))
        .map(Some)
        .map_err(SecretSeedFileError::Refused)
}

/// Reads the seed file at `path`, creating it with a fresh seed when absent. An existing file is never
/// overwritten; one that does not decode refuses naming `path`.
pub fn read_or_create_secret_seed_file(path: &Path) -> Result<SecretSeed> {
    if let Some(seed) = read_seed_file(path)? {
        return Ok(seed);
    }
    let directory = path.parent().unwrap_or(Path::new(""));
    if !directory.as_os_str().is_empty() {
        fs::create_dir_all(directory).map_err(at(directory))?;
    }
    let seed = generate_secret_seed().map_err(at(path))?;
    let text = format!("{}\n", encode_secret_seed(&seed));
    // Written whole to a private temporary file, then linked into place: the link is the exclusive
    // create, and no reader ever sees the file empty.
    let temporary = directory.join(temporary_name().map_err(at(path))?);
    create_private(&temporary, &text).map_err(at(&temporary))?;
    let linked = fs::hard_link(&temporary, path);
    fs::remove_file(&temporary).map_err(at(&temporary))?;
    match linked {
        Ok(()) => return Ok(seed),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => return winner(path),
        Err(error) if no_hard_links(&error) => {}
        Err(error) => return Err(at(path)(error)),
    }
    // A filesystem without hard links: an exclusive create directly.
    match create_private(path, &text) {
        Ok(()) => Ok(seed),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => winner(path),
        Err(error) => Err(at(path)(error)),
    }
}

/// The seed of whoever created the file first.
fn winner(path: &Path) -> Result<SecretSeed> {
    let gone = || at(path)(io::ErrorKind::NotFound.into());
    read_seed_file(path)?.ok_or_else(gone)
}

fn temporary_name() -> io::Result<String> {
    let mut bytes = [0; 6];
    getrandom::fill(&mut bytes)?;
    let suffix: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!(".{SECRET_SEED_FILE_NAME}.{suffix}"))
}

fn create_private(path: &Path, text: &str) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)?.write_all(text.as_bytes())
}

/// Whether the filesystem holds no hard links: `EPERM` or an unsupported operation, and their Windows
/// counterparts (`ERROR_INVALID_FUNCTION`, `ERROR_ACCESS_DENIED`, `ERROR_NOT_SUPPORTED`).
fn no_hard_links(error: &io::Error) -> bool {
    let codes: &[i32] = if cfg!(windows) { &[1, 5, 50] } else { &[1] };
    error.kind() == io::ErrorKind::Unsupported || error.raw_os_error().is_some_and(|code| codes.contains(&code))
}
