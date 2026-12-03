use crate::errors::{malformed, ArchiveError};
use crate::paths::quoted;

pub(crate) const BLOCK: usize = 512;
/// The largest size a ustar header's eleven octal digits hold.
pub(crate) const MAX_ENTRY_BYTES: u64 = (1 << 33) - 1;
/// A pax record block (the only extended header read) is never larger than this.
pub(crate) const MAX_PAX_BYTES: u64 = 8192;

pub(crate) const TYPE_FILE: u8 = b'0';
pub(crate) const TYPE_LINK: u8 = b'2';
pub(crate) const TYPE_PAX: u8 = b'x';

pub(crate) struct TarHeader {
    pub(crate) kind: u8,
    /// `prefix/name` as bytes, before any pax `path`.
    pub(crate) path: Vec<u8>,
    pub(crate) linkname: Vec<u8>,
    pub(crate) size: u64,
    /// The owner execute bit.
    pub(crate) executable: bool,
}

const NAME: usize = 0;
const MODE: usize = 100;
const UID: usize = 108;
const GID: usize = 116;
const SIZE: usize = 124;
const MTIME: usize = 136;
const CHECKSUM: usize = 148;
const TYPE: usize = 156;
const LINK: usize = 157;
const MAGIC: usize = 257;
const DEVMAJOR: usize = 329;
const DEVMINOR: usize = 337;
const PREFIX: usize = 345;

fn write_octal(block: &mut [u8; BLOCK], at: usize, width: usize, value: u64) {
    let digits = format!("{value:0>width$o}", width = width - 1);
    block[at..at + width - 1].copy_from_slice(digits.as_bytes());
}

/// Splits a path across ustar's `prefix` and `name`, or `None` when ustar cannot hold it.
pub(crate) fn split_ustar_name(path: &[u8]) -> Option<(&[u8], &[u8])> {
    if path.len() <= 100 {
        return Some((&[], path));
    }
    path.iter()
        .enumerate()
        .filter(|(_, byte)| **byte == b'/')
        .map(|(i, _)| (&path[..i], &path[i + 1..]))
        .find(|(prefix, name)| name.len() <= 100 && prefix.len() <= 155)
}

fn checksum(block: &[u8; BLOCK]) -> u64 {
    let spaces = 8 * u64::from(b' ');
    let sum = |bytes: &[u8]| bytes.iter().map(|byte| u64::from(*byte)).sum::<u64>();
    sum(&block[..CHECKSUM]) + spaces + sum(&block[CHECKSUM + 8..])
}

pub(crate) fn encode_header(
    (prefix, name): (&[u8], &[u8]),
    kind: u8,
    size: u64,
    executable: bool,
    linkname: &[u8],
) -> [u8; BLOCK] {
    let mut block = [0; BLOCK];
    let mut put = |at: usize, bytes: &[u8]| block[at..at + bytes.len()].copy_from_slice(bytes);
    put(NAME, name);
    put(LINK, linkname);
    put(MAGIC, b"ustar\x0000");
    put(PREFIX, prefix);
    put(TYPE, &[kind]);
    write_octal(&mut block, MODE, 8, if executable { 0o755 } else { 0o644 });
    write_octal(&mut block, UID, 8, 0);
    write_octal(&mut block, GID, 8, 0);
    write_octal(&mut block, SIZE, 12, size);
    write_octal(&mut block, MTIME, 12, 0);
    write_octal(&mut block, DEVMAJOR, 8, 0);
    write_octal(&mut block, DEVMINOR, 8, 0);
    let sum = checksum(&block);
    write_octal(&mut block, CHECKSUM, 7, sum);
    block[CHECKSUM + 7] = b' ';
    block
}

pub(crate) fn is_zero(bytes: &[u8]) -> bool {
    bytes.iter().all(|byte| *byte == 0)
}

/// The zero bytes that fill an entry of `size` to whole blocks.
pub(crate) fn padding(size: u64) -> usize {
    let used = (size % BLOCK as u64) as usize;
    (BLOCK - used) % BLOCK
}

fn read_octal(block: &[u8; BLOCK], at: usize, width: usize, field: &str) -> Result<u64, ArchiveError> {
    let not_octal = || malformed("tar-header-invalid", format!("The {field} field is not octal."));
    let mut digits = &block[at..at + width];
    if digits[0] & 0x80 != 0 {
        return Err(not_octal());
    }
    while let [rest @ .., 0 | b' '] = digits {
        digits = rest;
    }
    while let [b' ', rest @ ..] = digits {
        digits = rest;
    }
    if digits.is_empty() {
        return Err(malformed("tar-header-invalid", format!("The {field} field is empty.")));
    }
    digits.iter().try_fold(0, |value, digit| match digit {
        b'0'..=b'7' => Ok(value * 8 + u64::from(digit - b'0')),
        _ => Err(not_octal()),
    })
}

fn c_string(block: &[u8; BLOCK], at: usize, width: usize) -> &[u8] {
    let field = &block[at..at + width];
    let end = field.iter().position(|byte| *byte == 0).unwrap_or(width);
    &field[..end]
}

/// Reads one header block, refusing what is not a well-formed ustar header.
pub(crate) fn decode_header(block: &[u8; BLOCK]) -> Result<TarHeader, ArchiveError> {
    if &block[MAGIC..MAGIC + 8] != b"ustar\x0000" {
        return Err(malformed("tar-header-invalid", "A header is not ustar."));
    }
    if read_octal(block, CHECKSUM, 8, "checksum")? != checksum(block) {
        return Err(malformed("tar-checksum-invalid", "A header's checksum does not match."));
    }
    let mode = read_octal(block, MODE, 8, "mode")?;
    read_octal(block, UID, 8, "uid")?;
    read_octal(block, GID, 8, "gid")?;
    read_octal(block, MTIME, 12, "mtime")?;
    let size = read_octal(block, SIZE, 12, "size")?;
    let mut path = c_string(block, PREFIX, 155).to_vec();
    if !path.is_empty() {
        path.push(b'/');
    }
    path.extend_from_slice(c_string(block, NAME, 100));
    Ok(TarHeader {
        kind: block[TYPE],
        path,
        linkname: c_string(block, LINK, 100).to_vec(),
        size,
        executable: mode & 0o100 != 0,
    })
}

/// One pax record: `<length> <key>=<value>\n`, the length counting itself.
pub(crate) fn encode_pax_record(out: &mut Vec<u8>, key: &str, value: &[u8]) {
    let body = key.len() + value.len() + 3;
    let mut length = body + 1;
    while length.to_string().len() + body != length {
        length = length.to_string().len() + body;
    }
    out.extend_from_slice(format!("{length} {key}=").as_bytes());
    out.extend_from_slice(value);
    out.push(b'\n');
}

#[derive(Default)]
pub(crate) struct PaxRecords {
    pub(crate) path: Option<Vec<u8>>,
    pub(crate) linkpath: Option<Vec<u8>>,
}

/// The records of a pax block, each key once; `linkpath` is read only with `links`, any other key refuses.
pub(crate) fn decode_pax(data: &[u8], links: bool) -> Result<PaxRecords, ArchiveError> {
    let invalid = |message: &str| malformed("pax-invalid", message);
    let mut records = PaxRecords::default();
    let mut rest = data;
    while !rest.is_empty() {
        let space = rest.iter().position(|byte| *byte == b' ').unwrap_or(rest.len());
        let length = record_length(&rest[..space]).ok_or_else(|| invalid("A pax record has no valid length."))?;
        if length > rest.len() || rest[length - 1] != b'\n' || space + 1 >= length {
            return Err(invalid("A pax record's length is wrong."));
        }
        let record = &rest[space + 1..length - 1];
        let equals = match record.iter().position(|byte| *byte == b'=') {
            None | Some(0) => return Err(invalid("A pax record has no key.")),
            Some(equals) => equals,
        };
        let (key, value) = (&record[..equals], &record[equals + 1..]);
        let held = match key {
            b"path" => &mut records.path,
            b"linkpath" if links => &mut records.linkpath,
            _ => {
                let key = quoted(&String::from_utf8_lossy(key));
                return Err(malformed("pax-key-refused", format!("The pax key {key} is not read.")));
            }
        };
        if held.is_some() {
            let key = quoted(&String::from_utf8_lossy(key));
            return Err(invalid(&format!("The pax key {key} appears twice.")));
        }
        *held = Some(value.to_vec());
        rest = &rest[length..];
    }
    Ok(records)
}

fn record_length(digits: &[u8]) -> Option<usize> {
    match digits {
        [b'1'..=b'9', rest @ ..] if rest.len() <= 5 && rest.iter().all(u8::is_ascii_digit) => {
            std::str::from_utf8(digits).ok()?.parse().ok()
        }
        _ => None,
    }
}
