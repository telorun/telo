import type { Argv } from "yargs";

import { normalizeAddress } from "@telorun/deploy-protocol";
import { defaultDeployAccess, type DeployAccess } from "../deploy/control-plane-connection.js";
import { controlPlaneStatuses, isSignInCode, loginToControlPlane, logoutOfControlPlane, signInLine, type ControlPlaneSignInStatus } from "../deploy/control-plane-sign-in.js";
import { terminalPrompts } from "../deploy/deploy-prompts.js";
import { DeployError } from "../deploy/deploy-error.js";
import { reportFailure } from "../deploy/deploy-report.js";
import { HubCredentialsFile } from "../hub/hub-credentials-file.js";
import { answersAsHub } from "../hub/hub-sign-in.js";
import { outErrLine, output } from "../output.js";
import { defaultCliServices, type CliServices } from "../share/cli-services.js";
import { SignInError } from "../sign-in/sign-in-error.js";
import { accountLabel, showSignInEvent, signInAtTerminal, signInErrorLines } from "../sign-in/sign-in-session.js";
import type { SignInStatus } from "../sign-in/runner-sign-in.js";

/** Reports a failure on stderr, and fails the command. */
function fail(error: SignInError): void {
  for (const line of signInErrorLines(output().stderr.error("error"), error.code, error.message, error.hints)) outErrLine(line);
  process.exitCode = 1;
}

function printSignedIn(status: SignInStatus): void {
  outErrLine(`Signed in to ${status.issuer} as ${accountLabel(status.account!)}`);
  if (status.resources) outErrLine(`  cloud ${status.resources.cloud}`);
}

/** `telo auth login` (and `telo login`): signs this machine in to Telo Cloud, or — given a sign-in code or an address — to a control plane. */
export async function runAuthLogin(argv: { deviceCode?: boolean; target?: string }, services: CliServices, access?: DeployAccess): Promise<void> {
  if (argv.target !== undefined) return runControlPlaneLogin(argv.target, argv.deviceCode === true, access ?? defaultDeployAccess(process.env, services.signIn));
  try {
    const status = await signInAtTerminal(services.signIn, argv.deviceCode ? { deviceCode: true } : {});
    output().emit(status);
  } catch (error) {
    if (!(error instanceof SignInError)) throw error;
    fail(error);
    output().emit({
      ok: false,
      signedIn: await recordStored(services),
      issuer: services.signIn.issuer,
      account: null,
      resources: null,
      verified: false,
      problem: { code: error.code ?? null, message: error.message },
    });
  }
}

async function runControlPlaneLogin(target: string, deviceCode: boolean, access: DeployAccess): Promise<void> {
  const controller = new AbortController();
  const onInterrupt = (): void => controller.abort(new Error("login cancelled"));
  process.once("SIGINT", onInterrupt);
  try {
    const { replacedDeployToken, ...status } = await loginToControlPlane(target, {
      access,
      prompts: terminalPrompts(),
      deviceCode,
      replacesDeployToken: true,
      onEvent: showSignInEvent,
      signal: controller.signal,
    });
    outErrLine(signInLine(status));
    if (replacedDeployToken) outErrLine("  the deploy token kept for it is no longer used here; it stays valid until it is revoked");
    output().emit({ ok: true, ...status });
  } catch (error) {
    reportFailure(await namingHub(error, target, controller.signal), { address: target.startsWith("tsc_") ? null : target, verified: false });
  } finally {
    process.removeListener("SIGINT", onInterrupt);
  }
}

/** A refusal of an address that is no control plane, naming the command that signs in to it when it is a hub. */
async function namingHub(error: unknown, target: string, signal: AbortSignal): Promise<unknown> {
  if (!(error instanceof DeployError) || error.code !== "ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED" || isSignInCode(target)) return error;
  const address = normalizeAddress(target);
  if (!(await answersAsHub(address, signal))) return error;
  return new DeployError(error.code, `${address} is a hub, not a control plane; nothing was sent to it. Sign in with: telo hub login ${address}`, error.details);
}

/** Whether a sign-in is stored; `false` when the store cannot be read. */
async function recordStored(services: CliServices): Promise<boolean> {
  try {
    return await services.signIn.hasSignIn();
  } catch {
    return false;
  }
}

/** `telo auth logout` (and `telo logout`): revokes the sign-in at accounts and forgets it here; given an address, forgets the sign-in to that control plane. */
export async function runAuthLogout(services: CliServices, address?: string, access?: DeployAccess): Promise<void> {
  if (address !== undefined) {
    try {
      const result = await logoutOfControlPlane(address, access ?? defaultDeployAccess(process.env, services.signIn), AbortSignal.timeout(30_000));
      if (!result.forgotten) outErrLine(`Not signed in to ${result.address}; nothing to sign out of.`);
      else outErrLine(`Signed out of ${result.address} on this machine.`);
      for (const warning of result.warnings) outErrLine(`${output().stderr.warn("warning")}  ${warning}`);
      if (!result.forgotten && (await answersAsHub(result.address))) {
        outErrLine(`${result.address} is a hub; to forget its key: telo hub logout ${result.address}`);
      }
      if (result.revoke) outErrLine(`  The token itself stays valid there until it is revoked: ${result.revoke}`);
      output().emit({ ok: true, address: result.address, signedIn: false });
    } catch (error) {
      reportFailure(error, { address, signedIn: null });
    }
    return;
  }
  const controller = new AbortController();
  const onInterrupt = (): void => controller.abort(new SignInError(undefined, "logout cancelled"));
  process.once("SIGINT", onInterrupt);
  try {
    const result = await services.signIn.logout({ signal: controller.signal });
    if (result.outcome === "not-signed-in") {
      outErrLine(`Not signed in to ${result.issuer}; nothing to sign out of.`);
      output().emit({ ok: true, signedIn: false, issuer: result.issuer });
    } else if (result.outcome === "signed-out") {
      outErrLine(`Signed out of ${result.issuer} (was ${accountLabel(result.account)})`);
      output().emit({ ok: true, signedIn: false, issuer: result.issuer });
    } else {
      fail(result.error);
      output().emit({ ok: false, signedIn: false, issuer: result.issuer, problem: { code: result.error.code, message: result.error.message } });
    }
  } catch (error) {
    if (!(error instanceof SignInError)) throw error;
    fail(error);
    output().emit({ ok: false, signedIn: await recordStored(services), issuer: services.signIn.issuer, problem: { code: error.code ?? null, message: error.message } });
  } finally {
    process.removeListener("SIGINT", onInterrupt);
  }
}

/** `telo auth status`: the signed-in account and what it covers, confirmed with accounts; then each control plane signed in to, confirmed with it. */
export async function runAuthStatus(services: CliServices, access: DeployAccess = defaultDeployAccess(process.env, services.signIn)): Promise<void> {
  const controller = new AbortController();
  const onInterrupt = (): void => controller.abort(new SignInError(undefined, "status cancelled"));
  process.once("SIGINT", onInterrupt);
  try {
    const status = await services.signIn.status({ signal: controller.signal });
    let controlPlanes: ControlPlaneSignInStatus[];
    try {
      controlPlanes = await controlPlaneStatuses(access, controller.signal);
    } catch (error) {
      if (!(error instanceof Error) || controller.signal.aborted) throw error;
      controlPlanes = [];
      outErrLine(`${output().stderr.error("error")}  ${error.message}`);
      process.exitCode = 1;
    }
    output().emit({ ...status, controlPlanes: controlPlanes.map(({ address, verified, role, principal, problem }) => ({ address, verified, role, ...(principal ? { principal } : {}), ...(problem ? { problem } : {}) })) });
    for (const controlPlane of controlPlanes) outErrLine(signInLine(controlPlane));
    if (status.signedIn) printSignedIn(status);
    else outErrLine(`Not signed in to ${status.issuer}`);
    if (status.problem) {
      const label = status.ok ? output().stderr.warn("warning") : output().stderr.error("error");
      for (const line of signInErrorLines(label, status.problem.code ?? undefined, status.problem.message)) outErrLine(line);
    }
    if (!status.signedIn) outErrLine("  run: telo auth login");
    await pointToHubSignIns(access);
    if (!status.ok) process.exitCode = 1;
  } catch (error) {
    if (!(error instanceof SignInError)) throw error;
    fail(error);
  } finally {
    process.removeListener("SIGINT", onInterrupt);
  }
}

/** Says that hub keys are listed elsewhere, when one is kept. The command's document and status are not theirs. */
async function pointToHubSignIns(access: DeployAccess): Promise<void> {
  if (!access.credentials) return;
  try {
    const { hubs } = await new HubCredentialsFile(access.credentials.directory).read();
    if (Object.keys(hubs).length > 0) outErrLine("Hub sign-ins: telo hub status");
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    outErrLine(`${output().stderr.warn("warning")}  ${error.message}`);
  }
}

/** One definition per verb, registered under `telo auth` and, as its alias, at the top level. */
function loginDefinition(services: CliServices) {
  return {
    command: "login [target]",
    describe: "Sign in to Telo Cloud, or to a control plane",
    builder: (yargs: Argv) =>
      yargs
        .positional("target", {
          type: "string",
          describe: "A sign-in code (tsc_…, which `telo-control-plane sign-in` prints) or a control plane's address; Telo Cloud when left out",
        })
        .option("runner", { type: "string", hidden: true, describe: "Removed: `telo auth login <address>` signs in to a control plane." })
        .option("device-code", {
          type: "boolean",
          default: false,
          describe: "Sign in with a code entered in any browser, instead of opening one here. Chosen on its own over SSH and where no display is found.",
        })
        .check((argv) => {
          if (argv.runner !== undefined) throw new Error("--runner was removed: `telo auth login <address>` signs in to a control plane");
          return true;
        }),
    handler: async (argv: unknown) => {
      await runAuthLogin(argv as { deviceCode?: boolean; target?: string }, services);
    },
  };
}

function logoutDefinition(services: CliServices) {
  return {
    command: "logout [address]",
    describe: "Sign out of Telo Cloud, or of a control plane",
    builder: (yargs: Argv) =>
      yargs.positional("address", {
        type: "string",
        describe:
          "A control plane's address: its sign-in is forgotten on this machine, and its token stays valid there until revoked. When left out, the sign-in to Telo Cloud is revoked at accounts and forgotten here.",
      }),
    handler: async (argv: unknown) => {
      await runAuthLogout(services, (argv as { address?: string }).address);
    },
  };
}

export function authCommand(services: CliServices = defaultCliServices()): (yargs: Argv) => Argv {
  return (yargs) =>
    yargs.command(
      "auth <subcommand>",
      "Sign in and out of Telo Cloud and control planes",
      (y) =>
        y
          .command(loginDefinition(services))
          .command(logoutDefinition(services))
          .command(
            "status",
            "Show who is signed in and what the sign-in covers, confirmed with accounts and with each control plane",
            (yy) => yy,
            async () => {
              await runAuthStatus(services);
            },
          )
          .demandCommand(1, "Specify an auth subcommand (login, logout, status)"),
      () => {},
    );
}

/** `telo login`: `telo auth login` under a shorter name. */
export function loginCommand(services: CliServices = defaultCliServices()): (yargs: Argv) => Argv {
  return (yargs) => yargs.command(loginDefinition(services));
}

/** `telo logout`: `telo auth logout` under a shorter name. */
export function logoutCommand(services: CliServices = defaultCliServices()): (yargs: Argv) => Argv {
  return (yargs) => yargs.command(logoutDefinition(services));
}
