/** The radius of a dot whose area stands for a value. */

import { scaleMismatch } from "./chart-failure.js";
import { endsInOrder, type DeclaredScale } from "./declared-scale.js";
import { shareOf } from "./value-share.js";

/** The radius of a dot no `size` channel measures. */
export const DOT_RADIUS = 3.5;
const SMALLEST = 1.5;
const LARGEST = 18;

export class SizeScale {
  private low = 0;
  private high = Number.NEGATIVE_INFINITY;
  private readonly pinned: { readonly min: number | undefined; readonly max: number | undefined };

  constructor(readonly declared: DeclaredScale | undefined) {
    const end = (value: unknown): number | undefined => (value === undefined ? undefined : this.read(value));
    this.pinned = endsInOrder(end(declared?.domain?.min), end(declared?.domain?.max));
    if (this.logarithmic) this.low = Number.POSITIVE_INFINITY;
  }

  private get logarithmic(): boolean {
    return this.declared?.name === "logarithmic";
  }

  private read(value: unknown): number {
    const name = this.declared?.name ?? "linear";
    const number = typeof value === "bigint" ? Number(value) : value;
    if ((name !== "linear" && name !== "logarithmic") || typeof number !== "number" || !Number.isFinite(number) || (this.logarithmic && number <= 0)) {
      throw scaleMismatch("size", value, name);
    }
    return number;
  }

  include(value: unknown): void {
    if (value === null || value === undefined) return;
    const at = this.read(value);
    this.low = Math.min(this.low, at);
    this.high = Math.max(this.high, at);
  }

  radius(value: unknown): number {
    const at = this.read(value);
    const low = this.pinned.min ?? this.low;
    const high = this.pinned.max ?? this.high;
    // A size alone is the largest, but for one below the first there is.
    const share = !(high > low) ? (at < low ? 0 : 1) : this.logarithmic ? Math.log(at / low) / Math.log(high / low) : shareOf(at, low, high);
    return Math.max(SMALLEST, Math.sqrt(Math.max(0, Math.min(1, share))) * LARGEST);
  }
}
