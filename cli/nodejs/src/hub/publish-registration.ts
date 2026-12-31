/**
 * Registering what `telo publish` pushed, for a workspace module that opted in
 * with `registerOnPublish`. The push alone decides the publish's outcome: every
 * failure here is reported as a registration and never thrown. One budget covers
 * all hubs and all modules of the invocation.
 */
import semver from "semver";
import type { DiscoveredModule } from "../release/workspace.js";
import { parseHubAddress, selectHubAddress } from "./hub-address.js";
import { lookupHubKey } from "./hub-api-key.js";
import { HubCredentialsFile } from "./hub-credentials-file.js";
import { HubError } from "./hub-error.js";
import { HubRegistrar } from "./hub-registrar.js";
import { registrationOf, type Registration, type RegistrationResult } from "./registration.js";
import { processTiming, type RegistrationTiming } from "./registration-timing.js";

export const PUBLISH_REGISTRATION_BUDGET_MS = 60_000;
const ATTEMPTS = 4;
const STATUS_TIMEOUT_MS = 5_000;
const REGISTER_TIMEOUT_MS = 30_000;

export interface PublishRegistrationContext {
  readonly env: NodeJS.ProcessEnv;
  readonly timing: RegistrationTiming;
  /** What requests are sent with; the `TELO_EGRESS` fetch when absent. */
  readonly fetch?: typeof fetch;
}

export interface PublishedModule {
  readonly module: DiscoveredModule;
  /** The destination it was pushed to. */
  readonly ref: string;
  readonly version: string | undefined;
  readonly dryRun: boolean;
}

export class PublishRegistration {
  private left = PUBLISH_REGISTRATION_BUDGET_MS;
  private readonly cancel = new AbortController();
  /** Kept across the invocation's modules, so a hub given up on stays so. */
  private readonly registrars = new Map<string, HubRegistrar>();

  constructor(private readonly context: PublishRegistrationContext = { env: process.env, timing: processTiming }) {}

  /** One entry per hub; none when nothing applies. */
  async register({ module, ref, version, dryRun }: PublishedModule): Promise<Registration[]> {
    const declared = module.settings.hubs;
    if (!module.settings.registerOnPublish || declared?.length === 0) return [];
    // Hubs ignore prereleases.
    if (version !== undefined && semver.prerelease(version) !== null) return [];
    const about = { ref, given: [], module: module.key };

    let addresses: readonly string[];
    try {
      addresses = (declared ?? [selectHubAddress(undefined, this.context.env)]).map((text) => parseHubAddress(text).address);
    } catch (error) {
      return [
        registrationOf(
          { ...about, hub: null },
          unexpected(`TELO_HUB_URL is no hub address: ${(error as Error).message}`),
        ),
      ];
    }

    const onInterrupt = (): void => this.cancel.abort(new Error("registration cancelled"));
    process.once("SIGINT", onInterrupt);
    const started = this.context.timing.now();
    const deadline = started + Math.max(0, this.left);
    try {
      return await Promise.all(
        [...new Set(addresses)].map(async (address) =>
          registrationOf({ ...about, hub: address }, await this.registerAt(address, ref, deadline, dryRun)),
        ),
      );
    } finally {
      this.left -= this.context.timing.now() - started;
      process.removeListener("SIGINT", onInterrupt);
    }
  }

  private async registerAt(address: string, ref: string, deadline: number, dryRun: boolean): Promise<RegistrationResult> {
    let registrar: HubRegistrar;
    try {
      registrar = await this.registrarFor(address, dryRun);
    } catch (error) {
      // No key could be read for the hub: a malformed variable or credential file.
      const code = error instanceof HubError ? `${error.code}: ` : "";
      return {
        outcome: "not-attempted",
        indexing: null,
        error: { code: "api_key_refused", message: `${code}${(error as Error).message}`, temporary: false },
      };
    }
    try {
      // What was just pushed is published, or about to be.
      return await registrar.register(ref, deadline, async () => null);
    } catch (error) {
      return unexpected((error as Error).message);
    }
  }

  private async registrarFor(address: string, dryRun: boolean): Promise<HubRegistrar> {
    const held = this.registrars.get(address);
    if (held) return held;
    const { env, timing, fetch } = this.context;
    const key = parseHubAddress(address).takesKey
      ? await lookupHubKey(address, env, HubCredentialsFile.forUser(env))
      : null;
    const registrar = new HubRegistrar({
      address,
      key: key?.apiKey ?? null,
      policy: {
        dryRun,
        attempts: dryRun ? 1 : ATTEMPTS,
        statusTimeoutMs: STATUS_TIMEOUT_MS,
        registerTimeoutMs: REGISTER_TIMEOUT_MS,
        requestWindowMs: PUBLISH_REGISTRATION_BUDGET_MS,
        waitForRateLimit: true,
        rateLimitIsAttempt: true,
      },
      timing,
      signal: this.cancel.signal,
      ...(fetch ? { fetch } : {}),
    });
    this.registrars.set(address, registrar);
    return registrar;
  }
}

const unexpected = (message: string): RegistrationResult => ({
  outcome: "not-attempted",
  indexing: null,
  error: { code: "hub_answer_unexpected", message, temporary: false },
});
