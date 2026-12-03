/**
 * `TELO_OCI_MIRRORS`: where each registry's `oci://` pulls are asked, in order.
 * Normative: `kernel/specs/registry-mirrors.md`; the vectors every kernel answers
 * are `kernel/registry-mirror-conformance/vectors.json`.
 */
import { directEndpoint, type OciEndpoint } from "@telorun/oci-client";
import { RuntimeError } from "@telorun/sdk";

import { processSetting } from "../../host-env.js";
import { hostAndPort } from "../mirror-address.js";

export const OCI_MIRRORS_SETTING = "TELO_OCI_MIRRORS";

interface RegistryMirrors {
  mirrors: OciEndpoint[];
  direct: boolean;
}

function invalid(reason: string): RuntimeError {
  return new RuntimeError(
    "ERR_OCI_MIRRORS_INVALID",
    `Environment variable ${OCI_MIRRORS_SETTING} is not a list of registry mirrors: ${reason}. ` +
      `Write <registry>=<mirror>,<mirror>[,direct], several entries separated by whitespace, such as ` +
      `"ghcr.io=mirror.example.com,direct *=http://mirror:5000".`,
  );
}

const PREFIX_COMPONENT = /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/;

function mirrorEndpoint(text: string): OciEndpoint | undefined {
  const scheme = /^https?:\/\//.exec(text)?.[0] ?? "https://";
  const rest = (text.startsWith(scheme) ? text.slice(scheme.length) : text).replace(/\/$/, "");
  const slash = rest.indexOf("/");
  const host = hostAndPort(slash === -1 ? rest : rest.slice(0, slash));
  if (host === undefined) return undefined;
  if (slash === -1) return { origin: scheme + host };
  const prefix = rest.slice(slash + 1);
  if (!prefix.split("/").every((component) => PREFIX_COMPONENT.test(component))) return undefined;
  return { origin: scheme + host, prefix };
}

/** The mirrors each registry is pulled through. */
export class OciMirrors {
  constructor(private readonly byRegistry: ReadonlyMap<string, RegistryMirrors>) {}

  /** The endpoints a pull of `registry` asks, in order; a mirror carries the
   *  registry as its namespace. */
  endpointsOf(registry: string): OciEndpoint[] {
    const namespace = registry.toLowerCase();
    const entry = this.byRegistry.get(namespace) ?? this.byRegistry.get("*");
    if (!entry) return [directEndpoint(registry)];
    return [
      ...entry.mirrors.map((mirror) => ({ ...mirror, namespace })),
      ...(entry.direct ? [directEndpoint(registry)] : []),
    ];
  }
}

export function parseOciMirrors(value: string | undefined): OciMirrors {
  const byRegistry = new Map<string, RegistryMirrors>();
  const entries = (value ?? "").split(/[ \t\r\n]+/).filter((entry) => entry !== "");
  entries.forEach((entry, index) => {
    const at = `entry ${index + 1}`;
    // Named by its position alone: what was written may hold a password.
    if (entry.includes("@")) {
      throw invalid(`${at} holds a credential, and a mirror's credentials are read from the Docker configuration under its own host`);
    }
    const equals = entry.indexOf("=");
    if (equals === -1) throw invalid(`${at} names no mirror`);
    const written = entry.slice(0, equals);
    const registry = written === "*" ? "*" : hostAndPort(written);
    if (registry === undefined) throw invalid(`the registry of ${at} is neither a host nor "*"`);
    if (byRegistry.has(registry)) throw invalid(`${at} repeats a registry`);
    const names = entry.slice(equals + 1).split(",");
    const direct = names.at(-1) === "direct";
    if (direct) names.pop();
    if (names.length === 0) throw invalid(`${at} names no mirror`);
    const mirrors = names.map((name, position) => {
      if (name === "direct") throw invalid(`${at} has "direct" before its end`);
      const mirror = mirrorEndpoint(name);
      if (!mirror) throw invalid(`mirror ${position + 1} of ${at} is not [http://|https://]host[:port][/prefix]`);
      return mirror;
    });
    byRegistry.set(registry, { mirrors, direct });
  });
  return new OciMirrors(byRegistry);
}

/** The mirrors the process was started with. Throws `ERR_OCI_MIRRORS_INVALID`. */
export function processOciMirrors(): OciMirrors {
  return parseOciMirrors(processSetting(OCI_MIRRORS_SETTING));
}
