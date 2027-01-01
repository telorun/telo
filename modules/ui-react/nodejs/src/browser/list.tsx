import { useContext, useEffect, useMemo } from "react";
import { ruleStyle, styleAttribute, type Style, type StyleRule } from "./bindings.js";
import { clockBindings, useClockOutcomes } from "./clock-site.js";
import { evaluate, holds, reportUnusable, type Binding } from "./delegated.js";
import { useOutcomeKey } from "./outcome-key.js";
import { extendRoots, type Roots } from "./scope.js";
import { useTextNode, ValueError } from "./value-error.js";
import type { JsonSchema } from "./validation.js";
import { useViewer } from "./current-location.js";
import { anyLeadsHere, drawnLeads } from "./record-selection.js";
import type { MutationCallSpec } from "./mutation-call.js";
import { Node, type SpecNode } from "./nodes.js";
import { RelatedContext } from "./related-labels.js";
import { RecordLinkContext, RootsContext } from "./renderer-context.js";
import { useMutationCalls, type MutationCalls } from "./mutation-calls.js";
import { useRowActionsDisplay, type ActionsSetting } from "./row-actions-display.js";
import { useSay, type WireText } from "./texts.js";

/** A column of a list: its header, and the node each of its cells draws over the row. */
export interface ListColumn {
  header: WireText;
  content: SpecNode;
  visible?: Binding;
  style?: StyleRule;
}

/**
 * The rows of a list one answer holds, drawn as a table's grid is, each
 * column's cells drawing its node. A column whose condition does not hold over
 * the roots in scope is left out; a cell reads its row as `row`. `rowStyle` styles each row and a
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
  embedded = false,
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
  /** Whether the list stands directly in a frame, and draws none of its own. */
  embedded?: boolean;
}) {
  const roots = useContext(RootsContext);
  const text = useTextNode();
  const say = useSay();
  // The frame draws the rows, the headers and which columns are shown; each row draws its own cells.
  const frameReads = useMemo(() => clockBindings([rows, columns.map((column) => [column.visible, column.header])]), [rows, columns]);
  // A cell's node is a place of its own; the row reads where it leads, for whether it is selected.
  const cellReads = useMemo(() => clockBindings([rowStyle, columns.map(({ style, content }) => [style, content.to])]), [rowStyle, columns]);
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
      <div data-telo-part="table-frame" data-embedded={embedded ? "true" : undefined}>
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
 * One row of a list, a place of its own: its style and its cells'
 * styles are evaluated here, over the row, so a tick that changes one row's
 * outcomes redraws that row alone.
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
  const scope = extendRoots(roots, { row }, { row: rowSchema });
  useClockOutcomes(reads, scope);
  return (
    <tr
      data-telo-part="table-row"
      data-style={styleAttribute(ruleStyle(rowStyle, scope))}
      data-selected={anyLeadsHere(shown.flatMap((column) => drawnLeads(column.content, scope, {})), viewer) ? "true" : undefined}
    >
      {/* A listing's relations label its own records, never the rows of a list beneath it. */}
      <RelatedContext.Provider value={undefined}>
        <RootsContext.Provider value={scope}>
          <RecordLinkContext.Provider value="values">
            {shown.map((column, cell) => (
              <td key={cell} data-telo-part="table-cell" data-style={styleAttribute(ruleStyle(column.style, scope))}>
                <Node node={column.content} />
              </td>
            ))}
          </RecordLinkContext.Provider>
        </RootsContext.Provider>
      </RelatedContext.Provider>
      {actions && (
        <td data-telo-part="row-actions" data-display={actions.display.display} ref={actions.display.area}>
          {actions.display.display === "menu" ? actions.calls.menuCell(row as Record<string, unknown>, String(index)) : actions.calls.cell(row as Record<string, unknown>, String(index))}
        </td>
      )}
    </tr>
  );
}
