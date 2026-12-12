import { useStep } from "../control-size.js";
import { useContext, useMemo, useState, type ReactNode } from "react";
import { ruleStyle, styleAttribute, type StyleRule } from "../bindings.js";
import { clockBindings, outcomeKey, useClockSite } from "../clock-site.js";
import { evaluate, type Binding, type Outcome } from "../delegated.js";
import { ValueError } from "../value-error.js";
import { leadOf, resolveDestination, type DestinationWire } from "../destination.js";
import { useViewer } from "../current-location.js";
import { anyLeadsHere, columnLeads } from "../record-selection.js";
import { useControl } from "../effective-controls.js";
import type { LayoutProps, ListingDrawing } from "../listing.js";
import type { ListedRecord } from "../listing-engine.js";
import { InlineField, OptionText, type InlineSite } from "../inline-field.js";
import type { Field } from "../record-fields.js";
import { Loading, Node, type SpecNode } from "../nodes.js";
import { Press, type PressSpec } from "../press.js";
import { useWindowedBlock } from "../record-window.js";
import { RelatedValue } from "../related-labels.js";
import { RecordLinkContext, RootsContext } from "../renderer-context.js";
import type { Roots } from "../scope.js";
import { useText, type ValueLabel, type WireText } from "../texts.js";
import { Presented } from "../value-cell.js";

/** What a table's row draws from values that read `clock`. */
interface RowReads {
  cells: readonly Binding[];
  styled: boolean;
  pressed: boolean;
  /** Whether a link a cell's own node draws reads it: what marks the row selected. */
  selects: boolean;
}

/** A column spec, tagged on `type`: a value, a component drawn per row, or an inline field over a value. */
interface Column {
  type: "value" | "component" | "field";
  header: WireText;
  value?: Binding;
  sort?: string;
  relation?: string;
  present?: { type?: unknown; format?: unknown };
  labels?: ValueLabel[];
  style?: StyleRule;
  cell?: SpecNode;
  to?: DestinationWire;
  /** Present when the cell is an inline field; the value, labels and relation above draw its read-only text. */
  field?: Field;
}

/** A column's value as text: what a cell draws unless it is an inline field whose condition holds. */
function readOnly(column: Column, outcome: Outcome | undefined, read: unknown, scope: Roots, site: () => InlineSite): ReactNode {
  if (outcome?.kind === "failure") return <ValueError />;
  if (column.field?.options !== undefined) return <OptionText field={column.field} site={site()} />;
  if (column.relation !== undefined) return <RelatedValue relation={column.relation} value={read} />;
  return <Presented value={read} present={column.present} labels={column.labels} to={resolveDestination(column.to, scope, "table column to")} />;
}

/**
 * One record's row, with its inline surface under it when one is open there.
 * The listing's press covers the row's first cell alone, so every other
 * cell's text stays selectable; the row is what it selects.
 */
function TableRow({ record, columns, drawing, span, press, reads }: { record: ListedRecord; columns: Column[]; drawing: ListingDrawing; span: number; press: PressSpec | null; reads: RowReads }) {
  const { row } = record;
  const scope = drawing.scopeOf(row);
  const viewer = useViewer();
  const selectedNow = () => {
    const pressed = press === null ? undefined : resolveDestination(press.to, scope, "'press' to");
    return anyLeadsHere([...(pressed === undefined ? [] : [leadOf(pressed)]), ...columnLeads(columns, scope, "table column to")], viewer);
  };
  const selected = selectedNow();
  // A row is a place: its cells, its style, its press and its mark, over the record.
  useClockSite(reads.cells.length > 0 || reads.styled || reads.pressed || reads.selects, () =>
    [
      outcomeKey(reads.cells, scope),
      reads.styled ? drawing.rowStyle(row) : "",
      reads.pressed && press !== null ? resolveDestination(press.to, scope, "'press' to")?.address : "",
      reads.selects ? selectedNow() : "",
    ].join("\u0001"),
  );
  return (
    <>
      <tr data-telo-part="table-row" data-style={drawing.rowStyle(row)} data-selected={selected ? "true" : undefined}>
        {columns.map((column, index) => {
          const outcome = column.type === "component" || column.value === undefined ? undefined : evaluate(column.value, scope);
          const read = outcome?.kind === "value" ? outcome.value : undefined;
          return (
            <td key={index} data-telo-part="table-cell" data-style={styleAttribute(ruleStyle(column.style, scope))}>
              {index === 0 && press !== null && <Press press={press} roots={scope} />}
              <RecordLinkContext.Provider value={true}>
                {column.type === "component" ? (
                  <RootsContext.Provider value={scope}>
                    <Node node={column.cell as SpecNode} />
                  </RootsContext.Provider>
                ) : column.type === "field" ? (
                  <InlineField field={column.field as Field} site={drawing.inlineSite(record)} fallback={readOnly(column, outcome, read, scope, () => drawing.inlineSite(record))} />
                ) : (
                  readOnly(column, outcome, read, scope, () => drawing.inlineSite(record))
                )}
              </RecordLinkContext.Provider>
            </td>
          );
        })}
        {drawing.hasActions && (
          <td data-telo-part="row-actions" data-display={drawing.actionsArea.display} ref={drawing.actionsArea.ref}>
            {drawing.actions(record)}
          </td>
        )}
      </tr>
      {drawing.detail?.key === record.key && (
        <tr>
          <td data-telo-part="table-detail" colSpan={span} ref={drawing.detail.ref} />
        </tr>
      )}
    </>
  );
}

/**
 * One page of records: drawn while near the viewport, otherwise stood in for
 * at its last height — unless it holds the focus or the open inline surface.
 */
function TableBlock({ records, columns, drawing, span, press, reads }: { records: ListedRecord[]; columns: Column[]; drawing: ListingDrawing; span: number; press: PressSpec | null; reads: RowReads }) {
  const [focused, setFocused] = useState(false);
  const keep = focused || records.some((record) => record.key === drawing.detail?.key);
  const block = useWindowedBlock(drawing.windowed, keep);
  return (
    <tbody
      data-telo-part="table-body"
      ref={block.ref}
      onFocus={() => setFocused(true)}
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget as Element | null) && setFocused(false)}
    >
      {block.drawn ? (
        records.map((record) => <TableRow key={record.key} record={record} columns={columns} drawing={drawing} span={span} press={press} reads={reads} />)
      ) : (
        <tr aria-hidden="true">
          <td colSpan={span} style={{ height: block.height, padding: 0 }} />
        </tr>
      )}
    </tbody>
  );
}

/** A listing's records as a data grid, a column per value; its headers sort. */
export function TableLayout({ spec, node, drawing }: LayoutProps): ReactNode {
  const Icon = useControl("Icon");
  const step = useStep();
  const text = useText();
  const columns = spec.columns as Column[];
  const press = (node.press ?? null) as PressSpec | null;
  const reads = useMemo<RowReads>(
    () => ({
      // A cell drawn by a node of its own is that node's place.
      cells: clockBindings(columns.map(({ cell, header, field, ...own }) => own)),
      styled: clockBindings(node.rowStyle).length > 0,
      pressed: clockBindings(press?.to).length > 0,
      selects: clockBindings(columns.map(({ cell }) => cell)).length > 0,
    }),
    [columns, node.rowStyle, press],
  );
  const span = columns.length + (drawing.hasActions ? 1 : 0);
  const read = drawing.reads[0];
  // A column sorts only where the listing lets the viewer choose its order.
  const sortable = (column: Column) => column.sort !== undefined && drawing.sort.sortable.includes(column.sort);
  const sorted = (column: Column) =>
    column.sort === undefined ? undefined : drawing.sort.value === column.sort ? "asc" : drawing.sort.value === `-${column.sort}` ? "desc" : undefined;
  const blocks = (read ? (drawing.windowed ? read.blocks : [read.records]) : []).filter((block) => block.length > 0);
  return (
    <div data-telo-part="table">
      <div data-telo-part="table-frame" data-embedded={drawing.embedded ? "true" : undefined}>
        <table data-telo-part="table-grid">
          <thead data-telo-part="table-head">
            <tr>
              {columns.map((column, index) => {
                const order = sorted(column);
                return (
                  <th key={index} data-telo-part="table-header-cell" data-sorted={order} aria-sort={order === "asc" ? "ascending" : order === "desc" ? "descending" : undefined}>
                    {!sortable(column) ? (
                      text(column.header)
                    ) : (
                      <button data-telo-part="table-sort" data-size={step} type="button" onClick={() => drawing.sort.sortBy(column.sort as string)}>
                        {text(column.header)}
                        <Icon name={order === "asc" ? "sort-ascending" : order === "desc" ? "sort-descending" : "sortable"} />
                      </button>
                    )}
                  </th>
                );
              })}
              {drawing.hasActions && <th data-telo-part="table-header-cell" />}
            </tr>
          </thead>
          {blocks.map((records, index) => (
            <TableBlock key={index} records={records} columns={columns} drawing={drawing} span={span} press={press} reads={reads} />
          ))}
          {drawing.state === "empty" && (
            <tbody data-telo-part="table-body">
              <tr>
                <td data-telo-part="listing-empty" colSpan={span}>
                  {drawing.empty}
                </td>
              </tr>
            </tbody>
          )}
          {drawing.state === "loading" && (
            <tbody data-telo-part="table-body">
              <tr>
                <td data-telo-part="listing-loading" colSpan={span}>
                  <Loading />
                </td>
              </tr>
            </tbody>
          )}
        </table>
      </div>
    </div>
  );
}
