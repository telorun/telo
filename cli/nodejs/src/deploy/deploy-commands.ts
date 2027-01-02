import { output } from "../output.js";
import type { CliServices } from "../share/cli-services.js";
import { defaultDeployAccess, type DeployAccess } from "./control-plane-connection.js";
import { logs, instantOf } from "./deploy-logs.js";
import { cancelDeployment, listDeployments, NOTHING_TO_SCALE, redeploy, replicasProblem, restart, rollback, scale, showDeployment, suspendOrResume } from "./deploy-operations.js";
import { tokensCommand, trustsCommand } from "./deploy-access-grants.js";
import { addressesCommand, domainsCommand } from "./deploy-addresses.js";
import { appsCommand } from "./deploy-apps.js";
import { projectsCommand } from "./deploy-projects.js";
import { promote } from "./deploy-promote.js";
import { terminalPrompts } from "./deploy-prompts.js";
import { runReported } from "./deploy-report.js";
import { withApp, withStage, type DeployArgv, type DeployCommandContext, type DeployCommandRegistration } from "./deploy-command-options.js";
import { DeploySession, type DeployGlobals } from "./deploy-session.js";
import { stagesCommand } from "./deploy-stages.js";
import { status } from "./deploy-status.js";
import { targetsCommand } from "./deploy-targets.js";
import { needsCommand, variablesCommand } from "./deploy-values.js";
import { volumesCommand } from "./deploy-volumes.js";
import { claimsCommand } from "./deploy-claims.js";
import { offeringsCommand } from "./deploy-offerings.js";
import { invitationsCommand } from "./deploy-invitations.js";
import { membersCommand } from "./deploy-members.js";
import { teloFlagProblem } from "./deploy-telo.js";

/**
 * The human half of `telo deploy`: every command but deploying itself, registered from one table.
 * A command added later is one more registration here; what it is handed — the session deciding
 * control plane, project, stage and app, the terminal's prompts, the reporting of what it refuses —
 * is the same for all of them.
 */

export { withApp, withStage, type DeployArgv, type DeployCommandContext, type DeployCommandRegistration } from "./deploy-command-options.js";

export function deployContext(services: CliServices, accessOf: (env: NodeJS.ProcessEnv) => DeployAccess = (env) => defaultDeployAccess(env, services.signIn)): DeployCommandContext {
  return {
    session: (argv) => {
      const globals: DeployGlobals = {
        ...(argv.project !== undefined ? { project: argv.project } : {}),
        ...(argv.controlPlane !== undefined ? { controlPlane: argv.controlPlane } : {}),
        ...(argv.stage !== undefined ? { stage: argv.stage } : {}),
      };
      return new DeploySession(globals, accessOf(process.env));
    },
    prompts: () => terminalPrompts(),
    run: (work, envelope = {}) => runReported(work, envelope),
  };
}

const status_: DeployCommandRegistration = (yargs, context) =>
  yargs.command(
    "status [app]",
    "Show which stages are up to date, behind, ahead or different from this checkout",
    (y) =>
      withStage(withApp(y))
        .option("all-stages", { type: "boolean", default: false, describe: "Every stage of the project, not only one" })
        .option("exit-code", { type: "boolean", default: false, describe: "Exit 1 when a stage is behind" }),
    (argv) =>
      context.run(() =>
        status(argv.app as string | undefined, { allStages: argv.allStages as boolean, exitCode: argv.exitCode as boolean }, { session: context.session(argv as DeployArgv) }),
      ),
  );

const logs_: DeployCommandRegistration = (yargs, context) =>
  yargs.command(
    "logs [app]",
    "Print what the app's instances write",
    (y) =>
      withStage(withApp(y))
        .option("follow", { alias: "f", type: "boolean", default: false, describe: "Keep printing what is written after the backlog" })
        .option("since", { type: "string", requiresArg: true, describe: "From this instant (RFC 3339), or this long ago (30s, 10m, 2h, 1d)" })
        .option("until", { type: "string", requiresArg: true, describe: "Until this instant (RFC 3339), or this long ago; not with --follow" })
        .option("tail", { type: "number", requiresArg: true, describe: "The newest lines of each instance's backlog, 0 to 1000; 100 when left out" })
        .option("instance", { type: "string", array: true, requiresArg: true, describe: "Only this instance; repeat it" })
        .option("min-severity", { type: "number", requiresArg: true, describe: "Leave out records below this severity, 1 to 24; lines that are not records pass" })
        .option("search", { type: "string", requiresArg: true, describe: "Only lines holding this text, whatever its case" })
        .check((argv) => {
          if (argv.until !== undefined && argv.follow) throw new Error("--until reads what was written; it does not go with --follow.");
          for (const name of ["since", "until"] as const) {
            const value = argv[name];
            if (value !== undefined && instantOf(String(value)) === undefined) throw new Error(`--${name} '${String(value)}' is neither an RFC 3339 instant nor a span such as 10m.`);
          }
          return true;
        }),
    (argv) =>
      context.run(
        () =>
          logs(context.session(argv as DeployArgv), argv.app as string | undefined, {
            follow: argv.follow as boolean,
            ...(argv.since !== undefined ? { since: argv.since as string } : {}),
            ...(argv.until !== undefined ? { until: argv.until as string } : {}),
            ...(argv.tail !== undefined ? { tail: argv.tail as number } : {}),
            ...(argv.instance !== undefined ? { instance: argv.instance as string[] } : {}),
            ...(argv.minSeverity !== undefined ? { minSeverity: argv.minSeverity as number } : {}),
            ...(argv.search !== undefined ? { search: argv.search as string } : {}),
          }),
        null,
      ),
  );

const lifecycle: DeployCommandRegistration = (yargs, context) =>
  yargs
    .command(
      "restart [app]",
      "Replace every instance of what the app runs, with the values recorded there",
      (y) => withStage(withApp(y)),
      (argv) => context.run(() => restart(context.session(argv as DeployArgv), argv.app as string | undefined)),
    )
    .command(
      "suspend [app]",
      "Run no instance of the app until it is resumed",
      (y) => withStage(withApp(y)),
      (argv) => context.run(() => suspendOrResume(context.session(argv as DeployArgv), argv.app as string | undefined, "suspend")),
    )
    .command(
      "resume [app]",
      "Run the app's current deployment again",
      (y) => withStage(withApp(y)),
      (argv) => context.run(() => suspendOrResume(context.session(argv as DeployArgv), argv.app as string | undefined, "resume")),
    )
    .command(
      "scale [app]",
      "Change how many instances the app runs, or whether it runs only while connections arrive, in place",
      (y) =>
        withStage(withApp(y))
          .option("replicas", { type: "number", requiresArg: true, describe: "The number of instances, 1 to 1000; the number a connection starts while scaled to zero" })
          .option("scale-to-zero", { type: "boolean", describe: "Run instances only while connections arrive; --no-scale-to-zero runs them always" })
          .check((argv) => {
            if (argv.replicas === undefined && argv["scale-to-zero"] === undefined) throw new Error(NOTHING_TO_SCALE);
            if (argv.replicas === undefined) return true;
            const problem = replicasProblem(argv.replicas);
            if (problem) throw new Error(problem);
            return true;
          }),
      (argv) =>
        context.run(() =>
          scale(context.session(argv as DeployArgv), argv.app as string | undefined, {
            ...(argv.replicas !== undefined ? { replicas: argv.replicas as number } : {}),
            ...(argv["scale-to-zero"] !== undefined ? { scaleToZero: argv["scale-to-zero"] as boolean } : {}),
          }),
        ),
    );

const versions: DeployCommandRegistration = (yargs, context) =>
  yargs
    .command(
      "promote <app> <stage>",
      "Deploy in a stage exactly what another stage runs, with this stage's values",
      (y) =>
        withApp(y, true)
          .positional("stage", { type: "string", demandOption: true, describe: "The stage promoted to" })
          .option("from", { type: "string", requiresArg: true, describe: "The stage promoted from; the stage before it, else the default, when left out" })
          .option("telo", { type: "string", requiresArg: true, describe: "Prepare and check it again for this telo, instead of the one it runs" })
          .option("create", { type: "boolean", default: false, describe: "Create the app in the stage, without asking, where it is missing" })
          .check((argv) => {
            const problem = teloFlagProblem(argv.telo);
            if (problem) throw new Error(problem);
            return true;
          }),
      (argv) =>
        context.run(() =>
          promote(
            context.session({ ...(argv as DeployArgv), stage: undefined }),
            argv.app as string,
            argv.stage as string,
            { create: argv.create as boolean, ...(argv.from !== undefined ? { from: argv.from as string } : {}), ...(argv.telo !== undefined ? { telo: argv.telo as string } : {}) },
            context.prompts(),
          ),
        ),
    )
    .command(
      "rollback [app]",
      "Deploy an earlier healthy deployment again, with the values recorded there",
      (y) => withStage(withApp(y)).option("to", { type: "string", requiresArg: true, describe: "The deployment; the newest healthy one before the current when left out" }),
      (argv) => context.run(() => rollback(context.session(argv as DeployArgv), argv.app as string | undefined, argv.to as string | undefined)),
    )
    .command(
      "redeploy [app]",
      "Deploy a deployment's version and telo again, with the values saved now",
      (y) => withStage(withApp(y)).option("deployment", { type: "string", requiresArg: true, describe: "The deployment; the current one when left out" }),
      (argv) => context.run(() => redeploy(context.session(argv as DeployArgv), argv.app as string | undefined, argv.deployment as string | undefined)),
    );

const deployments: DeployCommandRegistration = (yargs, context) =>
  yargs.command("deployments <command>", "List, show and cancel an app's deployments", (y) =>
    y
      .command(
        "list [app]",
        "The app's deployments in a stage, newest first",
        (yy) => withStage(withApp(yy)).option("limit", { type: "number", default: 20, describe: "At most this many, 1 to 100" }),
        (argv) => context.run(() => listDeployments(context.session(argv as DeployArgv), argv.app as string | undefined, argv.limit as number)),
      )
      .command(
        "show <app> <id>",
        "One deployment: what it deployed, from where, and how it ended",
        (yy) => withApp(yy, true).positional("id", { type: "string", demandOption: true, describe: "The deployment's id" }),
        (argv) => context.run(() => showDeployment(context.session(argv as DeployArgv), argv.app as string, argv.id as string)),
      )
      .command(
        "cancel <app> <id>",
        "Cancel a deployment that is queued, resolving or preparing",
        (yy) => withApp(yy, true).positional("id", { type: "string", demandOption: true, describe: "The deployment's id" }),
        (argv) => context.run(() => cancelDeployment(context.session(argv as DeployArgv), argv.app as string, argv.id as string)),
      )
      .demandCommand(1, "Specify a deployments subcommand (list, show, cancel)"),
  );

/** Every command of the group but deploying itself, in the order `telo deploy --help` lists them. */
export const DEPLOY_COMMANDS: readonly DeployCommandRegistration[] = [
  status_,
  logs_,
  lifecycle,
  versions,
  deployments,
  variablesCommand,
  needsCommand,
  addressesCommand,
  domainsCommand,
  volumesCommand,
  claimsCommand,
  offeringsCommand,
  appsCommand,
  stagesCommand,
  projectsCommand,
  membersCommand,
  invitationsCommand,
  targetsCommand,
  tokensCommand,
  trustsCommand,
];

/** What `telo deploy` alone prints: its help, which a bare word that names no command never reaches. */
export function printHelpTo(text: string): void {
  output().raw(`${text}\n`);
}
