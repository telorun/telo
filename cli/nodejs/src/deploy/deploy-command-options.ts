import type { Argv } from "yargs";
import type { DeployPrompts } from "./deploy-prompts.js";
import type { DeploySession } from "./deploy-session.js";

/** The seam every `telo deploy` command is registered through: what it is handed, and the options it shares. */

/** What each command is handed. */
export interface DeployCommandContext {
  /** The session of one invocation, from its `--project`, `--control-plane` and `-s`. */
  session(argv: DeployArgv): DeploySession;
  /** The terminal's prompts; null where nobody is at one. */
  prompts(): DeployPrompts | null;
  /** Runs a command's work, reporting what it anticipates; `null` for a command whose stdout is a stream of documents. */
  run(work: () => Promise<void>, envelope?: Readonly<Record<string, unknown>> | null): Promise<void>;
}

export interface DeployArgv {
  readonly project?: string;
  readonly controlPlane?: string;
  readonly stage?: string;
}

export type DeployCommandRegistration = (yargs: Argv, context: DeployCommandContext) => Argv;

/** `-s, --stage`: on every command acting on an app in a stage. */
export function withStage(yargs: Argv): Argv {
  return yargs.option("stage", {
    alias: "s",
    type: "string",
    requiresArg: true,
    describe: "The stage, by its slug or id; the project's default stage when left out",
  });
}

export function withApp(yargs: Argv, demand = false): Argv {
  return yargs.positional("app", {
    type: "string",
    describe: demand ? "The app: its name, or the path of its Application" : "The app: its name, or the path of its Application; the Application around the working directory, else the project's only app, when left out",
    ...(demand ? { demandOption: true } : {}),
  });
}

