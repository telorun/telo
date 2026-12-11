import { RuntimeError } from "@telorun/sdk";

export interface Shard {
  index: number;
  total: number;
}

// At most nine digits a part, so every value the pattern admits is an exact number in both halves.
const SHARD_PATTERN = /^([1-9][0-9]{0,8})\/([1-9][0-9]{0,8})$/;

/** Reads `<index>/<total>` (1-based); null or absent means unsharded. */
export function parseShard(suiteName: string, value: string | null | undefined): Shard | undefined {
  if (value === null || value === undefined) return undefined;
  const match = SHARD_PATTERN.exec(String(value));
  if (!match) {
    throw new Error(`Test.Suite.${suiteName}: 'shard' must read '<index>/<total>', got '${String(value)}'.`);
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (index > total) {
    throw new RuntimeError(
      "ERR_TEST_SHARD_INDEX_OUT_OF_RANGE",
      `Test.Suite.${suiteName}: shard index ${index} is greater than total ${total}.`,
    );
  }
  return { index, total };
}

/** The tests of one shard: sorted by label by code unit, test i going to shard (i mod total) + 1. */
export function shardTests(tests: string[], shard: Shard, labelOf: (file: string) => string): string[] {
  const labelled = tests.map((file) => ({ file, label: labelOf(file) }));
  labelled.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  return labelled.filter((_, i) => i % shard.total === shard.index - 1).map((t) => t.file);
}
