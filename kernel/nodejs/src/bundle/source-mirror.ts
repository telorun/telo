/**
 * `TELO_SOURCE_MIRROR`: the base URL `sources:` downloads are asked of instead of
 * their upstream. Normative: `kernel/specs/registry-mirrors.md` §4.
 */
import { RuntimeError } from "@telorun/sdk";

import { processSetting } from "../host-env.js";
import { hostAndPort } from "../transports/mirror-address.js";

export const SOURCE_MIRROR_SETTING = "TELO_SOURCE_MIRROR";

function invalid(reason: string): RuntimeError {
  return new RuntimeError(
    "ERR_SOURCE_MIRROR_INVALID",
    `Environment variable ${SOURCE_MIRROR_SETTING} is not a base URL: ${reason}. ` +
      `Write http://host[:port][/path] or https://host[:port][/path].`,
  );
}

/** A base URL source downloads go through. */
export class SourceMirror {
  constructor(
    /** The base as it was written. */
    readonly base: string,
    /** `<scheme>://<host>[:<port>]`. */
    readonly origin: string,
  ) {}

  /** The request for the upstream `url`. */
  requestFor(url: string): string {
    const encoded = encodeURIComponent(url).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return `${this.base}?url=${encoded}`;
  }

  /** Whether `url` is asked of the mirror itself. */
  holds(url: string): boolean {
    const parsed = new URL(url);
    return parsed.username === "" && parsed.password === "" && parsed.origin === new URL(this.origin).origin;
  }
}

export function parseSourceMirror(value: string | undefined): SourceMirror | undefined {
  if (value === undefined || value === "") return undefined;
  if (value.includes("@")) throw invalid("it holds a credential");
  const scheme = /^https?:\/\//.exec(value)?.[0];
  if (scheme === undefined) throw invalid('it does not start with "http://" or "https://"');
  const rest = value.slice(scheme.length);
  const slash = rest.indexOf("/");
  const path = slash === -1 ? "" : rest.slice(slash);
  const host = hostAndPort(slash === -1 ? rest : rest.slice(0, slash));
  if (host === undefined) throw invalid("it names no host");
  if (!/^[A-Za-z0-9/._~%-]*$/.test(path)) {
    throw invalid("its path holds a character other than letters, digits and / . _ ~ % -");
  }
  return new SourceMirror(value, scheme + host);
}

/** The mirror the process was started with. Throws `ERR_SOURCE_MIRROR_INVALID`. */
export function processSourceMirror(): SourceMirror | undefined {
  return parseSourceMirror(processSetting(SOURCE_MIRROR_SETTING));
}
