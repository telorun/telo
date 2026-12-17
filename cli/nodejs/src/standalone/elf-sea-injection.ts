/**
 * The standalone build's ELF handling: injecting the single-executable blob into a Node runtime
 * without rewriting the image, and holding the result to the runtime it came from (64-bit
 * little-endian ELF only: every Linux target Telo builds).
 *
 * A native add-on binds to the symbols its host executable exports through the executable's
 * `DT_GNU_HASH` table, so a binary whose table or names are damaged runs and fails every add-on it
 * loads. `postject` rewrites the ELF to make room for its note, and on a position-independent
 * runtime whose program headers sit at the start of the file (the source-built musl one on arm64)
 * it shifts the whole image and damages those tables. {@link injectSeaBlob} adds the note at the
 * end of the last writable segment instead: no address, relocation or symbol changes.
 *
 * Written as erasable TypeScript with no relative imports: `build-standalone.mjs` runs it directly.
 */

const PT_LOAD = 1;
const PT_DYNAMIC = 2;
const PT_NOTE = 4;
const PF_W = 2;
const SHF_ALLOC = 2;
const SHT_NOTE = 7;
const SHT_NOBITS = 8;
const SHT_DYNSYM = 11;
const SHN_LORESERVE = 0xff00;
const DT_NULL = 0;
const DT_STRTAB = 5;
const DT_SYMTAB = 6;
const DT_GNU_HASH = 0x6ffffef5;
const SYMBOL_SIZE = 24;
const SECTION_HEADER_SIZE = 64;
const STV_HIDDEN = 2;
const NOTE_NAME = "NODE_SEA_BLOB";

interface ProgramHeader {
  index: number;
  type: number;
  flags: number;
  offset: number;
  vaddr: number;
  filesz: number;
  memsz: number;
  align: number;
}

interface SectionHeader {
  index: number;
  type: number;
  flags: number;
  offset: number;
  size: number;
  align: number;
}

interface Elf {
  bytes: Buffer;
  programHeaders: ProgramHeader[];
  sections: SectionHeader[];
  /** Offsets of the tables the dynamic section names; absent without a dynamic symbol table. */
  dynamic?: { hash: number; symtab: number; strtab: number; symbols: number };
}

interface GnuHashCoverage {
  /** Defined, non-hidden global and weak symbols: what a library may bind to. */
  exported: number;
  unreachable: number;
  /** The first few unreachable names, for a message. */
  examples: string[];
}

/** What a refusal declares, so a caller and a test can tell one from another by more than its text. */
type ElfInjectionRefusal =
  | "elf-class-unsupported"
  | "not-elf"
  | "already-injected"
  | "no-note-segment"
  | "no-4-aligned-note-segment"
  | "last-segment-not-writable"
  | "layout-unsupported"
  | "fuse-missing"
  | "fuse-repeated"
  | "fuse-malformed"
  | "fuse-already-set"
  | "note-not-found";

const refusal = (code: ElfInjectionRefusal, message: string) => Object.assign(new Error(message), { code });

const u64 = (bytes: Buffer, at: number) => Number(bytes.readBigUInt64LE(at));
const alignUp = (value: number, to: number) => Math.ceil(value / to) * to;

/** `null` for a file that is not ELF. */
function parseElf(bytes: Buffer): Elf | null {
  if (bytes.length < 64 || bytes.readUInt32BE(0) !== 0x7f454c46) return null;
  if (bytes[4] !== 2 || bytes[5] !== 1) throw refusal("elf-class-unsupported", "only 64-bit little-endian ELF files are read");
  const phoff = u64(bytes, 0x20);
  const shoff = u64(bytes, 0x28);
  const phentsize = bytes.readUInt16LE(0x36);
  const phnum = bytes.readUInt16LE(0x38);
  const shentsize = bytes.readUInt16LE(0x3a);
  const shnum = bytes.readUInt16LE(0x3c);

  const programHeaders: ProgramHeader[] = [];
  for (let index = 0; index < phnum; index++) {
    const at = phoff + index * phentsize;
    programHeaders.push({
      index,
      type: bytes.readUInt32LE(at),
      flags: bytes.readUInt32LE(at + 4),
      offset: u64(bytes, at + 8),
      vaddr: u64(bytes, at + 16),
      filesz: u64(bytes, at + 32),
      memsz: u64(bytes, at + 40),
      align: u64(bytes, at + 48),
    });
  }
  const sections: SectionHeader[] = [];
  for (let index = 0; index < shnum; index++) {
    const at = shoff + index * shentsize;
    sections.push({
      index,
      type: bytes.readUInt32LE(at + 4),
      flags: u64(bytes, at + 8),
      offset: u64(bytes, at + 24),
      size: u64(bytes, at + 32),
      align: u64(bytes, at + 48),
    });
  }
  const elf: Elf = { bytes, programHeaders, sections };

  const dynamic = programHeaders.find((p) => p.type === PT_DYNAMIC);
  if (!dynamic) return elf;
  const tags = new Map<number, number>();
  for (let at = dynamic.offset; at + 16 <= dynamic.offset + dynamic.filesz; at += 16) {
    const tag = Number(bytes.readBigInt64LE(at));
    if (tag === DT_NULL) break;
    if (!tags.has(tag)) tags.set(tag, u64(bytes, at + 8));
  }
  const [hash, symtab, strtab] = [DT_GNU_HASH, DT_SYMTAB, DT_STRTAB].map((tag) => tags.get(tag));
  const dynsym = sections.find((s) => s.type === SHT_DYNSYM);
  if (hash === undefined || symtab === undefined || strtab === undefined || !dynsym) return elf;
  const offsetOf = (vaddr: number) => {
    const load = programHeaders.find((p) => p.type === PT_LOAD && vaddr >= p.vaddr && vaddr < p.vaddr + p.filesz);
    if (!load) throw new Error(`virtual address 0x${vaddr.toString(16)} is in no loaded segment`);
    return load.offset + (vaddr - load.vaddr);
  };
  elf.dynamic = { hash: offsetOf(hash), symtab: offsetOf(symtab), strtab: offsetOf(strtab), symbols: dynsym.size / SYMBOL_SIZE };
  return elf;
}

/** The GNU symbol hash (DJB, 32 bit). */
function gnuHash(name: Uint8Array): number {
  let h = 5381;
  for (const c of name) h = ((h << 5) + h + c) >>> 0;
  return h;
}

function nameAt(elf: Elf, index: number): Buffer {
  const { bytes, dynamic } = elf;
  const start = dynamic!.strtab + bytes.readUInt32LE(dynamic!.symtab + index * SYMBOL_SIZE);
  return bytes.subarray(start, bytes.indexOf(0, start));
}

/** The lookup a loader makes: the bloom filter, then the bucket's chain. */
function resolves(elf: Elf, name: Buffer): boolean {
  const { bytes } = elf;
  const hash = elf.dynamic!.hash;
  const buckets = bytes.readUInt32LE(hash);
  const symoffset = bytes.readUInt32LE(hash + 4);
  const bloomWords = bytes.readUInt32LE(hash + 8);
  const shift = bytes.readUInt32LE(hash + 12);
  const bloom = hash + 16;
  const bucketsAt = bloom + 8 * bloomWords;
  const chains = bucketsAt + 4 * buckets;

  const h = gnuHash(name);
  const word = bytes.readBigUInt64LE(bloom + 8 * ((h >>> 6) % bloomWords));
  const mask = (1n << BigInt(h % 64)) | (1n << BigInt((h >>> shift) % 64));
  if ((word & mask) !== mask) return false;
  let index = bytes.readUInt32LE(bucketsAt + 4 * (h % buckets));
  if (index < symoffset) return false;
  for (;;) {
    const chain = bytes.readUInt32LE(chains + 4 * (index - symoffset));
    if ((chain | 1) === (h | 1) && nameAt(elf, index).equals(name)) return true;
    if (chain & 1) return false;
    index++;
  }
}

/** Every exported symbol looked up as a loader would; `null` without a dynamic symbol table. */
function gnuHashCoverage(elf: Elf): GnuHashCoverage | null {
  if (!elf.dynamic) return null;
  const { bytes, dynamic } = elf;
  const coverage: GnuHashCoverage = { exported: 0, unreachable: 0, examples: [] };
  for (let i = 1; i < dynamic.symbols; i++) {
    const at = dynamic.symtab + i * SYMBOL_SIZE;
    const bind = bytes[at + 4]! >> 4;
    if ((bind !== 1 && bind !== 2) || bytes.readUInt16LE(at + 6) === 0 || (bytes[at + 5]! & 3) === STV_HIDDEN) continue;
    coverage.exported++;
    const name = nameAt(elf, i);
    if (resolves(elf, name)) continue;
    coverage.unreachable++;
    if (coverage.examples.length < 3) coverage.examples.push(name.toString("latin1"));
  }
  return coverage;
}

/** What `postject` writes for a resource: an ELF note named for it, type 0. */
function noteBytes(name: string, data: Buffer): Buffer {
  const nameBytes = Buffer.from(`${name}\0`);
  const nameSize = alignUp(nameBytes.length, 4);
  const note = Buffer.alloc(12 + nameSize + alignUp(data.length, 4));
  note.writeUInt32LE(nameBytes.length, 0);
  note.writeUInt32LE(data.length, 4);
  nameBytes.copy(note, 12);
  data.copy(note, 12 + nameSize);
  return note;
}

/** The note a loader finds through `PT_NOTE`, walking as Node's `postject_find_resource` does. */
function findNote(bytes: Buffer, name: string): Buffer | undefined {
  const elf = parseElf(bytes);
  if (!elf) return undefined;
  for (const segment of elf.programHeaders.filter((p) => p.type === PT_NOTE)) {
    const load = elf.programHeaders.find((p) => p.type === PT_LOAD && segment.vaddr >= p.vaddr && segment.vaddr < p.vaddr + p.filesz);
    if (!load) continue;
    let at = load.offset + (segment.vaddr - load.vaddr);
    const end = at + segment.memsz;
    while (at + 12 <= end) {
      const nameSize = bytes.readUInt32LE(at);
      const dataSize = bytes.readUInt32LE(at + 4);
      const dataAt = at + 12 + alignUp(nameSize, 4);
      if (nameSize !== 0 && dataSize !== 0 && bytes.subarray(at + 12, at + 12 + nameSize - 1).toString() === name) {
        return bytes.subarray(dataAt, dataAt + dataSize);
      }
      at = dataAt + alignUp(dataSize, 4);
    }
  }
  return undefined;
}

/**
 * The runtime with a note carrying `data` appended to its last writable segment. The segment's
 * zero-filled tail (its `.bss`) becomes file-backed zeros, the new note follows it together with a
 * copy of the notes the runtime already had, `PT_NOTE` points at both and a section header names
 * them (so `strip` keeps them). What follows the segment in the file — symbol names, section
 * headers — moves down by a multiple of 8; nothing loaded moves.
 */
function injectElfNote(original: Buffer, data: Buffer): Buffer {
  const elf = parseElf(original);
  if (!elf) throw refusal("not-elf", "not an ELF file");
  const unsupported = (why: string) => refusal("layout-unsupported", `the runtime's layout is not one the injection handles: ${why}`);
  const notes = elf.programHeaders.filter((p) => p.type === PT_NOTE);
  if (notes.length === 0) throw refusal("no-note-segment", "the runtime has no PT_NOTE segment to carry the note");
  // Node's reader rounds a note's name and data to 4 bytes, so only a 4-aligned segment can hold a note both it and other tools read.
  const note = notes.find((p) => p.align <= 4);
  if (!note) throw refusal("no-4-aligned-note-segment", "no PT_NOTE segment of the runtime is 4-byte aligned, the only layout Node's note reader walks");
  const noteAlign = 4;
  const loads = elf.programHeaders.filter((p) => p.type === PT_LOAD);
  const last = loads.reduce((a, b) => (b.vaddr + b.memsz > a.vaddr + a.memsz ? b : a));
  if (!(last.flags & PF_W)) throw refusal("last-segment-not-writable", "the runtime's last loaded segment is not writable");

  const fileEnd = last.offset + last.filesz;
  const phoff = u64(original, 0x20);
  const shoff = u64(original, 0x28);
  const phentsize = original.readUInt16LE(0x36);
  const phnum = original.readUInt16LE(0x38);
  const shnum = original.readUInt16LE(0x3c);
  if (loads.some((l) => l !== last && l.offset + l.filesz > last.offset)) throw unsupported("a loaded segment follows the last in the file");
  if (elf.sections.some((s) => s.flags & SHF_ALLOC && s.type !== SHT_NOBITS && s.offset + s.size > fileEnd)) {
    throw unsupported("loaded section data follows the last segment in the file");
  }
  if (phoff + phnum * phentsize > fileEnd) throw unsupported("the program headers are not in the loaded image");
  if (shnum === 0 || shnum + 1 >= SHN_LORESERVE || shoff < fileEnd || shoff + shnum * SECTION_HEADER_SIZE !== original.length) {
    throw unsupported("the section header table is not the last thing in the file");
  }
  if (original.readUInt16LE(0x3a) !== SECTION_HEADER_SIZE) throw unsupported("unexpected section header size");

  const regionVaddr = alignUp(last.vaddr + last.memsz, 8);
  const zeros = regionVaddr - (last.vaddr + last.filesz);
  const existing = original.subarray(note.offset, note.offset + note.filesz);
  const notesBytes = Buffer.concat([existing, Buffer.alloc(alignUp(existing.length, noteAlign) - existing.length), noteBytes(NOTE_NAME, data)]);
  const moved = elf.sections.filter((s) => !(s.flags & SHF_ALLOC) && s.offset >= fileEnd);
  const shift = Math.max(8, ...moved.map((s) => s.align));
  const delta = alignUp(zeros + notesBytes.length, shift);
  const padding = Buffer.alloc(delta - zeros - notesBytes.length);

  const section = Buffer.alloc(SECTION_HEADER_SIZE);
  section.writeUInt32LE(SHT_NOTE, 4);
  section.writeBigUInt64LE(BigInt(SHF_ALLOC), 8);
  section.writeBigUInt64LE(BigInt(regionVaddr), 16);
  section.writeBigUInt64LE(BigInt(last.offset + (regionVaddr - last.vaddr)), 24);
  section.writeBigUInt64LE(BigInt(notesBytes.length), 32);
  section.writeBigUInt64LE(BigInt(noteAlign), 48);

  const out = Buffer.concat([original.subarray(0, fileEnd), Buffer.alloc(zeros), notesBytes, padding, original.subarray(fileEnd), section]);
  const setU64 = (at: number, value: number) => out.writeBigUInt64LE(BigInt(value), at);

  setU64(0x28, shoff + delta);
  out.writeUInt16LE(shnum + 1, 0x3c);
  for (const s of moved) setU64(shoff + delta + s.index * SECTION_HEADER_SIZE + 24, s.offset + delta);
  const header = (p: ProgramHeader) => phoff + p.index * phentsize;
  const size = regionVaddr + notesBytes.length + padding.length - last.vaddr;
  setU64(header(last) + 32, size);
  setU64(header(last) + 40, size);
  setU64(header(note) + 8, last.offset + (regionVaddr - last.vaddr));
  setU64(header(note) + 16, regionVaddr);
  setU64(header(note) + 24, regionVaddr);
  setU64(header(note) + 32, notesBytes.length);
  setU64(header(note) + 40, notesBytes.length);
  setU64(header(note) + 48, noteAlign);
  return out;
}

/** `postject`'s fuse: the byte after `<fuse>:` goes from 0 to 1, in place; the fuse occurs once. */
function flipSentinelFuse(bytes: Buffer, fuse: string): void {
  const first = bytes.indexOf(fuse);
  if (first === -1) throw refusal("fuse-missing", `could not find the sentinel ${fuse} in the binary`);
  if (first !== bytes.lastIndexOf(fuse)) throw refusal("fuse-repeated", `multiple occurrences of the sentinel ${fuse} in the binary`);
  if (bytes[first + fuse.length] !== 0x3a) throw refusal("fuse-malformed", `the sentinel ${fuse} is not followed by ':'`);
  const value = first + fuse.length + 1;
  if (bytes[value] === 0x31) throw refusal("fuse-already-set", `the sentinel ${fuse} is already set: the runtime may already carry a blob`);
  if (bytes[value] !== 0x30) throw refusal("fuse-malformed", `the sentinel ${fuse} holds '${String.fromCharCode(bytes[value]!)}', not 0 or 1`);
  bytes[value] = 0x31;
}

/**
 * The single-executable blob injected into a runtime, with the fuse set: what `postject` makes,
 * without moving the image. Throws for a layout it cannot extend that way, for a runtime that
 * already carries a blob, and when the note is not what a loader would find.
 */
export function injectSeaBlob(runtime: Buffer, blob: Buffer, fuse: string): Buffer {
  if (findNote(runtime, NOTE_NAME)) throw refusal("already-injected", `the runtime already carries a ${NOTE_NAME} note`);
  const out = injectElfNote(runtime, blob);
  flipSentinelFuse(out, fuse);
  if (!findNote(out, NOTE_NAME)?.equals(blob)) throw refusal("note-not-found", `the ${NOTE_NAME} note is not found through PT_NOTE after the injection`);
  return out;
}

/**
 * What an injection broke in the runtime it started from, as a message: a dynamic symbol name that
 * changed, or an exported symbol the loader's hash lookup no longer finds that it found before.
 * `undefined` when nothing is wrong or the runtime has no dynamic hash table.
 */
export function elfInjectionDamage(runtime: Buffer, injected: Buffer): string | undefined {
  const before = parseElf(runtime);
  const after = parseElf(injected);
  if (!before?.dynamic) return undefined;
  if (!after?.dynamic) return "the dynamic symbol or hash table is no longer found";
  if (before.dynamic.symbols !== after.dynamic.symbols) {
    return `the dynamic symbol table went from ${before.dynamic.symbols} to ${after.dynamic.symbols} symbols`;
  }
  for (let i = 0; i < before.dynamic.symbols; i++) {
    const was = nameAt(before, i);
    const now = nameAt(after, i);
    if (!was.equals(now)) return `dynamic symbol ${i} was named ${was.toString("latin1")} and is now named ${now.toString("latin1")}`;
  }
  const missed = gnuHashCoverage(after)!;
  if (missed.unreachable > gnuHashCoverage(before)!.unreachable) {
    return `${missed.unreachable} of ${missed.exported} exported symbols cannot be found through the dynamic hash table, for example ${missed.examples.join(", ")}`;
  }
  return undefined;
}
