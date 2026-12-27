// The figures the regression alerts watch, read from the benchmark history, and when each rose.
// A feature-cost "run" is one sweep; a comparison run is one record.

export const WINDOW = 10;
export const RATIO_THRESHOLD = 0.1;
export const FEATURE_THRESHOLD = 0.15;
/** A feature's cost above N = 1 may always rise by this share of the time at N = 1. */
export const STARTUP_SHARE = 0.05;

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const positive = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;

// Hosted runners draw from several CPU models, and even the telo / node ratio moves with the model.
export const modelOf = (record) => record.host?.model ?? null;

export const onModel = (model) => (model === null ? "on a host with no recorded CPU model" : `on ${model}`);

export const comparisonRuns = (records) => records.map((record) => ({ model: modelOf(record), record }));

/** Consecutive feature-cost records, split where the commit or `measuredAt` changes or a feature repeats. */
export function featureRuns(records) {
  const runs = [];
  let current;
  for (const record of records) {
    if (typeof record.feature !== "string") throw new Error("a feature-cost record has no feature name");
    if (
      !current ||
      current.record.commit !== record.commit ||
      current.record.measuredAt !== record.measuredAt ||
      current.records.has(record.feature)
    ) {
      current = { model: modelOf(record), record, records: new Map() };
      runs.push(current);
    }
    current.records.set(record.feature, record);
  }
  return runs;
}

/** A rise-is-worse series: the newest value against the WINDOW values before it; null when too short. */
function judgeRise(series, allowedRise) {
  if (series.length < WINDOW + 1) return null;
  const window = series.slice(-(WINDOW + 1));
  const newest = window[WINDOW];
  const previous = window.slice(0, WINDOW);
  const baseline = median(previous);
  const limit = baseline + allowedRise(baseline);
  return { newest, baseline, limit, alerting: newest > limit && newest > Math.max(...previous) };
}

const resultOf = (record, workload, subject) =>
  (record.workloadResults ?? []).find((r) => r.workload === workload && r.subject === subject);

const workloadsOf = (record) => [...new Set((record.workloadResults ?? []).map((r) => r.workload))];

// rssBytes holds plain numbers, and is null for a workload with no rate.
const rssOf = (record, workload, subject, field) => {
  const value = resultOf(record, workload, subject)?.rssBytes?.[field];
  return positive(value) ? value : null;
};

const ratio = (top, bottom) => (positive(top) && positive(bottom) ? top / bottom : null);

const METRICS = {
  "cpu-per-request": { metric: "cpuPerRequestMs", title: "CPU time per request" },
  p99: { metric: "p99Ms", title: "p99 latency at the fixed rate" },
};

// Idle is measured before the load, so it is one quantity for every workload: the median over the workloads both subjects ran.
function idleRatio(record, subject, baseline) {
  const both = workloadsOf(record).filter(
    (w) => rssOf(record, w, subject, "idle") !== null && rssOf(record, w, baseline, "idle") !== null,
  );
  if (both.length === 0) return null;
  const idle = (name) => median(both.map((w) => rssOf(record, w, name, "idle")));
  return idle(subject) / idle(baseline);
}

/** The value of a `comparison/…` key in one record, or null where the record cannot give it. */
export function comparisonValue(key, record, { subject, baseline }) {
  if (key === "comparison/rss-idle") return idleRatio(record, subject, baseline);
  const [, workload, name] = key.split("/");
  if (name === "rss-after-load") {
    return ratio(rssOf(record, workload, subject, "after"), rssOf(record, workload, baseline, "after"));
  }
  if (!METRICS[name]) throw new Error(`unknown benchmark figure "${key}"`);
  const { metric } = METRICS[name];
  return ratio(resultOf(record, workload, subject)?.[metric]?.median, resultOf(record, workload, baseline)?.[metric]?.median);
}

export function comparisonAlerts(allRecords, { subject = "telo", baseline = "node" } = {}) {
  if (allRecords.length === 0) return [];
  const newest = allRecords[allRecords.length - 1];
  const model = modelOf(newest);
  const records = allRecords.filter((record) => modelOf(record) === model);
  const alerts = [];
  const judge = (key, title, what) => {
    const series = records
      .map((record) => comparisonValue(key, record, { subject, baseline }))
      .filter((value) => value !== null);
    const verdict = judgeRise(series, (value) => value * RATIO_THRESHOLD);
    if (!verdict?.alerting) return;
    alerts.push({
      key,
      title: `Benchmark regression: ${title}`,
      detail:
        `The ${subject} / ${baseline} ratio of ${what} is ` +
        `${verdict.newest.toFixed(3)}, ${((verdict.newest / verdict.baseline - 1) * 100).toFixed(1)}% above the median of the previous ${WINDOW} runs ` +
        `${onModel(model)} (${verdict.baseline.toFixed(3)}) and above every one of them (threshold ${RATIO_THRESHOLD * 100}%).`,
      record: newest,
      recorded: { model, baseline: verdict.baseline, limit: verdict.limit },
    });
  };
  judge(
    "comparison/rss-idle",
    `${subject}/${baseline} idle resident memory`,
    "the median idle resident memory over the workloads both subjects ran",
  );
  for (const workload of workloadsOf(newest)) {
    judge(
      `comparison/${workload}/rss-after-load`,
      `${workload} ${subject}/${baseline} resident memory after the load`,
      `the resident memory after the load on the \`${workload}\` workload`,
    );
    for (const [name, { title }] of Object.entries(METRICS)) {
      judge(
        `comparison/${workload}/${name}`,
        `${workload} ${subject}/${baseline} ${title}`,
        `the median ${title.toLowerCase()} on the \`${workload}\` workload`,
      );
    }
  }
  return alerts;
}

export const TIMINGS = { run: "runWarmMs", check: "checkWarmMs" };

const warm = (record, field, n) => {
  const value = record?.sizes?.find((s) => s.n === n)?.[field]?.median;
  return positive(value) ? value : null;
};

/** The warm time at N minus the same run's at N = 1. */
export function costValue(run, feature, timing, n) {
  const record = run.records.get(feature);
  const top = warm(record, TIMINGS[timing], n);
  const bottom = warm(record, TIMINGS[timing], 1);
  return top === null || bottom === null ? null : top - bottom;
}

/** The median warm time at N = 1 over the given features; null unless the run measured every one. */
export function startupValue(run, timing, features) {
  const values = features.map((feature) => warm(run.records.get(feature), TIMINGS[timing], 1));
  return values.length === 0 || values.includes(null) ? null : median(values);
}

// An open issue is held to the size it recorded, so a run failing at or below it is above any limit.

/** The cost at the recorded N: Infinity where the feature failed at or below it, null where N was not attempted. */
export function recordedCostValue(run, feature, timing, n) {
  const cost = costValue(run, feature, timing, n);
  if (cost !== null) return cost;
  return run.records.get(feature)?.firstFailure?.n <= n ? Infinity : null;
}

/** The time at N = 1 over the recorded features: null where one has no record, Infinity where one failed there. */
export function recordedStartupValue(run, timing, features) {
  if (!features.every((feature) => run.records.has(feature))) return null;
  if (features.some((feature) => run.records.get(feature).firstFailure?.n <= 1)) return Infinity;
  return startupValue(run, timing, features);
}

/** The first size a feature failed at (Infinity when it completed all); null where it was not measured. */
export function firstFailureValue(run, feature) {
  const record = run.records.get(feature);
  return record ? (record.firstFailure?.n ?? Infinity) : null;
}

const onNewestModel = (runs) => runs.filter((run) => run.model === runs[runs.length - 1].model);

/** A feature's cost above N = 1 in the newest of its runs against the ones before; null when it cannot be judged. */
export function costVerdict(runs, feature, timing) {
  const measured = runs.filter((run) => run.records.has(feature));
  if (measured.length === 0) return null;
  const comparable = onNewestModel(measured);
  if (comparable.length < WINDOW + 1) return null;
  const window = comparable.slice(-(WINDOW + 1));
  const sizes = window.map((run) => new Set((run.records.get(feature).sizes ?? []).map((s) => s.n)));
  const common = [...sizes[0]].filter((n) => sizes.every((set) => set.has(n)));
  const n = Math.max(...common);
  if (!common.includes(1) || n === 1) return null;
  const series = window.map((run) => costValue(run, feature, timing, n));
  if (series.includes(null)) return null;
  const startup = median(window.slice(0, WINDOW).map((run) => warm(run.records.get(feature), TIMINGS[timing], 1)));
  const verdict = judgeRise(series, (baseline) => Math.max(baseline * FEATURE_THRESHOLD, startup * STARTUP_SHARE));
  return { ...verdict, n, model: window[WINDOW].model, record: window[WINDOW].records.get(feature) };
}

function featureAlerts(runs, feature) {
  const alerts = [];
  for (const timing of Object.keys(TIMINGS)) {
    const verdict = costVerdict(runs, feature, timing);
    if (!verdict?.alerting) continue;
    const { n, model, newest, baseline, limit } = verdict;
    alerts.push({
      key: `feature-cost/${feature}/${timing}`,
      title: `Benchmark regression: ${feature} cost above N = 1 in warm telo ${timing}`,
      detail:
        `The cost of \`${feature}\` above N = 1 in warm \`telo ${timing}\` (the time at N = ${n} minus the same run's at N = 1) is ` +
        `${newest.toFixed(1)} ms, ${(newest - baseline).toFixed(1)} ms above the median of the previous ${WINDOW} runs ` +
        `${onModel(model)} (${baseline.toFixed(1)} ms) and above every one of them (allowed rise ${(limit - baseline).toFixed(1)} ms: ` +
        `the larger of ${FEATURE_THRESHOLD * 100}% of that median and ${STARTUP_SHARE * 100}% of the time at N = 1).`,
      record: verdict.record,
      recorded: { model, n, baseline, limit },
    });
  }

  const comparable = onNewestModel(runs.filter((run) => run.records.has(feature)));
  if (comparable.length < WINDOW + 1) return alerts;
  const newest = comparable[comparable.length - 1];
  const earlier = comparable.slice(-(WINDOW + 1), -1).map((run) => firstFailureValue(run, feature));
  const reached = Math.min(...earlier);
  if (firstFailureValue(newest, feature) < reached) {
    const record = newest.records.get(feature);
    const bound = reached === Infinity ? null : reached;
    alerts.push({
      key: `feature-cost/${feature}/limit`,
      title: `Benchmark regression: ${feature} stops at a smaller size`,
      detail:
        `\`${feature}\` first fails at N = ${record.firstFailure.n} (${record.firstFailure.code}), where the previous ${WINDOW} runs ` +
        `${onModel(newest.model)} reached ${bound === null ? "every size" : `at least N = ${bound}`}.`,
      record,
      recorded: { model: newest.model, baseline: bound, limit: bound },
    });
  }
  return alerts;
}

function startupAlerts(runs) {
  const comparable = onNewestModel(runs);
  if (comparable.length < WINDOW + 1) return [];
  const window = comparable.slice(-(WINDOW + 1));
  const newest = window[WINDOW];
  const alerts = [];
  for (const timing of Object.keys(TIMINGS)) {
    const features = [...newest.records.keys()].filter((feature) =>
      window.every((run) => warm(run.records.get(feature), TIMINGS[timing], 1) !== null),
    );
    if (features.length === 0) continue;
    const verdict = judgeRise(
      window.map((run) => startupValue(run, timing, features)),
      (baseline) => baseline * FEATURE_THRESHOLD,
    );
    if (!verdict.alerting) continue;
    alerts.push({
      key: `feature-cost/n1/${timing}`,
      title: `Benchmark regression: warm telo ${timing} time at N = 1`,
      detail:
        `The warm \`telo ${timing}\` time at N = 1 (the median over ${features.length} features) is ${verdict.newest.toFixed(1)} ms, ` +
        `${((verdict.newest / verdict.baseline - 1) * 100).toFixed(1)}% above the median of the previous ${WINDOW} runs ` +
        `${onModel(newest.model)} (${verdict.baseline.toFixed(1)} ms) and above every one of them (threshold ${FEATURE_THRESHOLD * 100}%).`,
      record: newest.record,
      recorded: { model: newest.model, n: 1, features, baseline: verdict.baseline, limit: verdict.limit },
    });
  }
  return alerts;
}

/** The alerts of the newest sweep: the time at N = 1, then each feature it measured. */
export function featureCostAlerts(runs) {
  if (runs.length === 0) return [];
  const newest = runs[runs.length - 1];
  return [...startupAlerts(runs), ...[...newest.records.keys()].flatMap((feature) => featureAlerts(runs, feature))];
}
