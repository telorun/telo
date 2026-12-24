import { isId, type Forward, type Target, type TargetCapability, type TargetDriver, type TargetEnvironment, type TargetSession } from "@telorun/deploy-protocol";
import { randomUUID } from "node:crypto";
import { output } from "../output.js";
import { pause, type ControlPlane } from "./control-plane-client.js";
import type { DeployArgv, DeployCommandRegistration } from "./deploy-command-options.js";
import { ControlPlaneRefusal, DeployCanceled, DeployInvocationRefused, notFound } from "./deploy-error.js";
import type { DeployPrompts } from "./deploy-prompts.js";
import { allPages, type DeploySession } from "./deploy-session.js";

/** `telo deploy targets`: the machines and clusters environments run on, and the agents that run them. */

type Schema = Readonly<Record<string, unknown>>;

/** The node at `#/…` of the schema a `$ref` names, else the node itself. */
function resolved(root: Schema, node: Schema): Schema {
  const ref = node.$ref;
  if (typeof ref !== "string" || !ref.startsWith("#/")) return node;
  let at: unknown = root;
  for (const segment of ref.slice(2).split("/")) at = (at as Record<string, unknown> | undefined)?.[segment.replace(/~1/g, "/").replace(/~0/g, "~")];
  return at && typeof at === "object" ? resolved(root, at as Schema) : node;
}

/** The types a schema node admits, its unions' included. */
function typesOf(root: Schema, node: Schema): string[] {
  const own = typeof node.type === "string" ? [node.type] : Array.isArray(node.type) ? (node.type as string[]) : [];
  const branches = [...((node.anyOf as Schema[] | undefined) ?? []), ...((node.oneOf as Schema[] | undefined) ?? [])].flatMap((branch) => typesOf(root, resolved(root, branch)));
  return [...new Set([...own, ...branches])];
}

/** `value` read as the type the schema gives it; a word the schema has no type for is refused, naming what it takes. */
export function typedSetting(root: Schema, node: Schema, path: string, value: string): unknown {
  const enumerated = node.enum as readonly unknown[] | undefined;
  if (enumerated) {
    const found = enumerated.find((option) => (typeof option === "string" ? option : JSON.stringify(option)) === value);
    if (found === undefined) throw new DeployInvocationRefused(`--set ${path}: '${value}' is none of ${enumerated.map((option) => JSON.stringify(option)).join(", ")}.`);
    return found;
  }
  const types = typesOf(root, node);
  const readers: Record<string, (text: string) => unknown> = {
    null: (text) => (text === "null" ? null : undefined),
    boolean: (text) => (text === "true" ? true : text === "false" ? false : undefined),
    integer: (text) => (/^-?(0|[1-9]\d*)$/.test(text) ? Number(text) : undefined),
    number: (text) => (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(text) ? Number(text) : undefined),
    object: (text) => json(text, (parsed) => parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)),
    array: (text) => json(text, Array.isArray),
    string: (text) => text,
  };
  for (const type of ["null", "boolean", "integer", "number", "object", "array", "string"]) {
    if (!types.includes(type)) continue;
    const read = readers[type]!(value);
    if (read !== undefined) return read;
  }
  throw new DeployInvocationRefused(`--set ${path}: '${value}' is not ${types.length ? types.join(" or ") : "a value the driver's settings describe"}.`);
}

function json(text: string, fits: (parsed: unknown) => boolean): unknown {
  try {
    const parsed = JSON.parse(text) as unknown;
    return fits(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The merge patch of `targets update`: each `--set <path>=<value>` typed by the driver's settings
 * schema, each `--unset <path>` null. A path the schema does not hold is refused before anything is sent.
 */
export function settingsPatch(schema: Schema | null, sets: readonly string[], unsets: readonly string[]): Record<string, unknown> {
  if (sets.length + unsets.length === 0) return {};
  if (schema === null) throw new DeployInvocationRefused("The target's driver has not reported its settings yet: enroll its agent first, then change them.");
  const patch: Record<string, unknown> = {};
  const place = (path: string, value: (leaf: Schema) => unknown): void => {
    let node = resolved(schema, schema);
    let into = patch;
    const segments = path.split(".");
    segments.forEach((segment, index) => {
      const properties = (node.properties as Record<string, Schema> | undefined) ?? {};
      const child = properties[segment];
      if (child === undefined) {
        const where = segments.slice(0, index).join(".");
        const known = Object.keys(properties);
        throw new DeployInvocationRefused(`${path}: the driver's settings have no '${segment}'${where ? ` in ${where}` : ""}${known.length ? `; they have ${known.join(", ")}` : ""}.`);
      }
      node = resolved(schema, child);
      if (index === segments.length - 1) into[segment] = value(node);
      else into = (into[segment] ??= {}) as Record<string, unknown>;
    });
  };
  for (const set of sets) {
    const at = set.indexOf("=");
    if (at <= 0) throw new DeployInvocationRefused(`--set ${set} is not <path>=<value>.`);
    const path = set.slice(0, at);
    place(path, (leaf) => typedSetting(schema, leaf, path, set.slice(at + 1)));
  }
  for (const path of unsets) place(path, () => null);
  return patch;
}

async function targetsAndDrivers(controlPlane: ControlPlane, signal?: AbortSignal): Promise<{ targets: Target[]; drivers: readonly TargetDriver[] }> {
  controlPlane.requireFeatures("listTargets");
  let drivers: readonly TargetDriver[] = [];
  const targets = await allPages((cursor) =>
    controlPlane.call("listTargets", { query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => {
      if (body.drivers) drivers = body.drivers;
      return body;
    }),
  );
  return { targets, drivers };
}

/** A target by its id or name. */
async function targetNamed(controlPlane: ControlPlane, name: string, signal?: AbortSignal): Promise<Target> {
  if (isId(name)) return (await controlPlane.call("getTarget", { path: { target: name }, ...(signal ? { signal } : {}) })).body;
  const { targets } = await targetsAndDrivers(controlPlane, signal);
  const found = targets.find((target) => target.name === name);
  if (!found) throw notFound(controlPlane.address, `There is no target named '${name}' (${targets.map((target) => target.name).join(", ") || "there are none"}).`);
  return found;
}

/** The control plane a command acting on no project talks to. */
export async function hostControlPlane(session: DeploySession): Promise<ControlPlane> {
  return session.controlPlane((await session.destination(undefined)).address);
}

/** What a target is doing beyond running what it runs: being deleted, drained or forwarding addresses; else its status. */
export function targetState(target: Target): string {
  if (target.deletedAt) return "deleting";
  if (target.drain) return "draining";
  if (target.forwarding > 0) return "forwarding";
  return target.status;
}

/** A capability as `targets show` and `targets update` print it: its status, and its code and message. */
function capabilityText(capability: TargetCapability): string {
  return `${capability.status}: ${capability.code ? `${capability.code} — ` : ""}${capability.message}`;
}

/** How many sessions a target takes and runs, and whether it takes any now. */
function sessionsText(target: Target): string | null {
  const capability = target.capabilities.sessions;
  if (!target.sessions || !capability) return null;
  return `sessions ${target.sessions.running} of ${target.sessions.max}  ${capabilityText(capability)}`;
}

/** A target after `--max-sessions`: its name, driver, isolation, and its sessions. */
export function sessionsUpdateLine(target: Target): string | null {
  const sessions = sessionsText(target);
  if (sessions === null) return null;
  return [target.name, target.driver ?? "no driver yet", target.isolated ? "isolated" : null, sessions].filter(Boolean).join("  ");
}

function targetLine(target: Target): string {
  const agent = target.agent ? `agent ${target.agent.state}${target.agent.version ? ` ${target.agent.version}` : ""}` : "no agent";
  return [target.name, target.id, target.driver ?? "no driver yet", targetState(target), agent, target.baseDomains.join(",")].filter(Boolean).join("  ");
}

export async function listTargets(session: DeploySession, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  const { targets, drivers } = await targetsAndDrivers(controlPlane, signal);
  for (const target of targets) output().line(targetLine(target));
  output().emit({ ok: true, controlPlane: controlPlane.address, targets, drivers });
}

function printChecks(target: Target): void {
  for (const check of target.checks ?? []) output().line(`  ${check.status === "pass" ? output().stdout.ok("pass") : output().stdout.error(check.status)}  ${check.code}  ${check.message}`);
}

export async function showTarget(session: DeploySession, name: string, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  const target = await targetNamed(controlPlane, name, signal);
  const out = output();
  out.line(targetLine(target));
  const sessions = sessionsText(target);
  if (sessions !== null) out.line(`  ${sessions}`);
  if (target.capabilities.desktopHost) out.line(`  desktopHost  ${capabilityText(target.capabilities.desktopHost)}`);
  if (target.platform) out.line(`  platform  ${target.platform.os}/${target.platform.arch}${target.platform.libc ? `/${target.platform.libc}` : ""}`);
  out.line(`  grants    ${target.grants.join(", ") || "none"}`);
  out.line(`  update    ${target.update}`);
  if (target.defaultBaseDomain) out.line(`  default base domain  ${target.defaultBaseDomain}`);
  if (target.routingAddresses?.length) out.line(`  routing addresses    ${target.routingAddresses.join(", ")}`);
  for (const [key, value] of Object.entries(target.settings)) out.line(`  setting   ${key}=${JSON.stringify(value)}`);
  for (const [name, capability] of Object.entries(target.capabilities)) {
    if (name !== "sessions" && name !== "desktopHost") out.line(`  ${name}  ${capability.status}  ${capability.message}`);
  }
  if (target.checkedAt) out.line(`  checked ${target.checkedAt}`);
  printChecks(target);
  const environments = target.drain ? await drainedEnvironments(controlPlane, target, signal) : [];
  const forwards = target.drain || target.forwarding > 0 ? await forwardsOf(controlPlane, target, signal) : [];
  if (target.drain) printDrain(target, await targetNamed(controlPlane, target.drain.toTargetId, signal), environments, forwards);
  out.emit({ ok: true, controlPlane: controlPlane.address, target, ...(target.drain ? { environments } : {}), ...(forwards.length ? { forwards } : {}) });
}

/**
 * The command that installs an agent on a machine, with a single-use enrollment token. The target is
 * created where none has the name. The install script reads the token hidden, so it is shown apart.
 */
export async function enrollTarget(session: DeploySession, name: string, options: { baseDomains: readonly string[]; grants: readonly string[] }, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  controlPlane.requireFeatures("createEnrollment");
  const { targets } = await targetsAndDrivers(controlPlane, signal);
  let target = targets.find((candidate) => candidate.id === name || candidate.name === name);
  if (!target) {
    const body = { name, ...(options.baseDomains.length ? { baseDomains: [...options.baseDomains] } : {}), ...(options.grants.length ? { grants: options.grants as "prepare"[] } : {}) };
    target = (await controlPlane.call("createTarget", { body, idempotencyKey: randomUUID(), ...(signal ? { signal } : {}) })).body;
    output().errLine(`  created target ${target.name} (${target.id})`);
  } else if (options.baseDomains.length || options.grants.some((grant) => !target!.grants.includes(grant))) {
    const body = {
      ...(options.baseDomains.length ? { baseDomains: [...options.baseDomains] } : {}),
      ...(options.grants.length ? { grants: [...new Set([...target.grants, ...options.grants])] as "prepare"[] } : {}),
    };
    const current = await controlPlane.call("getTarget", { path: { target: target.id }, ...(signal ? { signal } : {}) });
    target = (await controlPlane.call("updateTarget", { path: { target: target.id }, body, ifMatch: current.version ?? current.body.version, ...(signal ? { signal } : {}) })).body;
  }
  const { body: enrollment } = await controlPlane.call("createEnrollment", { path: { target: target.id }, body: {}, ...(signal ? { signal } : {}) });
  const out = output();
  if (enrollment.commands.length === 0) {
    out.errLine(
      `No install command is available yet: ${controlPlane.address} holds no verified release of its own version. Bring one in with 'sudo telo-control-plane upgrade --bundle <file>' on the control plane's machine (air-gapped), or wait for it to fetch its release (online), then enroll again.`,
    );
  } else {
    const minutes = Math.max(1, Math.round((Date.parse(enrollment.expiresAt) - Date.now()) / 60000));
    const which = enrollment.commands.length > 1 ? "one of these" : "this";
    out.errLine(`Target ${target.name} awaits its agent. Run ${which} on the machine within ${minutes} minutes:`);
    out.line("");
    const width = Math.max(...enrollment.commands.map((command) => command.driver.length)) + 2;
    for (const command of enrollment.commands) out.line(`  ${command.driver.padEnd(width)}${command.command}`);
    out.line("");
  }
  out.line(`Enrollment token (shown once): ${enrollment.token}`);
  out.emit({ ok: true, controlPlane: controlPlane.address, target: { id: target.id, name: target.name }, enrollment });
}

export async function revokeAgent(session: DeploySession, name: string, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  const target = await targetNamed(controlPlane, name, signal);
  await controlPlane.call("revokeAgent", { path: { target: target.id }, ...(signal ? { signal } : {}) });
  output().errLine(`  ended the agent of ${target.name} and its unused enrollment; what runs keeps running`);
  output().emit({ ok: true, controlPlane: controlPlane.address, target: { id: target.id, name: target.name } });
}

export interface TargetChanges {
  readonly name?: string;
  readonly set: readonly string[];
  readonly unset: readonly string[];
  readonly baseDomains?: readonly string[];
  readonly defaultBaseDomain?: string;
  readonly update?: "automatic" | "manual";
  readonly grants: readonly string[];
  readonly removeGrants: readonly string[];
  /** How many editor sessions it takes at once; 0 takes none, and lowering it stops none. */
  readonly maxSessions?: number;
}

export async function updateTarget(session: DeploySession, name: string, changes: TargetChanges, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  controlPlane.requireFeatures("updateTarget");
  const { targets, drivers } = await targetsAndDrivers(controlPlane, signal);
  const target = targets.find((candidate) => candidate.id === name || candidate.name === name);
  if (!target) throw notFound(controlPlane.address, `There is no target named '${name}' (${targets.map((candidate) => candidate.name).join(", ") || "there are none"}).`);
  const schema = drivers.find((driver) => driver.name === target.driver)?.settingsSchema ?? null;
  const settings = settingsPatch(schema, changes.set, changes.unset);
  const grants = changes.grants.length || changes.removeGrants.length ? [...new Set([...target.grants, ...changes.grants])].filter((grant) => !changes.removeGrants.includes(grant)) : undefined;
  const body = {
    ...(changes.name !== undefined ? { name: changes.name } : {}),
    ...(Object.keys(settings).length ? { settings } : {}),
    ...(changes.baseDomains !== undefined ? { baseDomains: [...changes.baseDomains] } : {}),
    ...(changes.defaultBaseDomain !== undefined ? { defaultBaseDomain: changes.defaultBaseDomain } : {}),
    ...(changes.update !== undefined ? { update: changes.update } : {}),
    ...(grants !== undefined ? { grants: grants as "prepare"[] } : {}),
    ...(changes.maxSessions !== undefined ? { sessions: { max: changes.maxSessions } } : {}),
  };
  controlPlane.requireFeatures("updateTarget", { body });
  const current = await controlPlane.call("getTarget", { path: { target: target.id }, ...(signal ? { signal } : {}) });
  const { body: updated } = await controlPlane.call("updateTarget", { path: { target: target.id }, body, ifMatch: current.version ?? current.body.version, ...(signal ? { signal } : {}) });
  const sessions = changes.maxSessions !== undefined ? sessionsUpdateLine(updated) : null;
  if (changes.maxSessions !== undefined && changes.maxSessions > 0) {
    output().errLine(`Any account of this control plane, viewers included, may now run code on ${updated.name}, isolated from its environments.`);
  }
  output().line(sessions ?? targetLine(updated));
  output().emit({ ok: true, controlPlane: controlPlane.address, target: updated });
}

/** Starts a test and waits until it is over: until the target's `checkedAt` passes the request. */
export async function testTarget(session: DeploySession, name: string, signal?: AbortSignal, intervalMs = 1000): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  const target = await targetNamed(controlPlane, name, signal);
  const { body: test } = await controlPlane.call("testTarget", { path: { target: target.id }, body: {}, ...(signal ? { signal } : {}) });
  output().errLine(`  testing ${target.name}`);
  for (;;) {
    const current = (await controlPlane.call("getTarget", { path: { target: target.id }, ...(signal ? { signal } : {}) })).body;
    if (current.checkedAt !== null && Date.parse(current.checkedAt) >= Date.parse(test.requestedAt)) {
      output().line(`${current.name}  ${current.status}`);
      printChecks(current);
      const passed = (current.checks ?? []).every((check) => check.status === "pass");
      output().emit({ ok: passed, controlPlane: controlPlane.address, target: current });
      if (!passed) process.exitCode = 1;
      return;
    }
    await pause(intervalMs, signal);
  }
}

/** How long `targets delete` follows a machine that answers, and how long one that does not before it stops. */
export const TEARDOWN_WAIT_MS = 10 * 60_000;
export const TEARDOWN_SILENCE_MS = 60_000;
const TEARDOWN_LOOK_MS = 2000;

/** What `telo-agent teardown` is run as on a machine that did not answer. */
export const TEARDOWN_COMMAND = "sudo docker start telo-agent && sudo docker exec telo-agent /telo-agent teardown --yes --purge";

/**
 * What deleting a target would still lose, as sentences: what its machine runs that this control plane does not know,
 * and each address it still forwards, as `listForwards` lists them — one leading elsewhere already among them, since
 * a resolver may still hold the record that led here.
 */
export function stillLost(target: Target, forwards: readonly Forward[] = []): string[] {
  const orphans = (target.checks ?? []).filter((check) => check.status === "fail" && check.code.startsWith("orphaned_")).map((check) => check.message);
  const forwarded = forwards.map((forward) => {
    const record = forward.record ? ` (${forward.record})` : "";
    return forward.resolvesHere === false
      ? `${forward.address} leads elsewhere now, but a resolver may still hold the record that led here${record}: it stops answering through ${target.name} once ${target.name} is gone.`
      : `${forward.address} still leads here${record}, and stops answering once ${target.name} is gone.`;
  });
  return [...orphans, ...forwarded];
}

/** Every address a target forwards to where its environment runs now. */
async function forwardsOf(controlPlane: ControlPlane, target: Target, signal?: AbortSignal): Promise<Forward[]> {
  if (!controlPlane.supports("targets.drain")) return [];
  return allPages((cursor) => controlPlane.call("listForwards", { path: { target: target.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
}

/**
 * Follows a deleted target until it is gone: `true` once it is, `false` when its agent has not been connected
 * for `TEARDOWN_SILENCE_MS`, or after `TEARDOWN_WAIT_MS` however connected it is.
 */
export async function followTeardown(read: () => Promise<Target | null>, clock: { now(): number; pause(ms: number): Promise<void> }): Promise<boolean> {
  const began = clock.now();
  let silentSince: number | null = null;
  for (;;) {
    const target = await read();
    if (target === null) return true;
    const now = clock.now();
    silentSince = target.agent?.state === "connected" ? null : (silentSince ?? now);
    if ((silentSince !== null && now - silentSince >= TEARDOWN_SILENCE_MS) || now - began >= TEARDOWN_WAIT_MS) return false;
    await clock.pause(TEARDOWN_LOOK_MS);
  }
}

/**
 * Deletes a target: its machine is asked to remove everything this control plane put there, its agent
 * included, and the target is gone when it says so. Followed until then, unless `noWait`.
 */
export async function deleteTarget(session: DeploySession, name: string, options: { yes: boolean; noWait: boolean }, prompts: DeployPrompts | null, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  const target = await targetNamed(controlPlane, name, signal);
  const lost = stillLost(target, await forwardsOf(controlPlane, target, signal));
  const sessions = await sessionsOn(controlPlane, target, signal);
  if (sessions.length > 0 && !options.yes) {
    if (prompts === null) throw new DeployInvocationRefused(`${target.name} holds ${sessionCount(sessions.length)}, deleted with it: confirm at a terminal, or pass --yes.`);
    for (const line of sessionLines(target, sessions)) output().errLine(line);
    for (const sentence of lost) output().errLine(`  ${sentence}`);
    if (!(await prompts.confirm(`Delete ${target.name} and these sessions?`, false))) throw new DeployCanceled("Nothing was deleted.");
  } else if (lost.length > 0 && !options.yes) {
    if (prompts === null) throw new DeployInvocationRefused(`${target.name}'s machine runs what would be lost with it: confirm at a terminal, or pass --yes.`);
    for (const sentence of lost) output().errLine(`  ${sentence}`);
    if (!(await prompts.confirm(`Delete ${target.name}, and lose that with its machine?`, false))) throw new DeployCanceled("Nothing was deleted.");
  }
  let deleted: Target;
  try {
    deleted = (await controlPlane.call("deleteTarget", { path: { target: target.id }, ...(signal ? { signal } : {}) })).body;
  } catch (error) {
    if (error instanceof ControlPlaneRefusal && error.code === "environment_exists") throw error.suggesting(`telo deploy targets drain ${target.name}`);
    throw error;
  }
  const out = output();
  const emit = (removed: boolean, command: string | null): void => out.emit({ ok: true, controlPlane: controlPlane.address, target: deleted, removed, command });
  // A target no machine ever enrolled as is gone at once.
  if (!target.agent || target.agent.state === "awaiting") {
    out.errLine(`  removed ${deleted.name}`);
    return emit(true, null);
  }
  if (options.noWait) {
    out.errLine(`${deleted.name} is deleted: its machine removes everything when it next connects, and the target goes when it says so.`);
    return emit(false, null);
  }
  out.errLine(`  ${deleted.name}'s machine is removing everything this control plane put there`);
  const read = async (): Promise<Target | null> => {
    try {
      return (await controlPlane.call("getTarget", { path: { target: target.id }, ...(signal ? { signal } : {}) })).body;
    } catch (error) {
      if (error instanceof ControlPlaneRefusal && error.status === 404) return null;
      throw error;
    }
  };
  if (await followTeardown(read, { now: () => Date.now(), pause: (ms) => pause(ms, signal) })) {
    out.errLine(`${deleted.name}'s machine removed everything.`);
    return emit(true, null);
  }
  out.errLine(`${deleted.name}'s machine has not answered; it removes everything when it next connects. To do it now, run on it:`);
  out.line(`  ${TEARDOWN_COMMAND}`);
  out.errLine(`If the machine is gone for good: telo deploy targets revoke ${deleted.name}`);
  emit(false, TEARDOWN_COMMAND);
}

/** The editor sessions placed on a target, deleted with it; none where the control plane serves no sessions. */
async function sessionsOn(controlPlane: ControlPlane, target: Target, signal?: AbortSignal): Promise<TargetSession[]> {
  if (!controlPlane.supports("sessions") || !target.sessions) return [];
  return allPages((cursor) => controlPlane.call("listTargetSessions", { path: { target: target.id }, query: { cursor, limit: 100 }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
}

function sessionCount(count: number): string {
  return count === 1 ? "1 session" : `${count} sessions`;
}

/** What deleting a target deletes of the sessions on it: each owner, workspace and status, in columns. */
export function sessionLines(target: Target, sessions: readonly TargetSession[]): string[] {
  const owners = sessions.map((session) => session.owner.name ?? session.owner.id);
  const ownerWidth = Math.max(...owners.map((owner) => owner.length));
  const workspaceWidth = Math.max(...sessions.map((session) => session.workspace.length));
  return [
    `${target.name} holds ${sessionCount(sessions.length)}, deleted with it:`,
    ...sessions.map((session, at) => `  ${owners[at]!.padEnd(ownerWidth)}  ${session.workspace.padEnd(workspaceWidth)}  ${session.status}`),
  ];
}

/** How often `targets drain` looks at the moves. */
const DRAIN_LOOK_MS = 2000;

/** Every environment a drained target lists, the deleted ones that can be restored included. */
async function drainedEnvironments(controlPlane: ControlPlane, target: Target, signal?: AbortSignal): Promise<TargetEnvironment[]> {
  const page = (deleted: boolean) =>
    allPages((cursor) => controlPlane.call("listTargetEnvironments", { path: { target: target.id }, query: { cursor, limit: 100, ...(deleted ? { deleted: true } : {}) }, ...(signal ? { signal } : {}) }).then(({ body }) => body));
  return [...(await page(false)), ...(await page(true))];
}

/** One line of an environment's move: `moved`, `moving …`, `blocked <code> <message>`, or `waiting`. */
export function moveLine(item: TargetEnvironment): string {
  const name = `${item.app.slug} · ${item.stage.slug}${item.environment.deletedAt ? " (deleted)" : ""}`;
  const move = item.move;
  if (!move) return `  ${name}`;
  switch (move.status) {
    case "moving":
      return `  ${name}  moving${move.deployment ? ` (${move.deployment.status})` : ""}`;
    case "blocked":
      return `  ${name}  blocked ${move.error?.code ?? ""} ${move.error?.message ?? ""}${move.error?.detail ? ` (${move.error.detail})` : ""}`;
    default:
      return `  ${name}  ${move.status}`;
  }
}

/**
 * What is left to do by hand once nothing is left on a drained target: the DNS records that still lead its forwarded
 * addresses there, each with the addresses it leads, then the deletion.
 */
export function recordLines(target: Target, destination: Target, forwards: readonly Forward[]): string[] {
  const where = destination.routingAddresses?.length ? ` (${destination.routingAddresses.join(", ")})` : "";
  const leading = forwards.filter((forward) => forward.resolvesHere !== false);
  const byRecord = new Map<string, string[]>();
  const ports: string[] = [];
  for (const forward of leading) {
    if (forward.record === null) ports.push(forward.address);
    else byRecord.set(forward.record, [...(byRecord.get(forward.record) ?? []), forward.address]);
  }
  const lines: string[] = [];
  if (byRecord.size > 0) {
    lines.push(`Point these records at ${destination.name}${where}, then delete ${target.name}:`);
    for (const [record, addresses] of byRecord) lines.push(`  ${record}  (${addresses.join(", ")})`);
  } else {
    lines.push(`Point the records that lead to ${target.name} at ${destination.name}${where}, then delete ${target.name}:`);
  }
  for (const address of ports) lines.push(`  ${address} answers through ${target.name} until it is deleted`);
  lines.push(`  telo deploy targets delete ${target.name}`);
  return lines;
}

/** Every environment of a drain, then what is left to do by hand. */
function printDrain(target: Target, destination: Target, environments: readonly TargetEnvironment[], forwards: readonly Forward[]): void {
  const out = output();
  const drain = target.drain!;
  out.line(`  draining to ${destination.name}: ${drain.remaining} left, ${drain.moving} moving, ${drain.blocked} blocked${target.forwarding > 0 ? `, ${target.forwarding} addresses forwarding` : ""}`);
  for (const item of environments) out.line(moveLine(item));
  if (drain.remaining === 0) for (const line of recordLines(target, destination, forwards)) out.line(line);
}

/**
 * Follows a drain until nothing more moves by itself: everything has moved, or what is left is blocked.
 * Answers the target as it was last read.
 */
export async function followDrain(read: () => Promise<Target>, pauseFor: (ms: number) => Promise<void>): Promise<Target> {
  for (;;) {
    const target = await read();
    if (!target.drain || target.drain.remaining === target.drain.blocked) return target;
    await pauseFor(DRAIN_LOOK_MS);
  }
}

/**
 * Drains a target: nothing new lands there, and what runs there moves to another target. Followed until
 * nothing more moves by itself, unless `noWait`; exits 1 while a move is blocked. Ctrl-C leaves it draining.
 */
export async function drainTarget(session: DeploySession, name: string, options: { to?: string; noWait: boolean }, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  controlPlane.requireFeatures("drainTarget");
  const target = await targetNamed(controlPlane, name, signal);
  const to = options.to === undefined ? undefined : await targetNamed(controlPlane, options.to, signal);
  let drained = (await controlPlane.call("drainTarget", { path: { target: target.id }, body: to ? { toTargetId: to.id } : {}, ...(signal ? { signal } : {}) })).body;
  const destination = await targetNamed(controlPlane, drained.drain!.toTargetId, signal);
  const out = output();
  out.errLine(`  ${target.name} takes no new environment; what runs there moves to ${destination.name}`);
  if (!options.noWait) {
    const read = async (): Promise<Target> => (await controlPlane.call("getTarget", { path: { target: target.id }, ...(signal ? { signal } : {}) })).body;
    drained = await followDrain(read, (ms) => pause(ms, signal));
  }
  const environments = drained.drain ? await drainedEnvironments(controlPlane, drained, signal) : [];
  const forwards = drained.drain ? await forwardsOf(controlPlane, drained, signal) : [];
  if (drained.drain) printDrain(drained, destination, environments, forwards);
  const blocked = (drained.drain?.blocked ?? 0) > 0;
  out.emit({ ok: !blocked, controlPlane: controlPlane.address, target: drained, environments, forwards });
  if (blocked) {
    out.errLine(`Some environments could not be moved and serve where they were: free what they name, then run telo deploy targets drain ${target.name} again.`);
    process.exitCode = 1;
  }
}

/** Stops a drain: the target takes new environments again, and what moved stays where it is. */
export async function undrainTarget(session: DeploySession, name: string, signal?: AbortSignal): Promise<void> {
  const controlPlane = await hostControlPlane(session);
  controlPlane.requireFeatures("undrainTarget");
  const target = await targetNamed(controlPlane, name, signal);
  const { body: undrained } = await controlPlane.call("undrainTarget", { path: { target: target.id }, ...(signal ? { signal } : {}) });
  output().errLine(`  ${undrained.name} takes new environments again; what moved stays where it is`);
  output().line(targetLine(undrained));
  output().emit({ ok: true, controlPlane: controlPlane.address, target: undrained });
}

const strings = (value: unknown): string[] => (value === undefined ? [] : (value as unknown[]).map(String));

export const targetsCommand: DeployCommandRegistration = (yargs, context) =>
  yargs.command("targets <command>", "List, enroll, change, test, drain and remove the targets environments run on", (y) => {
    const session = (argv: unknown) => context.session({ ...(argv as DeployArgv), stage: undefined });
    const target = { type: "string", demandOption: true, describe: "The target, by its id or name" } as const;
    return y
      .command(
        "list",
        "Every target, its driver, status and agent",
        (yy) => yy,
        (argv) => context.run(() => listTargets(session(argv))),
      )
      .command(
        "show <target>",
        "One target: its platform, settings, capabilities and last checks",
        (yy) => yy.positional("target", target),
        (argv) => context.run(() => showTarget(session(argv), argv.target as string)),
      )
      .command(
        "enroll <name>",
        "Print the command that installs an agent on a machine, with a single-use token; creates the target where none has the name",
        (yy) =>
          yy
            .positional("name", { type: "string", demandOption: true, describe: "The target's name, or its id" })
            .option("base-domain", { type: "string", array: true, requiresArg: true, describe: "A domain its environments have their addresses under; repeat it" })
            .option("grant", { type: "string", array: true, requiresArg: true, describe: "What its agent may do beyond running environments (prepare); repeat it" }),
        (argv) => context.run(() => enrollTarget(session(argv), argv.name as string, { baseDomains: strings(argv.baseDomain), grants: strings(argv.grant) })),
      )
      .command(
        "revoke <target>",
        "End a target's agent and its unused enrollment; what runs keeps running",
        (yy) => yy.positional("target", target),
        (argv) => context.run(() => revokeAgent(session(argv), argv.target as string)),
      )
      .command(
        "update <target>",
        "Change a target: its name, settings, base domains, grants, how many editor sessions it takes, and whether its agent updates itself",
        (yy) =>
          yy
            .positional("target", target)
            .option("name", { type: "string", requiresArg: true, describe: "Its name" })
            .option("set", { type: "string", array: true, requiresArg: true, describe: "A setting, <path>=<value>, read as the driver's settings schema types it; repeat it" })
            .option("unset", { type: "string", array: true, requiresArg: true, describe: "A setting to clear, by its path; repeat it" })
            .option("base-domain", { type: "string", array: true, requiresArg: true, describe: "Its base domains, replacing the list; repeat it" })
            .option("default-base-domain", { type: "string", requiresArg: true, describe: "The base domain new addresses are under" })
            .option("update", { type: "string", choices: ["automatic", "manual"], describe: "Whether its agent moves itself to the control plane's release" })
            .option("grant", { type: "string", array: true, requiresArg: true, describe: "A grant to add (prepare); repeat it" })
            .option("remove-grant", { type: "string", array: true, requiresArg: true, describe: "A grant to remove; repeat it" })
            .option("max-sessions", { type: "number", requiresArg: true, describe: "How many editor sessions it takes at once; 0 takes none, and lowering it stops none" })
            .check((argv) => {
              if (["name", "set", "unset", "baseDomain", "defaultBaseDomain", "update", "grant", "removeGrant", "maxSessions"].every((key) => argv[key] === undefined)) throw new Error("Give at least one change.");
              if (argv.maxSessions !== undefined && !(Number.isInteger(argv.maxSessions) && (argv.maxSessions as number) >= 0 && (argv.maxSessions as number) <= 1000)) throw new Error("--max-sessions is a whole number from 0 to 1000.");
              return true;
            }),
        (argv) =>
          context.run(() =>
            updateTarget(session(argv), argv.target as string, {
              set: strings(argv.set),
              unset: strings(argv.unset),
              grants: strings(argv.grant),
              removeGrants: strings(argv.removeGrant),
              ...(argv.name !== undefined ? { name: argv.name as string } : {}),
              ...(argv.baseDomain !== undefined ? { baseDomains: strings(argv.baseDomain) } : {}),
              ...(argv.defaultBaseDomain !== undefined ? { defaultBaseDomain: argv.defaultBaseDomain as string } : {}),
              ...(argv.update !== undefined ? { update: argv.update as "automatic" | "manual" } : {}),
              ...(argv.maxSessions !== undefined ? { maxSessions: argv.maxSessions as number } : {}),
            }),
          ),
      )
      .command(
        "test <target>",
        "Test a target and print its checks once they are over",
        (yy) => yy.positional("target", target),
        (argv) => context.run(() => testTarget(session(argv), argv.target as string)),
      )
      .command(
        "drain <target>",
        "Move everything that runs on a target to another, and land nothing new there",
        (yy) =>
          yy
            .positional("target", target)
            .option("to", { type: "string", requiresArg: true, describe: "The target to move it to, by its id or name; else the default placement, or the only other target" })
            .option("wait", { type: "boolean", default: true, describe: "Follow the moves until nothing more moves by itself; --no-wait returns once the drain has started" }),
        (argv) => context.run(() => drainTarget(session(argv), argv.target as string, { noWait: !(argv.wait as boolean), ...(argv.to !== undefined ? { to: argv.to as string } : {}) })),
      )
      .command(
        "undrain <target>",
        "Stop a drain: the target takes new environments again, and what moved stays where it is",
        (yy) => yy.positional("target", target),
        (argv) => context.run(() => undrainTarget(session(argv), argv.target as string)),
      )
      .command(
        "delete <target>",
        "Remove a target no environment is on: its sessions are deleted with it, and its machine removes everything this control plane put there, its agent included",
        (yy) =>
          yy
            .positional("target", target)
            .option("yes", { type: "boolean", default: false, describe: "Delete without asking, whatever sessions it holds and whatever its machine runs that this control plane does not know" })
            .option("wait", { type: "boolean", default: true, describe: "Follow its machine until the target is gone; --no-wait returns once it is deleted" }),
        (argv) => context.run(() => deleteTarget(session(argv), argv.target as string, { yes: argv.yes as boolean, noWait: !(argv.wait as boolean) }, context.prompts())),
      )
      .demandCommand(1, "Specify a targets subcommand (list, show, enroll, revoke, update, test, drain, undrain, delete)");
  });
