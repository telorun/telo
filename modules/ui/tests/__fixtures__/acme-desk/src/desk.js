/** A document's editor: shows the address it reads and saves. */
export function Editor(props) {
  return props.url ?? "nothing to edit";
}

/** A task's priority and status. */
export function Meter(props) {
  return `${props.priority ?? "-"} ${props.status ?? "-"} ${props.project ?? ""}`;
}
