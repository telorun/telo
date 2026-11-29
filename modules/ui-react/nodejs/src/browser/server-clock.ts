import { setClockSource } from "./ambient-roots.js";

/** One answer's `telo-clock-now` header against the page's own clock: when the request left and the answer arrived (device milliseconds), and the header's instant. */
export interface OffsetSample {
  sent: number;
  received: number;
  now: number;
}

/** The server's clock against the page's, from one sample: its estimate and how far it may be wrong. */
export interface OffsetEstimate {
  /** Milliseconds the server's clock is ahead of the page's. */
  offset: number;
  uncertainty: number;
}

/** The estimate a sample gives: the header was read as the server sent the reply, somewhere in the round trip, and has millisecond resolution. */
export function estimateOffset(sample: OffsetSample): OffsetEstimate {
  return { offset: sample.now - (sample.sent + sample.received) / 2, uncertainty: (sample.received - sample.sent) / 2 + 1 };
}

const trip = (sample: OffsetSample) => sample.received - sample.sent;

/** The sample kept after `sample` arrives: the smallest round trip, unless the new estimate's interval is disjoint from the kept one's — then the clock moved, and the new sample replaces it whatever its round trip. */
export function keepSample(kept: OffsetSample | undefined, sample: OffsetSample): OffsetSample {
  if (kept === undefined) return sample;
  const [held, fresh] = [estimateOffset(kept), estimateOffset(sample)];
  const disjoint = Math.abs(held.offset - fresh.offset) > held.uncertainty + fresh.uncertainty;
  return disjoint || trip(sample) < trip(kept) ? sample : kept;
}

/** The offset a sample applies: only when it exceeds its own uncertainty. */
export function appliedOffset(sample: OffsetSample | undefined): number {
  if (sample === undefined) return 0;
  const { offset, uncertainty } = estimateOffset(sample);
  return Math.abs(offset) > uncertainty ? offset : 0;
}

/** The instant a `telo-clock-now` header holds: RFC 3339, milliseconds, `Z`; undefined for anything else. */
export function clockHeaderInstant(header: string | null): number | undefined {
  if (header === null || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(header)) return undefined;
  const instant = Date.parse(header);
  return Number.isNaN(instant) ? undefined : instant;
}

let kept: OffsetSample | undefined;

/**
 * Takes the `telo-clock-now` header of a document the page fetched, and moves
 * the page's clock to the server's when the estimate from the sample kept
 * allows. An answer with no readable header leaves the clock alone.
 */
export function observeServerClock(sent: number, received: number, header: string | null): void {
  const now = clockHeaderInstant(header);
  if (now === undefined) return;
  kept = keepSample(kept, { sent, received, now });
  const offset = appliedOffset(kept);
  setClockSource(() => Date.now() + offset);
}

/** Forgets every sample and reads the device's clock again. */
export function forgetServerClock(): void {
  kept = undefined;
  setClockSource(() => Date.now());
}
