import { groupIdOf, mintedId, ruleIdOf } from "./rule-identity.js";
import type { GroupPlan } from "./rule-view.js";
import type { DeclarationHold, RuleRecord, StoredGroup } from "./store-contract.js";

/** How long a declared group's row is held for the rulers declaring it; renewed once less than half remains. */
export const HOLD_MS = 120_000;

/** The latest instant at or before `now` that is a whole multiple of `intervalMs`. */
export function alignedAt(now: number, intervalMs: number): number {
  return Math.floor(now / intervalMs) * intervalMs;
}

/**
 * A group's rule records: one per rule in order, a new name enabled, an existing
 * one keeping its record. A declared rule's id derives from its name; a saved
 * one's is minted when its name first appears, so a name added again is a new rule.
 */
export function ruleRecords(group: string, plan: { rules: readonly { name: string }[] }, existing: readonly RuleRecord[], minted = false): RuleRecord[] {
  const previous = new Map(existing.map((rule) => [rule.name, rule]));
  return plan.rules.map(
    (rule) =>
      previous.get(rule.name) ?? {
        name: rule.name,
        id: minted ? mintedId("rul") : ruleIdOf(group, rule.name),
        enabled: true,
        health: "unknown",
        lastError: null,
        lastEvaluatedAt: null,
        durationMs: null,
      },
  );
}

/** The holds of a declared row that have not expired at `now`. */
export function liveHolds(row: StoredGroup, now: number): DeclarationHold[] {
  return row.declaration?.holds.filter((hold) => hold.expiresAt > now) ?? [];
}

/** The newest live declaration of a declared row: its live hold of the highest generation. */
export function newestHold(holds: readonly DeclarationHold[]): DeclarationHold | undefined {
  return holds.reduce<DeclarationHold | undefined>((newest, hold) => (!newest || hold.generation > newest.generation ? hold : newest), undefined);
}

/**
 * Whether a stored row stands for its group: every row does but a declared one no
 * ruler holds any more — declared, not declared by this ruler, no hold unexpired.
 * A row that is not live reads as absent everywhere, and only such a declared row
 * may be deleted.
 */
export function isLive(row: StoredGroup, declared: ReadonlyMap<string, unknown>, now: number): boolean {
  return row.declaration === null || declared.has(row.name) || liveHolds(row, now).length > 0;
}

/**
 * The row an evaluator's sync writes for a declared group over the declared row
 * the store holds, or nothing when it writes none. It writes when there is no row,
 * when its declaration holds none, when that hold has less than half its time
 * left, or when that hold is the newest live one and the row says another digest.
 * A write drops the expired holds and renews this declaration's; when this
 * declaration is then the newest, the row takes its digest, interval and rule
 * records (by name), its `dueAt` reset only if the interval changed.
 */
export function syncedRow(plan: GroupPlan, row: StoredGroup | undefined, now: number): StoredGroup | undefined {
  const id = groupIdOf(plan.name);
  const live = row ? liveHolds(row, now) : [];
  const own = live.find((hold) => hold.digest === plan.digest);
  const write = !row || !own || own.expiresAt - now < HOLD_MS / 2 || (newestHold(live) === own && row.digest !== plan.digest);
  if (!write) return undefined;
  const generation = own?.generation ?? Math.max(0, ...(row?.declaration?.holds ?? []).map((hold) => hold.generation)) + 1;
  const holds = [...live.filter((hold) => hold !== own), { digest: plan.digest, generation, expiresAt: now + HOLD_MS }].sort((a, b) => a.generation - b.generation);
  const base = {
    id,
    name: plan.name,
    declaration: { holds },
    version: null,
    definition: null,
    lease: row?.lease ?? null,
    lastEvaluation: row?.lastEvaluation ?? null,
    createdAt: row?.createdAt ?? now,
    updatedAt: now,
  };
  if (row && newestHold(holds)!.digest !== plan.digest) {
    return { ...base, digest: row.digest, intervalMs: row.intervalMs, dueAt: row.dueAt, rules: row.rules };
  }
  return {
    ...base,
    digest: plan.digest,
    intervalMs: plan.intervalMs,
    dueAt: row && row.intervalMs === plan.intervalMs ? row.dueAt : alignedAt(now, plan.intervalMs),
    rules: ruleRecords(id, plan, row?.rules ?? []),
  };
}

/**
 * A declared group as the ruler declaring it reads it: its own declaration — digest,
 * interval and rules in order — with each rule's record taken by name from the
 * stored row where it holds one, and as never evaluated where it does not.
 */
function declaredView(plan: GroupPlan, row: StoredGroup | undefined, now: number): StoredGroup {
  const id = groupIdOf(plan.name);
  return {
    id,
    name: plan.name,
    declaration: row?.declaration ?? { holds: [] },
    version: null,
    digest: plan.digest,
    definition: null,
    intervalMs: plan.intervalMs,
    dueAt: row?.dueAt ?? alignedAt(now, plan.intervalMs),
    lease: row?.lease ?? null,
    lastEvaluation: row?.lastEvaluation ?? null,
    rules: ruleRecords(id, plan, row?.rules ?? []),
    createdAt: row?.createdAt ?? now,
    updatedAt: row?.updatedAt ?? now,
  };
}

/**
 * The group a name means to this ruler: a saved row as it is; for a name this
 * ruler declares, its own declaration with the stored records by name; otherwise
 * a live declared row as stored; otherwise none.
 */
export function effectiveGroup(
  name: string,
  row: StoredGroup | undefined,
  declared: ReadonlyMap<string, { plan: GroupPlan }>,
  now: number,
): StoredGroup | undefined {
  if (row && row.declaration === null) return row;
  const mine = declared.get(name);
  if (mine) return declaredView(mine.plan, row, now);
  return row && isLive(row, declared, now) ? row : undefined;
}

/** Every effective group of the rows stored and the groups this ruler declares, by name. */
export function effectiveGroups(rows: readonly StoredGroup[], declared: ReadonlyMap<string, { plan: GroupPlan }>, now: number): StoredGroup[] {
  const byName = new Map(rows.map((row) => [row.name, row]));
  const names = [...new Set([...byName.keys(), ...declared.keys()])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return names.flatMap((name) => effectiveGroup(name, byName.get(name), declared, now) ?? []);
}
