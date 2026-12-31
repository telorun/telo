/**
 * `telo hub login | logout | status`: the API keys this machine holds for hubs.
 */
import { InvalidAddressError, normalizeAddress } from "@telorun/service-address";
import type { Argv } from "yargs";
import { InputInterrupted, processInterrupts, readAnswerLine, type PromptInput } from "../application-input-prompt.js";
import { EXIT_REFUSED, EXIT_TEMPORARY } from "../exit-status.js";
import { HUB_API_KEY_ENV, readHubApiKeys } from "../hub/hub-api-key.js";
import { HubClient } from "../hub/hub-client.js";
import { HubCredentialsFile, type HubSignIn } from "../hub/hub-credentials-file.js";
import { DEFAULT_HUB_URL, selectHubAddress } from "../hub/hub-address.js";
import { HubError, type HubErrorCode } from "../hub/hub-error.js";
import { isSendableKey } from "../hub/hub-sendable-key.js";
import { confirmHubKey, requireHubSignIn } from "../hub/hub-sign-in.js";
import { output } from "../output.js";
import { personIsAtTerminal } from "../person-at-terminal.js";

const STATUS_CONCURRENCY = 4;

/** What the commands take from their process. */
export interface HubCommandContext {
  readonly env: NodeJS.ProcessEnv;
  readonly input: PromptInput;
  readonly stderr: { isTTY?: boolean };
  /** What requests are sent with; the `TELO_EGRESS` fetch when absent. */
  readonly fetch?: typeof fetch;
}

const processContext = (): HubCommandContext => ({ env: process.env, input: process.stdin, stderr: process.stderr });

interface Problem {
  readonly code: HubErrorCode | null;
  readonly message: string;
}

/** One hub `telo hub status` lists. */
export interface HubSignInStatus {
  readonly address: string;
  readonly credential: "environment" | "sign-in";
  readonly verified: boolean;
  readonly principal: { readonly type: string; readonly id: string } | null;
  readonly keyId: string | null;
  readonly scopes: readonly string[] | null;
  readonly expiresAt: string | null;
  readonly problem?: Problem;
}

function problemOf(error: unknown): Problem & { temporary: boolean } {
  if (error instanceof HubError) return { code: error.code, message: error.message, temporary: error.temporary };
  if (!(error instanceof Error)) throw error;
  return { code: null, message: error.message, temporary: false };
}

function errorLine(message: string, code: string | null): string {
  const { stderr } = output();
  return `${stderr.error("error")}  ${message}${code === null ? "" : `  ${stderr.dim(code)}`}`;
}

/** The address a `login` or `logout` acts on, or `null` having refused the invocation. */
function addressOf(argument: string | undefined, env: NodeJS.ProcessEnv): string | null {
  try {
    return normalizeAddress(selectHubAddress(argument, env));
  } catch (error) {
    if (!(error instanceof InvalidAddressError)) throw error;
    // The text is not quoted: it may carry a credential.
    const from = argument ? "the address given" : "TELO_HUB_URL";
    output().errLine(errorLine(`${from} is no address a hub key is sent to: ${error.message}.`, null));
    process.exitCode = EXIT_REFUSED;
    return null;
  }
}

/** Runs `work` under a signal Ctrl-C aborts. */
async function interruptible(what: string, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const controller = new AbortController();
  const onInterrupt = (): void => controller.abort(new Error(`${what} cancelled`));
  process.once("SIGINT", onInterrupt);
  try {
    await work(controller.signal);
  } finally {
    process.removeListener("SIGINT", onInterrupt);
  }
}

function fail(error: unknown, document: Record<string, unknown>): void {
  const { code, message, temporary } = problemOf(error);
  output().errLine(errorLine(message, code));
  process.exitCode = temporary ? EXIT_TEMPORARY : 1;
  output().emit({ ok: false, ...document, problem: { code, message } });
}

export async function runHubLogin(argv: { address?: string }, context: HubCommandContext = processContext()): Promise<void> {
  const address = addressOf(argv.address, context.env);
  if (address === null) return;
  if (!personIsAtTerminal({ stdin: context.input, stderr: context.stderr })) {
    output().errLine(
      errorLine(`telo hub login asks for the key at a terminal. Without one, set ${HUB_API_KEY_ENV} to '${address}=<key>'.`, null),
    );
    process.exitCode = EXIT_REFUSED;
    return;
  }
  await interruptible("sign-in", async (signal) => {
    try {
      const store = HubCredentialsFile.forUser(context.env);
      if (!store) {
        throw new Error(
          `This machine has no per-user directory to keep a key in (HOME, or LOCALAPPDATA on Windows, is unset); set ${HUB_API_KEY_ENV} instead.`,
        );
      }
      // A file that cannot be read is said before a key is asked for.
      await store.read();
      const hub = new HubClient(address, context.fetch ? { fetch: context.fetch } : {});
      await requireHubSignIn(hub, signal);
      output().errPrompt(`API key for ${address} (its operator issues one): `);
      // A hidden read echoes no line break, cancelled or not.
      const answer = (await readAnswerLine(context.input, true, processInterrupts).finally(() => output().errLine()))?.trim();
      if (!answer) throw new HubError("ERR_HUB_API_KEY_INVALID", "No key was given; nothing changed.");
      if (!isSendableKey(answer)) {
        throw new HubError("ERR_HUB_API_KEY_INVALID", "That is no API key: it holds a space or a character no request can carry. Nothing was sent.");
      }
      const access = await confirmHubKey(hub, answer, signal);
      await store.update(
        (document) => ({
          ...document,
          hubs: {
            ...document.hubs,
            [address]: {
              ...document.hubs[address],
              apiKey: answer,
              keyId: access.keyId,
              expiresAt: access.expiresAt,
              signedInAt: new Date().toISOString(),
            },
          },
        }),
        signal,
      );
      output().errLine(`Signed in to ${address} as ${access.principal.id} (${access.keyId})`);
      output().emit({ ok: true, address, verified: true, ...access });
    } catch (error) {
      fail(asSignInFailure(error, address), { address });
    }
  });
}

function asSignInFailure(error: unknown, address: string): unknown {
  // The reader's own words are about an application's inputs.
  if (error instanceof InputInterrupted) return new Error("sign-in cancelled; nothing changed.");
  if (error instanceof HubError && error.code === "ERR_HUB_UNRECOGNIZED") {
    return new HubError(error.code, `${error.message}. If it is a control plane, sign in with: telo auth login ${address}`, error.temporary);
  }
  return error;
}

export async function runHubLogout(argv: { address?: string }, context: HubCommandContext = processContext()): Promise<void> {
  const address = addressOf(argv.address, context.env);
  if (address === null) return;
  try {
    const store = HubCredentialsFile.forUser(context.env);
    const held: HubSignIn | undefined = store ? (await store.read()).hubs[address] : undefined;
    if (!store || !held) {
      output().errLine(`Not signed in to ${address}; nothing to sign out of.`);
    } else {
      await store.update((document) => ({
        ...document,
        hubs: Object.fromEntries(Object.entries(document.hubs).filter(([key]) => key !== address)),
      }));
      output().errLine(`Signed out of ${address} on this machine.`);
      output().errLine(`  The key ${held.keyId} stays valid there until the hub's operator revokes it.`);
    }
    output().emit({ ok: true, address, signedIn: false });
  } catch (error) {
    fail(error, { address });
  }
}

export async function runHubStatus(context: HubCommandContext = processContext()): Promise<void> {
  await interruptible("status", async (signal) => {
    let environment: ReadonlyMap<string, string>;
    let kept: Readonly<Record<string, HubSignIn>>;
    try {
      environment = readHubApiKeys(context.env);
      kept = (await HubCredentialsFile.forUser(context.env)?.read())?.hubs ?? {};
    } catch (error) {
      fail(error, { hubs: [] });
      // A variable that does not read refuses the invocation.
      if (error instanceof HubError && error.code === "ERR_HUB_API_KEY_INVALID") process.exitCode = EXIT_REFUSED;
      return;
    }

    const addresses = [...new Set([...environment.keys(), ...Object.keys(kept)])].sort();
    const checked: { status: HubSignInStatus; temporary: boolean }[] = [];
    try {
      for (let at = 0; at < addresses.length; at += STATUS_CONCURRENCY) {
        const batch = addresses.slice(at, at + STATUS_CONCURRENCY);
        checked.push(...(await Promise.all(batch.map((address) => checkHub(address, environment.get(address), kept[address], context, signal)))));
      }
    } catch (error) {
      fail(error, { hubs: [] });
      return;
    }

    if (checked.length === 0) {
      output().errLine(`No hub sign-ins. Sign in with \`telo hub login [address]\` (${DEFAULT_HUB_URL} without one), or set ${HUB_API_KEY_ENV}.`);
    }
    for (const { status } of checked) output().errLine(statusLine(status));
    const failed = checked.filter((entry) => !entry.status.verified);
    if (failed.length > 0) process.exitCode = failed.every((entry) => entry.temporary) ? EXIT_TEMPORARY : 1;
    output().emit({ ok: failed.length === 0, hubs: checked.map((entry) => entry.status) });
  });
}

async function checkHub(
  address: string,
  environmentKey: string | undefined,
  signIn: HubSignIn | undefined,
  context: HubCommandContext,
  signal: AbortSignal,
): Promise<{ status: HubSignInStatus; temporary: boolean }> {
  const credential = environmentKey !== undefined ? "environment" : "sign-in";
  const hub = new HubClient(address, context.fetch ? { fetch: context.fetch } : {});
  try {
    await requireHubSignIn(hub, signal);
    const access = await confirmHubKey(hub, environmentKey ?? signIn!.apiKey, signal);
    return { status: { address, credential, verified: true, ...access }, temporary: false };
  } catch (error) {
    signal.throwIfAborted();
    const { code, message, temporary } = problemOf(error);
    // What the sign-in recorded still says which key this is.
    const recorded = credential === "sign-in" ? signIn : undefined;
    return {
      status: {
        address,
        credential,
        verified: false,
        principal: null,
        keyId: recorded?.keyId ?? null,
        scopes: null,
        expiresAt: recorded?.expiresAt ?? null,
        problem: { code, message },
      },
      temporary,
    };
  }
}

function statusLine(status: HubSignInStatus): string {
  const from = status.credential === "environment" ? HUB_API_KEY_ENV : "signed in";
  if (status.problem) return errorLine(`${status.address} (${from}): ${status.problem.message}`, status.problem.code);
  const expiry = status.expiresAt === null ? "" : `, expires ${status.expiresAt}`;
  return `${status.address} (${from}): ${status.principal!.id} (${status.keyId})${expiry}`;
}

export function hubCommand(yargs: Argv): Argv {
  const address = (y: Argv) =>
    y.positional("address", {
      type: "string",
      describe: `The hub's address; TELO_HUB_URL, else ${DEFAULT_HUB_URL}, when left out`,
    });
  return yargs.command(
    "hub <subcommand>",
    "Sign in and out of hubs",
    (y) =>
      y
        .command("login [address]", "Ask for a hub's API key, confirm it with the hub and keep it", address, async (argv) => {
          await runHubLogin(argv as { address?: string });
        })
        .command("logout [address]", "Forget a hub's key on this machine", address, async (argv) => {
          await runHubLogout(argv as { address?: string });
        })
        .command(
          "status",
          "List every hub this machine has a key for, each confirmed with it",
          (yy) => yy,
          async () => {
            await runHubStatus();
          },
        )
        .demandCommand(1, "Specify a hub subcommand (login, logout, status)")
        .epilogue("Announce published modules to a hub with `telo module register`; search one with `telo search`."),
    () => {},
  );
}
