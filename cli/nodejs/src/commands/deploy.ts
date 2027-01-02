import * as fs from "node:fs";
import * as path from "node:path";
import yargs, { type Argv } from "yargs";
import { describedUsage, withOwnHelp } from "../deploy/deploy-command-help.js";
import { DEPLOY_COMMANDS, deployContext, printHelpTo, type DeployArgv } from "../deploy/deploy-commands.js";
import { deployApplication } from "../deploy/deploy-flow.js";
import { operandKind } from "../deploy/deploy-session.js";
import { teloFlagProblem } from "../deploy/deploy-telo.js";
import { defaultCliServices, type CliServices } from "../share/cli-services.js";
import { parsePlatformTarget } from "../bundle/warm-layers.js";
import { buildArchive } from "../deploy/build-archive.js";
import { DEPLOY_CONTRACTS, type DeployBuildDocument, type DeployPrepareDocument } from "../deploy/deploy-contract.js";
import { CLOSURE_APP, CLOSURE_CACHE, prepareClosure } from "../deploy/prepare-closure.js";
import { EXIT_REFUSED } from "../exit-status.js";
import { createLogger, type Logger } from "../logger.js";
import { configureOutput, outDocument, outErrLine } from "../output.js";
import { parseCommandLine } from "../usage-refusal.js";

/**
 * `telo deploy` — the group. `build` and `prepare` are the machine half (`deploy/deploy-contract.ts`,
 * `kernel/specs/deploy-contract.md`): one JSON document on stdout whatever `-o` says, progress on
 * stderr, absent from help and completion. Every other command is the human half: deploying an
 * application by its path or reference, and the commands of `deploy/deploy-commands.ts`.
 */

/** An invocation refused before any work: no document, exit 2. */
class InvocationRefused extends Error {}

interface MachineArgv {
  contract: number;
  output: string;
}

async function machine<T extends { ok: boolean }>(
  argv: MachineArgv,
  work: (io: { log: Logger; report: (message: string) => void }) => Promise<T>,
): Promise<void> {
  // The document is the only thing on stdout, so what the shared steps print there is silenced.
  configureOutput("json");
  try {
    if (!DEPLOY_CONTRACTS.includes(argv.contract)) {
      throw new InvocationRefused(`this telo answers the deploy contract ${DEPLOY_CONTRACTS.join(", ")}, not ${argv.contract}.`);
    }
    const document = await work({ log: createLogger(false), report: outErrLine });
    outDocument(document);
    // Replaced, not added to: a shared step sets its own command's status.
    process.exitCode = document.ok ? 0 : 1;
  } catch (err) {
    if (!(err instanceof InvocationRefused)) throw err;
    outErrLine(err.message);
    process.exitCode = EXIT_REFUSED;
  }
}

function requireAbsolute(option: string, value: string): void {
  if (!path.isAbsolute(value)) throw new InvocationRefused(`${option} must be an absolute path, not '${value}'.`);
}

/** `--root`, which generation 2 requires and 1 does not know; the manifest lies inside it. */
function rootOf(argv: MachineArgv & { manifest: string; root?: string }): string | undefined {
  if (argv.contract < 2) {
    if (argv.root !== undefined) throw new InvocationRefused(`--root is a generation 2 option, and this is generation ${argv.contract}.`);
    return undefined;
  }
  if (argv.root === undefined) throw new InvocationRefused("generation 2 needs --root, the absolute root of the source tree.");
  requireAbsolute("--root", argv.root);
  const root = path.resolve(argv.root);
  const inside = path.relative(root, path.resolve(argv.manifest));
  if (inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) {
    throw new InvocationRefused(`the manifest '${argv.manifest}' is not inside --root '${argv.root}'.`);
  }
  return root;
}

/** The entries of a directory, created when there is none. */
function entriesOf(directory: string): string[] {
  try {
    fs.mkdirSync(directory, { recursive: true });
    return fs.readdirSync(directory);
  } catch (err) {
    throw new InvocationRefused(`--output '${directory}' cannot be used: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function build(argv: MachineArgv & { manifest: string; root?: string }): Promise<void> {
  await machine<DeployBuildDocument>(argv, async (io) => {
    requireAbsolute("the manifest", argv.manifest);
    requireAbsolute("--output", argv.output);
    const root = rootOf(argv);
    if (entriesOf(argv.output).length > 0) throw new InvocationRefused(`--output '${argv.output}' is not empty.`);
    return buildArchive({ manifest: argv.manifest, output: argv.output, contract: argv.contract, ...(root === undefined ? {} : { root }), ...io });
  });
}

async function prepare(argv: MachineArgv & { entry: string; platform: string; abi: string }): Promise<void> {
  await machine<DeployPrepareDocument>(argv, async (io) => {
    requireAbsolute("--output", argv.output);
    const output = path.resolve(argv.output);
    const entry = entryOf(argv.entry, output);
    const platform = targetOf(argv.platform, argv.abi);
    const cache = path.join(output, CLOSURE_CACHE);
    const named = process.env.TELO_CACHE_DIR?.trim();
    if (named && path.resolve(named) !== cache) {
      throw new InvocationRefused(`TELO_CACHE_DIR names '${named}', and a closure's cache is '${cache}'.`);
    }
    const held = entriesOf(output).filter((name) => name !== CLOSURE_APP && name !== CLOSURE_CACHE);
    if (held.length > 0 || entriesOf(cache).length > 0) {
      throw new InvocationRefused(`--output '${output}' already holds ${held[0] ?? CLOSURE_CACHE}.`);
    }
    // Every reader of a cache root in this process reads the closure's.
    process.env.TELO_CACHE_DIR = cache;
    return prepareClosure({ entry, platform, output, contract: argv.contract, ...io });
  });
}

function entryOf(entry: string, output: string): string {
  if (entry.startsWith("oci://")) {
    if (!/#sha256-[A-Za-z0-9_-]+$/.test(entry)) {
      throw new InvocationRefused(`--entry '${entry}' carries no pin: oci://<host>/<repository>@<version or digest>#<pin>.`);
    }
    return entry;
  }
  const app = path.join(output, CLOSURE_APP);
  const file = path.resolve(output, entry);
  if (!file.startsWith(app + path.sep)) throw new InvocationRefused(`--entry '${entry}' is not in '${app}'.`);
  return file;
}

/** Telo's own spelling of a platform, with the two names one libc goes by. */
function targetOf(platform: string, abi: string): { os: string; arch: string; libc?: string; abi: string } {
  let target;
  try {
    target = parsePlatformTarget(platform, abi);
  } catch (err) {
    throw new InvocationRefused(err instanceof Error ? err.message : String(err));
  }
  const libc = target.libc === "glibc" ? "gnu" : target.libc;
  if (libc !== undefined && libc !== "gnu" && libc !== "musl") {
    throw new InvocationRefused(`--platform '${platform}' names the libc '${libc}', which is neither gnu nor musl.`);
  }
  return { os: target.os!, arch: target.arch!, ...(libc === undefined ? {} : { libc }), abi: target.abi! };
}

const MACHINE_OPTIONS = {
  contract: { type: "number", demandOption: true },
  output: { type: "string", demandOption: true, requiresArg: true },
} as const;

/** Whether the arguments call the machine half, which takes none of the CLI's own options — its
 *  `--output` is a directory. */
export function isDeployMachineInvocation(args: readonly string[]): boolean {
  return args[0] === "deploy" && (args[1] === "build" || args[1] === "prepare");
}

export function deployMachine(args: readonly string[]): void {
  parseCommandLine(
    yargs([...args])
      .scriptName("telo")
      .command("deploy", false, (y) =>
        y
          .command(
            "build <manifest>",
            false,
            (yy) =>
              yy
                .positional("manifest", { type: "string", demandOption: true })
                .options(MACHINE_OPTIONS)
                .option("root", { type: "string", requiresArg: true }),
            async (argv) => build(argv as unknown as MachineArgv & { manifest: string; root?: string }),
          )
          .command(
            "prepare",
            false,
            (yy) =>
              yy.options(MACHINE_OPTIONS).options({
                entry: { type: "string", demandOption: true, requiresArg: true },
                platform: { type: "string", demandOption: true, requiresArg: true },
                abi: { type: "string", demandOption: true, requiresArg: true },
              }),
            async (argv) => prepare(argv as unknown as MachineArgv & { entry: string; platform: string; abi: string }),
          )
          .demandCommand(1),
      )
      .strict()
      .help(false)
      .version(false),
  );
}

/** The options every command of the group takes. */
const DEPLOY_GLOBAL_OPTIONS = {
  project: { type: "string", requiresArg: true, describe: "The project, by its id or slug; what the directory's marker or link names, else the only one, when left out" },
  "control-plane": { type: "string", requiresArg: true, describe: "The control plane's address; what the directory's marker or link names, else the only one signed in to, when left out" },
} as const;

/** Deploying itself: options of `telo deploy <path | oci://…>` alone, so no other command of the group takes them. */
const DEPLOY_OPTIONS = {
  stage: { alias: "s", type: "string", requiresArg: true, global: false, describe: "The stage; the project's default stage when left out" },
  telo: { type: "string", requiresArg: true, global: false, describe: "The telo it is deployed on, instead of the marker's or the one it ran before" },
  target: { type: "string", requiresArg: true, global: false, describe: "The target, by its id or name, that a project or stage this deploy creates runs on" },
  name: { type: "string", requiresArg: true, global: false, describe: "The app's name at the control plane; derived from the Application's metadata.name when left out" },
  create: { type: "boolean", default: false, global: false, describe: "Create the project, stage and app that are missing, without asking; without a terminal, a project is created only when --project names it" },
  "allow-dirty": { type: "boolean", default: false, global: false, describe: "Deploy files the commit does not fix, recorded on the deployment as dirty" },
  "accept-source": { type: "boolean", default: false, global: false, describe: "Create a new app where the host takes the source for another app's, moved or renamed" },
  wait: { type: "boolean", default: true, global: false, describe: "Follow the deployment until it is over; --no-wait returns once it is queued" },
} as const;

export function deployCommand(services: CliServices = defaultCliServices()): (yargs: Argv) => Argv {
  return (yargs) => {
    const context = deployContext(services);
    let group: Argv | undefined;
    return yargs.command(
      "deploy [application]",
      "Deploy an application to a control plane",
      (y) => {
        group = y;
        let built: Argv = describedUsage(
          y,
          "$0 deploy <path | oci://…> [options]\n$0 deploy <command> [options]",
          "Deploys an application: a path (., .. or anything holding /), or oci://<host>/<repository>@<version>[#<pin>]. A bare word is always a command.",
        )
          .options(DEPLOY_GLOBAL_OPTIONS)
          .options(DEPLOY_OPTIONS)
          .check((argv) => {
            const problem = teloFlagProblem(argv.telo);
            if (problem) throw new Error(problem);
            return true;
          });
        for (const register of DEPLOY_COMMANDS) register(withOwnHelp(built, "deploy"), context);
        return built;
      },
      async (argv) => {
        const target = argv.application as string | undefined;
        if (target === undefined) {
          group?.showHelp(printHelpTo);
          return;
        }
        if (operandKind(target) === "name") {
          outErrLine(
            `'${target}' is no command of telo deploy. Deploy an application by its path (telo deploy ./${target}), or deploy again what an app ran: telo deploy redeploy ${target}.`,
          );
          process.exitCode = EXIT_REFUSED;
          return;
        }
        await context.run(() =>
          deployApplication(
            {
              target,
              create: argv.create as boolean,
              allowDirty: argv.allowDirty as boolean,
              acceptSource: argv.acceptSource as boolean,
              wait: argv.wait as boolean,
              ...(argv.stage !== undefined ? { stage: argv.stage as string } : {}),
              ...(argv.telo !== undefined ? { telo: argv.telo as string } : {}),
              ...(argv.target !== undefined ? { placement: argv.target as string } : {}),
              ...(argv.name !== undefined ? { name: argv.name as string } : {}),
            },
            { session: context.session(argv as DeployArgv), prompts: context.prompts() },
          ),
        );
      },
    );
  };
}
