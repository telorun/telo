/**
 * Which modules `telo module register` acts on, and which hubs each goes to:
 * `--hub-url`, else the module's `hubs` (its anchor's, else the ecosystem's),
 * else `TELO_HUB_URL`, else the public hub. `hubs: []` is never, unless the
 * module is named and a hub is too.
 */
import { InvalidAddressError } from "@telorun/service-address";
import { DEFAULT_MANIFEST_FILENAME } from "@telorun/analyzer";
import * as fs from "node:fs";
import * as path from "node:path";
import { EXIT_REFUSED } from "../exit-status.js";
import { readLedger } from "../release/ledger-store.js";
import { resolveTargets } from "../release/targets.js";
import {
  loadWorkspace,
  releaseWorkspaceAt,
  WorkspaceNotFoundError,
  type DiscoveredModule,
  type Workspace,
} from "../release/workspace.js";
import { realPath, WORKSPACE_FILENAME } from "../workspace-marker.js";
import { parseHubAddress, selectHubAddress, type HubAddress } from "./hub-address.js";
import { isRefText, registrationRefOf, UnregistrableRef } from "./registration-ref.js";

export interface SelectedModule {
  /** `null` when the module's destination is unknown. */
  readonly ref: string | null;
  /** The arguments that named the module; none under `--workspace`. */
  readonly given: string[];
  /** The module's workspace path. */
  readonly module: string | null;
  /** The hubs it goes to; `null` when its `hubs: []` leaves it out. */
  readonly hubs: readonly HubAddress[] | null;
  /** Why `ref` is `null`. */
  readonly unresolved?: string;
}

export interface Selection {
  readonly modules: readonly SelectedModule[];
  /** What was dropped from a ref as written. */
  readonly notes: readonly string[];
  /** The workspace file's warnings. */
  readonly warnings: readonly string[];
}

/** Why nothing is registered: 2 for a refused invocation, 1 for a workspace that does not read. */
export class SelectionRefused extends Error {
  constructor(
    message: string,
    readonly exitStatus: number = EXIT_REFUSED,
  ) {
    super(message);
  }
}

export interface SelectionInput {
  readonly targets: readonly string[];
  readonly workspace: boolean;
  readonly hubUrls: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
}

interface ReadWorkspace {
  readonly workspace: Workspace;
  readonly destinationOf: (module: DiscoveredModule) => string | undefined;
  readonly unknownBecause: (module: DiscoveredModule) => string;
}

export function selectRegistrations(input: SelectionInput): Selection {
  const { env, cwd } = input;
  const notes: string[] = [];
  const warnings = new Set<string>();
  const override = input.hubUrls.length > 0 ? uniqueAddresses(input.hubUrls.map((url) => hubAddress(url, "--hub-url"))) : null;
  let fallback: HubAddress | undefined;
  const hubsOf = (module: DiscoveredModule | undefined): readonly HubAddress[] => {
    if (override) return override;
    const declared = module?.settings.hubs;
    if (declared) return declared.map((address) => hubAddress(address, WORKSPACE_FILENAME));
    fallback ??= hubAddress(selectHubAddress(undefined, env), env.TELO_HUB_URL ? "TELO_HUB_URL" : "the default hub");
    return [fallback];
  };

  const read = (found: Workspace): ReadWorkspace => {
    const resolved = resolveTargets(
      found,
      readLedger(found.root),
      env.TELO_OCI_REGISTRY ? { env: env.TELO_OCI_REGISTRY } : {},
    );
    // A refused entry is dropped from the settings, `hubs: []` among them, so nothing is read past an error.
    const diagnostics = [...found.diagnostics, ...resolved.diagnostics.filter((d) => d.code !== "NO_DESTINATION_KNOWN")];
    const errors = diagnostics.filter((d) => d.severity === "error");
    if (errors.length > 0) {
      throw new SelectionRefused(errors.map((d) => `${d.message}  ${d.code}`).join("\n"), 1);
    }
    for (const warning of diagnostics) warnings.add(`${warning.message}  ${warning.code}`);
    return {
      workspace: found,
      destinationOf: (module) => resolved.targets.get(module.key)?.destination,
      unknownBecause: (module) =>
        resolved.diagnostics.find((d) => d.message.startsWith(`${module.key} `))?.message ??
        `${module.key} has no publish destination`,
    };
  };

  const selected = new Map<string, SelectedModule>();
  const add = (
    argument: string | null,
    ref: string | null,
    from: ReadWorkspace | null,
    module: DiscoveredModule | undefined,
  ): void => {
    const key = ref ?? `module:${module!.key}`;
    const held = selected.get(key);
    if (held) {
      if (argument !== null) held.given.push(argument);
      return;
    }
    const never = module?.settings.hubs?.length === 0;
    if (never && argument !== null && !override) {
      throw new SelectionRefused(
        `${argument}: ${module!.key} has 'hubs: []', so it is never registered; to register it anyway, name a hub with --hub-url.`,
      );
    }
    selected.set(key, {
      ref,
      given: argument === null ? [] : [argument],
      module: module?.key ?? null,
      hubs: never && argument === null ? null : hubsOf(module),
      ...(ref === null ? { unresolved: from!.unknownBecause(module!) } : {}),
    });
  };

  if (input.workspace) {
    let found: Workspace;
    try {
      found = loadWorkspace(cwd);
    } catch (error) {
      if (!(error instanceof WorkspaceNotFoundError)) throw error;
      throw new SelectionRefused(`No ${WORKSPACE_FILENAME} found in '${cwd}' or any parent directory; name the modules by ref.`);
    }
    const from = read(found);
    for (const module of found.modules) add(null, from.destinationOf(module) ?? null, from, module);
  } else {
    const around = releaseWorkspaceAt(cwd);
    const here = around ? read(around) : null;
    for (const target of input.targets) {
      if (isRefText(target)) {
        let parsed;
        try {
          parsed = registrationRefOf(target);
        } catch (error) {
          if (!(error instanceof UnregistrableRef)) throw error;
          throw new SelectionRefused(error.message);
        }
        if (parsed.dropped) notes.push(`${parsed.ref}: ${parsed.dropped} dropped; a hub tracks every version`);
        const module = here?.workspace.modules.find((candidate) => here.destinationOf(candidate) === parsed.ref);
        add(target, parsed.ref, here, module);
      } else {
        const manifest = manifestAt(cwd, target);
        const found = releaseWorkspaceAt(path.dirname(manifest));
        const from = found ? read(found) : null;
        const module = from?.workspace.modules.find((candidate) => realPath(candidate.manifestPath) === realPath(manifest));
        if (!module) {
          throw new SelectionRefused(
            `${target} is not a module of a release workspace, so nothing records where it is published; ` +
              "pass its ref (oci://<host>/<repository>).",
          );
        }
        add(target, from!.destinationOf(module) ?? null, from, module);
      }
    }
  }

  return { modules: [...selected.values()], notes, warnings: [...warnings] };
}

function manifestAt(cwd: string, target: string): string {
  let file = path.resolve(cwd, target);
  try {
    if (fs.statSync(file).isDirectory()) file = path.join(file, DEFAULT_MANIFEST_FILENAME);
    fs.statSync(file);
  } catch (error) {
    throw new SelectionRefused(`cannot read ${target}: ${(error as Error).message}`);
  }
  return file;
}

function hubAddress(text: string, from: string): HubAddress {
  try {
    return parseHubAddress(text);
  } catch (error) {
    if (!(error instanceof InvalidAddressError)) throw error;
    // The text is not quoted: it may carry a credential.
    throw new SelectionRefused(`${from} is no hub address: ${error.message}.`);
  }
}

export function uniqueAddresses(hubs: readonly HubAddress[]): HubAddress[] {
  return [...new Map(hubs.map((hub) => [hub.address, hub])).values()];
}
