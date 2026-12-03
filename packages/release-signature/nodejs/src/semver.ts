const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function isSemver(text: string): boolean {
  return SEMVER.test(text);
}

/** SemVer 2.0.0 precedence (build metadata ignored): negative, zero or positive as `a` is lower, equal or higher. */
export function compareSemver(a: string, b: string): number {
  const x = SEMVER.exec(a);
  const y = SEMVER.exec(b);
  if (x === null || y === null) throw new TypeError(`Not a SemVer version: ${x === null ? a : b}`);
  for (let i = 1; i <= 3; i++) {
    const [p, q] = [BigInt(x[i]), BigInt(y[i])];
    if (p !== q) return p < q ? -1 : 1;
  }
  const pa = x[4]?.split(".");
  const pb = y[4]?.split(".");
  if (pa === undefined && pb === undefined) return 0;
  if (pa === undefined) return 1;
  if (pb === undefined) return -1;
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const numA = /^\d+$/.test(pa[i]);
    const numB = /^\d+$/.test(pb[i]);
    if (numA && numB) {
      const [p, q] = [BigInt(pa[i]), BigInt(pb[i])];
      if (p !== q) return p < q ? -1 : 1;
    } else if (numA !== numB) {
      return numA ? -1 : 1;
    } else if (pa[i] !== pb[i]) {
      return pa[i] < pb[i] ? -1 : 1;
    }
  }
  return pa.length === pb.length ? 0 : pa.length < pb.length ? -1 : 1;
}
