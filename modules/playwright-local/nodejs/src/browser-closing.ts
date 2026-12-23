import type { ResourceContext } from "@telorun/sdk";
import type { Browser } from "playwright-core";

/** How long a browser has to close what it was asked to. */
const CLOSING_MS = 10_000;

/**
 * `close`, held to a bound: a browser that does not answer it is frozen, and its process
 * is ended, which settles the close and everything else waiting for that browser.
 */
export async function closeOrKill(
  ctx: Pick<ResourceContext, "clock" | "log">,
  browser: Browser,
  close: () => Promise<void>,
): Promise<void> {
  let killed: Promise<void> | undefined;
  const disarm = ctx.clock.schedule(CLOSING_MS, () => {
    ctx.log.warn("The browser did not close in time; its process is ended.");
    killed = kill(browser).catch((err: unknown) => ctx.log.error("The browser's process could not be ended.", {}, { error: err }));
  });
  try {
    await close();
  } finally {
    disarm();
    await killed;
  }
}

/** What playwright-core's in-process connection holds behind a launched `Browser`. It
 *  hands no client the process; `ElectronApplication.process()` reads its own this way. */
interface InProcessBrowser {
  _connection: { toImpl(browser: Browser): { options: { browserProcess: { kill(): Promise<void> } } } };
}

/** Ends the browser's process group, which needs no answer from it. */
function kill(browser: Browser): Promise<void> {
  return (browser as unknown as InProcessBrowser)._connection.toImpl(browser).options.browserProcess.kill();
}
