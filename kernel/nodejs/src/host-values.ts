import { PUBLIC_URL_HOST_VALUES, SECRET_SEED_HOST_VALUE, STATE_DIR_HOST_VALUE } from "@telorun/analyzer";
import { CLOCK_START_HOST_VALUE } from "./kernel-clock.js";
import { HEALTH_LISTEN_HOST_VALUE } from "./readiness-listener.js";

/** The absolute path of the desktop-host helper binary `telo run` uses as it is;
 *  a test and development seam, read by the CLI and hidden like every host value. */
export const DESKTOP_HELPER_HOST_VALUE = "TELO_HOST_DESKTOP_HELPER";

/** The directory the desktop host keeps its lock, port, webview store, window
 *  state and seed in, in place of the application's per-user directory; read by
 *  the CLI only when supplied. */
export const DESKTOP_STATE_DIR_HOST_VALUE = "TELO_HOST_DESKTOP_STATE_DIR";

/**
 * The HOST VALUES — what a host sets for the kernel to answer kernel-declared
 * need types from, the instant its clock starts at, and the address it answers readiness on. They are the kernel's to read: hidden from every controller,
 * and never inherited by a started child application, which is a root of its
 * own. Exactly these names, never the whole `TELO_HOST_*` prefix — the
 * container-engine values must still reach a child.
 */
export const KERNEL_HOST_VALUES: readonly string[] = [
  ...PUBLIC_URL_HOST_VALUES,
  STATE_DIR_HOST_VALUE,
  SECRET_SEED_HOST_VALUE,
  DESKTOP_HELPER_HOST_VALUE,
  DESKTOP_STATE_DIR_HOST_VALUE,
  CLOCK_START_HOST_VALUE,
  HEALTH_LISTEN_HOST_VALUE,
];

/** The environment a started child application inherits: without the host
 *  values, which answer the parent's needs and never the child's. */
export function withoutHostValues(env: Record<string, string | undefined>): Record<string, string | undefined> {
  if (!KERNEL_HOST_VALUES.some((name) => name in env)) return env;
  const out = { ...env };
  for (const name of KERNEL_HOST_VALUES) delete out[name];
  return out;
}
