import { labelsMatch } from "./label-matcher.js";
import type { Matcher, StoredAlert, StoredSilence } from "./store-contract.js";

export interface InhibitRule {
  sourceMatchers: Matcher[];
  targetMatchers: Matcher[];
  equal: string[];
}

export interface Suppression {
  silencedBy: string[];
  /** Ids of the firing alerts inhibiting it. */
  inhibitedBy: string[];
}

export function silenceActive(silence: StoredSilence, now: number): boolean {
  return silence.startsAt <= now && now < silence.endsAt;
}

/**
 * What mutes each alert at `now`: every active silence whose matchers all hold for
 * its labels, and every firing alert that matches an inhibit rule's source matchers
 * while the alert matches its target matchers, the two agreeing on every `equal`
 * label (absent on both counts as equal). An alert never inhibits itself.
 */
export function suppressionOf(
  alerts: readonly StoredAlert[],
  firing: readonly StoredAlert[],
  silences: readonly StoredSilence[],
  rules: readonly InhibitRule[],
  now: number,
): Map<string, Suppression> {
  const active = silences.filter((s) => silenceActive(s, now));
  const out = new Map<string, Suppression>();
  for (const alert of alerts) {
    const silencedBy = active.filter((s) => labelsMatch(s.matchers, alert.labels)).map((s) => s.id);
    const inhibitedBy = new Set<string>();
    for (const rule of rules) {
      if (!labelsMatch(rule.targetMatchers, alert.labels)) continue;
      for (const source of firing) {
        if (source.fingerprint === alert.fingerprint || !labelsMatch(rule.sourceMatchers, source.labels)) continue;
        if (rule.equal.every((label) => (source.labels[label] ?? "") === (alert.labels[label] ?? ""))) inhibitedBy.add(source.id);
      }
    }
    out.set(alert.fingerprint, { silencedBy, inhibitedBy: [...inhibitedBy] });
  }
  return out;
}
