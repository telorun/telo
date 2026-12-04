const OFFSET = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MASK = (1n << 64n) - 1n;
const SEPARATOR = 0xff;

function add(hash: bigint, bytes: Iterable<number>): bigint {
  let next = hash;
  for (const byte of bytes) next = ((next ^ BigInt(byte)) * PRIME) & MASK;
  return next;
}

/** A label set's fingerprint as Alertmanager computes it: FNV-1a over the sorted names and values, 0xff after each. */
export function alertmanagerFingerprint(labels: Record<string, string>): string {
  const encoder = new TextEncoder();
  let hash = OFFSET;
  for (const name of Object.keys(labels).sort()) {
    hash = add(add(hash, encoder.encode(name)), [SEPARATOR]);
    hash = add(add(hash, encoder.encode(labels[name]!)), [SEPARATOR]);
  }
  return hash.toString(16).padStart(16, "0");
}
