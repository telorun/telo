import {
  canonicalTypeSchemaId,
  celDurationFromNanos,
  integerInput,
  InvokeError,
  resolveInvocableDispatcher,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  type ZoneEntry,
} from "@telorun/sdk";
import { alignedAt, ruleRecords } from "./group-rows.js";
import { isRuler, type Ruler } from "./ruler-controller.js";
import { timestampOf } from "./instants.js";
import { mintedId } from "./rule-identity.js";
import { digestOf } from "./rule-view.js";
import type { Actor, AlertRulesTransaction, GroupDefinition, RuleDefinition, StoredGroup } from "./store-contract.js";
import { groupDefinitionOf, preparedIntervalMs, prepareGroup, ruleDigestOf, type GroupInput } from "./stored-groups.js";

type Emit = (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown>;

interface OperationManifest {
  kind: string;
  metadata: { name: string };
  ruler: unknown;
  [slot: string]: unknown;
}

/** What one announced change says about one rule. */
interface RuleEvent {
  group: string;
  groupName: string;
  rule: string;
  ruleName: string;
  version: number;
  digest: string;
  actor: Actor;
}

function rulerOf(resource: OperationManifest, ctx: ResourceContext, describe: string): Ruler {
  return ctx.resolveRef(resource.ruler, isRuler, () => `${describe}: 'ruler'`, "AlertRules.Ruler");
}

function describeOf(resource: OperationManifest): string {
  return `${resource.kind} "${resource.metadata.name}"`;
}

const groupNotFound = (group: string) => new InvokeError("GROUP_NOT_FOUND", `no rule group "${group}" is on the store`, { group });
const ruleNotFound = (group: string, rule: string) =>
  new InvokeError("RULE_NOT_FOUND", `rule group "${group}" holds no rule "${rule}"`, { group, rule });

const groupReadOnly = (group: string) =>
  new InvokeError("GROUP_READ_ONLY", `rule group "${group}" is declared in a manifest; change it there`, { group });

/** The saved group a change applies to: the name's effective group, which a declared group's manifest owns. */
function writable(ruler: Ruler, row: StoredGroup | undefined, group: string): StoredGroup {
  const effective = ruler.effectiveGroup(group, row);
  if (!effective) throw groupNotFound(group);
  if (effective.declaration !== null) throw groupReadOnly(group);
  return effective;
}

async function rowNamed(tx: AlertRulesTransaction, name: string): Promise<StoredGroup | undefined> {
  return (await tx.groups({ names: [name], lock: true }))[0];
}

interface AnnouncingRun {
  ruler: Ruler;
  ctx: InvokeContext;
  zone: ZoneEntry;
  announce: (slot: string, event: RuleEvent) => Promise<void>;
}

/**
 * An announcing operation's controller: its emitters are resolved once, and each
 * call runs inside the zone its first emitter provides, so the store's
 * transaction is the one every handler joins.
 */
function announcing(slots: readonly string[], run: (resource: OperationManifest, inputs: any, session: AnnouncingRun, ctx: ResourceContext) => Promise<unknown>) {
  return {
    async create(resource: OperationManifest, ctx: ResourceContext): Promise<ResourceInstance> {
      const describe = describeOf(resource);
      const ruler = rulerOf(resource, ctx, describe);
      const emit = new Map<string, Emit>();
      for (const slot of slots) emit.set(slot, resolveInvocableDispatcher(resource[slot], ctx, () => `${describe}: '${slot}'`));
      return {
        async invoke(inputs: Record<string, unknown>, invokeCtx: InvokeContext) {
          return ctx.withZone(
            slots[0]!,
            (zoneCtx, zone) =>
              run(
                resource,
                inputs ?? {},
                {
                  ruler,
                  ctx: zoneCtx,
                  zone,
                  announce: async (slot, event) => {
                    await emit.get(slot)!({ ...event }, zoneCtx);
                  },
                },
                ctx,
              ),
            invokeCtx,
          );
        },
        snapshot: () => ({}),
      };
    },
  };
}

function ruleNamed(definition: GroupDefinition | null, name: string): RuleDefinition | undefined {
  return definition?.rules.find((rule) => rule.name === name);
}

/** AlertRules.SaveGroup's code: prepares the group as its declaration, then saves it as one versioned change. */
export const GroupSaver = announcing(["ruleAdded", "ruleChanged", "ruleRemoved"], async (resource, inputs, session, ctx) => {
  const group = inputs.group as GroupInput;
  const { ruler } = session;
  // A declared name is refused before validation, which would report it as a group name claimed twice.
  if (ruler.declaredGroups().has(group.name)) throw groupReadOnly(group.name);
  const [held] = await ruler.store.transaction(undefined, (tx) => tx.groups({ names: [group.name] }), session.ctx);
  if (held && held.declaration !== null && ruler.isLive(held)) throw groupReadOnly(group.name);
  const { issues, declaration } = await prepareGroup(ctx, group, "/ruler", "/group");
  if (!declaration || issues.length > 0) {
    await declaration?.release();
    throw new InvokeError("RULE_INVALID", `rule group "${group.name}" does not validate: ${issues.length} issue(s)`, { issues });
  }
  const intervalMs = preparedIntervalMs(declaration);
  await declaration.release();
  const definition = groupDefinitionOf(group);
  const digest = digestOf(definition);
  const expected = integerInput(inputs.expectedVersion);
  const actor = inputs.actor as Actor;
  const saved = await ruler.store.transaction(
    session.zone,
    async (tx) => {
      const stored = await rowNamed(tx, definition.name);
      if (stored && stored.declaration !== null && ruler.isLive(stored)) throw groupReadOnly(definition.name);
      // A declared row no ruler holds any more reads as absent: the save creates its group in its place.
      const replaced = stored && stored.declaration !== null ? { row: stored, series: await tx.series({ group: stored.id }) } : undefined;
      const row = replaced ? undefined : stored;
      if (row && row.digest === digest) return { answer: { group: row.id, version: row.version, digest, changed: false }, replaced };
      if ((row?.version ?? null) !== (expected ?? null)) {
        throw new InvokeError(
          "VERSION_CONFLICT",
          `rule group "${definition.name}" is at version ${row?.version ?? "none"}, not ${expected ?? "none"}; read it again and save over what it holds now`,
          { group: definition.name, expected: expected ?? null, current: row?.version ?? null },
        );
      }
      if (replaced) await tx.deleteGroups([replaced.row.id]);
      const now = ruler.now();
      const id = row?.id ?? mintedId("rgp");
      const version = (row?.version ?? 0) + 1;
      const rules = ruleRecords(id, definition, row?.rules ?? [], true);
      await tx.putGroups([
        {
          id,
          name: definition.name,
          declaration: null,
          version,
          digest,
          definition,
          intervalMs,
          dueAt: row && row.intervalMs === intervalMs ? row.dueAt : alignedAt(now, intervalMs),
          lease: row?.lease ?? null,
          lastEvaluation: row?.lastEvaluation ?? null,
          rules,
          createdAt: row?.createdAt ?? now,
          updatedAt: now,
        },
      ]);
      await tx.putGroupVersions([{ group: id, version, digest, definition, savedAt: now, actor }]);
      const event = (record: { id: string; name: string }, ruleDigest: string): RuleEvent => ({
        group: id,
        groupName: definition.name,
        rule: record.id,
        ruleName: record.name,
        version,
        digest: ruleDigest,
        actor,
      });
      for (const [index, rule] of definition.rules.entries()) {
        const before = ruleNamed(row?.definition ?? null, rule.name);
        const ruleDigest = ruleDigestOf(rule);
        if (!before) await session.announce("ruleAdded", event(rules[index]!, ruleDigest));
        else if (ruleDigestOf(before) !== ruleDigest) await session.announce("ruleChanged", event(rules[index]!, ruleDigest));
      }
      for (const before of row?.definition?.rules ?? []) {
        if (ruleNamed(definition, before.name)) continue;
        const record = row!.rules.find((rule) => rule.name === before.name)!;
        await session.announce("ruleRemoved", event(record, ruleDigestOf(before)));
      }
      return { answer: { group: id, version, digest, changed: true }, replaced };
    },
    session.ctx,
  );
  if (saved.replaced) await ruler.resolveAll(saved.replaced.row, saved.replaced.series, ruler.now(), session.ctx);
  return saved.answer;
});

/** AlertRules.RemoveGroup's code: deletes a saved group, announcing each rule, then posts its firing alerts resolved. */
export const GroupRemover = announcing(["ruleRemoved"], async (resource, inputs, session) => {
  const name = inputs.group as string;
  const actor = inputs.actor as Actor;
  const { ruler } = session;
  const removed = await ruler.store.transaction(
    session.zone,
    async (tx) => {
      const row = writable(ruler, await rowNamed(tx, name), name);
      const series = await tx.series({ group: row.id });
      await tx.deleteGroups([row.id]);
      for (const rule of row.definition?.rules ?? []) {
        const record = row.rules.find((entry) => entry.name === rule.name)!;
        await session.announce("ruleRemoved", {
          group: row.id,
          groupName: row.name,
          rule: record.id,
          ruleName: record.name,
          version: row.version!,
          digest: ruleDigestOf(rule),
          actor,
        });
      }
      return { row, series };
    },
    session.ctx,
  );
  await ruler.resolveAll(removed.row, removed.series, ruler.now(), session.ctx);
  return { group: removed.row.id, version: removed.row.version };
});

/** AlertRules.Enable / Disable's code: switches the named rules in one transaction, announcing each that changed. */
export const RuleSwitch = announcing(["ruleSwitched"], async (resource, inputs, session) => {
  const name = inputs.group as string;
  const names = inputs.rules as string[];
  const enabled = resource.enabled === true;
  const actor = inputs.actor as Actor;
  return session.ruler.store.transaction(
    session.zone,
    async (tx) => {
      const row = writable(session.ruler, await rowNamed(tx, name), name);
      for (const rule of names) if (!row.rules.some((record) => record.name === rule)) throw ruleNotFound(name, rule);
      const changed = names.filter((rule) => row.rules.find((record) => record.name === rule)!.enabled !== enabled);
      if (changed.length === 0) return { changed };
      await tx.putGroups([
        { ...row, rules: row.rules.map((record) => (changed.includes(record.name) ? { ...record, enabled } : record)), updatedAt: session.ruler.now() },
      ]);
      for (const rule of changed) {
        const record = row.rules.find((entry) => entry.name === rule)!;
        await session.announce("ruleSwitched", {
          group: row.id,
          groupName: row.name,
          rule: record.id,
          ruleName: rule,
          version: row.version!,
          digest: ruleDigestOf(ruleNamed(row.definition, rule)!),
          actor,
        });
      }
      return { changed };
    },
    session.ctx,
  );
});

function durationOf(ms: number) {
  return celDurationFromNanos(BigInt(ms) * 1_000_000n);
}

/** AlertRules.ListGroups. */
export const ListGroups = {
  async create(resource: OperationManifest, ctx: ResourceContext): Promise<ResourceInstance> {
    const ruler = rulerOf(resource, ctx, describeOf(resource));
    return {
      async invoke(_inputs: unknown, invokeCtx: InvokeContext) {
        const groups = await ruler.store.transaction(
          undefined,
          async (tx) => {
            const rows = ruler.effectiveGroups(await tx.groups({}));
            const out = [];
            for (const row of rows) {
              const series = await tx.series({ group: row.id });
              const count = (rule: string, state: "pending" | "firing") => series.filter((s) => s.rule === rule && s.state === state).length;
              out.push({
                id: row.id,
                name: row.name,
                declared: row.declaration !== null,
                version: row.version,
                digest: row.digest,
                interval: durationOf(row.intervalMs),
                lastEvaluation: row.lastEvaluation ? { at: timestampOf(row.lastEvaluation.at), duration: durationOf(row.lastEvaluation.durationMs) } : null,
                rules: row.rules.map((rule) => ({
                  id: rule.id,
                  name: rule.name,
                  enabled: rule.enabled,
                  health: rule.health,
                  lastError: rule.lastError,
                  lastEvaluatedAt: rule.lastEvaluatedAt === null ? null : timestampOf(rule.lastEvaluatedAt),
                  duration: rule.durationMs === null ? null : durationOf(rule.durationMs),
                  pending: count(rule.name, "pending"),
                  firing: count(rule.name, "firing"),
                })),
              });
            }
            return out;
          },
          invokeCtx,
        );
        return { groups };
      },
      snapshot: () => ({}),
    };
  },
};

/** The shape a stored rule definition is read back into values through, named as this module declares it. */
const RULE_DEFINITION = { $ref: canonicalTypeSchemaId("AlertRules", "RuleDefinition") };

/** AlertRules.GetRuleVersion. */
export const GetRuleVersion = {
  async create(resource: OperationManifest, ctx: ResourceContext): Promise<ResourceInstance> {
    const ruler = rulerOf(resource, ctx, describeOf(resource));
    return {
      async invoke(inputs: { group: string; rule: string; version?: number }, invokeCtx: InvokeContext) {
        return ruler.store.transaction(
          undefined,
          async (tx) => {
            const row = ruler.effectiveGroup(inputs.group, (await tx.groups({ names: [inputs.group] }))[0]);
            if (!row) throw groupNotFound(inputs.group);
            const asked = inputs.version === undefined ? undefined : Number(inputs.version);
            const versionNotFound = (version: number) =>
              new InvokeError("VERSION_NOT_FOUND", `rule group "${inputs.group}" has no version ${version}`, { group: inputs.group, version });
            if (row.declaration !== null) {
              if (asked !== undefined) throw versionNotFound(asked);
              const record = row.rules.find((rule) => rule.name === inputs.rule);
              if (!record) throw ruleNotFound(inputs.group, inputs.rule);
              return { group: row.id, rule: record.id, version: null, digest: null, savedAt: null, actor: null, definition: null };
            }
            const version = asked ?? row.version!;
            const [saved] = await tx.groupVersions({ group: row.id, versions: [version] });
            if (!saved) throw versionNotFound(version);
            const rule = ruleNamed(saved.definition, inputs.rule);
            if (!rule) throw ruleNotFound(inputs.group, inputs.rule);
            return {
              group: row.id,
              rule: row.rules.find((record) => record.name === rule.name)?.id ?? null,
              version,
              digest: ruleDigestOf(rule),
              savedAt: timestampOf(saved.savedAt),
              actor: saved.actor,
              definition: ctx.readPlainEncoded(rule, RULE_DEFINITION),
            };
          },
          invokeCtx,
        );
      },
      snapshot: () => ({}),
    };
  },
};

const GROUP_DEFINITION = { $ref: canonicalTypeSchemaId("AlertRules", "GroupDefinition") };

/** AlertRules.GetGroup. */
export const GetGroup = {
  async create(resource: OperationManifest, ctx: ResourceContext): Promise<ResourceInstance> {
    const ruler = rulerOf(resource, ctx, describeOf(resource));
    return {
      async invoke(inputs: { group: string; version?: number }, invokeCtx: InvokeContext) {
        return ruler.store.transaction(
          undefined,
          async (tx) => {
            const row = ruler.effectiveGroup(inputs.group, (await tx.groups({ names: [inputs.group] }))[0]);
            if (!row) throw groupNotFound(inputs.group);
            const asked = inputs.version === undefined ? undefined : Number(inputs.version);
            const versionNotFound = (version: number) =>
              new InvokeError("VERSION_NOT_FOUND", `rule group "${inputs.group}" has no version ${version}`, { group: inputs.group, version });
            if (row.declaration !== null) {
              if (asked !== undefined) throw versionNotFound(asked);
              return { id: row.id, declared: true, version: null, digest: row.digest, savedAt: null, actor: null, group: null };
            }
            const version = asked ?? row.version!;
            const [saved] = await tx.groupVersions({ group: row.id, versions: [version] });
            if (!saved) throw versionNotFound(version);
            return {
              id: row.id,
              declared: false,
              version,
              digest: saved.digest,
              savedAt: timestampOf(saved.savedAt),
              actor: saved.actor,
              group: ctx.readPlainEncoded(saved.definition, GROUP_DEFINITION),
            };
          },
          invokeCtx,
        );
      },
      snapshot: () => ({}),
    };
  },
};
