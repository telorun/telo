import type { ResourceContext } from "@telorun/sdk";
import type { IncomingMessage } from "node:http";
import type { BrowserType } from "playwright-core";

export type EngineName = "chromium" | "firefox" | "webkit";

/** A browser build as playwright-core's registry describes it. */
export interface BrowserBuild {
  title: string;
  /** Under `registryDirectory`. */
  directory: string;
  downloadURLs: string[];
  executablePath(): string | undefined;
}

/** What this module takes of `lib/coreBundle.js`, which playwright-core exports untyped. */
interface CoreBundle {
  registry: {
    registryDirectory: string;
    registry: { findExecutable(name: string): BrowserBuild };
  };
  utils: {
    /** Honours the host's `HTTPS_PROXY`. */
    httpRequest(
      params: { url: string; socketTimeout?: number },
      onResponse: (response: IncomingMessage) => void,
      onError: (error: Error) => void,
    ): { cancel(error?: Error): void };
    extractZip(zipPath: string, options: { dir: string }): Promise<void>;
  };
}

export interface PlaywrightLibrary extends Record<EngineName, BrowserType> {
  core: CoreBundle;
}

let library: Promise<PlaywrightLibrary> | undefined;

/**
 * playwright-core, from the files the module ships: it reads its own neighbours at run
 * time, so it is never inlined into the controller. Loaded once per process, at the
 * first browser; a failed load is tried again.
 */
export function loadPlaywright(ctx: Pick<ResourceContext, "resolveControllerFile">): Promise<PlaywrightLibrary> {
  library ??= (async () => {
    const root = await ctx.resolveControllerFile("./playwright-core/");
    const base = root.endsWith("/") ? root : `${root}/`;
    const [playwright, bundle] = (await Promise.all([
      import(new URL("index.mjs", base).href),
      import(new URL("lib/coreBundle.js", base).href),
    ])) as [Record<EngineName, BrowserType>, { default: CoreBundle }];
    const { chromium, firefox, webkit } = playwright;
    return { chromium, firefox, webkit, core: bundle.default };
  })().catch((err: unknown) => {
    library = undefined;
    throw err;
  });
  return library;
}
