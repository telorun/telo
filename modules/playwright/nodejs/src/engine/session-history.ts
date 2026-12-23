import type { OpenRecord, OutcomeRecord, SessionRecord, StepRecord } from "./session-record.js";

/** A step to re-perform. */
export interface RecordedStep {
  /** The id of its journal entry. */
  id: number;
  record: StepRecord;
  /** It may fail again: it failed when it was performed, or nothing says how it ended. */
  mayFail: boolean;
  /** No outcome was recorded and nothing follows it: the process ended while it acted,
   *  or before it recorded that it had succeeded. */
  interrupted: boolean;
}

/** What a session's journal key says was done. */
export interface SessionHistory {
  open: OpenRecord;
  steps: RecordedStep[];
  uploadBytes: number;
  lastId: number;
}

/** Bytes of the files a step carries. */
export function uploadBytesOf(inputs: Record<string, unknown>): number {
  const files = inputs.files as Array<{ content: Uint8Array }> | undefined;
  return (files ?? []).reduce((total, file) => total + file.content.length, 0);
}

/** Undefined when the key holds no open record: its opener never got that far. */
export function readHistory(entries: Array<{ id: number; record: SessionRecord }>): SessionHistory | undefined {
  const open = entries.find(({ record }) => record.type === "open")?.record as OpenRecord | undefined;
  if (!open) return undefined;
  const lastId = entries[entries.length - 1]!.id;
  const outcomes = new Map<number, OutcomeRecord["outcome"]>();
  for (const { record } of entries) if (record.type === "outcome") outcomes.set(record.step, record.outcome);
  const steps: RecordedStep[] = [];
  let uploadBytes = 0;
  for (const { id, record } of entries) {
    if (record.type !== "step" || outcomes.get(id) === "withdrawn") continue;
    const failed = outcomes.get(id) === "failed";
    // Any record after a step, its own outcome included, says how it ended.
    const interrupted = id === lastId;
    steps.push({ id, record, mayFail: failed || interrupted, interrupted });
    uploadBytes += uploadBytesOf(record.inputs);
  }
  return { open, steps, uploadBytes, lastId };
}
