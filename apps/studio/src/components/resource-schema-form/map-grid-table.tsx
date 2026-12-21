import { ChevronDown, ChevronRight, Trash2, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { isTagChip, type GridColumn } from "./map-grid";
import { tagOf, tagSourceOf } from "./value-tag";

export interface GridRow {
  id: string;
  key: string;
}

interface MapGridTableProps<R extends GridRow> {
  columns: GridColumn[];
  rows: R[];
  /** The entry's key box. */
  renderKey: (row: R) => ReactNode;
  /** What is said under the whole row: the key's error, and every diagnostic of
   *  the entry that neither a cell nor the open details draws. */
  renderNotes: (row: R, open: boolean) => ReactNode;
  /** An entry written whole as a tag has no members to draw: its one control,
   *  in place of the cells. Null for an ordinary entry. */
  renderWhole: (row: R) => ReactNode | null;
  /** One member as a compact control, without its value-tag picker. */
  renderCell: (row: R, column: GridColumn) => ReactNode;
  /** What the cells do not hold: the pickers and the other members. */
  renderDetails: (row: R) => ReactNode;
  /** What the entry holds under `column`, to show a written tag as a chip. */
  valueOf: (row: R, column: GridColumn) => unknown;
  /** Whether the entry has anything to show beyond its cells. */
  hasDetails: (row: R) => boolean;
  /** Whether the details open on their own, for a message the user must see. */
  detailsOpenByDefault: (row: R) => boolean;
  /** Unsets an optional member. */
  onClear: (row: R, column: GridColumn) => void;
  onRemove: (row: R) => void;
  onBlur: () => void;
}

/**
 * A map of records as a table: a header, then one row per entry, each member a
 * cell. The details under the row hold what the cells do not: the entry's other
 * members, and the value-tag pickers.
 */
export function MapGridTable<R extends GridRow>({
  columns,
  rows,
  renderKey,
  renderNotes,
  renderWhole,
  renderCell,
  renderDetails,
  hasDetails,
  valueOf,
  detailsOpenByDefault,
  onClear,
  onRemove,
  onBlur,
}: MapGridTableProps<R>) {
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  // A leading track for the toggle, as in every collapsible here, and a trailing one for remove.
  const template = `auto minmax(4rem,1fr) repeat(${columns.length}, auto) auto`;
  const headerClass = "self-end px-0.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400";
  // A row its diagnostic opens stays open once that clears: the field being fixed is inside.
  const flagged = rows.filter(
    (row) => toggled[row.id] === undefined && hasDetails(row) && detailsOpenByDefault(row),
  );
  if (flagged.length > 0) {
    setToggled((all) => ({ ...all, ...Object.fromEntries(flagged.map((row) => [row.id, true])) }));
  }

  return (
    // A panel narrower than the columns scrolls, so a cell is never drawn over another.
    <div className="overflow-x-auto">
    <div
      className="grid items-center gap-x-1 gap-y-1"
      style={{ gridTemplateColumns: template }}
      role="table"
    >
      {rows.length > 0 && (
        <div className="contents" role="row">
          <div aria-hidden="true" />
          <div className={headerClass} role="columnheader">
            name
          </div>
          {columns.map((column) => (
            <div
              key={column.name}
              className={`${headerClass}${column.centered ? " text-center" : ""}`}
              role="columnheader"
              data-tooltip={column.description}
            >
              {column.title}
              {column.required && <span className="ml-0.5 text-red-500">*</span>}
            </div>
          ))}
          <div aria-hidden="true" />
        </div>
      )}

      {rows.map((row) => {
        const whole = renderWhole(row);
        const detailed = whole === null && hasDetails(row);
        const open = detailed && (toggled[row.id] ?? false);
        const Chevron = open ? ChevronDown : ChevronRight;
        return (
          <div key={row.id} className="contents" role="row">
            <div className="flex items-center">
            {detailed ? (
            <button
              type="button"
              onClick={() => setToggled((all) => ({ ...all, [row.id]: !open }))}
              onBlur={onBlur}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800"
              data-tooltip={open ? "Hide details" : "Details"}
              aria-label={`${open ? "Hide" : "Show"} the details of ${row.key || "new entry"}`}
              aria-expanded={open}
            >
              <Chevron className="size-3.5" />
            </button>
            ) : (
              <span className="size-[26px]" aria-hidden="true" />
            )}
            </div>
            <div className="min-w-0">{renderKey(row)}</div>
            {whole !== null ? (
              <div className="min-w-0" role="cell" style={{ gridColumn: `span ${columns.length}` }}>
                {whole}
              </div>
            ) : (
              columns.map((column) => {
                const written = valueOf(row, column);
                const tag = isTagChip(written) ? tagOf(written) : undefined;
                return (
                  <div
                    key={column.name}
                    className={`flex items-center gap-0.5 [&_input:not([type=checkbox])]:h-[26px] [&_input:not([type=checkbox])]:w-full [&_label>span]:hidden [&_[data-slot=select-trigger]]:w-full [&_[data-slot=select-trigger]]:min-w-[4.5rem]${column.centered ? " justify-center" : ""}`}
                    role="cell"
                  >
                    {/* The Clear slot's twin, so a checkbox stays centred. */}
                    {column.centered && !column.required && <span className="w-4 shrink-0" />}
                    <div className={column.centered ? "flex" : "min-w-0 flex-1"}>
                      {tag ? (
                        <button
                          type="button"
                          onClick={() => setToggled((all) => ({ ...all, [row.id]: true }))}
                          className="flex w-full min-w-0 max-w-[9rem] items-center gap-1 rounded border border-violet-300 bg-violet-50 px-1.5 py-0.5 text-left font-mono text-[11px] text-violet-700 dark:border-violet-700 dark:bg-violet-950/30 dark:text-violet-300"
                          data-tooltip={`!${tag} ${tagSourceOf(written)} — edit in the details`}
                          aria-label={`${column.title} is written as !${tag}; open the details`}
                        >
                          <span className="shrink-0">!{tag}</span>
                          <span className="truncate">{tagSourceOf(written)}</span>
                        </button>
                      ) : (
                        renderCell(row, column)
                      )}
                    </div>
                    {!column.required && (
                      // Its width is held while unset, so writing a value moves nothing.
                      <span className="flex w-4 shrink-0 justify-center">
                        {written !== undefined && (
                          <button
                            type="button"
                            onClick={() => onClear(row, column)}
                            onBlur={onBlur}
                            className="rounded text-zinc-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/40"
                            data-tooltip="Clear this field"
                            aria-label={`Clear ${column.title} of ${row.key || "new entry"}`}
                          >
                            <X className="size-3" />
                          </button>
                        )}
                      </span>
                    )}
                  </div>
                );
              })
            )}
            <button
              type="button"
              onClick={() => onRemove(row)}
              onBlur={onBlur}
              className="rounded p-1 text-zinc-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/40"
              data-tooltip="Remove entry"
              aria-label="Remove entry"
            >
              <Trash2 className="size-3.5" />
            </button>
            {renderNotes(row, open)}
            {open && (
              <div className="col-span-full mb-1 rounded border border-zinc-100 p-2 dark:border-zinc-800/60">
                {renderDetails(row)}
              </div>
            )}
          </div>
        );
      })}
    </div>
    </div>
  );
}
