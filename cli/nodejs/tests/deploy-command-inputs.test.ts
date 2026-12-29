import { listen, type TenRequestHost } from "@telorun/deploy-protocol/fixture-host";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addGitHubTrust, expiresAtOf, githubRepositoryOf } from "../src/deploy/deploy-access-grants.js";
import type { DeployAccess } from "../src/deploy/control-plane-connection.js";
import { DeployCredentialsFile } from "../src/deploy/deploy-credentials-file.js";
import { DeployInvocationRefused, readablePointer } from "../src/deploy/deploy-error.js";
import { supplyMissingInputs } from "../src/deploy/deploy-inputs.js";
import type { DeployPrompts } from "../src/deploy/deploy-prompts.js";
import { DeploySession } from "../src/deploy/deploy-session.js";
import { enrollTarget, settingsPatch } from "../src/deploy/deploy-targets.js";
import { readValueFile, setVariables } from "../src/deploy/deploy-values.js";
import { Output, installOutput } from "../src/output.js";
import { RunnerSignIn } from "../src/sign-in/runner-sign-in.js";
import { fullHost } from "../../../packages/deploy-protocol/nodejs/tests/full-host.js";

/** What the management commands read from the command line, and the question a saved value asks. */

describe("targets update --set", () => {
  const schema = {
    type: "object",
    $defs: { memory: { type: "integer" } },
    properties: {
      proxy: { type: "object", properties: { memoryMiB: { $ref: "#/$defs/memory" }, behind: { type: ["string", "null"] } } },
      update: { enum: ["automatic", "manual"] },
      verbose: { type: "boolean" },
    },
  };

  it("types each value by the driver's settings schema and clears an --unset path with null", () => {
    expect(settingsPatch(schema, ["proxy.memoryMiB=256", "verbose=true", "update=manual", "proxy.behind=10.0.0.1:80"], [])).toEqual({ proxy: { memoryMiB: 256, behind: "10.0.0.1:80" }, verbose: true, update: "manual" });
    expect(settingsPatch(schema, [], ["proxy.behind"])).toEqual({ proxy: { behind: null } });
  });

  it("refuses a path the schema does not hold, and a value its type does not read, before anything is sent", () => {
    expect(() => settingsPatch(schema, ["proxy.memory=256"], [])).toThrow(/no 'memory' in proxy; they have memoryMiB, behind/);
    expect(() => settingsPatch(schema, ["proxy.memoryMiB=lots"], [])).toThrow(DeployInvocationRefused);
  });
});

describe("variables set --from-file", () => {
  const read = (bytes: Buffer) => () => bytes;

  it("takes the file's text with one trailing line break dropped, and refuses more than 32 KiB or text that is not UTF-8", () => {
    expect(readValueFile("key", read(Buffer.from("line one\nline two\r\n")))).toBe("line one\nline two");
    expect(() => readValueFile("big", read(Buffer.alloc(32 * 1024 + 1, 97)))).toThrow(/at most 32768/);
    expect(() => readValueFile("bin", read(Buffer.from([0xff, 0xfe])))).toThrow(/not UTF-8/);
  });
});

describe("what the command line names", () => {
  it("reads owner/name out of each form of a github.com remote, and nothing out of another host's", () => {
    expect(githubRepositoryOf("https://github.com/acme/shop.git\n")).toBe("acme/shop");
    expect(githubRepositoryOf("git@github.com:acme/shop.git")).toBe("acme/shop");
    expect(githubRepositoryOf("ssh://git@github.com/acme/shop")).toBe("acme/shop");
    expect(githubRepositoryOf("https://gitlab.com/acme/shop.git")).toBeUndefined();
  });

  it("shows a refused request member by its place in the body", () => {
    expect(readablePointer("/body/settings/proxy/memoryMiB")).toBe("settings.proxy.memoryMiB");
    expect(readablePointer("/body/extraDomains/0")).toBe("extraDomains[0]");
    expect(readablePointer("/query/limit")).toBe("query limit");
  });

  it("reads --expires as a date, an instant or a number of days, and refuses one that has passed", () => {
    const now = new Date("2026-12-02T00:00:00Z");
    expect(expiresAtOf("2027-01-31", now)).toBe("2027-01-31T00:00:00.000Z");
    expect(expiresAtOf("2027-01-31T12:00:00+02:00", now)).toBe("2027-01-31T10:00:00.000Z");
    expect(expiresAtOf("30d", now)).toBe("2027-01-01T00:00:00.000Z");
    expect(expiresAtOf("2026-01-01", now)).toEqual({ problem: "--expires '2026-01-01' has passed" });
  });
});

describe("a saved value at a terminal", () => {
  let served: { host: TenRequestHost; address: string; close(): Promise<void> };
  let dir: string;
  let access: DeployAccess;

  beforeAll(async () => {
    served = await listen((address) => fullHost(address));
    const host = served.host;
    const project = [...host.projects.values()][0]!;
    const shop = host.appsOf(project.id)[0]!;
    const environment = host.environmentOf(shop.id, host.stagesOf(project.id)[0]!.id)!;
    const deployment = host.deploy(environment, { principal: { type: "token", id: "fixture", name: null }, role: "admin", projects: null, stages: null, expiresAt: null }, {
      trigger: "deploy",
      version: { type: "oci", ref: "registry.example.com/acme/shop", version: "1.0.0", digest: null, integrity: null },
      runtime: host.runtimeOf("0.150.0"),
    });
    host.step(deployment);
    host.step(deployment);
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-inputs-")));
    const env = { TELO_DEPLOY_TOKEN: host.token };
    access = { env, credentials: new DeployCredentialsFile(dir), signIn: new RunnerSignIn({ env, signInCommand: () => "telo auth login", directory: dir }) };
  });

  afterAll(async () => {
    await served.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("asks for a bare NAME hidden, then asks 'Redeploy production now?' and redeploys on yes", async () => {
    const asked: string[] = [];
    const prompts: DeployPrompts = {
      ask: async (label, hidden) => (asked.push(`${label} ${hidden ? "hidden" : "shown"}`), "typed"),
      confirm: async (question, defaultYes) => (asked.push(`${question} ${defaultYes ? "Y/n" : "y/N"}`), true),
      choose: async () => null,
    };
    const stdout: string[] = [];
    const restore = installOutput(new Output({ format: "json", stdout: { write: (chunk: string) => stdout.push(chunk) }, stderr: { write: () => true }, env: { NO_COLOR: "1" } }));
    try {
      await setVariables(new DeploySession({}, access, dir), "shop", ["API_KEY"], { secret: false, redeploy: false }, prompts);
    } finally {
      restore();
    }
    expect(asked).toEqual(["API_KEY hidden", "Redeploy production now? y/N"]);
    expect(JSON.parse(stdout.join(""))).toMatchObject({ ok: true, saved: ["API_KEY"], deployment: { trigger: "redeploy", status: "healthy" } });
  });

  it("names -s in the commands that set what a deploy lacks exactly where its stage is not the default", async () => {
    const session = new DeploySession({}, access, dir);
    const required = { variables: [{ name: "MISSING_KEY", secret: true, description: "" }], needs: [{ path: "Orders.queue", fields: [{ name: "url", sensitive: false }] }] };
    const hints = async (stage: string): Promise<string[]> => {
      const located = await session.locate("shop", stage);
      const stderr: string[] = [];
      const restore = installOutput(new Output({ format: "text", stdout: { write: () => true }, stderr: { write: (chunk: string) => stderr.push(chunk) }, env: { NO_COLOR: "1" } }));
      try {
        await supplyMissingInputs({ ...located, session }, required, null);
      } finally {
        restore();
      }
      return stderr.join("").split("\n").filter((line) => line.includes("set them with"));
    };
    expect(await hints("production")).toEqual(["  set them with `telo deploy variables set shop <NAME>`", "  set them with `telo deploy needs set shop <need> <field>`"]);
    expect(await hints("staging")).toEqual(["  set them with `telo deploy variables set shop <NAME> -s staging`", "  set them with `telo deploy needs set shop <need> <field> -s staging`"]);
  });
});

describe("against a host with one project", () => {
  let served: { host: TenRequestHost; address: string; close(): Promise<void> };
  let dir: string;
  let checkout: string;
  let access: DeployAccess;
  const enrollmentCommands: { driver: string; command: string }[] = [];

  beforeAll(async () => {
    let host!: TenRequestHost;
    const listening = await listen((address) => {
      host = fullHost(address);
      // A control plane with no verified release of its own answers an enrollment with no command.
      return {
        handle: async (request: Request) => {
          const answer = await host.handle(request);
          if (request.method !== "POST" || !new URL(request.url).pathname.endsWith("/enrollments")) return answer;
          const body = (await answer.json()) as { commands: unknown[] };
          return Response.json({ ...body, commands: enrollmentCommands }, { status: answer.status });
        },
      };
    });
    served = { host, address: listening.address, close: listening.close };
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-grants-")));
    checkout = path.join(dir, "checkout");
    fs.mkdirSync(checkout);
    execFileSync("git", ["init", "-q"], { cwd: checkout });
    execFileSync("git", ["remote", "add", "origin", "git@github.com:acme/shop.git"], { cwd: checkout });
    const env = { TELO_DEPLOY_TOKEN: served.host.token };
    access = { env, credentials: new DeployCredentialsFile(dir), signIn: new RunnerSignIn({ env, signInCommand: () => "telo auth login", directory: dir }) };
  });

  afterAll(async () => {
    await served.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function capture(): { stderr: string[]; stdout: string[]; restore(): void } {
    const stderr: string[] = [];
    const stdout: string[] = [];
    const restore = installOutput(new Output({ format: "json", stdout: { write: (chunk: string) => stdout.push(chunk) }, stderr: { write: (chunk: string) => stderr.push(chunk) }, env: { NO_COLOR: "1" } }));
    return { stderr, stdout, restore };
  }

  const answering = (answer: boolean, asked: string[]): DeployPrompts => ({
    ask: async () => null,
    confirm: async (question) => (asked.push(question), answer),
    choose: async () => null,
  });
  const options = { allProjects: true, allowStages: [], role: "deployer" } as const;

  it("trusts the origin's repository after a yes, and nothing after a no", async () => {
    const asked: string[] = [];
    const session = new DeploySession({}, access, checkout);
    const yes = capture();
    try {
      await addGitHubTrust(session, options, answering(true, asked));
    } finally {
      yes.restore();
    }
    expect(asked).toEqual(["Trust GitHub Actions of acme/shop to deploy?"]);
    expect(JSON.parse(yes.stdout.join("")).trust).toMatchObject({ type: "github", claims: { repository: ["acme/shop"] } });

    const no = capture();
    try {
      await expect(addGitHubTrust(session, options, answering(false, asked))).rejects.toThrow(/Nothing was trusted/);
    } finally {
      no.restore();
    }
    expect(no.stdout).toEqual([]);
  });

  it("says no install command is available yet when the control plane returns none", async () => {
    const run = capture();
    try {
      await enrollTarget(new DeploySession({}, access, checkout), "eu-1", { baseDomains: [], grants: [] });
    } finally {
      run.restore();
    }
    const stderr = run.stderr.join("");
    expect(stderr).toContain("No install command is available yet");
    expect(stderr).toContain("sudo telo-control-plane upgrade --bundle <file>");
    expect(stderr).not.toContain("awaits its agent");
  });
});
