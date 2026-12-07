/**
 * Where accounts is, for reading the product list.
 *
 * The web build reads it at runtime from `/config.json`, which the image's
 * nginx writes from `ACCOUNTS_URL` — one image serves every environment; an
 * `accountsUrl` of null there says this deployment has no accounts (no
 * products menu, no Telo Cloud sign-in). Where that file is absent or unusable
 * (`vite dev` answers every path with the page), and always on the desktop, it
 * is the build's `VITE_TELO_ACCOUNTS_URL`, then the public accounts.
 */
import { readRuntimeConfig } from "../runtime-config";

export const DEFAULT_ACCOUNTS_ORIGIN = "https://accounts.telo.run";

/** The https origin `value` names, or null when it names anything else — a
 *  path, a query, another scheme, or not a URL at all. */
export function httpsOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (url.pathname !== "/" || url.search || url.hash) return null;
  return url.origin;
}

function buildTimeOrigin(envValue: string | undefined): string {
  if (envValue === undefined || envValue === "") return DEFAULT_ACCOUNTS_ORIGIN;
  const origin = httpsOrigin(envValue);
  if (!origin) {
    console.warn(`VITE_TELO_ACCOUNTS_URL is not an https origin: ${envValue}`);
    return DEFAULT_ACCOUNTS_ORIGIN;
  }
  return origin;
}

export interface AccountsOriginEnvironment {
  desktop: boolean;
  fetch: typeof fetch;
  /** `import.meta.env.VITE_TELO_ACCOUNTS_URL`. */
  buildTimeAccountsUrl: string | undefined;
}

/** Accounts' origin, or null where `/config.json` names none (`accountsUrl:
 *  null`). */
export async function resolveAccountsOrigin(env: AccountsOriginEnvironment): Promise<string | null> {
  if (!env.desktop) {
    const config = await readRuntimeConfig(env.fetch);
    if (config && config.accountsUrl === null) return null;
    if (config) {
      const origin = httpsOrigin(config.accountsUrl);
      if (origin) return origin;
      console.warn("Studio's /config.json names no https accounts origin");
    }
  }
  return buildTimeOrigin(env.buildTimeAccountsUrl);
}
