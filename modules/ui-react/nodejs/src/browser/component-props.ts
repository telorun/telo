import { addressReads, isAddressWire, resolveRequest, type AddressWire } from "./address-wire.js";
import { evaluate, readsRoot, type Binding } from "./delegated.js";
import type { Roots } from "./scope.js";

/** A component's properties as the page document carries them: each a value, or an address where its export declares one. */
export type ComponentProps = Readonly<Record<string, Binding | AddressWire>>;

/** Whether a property is read over the record it is drawn for. */
const readsRow = (prop: Binding | AddressWire): boolean => (isAddressWire(prop) ? addressReads(prop, "row") : readsRoot(prop, "row"));

/** A layout component's properties apart: those read once, and those read over each record. */
export function propsByReading(props: ComponentProps): { once: ComponentProps; perRecord: ComponentProps } {
  const entries = Object.entries(props);
  return { once: Object.fromEntries(entries.filter(([, prop]) => !readsRow(prop))), perRecord: Object.fromEntries(entries.filter(([, prop]) => readsRow(prop))) };
}

/** What a component is given: its properties by name, and whether the expression of one failed. */
export interface DeliveredProps {
  props: Record<string, unknown>;
  failed: boolean;
}

/**
 * The properties a component receives over the roots in scope, the one reading
 * a placed component and a layout component share: a value as it evaluates, and
 * an address as the app-relative text it resolves to, percent-encoded. One that
 * holds nothing, fails or does not resolve is left out; an address that does
 * not resolve is reported in the console, naming the component, and is no failure.
 */
export function deliveredProps(props: ComponentProps, roots: Roots, component: string): DeliveredProps {
  const delivered: DeliveredProps = { props: {}, failed: false };
  for (const [name, prop] of Object.entries(props)) {
    if (isAddressWire(prop)) {
      const resolved = resolveRequest(prop, roots, `prop '${name}' of component '${component}'`);
      if (resolved.ok) delivered.props[name] = resolved.address;
      continue;
    }
    const outcome = evaluate(prop, roots);
    if (outcome.kind === "failure") delivered.failed = true;
    else if (outcome.kind === "value") delivered.props[name] = outcome.value;
  }
  return delivered;
}
