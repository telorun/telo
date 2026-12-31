import { spawnSync } from "node:child_process";
import * as os from "node:os";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import yargs from "yargs";

import { deployCommand } from "../src/commands/deploy.js";
import { GLOBAL_OPTIONS } from "../src/global-options.js";
import type { CliServices } from "../src/share/cli-services.js";

/** What `telo --help` and the help of every `telo deploy` command print. */

const BIN = fileURLToPath(new URL("../bin/telo.mjs", import.meta.url));

/** The built CLI's stdout for these arguments. */
function printed(args: readonly string[]): string {
  const run = spawnSync(process.execPath, [BIN, ...args], { cwd: os.tmpdir(), env: { PATH: process.env.PATH, NO_COLOR: "1" }, encoding: "utf8" });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout;
}

/** The commands a help text lists, each as written in its `Commands:` section. */
function listed(help: string): string[] {
  const section = help.split("\nCommands:\n")[1]?.split("\n\n")[0] ?? "";
  return section.split("\n").flatMap((line) => (/^ {2}telo /.test(line) ? [line.trim().split(/ {2,}/)[0]!] : []));
}

describe("telo --help", () => {
  it("lists one command more than before, deploy, and neither machine command of the group", () => {
    const names = listed(printed(["--help"])).map((command) => command.split(" ")[1]);
    expect(names).toEqual(["audit", "auth", "builtins", "cel", "changed", "check", "deploy", "describe", "env", "format", "hub", "install", "login", "logout", "migrate", "module", "needs", "package", "publish", "release", "run", "sbom", "search", "shares", "upgrade"]);
    for (const help of [printed(["--help"]), printed(["deploy", "--help"])]) {
      expect(help).not.toMatch(/telo deploy (build|prepare)\b/);
    }
  });
});

describe("telo deploy --help", () => {
  it("writes the two usage lines, then the description as a paragraph of its own", () => {
    const lines = printed(["deploy", "--help"]).split("\n");
    expect(lines.slice(0, 3)).toEqual(["telo deploy <path | oci://…> [options]", "telo deploy <command> [options]", ""]);
    expect(lines[3]).toMatch(/^Deploys an application: a path/);
  });
});

describe("telo deploy <command> --help", () => {
  /** A command's help, in process: the group as `telo` registers it, under the CLI's own options. */
  function help(words: readonly string[]): Promise<string> {
    const parser = deployCommand({} as CliServices)(yargs().scriptName("telo").options(GLOBAL_OPTIONS)).exitProcess(false).wrap(null);
    return new Promise((resolve, reject) => {
      parser.parse([...words, "--help"], {}, (error, _argv, output) => (error ? reject(error) : resolve(output)));
    });
  }

  it("is each command's own: its full path as registered first, its own options before the group's", async () => {
    const seen: string[] = [];
    const walk = async (words: string[], registered: string): Promise<void> => {
      const text = await help(words);
      const commands = listed(text);
      const isVerb = commands.length === 0;
      if (!isVerb && words.length === 2) expect(registered, "a noun's help names its commands").toMatch(/ <command>$/);
      expect(text.split("\n")[0], registered).toBe(isVerb ? `${registered} [options]` : registered);
      seen.push(registered);
      if (isVerb) {
        expect(text, registered).not.toMatch(/--verbose|--watch|--cache-write/);
        const options = text.split("\nOptions:\n")[1]!;
        const project = options.indexOf("--project");
        const own = options.split("\n").filter((line) => /^\s+(-\w, )?--[\w-]+/.test(line) && !/--(project|control-plane|output|help)\b/.test(line));
        for (const line of own) expect(options.indexOf(line), `${registered}: ${line.trim()}`).toBeLessThan(project);
        return;
      }
      for (const command of commands) {
        const path = command.split(" ").filter((word) => !/^[<[]/.test(word));
        await walk(path.slice(1), command);
      }
    };
    for (const command of listed(await help(["deploy"]))) await walk(command.split(" ").filter((word) => !/^[<[]/.test(word)).slice(1), command);
    expect(seen).toContain("telo deploy domains add <app> <host>");
    expect(seen).toContain("telo deploy trusts add oidc");
  }, 60_000);
});
