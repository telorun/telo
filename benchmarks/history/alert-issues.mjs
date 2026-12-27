// What to do to the benchmark-regression issues: open or comment for a rise, close on recovery.
// Pure: it reads the open issues and the history, and answers actions.

import {
  comparisonAlerts,
  comparisonValue,
  costVerdict,
  featureCostAlerts,
  firstFailureValue,
  median,
  modelOf,
  onModel,
  recordedCostValue,
  recordedStartupValue,
  TIMINGS,
} from "./alert-figures.mjs";

export const LABEL = "benchmark-regression";
/** Runs since an issue opened that recovery is judged over. */
export const RECOVERY_RUNS = 3;
/** Newest runs after which a figure none of them gives is no longer judgeable; a shorter history closes nothing so. */
export const UNMEASURED_RUNS = 30;

const keyMarker = (key) => `<!-- ${LABEL}: ${key} -->`;
const baselineMarker = (recorded) => `<!-- ${LABEL}-baseline: ${JSON.stringify(recorded)} -->`;
// A baseline and its recovery belong to one CPU model, so an issue covers one figure on one model.
const covered = (key, model) => JSON.stringify([key, model]);
const KEY = new RegExp(`<!-- ${LABEL}: (\\S+) -->`);
const BASELINE = new RegExp(`<!-- ${LABEL}-baseline: (.*?) -->`);

const provenance = ({ commit, teloVersion, host }) =>
  [commit && `commit ${commit}`, teloVersion && `telo ${teloVersion}`, host?.model && `host ${host.model}`]
    .filter(Boolean)
    .join(", ");

const newestRun = (record) => {
  const where = provenance(record);
  return where ? `Newest run: ${where}.` : "";
};

const bodyOf = (alert, markers) => [alert.detail, newestRun(alert.record), markers].filter(Boolean).join("\n\n");

const unjudgeableAfter = (what) => `Closed as no longer judgeable: none of the newest ${UNMEASURED_RUNS} runs ${what}.`;
const UNMEASURED = unjudgeableAfter("measures this figure");

/** How a key reads the history: its runs, its value in one of them, how to print one, and why none gives it. */
function figureOf(key, recorded, { comparison, sweeps, subject, baseline }) {
  if (key.startsWith("comparison/")) {
    return {
      runs: comparison,
      value: (run) => comparisonValue(key, run.record, { subject, baseline }),
      format: (value) => value.toFixed(3),
      recordOf: (run) => run.record,
      unmeasured: UNMEASURED,
    };
  }
  const [root, feature, name] = key.split("/");
  const known = root === "feature-cost" && (name in TIMINGS || (name === "limit" && feature !== "n1"));
  if (!known) throw new Error(`unknown benchmark figure "${key}"`);
  const milliseconds = (value) => `${value.toFixed(1)} ms`;
  if (feature === "n1") {
    return {
      runs: sweeps,
      value: (run) => recordedStartupValue(run, name, recorded.features),
      format: milliseconds,
      recordOf: (run) => run.record,
      unmeasured: unjudgeableAfter("measured or failed at N = 1 for every feature this figure covers"),
    };
  }
  const recordOf = (run) => run.records.get(feature);
  if (name === "limit") {
    return {
      runs: sweeps,
      value: (run) => firstFailureValue(run, feature),
      format: (value) => (value === null || value === Infinity ? "none (every size completed)" : `N = ${value}`),
      recordOf,
      higherIsBetter: true,
      unmeasured: UNMEASURED,
    };
  }
  return {
    runs: sweeps,
    value: (run) => recordedCostValue(run, feature, name, recorded.n),
    format: milliseconds,
    recordOf,
    unmeasured: unjudgeableAfter(`measured \`${feature}\` at N = ${recorded.n} or failed at or below that size`),
  };
}

function instant(text, what) {
  const value = Date.parse(text);
  if (Number.isNaN(value)) throw new Error(`${what} is not an instant: ${JSON.stringify(text)}`);
  return value;
}

/** A record without `measuredAt` predates every issue. */
const measuredAfter = ({ record }, opened) =>
  record.measuredAt !== undefined && instant(record.measuredAt, "a record's measuredAt") > opened;

/** The comment that closes an issue whose figure recovered or can no longer be judged, else null. */
function closingComment(key, recorded, createdAt, history) {
  const { runs, value, format, recordOf, higherIsBetter, unmeasured } = figureOf(key, recorded, history);
  if (runs.length === 0) throw new Error(`there is no history for the open issue's figure "${key}"`);
  if (runs.length >= UNMEASURED_RUNS && runs.slice(-UNMEASURED_RUNS).every((run) => value(run) === null)) {
    return unmeasured;
  }
  const opened = instant(createdAt, "an open issue's created_at");
  const since = runs
    .filter((run) => run.model === recorded.model && measuredAfter(run, opened))
    .map((run) => ({ run, value: value(run) }))
    .filter((point) => point.value !== null);
  if (since.length < RECOVERY_RUNS) return null;
  const last = since.slice(-RECOVERY_RUNS);
  const middle = median(last.map((point) => point.value));
  // A limit of null is "every size completed", which JSON cannot hold as a number.
  const limit = higherIsBetter ? (recorded.limit ?? Infinity) : recorded.limit;
  if (higherIsBetter ? middle < limit : middle > limit) return null;
  const what = higherIsBetter ? "median first failing size" : "median";
  return (
    `Recovered: the ${what} of the last ${RECOVERY_RUNS} runs ${onModel(recorded.model)} is ${format(middle)}, ` +
    `at or ${higherIsBetter ? "above" : "below"} the limit ${format(limit)} (baseline ${format(recorded.baseline ?? Infinity)}). ` +
    newestRun(recordOf(last[last.length - 1].run))
  ).trim();
}

/** What an issue without a recorded baseline says of the run it opened on. */
function openingRun(body) {
  const line = /^Newest run: (.*)\.\s*$/m.exec(body)?.[1];
  const commit = line && /(?:^|, )commit ([^,]+)/.exec(line)?.[1];
  if (!commit) return null;
  return {
    commit,
    teloVersion: /(?:^|, )telo ([^,]+)/.exec(line)?.[1],
    model: /(?:^|, )host (.*)$/.exec(line)?.[1] ?? null,
  };
}

/** Judges an issue with no recorded baseline as of its opening run: the baseline, or why to close it. */
function judgeLegacy(key, body, history) {
  const opening = openingRun(body);
  const isComparison = key.startsWith("comparison/");
  const [, feature, name] = key.split("/");
  const perFeature = !isComparison && feature !== "n1";
  const runs = isComparison ? history.comparison : history.sweeps;
  const matches = (run) => {
    const record = perFeature ? run.records.get(feature) : run.record;
    return (
      record !== undefined &&
      record.commit === opening.commit &&
      (opening.teloVersion === undefined || record.teloVersion === opening.teloVersion) &&
      modelOf(record) === opening.model
    );
  };
  // Runs of an unchanged commit are indistinguishable in the body, so each could be the opening one.
  const histories = opening ? runs.flatMap((run, index) => (matches(run) ? [runs.slice(0, index + 1)] : [])) : [];
  if (histories.length === 0) {
    return { close: "Closed as unjudgeable: the run this issue opened on is not in the history." };
  }
  for (const upTo of histories) {
    const alerts = isComparison
      ? comparisonAlerts(upTo.map((run) => run.record), history)
      : featureCostAlerts(upTo);
    const alert = alerts.find((a) => a.key === key);
    if (alert) return { recorded: alert.recorded };
  }
  if (perFeature && name in TIMINGS && histories.some((upTo) => costVerdict(upTo, feature, name) !== null)) {
    return {
      close:
        "Closed: this was the time at N = 1, which is now watched by feature-cost/n1/run and feature-cost/n1/check. " +
        "This feature's cost above N = 1 had not risen on the run this issue opened on.",
    };
  }
  return { close: `Closed as unjudgeable: the history up to commit ${opening.commit} gives no baseline for this figure.` };
}

/**
 * The actions for this history and these open issues. An alert and an issue match on the key and
 * the CPU model. An issue's recorded baseline is never replaced, and an issue whose figure rises in
 * the newest run on its model is not closed by it.
 */
export function planActions({ openIssues, alerts, history }) {
  const actions = [];
  const stillOpen = new Map();
  const rising = new Set(alerts.map((alert) => covered(alert.key, alert.recorded.model)));
  for (const issue of [...openIssues].sort((a, b) => a.number - b.number)) {
    const key = KEY.exec(issue.body)?.[1];
    if (!key) continue;
    const { number } = issue;
    const marked = BASELINE.exec(issue.body)?.[1];
    let recorded;
    if (marked) {
      recorded = JSON.parse(marked);
    } else {
      const legacy = judgeLegacy(key, issue.body, history);
      if (legacy.close) {
        actions.push({ type: "close", key, number, comment: legacy.close });
        continue;
      }
      recorded = legacy.recorded;
      actions.push({ type: "mark", key, number, body: `${issue.body.trimEnd()}\n${baselineMarker(recorded)}` });
    }
    const issueCovers = covered(key, recorded.model);
    const comment = rising.has(issueCovers) ? null : closingComment(key, recorded, issue.created_at, history);
    if (comment) actions.push({ type: "close", key, number, comment });
    else if (!stillOpen.has(issueCovers)) stillOpen.set(issueCovers, number);
  }
  for (const alert of alerts) {
    const { key, title } = alert;
    const { model } = alert.recorded;
    const number = stillOpen.get(covered(key, model));
    if (number === undefined) {
      const body = bodyOf(alert, `${keyMarker(key)}\n${baselineMarker(alert.recorded)}`);
      actions.push({ type: "open", key, title: `${title} ${onModel(model)}`, body });
    } else {
      actions.push({ type: "comment", key, number, body: bodyOf(alert, keyMarker(key)) });
    }
  }
  return actions;
}
