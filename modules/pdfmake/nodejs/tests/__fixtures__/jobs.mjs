/** What a thread is asked to run, each ending as one bound needs. */
export const quick = () => ({ bytes: new Uint8Array(4) });

/** Asks for one header, which tells the test it is running, then stays until its thread is ended. */
export function hold(_input, { header }) {
  header(1, 1);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

export function allocate() {
  const kept = [];
  for (;;) kept.push(new Array(10_000).fill(kept.length + 0.5));
}
