const DEADLINE_MS = 60_000;

/** A hang guard: fails, naming what was awaited, when `work` is not done by the
 *  deadline, a minute unless a wait has reason for more. `where` says, at that
 *  moment, how far it had come. */
export async function within<T>(
  what: string,
  work: Promise<T>,
  where?: () => string,
  deadlineMs = DEADLINE_MS,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const reached = where ? ` — ${where()}` : "";
      reject(new Error(`${what} was not done after ${deadlineMs / 1000} seconds${reached}`));
    }, deadlineMs);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
