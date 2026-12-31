/**
 * A ref as a hub records it. A hub tracks every version of a module by itself,
 * so what names one is dropped here: an older hub would record it as a module of
 * its own.
 */
import { isHttpsModuleRef, isOciRef, parseOciRef, splitIntegrity } from "@telorun/analyzer";

export interface RegistrationRef {
  readonly ref: string;
  /** What was dropped from the text, or `null`. */
  readonly dropped: string | null;
}

/** `text` is no ref a hub takes. */
export class UnregistrableRef extends Error {}

/** Whether `text` is written as a ref rather than a path. */
export function isRefText(text: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text);
}

export function registrationRefOf(text: string): RegistrationRef {
  const { base, integrity } = splitIntegrity(text);
  const pin = integrity === undefined ? null : "pin";
  if (isHttpsModuleRef(text)) return { ref: base, dropped: pin };
  if (!isOciRef(text)) {
    throw new UnregistrableRef(`'${text}' is no ref a hub takes: write oci://<host>/<path> or https://<host>/<path>`);
  }
  let parsed;
  try {
    parsed = parseOciRef(text);
  } catch (error) {
    throw new UnregistrableRef((error as Error).message);
  }
  if (parsed.path !== undefined) {
    throw new UnregistrableRef(`'${text}' names a module shipped inside another module's artifact; register that module`);
  }
  const ref = `oci://${parsed.host}/${parsed.repo}`;
  const version = base.length > ref.length ? parsed.reference : null;
  const named = version === null ? null : `${version.startsWith("sha256:") ? "digest" : "version"} ${version}`;
  return { ref, dropped: [named, pin].filter(Boolean).join(" and ") || null };
}
