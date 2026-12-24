import { listen, type TenRequestHost } from "@telorun/deploy-protocol/fixture-host";
import type { NeedClaim, NeedOffering } from "@telorun/deploy-protocol";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import yargs from "yargs";

import { deployCommand } from "../src/commands/deploy.js";
import type { DeployAccess } from "../src/deploy/control-plane-connection.js";
import { deleteClaim, listClaims } from "../src/deploy/deploy-claims.js";
import { createOffering, deleteOffering, listOfferings, offeringLine, offeringLines, updateOffering } from "../src/deploy/deploy-offerings.js";
import { reportFailure } from "../src/deploy/deploy-report.js";
import { DeploySession } from "../src/deploy/deploy-session.js";
import { listNeeds, setNeed } from "../src/deploy/deploy-values.js";
import { GLOBAL_OPTIONS } from "../src/global-options.js";
import { Output, installOutput } from "../src/output.js";
import type { CliServices } from "../src/share/cli-services.js";
import { parseCommandLine } from "../src/usage-refusal.js";
import { RunnerSignIn } from "../src/sign-in/runner-sign-in.js";
// The full host recognises only its own copy of the class.
import { Refusal } from "../../../packages/deploy-protocol/nodejs/src/fixture-host/index.js";
import { fullHost, fullHostWorld } from "../../../packages/deploy-protocol/nodejs/tests/full-host.js";

/** `telo deploy offerings`, `claims` and `needs set --offering`: what they print and refuse, against the protocol's in-memory host. */

const POSTGRES = { type: { module: "oci://ghcr.io/telorun/postgres", name: "DatabaseAccess" }, version: "17.2.0" };

let dir: string;
let lines: string[];
let restore: () => void;
let served: { host: TenRequestHost; address: string; close(): Promise<void> };
let claims: NeedClaim[];
let deletedClaims: string[];
let needsAnswer: unknown[] | null;

const project = () => [...served.host.projects.values()][0]!;
const stage = (slug: string) => served.host.stagesOf(project().id).find((one) => one.slug === slug)!;
const app = (slug: string) => served.host.appsOf(project().id).find((one) => one.slug === slug)!;
const environmentOf = (slug: string, stageSlug = "production") => served.host.environmentOf(app(slug).id, stage(stageSlug).id)!;

function sessionFor(extra: { stage?: string } = {}): DeploySession {
  const env = { TELO_DEPLOY_TOKEN: served.host.token };
  const access: DeployAccess = { env, credentials: null, signIn: new RunnerSignIn({ env, signInCommand: () => "telo auth login", directory: path.join(dir, "credentials") }) };
  return new DeploySession({ controlPlane: served.address, ...extra }, access, dir);
}

/** The usage refusal of a command line, as the CLI makes it: what it wrote, and the status it set. */
function refused(words: readonly string[]): string[] {
  lines = [];
  parseCommandLine(deployCommand({} as CliServices)(yargs([...words]).scriptName("telo").options(GLOBAL_OPTIONS)).exitProcess(false).wrap(null));
  return lines.map((line) => line.replace(/\n$/, "")).filter((line) => line !== "");
}

/** What a command prints, stdout and stderr in the order written; a failure is reported as the command does. */
async function printed(work: () => Promise<void>): Promise<string[]> {
  lines = [];
  await work().catch((error: unknown) => reportFailure(error));
  return lines.map((line) => line.replace(/\n$/, ""));
}

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-deploy-offerings-")));
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

beforeEach(async () => {
  claims = [];
  deletedClaims = [];
  needsAnswer = null;
  served = await listen((address) =>
    fullHost(address, undefined, {
      handlers: (own) => ({
        listNeeds: (request) => (needsAnswer === null ? own.listNeeds!(request) : { status: 200, body: { items: needsAnswer, nextCursor: null } as never }),
        getTarget: () => ({ status: 200, body: { name: "shop-vm" } as never }),
        listNeedClaims: () => ({ status: 200, body: { items: claims, nextCursor: null } }),
        listProjectNeedClaims: () => ({ status: 200, body: { items: claims, nextCursor: null } }),
        deleteNeedClaim: (request) => {
          const claim = claims.find((one) => one.id === request.parameters.claim);
          if (claim?.need) throw new Refusal("need_claim_attached", `The claim is attached to the need ${claim.need}.`);
          deletedClaims.push(request.parameters.claim!);
          return { status: 202, body: { ...claim!, state: "deleting" } };
        },
        deleteNeedOffering: (request) => {
          if (claims.length > 0) throw new Refusal("need_claim_exists", `The offering holds need claims. ${claims.map((claim) => claim.id).join(", ")}`, { extensions: { needClaimIds: claims.map((claim) => claim.id) } });
          return own.deleteNeedOffering!(request);
        },
      }),
    }),
  );
  const provisioner = served.host.addApp(project(), "postgres-provisioner", { type: "oci", ref: "registry.example.com/acme/postgres-provisioner" });
  for (const environment of served.host.environments.values()) {
    if (environment.appId === provisioner.id) Object.assign(environment, { placement: { kind: "target", targetId: "tgt_1aSd4FgH6j" } });
  }
  fullHostWorld(served.host).provision(environmentOf("postgres-provisioner").id, POSTGRES);
  const write = (chunk: string) => lines.push(chunk);
  restore = installOutput(new Output({ format: "text", stdout: { write }, stderr: { write }, env: { NO_COLOR: "1" } }));
});

afterEach(async () => {
  restore();
  process.exitCode = undefined;
  await served.close();
});

describe("how an offering is written", () => {
  const offering = (extra: Partial<NeedOffering>): NeedOffering => ({
    id: "nof_7c2m1Qx8Zt", name: "postgres", environmentId: "env_1", targetId: "tgt_1", allowedProjectIds: null, type: null, version: null, features: null, external: null, available: false, message: null, ...extra,
  });
  const where = (projects: string[] | null) => ({ app: "postgres-provisioner", stage: "production", target: "shop-vm", projects });

  it("says it reads what the provisioner supplies until the first answer, then who it is open to", () => {
    expect(offeringLine(offering({}), where(["acme"]))).toBe("postgres  postgres-provisioner · production  shop-vm  reading what it supplies");
    expect(offeringLine(offering({ type: { module: "oci://ghcr.io/telorun/postgres", name: "DatabaseAccess" }, available: true, allowedProjectIds: [] }), where([]))).toBe(
      "postgres  postgres-provisioner · production  shop-vm  closed to new claims",
    );
  });

  it("after a change always says who it is open to, even before the first answer", () => {
    expect(offeringLine(offering({}), where(null), "update")).toBe("postgres  postgres-provisioner · production  shop-vm  open to all projects");
    expect(offeringLine(offering({}), where([]), "update")).toBe("postgres  postgres-provisioner · production  shop-vm  closed to new claims");
  });

  it("lists each in columns: type, version, features, audience and why it is unavailable", () => {
    const answered = { type: { module: "oci://ghcr.io/telorun/postgres", name: "DatabaseAccess" }, version: "17.2.0", features: ["pgvector"], available: true };
    const rows = [
      offering({ id: "nof_a", name: "postgres", ...answered }),
      offering({ id: "nof_b", name: "queue", message: "GET /v1/offering: connection refused" }),
      offering({ id: "nof_c", name: "reporting", ...answered, features: [] }),
    ];
    const places = new Map([
      ["nof_a", where(["acme", "globex"])],
      ["nof_b", { ...where(null), app: "queue-provisioner" }],
      ["nof_c", where([])],
    ]);
    expect(offeringLines(rows, places)).toEqual([
      "postgres   postgres-provisioner · production  shop-vm  postgres/DatabaseAccess  17.2.0  features pgvector  open to acme, globex",
      "queue      queue-provisioner · production     shop-vm  open to all projects  unavailable: GET /v1/offering: connection refused",
      "reporting  postgres-provisioner · production  shop-vm  postgres/DatabaseAccess  17.2.0  closed",
    ]);
  });
});

describe("telo deploy offerings", () => {
  it("registers an app's environment for a project by its slug, lists it, restricts it and removes it", async () => {
    const slug = project().slug;
    expect(await printed(() => createOffering(sessionFor(), "postgres", "postgres-provisioner", { allowProject: [slug] }))).toEqual([`postgres  postgres-provisioner · production  shop-vm  open to ${slug}`]);
    expect(await printed(() => listOfferings(sessionFor()))).toEqual([`postgres  postgres-provisioner · production  shop-vm  postgres/DatabaseAccess  17.2.0  open to ${slug}`]);
    expect(await printed(() => updateOffering(sessionFor(), "postgres", { kind: "closed" }))).toEqual(["postgres  postgres-provisioner · production  shop-vm  closed to new claims"]);
    expect(await printed(() => updateOffering(sessionFor(), "postgres", { kind: "all" }))).toEqual(["postgres  postgres-provisioner · production  shop-vm  open to all projects"]);
    expect(await printed(() => deleteOffering(sessionFor(), "postgres"))).toEqual(["  deleted postgres"]);
    expect(await printed(() => listOfferings(sessionFor()))).toEqual([]);
  });

  it("refuses a project or an offering the host does not hold, naming what there is", async () => {
    const unknownProject = await printed(() => createOffering(sessionFor(), "postgres", "postgres-provisioner", { allowProject: ["nowhere"] }));
    expect(unknownProject[0]).toContain("There is no project 'nowhere' that this credential may see.");
    await createOffering(sessionFor(), "postgres", "postgres-provisioner", {}).catch(() => undefined);
    const unknownOffering = await printed(() => deleteOffering(sessionFor(), "postgress"));
    expect(unknownOffering[0]).toContain("There is no offering named 'postgress' (postgres).");
    expect(process.exitCode).toBe(1);
  });

  it("refuses to delete an offering that holds claims, naming them", async () => {
    await createOffering(sessionFor(), "postgres", "postgres-provisioner", {});
    claims = [{ id: "clm_c8f3k2m1x7qz4n6t0w5y9r3hb2", environmentId: "env_x", appId: "app_x", need: "db", detachedAt: null, detachedFrom: null, offering: "postgres", state: "ready", message: null, deletesAt: null }];
    const run = await printed(() => deleteOffering(sessionFor(), "postgres"));
    expect(run.join("\n")).toContain("need_claim_exists");
    expect(run.join("\n")).toContain("The offering holds need claims. clm_c8f3k2m1x7qz4n6t0w5y9r3hb2");
  });

  it("refuses to create an offering for an app whose version declares no provisioner port", async () => {
    const run = await printed(() => createOffering(sessionFor(), "analytics", "shop", {}));
    expect(run.join("\n")).toContain("validation_failed");
    expect(run.join("\n")).toContain("(environmentId: is no environment of a version that declares one telo.run/provisioner+http port)");
  });

  it("is refused before anything is sent by a host that does not serve needOfferings", async () => {
    await served.close();
    served = await listen((address) => fullHost(address, ["needs"]));
    const run = await printed(() => listOfferings(sessionFor()));
    expect(run[0]).toContain("does not serve needOfferings");
  });
});

describe("telo deploy needs list", () => {
  it("lists a need's fields when the host sends no offering member", async () => {
    needsAnswer = [{ need: "db", fields: ["url"] }];
    expect(await printed(() => listNeeds(sessionFor({ stage: "staging" }), "shop"))).toEqual(["shop · staging", "db  url"]);
  });
});

describe("telo deploy needs set --offering", () => {
  it("saves the choice, says that another offering starts empty, and lists it as the need's offering", async () => {
    await createOffering(sessionFor(), "postgres", "postgres-provisioner", {});
    const set = await printed(() => setNeed(sessionFor({ stage: "staging" }), "shop", "db", [], { redeploy: false, offering: "postgres" }, null));
    expect(set).toEqual(["shop · staging", "  saved db: offering postgres", "  A need that names another offering starts empty; what it had is kept 30 days.", "  nothing runs in staging yet; its first deployment applies it"]);
    expect(await printed(() => listNeeds(sessionFor({ stage: "staging" }), "shop"))).toEqual(["shop · staging", "db  offering postgres"]);
  });

  it("prints the host's refusal of a name, with the offerings that are open", async () => {
    await createOffering(sessionFor(), "postgres", "postgres-provisioner", {});
    const run = await printed(() => setNeed(sessionFor({ stage: "staging" }), "shop", "db", [], { redeploy: false, offering: "postgress" }, null));
    expect(run.join("\n")).toContain("No offering postgress is open to this project; open are postgres.");
    expect(run.join("\n")).toContain("validation_failed");
    expect(process.exitCode).toBe(1);
  });

  it("is a usage refusal, exit 2, to give the fields beside --offering or neither", async () => {
    for (const [words, message] of [
      [["deploy", "needs", "set", "shop", "db", "url=x", "--offering", "postgres"], "Give the need's fields or --offering, not both."],
      [["deploy", "needs", "set", "shop", "db"], "Give the need's fields or --offering."],
    ] as const) {
      expect(refused(words).at(-1)).toBe(message);
      expect(process.exitCode).toBe(2);
      process.exitCode = undefined;
    }
  });
});

describe("telo deploy offerings update", () => {
  it("is a usage refusal, exit 2, to give none or two of --allow-project, --all-projects and --closed", () => {
    for (const words of [["deploy", "offerings", "update", "postgres"], ["deploy", "offerings", "update", "postgres", "--all-projects", "--closed"], ["deploy", "offerings", "update", "postgres", "--allow-project", "acme", "--closed"]]) {
      expect(refused(words).at(-1)).toBe("Give one of --allow-project, --all-projects or --closed.");
      expect(process.exitCode).toBe(2);
      process.exitCode = undefined;
    }
  });

  it("takes --allow-project once for each project, without consuming the positionals after it", async () => {
    const parser = deployCommand({} as CliServices)(yargs().scriptName("telo").options(GLOBAL_OPTIONS)).exitProcess(false).wrap(null);
    const argv = await new Promise<Record<string, unknown>>((resolve, reject) => {
      parser.parseAsync(["deploy", "offerings", "create", "--allow-project", "acme", "--allow-project", "globex", "postgres", "postgres-provisioner", "--help"], {}, (error: Error | undefined, parsed: Record<string, unknown>) => (error ? reject(error) : resolve(parsed)));
    });
    expect(argv.allowProject).toEqual(["acme", "globex"]);
    expect((argv._ as string[]).slice(-2)).toEqual(["postgres", "postgres-provisioner"]);
  });
});

describe("telo deploy claims", () => {
  const claim = (extra: Partial<NeedClaim>): NeedClaim => ({
    id: "clm_c8f3k2m1x7qz4n6t0w5y9r3hb2", environmentId: "env_x", appId: "app_x", need: "db", detachedAt: null, detachedFrom: null, offering: "postgres", state: "ready", message: null, deletesAt: null, ...extra,
  });

  it("lists an app's claims, a detached one with where it came from and when it is deleted, and deletes one", async () => {
    claims = [claim({}), claim({ id: "clm_c9a1c7p4w2hd5s8j3v6g1k0xe7", need: null, detachedAt: "2026-12-14T09:12:00Z", detachedFrom: "reports", deletesAt: "2027-01-13T09:12:00Z" })];
    expect(await printed(() => listClaims(sessionFor({ stage: "production" }), "shop"))).toEqual([
      "shop · production",
      "clm_c8f3k2m1x7qz4n6t0w5y9r3hb2  db  postgres  ready",
      "clm_c9a1c7p4w2hd5s8j3v6g1k0xe7  detached from reports, deleted 2027-01-13T09:12:00Z  postgres  ready",
    ]);
    expect(await printed(() => deleteClaim(sessionFor({ stage: "production" }), "shop", "clm_c9a1c7p4w2hd5s8j3v6g1k0xe7"))).toEqual(["shop · production", "  deleting clm_c9a1c7p4w2hd5s8j3v6g1k0xe7 and its data"]);
    expect(deletedClaims).toEqual(["clm_c9a1c7p4w2hd5s8j3v6g1k0xe7"]);
  });

  it("refuses to delete an attached claim, naming its need", async () => {
    claims = [claim({})];
    const run = await printed(() => deleteClaim(sessionFor({ stage: "production" }), "shop", "clm_c8f3k2m1x7qz4n6t0w5y9r3hb2"));
    expect(run.join("\n")).toContain("need_claim_attached");
    expect(run.join("\n")).toContain("The claim is attached to the need db.");
    expect(deletedClaims).toEqual([]);
  });

  it("lists the project's claims naming the environment of one whose environment is gone", async () => {
    claims = [claim({ environmentId: "env_purged", appId: app("shop").id, state: "deleting" })];
    expect(await printed(() => listClaims(sessionFor(), undefined))).toEqual([project().slug, "clm_c8f3k2m1x7qz4n6t0w5y9r3hb2  shop · env_purged  db  postgres  deleting"]);
  });

  it("lists the project's claims with each one's app and stage when no app is named", async () => {
    claims = [claim({ environmentId: environmentOf("shop").id, appId: app("shop").id })];
    expect(await printed(() => listClaims(sessionFor(), undefined))).toEqual([project().slug, "clm_c8f3k2m1x7qz4n6t0w5y9r3hb2  shop · production  db  postgres  ready"]);
  });
});
