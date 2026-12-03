import type { Volume } from "@telorun/deploy-protocol";
import { output } from "../output.js";
import { withApp, withStage, type DeployArgv, type DeployCommandRegistration } from "./deploy-command-options.js";
import { scopeOf } from "./deploy-operations.js";
import { printScope } from "./deploy-report.js";
import { allPages, type DeploySession } from "./deploy-session.js";

/** `telo deploy volumes`: the durable directory of each need, which outlives what runs. */

/** `--size` in `Telo.DurableDirectory`'s grammar, as whole GiB; why not, otherwise. */
export function sizeGibOf(size: string): number | { problem: string } {
  const match = /^([1-9]\d*)(Mi|Gi|Ti)$/.exec(size);
  if (!match) return { problem: `--size '${size}' is not a size such as 10Gi or 1Ti` };
  const amount = Number(match[1]);
  if (match[2] === "Ti") return amount * 1024;
  if (match[2] === "Gi") return amount;
  if (amount % 1024 !== 0) return { problem: `--size '${size}' is not whole GiB, which is what a volume is given; write ${Math.ceil(amount / 1024)}Gi` };
  return amount / 1024;
}

function volumeLine(volume: Volume): string {
  const what = volume.need ?? `detached from ${volume.detachedFrom ?? "a need"}${volume.deletesAt ? `, deleted ${volume.deletesAt}` : ""}`;
  return [volume.id, what, volume.access, `${volume.sizeGib}Gi`, volume.state, volume.directory].filter((part) => part !== null).join("  ");
}

export async function listVolumes(session: DeploySession, operand: string | undefined, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const volumes = await allPages((cursor) => located.controlPlane.call("listVolumes", { path: { environment: located.environment.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
  for (const volume of volumes) output().line(volumeLine(volume));
  output().emit({ ok: true, ...scopeOf(located), volumes });
}

export async function setVolume(session: DeploySession, operand: string, need: string, options: { sizeGib?: number; offering?: string }, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const body = { ...(options.sizeGib !== undefined ? { sizeGib: options.sizeGib } : {}), ...(options.offering !== undefined ? { offering: options.offering } : {}) };
  const { body: volume } = await located.controlPlane.call("setVolume", { path: { environment: located.environment.id, need }, body, ...(signal ? { signal } : {}) });
  output().line(volumeLine(volume));
  output().errLine("  the next deployment makes or grows it");
  output().emit({ ok: true, ...scopeOf(located), volume });
}

export async function moveVolume(session: DeploySession, operand: string, volumeId: string, need: string, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const { body: volume } = await located.controlPlane.call("moveVolume", { path: { environment: located.environment.id, volume: volumeId }, body: { need }, ...(signal ? { signal } : {}) });
  output().line(volumeLine(volume));
  output().errLine("  the next deployment carries it");
  output().emit({ ok: true, ...scopeOf(located), volume });
}

export async function deleteVolume(session: DeploySession, operand: string, volumeId: string, signal?: AbortSignal): Promise<void> {
  const located = await session.locate(operand);
  printScope(located.app, located.stage);
  const { body: volume } = await located.controlPlane.call("deleteVolume", { path: { environment: located.environment.id, volume: volumeId }, ...(signal ? { signal } : {}) });
  output().errLine(`  deleting ${volume.id} and its data`);
  output().emit({ ok: true, ...scopeOf(located), volume });
}

export const volumesCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("volumes <command>", "List, size, move and delete an app's volumes", (y) =>
    y
      .command(
        "list [app]",
        "The app's volumes in a stage, the detached ones until they are deleted, with where each is on its machine",
        (yy) => withStage(withApp(yy)),
        (argv) => context.run(() => listVolumes(context.session(argv as DeployArgv), argv.app as string | undefined)),
      )
      .command(
        "set <app> <need>",
        "Choose the size and storage offering of a durable directory's volume, before or after it is deployed",
        (yy) =>
          withStage(withApp(yy, true))
            .positional("need", { type: "string", demandOption: true, describe: "The durable directory need's path" })
            .option("size", { type: "string", requiresArg: true, describe: "Its size, <n>Gi or <n>Ti; it only grows" })
            .option("offering", { type: "string", requiresArg: true, describe: "The id of a storage offering of the placement; never changes once chosen" })
            .check((argv) => {
              if (argv.size === undefined && argv.offering === undefined) throw new Error("Give --size, --offering or both.");
              const size = argv.size === undefined ? undefined : sizeGibOf(String(argv.size));
              if (typeof size === "object") throw new Error(size.problem);
              return true;
            }),
        (argv) =>
          context.run(() =>
            setVolume(context.session(argv as DeployArgv), argv.app as string, argv.need as string, {
              ...(argv.size !== undefined ? { sizeGib: sizeGibOf(String(argv.size)) as number } : {}),
              ...(argv.offering !== undefined ? { offering: argv.offering as string } : {}),
            }),
          ),
      )
      .command(
        "move <app> <volume> <need>",
        "Give a detached volume to another need of the same access: how a renamed need keeps its data",
        (yy) =>
          withStage(withApp(yy, true))
            .positional("volume", { type: "string", demandOption: true, describe: "The volume's id" })
            .positional("need", { type: "string", demandOption: true, describe: "The durable directory need that has none" }),
        (argv) => context.run(() => moveVolume(context.session(argv as DeployArgv), argv.app as string, argv.volume as string, argv.need as string)),
      )
      .command(
        "delete <app> <volume>",
        "Delete a detached volume and its data; there is no restore",
        (yy) => withStage(withApp(yy, true)).positional("volume", { type: "string", demandOption: true, describe: "The volume's id" }),
        (argv) => context.run(() => deleteVolume(context.session(argv as DeployArgv), argv.app as string, argv.volume as string)),
      )
      .demandCommand(1, "Specify a volumes subcommand (list, set, move, delete)"),
  );
