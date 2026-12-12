import { useContext, useEffect, useMemo } from "react";
import { ruleStyle, styleAttribute, type Style, type StyleRule } from "./bindings.js";
import { clockBindings, useClockOutcomes } from "./clock-site.js";
import { evaluate, holds, reportUnusable, type Binding } from "./delegated.js";
import { useOutcomeKey } from "./outcome-key.js";
import { extendRoots, type Roots } from "./scope.js";
import { useTextNode, ValueError } from "./value-error.js";
import type { JsonSchema } from "./validation.js";
import { resolveDestination, type DestinationWire } from "./destination.js";
import { useViewer } from "./current-location.js";
import { anyLeadsHere, columnLeads } from "./record-selection.js";
import type { MutationCallSpec } from "./mutation-call.js";
import { RecordLinkContext, RootsContext } from "./renderer-context.js";
import { useMutationCalls, type MutationCalls } from "./mutation-calls.js";
import { useRowActionsDisplay, type ActionsSetting } from "./row-actions-display.js";
import { useSay, useText, type ValueLabel, type WireText } from "./texts.js";
import { TimeValue } from "./time-value.js";
import { usePresentValue, type Presentation } from "./presented-text.js";
import { Presented, ValueLink } from "./value-cell.js";

/** A column of a list: a value, presented as its schema says, or a date or a date-time drawn as a `time` node draws one. */
export interface ListColumn {
  type?: "time";
  header: WireText;
  value: Binding;
  present?: Presentation;
  labels?: ValueLabel[];
  visible?: Binding;
  to?: DestinationWire;
  /** A time column's: relative to now, or absolute. */
  relative?: boolean;
  /** A time column's own zone; the delivered one when absent. */
  timeZone?: Binding;
  style?: StyleRule;
}

/**
 * The rows of a list one answer holds, drawn as a table's grid is, a column per
 * value. A column whose condition does not hold over the roots in scope is
 * left out; a cell reads its row as `row`. `rowStyle` styles each row and a
 * column's `style` each of its cells, both over `row`. Each row offers the list's row
 * actions over `row` and the roots in scope; their answers last as long as the
 * rows they were pressed on.
 */
export function ListView({
  heading,
  rows,
  row: rowSchema,
  columns,
  rowActions = [],
  rowActionsDisplay,
  rowStyle,
  style,
  fill = false,
}: {
  heading?: string;
  rows: Binding;
  /** The schema of one row, where the model it comes from is known. */
  row?: JsonSchema;
  columns: ListColumn[];
  rowStyle?: StyleRule;
  rowActions?: MutationCallSpec[];
  rowActionsDisplay: ActionsSetting;
  style?: Style;
  /** Whether the list is a node filling the room it is in. */
  fill?: boolean;
}) {
  const roots = useContext(RootsContext);
  const text = useTextNode();
  const say = useSay();
  // The frame draws the rows, the headers and which columns are shown; each row draws its own cells.
  const frameReads = useMemo(() => clockBindings([rows, columns.map((column) => [column.visible, column.header])]), [rows, columns]);
  const cellReads = useMemo(() => clockBindings([rowStyle, columns.map(({ visible, header, ...cell }) => cell)]), [rowStyle, columns]);
  useClockOutcomes(frameReads, roots);
  const read = evaluate(rows, roots);
  const rowsKey = useOutcomeKey(read);
  const rowsUsable = read.kind !== "value" || Array.isArray(read.value);
  if (read.kind === "value" && !rowsUsable) reportUnusable(rows, roots, "the rows are not a list");
  const items: unknown[] = read.kind === "value" && Array.isArray(read.value) ? read.value : [];
  const shown = columns.filter((column) => holds(column.visible, roots));
  const actions = useMutationCalls(rowActions, roots, () => {}, undefined, rowSchema);
  const offered = rowActions.length > 0;
  const shownActions = useRowActionsDisplay(rowActionsDisplay, `${items.length}|${rowActions.length}`);
  // The answers last as long as the rows' outcome is the same.
  useEffect(() => actions.clear(), [rowsKey]);
  if (read.kind === "failure" || !rowsUsable) return <ValueError />;
  return (
    <div data-telo-part="list" data-fill={fill ? "true" : undefined} data-style={styleAttribute(style)} ref={shownActions.container}>
      {heading !== undefined && <h3 data-telo-part="list-heading">{heading}</h3>}
      <div data-telo-part="table-frame">
        <table data-telo-part="table-grid">
          <thead data-telo-part="table-head">
            <tr>
              {shown.map((column, index) => (
                <th key={index} data-telo-part="table-header-cell">
                  {text(column.header)}
                </th>
              ))}
              {offered && <th data-telo-part="table-header-cell" />}
            </tr>
          </thead>
          <tbody data-telo-part="table-body">
            {items.map((row, index) => (
              <ListRow
                key={index}
                row={row}
                index={index}
                roots={roots}
                rowSchema={rowSchema}
                rowStyle={rowStyle}
                shown={shown}
                reads={cellReads}
                actions={offered ? { calls: actions, display: shownActions } : undefined}
              />
            ))}
            {items.length === 0 && (
              <tr>
                <td data-telo-part="list-empty" colSpan={Math.max(shown.length + (offered ? 1 : 0), 1)}>
                  {say("noRows")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {actions.dialog}
    </div>
  );
}

/**
 * One row of a list, a place of its own: its cells and its style are
 * evaluated here, over the row, so a tick that changes one row's outcomes
 * redraws that row alone.
 */
function ListRow({
  row,
  index,
  roots,
  rowSchema,
  rowStyle,
  shown,
  reads,
  actions,
}: {
  row: unknown;
  index: number;
  roots: Roots;
  rowSchema: JsonSchema | undefined;
  rowStyle: StyleRule | undefined;
  shown: ListColumn[];
  reads: readonly Binding[];
  actions?: { calls: MutationCalls; display: ReturnType<typeof useRowActionsDisplay> };
}) {
  const viewer = useViewer();
  const presentValue = usePresentValue();
  const scope = extendRoots(roots, { row }, { row: rowSchema });
  useClockOutcomes(reads, scope);
  return (
    <tr
      data-telo-part="table-row"
      data-style={styleAttribute(ruleStyle(rowStyle, scope))}
      data-selected={anyLeadsHere(columnLeads(shown, scope, "'list' column to"), viewer) ? "true" : undefined}
    >
      {shown.map((column, cell) => {
        const value = evaluate(column.value, scope);
        const read = value.kind === "value" ? value.value : undefined;
        const to = resolveDestination(column.to, scope, "'list' column to");
        const zone = column.timeZone === undefined ? undefined : evaluate(column.timeZone, scope);
        return (
          <td key={cell} data-telo-part="table-cell" data-style={styleAttribute(ruleStyle(column.style, scope))}>
            <RecordLinkContext.Provider value={true}>
              {value.kind === "failure" || zone?.kind === "failure" ? (
                <ValueError />
              ) : column.type === "time" ? (
                <ValueLink to={to} naming={presentValue(read, column.present)}>
                  <TimeValue value={read} relative={column.relative === true} timeZone={zone?.kind === "value" && typeof zone.value === "string" ? zone.value : undefined} />
                </ValueLink>
              ) : (
                <Presented value={read} present={column.present} labels={column.labels} to={to} />
              )}
            </RecordLinkContext.Provider>
          </td>
        );
      })}
      {actions && (
        <td data-telo-part="row-actions" data-display={actions.display.display} ref={actions.display.area}>
          {actions.display.display === "menu" ? actions.calls.menuCell(row as Record<string, unknown>, String(index)) : actions.calls.cell(row as Record<string, unknown>, String(index))}
        </td>
      )}
    </tr>
  );
}
