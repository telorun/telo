import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { elfInjectionDamage, injectSeaBlob } from "../src/standalone/elf-sea-injection.js";

/**
 * A small ELF64 executable written here from the format's own rules, and a reader of it, so the
 * module is judged against the format and not against itself: a read-execute segment holding a
 * build-id note, `.gnu.hash`, `.dynsym` and `.dynstr`; a writable segment with `.dynamic`, `.data`
 * (carrying a fuse string) and a `.bss`; then the section names and the section header table,
 * which no segment loads.
 */
const PAGE = 0x1000;
const BUCKETS = 7;
const BLOOM_WORDS = 2;
const SHIFT = 6;
const FUSE = "NODE_SEA_FUSE_0123456789abcdef0123456789abcdef";
const BSS = 0x100;

const alignUp = (value: number, to: number) => Math.ceil(value / to) * to;

function hash(name: string): number {
  let h = 5381;
  for (const c of Buffer.from(name)) h = (Math.imul(h, 33) + c) >>> 0;
  return h;
}

interface Options {
  exported: string[];
  imports?: string[];
  emptyHash?: boolean;
  lastWritable?: boolean;
  withNote?: boolean;
  noteAlign?: number;
  fuse?: "once" | "none" | "twice" | "set" | "other";
}

function buildElf(options: Options): { elf: Buffer; names: string[] } {
  const imports = options.imports ?? ["puts", "malloc"];
  // The linker keeps the hashed symbols ordered by bucket.
  const exported = [...options.exported].sort((a, b) => (hash(a) % BUCKETS) - (hash(b) % BUCKETS));
  const names = ["", ...imports, ...exported];
  const symoffset = 1 + imports.length;

  const strtab = Buffer.concat(names.map((n) => Buffer.from(`${n}\0`)));
  const nameOffsets: number[] = [];
  let at = 0;
  for (const n of names) {
    nameOffsets.push(n === "" ? 0 : at);
    at += Buffer.byteLength(n) + 1;
  }
  const dynsym = Buffer.alloc(24 * names.length);
  names.forEach((_, i) => {
    if (i === 0) return;
    const defined = i >= symoffset;
    dynsym.writeUInt32LE(nameOffsets[i]!, i * 24);
    dynsym[i * 24 + 4] = (1 << 4) | 2;
    dynsym.writeUInt16LE(defined ? 1 : 0, i * 24 + 6);
    dynsym.writeBigUInt64LE(defined ? BigInt(0x100 + i) : 0n, i * 24 + 8);
  });

  const hashed = exported.map(hash);
  const table = Buffer.alloc(16 + 8 * BLOOM_WORDS + 4 * BUCKETS + 4 * hashed.length);
  table.writeUInt32LE(BUCKETS, 0);
  table.writeUInt32LE(symoffset, 4);
  table.writeUInt32LE(BLOOM_WORDS, 8);
  table.writeUInt32LE(SHIFT, 12);
  if (!options.emptyHash) {
    const bloom = 16;
    const buckets = bloom + 8 * BLOOM_WORDS;
    const chains = buckets + 4 * BUCKETS;
    hashed.forEach((h, n) => {
      const word = bloom + 8 * ((h >>> 6) % BLOOM_WORDS);
      const bits = (1n << BigInt(h % 64)) | (1n << BigInt((h >>> SHIFT) % 64));
      table.writeBigUInt64LE(table.readBigUInt64LE(word) | bits, word);
      if (n === 0 || hashed[n - 1]! % BUCKETS !== h % BUCKETS) table.writeUInt32LE(symoffset + n, buckets + 4 * (h % BUCKETS));
      const last = n === hashed.length - 1 || hashed[n + 1]! % BUCKETS !== h % BUCKETS;
      table.writeUInt32LE(((h & ~1) | (last ? 1 : 0)) >>> 0, chains + 4 * n);
    });
  }

  const noteAlign = options.noteAlign ?? 4;
  const note = Buffer.alloc(24);
  note.writeUInt32LE(4, 0);
  note.writeUInt32LE(8, 4);
  note.writeUInt32LE(3, 8);
  note.write("GNU\0", 12);
  note.write("buildid!", 16, "latin1");

  const phnum = options.withNote === false ? 4 : 5;
  const noteAt = alignUp(64 + 56 * phnum, 8);
  const hashAt = noteAt + 24;
  const symtabAt = alignUp(hashAt + table.length, 8);
  const strtabAt = symtabAt + dynsym.length;
  const textEnd = strtabAt + strtab.length;
  const dataAt = alignUp(textEnd, PAGE);
  const dynamic = Buffer.alloc(64);
  [[0x6ffffef5, hashAt], [6, symtabAt], [5, strtabAt], [0, 0]].forEach(([tag, value], i) => {
    dynamic.writeBigInt64LE(BigInt(tag!), i * 16);
    dynamic.writeBigUInt64LE(BigInt(value!), i * 16 + 8);
  });
  const fuse = { once: `${FUSE}:0`, none: "", twice: `${FUSE}:0${FUSE}:0`, set: `${FUSE}:1`, other: `${FUSE}:7` }[options.fuse ?? "once"];
  const dataBytes = Buffer.concat([dynamic, Buffer.from(`initialised data${fuse}`)]);
  const shstrtab = Buffer.from("\0.shstrtab\0");
  const shstrtabAt = dataAt + dataBytes.length;
  const shoff = alignUp(shstrtabAt + shstrtab.length, 8);
  const sections = [
    { type: 0, flags: 0, addr: 0, offset: 0, size: 0 },
    { type: 7, flags: 2, addr: noteAt, offset: noteAt, size: 24 },
    { type: 0x6ffffff6, flags: 2, addr: hashAt, offset: hashAt, size: table.length },
    { type: 11, flags: 2, addr: symtabAt, offset: symtabAt, size: dynsym.length },
    { type: 3, flags: 2, addr: strtabAt, offset: strtabAt, size: strtab.length },
    { type: 6, flags: 3, addr: dataAt, offset: dataAt, size: 64 },
    { type: 1, flags: 3, addr: dataAt + 64, offset: dataAt + 64, size: dataBytes.length - 64 },
    { type: 8, flags: 3, addr: dataAt + dataBytes.length, offset: dataAt + dataBytes.length, size: BSS },
    { type: 3, flags: 0, addr: 0, offset: shstrtabAt, size: shstrtab.length },
  ];

  const file = Buffer.alloc(shoff + 64 * sections.length);
  file.writeUInt32BE(0x7f454c46, 0);
  file[4] = 2;
  file[5] = 1;
  file[6] = 1;
  file.writeUInt16LE(3, 0x10);
  file.writeUInt16LE(0xb7, 0x12);
  file.writeBigUInt64LE(64n, 0x20);
  file.writeBigUInt64LE(BigInt(shoff), 0x28);
  file.writeUInt16LE(64, 0x34);
  file.writeUInt16LE(56, 0x36);
  file.writeUInt16LE(phnum, 0x38);
  file.writeUInt16LE(64, 0x3a);
  file.writeUInt16LE(sections.length, 0x3c);
  file.writeUInt16LE(sections.length - 1, 0x3e);

  const phdrs = [
    [1, 5, 0, 0, textEnd, textEnd, PAGE],
    [1, options.lastWritable === false ? 4 : 6, dataAt, dataAt, dataBytes.length, dataBytes.length + BSS, PAGE],
    [2, 6, dataAt, dataAt, 64, 64, 8],
    ...(options.withNote === false ? [] : [[4, 4, noteAt, noteAt, 24, 24, noteAlign]]),
    [0x6474e551, 6, 0, 0, 0, 0, 16],
  ];
  phdrs.forEach(([type, flags, offset, vaddr, filesz, memsz, align], i) => {
    const p = 64 + 56 * i;
    file.writeUInt32LE(type!, p);
    file.writeUInt32LE(flags!, p + 4);
    file.writeBigUInt64LE(BigInt(offset!), p + 8);
    file.writeBigUInt64LE(BigInt(vaddr!), p + 16);
    file.writeBigUInt64LE(BigInt(vaddr!), p + 24);
    file.writeBigUInt64LE(BigInt(filesz!), p + 32);
    file.writeBigUInt64LE(BigInt(memsz!), p + 40);
    file.writeBigUInt64LE(BigInt(align!), p + 48);
  });
  note.copy(file, noteAt);
  table.copy(file, hashAt);
  dynsym.copy(file, symtabAt);
  strtab.copy(file, strtabAt);
  dataBytes.copy(file, dataAt);
  shstrtab.copy(file, shstrtabAt);
  sections.forEach((s, i) => {
    const p = shoff + 64 * i;
    file.writeUInt32LE(s.type, p + 4);
    file.writeBigUInt64LE(BigInt(s.flags), p + 8);
    file.writeBigUInt64LE(BigInt(s.addr), p + 16);
    file.writeBigUInt64LE(BigInt(s.offset), p + 24);
    file.writeBigUInt64LE(BigInt(s.size), p + 32);
  });
  return { elf: file, names };
}

/** The headers of an ELF file, read here. */
function layout(file: Buffer) {
  const phoff = Number(file.readBigUInt64LE(0x20));
  const shoff = Number(file.readBigUInt64LE(0x28));
  const phdrs = Array.from({ length: file.readUInt16LE(0x38) }, (_, i) => {
    const p = phoff + 56 * i;
    const field = (at: number) => Number(file.readBigUInt64LE(p + at));
    return { type: file.readUInt32LE(p), flags: file.readUInt32LE(p + 4), offset: field(8), vaddr: field(16), filesz: field(32), memsz: field(40), align: field(48) };
  });
  const shdrs = Array.from({ length: file.readUInt16LE(0x3c) }, (_, i) => {
    const s = shoff + 64 * i;
    const field = (at: number) => Number(file.readBigUInt64LE(s + at));
    return { type: file.readUInt32LE(s + 4), flags: field(8), addr: field(16), offset: field(24), size: field(32), align: field(48) };
  });
  return { phdrs, shdrs, shoff };
}

/** How the runtime finds the blob: through each PT_NOTE, walking notes as `postject_find_resource` does. */
function loaderFindNote(file: Buffer, name: string): Buffer | undefined {
  const { phdrs } = layout(file);
  for (const segment of phdrs.filter((p) => p.type === 4)) {
    const load = phdrs.find((p) => p.type === 1 && segment.vaddr >= p.vaddr && segment.vaddr < p.vaddr + p.filesz)!;
    let at = load.offset + segment.vaddr - load.vaddr;
    const end = at + segment.memsz;
    while (at + 12 <= end) {
      const [nameSize, dataSize] = [file.readUInt32LE(at), file.readUInt32LE(at + 4)];
      const dataAt = at + 12 + alignUp(nameSize, 4);
      if (file.subarray(at + 12, at + 12 + nameSize).toString() === `${name}\0`) return file.subarray(dataAt, dataAt + dataSize);
      at = dataAt + alignUp(dataSize, 4);
    }
  }
  return undefined;
}

const EXPORTED = ["v8_Context_GetIsolate", "node_Start", "uv_loop_init", "napi_create_object", "SSL_new", "icu_u_strlen", "main", "_init"];
const BLOB = Buffer.from("the blob ".repeat(5000));

describe("the fixture's own hash", () => {
  it("matches the values the ELF format's examples give, so the fixture is a sound judge", () => {
    expect(hash("")).toBe(0x00001505);
    expect(hash("printf")).toBe(0x156b2bb8);
    expect(hash("exit")).toBe(0x7c967e3f);
    expect(hash("syscall")).toBe(0xbac212a0);
    expect(hash("flapenguin.me")).toBe(0x8ae9f18e);
  });
});

describe("injectSeaBlob", () => {
  const { elf } = buildElf({ exported: EXPORTED });
  const injected = injectSeaBlob(elf, BLOB, FUSE);

  it("adds a note the loader finds through PT_NOTE beside the notes the runtime had, and sets the fuse", () => {
    expect(loaderFindNote(injected, "NODE_SEA_BLOB")?.equals(BLOB)).toBe(true);
    expect(loaderFindNote(elf, "NODE_SEA_BLOB")).toBeUndefined();
    const note = layout(injected).phdrs.find((p) => p.type === 4)!;
    const region = injected.subarray(note.offset, note.offset + note.filesz);
    expect(region.subarray(12, 16).toString()).toBe("GNU\0");
    expect(region.subarray(16, 24).toString("latin1")).toBe("buildid!");
    expect(injected.includes(`${FUSE}:1`)).toBe(true);
    expect(injected.includes(`${FUSE}:0`)).toBe(false);
  });

  it("moves no loaded address and changes no byte the loader maps beyond the headers it rewrites", () => {
    const before = layout(elf);
    const after = layout(injected);
    const data = before.phdrs[1]!;
    const loadedFrom = 64 + 56 * before.phdrs.length;
    const loadedTo = data.offset + data.filesz;
    const fuseAt = elf.indexOf(FUSE) + FUSE.length + 1;
    const changed = Array.from(elf.subarray(loadedFrom, loadedTo).entries()).filter(([i, b]) => injected[loadedFrom + i] !== b);
    expect(changed.map(([i]) => loadedFrom + i)).toEqual([fuseAt]);
    for (const [i, segment] of before.phdrs.entries()) {
      if (segment.type === 4 || segment === data) continue;
      expect(after.phdrs[i]).toEqual(segment);
    }
    expect(after.phdrs[1]!.vaddr).toBe(data.vaddr);
    expect(after.phdrs[1]!.offset).toBe(data.offset);
  });

  it("extends the writable segment over its .bss, as zeros the file holds, and keeps the loader's alignment", () => {
    const data = layout(elf).phdrs[1]!;
    const grown = layout(injected).phdrs[1]!;
    expect(grown.filesz).toBe(grown.memsz);
    expect(grown.filesz).toBeGreaterThan(data.memsz + BLOB.length);
    expect((grown.offset - grown.vaddr) % grown.align).toBe(0);
    expect(injected.subarray(data.offset + data.filesz, data.offset + data.memsz).every((b) => b === 0)).toBe(true);
    const note = layout(injected).phdrs.find((p) => p.type === 4)!;
    expect(note.vaddr).toBeGreaterThanOrEqual(data.vaddr + data.memsz);
    expect(note.vaddr + note.memsz).toBeLessThanOrEqual(grown.vaddr + grown.memsz);
  });

  it("moves what no segment loads down by a multiple of 8, and names the note in a section header so strip keeps it", () => {
    const before = layout(elf);
    const after = layout(injected);
    expect(after.shdrs).toHaveLength(before.shdrs.length + 1);
    const names = (f: Buffer, s: { offset: number; size: number }) => f.subarray(s.offset, s.offset + s.size).toString();
    expect(names(injected, after.shdrs[8]!)).toBe(names(elf, before.shdrs[8]!));
    expect((after.shdrs[8]!.offset - before.shdrs[8]!.offset) % 8).toBe(0);
    expect(after.shoff % 8).toBe(0);
    expect(after.shdrs.slice(0, 8).map((s) => [s.type, s.offset, s.size])).toEqual(before.shdrs.slice(0, 8).map((s) => [s.type, s.offset, s.size]));
    const note = after.phdrs.find((p) => p.type === 4)!;
    expect(after.shdrs.at(-1)).toMatchObject({ type: 7, flags: 2, addr: note.vaddr, offset: note.offset, size: note.filesz });
  });

  it("leaves the dynamic symbols as they were", () => {
    expect(elfInjectionDamage(elf, injected)).toBeUndefined();
  });

  /** The declared code of the refusal a call raises. */
  const refusalOf = (call: () => unknown) => {
    try {
      call();
    } catch (err) {
      return (err as { code?: string }).code;
    }
    return "no refusal";
  };

  it("refuses a runtime that already carries a blob, whose old note a loader would find first", () => {
    expect(refusalOf(() => injectSeaBlob(injected, Buffer.from("another"), FUSE))).toBe("already-injected");
  });

  it("refuses a runtime it cannot extend without moving something loaded", () => {
    expect(refusalOf(() => injectSeaBlob(buildElf({ exported: EXPORTED, withNote: false }).elf, BLOB, FUSE))).toBe("no-note-segment");
    expect(refusalOf(() => injectSeaBlob(buildElf({ exported: EXPORTED, lastWritable: false }).elf, BLOB, FUSE))).toBe("last-segment-not-writable");
    expect(refusalOf(() => injectSeaBlob(Buffer.from("not elf".repeat(20)), BLOB, FUSE))).toBe("not-elf");
  });

  it("refuses a runtime whose only note segment is not 4-byte aligned, the one layout Node's reader and the ELF tools cannot both read", () => {
    expect(refusalOf(() => injectSeaBlob(buildElf({ exported: EXPORTED, noteAlign: 8 }).elf, BLOB, FUSE))).toBe("no-4-aligned-note-segment");
  });

  it("refuses a runtime without its fuse, with two, already set, or holding another value", () => {
    const refusalFor = (fuse: "none" | "twice" | "set" | "other") => refusalOf(() => injectSeaBlob(buildElf({ exported: EXPORTED, fuse }).elf, BLOB, FUSE));
    expect(refusalFor("none")).toBe("fuse-missing");
    expect(refusalFor("twice")).toBe("fuse-repeated");
    expect(refusalFor("set")).toBe("fuse-already-set");
    expect(refusalFor("other")).toBe("fuse-malformed");
  });
});

describe("elfInjectionDamage", () => {
  const { elf, names } = buildElf({ exported: EXPORTED });

  it("names an emptied hash table", () => {
    const emptied = buildElf({ exported: EXPORTED, emptyHash: true }).elf;
    expect(elfInjectionDamage(elf, emptied)).toMatch(/^8 of 8 exported symbols cannot be found through the dynamic hash table/);
  });

  it("names a symbol whose name was overwritten", () => {
    const damaged = Buffer.from(elf);
    damaged.write("xx", damaged.indexOf(Buffer.from("uv_loop_init\0")));
    expect(elfInjectionDamage(elf, damaged)).toBe(`dynamic symbol ${names.indexOf("uv_loop_init")} was named uv_loop_init and is now named xx_loop_init`);
  });

  it("does not blame an injection for a table the runtime already had emptied", () => {
    const emptied = buildElf({ exported: EXPORTED, emptyHash: true }).elf;
    expect(elfInjectionDamage(emptied, emptied)).toBeUndefined();
  });

  it("says nothing of a file that is not ELF", () => {
    expect(elfInjectionDamage(Buffer.from("MZ"), Buffer.from("MZ"))).toBeUndefined();
  });
});

const hostIsElfNode = process.platform === "linux" && process.release.name === "node";
const REAL_FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
// A distribution's Node that keeps its engine in a shared library has no fuse in its executable to set.
const hostCarriesFuse = hostIsElfNode && fs.readFileSync(process.execPath).includes(REAL_FUSE);
const hasStrip = hostCarriesFuse && spawnSync("strip", ["--version"]).status === 0;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "telo-elf-injection-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe.skipIf(!hostCarriesFuse)("a real runtime (this platform's Node, when it carries the single-executable fuse)", () => {
  const run = (file: string) => execFileSync(file, { encoding: "utf8" }).trim();
  const app = path.join(scratch, "app");

  it("runs a single-executable application injected without rewriting it", () => {
    const main = path.join(scratch, "main.js");
    const blob = path.join(scratch, "app.blob");
    fs.writeFileSync(main, 'console.log("inside:" + require("node:sea").isSea());\n');
    fs.writeFileSync(path.join(scratch, "sea-config.json"), JSON.stringify({ main, output: blob, disableExperimentalSEAWarning: true }));
    execFileSync(process.execPath, ["--experimental-sea-config", path.join(scratch, "sea-config.json")], { stdio: "pipe" });

    const runtime = fs.readFileSync(process.execPath);
    const injected = injectSeaBlob(runtime, fs.readFileSync(blob), REAL_FUSE);
    expect(elfInjectionDamage(runtime, injected)).toBeUndefined();
    fs.writeFileSync(app, injected, { mode: 0o755 });
    expect(run(app)).toBe("inside:true");
  }, 120_000);

  it.skipIf(!hasStrip)("keeps running after the binary is stripped (needs binutils' strip)", () => {
    const stripped = path.join(scratch, "app.stripped");
    execFileSync("strip", ["-o", stripped, app], { stdio: "pipe" });
    expect(run(stripped)).toBe("inside:true");
  }, 120_000);
});
