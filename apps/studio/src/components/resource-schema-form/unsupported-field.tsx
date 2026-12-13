import { createContext, useContext } from "react";

/** Switches the host's panel to the resource's YAML; absent where there is none. */
export const EditInYamlContext = createContext<(() => void) | null>(null);

/** Stands where a field whose shape the form cannot draw would be, and sends the
 *  author to the YAML, where any value can be written. */
export function UnsupportedField({ label }: { label: string }) {
  const editInYaml = useContext(EditInYamlContext);
  return (
    <div className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-300">
      This field&apos;s shape has no form control.{" "}
      {editInYaml ? (
        <button type="button" className="underline" onClick={editInYaml}>
          Edit {label} in YAML
        </button>
      ) : (
        <>Edit {label} in the YAML.</>
      )}
    </div>
  );
}
