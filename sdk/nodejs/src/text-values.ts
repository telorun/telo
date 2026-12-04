/**
 * The values a text is formatted with, built from the sources its slot's
 * `x-telo-text-values-from` names — the runtime half of what `telo check`
 * judges the text against. A source is a scope path (`sample/labels`), read
 * from the bindings in scope at the text, or a relative JSON pointer (`0/data`),
 * read by the caller, which holds the object the text sits in.
 *
 * An object contributes each of its members; any other value one, named by the
 * source's last segment. Sources merge in written order, a later name replacing
 * an earlier one. A source naming nothing contributes nothing. Twin:
 * `sdk/rust/core/src/text_values.rs`.
 */

const RELATIVE_POINTER = /^(0|[1-9][0-9]*)(\/.*)?$/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

/**
 * The values map `sources` build: each scope path read from `bindings`, each
 * relative pointer through `relative`.
 */
export function textValuesFromSources(
  sources: string | readonly string[],
  bindings: Readonly<Record<string, unknown>>,
  relative: (pointer: string) => unknown = () => undefined,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const source of typeof sources === "string" ? [sources] : sources) {
    const segments = source.split("/");
    let value: unknown;
    if (RELATIVE_POINTER.test(source)) value = relative(source);
    else {
      value = bindings;
      for (const segment of segments) value = isPlainObject(value) && Object.hasOwn(value, segment) ? value[segment] : undefined;
    }
    if (value === undefined || value === null) continue;
    if (isPlainObject(value)) Object.assign(values, value);
    else values[segments[segments.length - 1]!] = value;
  }
  return values;
}
