import { celDurationFromNanos, durationNanos, isCelDuration, timestampMillis, type CelDuration, type CelTimestamp, type ResourceContext } from "@telorun/sdk";
import {
  isCrawlSiteStore,
  type Actor,
  type CrawlSiteStore,
  type EntryCounts,
  type EntryFailure,
  type EntryOutcome,
  type FileSighting,
  type RunFailure,
  type SiteStoreTransaction,
  type StoredSite,
} from "@telorun/crawl";

const SUITE: Actor = { kind: "system", id: "suite" };
const ADA: Actor = { kind: "user", id: "ada" };
const NO_COUNTS: EntryCounts = { extracted: 0, filterLimited: 0, linksFollowed: 0, filterCalls: 0, filterCacheHits: 0, newFiles: 0 };
/** How long a wait on the store's clock may take before the scenario fails. */
const DEADLINE_MS = 15_000;

function span(ms: number): CelDuration {
  const duration = celDurationFromNanos(BigInt(ms) * 1_000_000n);
  if (!isCelDuration(duration)) throw new RangeError(`${ms}ms is no duration.`);
  return duration;
}

const ms = (timestamp: CelTimestamp) => timestampMillis(timestamp);

class Exercise {
  constructor(
    private readonly store: CrawlSiteStore,
    private readonly ctx: ResourceContext,
  ) {}

  tx<T>(body: (tx: SiteStoreTransaction) => Promise<T>): Promise<T> {
    return this.store.transaction(body);
  }

  pause(waitMs: number): Promise<void> {
    return new Promise((resolve) => this.ctx.clock.schedule(waitMs, resolve));
  }

  /** Polls `probe` until it answers a value, or fails naming `what` and the last answer. */
  async until<T>(what: string, probe: () => Promise<T | undefined>): Promise<T> {
    const start = this.ctx.clock.monotonicNow();
    let last: unknown;
    for (;;) {
      const answer = await probe();
      if (answer !== undefined) return answer;
      last = answer;
      if (this.ctx.clock.monotonicNow() - start > DEADLINE_MS) {
        throw new Error(`Waited ${DEADLINE_MS}ms for ${what}; the last answer was ${JSON.stringify(last)}.`);
      }
      await this.pause(25);
    }
  }

  /** Waits until the store's clock reads later than `after`, so the next write's instant is distinct. */
  async past(after: CelTimestamp): Promise<void> {
    await this.until("the store's clock to move", () => this.tx(async (tx) => (ms(await tx.now()) > ms(after) ? true : undefined)));
  }

  async site(crawler: string, name: string, active?: number): Promise<StoredSite> {
    return this.tx(async (tx) => {
      const site = await tx.insertSite({ crawler, id: `sit_${crawler}_${name}`, name, enabled: true, actor: SUITE });
      if (!site) throw new Error(`Site '${name}' exists.`);
      if (active === undefined) return site;
      await tx.insertRevision({ crawler, site: site.id, revision: active, digest: `d${active}`, document: { name }, actor: SUITE });
      const updated = await tx.updateSite({
        crawler,
        id: site.id,
        expect: { latestRevision: 0 },
        set: { latestRevision: active, activeRevision: active, dueAt: { in: span(0) } },
        actor: SUITE,
      });
      if (!updated) throw new Error(`Site '${name}' was not activated.`);
      return updated;
    });
  }

  /** Records a run on a site and sets it as the site's run in progress. */
  async startRun(crawler: string, site: string, run: string, revision: number | null, seeded = false): Promise<void> {
    await this.tx(async (tx) => {
      const record = await tx.insertRun({ crawler, site, id: run, revision });
      const set = await tx.updateSite({ crawler, id: site, set: { run: { id: run, revision, startedAt: record.startedAt }, dueAt: null }, actor: SUITE });
      if (!set) throw new Error(`Run '${run}' was not set on site '${site}'.`);
      if (seeded && !(await tx.updateSite({ crawler, id: site, expect: { runId: run }, set: { runSeeded: true }, actor: SUITE }))) {
        throw new Error(`Run '${run}' was not seeded.`);
      }
    });
  }

  async finish(crawler: string, site: string, run: string, outcome: "completed" | "abandoned" = "completed", reason: string | null = null) {
    return this.tx(async (tx) => {
      const record = await tx.finishRun({ crawler, site, run, outcome, reason, failures: [] });
      if (!record) throw new Error(`Run '${run}' was not running.`);
      if (!(await tx.updateSite({ crawler, id: site, expect: { runId: run }, set: { run: null }, actor: SUITE }))) {
        throw new Error(`Site '${site}' no longer held run '${run}'.`);
      }
      return record;
    });
  }

  settle(crawler: string, site: string, run: string, urlKey: string, attempt: number, outcome: EntryOutcome, counts: Partial<EntryCounts> = {}, failure: EntryFailure | null = null) {
    return this.tx((tx) =>
      tx.settleEntry({ crawler, site, run, urlKey, attempt, url: `https://shop.example/${urlKey}`, outcome, counts: { ...NO_COUNTS, ...counts }, failure }),
    );
  }

  // ------------------------------------------------------------- scenarios

  async sites() {
    const crawler = "c-sites";
    const inserted = await this.tx((tx) => tx.insertSite({ crawler, id: "sit_a", name: "a", enabled: true, actor: ADA }));
    await this.tx((tx) => tx.insertSite({ crawler, id: "sit_b", name: "b", enabled: true, actor: ADA }));
    const disabled = await this.tx((tx) => tx.insertSite({ crawler, id: "sit_c", name: "c", enabled: false, actor: ADA }));
    const otherCrawler = await this.tx((tx) => tx.insertSite({ crawler: "c-sites-other", id: "sit_other_a", name: "a", enabled: true, actor: ADA }));
    const duplicate = await this.tx((tx) => tx.insertSite({ crawler, id: "sit_dupe", name: "a", enabled: true, actor: ADA }));
    const stale = await this.tx((tx) => tx.updateSite({ crawler, id: "sit_a", expect: { latestRevision: 1 }, set: { latestRevision: 2 }, actor: SUITE }));
    const saved = await this.tx((tx) =>
      tx.updateSite({ crawler, id: "sit_a", expect: { latestRevision: 0, activeRevision: null }, set: { latestRevision: 1, activeRevision: 1 }, actor: SUITE }),
    );
    const toggled = await this.tx((tx) => tx.updateSite({ crawler, id: "sit_c", expect: { enabled: false }, set: { enabled: true }, actor: ADA }));
    return this.tx(async (tx) => ({
      inserted: inserted && [inserted.id, inserted.name, inserted.enabled, inserted.latestRevision, inserted.activeRevision, inserted.declared, inserted.dueAt, inserted.claim, inserted.run, inserted.createdBy],
      disabled: disabled?.enabled,
      otherCrawler: otherCrawler?.id,
      duplicate: duplicate === undefined,
      stale: stale === undefined,
      saved: saved && [saved.latestRevision, saved.activeRevision, saved.updatedBy],
      toggled: toggled?.enabled,
      firstPage: (await tx.sites({ crawler, limit: 2 })).map((s) => s.name),
      nextPage: (await tx.sites({ crawler, after: "b", limit: 2 })).map((s) => s.name),
      named: (await tx.sites({ crawler, names: ["c", "a", "zz"], limit: 10 })).map((s) => s.name),
      none: (await tx.sites({ crawler, names: [], limit: 10 })).length,
      count: await tx.countSites({ crawler }),
      countNamed: await tx.countSites({ crawler, names: ["a", "zz"] }),
      byId: (await tx.site({ crawler, id: "sit_b" }))?.name,
      byName: (await tx.site({ crawler, name: "c", lock: true }))?.id,
      otherCrawlerById: (await tx.site({ crawler, id: "sit_other_a" })) === undefined,
    }));
  }

  async cascade() {
    const crawler = "c-cascade";
    const doomed = await this.site(crawler, "doomed", 1);
    const kept = await this.site(crawler, "kept", 1);
    await this.startRun(crawler, doomed.id, "run_cascade_1", 1, true);
    const failure: EntryFailure = { code: "ERR_CRAWL_PAGE_NOT_FOUND", pageType: null, field: null, handler: null, status: 404, reason: null, causeCode: null, referrer: null, linkText: "a", displayMessage: null, data: { status: 404 } };
    await this.settle(crawler, doomed.id, "run_cascade_1", "k1", 1, "httpError", {}, failure);
    await this.tx((tx) => tx.upsertFile(sighting(crawler, doomed.id, "run_cascade_1", "f1", "fetched")));
    await this.finish(crawler, doomed.id, "run_cascade_1");
    await this.startRun(crawler, doomed.id, "run_cascade_2", 1, true);
    await this.settle(crawler, doomed.id, "run_cascade_2", "k1", 1, "handled");
    await this.startRun(crawler, kept.id, "run_cascade_kept", 1, true);
    await this.tx((tx) => tx.upsertFile(sighting(crawler, kept.id, "run_cascade_kept", "f1", "fetched")));
    const held = await this.tx(async (tx) => ({
      revisions: (await tx.revisions({ crawler, site: doomed.id })).length,
      runs: await tx.countRuns({ crawler, site: doomed.id }),
      files: await tx.countFiles({ crawler, site: doomed.id }),
      failures: (await tx.runFailures({ crawler, run: "run_cascade_1", examples: false })).length,
    }));
    const refused = await this.tx((tx) => tx.deleteSite({ crawler, id: doomed.id, expect: { latestRevision: 5 } }));
    const deleted = await this.tx((tx) => tx.deleteSite({ crawler, id: doomed.id, expect: { latestRevision: 1, declared: false } }));
    const again = await this.tx((tx) => tx.deleteSite({ crawler, id: doomed.id }));
    return this.tx(async (tx) => ({
      held,
      refused,
      deleted,
      again,
      left: {
        site: (await tx.site({ crawler, id: doomed.id })) === undefined,
        revisions: (await tx.revisions({ crawler, site: doomed.id })).length,
        runs: await tx.countRuns({ crawler, site: doomed.id }),
        files: await tx.countFiles({ crawler, site: doomed.id }),
        totals: (await tx.runTotals({ crawler, run: "run_cascade_2" })) === undefined,
        failures: (await tx.runFailures({ crawler, run: "run_cascade_1", examples: true })).length,
      },
      kept: {
        revisions: (await tx.revisions({ crawler, site: kept.id })).length,
        runs: await tx.countRuns({ crawler, site: kept.id }),
        files: await tx.countFiles({ crawler, site: kept.id }),
      },
    }));
  }

  async revisions() {
    const crawler = "c-revisions";
    const site = await this.site(crawler, "shop");
    const document = { name: "shop", seeds: { urls: ["https://shop.example/"] }, schedule: { every: "1h" }, pageTypes: [] };
    const first = await this.tx((tx) => tx.insertRevision({ crawler, site: site.id, revision: 1, digest: "d1", document, actor: ADA }));
    const second = await this.tx((tx) =>
      tx.insertRevision({ crawler, site: site.id, revision: 2, digest: "d2", document: { ...document, maxDepth: 3 }, actor: { kind: "user", id: "bob" } }),
    );
    const taken = await this.tx((tx) => tx.insertRevision({ crawler, site: site.id, revision: 2, digest: "d9", document: {}, actor: ADA }));
    return this.tx(async (tx) => {
      const [one] = await tx.revisions({ crawler, site: site.id, revisions: [1] });
      return {
        all: (await tx.revisions({ crawler, site: site.id })).map((r) => [r.revision, r.digest, r.savedBy.id]),
        before: (await tx.revisions({ crawler, site: site.id, before: 2 })).map((r) => r.revision),
        latest: (await tx.revisions({ crawler, site: site.id, limit: 1 })).map((r) => r.revision),
        none: (await tx.revisions({ crawler, site: site.id, revisions: [] })).length,
        one: one && [one.site === site.id, one.document, one.savedBy],
        taken: taken === undefined,
        savedInOrder: !!first && !!second && ms(second.savedAt) >= ms(first.savedAt),
      };
    });
  }

  async declaredClaims() {
    const crawler = "c-declared";
    await this.site(crawler, "stored", 1);
    const off = await this.site(crawler, "off", 1);
    await this.tx((tx) => tx.updateSite({ crawler, id: off.id, set: { enabled: false }, actor: ADA }));
    const names = [
      { name: "fresh", id: "sit_fresh" },
      { name: "stored", id: "sit_not_taken" },
      { name: "off", id: "sit_not_taken_either" },
      { name: "fresh", id: "sit_repeated" },
    ];
    const claim = (lease: number, renewBelow: number) =>
      this.tx((tx) => tx.claimDeclared({ crawler, sites: names, lease: span(lease), renewBelow: span(renewBelow), actor: SUITE }));
    const first = await claim(50_000, 100);
    const held = await claim(50_000, 100);
    const renewed = await claim(1, 60_000);
    const lapsed = await this.until("the declared claim of 'fresh' to lapse", () =>
      this.tx(async (tx) => ((await tx.site({ crawler, name: "fresh" }))?.declared === false ? true : undefined)),
    );
    const readOnly = await this.tx((tx) => tx.updateSite({ crawler, id: "sit_fresh", expect: { declared: true }, set: { enabled: false }, actor: ADA }));
    const again = await this.tx((tx) => tx.claimDeclared({ crawler, sites: [{ name: "fresh", id: "sit_fresh" }], lease: span(60_000), renewBelow: span(15_000), actor: SUITE }));
    const live = await this.tx((tx) => tx.updateSite({ crawler, id: "sit_fresh", expect: { declared: true }, set: { enabled: true }, actor: ADA }));
    return {
      first: first.map((c) => [
        c.site.name,
        c.outcome,
        c.site.id,
        c.site.enabled,
        c.site.declared,
        c.site.activeRevision,
        c.site.latestRevision,
        c.site.dueAt !== null && ms(c.site.dueAt) === ms(c.site.observedAt),
      ]),
      held: held.map((c) => [c.site.name, c.outcome]),
      renewed: renewed.map((c) => [c.site.name, c.outcome]),
      lapsed,
      readOnly: readOnly === undefined,
      again: again.map((c) => [c.site.name, c.outcome, c.site.declared]),
      live: live?.enabled,
    };
  }

  async dueClaims() {
    const crawler = "c-due";
    const ready = await this.site(crawler, "ready", 1);
    const later = await this.site(crawler, "later", 1);
    await this.tx((tx) => tx.updateSite({ crawler, id: later.id, set: { dueAt: { in: span(3_600_000) } }, actor: SUITE }));
    const draft = await this.site(crawler, "draft");
    await this.tx((tx) => tx.updateSite({ crawler, id: draft.id, set: { dueAt: { in: span(0) } }, actor: SUITE }));
    const off = await this.site(crawler, "off", 1);
    await this.tx((tx) => tx.updateSite({ crawler, id: off.id, set: { enabled: false }, actor: SUITE }));
    await this.tx((tx) => tx.claimDeclared({ crawler, sites: [{ name: "mine", id: "sit_mine" }], lease: span(3_600_000), renewBelow: span(0), actor: SUITE }));
    const unseeded = await this.site(crawler, "unseeded", 1);
    await this.startRun(crawler, unseeded.id, "run_due_unseeded", 1);
    const seeded = await this.site(crawler, "seeded", 1);
    await this.startRun(crawler, seeded.id, "run_due_seeded", 1, true);

    const byA = await this.tx((tx) => tx.claimDue({ crawler, owner: "A", lease: span(3_600_000), limit: 10, declaredNames: [] }));
    const byB = await this.tx((tx) => tx.claimDue({ crawler, owner: "B", lease: span(3_600_000), limit: 10, declaredNames: ["mine"] }));
    const releasedB = await this.tx((tx) => tx.updateSite({ crawler, id: "sit_mine", expect: { claimToken: 1 }, set: { claim: null }, actor: SUITE }));
    for (const { id } of [ready, unseeded]) {
      const shortened = await this.tx((tx) => tx.updateSite({ crawler, id, expect: { claimToken: 1 }, set: { claimLease: span(1) }, actor: SUITE }));
      await this.past(shortened!.claim!.until);
    }
    const takenByC = await this.until("A's claims to lapse", async () => {
      const claimed = await this.tx((tx) => tx.claimDue({ crawler, owner: "C", lease: span(60_000), limit: 10, declaredNames: [] }));
      return claimed.length > 0 ? claimed : undefined;
    });
    const fencedA = await this.tx((tx) => tx.updateSite({ crawler, id: ready.id, expect: { claimToken: 1 }, set: { dueAt: null }, actor: SUITE }));
    const startedByC = await this.tx(async (tx) => {
      const record = await tx.insertRun({ crawler, site: ready.id, id: "run_due_ready", revision: 1 });
      return tx.updateSite({
        crawler,
        id: ready.id,
        expect: { claimToken: 2, runId: null },
        set: { run: { id: "run_due_ready", revision: 1, startedAt: record.startedAt }, dueAt: null },
        actor: SUITE,
      });
    });
    const seededByC = await this.tx(async (tx) => [
      await tx.updateSite({ crawler, id: ready.id, expect: { claimToken: 2, runId: "run_due_ready", runSeeded: false }, set: { runSeeded: true, claim: null }, actor: SUITE }),
      await tx.updateSite({ crawler, id: unseeded.id, expect: { claimToken: 2, runId: "run_due_unseeded" }, set: { runSeeded: true, claim: null }, actor: SUITE }),
    ]);
    const nextForNone = await this.tx((tx) => tx.nextDue({ crawler, declaredNames: [] }));
    const nextForMine = await this.tx((tx) => tx.nextDue({ crawler, declaredNames: ["mine"] }));
    const nextOther = await this.tx((tx) => tx.nextDue({ crawler: "c-due-nobody", declaredNames: [] }));
    const byD = await this.tx((tx) => tx.claimDue({ crawler, owner: "D", lease: span(60_000), limit: 10, declaredNames: ["mine", "draft"] }));
    const taken = await this.tx((tx) => tx.updateSite({ crawler, id: later.id, expect: { claimFree: true }, set: { claim: { owner: "E", lease: span(60_000) } }, actor: SUITE }));
    const takenAgain = await this.tx((tx) => tx.updateSite({ crawler, id: later.id, expect: { claimFree: true }, set: { claim: { owner: "F", lease: span(60_000) } }, actor: SUITE }));
    const extended = await this.tx((tx) => tx.updateSite({ crawler, id: later.id, expect: { claimToken: 1 }, set: { claimLease: span(120_000) }, actor: SUITE }));
    const waitMs = (wait: CelDuration | undefined) => (wait === undefined ? null : Number(durationNanos(wait) / 1_000_000n));
    return {
      byA: byA.map((s) => [s.name, s.claim?.owner, s.claim?.token]),
      byB: byB.map((s) => [s.name, s.claim?.owner, s.claim?.token]),
      releasedB: releasedB?.claim,
      takenByC: takenByC.map((s) => [s.name, s.claim?.owner, s.claim?.token]).sort(),
      fencedA: fencedA === undefined,
      startedByC: startedByC && [startedByC.run?.id, startedByC.run?.seeded, startedByC.dueAt],
      seededByC: seededByC.map((s) => s && [s.name, s.run?.seeded, s.claim]),
      nextForNone: (() => {
        const wait = waitMs(nextForNone);
        return wait !== null && wait > 3_500_000 && wait <= 3_600_000;
      })(),
      nextForMine: waitMs(nextForMine),
      nextOther: waitMs(nextOther),
      byD: byD.map((s) => [s.name, s.claim?.owner, s.claim?.token]),
      taken: taken && [taken.claim?.owner, taken.claim?.token],
      takenAgain: takenAgain === undefined,
      extended: extended && [extended.claim?.owner, extended.claim?.token, ms(extended.claim!.until) > ms(taken!.claim!.until)],
    };
  }

  async probes() {
    const crawler = "c-probes";
    const one = await this.site(crawler, "one", 1);
    const two = await this.site(crawler, "two", 1);
    const unseeded = await this.site(crawler, "unseeded", 1);
    await this.startRun(crawler, one.id, "run_probe_one", 1, true);
    await this.startRun(crawler, two.id, "run_probe_two", null, true);
    await this.startRun(crawler, unseeded.id, "run_probe_unseeded", 1);
    const first = await this.tx((tx) => tx.probeRuns({ crawler, interval: span(3_600_000), limit: 10 }));
    const second = await this.tx((tx) => tx.probeRuns({ crawler, interval: span(3_600_000), limit: 10 }));
    const lapsing = "c-probes-lapsing";
    for (const name of ["one", "two"]) {
      const site = await this.site(lapsing, name, 1);
      await this.startRun(lapsing, site.id, `run_probe_lapsing_${name}`, 1, true);
    }
    await this.tx((tx) => tx.probeRuns({ crawler: lapsing, interval: span(1), limit: 10 }));
    const afterLapse = await this.until("the probe turns to lapse", async () => {
      const probed = await this.tx((tx) => tx.probeRuns({ crawler: lapsing, interval: span(60_000), limit: 1 }));
      return probed.length > 0 ? probed : undefined;
    });
    const stamped = await this.tx((tx) => tx.updateSite({ crawler, id: one.id, expect: { runId: "run_probe_one" }, set: { runUnprepared: true }, actor: SUITE }));
    await this.past(stamped!.run!.unpreparedAt!);
    const restamped = await this.tx((tx) => tx.updateSite({ crawler, id: one.id, set: { runUnprepared: true }, actor: SUITE }));
    const cleared = await this.tx((tx) => tx.updateSite({ crawler, id: one.id, expect: { runUnprepared: true }, set: { runUnprepared: false }, actor: SUITE }));
    const clearedAgain = await this.tx((tx) => tx.updateSite({ crawler, id: one.id, expect: { runUnprepared: true }, set: { runUnprepared: false }, actor: SUITE }));
    return {
      first: first.map((s) => [s.name, s.run?.id, s.run?.revision]).sort(),
      second: second.length,
      afterLapse: afterLapse.length,
      stamped: stamped?.run?.unpreparedAt !== null,
      restampedKeepsFirst: ms(restamped!.run!.unpreparedAt!) === ms(stamped!.run!.unpreparedAt!),
      cleared: cleared?.run?.unpreparedAt,
      clearedAgain: clearedAgain === undefined,
    };
  }

  /** Patch members acting on one claim or one run, written together in one update. */
  async combinedPatches() {
    const crawler = "c-patches";
    const site = await this.site(crawler, "shop", 1);
    const claimed = await this.tx((tx) =>
      tx.updateSite({ crawler, id: site.id, set: { claim: { owner: "A", lease: span(60_000) }, claimLease: span(3_600_000) }, actor: SUITE }),
    );
    const released = await this.tx((tx) => tx.updateSite({ crawler, id: site.id, set: { claim: null, claimLease: span(60_000) }, actor: SUITE }));
    const startedAt = await this.tx((tx) => tx.now());
    const seeded = await this.tx((tx) =>
      tx.updateSite({ crawler, id: site.id, set: { run: { id: "run_seeded", revision: 1, startedAt }, runSeeded: true }, actor: SUITE }),
    );
    const stamped = await this.tx((tx) =>
      tx.updateSite({ crawler, id: site.id, set: { run: { id: "run_stamped", revision: 1, startedAt }, runUnprepared: true }, actor: SUITE }),
    );
    const cleared = await this.tx((tx) => tx.updateSite({ crawler, id: site.id, set: { run: null, runSeeded: true, runUnprepared: true }, actor: SUITE }));
    return {
      claimed: claimed && [claimed.claim?.owner, claimed.claim?.token, ms(claimed.claim!.until) - ms(claimed.observedAt) > 60_000],
      released: released && released.claim,
      seeded: seeded && [seeded.run?.id, seeded.run?.seeded, seeded.run?.unpreparedAt],
      stamped: stamped && [stamped.run?.id, stamped.run?.seeded, ms(stamped.run!.unpreparedAt!) === ms(stamped.observedAt)],
      cleared: cleared && cleared.run,
    };
  }

  async runs() {
    const crawler = "c-runs";
    const site = await this.site(crawler, "shop", 1);
    await this.startRun(crawler, site.id, "run_1", 1, true);
    await this.settle(crawler, site.id, "run_1", "page", 1, "handled", { extracted: 1, linksFollowed: 3, filterCalls: 1, filterCacheHits: 2 });
    await this.settle(crawler, site.id, "run_1", "same", 1, "unchanged");
    await this.settle(crawler, site.id, "run_1", "pdf", 1, "identified", { newFiles: 1 });
    await this.settle(crawler, site.id, "run_1", "map", 1, "sitemap");
    await this.settle(crawler, site.id, "run_1", "limited", 1, "handled", { filterLimited: 1 });
    const running = await this.tx(async (tx) => ({
      totals: await tx.runTotals({ crawler, run: "run_1" }),
      listed: (await tx.runs({ crawler, site: site.id, limit: 10 })).map((r) => [r.id, r.state, r.outcome, r.counts, r.revision]),
    }));
    await this.tx((tx) => tx.upsertFile(sighting(crawler, site.id, "run_1", "old", "fetched")));
    const finished = await this.finish(crawler, site.id, "run_1");
    const finishedAgain = await this.tx((tx) => tx.finishRun({ crawler, site: site.id, run: "run_1", outcome: "abandoned", reason: null, failures: [] }));
    const totalsAfter = await this.tx((tx) => tx.runTotals({ crawler, run: "run_1" }));
    // Runs 2–5 finish; 'mid' is last seen in run 2, 'kept' in every run.
    for (const run of ["run_2", "run_3", "run_4", "run_5"]) {
      await this.startRun(crawler, site.id, run, 1, true);
      if (run === "run_2") await this.tx((tx) => tx.upsertFile(sighting(crawler, site.id, run, "mid", "fetched")));
      await this.tx((tx) => tx.upsertFile(sighting(crawler, site.id, run, "kept", "fetched")));
      await this.finish(crawler, site.id, run, run === "run_5" ? "abandoned" : "completed", run === "run_5" ? "disabled" : null);
    }
    await this.startRun(crawler, site.id, "run_6", 1, true);
    const pruned = await this.tx((tx) => tx.pruneRuns({ crawler, site: site.id, keep: 3 }));
    return this.tx(async (tx) => {
      const firstPage = await tx.runs({ crawler, site: site.id, limit: 2 });
      const last = firstPage[firstPage.length - 1]!;
      return {
        running,
        finished: [finished.state, finished.outcome, finished.reason, finished.counts, finished.finishedAt !== null],
        finishedAgain: finishedAgain === undefined,
        totalsAfter: JSON.stringify(totalsAfter) === JSON.stringify(finished.counts),
        pruned,
        runs: (await tx.runs({ crawler, site: site.id, limit: 10 })).map((r) => [r.id, r.state, r.outcome, r.reason]),
        firstPage: firstPage.map((r) => r.id),
        nextPage: (await tx.runs({ crawler, site: site.id, limit: 10, before: { startedAt: last.startedAt, run: last.id } })).map((r) => r.id),
        count: await tx.countRuns({ crawler, site: site.id }),
        one: (await tx.run({ crawler, site: site.id, run: "run_4" }))?.outcome,
        gone: (await tx.run({ crawler, site: site.id, run: "run_1" })) === undefined,
        lastFinished: (await tx.lastCompletedRun({ crawler, site: site.id }))?.id,
        lastCompleted: (await tx.lastCompletedRun({ crawler, site: site.id, outcomes: ["completed"] }))?.id,
        files: (await tx.files({ crawler, site: site.id, limit: 10 })).map((f) => [f.urlKey, f.lastRun]),
      };
    });
  }

  async entries() {
    const crawler = "c-entries";
    const site = await this.site(crawler, "shop", 1);
    await this.startRun(crawler, site.id, "run_e", 1, true);
    const failure: EntryFailure = { code: "ERR_CRAWL_HANDLER_FAILED", pageType: "article", field: null, handler: "save", status: null, reason: null, causeCode: "DB_DOWN", referrer: "https://shop.example/", linkText: "Item", displayMessage: "The database is down.", data: { handler: "save" } };
    const first = await this.settle(crawler, site.id, "run_e", "item", 1, "failed", {}, failure);
    const failedFirst = await this.tx((tx) => tx.runFailures({ crawler, run: "run_e", examples: true }));
    const redelivered = await this.settle(crawler, site.id, "run_e", "item", 2, "handled", { extracted: 1, linksFollowed: 2 });
    const stale = await this.settle(crawler, site.id, "run_e", "item", 1, "failed", {}, failure);
    const replayed = await this.settle(crawler, site.id, "run_e", "item", 2, "handled", { extracted: 1, linksFollowed: 2 });
    const otherRun = await this.settle(crawler, site.id, "run_not_held", "item", 1, "handled");
    const totals = await this.tx((tx) => tx.runTotals({ crawler, run: "run_e" }));
    const failures = await this.tx((tx) => tx.runFailures({ crawler, run: "run_e", examples: true }));
    await this.finish(crawler, site.id, "run_e");
    const afterFinish = await this.settle(crawler, site.id, "run_e", "late", 1, "handled");
    const firstSweep = await this.tx((tx) => tx.sweepEntries({ crawler, limit: 1 }));
    const secondSweep = await this.tx((tx) => tx.sweepEntries({ crawler, limit: 1 }));
    const thirdSweep = await this.tx((tx) => tx.sweepEntries({ crawler, limit: 1 }));
    return {
      first,
      failedFirst: failedFirst.map((f) => [f.code, f.causeCode, f.pages]),
      redelivered,
      stale,
      replayed,
      otherRun,
      totals: totals && [totals.handled, totals.failed, totals.extracted, totals.linksFollowed],
      failures: failures.length,
      afterFinish,
      sweeps: [firstSweep, secondSweep, thirdSweep],
      totalsAfterSweep: (await this.tx((tx) => tx.runTotals({ crawler, run: "run_e" })))?.handled,
    };
  }

  async takes() {
    const crawler = "c-takes";
    const site = await this.site(crawler, "shop", 1);
    const fetch = (siteId: string, run: string, urlKey: string, attempt: number, max: number) =>
      this.tx((tx) => tx.takeFetch({ crawler, site: siteId, run, urlKey, attempt, max }));
    const call = (siteId: string, run: string, max: number) => this.tx((tx) => tx.takeFilterCall({ crawler, site: siteId, run, max }));
    // An answer of undefined is dropped from JSON, so it is shown by name.
    const shown = (answer: boolean | undefined) => answer ?? "none";
    const trues = (answers: Array<boolean | undefined>) => answers.filter((answer) => answer === true).length;

    await this.startRun(crawler, site.id, "run_take", 1, true);
    const fetches = [
      await fetch(site.id, "run_take", "k1", 1, 3),
      await fetch(site.id, "run_take", "k1", 1, 3),
      await fetch(site.id, "run_take", "k2", 1, 3),
      await fetch(site.id, "run_take", "k1", 2, 3),
      await fetch(site.id, "run_take", "k3", 1, 3),
      await fetch(site.id, "run_take", "k1", 2, 3),
    ];
    const calls = [await call(site.id, "run_take", 2), await call(site.id, "run_take", 2), await call(site.id, "run_take", 2)];
    const otherRunHeld = shown(await fetch(site.id, "run_not_held", "k1", 1, 3));
    await this.finish(crawler, site.id, "run_take");
    const afterFinish = [shown(await fetch(site.id, "run_take", "k4", 1, 9)), shown(await call(site.id, "run_take", 9))];

    // One fetch left: two takes racing for it get one winner.
    await this.startRun(crawler, site.id, "run_race", 1, true);
    await fetch(site.id, "run_race", "k1", 1, 2);
    await call(site.id, "run_race", 2);
    const racing = {
      fetches: trues(await Promise.all([fetch(site.id, "run_race", "k2", 1, 2), fetch(site.id, "run_race", "k3", 1, 2)])),
      calls: trues(await Promise.all([call(site.id, "run_race", 2), call(site.id, "run_race", 2)])),
    };
    await this.finish(crawler, site.id, "run_race");

    // The takes of a finished run are swept with its entries, each counted.
    const swept = await this.tx((tx) => tx.sweepEntries({ crawler, limit: 100 }));

    // A run id used again finds no take left once its run was pruned, or its site deleted.
    const budget = async (siteId: string, run: string) => [await fetch(siteId, run, "k1", 1, 1), await fetch(siteId, run, "k2", 1, 1)];
    await this.startRun(crawler, site.id, "run_pruned", 1, true);
    await fetch(site.id, "run_pruned", "k1", 1, 1);
    await this.finish(crawler, site.id, "run_pruned");
    await this.tx((tx) => tx.pruneRuns({ crawler, site: site.id, keep: 0 }));
    await this.startRun(crawler, site.id, "run_pruned", 1, true);
    const afterPrune = await budget(site.id, "run_pruned");
    await this.finish(crawler, site.id, "run_pruned");

    const doomed = await this.site(crawler, "doomed", 1);
    await this.startRun(crawler, doomed.id, "run_doomed", 1, true);
    await fetch(doomed.id, "run_doomed", "k1", 1, 1);
    await this.tx((tx) => tx.deleteSite({ crawler, id: doomed.id }));
    const reborn = await this.site(crawler, "doomed", 1);
    await this.startRun(crawler, reborn.id, "run_doomed", 1, true);
    const afterDelete = await budget(reborn.id, "run_doomed");
    return { fetches, calls, otherRunHeld, afterFinish, racing, swept, afterPrune, afterDelete };
  }

  async failures() {
    const crawler = "c-failures";
    const site = await this.site(crawler, "shop", 1);
    await this.startRun(crawler, site.id, "run_f", 1, true);
    const handlerFailure = (cause: string, url: string): EntryFailure => ({
      code: "ERR_CRAWL_HANDLER_FAILED",
      pageType: "article",
      field: null,
      handler: "save",
      status: null,
      reason: null,
      causeCode: cause,
      referrer: "https://shop.example/",
      linkText: `link ${url}`,
      displayMessage: null,
      data: { cause, url },
    });
    for (let index = 0; index < 55; index++) {
      const cause = `C${String(index).padStart(2, "0")}`;
      await this.settle(crawler, site.id, "run_f", `a${cause}`, 1, "failed", {}, handlerFailure(cause, `a${cause}`));
      if (index === 0) {
        for (let extra = 0; extra < 12; extra++) {
          const key = `p${String(extra).padStart(2, "0")}`;
          await this.settle(crawler, site.id, "run_f", key, 1, "failed", {}, handlerFailure("C00", key));
        }
      }
    }
    let last = await this.tx((tx) => tx.now());
    await this.past(last);
    const noSubject: EntryFailure = { code: "ERR_CRAWL_PAGE_DISALLOWED", pageType: null, field: null, handler: null, status: null, reason: null, causeCode: null, referrer: null, linkText: null, displayMessage: null, data: { userAgent: "Bot" } };
    await this.settle(crawler, site.id, "run_f", "d1", 1, "disallowed", {}, noSubject);
    await this.settle(crawler, site.id, "run_f", "d2", 1, "disallowed", {}, noSubject);
    last = await this.tx((tx) => tx.now());
    await this.past(last);
    await this.settle(crawler, site.id, "run_f", "dns", 1, "failed", {}, { ...noSubject, code: "ERR_CRAWL_FETCH_FAILED", reason: "dns", data: { reason: "dns" } });
    const running = await this.tx((tx) => tx.runFailures({ crawler, run: "run_f", examples: true }));
    const runningBare = await this.tx((tx) => tx.runFailures({ crawler, run: "run_f", examples: false }));
    const recorded = await this.tx(async (tx) => {
      const record = await tx.finishRun({
        crawler,
        site: site.id,
        run: "run_f",
        outcome: "completed",
        reason: null,
        failures: [
          { code: "ERR_CRAWL_RUN_EMPTY", data: { seeds: 1 } },
          { code: "ERR_CRAWL_RUN_ABANDONED", subject: { reason: "disabled" }, data: { reason: "disabled" } },
        ],
      });
      if (!record) throw new Error("Run 'run_f' was not running.");
      return tx.runFailures({ crawler, run: "run_f", examples: true });
    });
    const recordedBare = await this.tx((tx) => tx.runFailures({ crawler, run: "run_f", examples: false }));
    const summary = (groups: RunFailure[]) => groups.map((g) => [g.code, g.causeCode ?? g.reason, g.pages, g.examples.length]);
    return {
      groups: running.length,
      subjectGroups: running.filter((g) => g.causeCode !== null || g.reason !== null).length,
      first: [running[0]!.code, running[0]!.pageType, running[0]!.handler, running[0]!.causeCode, running[0]!.pages, running[0]!.data, running[0]!.examples.map((e) => e.url)],
      firstExample: running[0]!.examples[0],
      tail: summary(running.slice(49)),
      bare: [runningBare.every((g) => g.examples.length === 0), JSON.stringify(runningBare.map((g) => [g.code, g.causeCode, g.pages, g.data])) === JSON.stringify(running.map((g) => [g.code, g.causeCode, g.pages, g.data]))],
      recordedSame: JSON.stringify(recorded.slice(0, -2)) === JSON.stringify(running),
      recordedOwn: recorded.slice(-2),
      recordedBare: recordedBare.every((g) => g.examples.length === 0) && recordedBare.length === recorded.length,
    };
  }

  async files() {
    const crawler = "c-files";
    const site = await this.site(crawler, "shop", 1);
    const sight = (run: string, key: string, response: FileSighting["response"], changes: Partial<FileSighting> = {}) =>
      this.tx((tx) => tx.upsertFile({ ...sighting(crawler, site.id, run, key, response), ...changes }));
    const upsert = async (run: string, key: string, response: FileSighting["response"], changes: Partial<FileSighting> = {}) => {
      const recorded = await sight(run, key, response, changes);
      if (!recorded) throw new Error(`The sighting of '${key}' in '${run}' was not recorded.`);
      return recorded;
    };
    await this.startRun(crawler, site.id, "run_1", 1, true);
    const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    const pdfFirst = await upsert("run_1", "k1", "fetched", { mediaType: "application/pdf", etag: '"e1"', size: 100 });
    const pdfRedelivered = await upsert("run_1", "k1", "fetched", { mediaType: "application/pdf", etag: '"e1"', size: 100 });
    await upsert("run_1", "k2", "fetched", { mediaType: docx, size: null, fileName: "terms.docx" });
    await upsert("run_1", "k3", "gone", { mediaType: "image/png" });
    await this.past(pdfFirst.file.lastSeenAt);
    await this.finish(crawler, site.id, "run_1");
    await this.startRun(crawler, site.id, "run_2", 1, true);
    const pdfSeen = await upsert("run_2", "k1", "fetched", { mediaType: "application/pdf", etag: '"e1"', size: 100 });
    await this.past(pdfSeen.file.lastSeenAt);
    const pdfChanged = await upsert("run_2", "k1", "fetched", { mediaType: "application/pdf", etag: '"e2"', size: 100 });
    const docxNotModified = await upsert("run_2", "k2", "notModified", { mediaType: docx });
    const goneAgain = await upsert("run_2", "k3", "gone", { mediaType: "image/png" });
    const back = await upsert("run_2", "k3", "fetched", { mediaType: "image/png" });
    const goneLast = await upsert("run_2", "k3", "gone", { mediaType: "image/png" });
    // A sighting from a run the site no longer holds writes nothing: not a change, not a new file.
    await this.past(goneLast.file.lastSeenAt);
    const lateRedelivery = await sight("run_1", "k1", "fetched", { mediaType: "application/pdf", etag: '"e0"', size: 5 });
    const lateNewFile = await sight("run_1", "k4", "fetched");
    await this.finish(crawler, site.id, "run_2");
    const afterEnd = await sight("run_2", "k1", "fetched", { mediaType: "application/pdf", etag: '"e3"', size: 7 });
    const afterEndNewFile = await sight("run_2", "k5", "fetched");
    const list = (query: { mediaTypes?: string[]; gone?: boolean }) =>
      this.tx(async (tx) => ({
        keys: (await tx.files({ crawler, site: site.id, limit: 10, ...query })).map((f) => f.urlKey),
        total: await tx.countFiles({ crawler, site: site.id, ...query }),
      }));
    const [page] = [await this.tx((tx) => tx.files({ crawler, site: site.id, limit: 2 }))];
    const lastOfPage = page[page.length - 1]!;
    const k1 = pdfChanged.file;
    const untouched = await this.tx(async (tx) => (await tx.files({ crawler, site: site.id, limit: 10 })).find((f) => f.urlKey === "k1"));
    return {
      first: [pdfFirst.newInRun, pdfFirst.file.url, pdfFirst.file.mediaType, pdfFirst.file.size, pdfFirst.file.link, pdfFirst.file.goneAt, pdfFirst.file.firstRun, pdfFirst.file.lastRun],
      redelivered: [pdfRedelivered.newInRun, ms(pdfRedelivered.file.changedAt) === ms(pdfFirst.file.changedAt)],
      seen: [pdfSeen.newInRun, pdfSeen.file.lastRun, ms(pdfSeen.file.lastSeenAt) > ms(pdfFirst.file.lastSeenAt), ms(pdfSeen.file.changedAt) === ms(pdfFirst.file.changedAt)],
      changed: [k1.etag, ms(k1.changedAt) === ms(k1.lastSeenAt), ms(k1.changedAt) > ms(pdfSeen.file.changedAt), ms(k1.firstSeenAt) === ms(pdfFirst.file.firstSeenAt)],
      notModified: [docxNotModified.file.lastRun, docxNotModified.file.fileName, docxNotModified.file.size, ms(docxNotModified.file.changedAt) < ms(docxNotModified.file.lastSeenAt)],
      gone: [goneAgain.file.goneAt !== null, back.file.goneAt, goneLast.file.goneAt !== null],
      notHeld: [
        lateRedelivery === undefined,
        lateNewFile === undefined,
        afterEnd === undefined,
        afterEndNewFile === undefined,
        [untouched?.etag, untouched?.size, untouched?.lastRun, untouched && ms(untouched.lastSeenAt) === ms(k1.lastSeenAt)],
      ],
      all: await list({}),
      pdf: await list({ mediaTypes: ["application/pdf"] }),
      applications: await list({ mediaTypes: ["application/*"] }),
      everything: await list({ mediaTypes: ["*/*"] }),
      nothing: await list({ mediaTypes: [] }),
      goneOnly: await list({ gone: true }),
      present: await list({ gone: false }),
      paged: [page.map((f) => f.urlKey), (await this.tx((tx) => tx.files({ crawler, site: site.id, limit: 2, before: { firstSeenAt: lastOfPage.firstSeenAt, urlKey: lastOfPage.urlKey } }))).map((f) => f.urlKey)],
    };
  }

  async catalogs() {
    const crawler = "c-catalogs";
    const document = { version: 1, crawler, handlers: { product: { inputType: { type: "object" } } }, credentials: [], clients: [], proposers: [] };
    const first = await this.tx((tx) => tx.publishCatalog({ crawler, digest: "d1", document, lease: span(3_600_000), renewBelow: span(1_000) }));
    const repeat = await this.tx((tx) => tx.publishCatalog({ crawler, digest: "d1", document, lease: span(3_600_000), renewBelow: span(1_000) }));
    await this.past(first.catalog.publishedAt);
    const second = await this.tx((tx) => tx.publishCatalog({ crawler, digest: "d2", document: { ...document, handlers: {} }, lease: span(3_600_000), renewBelow: span(1_000) }));
    const both = await this.tx((tx) => tx.liveCatalogs({ crawler }));
    const latest = await this.tx((tx) => tx.latestCatalog({ crawler }));
    await this.past(second.catalog.publishedAt);
    const shortened = await this.tx((tx) => tx.publishCatalog({ crawler, digest: "d1", document, lease: span(1), renewBelow: span(7_200_000) }));
    const lapsed = await this.until("catalog d1 to lapse", async () => {
      const live = await this.tx((tx) => tx.liveCatalogs({ crawler }));
      return live.length === 1 ? live : undefined;
    });
    await this.past(shortened.catalog.publishedAt);
    const republished = await this.tx((tx) => tx.publishCatalog({ crawler, digest: "d1", document, lease: span(3_600_000), renewBelow: span(1_000) }));
    const purge = await this.catalogPurge();
    return this.tx(async (tx) => ({
      first: [first.written, first.catalog.digest, first.catalog.live, first.catalog.document],
      repeat: [repeat.written, ms(repeat.catalog.expiresAt) === ms(first.catalog.expiresAt)],
      second: second.written,
      both: both.map((c) => c.digest),
      latest: latest?.digest,
      lapsed: lapsed.map((c) => c.digest),
      republished: [republished.written, ms(republished.catalog.firstPublishedAt) === ms(first.catalog.firstPublishedAt)],
      live: (await tx.liveCatalogs({ crawler })).map((c) => c.digest),
      latestAfter: (await tx.latestCatalog({ crawler }))?.digest,
      none: (await tx.latestCatalog({ crawler: "c-catalogs-none" })) === undefined,
      purge,
    }));
  }

  /** A lapsed catalog stays the latest while none is live, and goes once a newer one is live. */
  async catalogPurge() {
    const crawler = "c-catalogs-purge";
    const document = { version: 1, crawler, handlers: {}, credentials: [], clients: [], proposers: [] };
    const publish = (digest: string, lease: number) =>
      this.tx((tx) => tx.publishCatalog({ crawler, digest, document, lease: span(lease), renewBelow: span(0) }));
    const lapse = () =>
      this.until("every catalog to lapse", async () => ((await this.tx((tx) => tx.liveCatalogs({ crawler }))).length === 0 ? true : undefined));
    const first = await publish("p1", 300);
    await lapse();
    const fallback = await this.tx((tx) => tx.latestCatalog({ crawler }));
    await publish("p2", 300);
    await lapse();
    const latest = await this.tx((tx) => tx.latestCatalog({ crawler }));
    const again = await publish("p1", 3_600_000);
    return {
      fallback: fallback && [fallback.digest, fallback.live],
      latest: latest && [latest.digest, latest.live],
      republished: [again.written, ms(again.catalog.firstPublishedAt) > ms(first.catalog.firstPublishedAt)],
    };
  }

  async requests() {
    const crawler = "c-requests";
    const insert = (kind: "preview" | "proposal", id: string, name: string | null, digest: string) =>
      this.tx((tx) => tx.insertRequest({ kind, id, crawler, name, digest, input: { site: { name }, digest }, actor: ADA }));
    const preview = await insert("preview", "prv_1", "shop", "x");
    const previewAgain = await insert("preview", "prv_2", "shop", "x");
    const proposal = await insert("proposal", "prp_1", "shop", "a");
    const repeat = await insert("proposal", "prp_2", "shop", "b");
    await this.past(proposal.request.createdAt);
    const other = await insert("proposal", "prp_3", "blog", "c");
    const byA = await this.tx((tx) => tx.claimRequest({ crawler, kind: "proposal", owner: "A", lease: span(3_600_000) }));
    const byB = await this.tx((tx) => tx.claimRequest({ crawler, kind: "proposal", owner: "B", lease: span(3_600_000) }));
    const none = await this.tx((tx) => tx.claimRequest({ crawler, kind: "proposal", owner: "C", lease: span(3_600_000) }));
    const renewed = await this.tx((tx) => tx.renewRequest({ crawler, kind: "proposal", id: "prp_1", token: 1, lease: span(1) }));
    const renewedWrong = await this.tx((tx) => tx.renewRequest({ crawler, kind: "proposal", id: "prp_1", token: 2, lease: span(300) }));
    const byD = await this.until("A's claim on prp_1 to lapse", () => this.tx((tx) => tx.claimRequest({ crawler, kind: "proposal", owner: "D", lease: span(3_600_000) })));
    const staleFinish = await this.tx((tx) =>
      tx.finishRequest({ crawler, kind: "proposal", id: "prp_1", token: 1, state: "completed", result: {}, failure: null, retention: span(1) }),
    );
    const finished = await this.tx((tx) =>
      tx.finishRequest({ crawler, kind: "proposal", id: "prp_1", token: 2, state: "completed", result: { revision: 3 }, failure: null, retention: span(1) }),
    );
    const failed = await this.tx((tx) =>
      tx.finishRequest({ crawler, kind: "proposal", id: "prp_3", token: 1, state: "failed", result: null, failure: { code: "ERR_CRAWL_PROPOSAL_UNVERIFIED" }, retention: span(3_600_000) }),
    );
    const read = await this.tx((tx) => tx.request({ crawler, kind: "proposal", id: "prp_1" }));
    await this.past(read!.createdAt);
    const afterFinish = await insert("proposal", "prp_4", "shop", "b");
    const lists = await this.tx(async (tx) => {
      const shop = await tx.requests({ crawler, kind: "proposal", name: "shop", limit: 10 });
      return {
        shop: shop.map((r) => r.id),
        all: (await tx.requests({ crawler, kind: "proposal", limit: 10 })).map((r) => r.id),
        paged: (await tx.requests({ crawler, kind: "proposal", limit: 10, before: { createdAt: shop[0]!.createdAt, id: shop[0]!.id } })).map((r) => r.id),
        previews: (await tx.requests({ crawler, kind: "preview", name: "shop", limit: 10 })).map((r) => r.id).sort(),
        counts: [
          await tx.countRequests({ crawler, kind: "proposal", name: "shop" }),
          await tx.countRequests({ crawler, kind: "proposal" }),
          await tx.countRequests({ crawler, kind: "preview", name: "shop" }),
          await tx.countRequests({ crawler, kind: "preview", name: "blog" }),
        ],
      };
    });
    const purged = await this.until("prp_1 to be purged", async () => {
      const count = await this.tx((tx) => tx.purgeRequests({ crawler, kind: "proposal", limit: 10 }));
      return count > 0 ? count : undefined;
    });
    const previewClaim = await this.tx((tx) => tx.claimRequest({ crawler, kind: "preview", owner: "A", lease: span(60_000) }));
    return this.tx(async (tx) => ({
      preview: [preview.status, preview.request.id, preview.request.state, preview.request.name, preview.request.input, preview.request.actor, preview.request.claim, preview.request.startedAt],
      previewAgain: previewAgain.status,
      proposal: [proposal.status, proposal.request.id],
      repeat: [repeat.status, repeat.request.id, repeat.request.digest],
      other: other.status,
      byA: byA && [byA.id, byA.state, byA.claim?.owner, byA.claim?.token, byA.startedAt !== null],
      byB: byB && [byB.id, byB.claim?.token],
      none: none === undefined,
      renewed,
      renewedWrong,
      byD: [byD.id, byD.claim?.owner, byD.claim?.token, ms(byD.startedAt!) === ms(byA!.startedAt!)],
      staleFinish,
      finished,
      failed,
      read: read && [read.state, read.result, read.failure, read.claim, read.finishedAt !== null, read.expiresAt !== null],
      afterFinish: [afterFinish.status, afterFinish.request.id],
      lists,
      purged,
      purgedGone: (await tx.request({ crawler, kind: "proposal", id: "prp_1" })) === undefined,
      failedKept: (await tx.request({ crawler, kind: "proposal", id: "prp_3" }))?.failure,
      previewClaim: previewClaim?.id,
    }));
  }
}

function sighting(crawler: string, site: string, run: string, urlKey: string, response: FileSighting["response"]): FileSighting {
  return {
    crawler,
    site,
    run,
    urlKey,
    url: `https://shop.example/files/${urlKey}`,
    mediaType: "application/pdf",
    size: null,
    fileName: null,
    lastModified: null,
    etag: null,
    referrer: "https://shop.example/",
    link: { url: `/files/${urlKey}`, text: "Download", rel: ["nofollow"], nofollow: true },
    response,
  };
}

const SCENARIOS = ["sites", "cascade", "revisions", "declaredClaims", "dueClaims", "probes", "combinedPatches", "runs", "entries", "takes", "failures", "files", "catalogs", "requests"] as const;
type ScenarioName = (typeof SCENARIOS)[number];

/** Runs one scenario of the site store contract against the store it names. */
export const Scenario = {
  async create(resource: { store: unknown }, ctx: ResourceContext) {
    const store = ctx.resolveRef(resource.store, isCrawlSiteStore, () => "store", "Crawl.SiteStore");
    const exercise = new Exercise(store, ctx);
    return {
      async invoke(inputs: { scenario: ScenarioName }) {
        if (!SCENARIOS.includes(inputs.scenario)) throw new Error(`No scenario '${inputs.scenario}'.`);
        // JSON: the answer carries no instant, only what the scenario compared.
        return JSON.parse(JSON.stringify(await exercise[inputs.scenario]()));
      },
    };
  },
};
