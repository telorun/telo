/**
 * THE READER GUARD. A relation reader declares its comparisons and validates
 * nothing, so every validation entry point — the registry's, the module
 * validators, a stand-in compiler, the no-shapes judge, the schema
 * compatibility judgement — refuses while a reader method runs. A door's
 * answer is the driver's work, so it lifts the refusal for its own extent.
 *
 * Browser-safe.
 */
const readerExtent: (string | null)[] = [];

/** `body`, run as the method of the reader of `group`. */
export function withinReaderExtent<T>(group: string, body: () => T): T {
  readerExtent.push(group);
  try {
    return body();
  } finally {
    readerExtent.pop();
  }
}

/** `body`, run as a driver's answer to a reader. */
export function liftedReaderExtent<T>(body: () => T): T {
  readerExtent.push(null);
  try {
    return body();
  } finally {
    readerExtent.pop();
  }
}

/** Refuses `what` while a relation reader's method runs. */
export function assertValidationAllowed(what: string): void {
  const group = readerExtent[readerExtent.length - 1];
  if (group) {
    throw new Error(`internal: the ${group} relation reader asked for ${what}; a reader declares its comparisons and validates nothing.`);
  }
}
