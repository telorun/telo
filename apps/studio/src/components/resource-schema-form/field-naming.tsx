import { appendConcreteKey } from "@telorun/sdk";
import { createContext, useContext } from "react";

/** What names the control a field draws: the id its visible label points at
 *  (`htmlFor`), the name to give it where no label does, and the label's text
 *  for the controls a `<label>` cannot reach. */
interface ControlNaming {
  id?: string;
  name?: string;
  label?: string;
}

const PrefixContext = createContext("field");
const NamingContext = createContext<ControlNaming>({});

/** Carries a form's id prefix — a `useId()` per form, so two forms on a page
 *  never share an id. */
export const FieldIdPrefixProvider = PrefixContext.Provider;

export function useFieldIdPrefix(): string {
  return useContext(PrefixContext);
}

/** The id of the control of the field at `fieldPath` — what its label's
 *  `htmlFor` names. */
export function controlIdOf(prefix: string, fieldPath: string): string {
  return `${prefix}-${fieldPath}`;
}

/** The id of the control of `key` under `parentPath` — the one function a
 *  label's `htmlFor` uses, so it always equals the control's own id, whatever
 *  the key holds (dots, brackets, quotes). */
export function childControlIdOf(prefix: string, parentPath: string, key: string): string {
  return controlIdOf(prefix, appendConcreteKey(parentPath, key));
}

export const ControlNamingProvider = NamingContext.Provider;

/** What a field's primary control spreads onto itself. A control with a visible
 *  label gets its `id`; one with none gets `aria-label`. */
export function useControlAttributes(): { id?: string; "aria-label"?: string } {
  const { id, name } = useContext(NamingContext);
  return { id, "aria-label": name };
}

/** The text to name a control by when it cannot take an `id` (an editor that
 *  owns its own input). */
export function useControlName(): string | undefined {
  const { name, label } = useContext(NamingContext);
  return name ?? label;
}
