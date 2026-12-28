import { InvokeError, isCancellationError, isSuspension, type Logger } from "@telorun/sdk";

/**
 * The one guard over what a catalog asks of another part of the application, its
 * store or its policy. A cancellation and a durable suspension pass; anything
 * else is that part's failure, whatever code it has, and is named only in the
 * cause and the log: a transport may send `message` to its caller.
 */
export async function askGuarded<T>(ask: () => Promise<T>, unavailable: { code: string; message: string }, log: Logger): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (isCancellationError(error) || isSuspension(error)) throw error;
    log.warn(unavailable.message, {}, { error });
    throw new InvokeError(unavailable.code, unavailable.message, undefined, { cause: error });
  }
}
