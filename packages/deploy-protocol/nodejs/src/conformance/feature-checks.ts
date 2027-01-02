import { EventStreamDecoder } from "../event-stream.js";
import { MEDIA_TYPES } from "../generated/codes.js";
import type { CreatedInvitation, Deployment, DeploymentEvent, Environment, NeedOffering, OpenNeedOffering, Stage, TargetEnvironment, Variable } from "../generated/shapes.js";
import { encodeBase64url } from "../base64url.js";
import { decodeBase64url } from "../base64url.js";
import { decodeToken, encodeToken } from "../tokens.js";
import { versionOfEtag } from "../preconditions.js";
import type { RequestId } from "../requests.js";
import { expect, Skipped } from "./client.js";
import { projectPlacementChoice } from "./placement-choice.js";
import { NO_ID, type CheckContext, type Workspace } from "./runner.js";
import { violations } from "../schema-validator.js";

/** A valid application archive of one `telo.yaml`: the first of @telorun/application-archive's vectors. */
const ARCHIVE = {
  digest: "sha256:535f438f3410971aadd2309739566854c5bc5f5982c0ff8a1eb3f815748f69ce",
  bytes: decodeBase64url(
    "H4sIAAAAAAACA-2TvU7DMBDHPfspTjdDOEOaSt5g4gHYEMPRGDXFjqPEqVShvDuygwpUIJZSCeTfYvm-z_I_GOvPuV-tm60pNoNvxfEhIqrKMp1EdHjS1XLvm-3qsqwqASROwDgE7gXRMZb8uNwf4UUC4JPvHQfUoM7i9XFsbLjZoQakQi2oIEx27jrbrDg0vkUNMRMAW3YmRt4aa32KA8Ct6Yc5ClUR8yXAlGqYNvSpMnfdRTDWFzt2dq7vfD1aM6CG-1Rm7gCAHYf11znfjgCAz01bv2Xtx06-SQI8yEmKjPj0pL_U4yf902J5oH9Vqaz_kxBFouEu_oDrd51IZwLXHFhLgCgvDUlcWTKZTCbzX3gF3hl3-wAMAAA",
  )!,
};

/** Every feature the host advertises. */
export async function featureChecks(context: CheckContext): Promise<void> {
  const { client } = context;
  const within = (feature: string, checks: Readonly<Record<string, () => Promise<void>>>): Promise<void> => each(context, feature, checks);
  const project = (): { project: string } => ({ project: context.need().project.id });
  const environment = (): { environment: string } => ({ environment: context.need().environment.id });
  const projectVersion = async (): Promise<number> => (await client.ok("lookup", { query: { ...project(), stage: context.need().stage.id } })).project.version;
  const scratch = (): Workspace => {
    const workspace = context.need();
    if (!workspace.scratch) throw new Skipped("it would change a project that is not the checks' own");
    return workspace;
  };
  const second = (): NonNullable<Workspace["second"]> => {
    const { second: other } = context.need();
    if (!other) throw new Skipped("the project has one stage");
    return other;
  };
  const running = async (): Promise<Environment> => {
    const now: Environment = await client.ok("getEnvironment", { parameters: environment() });
    if (now.currentDeploymentId === null) throw new Skipped("nothing runs: no version was named to deploy");
    return now;
  };
  /** A versioned resource's preconditions, around a change that changes nothing. */
  const preconditions = async (read: RequestId, write: RequestId, parameters: Record<string, string>, body: Record<string, unknown>): Promise<void> => {
    const called = await client.call(read, { parameters });
    const version = versionOfEtag(called.headers.get("etag") ?? "");
    expect(version !== null && version === called.body?.version, `${read}'s ETag does not name its version`);
    await client.refused(write, "precondition_required", { parameters, body });
    await client.refused(write, "version_mismatch", { parameters, body, ifMatch: version + 1000 });
    const weak = await client.ok(write, { parameters, body, ifMatch: `W/"${version}"` });
    expect(weak.version >= version, `${write} lowered the version`);
  };

  await within("projects.create", {
    unnamed: async () => {
      const called = await client.call("createProject", { body: { name: "日本", ...(await projectPlacementChoice(client)) }, key: context.key() });
      if (called.problem === null) {
        await client.ok("deleteProject", { parameters: { project: called.body.id } });
      }
      expect(called.status === 422 && called.problem?.code === "validation_failed" && called.problem.errors?.some(({ pointer }) => pointer === "/body/slug") === true, `createProject answered ${called.status} ${called.problem?.code ?? ""} to a name that gives no slug and no slug, where 422 validation_failed at /body/slug was due`);
    },
    created: async () => {
      const body = { name: `${context.unique} other`, ...(await projectPlacementChoice(client)) };
      const key = context.key();
      const first = await client.ok("createProject", { body, key });
      expect((await client.ok("createProject", { body, key })).id === first.id, "a repeat with the same key made another project");
      await client.refused("createProject", "slug_taken", { body: { ...body, slug: first.slug }, key: context.key() });
      expect((await client.ok("lookup", { query: { project: first.slug } })).project?.id === first.id, "lookup does not find the new project");
      const { items } = (await client.ok("listStages", { parameters: { project: first.id } })) as { items: Stage[] };
      if (items.length > 0) expect(items[0]!.isDefault && first.defaultStageId === items[0]!.id, "a project's first stage is not its default");
      await client.ok("deleteProject", { parameters: { project: first.id } });
      await client.refused("getProject", "not_found", { parameters: { project: first.id } });
    },
    changed: async () => {
      const { project: { id, name } } = scratch();
      await preconditions("getProject", "updateProject", { project: id }, { name });
    },
    placements: async () => void (await client.all("listProjectPlacements")),
  });

  await within("stages.create", {
    default_kept: async () => {
      const { project: { id }, stage } = scratch();
      const { project: now } = await client.ok("lookup", { query: { project: id, stage: stage.id } });
      expect(now.defaultStageId === stage.id, "creating a second stage moved the default");
    },
    changed: async () => {
      const { stage: { id, name } } = scratch();
      await preconditions("getStage", "updateStage", { stage: id }, { name });
    },
    default_moved: async () => {
      const { stage } = scratch();
      const { stage: other } = second();
      const move = async (stageId: string): Promise<void> => {
        const moved = await client.ok("setDefaultStage", { parameters: project(), body: { stageId }, ifMatch: await projectVersion() });
        expect(moved.defaultStageId === stageId, "the default did not move");
        expect((await client.ok("lookup", { query: project() })).stage?.id === stageId, "lookup does not answer the new default");
      };
      await move(other.id);
      await move(stage.id);
      await client.refused("setDefaultStage", "precondition_required", { parameters: project(), body: { stageId: stage.id } });
      await client.refused("setDefaultStage", "validation_failed", { parameters: project(), body: { stageId: NO_ID }, ifMatch: await projectVersion() });
    },
    slug_taken: async () => {
      const { stage } = scratch();
      await client.refused("createStage", "slug_taken", { parameters: project(), body: { name: stage.name, slug: stage.slug }, key: context.key() });
    },
    deleted: async () => {
      const { project: { id }, stage, app } = scratch();
      const before = await projectVersion();
      const [option] = await client.all("listPlacements", { parameters: { project: id } });
      const { kind, targetId, subscriptionId } = option.placement;
      const third: Stage = await client.ok("createStage", { parameters: { project: id }, body: { name: "Third", placement: kind === "target" ? { kind, targetId } : { kind, subscriptionId } }, key: context.key() });
      expect(third.position === 3 && !third.isDefault, "a stage was not appended");
      expect((await projectVersion()) > before, "a new stage did not change the project's version");
      const { environment: made } = await client.ok("lookup", { query: { project: id, stage: third.id, app: app.id } });
      expect(made, "a new stage has no environment of the project's app");
      // An environment that never had a deployment is no app in the stage: it goes with it.
      await client.ok("deleteStage", { parameters: { stage: third.id } });
      await client.refused("getStage", "not_found", { parameters: { stage: third.id } });
      await client.refused("getEnvironment", "not_found", { parameters: { environment: made.id } });
      expect((await client.ok("lookup", { query: { project: id } })).stage?.id === stage.id, "deleting another stage moved the default");
    },
  });

  await within("stages.order", {
    reordered: async () => {
      scratch();
      const read = async (): Promise<string[]> => (await client.ok("listStages", { parameters: project() })).items.map(({ id }: Stage) => id);
      const before = await read();
      const seen = await projectVersion();
      await client.ok("setStageOrder", { parameters: project(), body: { stageIds: [...before].reverse() }, ifMatch: seen });
      expect(JSON.stringify(await read()) === JSON.stringify([...before].reverse()), "the order did not change");
      await client.refused("setStageOrder", "version_mismatch", { parameters: project(), body: { stageIds: before }, ifMatch: seen });
      await client.ok("setStageOrder", { parameters: project(), body: { stageIds: before }, ifMatch: await projectVersion() });
      await client.refused("setStageOrder", "validation_failed", { parameters: project(), body: { stageIds: before.slice(1) }, ifMatch: await projectVersion() });
    },
  });

  await within("stages.protected", {
    default_refused: async () => {
      const { stage } = scratch();
      const { stage: other } = second();
      const protect = async (id: string, value: boolean): Promise<Stage> => client.ok("updateStage", { parameters: { stage: id }, body: { protected: value }, ifMatch: (await client.ok("getStage", { parameters: { stage: id } })).version });
      expect((await protect(other.id, true)).protected, "the stage is not protected");
      await client.refused("setDefaultStage", "validation_failed", { parameters: project(), body: { stageId: other.id }, ifMatch: await projectVersion() });
      await protect(other.id, false);
      await protect(stage.id, true);
      const { stages } = await client.refused("lookup", "stage_required", { query: project() });
      expect(Array.isArray(stages) && stages.length === 2, "stage_required does not list the stages");
      await protect(stage.id, false);
      await client.ok("setDefaultStage", { parameters: project(), body: { stageId: stage.id }, ifMatch: await projectVersion() });
    },
  });

  /** The scratch stage as it is now, which a move is sent against. */
  const stageNow = async (): Promise<Stage> => {
    const { stage } = scratch();
    const { items } = (await client.ok("listStages", { parameters: project() })) as { items: Stage[] };
    const found = items.find(({ id }) => id === stage.id);
    expect(found, "the stage is not among the project's");
    return found;
  };
  const targetOf = (placement: Stage["placement"]): string => {
    if (placement.kind !== "target") throw new Skipped("the stage is on no target");
    return (placement as { targetId: string }).targetId;
  };
  const moveStageTo = async (stageId: string, targetId: string): Promise<Stage> => {
    const { items } = (await client.ok("listStages", { parameters: project() })) as { items: Stage[] };
    const found = items.find(({ id }) => id === stageId);
    expect(found, "the stage is not among the project's");
    return client.ok("moveStage", { parameters: { stage: stageId }, body: { placement: { kind: "target", targetId } }, ifMatch: found.version });
  };
  const moveTo = async (targetId: string): Promise<Stage> => moveStageTo(scratch().stage.id, targetId);
  /** The stage's environments once nothing of its move goes on by itself, none of it blocked. */
  const arrived = async (stageId: string): Promise<TargetEnvironment[]> => {
    const until = Date.now() + (context.options.deploymentTimeoutMs ?? 600_000);
    for (;;) {
      const items: TargetEnvironment[] = await client.all("listStageEnvironments", { parameters: { stage: stageId } });
      const going = items.filter(({ move }) => move?.status === "waiting" || move?.status === "moving");
      if (going.length === 0) {
        const blocked = items.find(({ move }) => move?.status === "blocked");
        expect(!blocked, `${blocked?.app.slug} could not be moved: ${blocked?.move?.error?.code ?? ""} ${blocked?.move?.error?.message ?? ""}`);
        return items;
      }
      expect(Date.now() < until, `the move of the stage is still going on for ${going.map(({ app }) => app.slug).join(", ")}`);
      await new Promise((resolve) => setTimeout(resolve, context.options.pollMs ?? 1000));
    }
  };

  await within("stages.move", {
    gathered: async () => {
      const stage = await stageNow();
      const targetId = targetOf(stage.placement);
      const moved = await moveTo(targetId);
      expect(moved.id === stage.id && targetOf(moved.placement) === targetId, "moveStage to the stage's own target answered another stage or placement");
      const items: TargetEnvironment[] = await client.all("listStageEnvironments", { parameters: { stage: stage.id } });
      expect(items.some(({ environment: one }) => one.id === context.need().environment.id), "the stage's list does not hold its app's environment");
      expect(items.every((item) => item.stage.id === stage.id && item.environment.stageId === stage.id), "the stage's list holds an environment of another stage");
      expect(items.every(({ move }) => move === null), "a move to the stage's own target moved an app that was on it");
    },
    refused: async () => {
      const { id, version, placement } = await stageNow();
      const parameters = { stage: id };
      const body = { placement: { kind: "target", targetId: targetOf(placement) } };
      await client.refused("moveStage", "precondition_required", { parameters, body });
      await client.refused("moveStage", "version_mismatch", { parameters, body, ifMatch: version + 1000 });
      await client.refused("moveStage", "placement_required", { parameters, body: { placement: { kind: "target", targetId: NO_ID } }, ifMatch: version });
      await client.refused("moveStage", "validation_failed", { parameters, body: { placement: { ...body.placement, namespace: "conformance" } }, ifMatch: version });
    },
    moved: async () => {
      const stage = await stageNow();
      const from = targetOf(stage.placement);
      const options: { placement: Stage["placement"] }[] = await client.all("listPlacements", { parameters: project() });
      const other = options.flatMap(({ placement }) => (placement.kind === "target" ? [targetOf(placement)] : [])).find((targetId) => targetId !== from);
      if (other === undefined) throw new Skipped("the host offers one target");
      const deployed = await running();
      for (const targetId of [other, from]) {
        expect(targetOf((await moveTo(targetId)).placement) === targetId, "the stage's placement did not change at once");
        const item = (await arrived(stage.id)).find(({ environment: one }) => one.id === deployed.id);
        expect(item?.move?.status === "moved" && item.move.deployment?.trigger === "move", "the running app was not moved by a deployment with trigger move");
        expect(targetOf(item.environment.placement) === targetId, "the moved app is not on the stage's target");
        const { id, version } = await stageNow();
        const back = targetId === other ? from : other;
        const refused = await client.refused("updateStage", "stage_in_use", { parameters: { stage: id }, body: { placement: { kind: "target", targetId: back } }, ifMatch: version });
        expect(refused.status === 409, `stage_in_use was answered ${refused.status}`);
      }
    },
    in_use: async () => {
      const { project: { id }, app } = scratch();
      if (!context.options.version) throw new Skipped("no version was named to deploy");
      const options: { placement: Stage["placement"] }[] = await client.all("listPlacements", { parameters: project() });
      const [first, second] = [...new Set(options.flatMap(({ placement }) => (placement.kind === "target" ? [targetOf(placement)] : [])))];
      if (first === undefined || second === undefined) throw new Skipped("the host offers one target");
      const on = (targetId: string): object => ({ placement: { kind: "target", targetId } });
      const made: Stage = await client.ok("createStage", { parameters: { project: id }, body: { name: "In use", ...on(first) }, key: context.key() });
      const parameters = { stage: made.id };
      let deployedIn: string | null = null;
      try {
        const { environment: one } = await client.ok("lookup", { query: { project: id, stage: made.id, app: app.id } });
        expect(one, "a new stage has no environment of the project's app");
        deployedIn = one.id;
        const target = { environment: one.id };
        await context.deploy(one);
        const change = async (targetId: string) => {
          const { items } = (await client.ok("listStages", { parameters: { project: id } })) as { items: Stage[] };
          return client.call("updateStage", { parameters, body: on(targetId), ifMatch: items.find((stage) => stage.id === made.id)!.version });
        };
        const inUse = async (targetId: string, when: string): Promise<void> => {
          const { status, problem } = await change(targetId);
          expect(status === 409 && problem?.code === "stage_in_use", `updateStage answered ${status} ${problem?.code ?? ""} ${when}, where 409 stage_in_use was due`);
        };
        await inUse(second, "while an app is deployed in the stage");
        await client.ok("deleteEnvironment", { parameters: target });
        const changed = await change(second);
        expect(changed.status === 200 && targetOf(changed.body.placement) === second, `updateStage answered ${changed.status} ${changed.problem?.code ?? ""} once the deployed environment was deleted, where 200 with the new placement was due`);
        if (!client.serves("restore")) return;
        const restored: Environment = await client.ok("restoreEnvironment", { parameters: target });
        expect(targetOf(restored.placement) === first, "a restored environment is not on the target it was deleted on");
        await inUse(first, "once the deployed environment was restored");
        await moveStageTo(made.id, second);
        const item = (await arrived(made.id)).find(({ environment: gathered }) => gathered.id === one.id);
        expect(item?.move?.status === "moved" && targetOf(item.environment.placement) === second, "moveStage to the stage's own target did not gather the restored environment");
      } finally {
        // A stage goes once none of its environments that is not deleted has a deployment.
        if (deployedIn !== null) await client.call("deleteEnvironment", { parameters: { environment: deployedIn } });
        await client.ok("deleteStage", { parameters });
      }
    },
  });

  await within("apps.create", {
    changed: async () => {
      const { app: { id, name } } = scratch();
      await preconditions("getApp", "updateApp", { app: id }, { name });
    },
    mismatch: async () => {
      const { project: { id } } = scratch();
      const create = (slug: string, source: unknown, more: object = {}) => ({ parameters: { project: id }, body: { name: slug, slug, source, ...more }, key: context.key() });
      const first = await client.ok("createApp", create("moved", { type: "workspace", path: "apps/moved", name: "Moved" }));
      const again = { type: "workspace", path: "apps/elsewhere", name: "Elsewhere" };
      const { apps } = await client.refused("createApp", "app_source_mismatch", create("elsewhere", again, { missingPaths: ["apps/moved"] }));
      expect(Array.isArray(apps) && apps.some((app: { id: string }) => app.id === first.id), "app_source_mismatch does not name the app it may be");
      await client.refused("createApp", "app_source_mismatch", create("elsewhere", { type: "workspace", path: "apps/elsewhere", name: "Moved" }));
      const other = await client.ok("createApp", create("elsewhere", again, { missingPaths: ["apps/moved"], acceptSource: true }));
      const { version } = await client.ok("getApp", { parameters: { app: first.id } });
      const moved = await client.ok("updateApp", { parameters: { app: first.id }, body: { source: { type: "workspace", path: "apps/here", name: "Here" } }, ifMatch: version });
      expect(moved.source.path === "apps/here", "the app did not move");
      await client.refused("createApp", "slug_taken", create("elsewhere", { type: "workspace", path: "apps/third", name: "Third" }));
      for (const app of [first, other]) await client.ok("deleteApp", { parameters: { app: app.id } });
      expect((await client.ok("lookup", { query: { project: id, app: "moved" } })).app === null, "a deleted app is still found");
    },
    environments: async () => {
      const { app } = scratch();
      const { stage, environment: before } = second();
      const all: Environment[] = await client.all("listEnvironments", { parameters: { app: app.id } });
      expect(all.some(({ id }) => id === before.id), "the environment is not in its app's list");
      await client.refused("createEnvironment", "environment_exists", { parameters: { app: app.id }, body: { stageId: stage.id }, key: context.key() });
      const gone = await client.ok("deleteEnvironment", { parameters: { environment: before.id } });
      expect(gone.deletedAt !== null, "the deleted environment does not say when");
      await client.refused("getEnvironment", "not_found", { parameters: { environment: before.id } });
      const after = await client.ok("createEnvironment", { parameters: { app: app.id }, body: { stageId: stage.id }, key: context.key() });
      expect(after.id !== before.id && after.currentDeploymentId === null, "an environment made again inherited the deleted one");
      if (client.serves("restore")) await client.refused("restoreEnvironment", "environment_exists", { parameters: { environment: before.id } });
      context.workspace!.second = { stage, environment: after };
    },
  });

  await within("restore", {
    environment: async () => {
      const { app } = scratch();
      const { environment: one } = second();
      const gone = await client.ok("deleteEnvironment", { parameters: { environment: one.id } });
      expect(gone.restorableUntil !== null, "the deleted environment cannot be restored");
      const deleted: Environment[] = await client.all("listEnvironments", { parameters: { app: app.id }, query: { deleted: true } });
      expect(deleted.some(({ id }) => id === one.id), "the deleted environment is not among the restorable");
      const back = await client.ok("restoreEnvironment", { parameters: { environment: one.id } });
      expect(back.id === one.id && back.deletedAt === null && back.suspended && back.suspendedReason === "restored", "a restored environment is not itself, suspended as restored");
      if (client.serves("suspend")) await client.ok("resume", { parameters: { environment: one.id } });
    },
    app: async () => {
      const { project: { id } } = scratch();
      const made = await client.ok("createApp", { parameters: { project: id }, body: { name: "Restored", source: { type: "workspace", path: "apps/restored", name: "Restored" } }, key: context.key() });
      const gone = await client.ok("deleteApp", { parameters: { app: made.id } });
      if (gone.restorableUntil === null) throw new Skipped("the host destroys apps at once");
      const deleted: { id: string }[] = await client.all("listApps", { parameters: { project: id }, query: { deleted: true } });
      expect(deleted.some((app) => app.id === made.id), "the deleted app is not among the restorable");
      expect((await client.ok("restoreApp", { parameters: { app: made.id } })).deletedAt === null, "the app was not restored");
      await client.ok("deleteApp", { parameters: { app: made.id } });
    },
  });

  await within("purge", {
    purged: async () => {
      const { project: { id } } = scratch();
      const made = await client.ok("createApp", { parameters: { project: id }, body: { name: "Purged", source: { type: "workspace", path: "apps/purged", name: "Purged" } }, key: context.key() });
      const gone = await client.ok("deleteApp", { parameters: { app: made.id }, query: { purge: true } });
      expect(gone.restorableUntil === null, "a purged app can be restored");
      if (client.serves("restore")) await client.refused("restoreApp", "not_found", { parameters: { app: made.id } });
    },
  });

  await within("variables", {
    written: async () => {
      const read = (query = {}) => client.call("listVariables", { parameters: environment(), query });
      const before = await read();
      const { revision } = before.body;
      expect(versionOfEtag(before.headers.get("etag") ?? "") === revision, "the ETag does not name the revision");
      const written = await client.ok("writeVariables", { parameters: environment(), body: { set: { CONFORMANCE_PLAIN: { value: "plain" }, CONFORMANCE_SECRET: { value: "secret", secret: true } } } });
      expect(written.revision > revision, "a change is not a new revision");
      const all: Variable[] = await client.all("listVariables", { parameters: environment() });
      const named = (name: string): Variable | undefined => all.find((variable) => variable.name === name);
      expect(named("CONFORMANCE_PLAIN")?.value === "plain", "a plain value is not listed");
      expect(named("CONFORMANCE_SECRET")?.secret && named("CONFORMANCE_SECRET")!.value === null, "a secret's value is listed");
      expect((await read({ name: "CONFORMANCE_PLAIN" })).body.items.length === 1, "`name` does not narrow the list");
      await client.refused("writeVariables", "version_mismatch", { parameters: environment(), body: { unset: ["CONFORMANCE_PLAIN"] }, ifMatch: revision });
      await client.ok("writeVariables", { parameters: environment(), body: { set: { CONFORMANCE_SECRET: { value: "other" } } } });
      expect((await read({ name: "CONFORMANCE_SECRET" })).body.items[0]?.secret, "a secret written again is listed");
    },
    refused: async () => {
      await client.refused("writeVariables", "variable_name_invalid", { parameters: environment(), body: { set: { "NOT-A-NAME": { value: "x" } } } });
      await client.refused("writeVariables", "variable_reserved", { parameters: environment(), body: { set: { CONFORMANCE_ATOMIC: { value: "x" }, TELO_HOST_STATE_DIR: { value: "x" } } } });
      expect((await client.ok("listVariables", { parameters: environment(), query: { name: "CONFORMANCE_ATOMIC" } })).items.length === 0, "a refused change was made in part");
    },
    changed: async () => {
      const now = await running();
      expect(now.configurationChanged !== null, "a saved variable is not announced");
      const { variables } = now.configurationChanged;
      expect(variables.length === 0 || variables.includes("CONFORMANCE_PLAIN"), "the changed variable is not named");
    },
    unset: async () => {
      await client.ok("writeVariables", { parameters: environment(), body: { unset: ["CONFORMANCE_PLAIN", "CONFORMANCE_SECRET", "NEVER_THERE"] } });
      expect((await client.ok("listVariables", { parameters: environment(), query: { name: "CONFORMANCE_SECRET" } })).items.length === 0, "an unset variable is listed");
    },
  });

  await within("needs", {
    written: async () => {
      const at = { ...environment(), need: "conformanceNeed" };
      await client.ok("setNeed", { parameters: at, body: { values: { url: "postgres://example.com/x", password: "secret" } } });
      const one = await client.call("getNeed", { parameters: at });
      expect(one.body.fields.length === 2 && !JSON.stringify(one.body).includes("secret"), "the need's fields are not listed by name alone");
      await client.ok("setNeed", { parameters: at, body: { values: { url: "postgres://example.com/y" } } });
      expect((await client.ok("getNeed", { parameters: at })).fields.length === 1, "setting a need does not replace its whole set");
      expect((await client.all("listNeeds", { parameters: environment() })).some(({ need }) => need === "conformanceNeed"), "the need is not listed");
      await client.ok("unsetNeed", { parameters: at });
      await client.refused("getNeed", "not_found", { parameters: at });
    },
  });

  await within("events", {
    followed: async () => {
      const { currentDeploymentId } = await running();
      const parameters = { deployment: currentDeploymentId! };
      const events = await streamed<DeploymentEvent>(context, "streamDeploymentEvents", "DeploymentEvent", { parameters });
      expect(events.length > 0, "a deployment has no events");
      expect(events.every(({ data, id }, at) => id === String(data.seq) && (at === 0 || data.seq > events[at - 1]!.data.seq)), "the events' ids are not their growing seq");
      expect(events.at(-1)!.data.status === "healthy", "the last event is not the end");
      const after = await client.call("streamDeploymentEvents", { parameters, headers: { "last-event-id": events.at(-1)!.id! } });
      expect(after.status === 204, "after the last event of a finished deployment, the stream is not 204");
    },
  });

  await within("logs", {
    read: async () => {
      const called = await client.call("streamLogs", { parameters: environment(), query: { follow: false, tail: 10 } });
      if (called.status === 204) return;
      const events = await streamed<{ type: string }>(context, "streamLogs", "LogEvent", { parameters: environment(), query: { follow: false, tail: 10 } }, called.response);
      expect(events.at(-1)?.data.type === "end", "a log stream that does not follow does not end with `end`");
    },
    until: async () => {
      await client.refused("streamLogs", "validation_failed", { parameters: environment(), query: { follow: true, until: new Date().toISOString() } });
    },
  });

  await within("cancel", {
    over: async () => {
      const { currentDeploymentId } = await running();
      const { deploymentStatus } = await client.refused("cancelDeployment", "deployment_not_cancelable", { parameters: { deployment: currentDeploymentId! } });
      expect(deploymentStatus === "healthy", "the refusal does not say the deployment's status");
    },
  });

  const operation = async (id: RequestId, trigger: Deployment["trigger"], at: Environment, body: object): Promise<Deployment> => {
    await client.refused(id, "idempotency_key_required", { parameters: { environment: at.id }, body });
    const key = context.key();
    const made: Deployment = await client.ok(id, { parameters: { environment: at.id }, body, key });
    expect(made.trigger === trigger, `${id} made a deployment with the trigger ${made.trigger}`);
    expect((await client.ok(id, { parameters: { environment: at.id }, body, key })).id === made.id, "a repeat with the same key made another deployment");
    return context.settled(made);
  };

  await within("redeploy", {
    current: async () => {
      const now = await running();
      const made = await operation("redeploy", "redeploy", now, {});
      const before: Deployment = await client.ok("getDeployment", { parameters: { deployment: now.currentDeploymentId! } });
      expect(made.sourceDeploymentId === before.id && JSON.stringify(made.version) === JSON.stringify(before.version) && made.runtime?.telo === before.runtime?.telo, "a redeploy does not repeat the current version and runtime");
      expect((await client.ok("getEnvironment", { parameters: environment() })).configurationChanged === null, "after a redeploy something is still not deployed");
    },
  });

  await within("restart", { current: async () => void (await operation("restart", "restart", await running(), {})) });

  await within("rollback", {
    previous: async () => {
      const now = await running();
      const made = await operation("rollback", "rollback", now, {});
      expect(made.sourceDeploymentId !== null && made.sourceDeploymentId !== now.currentDeploymentId, "a rollback repeats the current deployment");
    },
    none: async () => {
      scratch();
      const { environment: fresh } = second();
      await client.refused("rollback", "rollback_candidate_missing", { parameters: { environment: fresh.id }, body: {}, key: context.key() });
    },
  });

  await within("variables.erase", {
    erased: async () => {
      await running();
      if (!client.serves("rollback")) throw new Skipped("erasing shows in a rollback, which the host does not serve");
      const write = (body: object) => client.ok("writeVariables", { parameters: environment(), body });
      await write({ set: { CONFORMANCE_LEAKED: { value: "secret", secret: true } } });
      const leaked = await context.deploy(context.need().environment);
      await write({ unset: ["CONFORMANCE_LEAKED"], eraseRecorded: ["CONFORMANCE_LEAKED"] });
      if (client.serves("restart")) {
        const refused = await client.refused("restart", "recorded_value_erased", { parameters: environment(), body: {}, key: context.key() });
        expect(refused.redeployDeploymentId === leaked.id, "a restart's refusal does not name the deployment a redeploy works from");
      }
      await context.deploy(context.need().environment);
      const { names } = await client.refused("rollback", "recorded_value_erased", { parameters: environment(), body: { deploymentId: leaked.id }, key: context.key() });
      expect(Array.isArray(names) && names.includes("CONFORMANCE_LEAKED"), "the refusal does not name the variable");
    },
  });

  await within("promote", {
    promoted: async () => {
      const source = await running();
      const { environment: destination } = second();
      const body = { sourceEnvironmentId: source.id, sourceDeploymentId: source.currentDeploymentId! };
      const parameters = { environment: destination.id };
      const { currentDeploymentId } = await client.refused("promote", "source_deployment_changed", { parameters, body: { ...body, sourceDeploymentId: NO_ID }, key: context.key() });
      expect(currentDeploymentId === source.currentDeploymentId, "the refusal does not say what the source runs");
      await client.refused("promote", "promotion_source_invalid", { parameters: { environment: source.id }, body, key: context.key() });
      const made = await operation("promote", "promote", destination, body);
      const from: Deployment = await client.ok("getDeployment", { parameters: { deployment: body.sourceDeploymentId } });
      expect(made.sourceDeploymentId === from.id && JSON.stringify(made.version) === JSON.stringify(from.version) && made.runtime?.telo === from.runtime?.telo, "a promotion does not run what the source runs");
      if (made.spec?.closure && from.spec?.closure) expect(made.spec.closure === from.spec.closure, "a promotion runs another closure");
    },
  });

  await within("suspend", {
    suspended: async () => {
      scratch();
      const { environment: one } = second();
      const parameters = { environment: one.id };
      const suspended = await client.ok("suspend", { parameters });
      expect(suspended.suspended && suspended.suspendedReason === "requested", "the environment is not suspended as requested");
      expect((await client.ok("suspend", { parameters })).suspended, "suspending twice is not once");
      await client.refused("createDeployment", "environment_suspended", { parameters, body: { version: context.options.version ?? { type: "oci", version: "conformance", ref: "registry.example.com/acme/shop" } }, key: context.key() });
      const resumed = await client.ok("resume", { parameters });
      expect(!resumed.suspended && resumed.suspendedReason === null, "the environment did not resume");
    },
  });

  await within("scale", {
    scaled: async () => {
      const { environment: one } = scratch();
      const count = Math.min(one.limits.instances.max, one.replicas + 1);
      expect((await client.ok("scale", { parameters: environment(), body: { replicas: count } })).replicas === count, "the count did not change");
      await client.ok("scale", { parameters: environment(), body: { replicas: one.replicas } });
    },
  });

  await within("scale.toZero", {
    cap: async () => {
      scratch();
      const parameters = environment();
      const now: Environment = await client.ok("getEnvironment", { parameters });
      const { scaleToZero: cap } = now.limits;
      if (cap === "optional") {
        const { body: set, problem } = await client.call("scale", { parameters, body: { scaleToZero: true } });
        if (problem?.code === "version_not_wakeable" && now.currentDeploymentId !== null) throw new Skipped("the version deployed declares no TCP port open to the network");
        expect(problem === null, `scale was refused: ${problem?.status} ${problem?.code}`);
        const back = await client.ok("scale", { parameters, body: { scaleToZero: now.scaleToZero } });
        expect(set.scaleToZero === true && set.scaledToZero === false, "scaleToZero true did not answer scaleToZero true with scaledToZero false");
        expect(back.scaleToZero === now.scaleToZero, "the setting was not put back");
      } else if (cap === "required") {
        expect(now.scaleToZero, "the cap is required and the environment does not scale to zero");
        const refusal = await client.refused("scale", "validation_failed", { parameters, body: { scaleToZero: false } });
        expect(refusal.status === 422 && refusal.errors?.some(({ pointer }) => pointer === "/body/scaleToZero") === true, "scaleToZero false was not refused with 422 at /body/scaleToZero");
      } else {
        throw new Skipped(`the placement's cap is ${cap}, neither optional nor required`);
      }
    },
  });

  await within("resources", {
    changed: async () => {
      const { environment: { id, memoryMiB } } = scratch();
      await preconditions("getEnvironment", "updateEnvironment", { environment: id }, { memoryMiB });
    },
  });

  await within("volumes", {
    listed: async () => {
      await client.all("listVolumes", { parameters: environment() });
      await client.all("listProjectVolumes", { parameters: project() });
    },
    missing: async () => void (await client.refused("deleteVolume", "not_found", { parameters: { ...environment(), volume: NO_ID } })),
  });
  await within("volumes.move", { missing: async () => void (await client.refused("moveVolume", "not_found", { parameters: { ...environment(), volume: NO_ID }, body: { need: "data" } })) });
  await within("needOfferings", {
    listed: async () => {
      const offerings: NeedOffering[] = await client.all("listNeedOfferings");
      const { project: { id: project } } = context.need();
      const open: OpenNeedOffering[] = (await client.ok("getEnvironment", { parameters: environment() })).needOfferings;
      let last = -1;
      for (const { name } of open) {
        const at = offerings.findIndex((one) => one.name === name);
        const one = offerings[at];
        expect(one !== undefined && one.available && (one.allowedProjectIds === null || one.allowedProjectIds.includes(project)), `Environment.needOfferings holds ${name}, which no new claim of the project can be made from`);
        expect(at > last, "Environment.needOfferings is not oldest first");
        last = at;
      }
    },
    missing: async () => {
      const parameters = { offering: NO_ID };
      await client.refused("getNeedOffering", "not_found", { parameters });
      await client.refused("updateNeedOffering", "not_found", { parameters, body: { allowedProjectIds: null } });
      await client.refused("deleteNeedOffering", "not_found", { parameters });
    },
    unprovisioned: async () => {
      const { environment: { id } } = scratch();
      const called = await client.call("createNeedOffering", { body: { name: `no${context.unique.slice(-10)}`, environmentId: id } });
      if (called.problem === null) {
        await client.ok("deleteNeedOffering", { parameters: { offering: called.body.id } });
        throw new Skipped("the version deployed declares a telo.run/provisioner+http port");
      }
      expect(called.status === 422 && called.problem.code === "validation_failed" && called.problem.errors?.some(({ pointer }) => pointer === "/body/environmentId") === true, `createNeedOffering answered ${called.status} ${called.problem.code} for an environment with no provisioner port, where 422 validation_failed at /body/environmentId was due`);
    },
    named: async () => {
      if (!client.serves("needs")) throw new Skipped("the host serves no need values");
      const parameters = { ...environment(), need: "conformanceOfferedNeed" };
      const unknown = await client.refused("setNeed", "validation_failed", { parameters, body: { offering: "conformancenone" } });
      expect(unknown.status === 422 && unknown.errors?.some(({ pointer }) => pointer === "/body/offering") === true, `an unknown offering was not refused with 422 at /body/offering`);
      for (const body of [{ values: { url: "postgres://example.com/x" }, offering: "conformancenone" }, {}]) {
        const both = await client.refused("setNeed", "validation_failed", { parameters, body });
        expect(both.status === 422 && both.errors?.some(({ pointer }) => pointer === "/body") === true, "values and offering together, or neither, were not refused with 422 at /body");
      }
    },
  });

  await within("needClaims", {
    listed: async () => {
      await client.all("listNeedClaims", { parameters: environment() });
      await client.all("listProjectNeedClaims", { parameters: project() });
    },
    missing: async () => void (await client.refused("deleteNeedClaim", "not_found", { parameters: { ...environment(), claim: NO_ID } })),
  });

  await within("addresses", {
    listed: async () => void (await client.all("listAddresses", { parameters: environment() })),
    missing: async () => void (await client.refused("setAddress", "not_found", { parameters: { ...environment(), need: "conformanceNoSuchNeed" }, body: { domain: null, extraDomains: [] } })),
  });

  await within("domains", {
    added: async () => {
      const domain = `${context.unique}.example.com`;
      const made = await client.ok("createDomain", { parameters: environment(), body: { domain }, key: context.key() });
      const parameters = { ...environment(), domain: made.id };
      expect((await client.all("listDomains", { parameters: environment() })).some(({ id }) => id === made.id), "the domain is not listed");
      await client.refused("createDomain", "address_in_use", { parameters: environment(), body: { domain }, key: context.key() });
      const records = await client.call("connectDomain", { parameters });
      if (records.status === 200 && made.challenge) expect(records.body.records.some(({ type, value }: { type: string; value: string }) => type === "TXT" && value === made.challenge.value), "the records to create hold no proof");
      const checked = await client.call("verifyDomain", { parameters });
      if (checked.status === 200) expect(checked.body.verified || checked.body.lastCheck !== null, "a check says nothing of what it found");
      await client.ok("deleteDomain", { parameters });
      await client.refused("getDomain", "not_found", { parameters });
    },
  });

  await within("baseDomains", {
    added: async () => {
      const domain = `${context.unique}.example.net`;
      const made = await client.ok("createBaseDomain", { body: { domain }, key: context.key() });
      const parameters = { baseDomain: made.id };
      expect((await client.all("listBaseDomains")).some(({ id }) => id === made.id), "the base domain is not listed");
      await client.refused("createBaseDomain", "base_domain_in_use", { body: { domain }, key: context.key() });
      await client.ok("verifyBaseDomain", { parameters });
      await client.ok("deleteBaseDomain", { parameters });
      await client.refused("getBaseDomain", "not_found", { parameters });
    },
  });

  await within("targets", {
    listed: async () => {
      const page = await client.ok("listTargets", { query: { limit: 1 } });
      expect(Array.isArray(page.drivers), "the first page lists no drivers");
    },
    enrolled: async () => {
      const made = await client.ok("createTarget", { body: { name: context.unique }, key: context.key() });
      const parameters = { target: made.id };
      try {
        await preconditions("getTarget", "updateTarget", parameters, { name: made.name });
        const first = await client.ok("createEnrollment", { parameters });
        const { kind, address } = decodeToken(first.token);
        expect(kind === "enrollment" && address === client.address, "the enrollment token is not one of this address");
        const called = await client.call("getAccess", { token: first.token });
        expect(called.status === 401, "an enrollment token answers as a credential");
        expect((await client.ok("createEnrollment", { parameters })).token !== first.token, "an enrollment token was shown twice");
        await client.ok("revokeAgent", { parameters });
      } finally {
        await client.ok("deleteTarget", { parameters });
      }
      await client.refused("getTarget", "not_found", { parameters });
    },
  });

  await within("targets.drain", {
    destination: async () => {
      const made = await client.ok("createTarget", { body: { name: context.unique }, key: context.key() });
      const parameters = { target: made.id };
      try {
        await client.refused("drainTarget", "placement_required", { parameters, body: { toTargetId: made.id } });
        expect((await client.all("listTargetEnvironments", { parameters })).length === 0, "a target nothing was put on lists an environment");
        expect((await client.all("listForwards", { parameters })).length === 0, "a target nothing was put on lists a forward");
        expect(made.forwarding === 0, "a target nothing was put on says it forwards an address");
        expect((await client.ok("undrainTarget", { parameters })).drain === null, "a target that was never drained says it is");
      } finally {
        await client.ok("deleteTarget", { parameters });
      }
    },
  });

  /** A stage id nothing has. */
  const noStage = "stg_0000000000000000000000";
  /** A project id nothing has. */
  const noProject = "prj_0000000000000000000000";
  /** Holds a creation whose limit names what nothing has to its refusal at the pointer, removing what a host made of it. */
  const unknownLimit = async (create: RequestId, pointer: string, sent: Parameters<typeof client.call>[1], remove: (made: any) => Promise<unknown>): Promise<void> => {
    const called = await client.call(create, sent);
    if (called.problem === null) await remove(called.body);
    expect(
      called.status === 422 && called.problem?.code === "validation_failed" && called.problem.errors?.some((error) => error.pointer === pointer) === true,
      `${create} answered ${called.status} ${called.problem?.code ?? ""} to a ${pointer.startsWith("/body/stages") ? "stage" : "project"} id nothing has, where 422 validation_failed at ${pointer} was due`,
    );
  };
  const revoke = ({ record }: { record: { id: string } }): Promise<unknown> => client.ok("revokeToken", { parameters: { token: record.id } });
  const removeTrust = ({ id }: { id: string }): Promise<unknown> => client.ok("deleteTrust", { parameters: { trust: id } });

  await within("tokens", {
    unknown_stage: async () => {
      const body = { name: context.unique, role: "deployer", projects: [context.need().project.id], stages: [noStage] };
      await unknownLimit("createToken", "/body/stages/0", { body }, revoke);
    },
    unknown_project: async () => {
      await unknownLimit("createToken", "/body/projects/0", { body: { name: context.unique, role: "deployer", projects: [noProject] } }, revoke);
    },
    host: async () => {
      const { project: { id } } = context.need();
      const made = await client.ok("createToken", { body: { name: context.unique, role: "admin", projects: [id] } });
      const { token } = made;
      /** The refusal of what only the host's admin may do names no role, and says who may. */
      const hostOnly = (request: RequestId, { requiredRole, detail }: Readonly<Record<string, unknown>>): void => {
        expect(requiredRole === null && typeof detail === "string" && detail !== "", `${request} names a role, or does not say who may`);
      };
      const refused = async (request: RequestId): Promise<void> => hostOnly(request, await client.refused(request, "insufficient_role", { token }));
      try {
        await refused("listTokens");
        if (client.serves("projects.create")) {
          const called = await client.call("createProject", { body: { name: `${context.unique} refused` }, key: context.key(), token });
          if (called.problem === null) await client.ok("deleteProject", { parameters: { project: called.body.id } });
          expect(called.problem?.code === "insufficient_role", `createProject answered ${called.status} ${called.problem?.code ?? ""} where insufficient_role was due`);
          hostOnly("createProject", called.problem);
          await refused("listProjectPlacements");
        }
      } finally {
        await revoke(made);
      }
    },
    limited: async () => {
      const { project: { id, slug }, environment: one } = context.need();
      const made = await client.ok("createToken", { body: { name: context.unique, role: "viewer", projects: [id] } });
      const { token } = made;
      const { kind, address } = decodeToken(token);
      expect(kind === "deploy" && address === client.address, "the token is not a deploy token of this address");
      const access = await client.ok("getAccess", { token });
      expect(access.role === "viewer" && JSON.stringify(access.projects) === JSON.stringify([id]), "the token may do something else than it was made for");
      expect((await client.all("listProjects", { token })).every((project) => project.id === id), "a token limited to a project sees another");
      expect((await client.ok("lookup", { token, query: { project: slug } })).project?.role === "viewer", "a project does not say the caller's role");
      await client.refused("createDeployment", "insufficient_role", { token, parameters: { environment: one.id }, body: { version: context.options.version ?? { type: "oci", version: "conformance" } }, key: context.key() });
      await client.refused("listTokens", "insufficient_role", { token });
      const listed: object[] = await client.all("listTokens");
      expect(!JSON.stringify(listed).includes(decodeToken(token).secret) && listed.some((entry) => (entry as { id: string }).id === made.record.id), "the list does not hold the token without its secret");
      await client.ok("revokeToken", { parameters: { token: made.record.id } });
      await client.refused("getAccess", "unauthorized", { token });
    },
    other_project: async () => {
      const { stage } = scratch();
      const made = await client.ok("createProject", { body: { name: `${context.unique} apart`, ...(await projectPlacementChoice(client)) }, key: context.key() });
      try {
        const limited = await client.ok("createToken", { body: { name: context.unique, role: "deployer", stages: [stage.id] } });
        const { token } = limited;
        try {
          const role = (await client.ok("lookup", { token, query: { project: made.id } })).project?.role;
          expect(role === "viewer", `a credential limited to a stage of one project is ${String(role)} in another, where viewer was due`);
          const body = { name: "Apart", slug: "apart", source: { type: "workspace", path: "apps/apart", name: "Apart" }, acceptSource: true };
          const called = await client.call("createApp", { token, parameters: { project: made.id }, body, key: context.key() });
          if (called.problem === null) await client.ok("deleteApp", { parameters: { app: called.body.id }, query: client.serves("purge") ? { purge: true } : {} });
          expect(called.problem?.code === "insufficient_role", `createApp answered ${called.status} ${called.problem?.code ?? ""} in another project than the credential's stage is of, where insufficient_role was due`);
        } finally {
          await revoke(limited);
        }
      } finally {
        await client.ok("deleteProject", { parameters: { project: made.id } });
      }
    },
    stage: async () => {
      const { project: { id }, stage, environment: one } = context.need();
      const { environment: other } = second();
      const made = await client.ok("createToken", { body: { name: context.unique, role: "deployer", projects: [id], stages: [stage.id] } });
      const body = { version: context.options.version ?? { type: "oci", version: "conformance" } };
      const { stageId } = await client.refused("createDeployment", "insufficient_role", { token: made.token, parameters: { environment: other.id }, body, key: context.key() });
      expect(stageId === other.stageId, "the refusal does not name the stage");
      const called = await client.call("createDeployment", { token: made.token, parameters: { environment: one.id }, body });
      expect(called.problem?.code === "idempotency_key_required", "a token for a stage may not deploy to it");
      if (client.serves("stages.protected")) {
        const protect = async (value: boolean): Promise<void> => void (await client.ok("updateStage", { parameters: { stage: stage.id }, body: { protected: value }, ifMatch: (await client.ok("getStage", { parameters: { stage: stage.id } })).version }));
        scratch();
        await protect(true);
        const named = await client.call("createDeployment", { token: made.token, parameters: { environment: one.id }, body });
        await protect(false);
        await client.ok("setDefaultStage", { parameters: { project: id }, body: { stageId: stage.id }, ifMatch: await projectVersion() });
        expect(named.problem?.code === "idempotency_key_required", "a token naming a protected stage may not deploy to it");
      }
      await client.ok("revokeToken", { parameters: { token: made.record.id } });
    },
  });

  /** An invitation made for a check, revoked after it. */
  const invited = async <Result>(body: (made: CreatedInvitation) => Promise<Result>): Promise<Result> => {
    const made: CreatedInvitation = await client.ok("createInvitation", { parameters: project(), body: { role: "viewer" } });
    try {
      return await body(made);
    } finally {
      await client.call("revokeInvitation", { parameters: { invitation: made.record.id } });
    }
  };
  const members: Record<string, () => Promise<void>> = {
    invitations: async () => {
      await invited(async ({ token, url, record }) => {
        const { kind, address, secret } = decodeToken(token);
        expect(kind === "project-invitation" && address === client.address, "the token is not a project invitation of this address");
        expect(url === null || url.endsWith(`#invitation=${token}`), "the url does not hold the token as its fragment");
        const listed: { id: string }[] = await client.all("listInvitations", { parameters: project() });
        expect(listed.some(({ id }) => id === record.id) && !JSON.stringify(listed).includes(secret), "the list does not hold the invitation without its token");
        await client.ok("revokeInvitation", { parameters: { invitation: record.id } });
        expect(!(await client.all("listInvitations", { parameters: project() })).some(({ id }) => id === record.id), "a revoked invitation is listed");
        await client.refused("revokeInvitation", "not_found", { parameters: { invitation: record.id } });
      });
    },
    account_required: async () => {
      await invited(async ({ token }) => {
        const invented = encodeToken({ kind: "project-invitation", address: client.address, secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))) });
        for (const one of [token, invented]) {
          await client.refused("readInvitation", "account_required", { body: { token: one } });
          await client.refused("acceptInvitation", "account_required", { body: { token: one }, key: context.key() });
        }
      });
    },
    none_made: async () => {
      scratch();
      expect((await client.all("listMembers", { parameters: project() })).length === 0, "a project a deploy token made has a member");
    },
    unknown_account: async () => {
      const accountId = "acc_0000000000000000000000";
      const parameters = { ...project(), account: accountId };
      await client.refused("addMember", "not_found", { parameters: project(), body: { accountId, role: "viewer" }, key: context.key() });
      await client.refused("updateMember", "not_found", { parameters, body: { role: "viewer" } });
      await client.refused("removeMember", "not_found", { parameters });
    },
    unknown_stage: async () => {
      await unknownLimit("createInvitation", "/body/stages/0", { parameters: project(), body: { role: "viewer", stages: [noStage] } }, ({ record }) => client.ok("revokeInvitation", { parameters: { invitation: record.id } }));
    },
    limited: async () => {
      if (!client.serves("tokens")) throw new Skipped("the host makes no deploy tokens");
      const { project: { id }, stage } = context.need();
      const made = await client.ok("createToken", { body: { name: context.unique, role: "deployer", projects: [id], stages: [stage.id] } });
      const { token } = made;
      try {
        const { items } = (await client.ok("listStages", { token, parameters: { project: id } })) as { items: Stage[] };
        expect(items.every((one) => one.role === (one.id === stage.id ? "deployer" : "viewer")), "a stage does not say the role of a credential limited to one");
        expect((await client.ok("lookup", { token, query: { project: id } })).project?.role === "deployer", "a credential limited to stages is not `deployer` in the project as a whole");
        if (client.serves("apps.create") && context.need().scratch) {
          const app = await client.ok("createApp", { token, parameters: { project: id }, body: { name: "Limited", slug: "limited", source: { type: "workspace", path: "apps/limited", name: "Limited" }, acceptSource: true }, key: context.key() });
          await client.ok("deleteApp", { parameters: { app: app.id }, query: client.serves("purge") ? { purge: true } : {} });
        }
        if (client.serves("stages.create") && context.need().scratch) {
          const { requiredRole } = await client.refused("createStage", "insufficient_role", { token, parameters: { project: id }, body: { name: "Refused" }, key: context.key() });
          expect(requiredRole === "admin", `createStage was refused naming the role ${String(requiredRole)}`);
        }
      } finally {
        await client.ok("revokeToken", { parameters: { token: made.record.id } });
      }
    },
  };
  if (client.serves("members")) await within("members", members);
  else for (const name of Object.keys(members)) await context.check(`members.${name}`, "members", async () => {
    throw new Skipped("the host does not advertise members");
  });

  await within("trusts", {
    unknown_stage: async () => {
      const body = { type: "github", name: context.unique, repository: "acme/shop", role: "deployer", projects: [context.need().project.id], stages: [noStage] };
      await unknownLimit("createTrust", "/body/stages/0", { body, key: context.key() }, removeTrust);
    },
    unknown_project: async () => {
      const body = { type: "github", name: context.unique, repository: "acme/shop", role: "deployer", projects: [noProject] };
      await unknownLimit("createTrust", "/body/projects/0", { body, key: context.key() }, removeTrust);
    },
    added: async () => {
      const body = { type: "github", name: context.unique, repository: "acme/shop", ref: "refs/heads/main", role: "deployer", projects: [context.need().project.id] };
      const made = await client.ok("createTrust", { body, key: context.key() });
      expect(made.claims.repository?.[0] === "acme/shop" && made.claims.ref?.[0] === "refs/heads/main", "the trust does not say what it holds tokens to");
      expect((await client.all("listTrusts")).some(({ id }) => id === made.id), "the trust is not listed");
      await client.ok("deleteTrust", { parameters: { trust: made.id } });
      expect(!(await client.all("listTrusts")).some(({ id }) => id === made.id), "a deleted trust is listed");
    },
    exchange: async () => {
      const exchange = client.discovery.authorization.find(({ type }) => type === "id-token");
      expect(exchange?.url, "a host with trusts advertises no id-token exchange");
      const response = await (context.options.fetch ?? globalThis.fetch)(exchange.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: `${encodeBase64url(new TextEncoder().encode("{}"))}.e30.x` }) });
      expect(response.status === 401, `the id-token exchange answered ${response.status} to a token that is none`);
    },
  });

  await within("defaultPlacement", {
    kept: async () => {
      const called = await client.call("getDefaultPlacement");
      if (called.status === 404) return;
      const { kind, targetId, subscriptionId } = called.body.placement;
      const set = await client.ok("setDefaultPlacement", { body: { placement: kind === "target" ? { kind, targetId } : { kind, subscriptionId } } });
      expect(set.placement.kind === kind, "setting the default again changed it");
    },
  });

  await within("placements.subscription", {
    unknown: async () => {
      scratch();
      await client.refused("createStage", "placement_required", { parameters: project(), body: { name: "Nowhere", placement: { kind: "subscription", subscriptionId: NO_ID } }, key: context.key() });
    },
  });

  await within("deploymentState", {
    read: async () => {
      const { app, environment: one } = context.need();
      const state = await client.all("getDeploymentState", { parameters: project() });
      const mine = state.find((entry) => entry.app.id === app.id);
      expect(mine?.environments.some((entry: { environment: Environment }) => entry.environment.id === one.id), "the app and its environment are not in the state");
      expect(JSON.stringify(state.map((entry) => entry.app.id)) === JSON.stringify((await client.all("listApps", { parameters: project() })).map(({ id }) => id)), "the state is not in the order of the apps");
    },
  });

  await within("archives", {
    stored: async () => {
      const parameters = { ...project(), digest: ARCHIVE.digest };
      const before = await client.call("headArchive", { parameters });
      const put = await client.call("putArchive", { parameters, bytes: ARCHIVE.bytes });
      expect(put.status === (before.status === 404 ? 201 : 200), `putArchive answered ${put.status} ${put.problem?.code ?? ""}`);
      expect((await client.call("putArchive", { parameters, bytes: ARCHIVE.bytes })).status === 200, "an archive held already is not 200");
      expect((await client.call("headArchive", { parameters })).status === 200, "the archive is not there");
      const got = await client.call("getArchive", { parameters });
      expect(got.headers.get("content-type") === MEDIA_TYPES.archive, "the archive is not of its media type");
      const bytes = new Uint8Array(await got.response.arrayBuffer());
      const part = await client.call("getArchive", { parameters, headers: { range: "bytes=10-19" } });
      const ten = new Uint8Array(await part.response.arrayBuffer());
      expect(part.status === 206 && part.headers.get("content-range") === `bytes 10-19/${bytes.length}` && ten.every((byte, at) => byte === bytes[at + 10]), "a range is not answered");
    },
    mismatch: async () => {
      const parameters = { ...project(), digest: `sha256:${"0".repeat(64)}` };
      await client.refused("putArchive", "archive_digest_mismatch", { parameters, bytes: ARCHIVE.bytes });
      await client.refused("putArchive", "archive_digest_mismatch", { parameters, bytes: new TextEncoder().encode("no archive") });
      expect((await client.call("headArchive", { parameters })).status === 404, "a refused archive was kept");
    },
    missing: async () => {
      const digest = `sha256:${"0".repeat(64)}`;
      const refused = await client.refused("createDeployment", "archive_missing", { parameters: environment(), body: { version: { type: "archive", digest }, ...(context.options.runtime ? { runtime: context.options.runtime } : {}) }, key: context.key() });
      expect(refused.digest === digest, "the refusal does not name the archive");
    },
  });

  await within("teloVersions", { listed: async () => void (await client.all("listTeloVersions")) });

  await within("audit", {
    recorded: async () => {
      const since = new Date(Date.now() - 3_600_000).toISOString();
      const entries: { at: string }[] = (await client.ok("listAudit", { query: { since, limit: 100 } })).items;
      expect(entries.every(({ at }) => Date.parse(at) >= Date.parse(since)), "`since` does not bound the log");
      expect(entries.every(({ at }, index) => index === 0 || Date.parse(at) <= Date.parse(entries[index - 1]!.at)), "the log is not newest first");
      if (context.workspace?.scratch) expect(entries.length > 0, "what was done is not in the log");
    },
  });
}

async function each(context: CheckContext, feature: string, checks: Readonly<Record<string, () => Promise<void>>>): Promise<void> {
  if (!context.client.serves(feature)) return;
  for (const [name, body] of Object.entries(checks)) await context.check(`${feature}.${name}`, feature, body);
}

/** Every event of a stream that ends, each held to its shape. */
async function streamed<Data>(context: CheckContext, id: RequestId, shape: string, options: Parameters<CheckContext["client"]["call"]>[1], opened?: Response): Promise<{ id: string | null; data: Data }[]> {
  const response = opened ?? (await context.client.call(id, options)).response;
  expect(response.body, `${id} has no body`);
  const decoder = new EventStreamDecoder();
  const events: { id: string | null; data: Data }[] = [];
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return events;
    for (const event of decoder.push(value)) {
      const data: unknown = JSON.parse(event.data);
      const found = violations(shape, data);
      expect(found.length === 0, `${id} sent a ${shape} whose ${found[0]?.pointer || "/"} ${found[0]?.message}`);
      events.push({ id: event.id, data: data as Data });
    }
  }
}
