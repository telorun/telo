import type { ConfigurationChange } from "@telorun/deploy-protocol";
import * as fs from "node:fs";
import { output } from "../output.js";
import { withApp, withStage, type DeployArgv, type DeployCommandContext, type DeployCommandRegistration } from "./deploy-command-options.js";
import { ControlPlaneRefusal, DeployInvocationRefused } from "./deploy-error.js";
import { finish, scopeOf } from "./deploy-operations.js";
import type { DeployPrompts } from "./deploy-prompts.js";
import { printScope } from "./deploy-report.js";
import { allPages, type DeploySession, type Located } from "./deploy-session.js";

/**
 * `telo deploy variables` and `telo deploy needs`: the values an environment saves. A write deploys
 * nothing; `--redeploy`, or the question asked at a terminal, applies it. A value is never printed.
 */

/** The most a variable holds (protocol §13); `--from-file` refuses more before anything is sent. */
export const MAX_VALUE_BYTES = 32 * 1024;

/** `NAME=value` split at its first `=`; a bare `NAME` has no value. */
export function splitAssignment(argument: string): { name: string; value?: string } {
  const at = argument.indexOf("=");
  return at === -1 ? { name: argument } : { name: argument.slice(0, at), value: argument.slice(at + 1) };
}

/** The value `--from-file` names: the file's UTF-8 text, `-` for stdin, one trailing line break dropped. */
export function readValueFile(file: string, read: (file: string | number) => Buffer = (from) => fs.readFileSync(from)): string {
  let bytes: Buffer;
  try {
    bytes = read(file === "-" ? 0 : file);
  } catch (error) {
    throw new DeployInvocationRefused(`--from-file ${file} cannot be read: ${(error as Error).message}`);
  }
  if (bytes.length > MAX_VALUE_BYTES) throw new DeployInvocationRefused(`--from-file ${file} holds ${bytes.length} bytes; a value holds at most ${MAX_VALUE_BYTES}.`);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new DeployInvocationRefused(`--from-file ${file} is not UTF-8 text.`);
  }
  return text.replace(/\r?\n$/, "");
}

/**
 * After a write: `--redeploy` redeploys and follows it, a person at a terminal is asked, and anyone
 * else is told the command that applies it. Nothing is asked of an environment that runs nothing.
 */
async function applySaved(session: DeploySession, located: Located, envelope: Record<string, unknown>, redeploy: boolean, prompts: DeployPrompts | null, signal?: AbortSignal): Promise<void> {
  const out = output();
  const { controlPlane, environment, app, stage } = located;
  const command = session.nextCommand(`redeploy ${app.slug}`, stage);
  if (environment.currentDeploymentId === null) {
    out.errLine(`  nothing runs in ${stage.slug} yet; its first deployment applies it`);
  } else if (redeploy || (prompts !== null && controlPlane.supports("redeploy") && (await prompts.confirm(`Redeploy ${stage.slug} now?`, false)))) {
    const { body } = await controlPlane.call("redeploy", { path: { environment: environment.id }, body: {}, ...(signal ? { signal } : {}) });
    await finish(located, body, envelope, signal);
    return;
  } else {
    out.errLine(controlPlane.supports("redeploy") ? `  saved, not deployed: ${command}` : "  saved, not deployed; the next deploy applies it");
  }
  out.emit({ ok: true, ...envelope });
}

/** A value asked for at the terminal, hidden whatever it is: what is typed is never echoed. */
async function askHidden(prompts: DeployPrompts | null, label: string, instead: string): Promise<string> {
  if (prompts === null) throw new DeployInvocationRefused(`${label} has no value, and nobody is at a terminal to ask: write ${instead}.`);
  const answer = await prompts.ask(label, true);
  if (answer === null) throw new DeployInvocationRefused(`No value was given for ${label}; nothing was saved.`);
  return answer;
}

function changed(configuration: ConfigurationChange | null): Record<string, unknown> {
  return { configurationChanged: configuration };
}

export async function listVariables(session: DeploySession, operand: string | undefined, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const { controlPlane, environment } = located;
  let revision = 0;
  const variables = await allPages((cursor) =>
    controlPlane.call("listVariables", { path: { environment: environment.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => ((revision = body.revision), body)),
  );
  const pending = new Set(environment.configurationChanged?.variables ?? []);
  for (const variable of variables) {
    const shown = variable.secret ? `${variable.name}  (secret)` : `${variable.name}=${variable.value ?? ""}`;
    output().line(`${shown}${pending.has(variable.name) ? "  saved, not deployed" : ""}`);
  }
  output().emit({ ok: true, ...scopeOf(located), revision, variables, ...changed(environment.configurationChanged) });
}

export interface SetVariablesOptions {
  readonly secret: boolean;
  readonly fromFile?: string;
  readonly redeploy: boolean;
}

export async function setVariables(session: DeploySession, operand: string, assignments: readonly string[], options: SetVariablesOptions, prompts: DeployPrompts | null, signal?: AbortSignal): Promise<void> {
  const split = assignments.map(splitAssignment);
  const fromFile = options.fromFile === undefined ? undefined : readValueFile(options.fromFile);
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  if (options.redeploy) located.controlPlane.requireFeatures("redeploy");
  const set: Record<string, { value: string; secret?: boolean }> = {};
  for (const { name, value } of split) {
    let given = value ?? fromFile;
    if (given === undefined) {
      given = await askHidden(prompts, name, "NAME=value, or pass --from-file <path>");
    }
    set[name] = { value: given, ...(options.secret ? { secret: true } : {}) };
  }
  const { body } = await located.controlPlane.call("writeVariables", { path: { environment: located.environment.id }, body: { set }, ...(signal ? { signal } : {}) });
  output().errLine(`  saved ${Object.keys(set).join(", ")}${options.secret ? " (secret)" : ""}  revision ${body.revision}`);
  await applySaved(session, located, { ...scopeOf(located), saved: Object.keys(set), revision: body.revision, ...changed(body.configurationChanged) }, options.redeploy, prompts, signal);
}

export async function unsetVariables(session: DeploySession, operand: string, names: readonly string[], options: { eraseRecorded: boolean; redeploy: boolean }, prompts: DeployPrompts | null, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  if (options.redeploy) located.controlPlane.requireFeatures("redeploy");
  const body = { unset: [...names], ...(options.eraseRecorded ? { eraseRecorded: [...names] } : {}) };
  const { body: revision } = await located.controlPlane.call("writeVariables", { path: { environment: located.environment.id }, body, ...(signal ? { signal } : {}) });
  output().errLine(`  removed ${names.join(", ")}${options.eraseRecorded ? ", and erased from every recorded deployment" : ""}  revision ${revision.revision}`);
  await applySaved(session, located, { ...scopeOf(located), removed: [...names], erased: options.eraseRecorded ? [...names] : [], revision: revision.revision, ...changed(revision.configurationChanged) }, options.redeploy, prompts, signal);
}

export async function listNeeds(session: DeploySession, operand: string | undefined, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const needs = await allPages((cursor) => located.controlPlane.call("listNeeds", { path: { environment: located.environment.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
  const pending = new Set(located.environment.configurationChanged?.needs ?? []);
  for (const need of needs) output().line(`${need.need}  ${need.offering != null ? `offering ${need.offering}` : need.fields.join(", ")}${pending.has(need.need) ? "  saved, not deployed" : ""}`);
  output().emit({ ok: true, ...scopeOf(located), needs, ...changed(located.environment.configurationChanged) });
}

/** Why `needs set` is refused before anything is sent: the need's fields and `--offering` are alternatives, and one is given. */
export function needsSetProblem(fields: readonly string[], offering: string | undefined): string | undefined {
  if (offering !== undefined && fields.length > 0) return "Give the need's fields or --offering, not both.";
  if (offering === undefined && fields.length === 0) return "Give the need's fields or --offering.";
  return undefined;
}

/**
 * Sets every field of a need, which replaces what it had, or names the offering that supplies it,
 * which replaces its fields: what is dropped is said before anything is sent.
 */
export async function setNeed(session: DeploySession, operand: string, need: string, assignments: readonly string[], options: { redeploy: boolean; offering?: string }, prompts: DeployPrompts | null, signal?: AbortSignal): Promise<void> {
  const problem = needsSetProblem(assignments, options.offering);
  if (problem) throw new DeployInvocationRefused(problem);
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const { controlPlane, environment } = located;
  if (options.redeploy) controlPlane.requireFeatures("redeploy");
  const request = options.offering !== undefined ? { offering: options.offering } : undefined;
  if (request) controlPlane.requireFeatures("setNeed", { body: request });
  const before = await controlPlane.call("getNeed", { path: { environment: environment.id, need }, ...(signal ? { signal } : {}) }).then(
    ({ body }) => body.fields,
    (error: unknown) => {
      if (error instanceof ControlPlaneRefusal && error.code === "not_found") return [] as readonly string[];
      throw error;
    },
  );
  const values: Record<string, string> = {};
  for (const { name, value } of assignments.map(splitAssignment)) {
    let given = value;
    if (given === undefined) {
      given = await askHidden(prompts, `${need} ${name}`, "field=value");
    }
    values[name] = given;
  }
  const dropped = before.filter((field) => !(field in values));
  if (dropped.length > 0) output().errLine(`  replaces every field of ${need}; drops ${dropped.join(", ")}`);
  const { body } = await controlPlane.call("setNeed", { path: { environment: environment.id, need }, body: request ?? { values }, ...(signal ? { signal } : {}) });
  if (options.offering !== undefined) {
    output().errLine(`  saved ${need}: offering ${options.offering}`);
    output().errLine("  A need that names another offering starts empty; what it had is kept 30 days.");
  } else {
    output().errLine(`  saved ${need}: ${body.fields.join(", ")}`);
  }
  await applySaved(session, located, { ...scopeOf(located), need: body, dropped }, options.redeploy, prompts, signal);
}

export async function unsetNeed(session: DeploySession, operand: string, need: string, options: { redeploy: boolean }, prompts: DeployPrompts | null, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  if (options.redeploy) located.controlPlane.requireFeatures("redeploy");
  await located.controlPlane.call("unsetNeed", { path: { environment: located.environment.id, need }, ...(signal ? { signal } : {}) });
  output().errLine(`  removed ${need}`);
  await applySaved(session, located, { ...scopeOf(located), removed: need }, options.redeploy, prompts, signal);
}

const REDEPLOY = { type: "boolean", default: false, describe: "Redeploy what runs, with the values saved now, and follow it" } as const;

/** A bare name is asked for, hidden; with nobody at a terminal to ask, the invocation is refused. */
function bareNamesCheck(context: DeployCommandContext, names: readonly string[], fromFile: boolean, what: string): true {
  if (fromFile) {
    if (names.length !== 1) throw new Error(`--from-file gives the value of exactly one bare NAME; ${names.length === 0 ? "none is" : `${names.join(", ")} are`} given.`);
    return true;
  }
  if (names.length > 0 && context.prompts() === null) throw new Error(`${names.join(", ")} ${names.length === 1 ? "has" : "have"} no value, and nobody is at a terminal to ask: write ${what}.`);
  return true;
}

export const variablesCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("variables <command>", "List, set and remove an app's variables", (y) =>
    y
      .command(
        "list [app]",
        "The app's variables in a stage; a secret's value is never shown",
        (yy) => withStage(withApp(yy)),
        (argv) => context.run(() => listVariables(context.session(argv as DeployArgv), argv.app as string | undefined)),
      )
      .command(
        "set <app> <assignments..>",
        "Save variables, NAME=value or a bare NAME that is asked for hidden; deploys nothing unless asked",
        (yy) =>
          withStage(withApp(yy, true))
            .positional("assignments", { type: "string", array: true, describe: "NAME=value, or NAME" })
            .option("secret", { type: "boolean", default: false, describe: "Keep the values secret: never listed or returned" })
            .option("from-file", { type: "string", requiresArg: true, describe: "The value of the one bare NAME, read from this file (- for stdin)" })
            .option("redeploy", REDEPLOY)
            .check((argv) => {
              const bare = (argv.assignments as string[]).map(splitAssignment).filter((assignment) => assignment.value === undefined);
              if (argv.fromFile !== undefined && (argv.assignments as string[]).length !== bare.length) throw new Error("--from-file gives the value of exactly one bare NAME, and no NAME=value beside it.");
              return bareNamesCheck(context, bare.map((assignment) => assignment.name), argv.fromFile !== undefined, "NAME=value, or pass --from-file <path>");
            }),
        (argv) =>
          context.run(() =>
            setVariables(
              context.session(argv as DeployArgv),
              argv.app as string,
              argv.assignments as string[],
              { secret: argv.secret as boolean, redeploy: argv.redeploy as boolean, ...(argv.fromFile !== undefined ? { fromFile: argv.fromFile as string } : {}) },
              context.prompts(),
            ),
          ),
      )
      .command(
        "unset <app> <names..>",
        "Remove variables; deploys nothing unless asked",
        (yy) =>
          withStage(withApp(yy, true))
            .positional("names", { type: "string", array: true, describe: "The variables' names" })
            .option("erase-recorded", { type: "boolean", default: false, describe: "Also destroy their values in every recorded deployment, for one that leaked" })
            .option("redeploy", REDEPLOY),
        (argv) =>
          context.run(() =>
            unsetVariables(context.session(argv as DeployArgv), argv.app as string, argv.names as string[], { eraseRecorded: argv.eraseRecorded as boolean, redeploy: argv.redeploy as boolean }, context.prompts()),
          ),
      )
      .demandCommand(1, "Specify a variables subcommand (list, set, unset)"),
  );

export const needsCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("needs <command>", "List, set and remove the values of an app's needs", (y) =>
    y
      .command(
        "list [app]",
        "The needs whose values the app sets in a stage, by field; values are never shown",
        (yy) => withStage(withApp(yy)),
        (argv) => context.run(() => listNeeds(context.session(argv as DeployArgv), argv.app as string | undefined)),
      )
      .command(
        "set <app> <need> [fields..]",
        "Set every field of a need, field=value or a bare field that is asked for hidden, or name the offering that supplies it; either replaces what the need had",
        (yy) =>
          withStage(withApp(yy, true))
            .positional("need", { type: "string", demandOption: true, describe: "The need's path, as telo needs report prints it" })
            .positional("fields", { type: "string", array: true, describe: "field=value, or field; none beside --offering" })
            .option("offering", { type: "string", requiresArg: true, describe: "The host's offering that supplies the need, by name; the need's fields are then left out" })
            .option("redeploy", REDEPLOY)
            .check((argv) => {
              const problem = needsSetProblem(argv.fields as string[], argv.offering as string | undefined);
              if (problem) throw new Error(problem);
              return bareNamesCheck(
                context,
                (argv.fields as string[]).map(splitAssignment).filter((assignment) => assignment.value === undefined).map((assignment) => assignment.name),
                false,
                "field=value",
              );
            }),
        (argv) =>
          context.run(() =>
            setNeed(context.session(argv as DeployArgv), argv.app as string, argv.need as string, argv.fields as string[], { redeploy: argv.redeploy as boolean, ...(argv.offering !== undefined ? { offering: argv.offering as string } : {}) }, context.prompts()),
          ),
      )
      .command(
        "unset <app> <need>",
        "Remove a need's values; deploys nothing unless asked",
        (yy) =>
          withStage(withApp(yy, true))
            .positional("need", { type: "string", demandOption: true, describe: "The need's path" })
            .option("redeploy", REDEPLOY),
        (argv) => context.run(() => unsetNeed(context.session(argv as DeployArgv), argv.app as string, argv.need as string, { redeploy: argv.redeploy as boolean }, context.prompts())),
      )
      .demandCommand(1, "Specify a needs subcommand (list, set, unset)"),
  );
