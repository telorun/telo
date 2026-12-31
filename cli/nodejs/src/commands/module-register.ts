/**
 * `telo module register`: tells hubs about published modules. Hubs run side by
 * side, each with its own requests, rate limit and key; the status is read
 * before anything is registered, so a second run sends nothing.
 */
import { tryParseDurationMs } from "@telorun/sdk";
import type { Argv } from "yargs";
import { EXIT_REFUSED, EXIT_TEMPORARY } from "../exit-status.js";
import type { HubAddress } from "../hub/hub-address.js";
import { lookupHubKey, readHubApiKeys, type HubKey } from "../hub/hub-api-key.js";
import { HubCredentialsFile } from "../hub/hub-credentials-file.js";
import { HubError } from "../hub/hub-error.js";
import { eachAtMost, HubRegistrar, type RegistrarPolicy } from "../hub/hub-registrar.js";
import { publicationCheck } from "../hub/publication-check.js";
import {
  registrationOf,
  unreadablePackageHint,
  type Registration,
  type RegistrationResult,
} from "../hub/registration.js";
import {
  selectRegistrations,
  SelectionRefused,
  uniqueAddresses,
  type SelectedModule,
} from "../hub/registration-selection.js";
import { processTiming, type RegistrationTiming } from "../hub/registration-timing.js";
import { output } from "../output.js";

const DEFAULT_WAIT = "15m";
const CONCURRENCY = 4;
const ATTEMPTS = 4;
const REQUEST_TIMEOUT_MS = 30_000;
const REQUEST_WINDOW_MS = 120_000;

export interface ModuleRegisterArguments {
  modules?: string[];
  workspace?: boolean;
  /** Every `--hub-url` occurrence; yargs yields one string for a single use. */
  hubUrl?: string | string[];
  wait?: boolean;
  timeout?: string;
  dryRun?: boolean;
}

/** What the command takes from its process. */
export interface ModuleRegisterContext {
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly timing: RegistrationTiming;
  /** What requests are sent with; the `TELO_EGRESS` fetch when absent. */
  readonly fetch?: typeof fetch;
}

const processContext = (): ModuleRegisterContext => ({ env: process.env, cwd: process.cwd(), timing: processTiming });

/** One hub's part of the run. */
interface HubRun {
  readonly hub: HubAddress;
  readonly key: HubKey | null;
  readonly registrar: HubRegistrar;
  results: Map<string, RegistrationResult>;
}

function refuse(message: string, status: number = EXIT_REFUSED): void {
  const { stderr } = output();
  output().errLine(`${stderr.error("error")}  ${message}`);
  process.exitCode = status;
}

export async function runModuleRegister(
  argv: ModuleRegisterArguments,
  context: ModuleRegisterContext = processContext(),
): Promise<void> {
  const targets = argv.modules ?? [];
  const dryRun = argv.dryRun ?? false;
  if (targets.length > 0 === (argv.workspace ?? false)) {
    return refuse("name the modules to register, by ref or path, or pass --workspace for every module of the workspace; not both.");
  }
  if (argv.wait && dryRun) return refuse("--wait cannot be combined with --dry-run, which registers nothing.");
  if (argv.timeout !== undefined && !argv.wait) return refuse("--timeout bounds --wait; pass both or neither.");
  const timeout = tryParseDurationMs(argv.timeout ?? DEFAULT_WAIT);
  if (timeout === null || timeout <= 0) return refuse("--timeout takes a duration such as 90s, 15m or 1h.");

  let selection;
  try {
    readHubApiKeys(context.env);
    selection = selectRegistrations({
      targets,
      workspace: argv.workspace ?? false,
      hubUrls: argv.hubUrl === undefined ? [] : [argv.hubUrl].flat(),
      env: context.env,
      cwd: context.cwd,
    });
  } catch (error) {
    if (error instanceof HubError) return refuse(`${error.message}  ${error.code}`);
    const status = error instanceof SelectionRefused ? error.exitStatus : 1;
    refuse((error as Error).message, status);
    if (status !== EXIT_REFUSED) output().emit({ ok: false, dryRun, hubs: [], registrations: [] });
    return;
  }

  const cancel = new AbortController();
  const onInterrupt = (): void => cancel.abort(new Error("registration cancelled"));
  process.once("SIGINT", onInterrupt);
  try {
    const run = { dryRun, wait: argv.wait ?? false, timeout, workspace: argv.workspace ?? false };
    await register(selection, run, context, cancel.signal);
  } finally {
    process.removeListener("SIGINT", onInterrupt);
  }
}

async function register(
  selection: ReturnType<typeof selectRegistrations>,
  options: { dryRun: boolean; wait: boolean; timeout: number; workspace: boolean },
  context: ModuleRegisterContext,
  signal: AbortSignal,
): Promise<void> {
  const { timing } = context;
  const deadline = options.wait ? timing.now() + options.timeout : Number.POSITIVE_INFINITY;
  const policy: RegistrarPolicy = {
    dryRun: options.dryRun,
    attempts: ATTEMPTS,
    statusTimeoutMs: REQUEST_TIMEOUT_MS,
    registerTimeoutMs: REQUEST_TIMEOUT_MS,
    requestWindowMs: REQUEST_WINDOW_MS,
    waitForRateLimit: options.wait,
    rateLimitIsAttempt: false,
  };
  const chosen = uniqueAddresses(selection.modules.flatMap((module) => module.hubs ?? []));
  const runs: HubRun[] = [];
  try {
    const credentials = HubCredentialsFile.forUser(context.env);
    for (const hub of chosen) {
      const key = hub.takesKey ? await lookupHubKey(hub.address, context.env, credentials) : null;
      const registrar = new HubRegistrar({
        address: hub.address,
        key: key?.apiKey ?? null,
        policy,
        timing,
        signal,
        ...(context.fetch ? { fetch: context.fetch } : {}),
      });
      runs.push({ hub, key, registrar, results: new Map() });
    }
  } catch (error) {
    refuse((error as Error).message, 1);
    output().emit({ ok: false, dryRun: options.dryRun, hubs: [], registrations: [] });
    return;
  }

  // Said before anything is sent.
  for (const warning of selection.warnings) output().errLine(`${output().stderr.warn("warning")}  ${warning}`);
  for (const note of selection.notes) output().errLine(note);
  for (const run of runs) {
    const credential = run.key === null ? "anonymous" : run.key.source === "sign-in" ? "signed in" : "TELO_HUB_API_KEY";
    output().errLine(`${run.hub.address} (${credential})`);
  }

  const checks = new Map<string, Promise<RegistrationResult | null>>();
  /** The status each registry that denied access answered, by ref. */
  const denials = new Map<string, number>();
  // A module named by ref or path is judged by the hub alone.
  const published = (ref: string): Promise<RegistrationResult | null> => {
    if (!options.workspace) return Promise.resolve(null);
    let check = checks.get(ref);
    if (!check) checks.set(ref, (check = publicationCheck(ref, signal, (status) => denials.set(ref, status))));
    return check;
  };
  const jobs = (run: HubRun): string[] =>
    selection.modules.flatMap((module) =>
      module.ref !== null && module.hubs?.some((hub) => hub.address === run.hub.address) ? [module.ref] : [],
    );
  const total = runs.reduce((sum, run) => sum + jobs(run).length, 0);
  let done = 0;

  await Promise.all(
    runs.map(async (run) => {
      await eachAtMost(CONCURRENCY, jobs(run), async (ref) => {
        run.results.set(ref, await run.registrar.register(ref, deadline, () => published(ref)));
        output().progress(`registering ${++done}/${total}`);
      });
      if (!options.wait) return;
      const known = new Map(
        [...run.results].filter(([, result]) => result.outcome === "registered" || result.outcome === "already-registered"),
      );
      for (const [ref, result] of await run.registrar.awaitIndexing(known, deadline, CONCURRENCY)) {
        run.results.set(ref, result);
      }
    }),
  );

  const registrations = selection.modules.flatMap((module) => registrationsOf(module, runs));
  report(registrations, runs, denials, options.wait);
  const failures = registrations.filter((entry) => !entry.ok);
  if (signal.aborted) {
    refuse("registration cancelled.", 1);
  } else if (failures.length > 0) {
    process.exitCode = failures.every((entry) => entry.error?.temporary) ? EXIT_TEMPORARY : 1;
  }
  output().emit({
    ok: failures.length === 0 && !signal.aborted,
    dryRun: options.dryRun,
    hubs: runs.map((run) => ({
      address: run.hub.address,
      credential: run.key?.source ?? null,
      retryAfter: run.registrar.retryAfter,
    })),
    registrations,
  });
}

function registrationsOf(module: SelectedModule, runs: readonly HubRun[]): Registration[] {
  const about = { ref: module.ref, given: module.given, module: module.module };
  if (module.hubs === null) {
    return [registrationOf({ ...about, hub: null }, { outcome: "no-hub", indexing: null, error: null })];
  }
  return module.hubs.map((hub) => {
    const result: RegistrationResult =
      module.ref === null
        ? {
            outcome: "failed",
            indexing: null,
            error: { code: "destination_unknown", message: module.unresolved!, temporary: false },
          }
        : runs.find((run) => run.hub.address === hub.address)!.results.get(module.ref)!;
    return registrationOf({ ...about, hub: hub.address }, result);
  });
}

function report(
  registrations: readonly Registration[],
  runs: readonly HubRun[],
  denials: ReadonlyMap<string, number>,
  waited: boolean,
): void {
  const out = output();
  const width = Math.max(0, ...registrations.map((entry) => (entry.ref ?? entry.module ?? "").length));
  const hubWidth = Math.max(0, ...registrations.map((entry) => entry.hub?.length ?? 0));
  for (const entry of registrations) {
    const named = (entry.ref ?? entry.module ?? "").padEnd(width);
    const start = `  ${entry.outcome.replace(/-/g, " ").padEnd(18)}  ${named}`;
    if (!entry.ok) {
      const why = entry.error ? `  ${entry.error.message}  ${out.stderr.dim(entry.error.code)}` : "";
      out.errLine(`${start}  ${entry.hub}${why}`);
      continue;
    }
    out.line(`${start}  ${(entry.hub ?? "").padEnd(hubWidth)}  ${entry.indexing?.status ?? ""}`.trimEnd());
  }
  for (const entry of registrations) {
    if (waited || !entry.ok || entry.indexing?.status !== "failed") continue;
    out.errLine(
      `${out.stderr.warn("warning")}  ${entry.hub} failed to index ${entry.ref}` +
        `${entry.indexing.error ? `: ${entry.indexing.error}` : ""}. It reads it again by itself.`,
    );
  }
  for (const [ref, status] of denials) {
    const host = new URL(ref).host;
    out.errLine(
      `${out.stderr.warn("warning")}  ${ref} was left out: ${host} denied access to it (${status}), so it is either ` +
        "not published or private. If it is published, make its package public so a hub can read it. " +
        `Signed in to ${host} (docker login ${host}), this command may tell the two apart.`,
    );
  }
  const rejected = registrations.flatMap((entry) => (entry.error?.code === "module_rejected" ? [entry.ref!] : []));
  for (const ref of new Set(rejected)) out.errLine(unreadablePackageHint(ref));
  for (const run of runs) {
    const limited = registrations.some((entry) => entry.hub === run.hub.address && entry.error?.code === "rate_limited");
    if (!limited) continue;
    const retry = run.registrar.retryAfter === null ? "" : ` for ${run.registrar.retryAfter} s`;
    out.errLine(
      `${run.hub.address} is limiting registrations from this machine${retry}. ` +
        `${waited ? "Wait longer with --timeout" : "Wait it out with --wait"}, or raise the limit with a key: telo hub login ${run.hub.address}, or TELO_HUB_API_KEY.`,
    );
  }
}

export function moduleRegisterCommand(yargs: Argv): Argv {
  return yargs.command(
    "register [modules..]",
    "Announce published modules to a hub, so search finds them",
    (y) =>
      y
        .positional("modules", {
          type: "string",
          array: true,
          describe: "Refs (oci://host/repo, https://…) or paths of release workspace modules",
        })
        .option("workspace", {
          type: "boolean",
          default: false,
          describe: "Every module of the release workspace at or above the working directory",
        })
        .option("hub-url", {
          type: "string",
          requiresArg: true,
          describe: "Hub to register with, repeatable; else the module's hubs, TELO_HUB_URL, https://telo.sh",
        })
        .option("wait", {
          type: "boolean",
          default: false,
          describe: "Stay until every hub has indexed the modules, waiting out rate limits",
        })
        .option("timeout", {
          type: "string",
          requiresArg: true,
          describe: `How long --wait waits; ${DEFAULT_WAIT} by default`,
        })
        .option("dry-run", { type: "boolean", default: false, describe: "Read statuses, register nothing" }),
    async (argv) => {
      await runModuleRegister(argv as ModuleRegisterArguments);
    },
  );
}
