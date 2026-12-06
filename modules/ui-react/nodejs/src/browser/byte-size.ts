/** A size in bytes as a person reads it, in the page's language. */
export function sizeText(bytes: number, lang: string): string {
  const units = [
    ["gigabyte", 1024 ** 3],
    ["megabyte", 1024 ** 2],
    ["kilobyte", 1024],
  ] as const;
  const [unit, size] = units.find(([, each]) => bytes >= each) ?? (["byte", 1] as const);
  const format = (language: string) =>
    new Intl.NumberFormat(language, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 1 }).format(bytes / size);
  try {
    return format(lang);
  } catch {
    // A tag the platform does not know (`und`).
    return format("en");
  }
}
