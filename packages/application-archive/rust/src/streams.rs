//! Gzip over raw deflate, each half a machine that holds one window and no more.

use std::ops::Range;

use flate2::{Compress, Compression, Crc, FlushCompress, Status};
use miniz_oxide::inflate::core::inflate_flags::{
    TINFL_FLAG_HAS_MORE_INPUT, TINFL_FLAG_IGNORE_ADLER32, TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF,
};
use miniz_oxide::inflate::core::{decompress, DecompressorOxide, TINFL_LZ_DICT_SIZE};
use miniz_oxide::inflate::TINFLStatus;

use crate::errors::{malformed, ArchiveError};

/// Bytes inflated or deflated at once: the window deflate reaches back over.
pub(crate) const CHUNK: usize = TINFL_LZ_DICT_SIZE;

fn invalid() -> ArchiveError {
    malformed("gzip-invalid", "The archive is not valid gzip.")
}

const FLAG_HEADER_CRC: u8 = 2;
const FLAG_EXTRA: u8 = 4;
const FLAG_NAME: u8 = 8;
const FLAG_COMMENT: u8 = 16;
const FLAGS_RESERVED: u8 = 0xe0;

enum Phase {
    /// The ten fixed bytes, `at` of them read.
    Fixed { at: usize },
    ExtraLength { at: usize, length: usize },
    Extra { left: usize },
    /// A zero-terminated text.
    Name,
    Comment,
    HeaderCrc { at: usize, crc: u16 },
    Body,
    Trailer { at: usize, bytes: [u8; 8] },
    End,
}

/// Raw deflate into a window of its own. The window is written straight through once before it is
/// used as a ring, so a back-reference from before the first byte is refused as zlib refuses it;
/// inflating into the ring from the start reads it as zeros.
struct Inflater {
    decompressor: Box<DecompressorOxide>,
    window: Box<[u8]>,
    /// Where the next byte is written.
    at: usize,
    wrapped: bool,
    total_out: u64,
}

impl Inflater {
    fn new() -> Self {
        Self {
            decompressor: Box::default(),
            window: vec![0; CHUNK].into_boxed_slice(),
            at: 0,
            wrapped: false,
            total_out: 0,
        }
    }

    /// Takes from `input` up to the window's end: what was inflated, and whether the stream ended.
    fn inflate(&mut self, input: &mut &[u8]) -> Result<(Range<usize>, bool), ArchiveError> {
        if self.at == CHUNK {
            self.at = 0;
            self.wrapped = true;
        }
        let straight = if self.wrapped { 0 } else { TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF };
        let flags = TINFL_FLAG_IGNORE_ADLER32 | TINFL_FLAG_HAS_MORE_INPUT | straight;
        let (status, consumed, produced) =
            decompress(&mut self.decompressor, input, &mut self.window, self.at, flags);
        *input = &input[consumed..];
        let inflated = self.at..self.at + produced;
        self.at += produced;
        self.total_out += produced as u64;
        match status {
            TINFLStatus::Done => Ok((inflated, true)),
            TINFLStatus::NeedsMoreInput | TINFLStatus::HasMoreOutput => Ok((inflated, false)),
            _ => Err(invalid()),
        }
    }
}

/// One gzip member, read as its bytes arrive.
pub struct Gunzip {
    phase: Phase,
    flags: u8,
    header_crc: Crc,
    body_crc: Crc,
    inflater: Inflater,
}

impl Gunzip {
    #[allow(clippy::new_without_default)]
    pub fn new() -> Self {
        Self {
            phase: Phase::Fixed { at: 0 },
            flags: 0,
            header_crc: Crc::new(),
            body_crc: Crc::new(),
            inflater: Inflater::new(),
        }
    }

    pub fn finished(&self) -> bool {
        matches!(self.phase, Phase::End)
    }

    /// The bytes a range [`read`](Self::read) answered stands for, until the next read.
    pub fn inflated(&self, range: Range<usize>) -> &[u8] {
        &self.inflater.window[range]
    }

    /// Takes from `input` and inflates; nothing once `input` is spent and nothing is held back.
    pub fn read(&mut self, input: &mut &[u8]) -> Result<Range<usize>, ArchiveError> {
        loop {
            match &mut self.phase {
                Phase::Body => {
                    let offered = input.len();
                    let (range, ended) = self.inflater.inflate(input)?;
                    self.body_crc.update(&self.inflater.window[range.clone()]);
                    if ended {
                        self.phase = Phase::Trailer { at: 0, bytes: [0; 8] };
                    }
                    if !range.is_empty() {
                        return Ok(range);
                    }
                    // Nothing came of it: the input is spent, or the window was full to its end.
                    if !ended && input.len() == offered && self.inflater.at < CHUNK {
                        return if input.is_empty() { Ok(0..0) } else { Err(invalid()) };
                    }
                }
                Phase::End if !input.is_empty() => return Err(invalid()),
                _ => {
                    let Some((byte, rest)) = input.split_first() else { return Ok(0..0) };
                    *input = rest;
                    self.framing(*byte)?;
                }
            }
        }
    }

    /// One byte of the member's header or trailer.
    fn framing(&mut self, byte: u8) -> Result<(), ArchiveError> {
        if !matches!(self.phase, Phase::HeaderCrc { .. } | Phase::Trailer { .. }) {
            self.header_crc.update(&[byte]);
        }
        match &mut self.phase {
            Phase::Fixed { at } => {
                let expected = match *at {
                    0 => Some(0x1f),
                    1 => Some(0x8b),
                    2 => Some(8),
                    _ => None,
                };
                if expected.is_some_and(|expected| expected != byte) {
                    return Err(invalid());
                }
                if *at == 3 {
                    if byte & FLAGS_RESERVED != 0 {
                        return Err(invalid());
                    }
                    self.flags = byte;
                }
                *at += 1;
                if *at == 10 {
                    self.phase = Phase::ExtraLength { at: 0, length: 0 };
                    self.skip_absent();
                }
            }
            Phase::ExtraLength { at, length } => {
                *length |= usize::from(byte) << (8 * *at);
                *at += 1;
                if *at == 2 {
                    self.phase = Phase::Extra { left: *length };
                    self.skip_absent();
                }
            }
            Phase::Extra { left } => {
                *left -= 1;
                self.skip_absent();
            }
            Phase::Name if byte == 0 => {
                self.phase = Phase::Comment;
                self.skip_absent();
            }
            Phase::Comment if byte == 0 => {
                self.phase = Phase::HeaderCrc { at: 0, crc: 0 };
                self.skip_absent();
            }
            Phase::Name | Phase::Comment => {}
            Phase::HeaderCrc { at, crc } => {
                *crc |= u16::from(byte) << (8 * *at);
                *at += 1;
                if *at == 2 {
                    if *crc != self.header_crc.sum() as u16 {
                        return Err(invalid());
                    }
                    self.phase = Phase::Body;
                }
            }
            Phase::Trailer { at, bytes } => {
                bytes[*at] = byte;
                *at += 1;
                if *at == 8 {
                    let [a, b, c, d, e, f, g, h] = *bytes;
                    let crc = u32::from_le_bytes([a, b, c, d]);
                    let size = u32::from_le_bytes([e, f, g, h]);
                    if crc != self.body_crc.sum() || size != self.inflater.total_out as u32 {
                        return Err(invalid());
                    }
                    self.phase = Phase::End;
                }
            }
            Phase::Body | Phase::End => {}
        }
        Ok(())
    }

    /// Passes over the optional header fields the flags do not announce.
    fn skip_absent(&mut self) {
        loop {
            self.phase = match self.phase {
                Phase::ExtraLength { at: 0, .. } if self.flags & FLAG_EXTRA == 0 => Phase::Name,
                Phase::Extra { left: 0 } => Phase::Name,
                Phase::Name if self.flags & FLAG_NAME == 0 => Phase::Comment,
                Phase::Comment if self.flags & FLAG_COMMENT == 0 => Phase::HeaderCrc { at: 0, crc: 0 },
                Phase::HeaderCrc { at: 0, .. } if self.flags & FLAG_HEADER_CRC == 0 => Phase::Body,
                _ => return,
            };
        }
    }
}

/// One gzip member, written as its content arrives.
pub struct Gzip {
    deflater: Compress,
    crc: Crc,
    buffer: Box<[u8]>,
    started: bool,
}

impl Gzip {
    #[allow(clippy::new_without_default)]
    pub fn new() -> Self {
        Self {
            deflater: Compress::new(Compression::default(), false),
            crc: Crc::new(),
            buffer: vec![0; CHUNK].into_boxed_slice(),
            started: false,
        }
    }

    pub fn write(&mut self, data: &[u8], out: &mut Vec<u8>) {
        self.crc.update(data);
        self.deflate(data, FlushCompress::None, out);
    }

    /// Has everything written so far come out, so that what follows is compressed after it.
    pub fn flush(&mut self, out: &mut Vec<u8>) {
        self.deflate(&[], FlushCompress::Sync, out);
    }

    pub fn finish(&mut self, out: &mut Vec<u8>) {
        self.deflate(&[], FlushCompress::Finish, out);
        out.extend_from_slice(&self.crc.sum().to_le_bytes());
        out.extend_from_slice(&(self.deflater.total_in() as u32).to_le_bytes());
    }

    fn deflate(&mut self, mut data: &[u8], flush: FlushCompress, out: &mut Vec<u8>) {
        if !self.started {
            out.extend_from_slice(&[0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff]);
            self.started = true;
        }
        loop {
            let (consumed, produced) = (self.deflater.total_in(), self.deflater.total_out());
            let status = self
                .deflater
                .compress(data, &mut self.buffer, flush)
                .expect("a deflater given no dictionary reports no error");
            let consumed = (self.deflater.total_in() - consumed) as usize;
            let produced = (self.deflater.total_out() - produced) as usize;
            data = &data[consumed..];
            out.extend_from_slice(&self.buffer[..produced]);
            let finished = match flush {
                FlushCompress::Finish => status == Status::StreamEnd,
                _ => data.is_empty() && produced < self.buffer.len(),
            };
            if finished {
                return;
            }
        }
    }
}
