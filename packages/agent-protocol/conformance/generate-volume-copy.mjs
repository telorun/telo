// Writes volume-copy.json: chunks made here, byte by byte, independently of the crate's writer, and the manifest
// digests of a few trees. Run with `node conformance/generate-volume-copy.mjs`.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const BLOCK = 512;

function octal(value, width) {
  return Buffer.from(value.toString(8).padStart(width - 1, "0") + "\0", "latin1");
}

function header({ name, mode = 0o644, size = 0, mtime = 0, type = "0", link = "", checksum }) {
  const block = Buffer.alloc(BLOCK);
  Buffer.from(name).copy(block, 0, 0, Math.min(Buffer.byteLength(name), 100));
  octal(mode, 8).copy(block, 100);
  octal(0, 8).copy(block, 108);
  octal(0, 8).copy(block, 116);
  octal(size, 12).copy(block, 124);
  octal(mtime, 12).copy(block, 136);
  block.write(type, 156, "latin1");
  Buffer.from(link).copy(block, 157, 0, Math.min(Buffer.byteLength(link), 100));
  block.write("ustar\0", 257, "latin1");
  block.write("00", 263, "latin1");
  block.fill(" ", 148, 156);
  let sum = 0;
  for (const byte of block) sum += byte;
  octal(checksum ?? sum, 8).copy(block, 148);
  block[155] = 0x20;
  return block;
}

function record(key, value) {
  const rest = Buffer.byteLength(key) + Buffer.byteLength(value) + 3;
  let length = rest + String(rest).length;
  if (String(length).length !== String(rest).length) length = rest + String(length).length;
  return Buffer.concat([Buffer.from(`${length} ${key}=`), Buffer.from(value), Buffer.from("\n")]);
}

function padded(data) {
  const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
  return Buffer.concat([data, Buffer.alloc(pad)]);
}

/// One entry, its PAX header first: `records` are [key, value] pairs.
function entry({ records = [], ...fields }, data = Buffer.alloc(0)) {
  const pax = Buffer.concat(records.map(([key, value]) => record(key, value)));
  const parts = [];
  if (pax.length > 0) parts.push(header({ name: "PaxHeader", type: "x", size: pax.length }), padded(pax));
  parts.push(header({ size: data.length, ...fields }), padded(data));
  return Buffer.concat(parts);
}

const END = Buffer.alloc(2 * BLOCK);

function end(json) {
  const data = Buffer.from(JSON.stringify(json));
  return entry({ name: "copy/end", records: [["path", "copy/end"]] }, data);
}

function chunk(...parts) {
  return gzipSync(Buffer.concat([...parts, END]));
}

const MANIFEST_EMPTY = "sha256:" + createHash("sha256").update("").digest("hex");

function manifest(rows) {
  const hash = createHash("sha256");
  for (const row of rows) {
    const path = Buffer.from(row.path);
    let letter, size, target, mode;
    if (row.kind === "directory") [letter, size, target, mode] = ["d", 0, "-", row.mode];
    if (row.kind === "file") [letter, size, target, mode] = ["f", row.size, "-", row.mode];
    if (row.kind === "symlink") {
      const bytes = Buffer.from(row.target);
      [letter, size, target, mode] = ["l", bytes.length, createHash("sha256").update(bytes).digest("hex"), 0o777];
    }
    const octalMode = (mode & 0o7777).toString(8).padStart(4, "0");
    hash.update(`${letter} ${octalMode} ${size} ${row.mtime} ${path.toString("hex")} ${target}\n`);
  }
  return "sha256:" + hash.digest("hex");
}

const tree = [
  { path: "a", kind: "directory", mode: 0o755, mtime: 1700000000 },
  { path: "a/f", kind: "file", mode: 0o644, size: 5, mtime: 1700000001 },
  { path: "a/l", kind: "symlink", target: "f", mtime: 1700000002 },
  { path: "c", kind: "file", mode: 0o600, size: 65539, mtime: 1700000003 },
];
const treeManifest = manifest(tree);
const roundEnd = { round: 1, entries: 5, files: 2, bytes: 8, skipped: 0, manifest: treeManifest };

const whole = chunk(
  entry({ name: "volume/a", type: "5", mode: 0o755, records: [["path", "volume/a"], ["mtime", "1700000000.5"]] }),
  entry(
    { name: "volume/a/f", mode: 0o644, mtime: 1700000001, records: [["path", "volume/a/f"], ["TELO.offset", "0"], ["TELO.size", "5"]] },
    Buffer.from("hello"),
  ),
  entry({ name: "volume/a/l", type: "2", link: "f", records: [["path", "volume/a/l"], ["linkpath", "f"], ["mtime", "1700000002"]] }),
  entry({ name: "volume/b", records: [["path", "volume/b"], ["TELO.removed", "1"]] }),
  entry(
    { name: "volume/c", mode: 0o600, records: [["path", "volume/c"], ["TELO.offset", "65536"], ["TELO.size", "65539"], ["mtime", "-1.25"]] },
    Buffer.from("xyz"),
  ),
  end(roundEnd),
);

const file = (name, data = "", records = [["path", name]]) => entry({ name, records }, Buffer.from(data));

const refused = [
  ["path-segment", chunk(file("volume/a/../b"))],
  ["path-segment", chunk(file("volume/a//b"))],
  ["path-outside", chunk(file("etc/passwd"))],
  ["link-outside", chunk(entry({ name: "volume/l", type: "2", records: [["path", "volume/l"], ["linkpath", "../x"]] }))],
  ["link-outside", chunk(entry({ name: "volume/l", type: "2", records: [["path", "volume/l"], ["linkpath", "/etc"]] }))],
  ["entry-type", chunk(entry({ name: "volume/d", type: "3", records: [["path", "volume/d"]] }))],
  ["entry-type", chunk(entry({ name: "volume/h", type: "1", link: "volume/a", records: [["path", "volume/h"]] }))],
  ["unpacked-too-large", chunk(entry({ name: "volume/big", size: 2 ** 31, records: [["path", "volume/big"]] }))],
  ["header", chunk(Buffer.concat([header({ name: "volume/a", checksum: 1 }), Buffer.alloc(0)]))],
  ["entry-order", chunk(file("volume/b"), file("volume/a"))],
  ["range", chunk(file("volume/r", "x", [["path", "volume/r"], ["TELO.offset", "100"], ["TELO.size", "101"]]))],
  ["range", chunk(file("volume/r", "xy", [["path", "volume/r"], ["TELO.size", "1"]]))],
  // No offset or size reaches 2^63, what a signed 64-bit file offset holds.
  ["range", chunk(file("volume/r", "", [["path", "volume/r"], ["TELO.offset", "0"], ["TELO.size", "9223372036854775808"]]))],
  [
    "range",
    chunk(file("volume/r", "", [["path", "volume/r"], ["TELO.offset", "9223372036854775808"], ["TELO.size", "9223372036854775808"]])),
  ],
  ["pax-key", chunk(file("volume/x", "", [["path", "volume/x"], ["SCHILY.xattr.security.capability", "x"]]))],
  ["entry-after-end", chunk(end(roundEnd), file("volume/z"))],
  ["entry-size", chunk(entry({ name: "volume/d", type: "5", records: [["path", "volume/d"]] }, Buffer.from("x")))],
  ["end", chunk(end({ round: 1 }))],
  ["truncated", whole.subarray(0, whole.length - 20)],
  ["gzip-invalid", Buffer.from("not gzip at all")],
];

// Chunks a reader takes, each of one entry: offsets and sizes are decimal text, which a JSON number cannot hold
// exactly here.
const accepted = [
  {
    path: "r",
    offset: "0",
    size: "9223372036854775807",
    bytes: chunk(file("volume/r", "", [["path", "volume/r"], ["TELO.offset", "0"], ["TELO.size", "9223372036854775807"]])),
  },
];

const vectors = {
  chunk: {
    base64: whole.toString("base64"),
    entries: [
      { path: "a", type: "directory", mode: 0o755, mtime: [1700000000, 500000000] },
      { path: "a/f", type: "file", mode: 0o644, mtime: [1700000001, 0], offset: 0, length: 5, size: 5, data: "hello" },
      { path: "a/l", type: "symlink", target: "f", mtime: [1700000002, 0] },
      { path: "b", type: "removed" },
      { path: "c", type: "file", mode: 0o600, mtime: [-2, 750000000], offset: 65536, length: 3, size: 65539, data: "xyz" },
    ],
    end: roundEnd,
  },
  refused: refused.map(([reason, bytes]) => ({ reason, base64: bytes.toString("base64") })),
  accepted: accepted.map(({ bytes, ...entry }) => ({ ...entry, base64: bytes.toString("base64") })),
  manifests: [
    { rows: [], digest: MANIFEST_EMPTY },
    { rows: tree, digest: treeManifest },
    {
      rows: [{ path: "été", kind: "file", mode: 0o4755, size: 0, mtime: -1 }],
      digest: manifest([{ path: "été", kind: "file", mode: 0o4755, size: 0, mtime: -1 }]),
    },
  ],
};

writeFileSync(new URL("./volume-copy.json", import.meta.url), JSON.stringify(vectors, null, 2) + "\n");
