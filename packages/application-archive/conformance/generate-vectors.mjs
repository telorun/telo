#!/usr/bin/env node
// Writes vectors.json. Independent of the package: its own tar writer and listing digest, so the
// vectors check the implementation and not the implementation itself. Run: node generate-vectors.mjs
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, gzipSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const enc = (s) => Buffer.from(s, "utf8");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const zero = Buffer.alloc(512);

function octal(buf, at, width, value) {
  buf.write(value.toString(8).padStart(width - 1, "0"), at, "latin1");
}

function header(o) {
  const b = Buffer.alloc(512);
  b.set(o.nameBytes ?? enc(o.name ?? ""), 0);
  octal(b, 100, 8, o.mode ?? 0o644);
  octal(b, 108, 8, 0);
  octal(b, 116, 8, 0);
  octal(b, 124, 12, o.size ?? 0);
  octal(b, 136, 12, 0);
  b.fill(0x20, 148, 156);
  b.write(o.type ?? "0", 156, "latin1");
  b.set(enc(o.linkname ?? ""), 157);
  b.write(o.magic ?? "ustar\0", 257, "latin1");
  b.write(o.version ?? "00", 263, "latin1");
  octal(b, 329, 8, 0);
  octal(b, 337, 8, 0);
  b.set(enc(o.prefix ?? ""), 345);
  let sum = 0;
  for (const byte of b) sum += byte;
  if (o.badChecksum) sum += 1;
  b.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "latin1");
  return b;
}

const pad = (n) => Buffer.alloc((512 - (n % 512)) % 512);

function paxRecord(key, value) {
  const body = Buffer.concat([enc(` ${key}=`), Buffer.isBuffer(value) ? value : enc(value), enc("\n")]);
  let len = body.length + 1;
  while (String(len).length + body.length !== len) len = String(len).length + body.length;
  return Buffer.concat([enc(String(len)), body]);
}

function paxEntry(records) {
  const data = Buffer.concat(records.map(([k, v]) => paxRecord(k, v)));
  return Buffer.concat([header({ name: "PaxHeader", type: "x", size: data.length }), data, pad(data.length)]);
}

/** A ustar-splitting entry the way the format specifies, with pax only when needed. */
function entry(path, content, o = {}) {
  const raw = enc(path);
  const data = o.type === "2" ? Buffer.alloc(0) : Buffer.isBuffer(content) ? content : enc(content ?? "");
  const mode = o.executable ? 0o755 : 0o644;
  let head = [];
  let name = raw;
  let prefix = Buffer.alloc(0);
  const pax = [];
  if (raw.length > 100) {
    let split = null;
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === 0x2f && raw.length - i - 1 <= 100 && i <= 155) {
        split = i;
        break;
      }
    }
    if (split === null) {
      pax.push(["path", raw]);
      name = enc("pax");
    } else {
      prefix = raw.subarray(0, split);
      name = raw.subarray(split + 1);
    }
  }
  const link = o.type === "2" ? enc(o.linkname) : null;
  if (link && link.length > 100) pax.push(["linkpath", link]);
  if (pax.length) head.push(paxEntry(pax));
  head.push(
    header({
      nameBytes: name,
      prefix: prefix.toString("utf8"),
      mode,
      size: o.sizeField ?? data.length,
      type: o.type ?? "0",
      linkname: link && link.length <= 100 ? o.linkname : "",
      badChecksum: o.badChecksum,
      magic: o.magic,
      version: o.version,
    }),
  );
  return Buffer.concat([...head, data, o.noPad ? Buffer.alloc(0) : pad(data.length)]);
}

const end = Buffer.concat([zero, zero]);

function compareBytes(a, b) {
  return Buffer.compare(enc(a), enc(b));
}

function indexBytes(index) {
  const doc = {
    format: index.format ?? 1,
    builtBy: index.builtBy,
    application: index.application,
    entry: index.entry,
    modules: [...index.modules].sort((a, b) => compareBytes(a.path, b.path)),
  };
  return enc(`${JSON.stringify(doc, null, 2)}\n`);
}

function sourceIndexBytes(index) {
  return enc(`${JSON.stringify({ format: index.format ?? 1, entry: index.entry }, null, 2)}\n`);
}

/** `files`: { path, text|base64, executable } or { path, link }. Returns tar bytes and the digest. */
function build({ index, sourceIndex, files }) {
  const parts = [];
  const lines = [];
  const sorted = [...files].sort((a, b) => compareBytes(a.path, b.path));
  const all = [];
  if (index) {
    const bytes = indexBytes(index);
    parts.push(entry("telo-archive.json", bytes));
    all.push({ path: "telo-archive.json", mode: "644", size: bytes.length, hash: sha(bytes) });
  }
  if (sourceIndex) {
    const bytes = sourceIndexBytes(sourceIndex);
    parts.push(entry("telo-source.json", bytes));
    all.push({ path: "telo-source.json", mode: "644", size: bytes.length, hash: sha(bytes) });
  }
  for (const f of sorted) {
    if (f.link !== undefined) {
      parts.push(entry(f.path, "", { type: "2", linkname: f.link }));
      all.push({ path: f.path, mode: "link", size: enc(f.link).length, hash: sha(enc(f.link)) });
    } else {
      const bytes = f.base64 !== undefined ? Buffer.from(f.base64, "base64") : enc(f.text ?? "");
      parts.push(entry(f.path, bytes, { executable: f.executable }));
      all.push({ path: f.path, mode: f.executable ? "755" : "644", size: bytes.length, hash: sha(bytes) });
    }
  }
  all.sort((a, b) => compareBytes(a.path, b.path));
  for (const e of all) lines.push(`${e.mode} ${e.size} ${e.hash} ${e.path}\n`);
  const digest = `sha256:${sha(enc(`telo-archive-1\n${lines.join("")}`))}`;
  return { tar: Buffer.concat([...parts, end]), digest };
}

const gz = (tar) => gzipSync(tar, { level: 9 });
const b64 = (b) => b.toString("base64");

const app = (modules = [{ path: "app/telo.yaml", name: "Hello", kind: "application" }], entryPath = "app/telo.yaml") => ({
  format: 1,
  builtBy: "0.150.0",
  application: { name: "Hello", version: "1.0.0" },
  entry: entryPath,
  modules,
});
const manifest = "kind: Telo.Application\nmetadata:\n  name: Hello\n";
const minimal = { index: app(), files: [{ path: "app/telo.yaml", text: manifest }] };
const baseTar = build(minimal);

/** An application archive from raw parts: the index, then what the case supplies. */
function rawApp(parts, { withIndex = true, noEnd = false, tail = Buffer.alloc(0) } = {}) {
  const idx = indexBytes(app());
  return Buffer.concat([withIndex ? entry("telo-archive.json", idx) : Buffer.alloc(0), ...parts, noEnd ? Buffer.alloc(0) : end, tail]);
}
const manifestEntry = entry("app/telo.yaml", manifest);

const valid = [];
function addValid(name, spec, links = false) {
  const { tar, digest } = build(spec);
  valid.push({ name, links, index: spec.index ?? null, files: spec.files, digest, tarBytes: tar.length, archive: b64(gz(tar)) });
}
addValid("minimal-application", minimal);
addValid("multiple-modules-executable-and-empty-file", {
  index: app(
    [
      { path: "app/lib/telo.yaml", name: "Lib", kind: "library" },
      { path: "app/telo.yaml", name: "Hello", kind: "application" },
    ],
  ),
  files: [
    { path: "app/telo.yaml", text: manifest },
    { path: "app/lib/telo.yaml", text: "kind: Telo.Library\n" },
    { path: "app/bin/run.sh", text: "#!/bin/sh\n", executable: true },
    { path: "app/empty.txt", text: "" },
    { path: "app/data/blob.bin", base64: Buffer.from(Array.from({ length: 1500 }, (_, i) => i % 251)).toString("base64") },
  ],
});
addValid("pushed-down-anonymous-directories", {
  index: app([{ path: "app/_/_/svc/telo.yaml", name: "Svc", kind: "application" }, { path: "app/_/lib/telo.yaml", name: "Lib", kind: "library" }], "app/_/_/svc/telo.yaml"),
  files: [
    { path: "app/_/_/svc/telo.yaml", text: manifest },
    { path: "app/_/lib/telo.yaml", text: "kind: Telo.Library\n" },
  ],
});
const dir40 = "app/" + "d".repeat(60) + "/" + "e".repeat(60);
addValid("path-over-100-bytes-in-ustar-prefix", {
  index: app([{ path: "app/telo.yaml", name: "Hello", kind: "application" }]),
  files: [{ path: "app/telo.yaml", text: manifest }, { path: `${dir40}/file.txt`, text: "x" }],
});
const longName = "app/" + "n".repeat(250) + "/" + "m".repeat(250) + "/" + "o".repeat(250) + "/f.txt";
addValid("path-over-ustar-in-pax", {
  index: app([{ path: "app/telo.yaml", name: "Hello", kind: "application" }]),
  files: [{ path: "app/telo.yaml", text: manifest }, { path: longName, text: "long" }],
});
addValid("unicode-and-spaces-in-paths", {
  index: app([{ path: "app/telo.yaml", name: "Hello", kind: "application" }]),
  files: [
    { path: "app/telo.yaml", text: manifest },
    { path: "app/zażółć gęślą.txt", text: "pl" },
    { path: "app/日本語/ファイル.txt", text: "jp" },
  ],
});
addValid(
  "closure-tree-with-links",
  {
    files: [
      { path: "app/telo.yaml", text: manifest },
      { path: "cache/manifests/a.yaml", text: "a: 1\n" },
      { path: "cache/bin/tool", text: "#!/bin/sh\n", executable: true },
      { path: "cache/node_modules/.bin/tool", link: "../tool/bin/tool.js" },
      { path: "cache/node_modules/tool/bin/tool.js", text: "// tool\n" },
      { path: "cache/long-link", link: `../${"a".repeat(120)}/${"b".repeat(120)}` },
      { path: "closure.json", text: '{"format":1}\n' },
    ],
  },
  true,
);

addValid("tree-path-led-by-a-byte-order-mark", { files: [{ path: "a", text: "1" }, { path: "\ufeffa", text: "2" }] }, true);

const refusals = [];
function refuse(name, tar, expect, extra = {}) {
  refusals.push({ name, links: false, expectedDigest: baseTar.digest, ...extra, archive: b64(Buffer.isBuffer(tar) ? gz(tar) : tar.raw), expect });
}
const malformed = (reason) => ({ code: "archive_malformed", reason });
const large = (reason) => ({ code: "archive_too_large", reason });

// Paths, in an application archive: each is the second entry, so everything else is valid.
for (const [name, path, reason] of [
  ["path-traversal", "app/../escape", "path-dotdot-segment"],
  ["path-absolute", "/etc/passwd", "path-absolute"],
  ["path-empty-segment", "app//x", "path-empty-segment"],
  ["path-dot-segment", "app/./x", "path-dot-segment"],
  ["path-backslash", "app/a\\b", "path-backslash"],
  ["path-control-character", "app/a\nb", "path-control-character"],
  ["path-not-nfc", "app/é.txt", "path-not-nfc"],
  ["path-trailing-slash", "app/dir/", "path-empty-segment"],
  ["path-segment-too-long", `app/${"s".repeat(256)}`, "path-segment-too-long"],
  ["path-too-long", `app/${"p".repeat(200)}/${"p".repeat(200)}/${"p".repeat(200)}/${"p".repeat(200)}/${"p".repeat(200)}/${"p".repeat(200)}/q`, "path-too-long"],
  ["path-outside-app", "other/x", "path-outside-app"],
]) {
  refuse(`read-${name}`, rawApp([manifestEntry, entry(path, "x")].sort(() => 0)), malformed(reason));
}
// the traversal / absolute paths sort before `app/telo.yaml`; order is checked after the path rules
refuse("read-duplicate-path", rawApp([manifestEntry, manifestEntry]), malformed("order-invalid"));
refuse("read-unsorted", rawApp([entry("app/b.txt", "b"), entry("app/a.txt", "a"), manifestEntry]), malformed("order-invalid"));
refuse("read-case-fold-collision", rawApp([entry("app/A.txt", "1"), entry("app/a.txt", "2"), manifestEntry]), malformed("path-collision"));
refuse("read-case-fold-collision-sharp-s", rawApp([entry("app/ss", "1"), entry("app/ß", "2"), manifestEntry]), malformed("path-collision"));
refuse("read-file-below-file", rawApp([entry("app/a", "1"), entry("app/a/b", "2"), manifestEntry]), malformed("path-file-and-directory"));

// Tar types and headers.
refuse("read-symlink-in-application", rawApp([manifestEntry, entry("app/x", "", { type: "2", linkname: "telo.yaml" })]), malformed("link-not-allowed"));
for (const [name, type] of [["hardlink", "1"], ["character-device", "3"], ["block-device", "4"], ["directory", "5"], ["fifo", "6"], ["gnu-long-name", "L"], ["global-pax", "g"], ["contiguous", "7"]]) {
  refuse(`read-${name}`, rawApp([manifestEntry, entry("app/x", "", { type, linkname: type === "1" ? "app/telo.yaml" : "" })]), malformed("entry-type-refused"));
}
refuse("read-pax-key-mtime", rawApp([manifestEntry, paxEntry([["mtime", "1"]]), entry("app/x", "x")]), malformed("pax-key-refused"));
refuse("read-pax-key-size", rawApp([manifestEntry, paxEntry([["size", "5"]]), entry("app/x", "x")]), malformed("pax-key-refused"));
refuse("read-pax-linkpath-in-application", rawApp([manifestEntry, paxEntry([["linkpath", "x"]]), entry("app/x", "x")]), malformed("pax-key-refused"));
refuse("read-pax-twice", rawApp([manifestEntry, paxEntry([["path", "app/y"]]), paxEntry([["path", "app/z"]]), entry("app/x", "x")]), malformed("pax-invalid"));
refuse("read-pax-bad-length", rawApp([manifestEntry, Buffer.concat([header({ name: "PaxHeader", type: "x", size: 12 }), Buffer.from("99 path=app\n\0"), pad(12)]), entry("app/x", "x")]), malformed("pax-invalid"));
refuse("read-bad-checksum", rawApp([manifestEntry, entry("app/x", "x", { badChecksum: true })]), malformed("tar-checksum-invalid"));
refuse("read-gnu-magic", rawApp([manifestEntry, entry("app/x", "x", { magic: "ustar ", version: " \0" })]), malformed("tar-header-invalid"));
refuse("read-nonzero-padding", rawApp([manifestEntry, Buffer.concat([header({ name: "app/x", size: 1 }), Buffer.from("x"), Buffer.concat([Buffer.alloc(100), Buffer.from("j"), Buffer.alloc(410)])])]), malformed("padding-invalid"));

// Framing.
refuse("read-trailing-data", rawApp([manifestEntry], { tail: Buffer.from("junk") }), malformed("trailing-data"));
refuse("read-trailing-zero-block", rawApp([manifestEntry], { tail: zero }), malformed("trailing-data"));
refuse("read-missing-end-marker", rawApp([manifestEntry], { noEnd: true }), malformed("truncated"));
refuse("read-single-zero-block-end", Buffer.concat([rawApp([manifestEntry], { noEnd: true }), zero]), malformed("end-marker-invalid"));
refuse("read-size-lie-beyond-archive", rawApp([manifestEntry, Buffer.concat([header({ name: "app/x", size: 5000 }), Buffer.from("short")])], { noEnd: true }), malformed("truncated"));
refuse("read-size-lie-too-small", rawApp([manifestEntry, Buffer.concat([header({ name: "app/x", size: 1 }), Buffer.from("x"), Buffer.alloc(511), Buffer.alloc(512, 0x41)])]), malformed("tar-header-invalid"));
refuse("read-size-lie-over-bound", rawApp([manifestEntry, Buffer.concat([header({ name: "app/x", size: 2 ** 33 - 1 }), Buffer.from("x")])], { noEnd: true }), large("too-much-content"));

// The index.
refuse("read-index-missing", rawApp([manifestEntry], { withIndex: false }), malformed("index-not-first"));
refuse("read-index-not-first", Buffer.concat([manifestEntry, entry("telo-archive.json", indexBytes(app())), end]), malformed("index-not-first"));
const idxWith = (mutate) => {
  const doc = JSON.parse(indexBytes(app()).toString());
  mutate(doc);
  return Buffer.concat([entry("telo-archive.json", enc(`${JSON.stringify(doc, null, 2)}\n`)), manifestEntry, end]);
};
refuse("read-index-unknown-format", idxWith((d) => (d.format = 2)), malformed("index-format-unsupported"));
refuse("read-index-module-missing", idxWith((d) => d.modules.push({ path: "app/ghost/telo.yaml", name: "G", kind: "library" })), malformed("index-invalid"));
refuse("read-index-entry-not-a-module", idxWith((d) => (d.entry = "app/other.yaml")), malformed("index-invalid"));
refuse("read-index-extra-member", idxWith((d) => (d.createdAt = "2026-01-01T00:00:00Z")), malformed("index-not-canonical"));
refuse("read-index-compact-json", Buffer.concat([entry("telo-archive.json", enc(JSON.stringify(JSON.parse(indexBytes(app()).toString())))), manifestEntry, end]), malformed("index-not-canonical"));
refuse("read-index-not-json", Buffer.concat([entry("telo-archive.json", "nope"), manifestEntry, end]), malformed("index-invalid"));
refuse("read-index-over-its-bound", Buffer.concat([header({ name: "telo-archive.json", size: 2 ** 20 + 1 }), Buffer.from("{")]), malformed("index-invalid"));
refuse("read-no-entry", rawApp([], { withIndex: false }), malformed("index-missing"));
refuse("read-index-path-led-by-a-byte-order-mark", Buffer.concat([entry("\ufefftelo-archive.json", indexBytes(app())), manifestEntry, end]), malformed("index-not-first"));
refuse("read-index-led-by-a-byte-order-mark", Buffer.concat([entry("telo-archive.json", Buffer.concat([enc("\ufeff"), indexBytes(app())])), manifestEntry, end]), malformed("index-invalid"));
refuse("read-index-lone-surrogate", idxWith((d) => (d.application.name = "\ud800")), malformed("index-invalid"));
refuse("read-index-surrogates-in-the-wrong-order", idxWith((d) => (d.application.name = "\udc00\ud800")), malformed("index-invalid"));
refuse("read-index-lone-surrogate-in-a-member-not-read", idxWith((d) => (d.note = [{ "\udfff": 1 }])), malformed("index-invalid"));
refuse("read-index-surrogate-pair-escaped", Buffer.concat([entry("telo-archive.json", enc(indexBytes(app()).toString().replace('"Hello"', '"\\ud83d\\ude00"'))), manifestEntry, end]), malformed("index-not-canonical"));

refuse("read-source-archive", Buffer.concat([entry("telo-source.json", sourceIndexBytes({ entry: "src/telo.yaml" })), entry("src/telo.yaml", manifest), end]), malformed("archive-kind-mismatch"));

// gzip.
refuse("read-not-gzip", { raw: b64(Buffer.from("this is not gzip at all")) }, malformed("gzip-invalid"));
refuse("read-truncated-gzip", { raw: b64(gz(baseTar.tar).subarray(0, gz(baseTar.tar).length - 20)) }, malformed("gzip-invalid"));
refuse("read-gzip-trailing-garbage", { raw: b64(Buffer.concat([gz(baseTar.tar), Buffer.from("garbage after the member")])) }, malformed("gzip-invalid"));

/** A gzip member whose one back-reference reaches ten zeros before the first byte: every checksum is right, and deflate forbids it. */
function gzReachingBeforeItsStart(tar) {
  const bits = [];
  const low = (value, n) => { for (let i = 0; i < n; i++) bits.push((value >> i) & 1); };
  const code = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  const at = tar.findIndex((_, i) => tar.subarray(i, i + 10).every((byte) => byte === 0));
  low(1, 1);
  low(1, 2);
  for (let i = 0; i < tar.length; i++) {
    if (i === at) {
      code(264 - 256, 7); // ten bytes
      code(29, 5);
      low(0, 13); // from 24 577 back
      i += 9;
    } else if (tar[i] < 144) code(0x30 + tar[i], 8);
    else code(0x190 + tar[i] - 144, 9);
  }
  code(0, 7);
  const deflated = Buffer.alloc(Math.ceil(bits.length / 8));
  bits.forEach((bit, i) => (deflated[i >> 3] |= bit << (i & 7)));
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(crc32(tar), 0);
  trailer.writeUInt32LE(tar.length, 4);
  return Buffer.concat([Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff]), deflated, trailer]);
}
refuse("read-gzip-reaching-before-its-start", { raw: b64(gzReachingBeforeItsStart(baseTar.tar)) }, malformed("gzip-invalid"));

// Bounds: caller-supplied so the hostile inputs stay small.
const zeros = (n) => Buffer.alloc(n);
refuse("bound-unpacked-content-bomb", rawApp([manifestEntry, ...Array.from({ length: 40 }, (_, i) => entry(`app/z${String(i).padStart(2, "0")}`, zeros(1 << 16)))]), large("too-much-content"), { bounds: { maxUnpackedBytes: 1 << 20 } });
refuse("bound-single-entry-over-content-bound", rawApp([manifestEntry, entry("app/ubig", zeros(8 << 20))]), large("too-much-content"), { bounds: { maxUnpackedBytes: 1 << 20 } });
refuse("bound-entries", rawApp([manifestEntry, entry("app/ua", "a"), entry("app/ub", "b")]), large("too-many-entries"), { bounds: { maxEntries: 3 } });
refuse("bound-directories", rawApp([manifestEntry, entry("app/x/y/z/w", "a")]), large("too-many-entries"), { bounds: { maxEntries: 3 } });
refuse("bound-compressed", Buffer.concat([rawApp([manifestEntry, entry("app/unoise", Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 2654435761) >>> 24)))])]), large("compressed-too-large"), { bounds: { maxCompressedBytes: 100 } });

// Digest.
refuse("digest-mismatch", baseTar.tar, { code: "archive_digest_mismatch", reason: "digest-mismatch" }, { expectedDigest: `sha256:${"0".repeat(64)}` });

// A closure tree (`links: true`).
const treeApp = (parts, o) => Buffer.concat([...parts, o?.noEnd ? Buffer.alloc(0) : end]);
const refuseTree = (name, parts, expect, extra) => refusals.push({ name, links: true, expectedDigest: baseTar.digest, ...extra, archive: b64(gz(treeApp(parts))), expect });
const f = (p) => entry(p, "x");
const link = (p, target) => entry(p, "", { type: "2", linkname: target });
refuseTree("tree-link-escapes-tree", [f("a/file"), link("a/up", "../../etc/passwd")], malformed("link-escapes-tree"));
refuseTree("tree-link-escapes-from-root", [link("up", "../x")], malformed("link-escapes-tree"));
refuseTree("tree-link-absolute", [link("abs", "/etc/passwd")], malformed("link-target-absolute"));
refuseTree("tree-link-backslash", [link("bs", "a\\b")], malformed("link-target-backslash"));
refuseTree("tree-link-empty-target", [link("empty", "")], malformed("link-target-empty"));
refuseTree("tree-link-through-link", [link("d", "sub"), link("x", "d/../../out")], malformed("link-through-link"));
refuseTree("tree-write-below-link", [link("d", "sub"), f("d/inner")], malformed("path-file-and-directory"));
refuseTree("tree-link-with-content", [Buffer.concat([header({ name: "l", type: "2", linkname: "t", size: 4 }), Buffer.from("data"), pad(4)])], malformed("link-has-content"));
refuseTree("tree-link-text-over-bound", [link("a", "b".repeat(16)), link("c", "d".repeat(16))], large("too-much-link-text"), { bounds: { maxLinkBytes: 33 } });
refuseTree("tree-hardlink", [entry("h", "", { type: "1", linkname: "x" })], malformed("entry-type-refused"));
refuseTree("tree-unsorted", [f("b"), f("a")], malformed("order-invalid"));
refuseTree("tree-has-no-index-requirement-but-refuses-bad-path", [f("../x")], malformed("path-dotdot-segment"));
refuseTree("tree-pax-key-refused", [paxEntry([["uid", "0"]]), f("a")], malformed("pax-key-refused"));

// Build refusals: what the builder refuses before writing a byte.
const buildRefusals = [];
function refuseBuild(name, spec, expect, extra = {}) {
  buildRefusals.push({ name, links: false, index: null, ...spec, ...extra, expect });
}
for (const [name, path, reason] of [
  ["traversal", "app/../x", "path-dotdot-segment"],
  ["absolute", "/x", "path-absolute"],
  ["empty-segment", "app//x", "path-empty-segment"],
  ["dot-segment", "app/./x", "path-dot-segment"],
  ["backslash", "app/a\\b", "path-backslash"],
  ["control-character", "app/a\u0007b", "path-control-character"],
  ["not-nfc", "app/é", "path-not-nfc"],
  ["segment-too-long", `app/${"s".repeat(256)}`, "path-segment-too-long"],
  ["too-long", `app/${"p".repeat(200)}/${"p".repeat(200)}/${"p".repeat(200)}/${"p".repeat(200)}/${"p".repeat(200)}/${"p".repeat(200)}/q`, "path-too-long"],
  ["outside-app", "other/x", "path-outside-app"],
  ["empty", "", "path-empty"],
]) {
  refuseBuild(`build-${name}`, { index: app(), files: [{ path: "app/telo.yaml", text: manifest }, { path, text: "x" }] }, malformed(reason));
}
refuseBuild("build-duplicate", { index: app(), files: [{ path: "app/telo.yaml", text: manifest }, { path: "app/telo.yaml", text: manifest }] }, malformed("path-duplicate"));
refuseBuild("build-case-fold-collision", { index: app(), files: [{ path: "app/telo.yaml", text: manifest }, { path: "app/A", text: "" }, { path: "app/a", text: "" }] }, malformed("path-collision"));
refuseBuild("build-file-below-file", { index: app(), files: [{ path: "app/telo.yaml", text: manifest }, { path: "app/a", text: "" }, { path: "app/a/b", text: "" }] }, malformed("path-file-and-directory"));
refuseBuild("build-link-in-application", { index: app(), files: [{ path: "app/telo.yaml", text: manifest }, { path: "app/l", link: "telo.yaml" }] }, malformed("link-not-allowed"));
refuseBuild("build-index-path-used-by-a-file", { index: app(), files: [{ path: "app/telo.yaml", text: manifest }, { path: "telo-archive.json", text: "{}" }] }, malformed("path-duplicate"));
refuseBuild("build-index-module-missing", { index: app([{ path: "app/telo.yaml", name: "H", kind: "application" }, { path: "app/lib/telo.yaml", name: "L", kind: "library" }]), files: [{ path: "app/telo.yaml", text: manifest }] }, malformed("index-invalid"));
refuseBuild("build-index-entry-not-application", { index: app([{ path: "app/telo.yaml", name: "H", kind: "library" }]), files: [{ path: "app/telo.yaml", text: manifest }] }, malformed("index-invalid"));
refuseBuild("build-entries-over-bound", { index: app(), files: [{ path: "app/telo.yaml", text: manifest }, { path: "app/a", text: "" }], bounds: { maxEntries: 2 } }, large("too-many-entries"));
refuseBuild("build-directories-over-bound", { index: app(), files: [{ path: "app/telo.yaml", text: manifest }, { path: "app/x/y/z/w", text: "" }], bounds: { maxEntries: 3 } }, large("too-many-entries"));
refuseBuild("build-content-over-bound", { index: app(), files: [{ path: "app/telo.yaml", text: manifest }, { path: "app/a", text: "x".repeat(2000) }], bounds: { maxUnpackedBytes: 1000 } }, large("too-much-content"));
refuseBuild("build-link-text-over-bound", { links: true, files: [{ path: "a", link: "b".repeat(16) }, { path: "c", link: "d".repeat(16) }], bounds: { maxLinkBytes: 33 } }, large("too-much-link-text"));
refuseBuild("build-link-escapes-tree", { links: true, files: [{ path: "a/l", link: "../../x" }] }, malformed("link-escapes-tree"));
refuseBuild("build-link-absolute", { links: true, files: [{ path: "l", link: "/etc" }] }, malformed("link-target-absolute"));
refuseBuild("build-link-through-link", { links: true, files: [{ path: "d", link: "sub" }, { path: "x", link: "d/../../out" }] }, malformed("link-through-link"));

// A source archive: the workspace below `src/`, `telo-source.json` first.
const sourceValid = [];
const sourceRefusals = [];
const sourceBuildRefusals = [];
const sourceIndex = (entryPath = "src/telo.yaml") => ({ format: 1, entry: entryPath });
const sourceMinimal = { sourceIndex: sourceIndex(), files: [{ path: "src/telo.yaml", text: manifest }] };
const sourceBase = build(sourceMinimal);
function addSourceValid(name, spec) {
  const { tar, digest } = build(spec);
  sourceValid.push({ name, index: spec.sourceIndex, files: spec.files, digest, tarBytes: tar.length, archive: b64(gz(tar)) });
}
addSourceValid("minimal-source", sourceMinimal);
addSourceValid("workspace-with-typescript-lockfile-and-marker", {
  sourceIndex: sourceIndex("src/apps/hello/telo.yaml"),
  files: [
    { path: "src/telo-workspace.yaml", text: "release: {}\n" },
    { path: "src/package.json", text: '{"private":true}\n' },
    { path: "src/pnpm-lock.yaml", text: "lockfileVersion: '9.0'\n" },
    { path: "src/apps/hello/telo.yaml", text: manifest },
    { path: "src/apps/hello/nodejs/src/index.ts", text: "export const x = 1;\n" },
    { path: "src/apps/hello/bin/run.sh", text: "#!/bin/sh\n", executable: true },
    { path: "src/zażółć/日本語.txt", text: "x" },
  ],
});
const rawSource = (parts, { withIndex = true, index = sourceIndexBytes(sourceIndex()) } = {}) =>
  Buffer.concat([withIndex ? entry("telo-source.json", index) : Buffer.alloc(0), ...parts, end]);
const sourceManifestEntry = entry("src/telo.yaml", manifest);
function refuseSource(name, tar, expect, extra = {}) {
  sourceRefusals.push({ name, expectedDigest: sourceBase.digest, ...extra, archive: b64(Buffer.isBuffer(tar) ? gz(tar) : tar.raw), expect });
}
refuseSource("read-application-archive", baseTar.tar, malformed("archive-kind-mismatch"));
refuseSource("read-index-not-first", Buffer.concat([sourceManifestEntry, entry("telo-source.json", sourceIndexBytes(sourceIndex())), end]), malformed("index-not-first"));
refuseSource("read-no-entry", rawSource([], { withIndex: false }), malformed("index-missing"));
refuseSource("read-path-outside-source", rawSource([entry("app/x", "x"), sourceManifestEntry]), malformed("path-outside-source"));
for (const name of ["node_modules", ".telo", ".git"]) {
  refuseSource(`read-path-in-${name}`, rawSource([entry(`src/a/${name}/x`, "x"), sourceManifestEntry]), malformed("path-excluded"));
}
refuseSource("read-link", rawSource([sourceManifestEntry, entry("src/x", "", { type: "2", linkname: "telo.yaml" })]), malformed("link-not-allowed"));
refuseSource("read-path-traversal", rawSource([entry("src/../x", "x"), sourceManifestEntry]), malformed("path-dotdot-segment"));
const sourceIdxWith = (mutate) => {
  const doc = { format: 1, entry: "src/telo.yaml" };
  mutate(doc);
  return rawSource([sourceManifestEntry], { index: enc(`${JSON.stringify(doc, null, 2)}\n`) });
};
refuseSource("read-index-unknown-format", sourceIdxWith((d) => (d.format = 2)), malformed("index-format-unsupported"));
refuseSource("read-index-entry-missing", sourceIdxWith((d) => (d.entry = "src/other.yaml")), malformed("index-invalid"));
refuseSource("read-index-entry-outside-source", sourceIdxWith((d) => (d.entry = "app/telo.yaml")), malformed("index-invalid"));
refuseSource("read-index-extra-member", sourceIdxWith((d) => (d.builtBy = "0.150.0")), malformed("index-not-canonical"));
refuseSource("read-index-compact-json", rawSource([sourceManifestEntry], { index: enc('{"format":1,"entry":"src/telo.yaml"}') }), malformed("index-not-canonical"));
refuseSource("read-index-lone-surrogate", rawSource([sourceManifestEntry], { index: enc('{\n  "format": 1,\n  "entry": "src/telo.yaml",\n  "x": "\\ud800"\n}\n') }), malformed("index-invalid"));
refuseSource("bound-entries", rawSource([sourceManifestEntry, entry("src/ua", "a")]), large("too-many-entries"), { bounds: { maxEntries: 2 } });
refuseSource("digest-mismatch", sourceBase.tar, { code: "archive_digest_mismatch", reason: "digest-mismatch" }, { expectedDigest: `sha256:${"0".repeat(64)}` });

function refuseSourceBuild(name, files, expect, extra = {}) {
  sourceBuildRefusals.push({ name, index: sourceIndex(), files: [{ path: "src/telo.yaml", text: manifest }, ...files], ...extra, expect });
}
refuseSourceBuild("build-outside-source", [{ path: "app/x", text: "x" }], malformed("path-outside-source"));
for (const name of ["node_modules", ".telo", ".git"]) {
  refuseSourceBuild(`build-in-${name}`, [{ path: `src/${name}/x`, text: "x" }], malformed("path-excluded"));
}
refuseSourceBuild("build-link", [{ path: "src/l", link: "telo.yaml" }], malformed("link-not-allowed"));
refuseSourceBuild("build-index-path-used-by-a-file", [{ path: "telo-source.json", text: "{}" }], malformed("path-duplicate"));
refuseSourceBuild("build-entry-missing", [], malformed("index-invalid"), { index: sourceIndex("src/ghost.yaml") });
refuseSourceBuild("build-entry-outside-source", [], malformed("index-invalid"), { index: sourceIndex("app/telo.yaml") });
refuseSourceBuild("build-content-over-bound", [{ path: "src/a", text: "x".repeat(2000) }], large("too-much-content"), { bounds: { maxUnpackedBytes: 1000 } });

writeFileSync(
  join(here, "vectors.json"),
  `${JSON.stringify(
    {
      format: 1,
      valid,
      unpackRefusals: refusals,
      buildRefusals,
      source: { valid: sourceValid, unpackRefusals: sourceRefusals, buildRefusals: sourceBuildRefusals },
    },
    null,
    1,
  )}\n`,
);
console.log(
  `valid ${valid.length}, unpack refusals ${refusals.length}, build refusals ${buildRefusals.length}; ` +
    `source: valid ${sourceValid.length}, unpack refusals ${sourceRefusals.length}, build refusals ${sourceBuildRefusals.length}`,
);
