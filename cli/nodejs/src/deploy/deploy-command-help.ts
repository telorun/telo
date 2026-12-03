import type { Argv } from "yargs";

/**
 * Each `telo deploy` command's help is its own: a command's usage is spelled from its full path as
 * registered (`telo deploy domains add <app> <host> [options]`), and lists its own options before the
 * group's. The CLI's options a deploy command does not read are left out of its help.
 */

/** What every command of the group takes, listed after a command's own. */
const GROUP_OPTIONS = ["project", "control-plane", "output", "help"];
/** The CLI's options no command of the group reads. */
const NOT_READ = ["verbose", "debug", "watch", "cache-write", "version"];

type Builder = (yargs: Argv) => Argv | PromiseLike<Argv>;

/** What yargs answers of an instance beyond its declared type: its options, their aliases, and its groups. */
interface Described {
  getOptions(): { key: Record<string, unknown>; alias: Record<string, string[]> };
  getGroups(): Record<string, string[]>;
  /** The usage text yargs writes a command's own help with: the first line, and the description beneath it. */
  getInternalMethods(): { getUsageInstance(): { usage(text: string, description: string): unknown } };
}

/** The options an instance has, by their own names and not their aliases. */
function optionNames(yargs: Argv): string[] {
  const { key, alias } = (yargs as unknown as Described).getOptions();
  const aliases = new Set(Object.values(alias).flat());
  return Object.keys(key).filter((name) => !aliases.has(name));
}

/**
 * `yargs` as the registrations of `deploy-commands.ts` see it: every `command(name, description, builder,
 * handler?)` registered through it, at any depth, gets its own help. `path` is the words before the
 * command (`deploy`, `deploy domains`).
 */
export function withOwnHelp(yargs: Argv, path: string): Argv {
  const seen: Argv = new Proxy(yargs, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== "function") return value;
      if (property === "command") {
        return (...args: unknown[]) => {
          const [name, description, builder, handler] = args;
          if (typeof name !== "string" || typeof description !== "string" || typeof builder !== "function") {
            throw new Error(`a telo deploy command is registered as (name, description, builder, handler?), not as '${String(name)}'`);
          }
          target.command(name, description, ownHelp(name, description, builder as Builder, handler !== undefined, path), handler as never);
          return seen;
        };
      }
      return (...args: unknown[]) => {
        const result = (value as (...args: unknown[]) => unknown).apply(target, args);
        return result === target ? seen : result;
      };
    },
  });
  return seen;
}

/**
 * Sets a help's usage lines and the description beneath them, as yargs writes a command's own: the
 * description a paragraph of its own, wrapped apart from the usage.
 */
export function describedUsage(yargs: Argv, usage: string, description: string): Argv {
  (yargs as unknown as Described).getInternalMethods().getUsageInstance().usage(usage, description);
  return yargs;
}

function ownHelp(name: string, description: string, builder: Builder, isVerb: boolean, path: string): (yargs: Argv) => Argv {
  const word = name.split(" ")[0]!;
  return (yargs) => {
    const before = new Set(optionNames(yargs));
    const built = builder(withOwnHelp(yargs, `${path} ${word}`));
    if (typeof (built as PromiseLike<Argv>).then === "function") throw new Error(`the telo deploy command '${name}' has an asynchronous builder`);
    for (const key of NOT_READ) yargs.hide(key);
    if (!isVerb) return yargs;
    // Grouped at the verb alone: a group made by the command above would be carried down ahead of the verb's own.
    const positionals = new Set((yargs as unknown as Described).getGroups()["Positionals:"] ?? []);
    const own = optionNames(yargs).filter((key) => !before.has(key) && !positionals.has(key));
    // As yargs writes a command's usage from its registration, with `[options]` after it.
    describedUsage(yargs, `$0 ${path} ${name} [options]`, description);
    return yargs.group(own, "Options:").group(GROUP_OPTIONS, "Options:");
  };
}
