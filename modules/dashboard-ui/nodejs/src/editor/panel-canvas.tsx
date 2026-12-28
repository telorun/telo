import { useHost } from "@telorun/ui-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ButtonRow } from "./button-row.js";
import { samePath, type Path } from "./dashboard-document.js";
import { cellOf, listsIn, pointerOf } from "./dashboard-layout.js";
import { isMapping } from "./document-writer.js";
import { useEditing } from "./editor-context.js";
import { kindWords } from "./editor-palette.js";
import { untitled, type Pictures } from "./preview-pictures.js";

/** Where something dragged would land: before an item of a list, or in place of the panel a repeat holds. */
export type Drop = { readonly list: Path; readonly index: number } | { readonly into: Path };

export interface PanelActions {
  select(panel: Path | null): void;
  /** Moves a panel among those beside it. */
  shift(panel: Path, by: -1 | 1): void;
  resize(panel: Path, by: number): void;
  duplicate(panel: Path): void;
  remove(panel: Path): void;
  /** Takes the focus to the form of the panel chosen. */
  form(): void;
  /** Starts dragging a panel by its handle. */
  drag(panel: Path, event: ReactPointerEvent): void;
}

const COLUMNS = 12;

export const columnsOf = (cell: unknown): number => (isMapping(cell) && typeof cell.columns === "number" ? Math.min(COLUMNS, Math.max(1, cell.columns)) : COLUMNS);

/** What a panel is called: its title where it is plain words, else its name. */
export const panelWords = (panel: unknown): string => {
  if (!isMapping(panel)) return "";
  if (typeof panel.title === "string" && panel.title !== "") return panel.title;
  return typeof panel.name === "string" ? panel.name : "";
};

/** Finds where a point of the page would drop something: beside the panel under it, or in the empty list there. */
export function dropAt(x: number, y: number): Drop | undefined {
  const under = document.elementFromPoint(x, y);
  const place = under?.closest<HTMLElement>("[data-drop]");
  if (!place) return undefined;
  const path = JSON.parse(place.dataset.drop!) as Path;
  if (place.dataset.holds === "list") return { list: path, index: Number(place.dataset.count) };
  if (place.dataset.holds === "panel") return { into: path };
  const { left, width } = place.getBoundingClientRect();
  return { list: path.slice(0, -1), index: Number(path.at(-1)) + (x > left + width / 2 ? 1 : 0) };
}

/** A list of cells on its twelve columns. */
export function PanelGrid({ list, pictures, selected, drop, actions }: { list: Path; pictures: Pictures | undefined; selected: Path | null; drop: Drop | undefined; actions: PanelActions }): ReactNode {
  const { document, say } = useEditing();
  const held = document.at(list);
  const cells = Array.isArray(held) ? held : [];
  const here = drop && "list" in drop && samePath(drop.list, list) ? drop.index : undefined;
  return (
    <div className="telo-dashboard-grid" data-drop={JSON.stringify(list)} data-holds="list" data-count={cells.length}>
      {cells.map((cell, index) => (
        <PanelFrame key={index} path={[...list, index, "panel"]} columns={columnsOf(cell)} before={here === index} after={here === cells.length && index === cells.length - 1} pictures={pictures} selected={selected} drop={drop} actions={actions} />
      ))}
      {cells.length === 0 && (
        <p className="telo-dashboard-empty" data-over={here === 0}>
          {say("emptyGrid")}
        </p>
      )}
    </div>
  );
}

interface FrameProps {
  path: Path;
  columns: number;
  before?: boolean;
  after?: boolean;
  pictures: Pictures | undefined;
  selected: Path | null;
  drop: Drop | undefined;
  actions: PanelActions;
}

/** One panel on the canvas: its picture as the page draws it, or the panels it holds. */
function PanelFrame({ path, columns, before, after, pictures, selected, drop, actions }: FrameProps): ReactNode {
  const { document, palette, panelIssues, say } = useEditing();
  const host = useHost();
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number>();
  const value = document.at(path);
  const kind = isMapping(value) ? String(value.kind) : "";
  const cell = cellOf(path);
  const chosen = selected !== null && samePath(selected, path);
  const pointer = pointerOf(path);
  const own = panelIssues.get(pointer) ?? [];
  const lists = listsIn(document, path);
  const repeats = kind === "Dashboards.RepeatPanel";
  const words = panelWords(value) || kindWords(palette, kind);
  const nodes = pictures?.panels.get(pointer);
  // The head says the title already; one that is computed is read in the picture.
  const headed = isMapping(value) && typeof value.title === "string" && value.title !== "";

  const key = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    const sideways = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    const along = sideways || (event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0);
    if (event.key === "Enter" || event.key === " ") {
      actions.select(path);
      if (event.key === "Enter") actions.form();
    } else if (event.key === "Delete" || event.key === "Backspace") {
      if (cell) actions.remove(path);
    } else if (event.shiftKey && sideways !== 0) {
      if (cell) actions.resize(path, sideways);
    } else if ((event.ctrlKey || event.metaKey || event.altKey) && along !== 0) {
      if (cell) actions.shift(path, along as -1 | 1);
    } else if (along !== 0) {
      const frames = [...event.currentTarget.closest(".telo-dashboard-canvas")!.querySelectorAll<HTMLElement>(".telo-dashboard-panel")];
      frames[frames.indexOf(event.currentTarget as HTMLElement) + along]?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const startResize = (event: ReactPointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const grid = frame.current!.parentElement!.getBoundingClientRect().width;
    const from = event.clientX;
    const at = (move: PointerEvent) => Math.min(COLUMNS, Math.max(1, columns + Math.round(((move.clientX - from) / grid) * COLUMNS)));
    const move = (moved: PointerEvent) => setWidth(at(moved));
    const end = (moved: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      setWidth(undefined);
      if (at(moved) !== columns) actions.resize(path, at(moved) - columns);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
  };

  return (
    <div
      ref={frame}
      className="telo-dashboard-panel"
      style={cell ? { gridColumn: `span ${width ?? columns}` } : undefined}
      role="group"
      tabIndex={0}
      aria-label={say(cell ? "panelPlace" : "panelRepeated", { title: words, kind: kindWords(palette, kind), columns: width ?? columns })}
      aria-current={chosen || undefined}
      data-panel={pointer}
      data-selected={chosen}
      data-refused={own.length > 0}
      data-before={before}
      data-after={after}
      {...(cell && { "data-drop": JSON.stringify(cell) })}
      onKeyDown={key}
      onClick={(event) => {
        event.stopPropagation();
        actions.select(path);
      }}
    >
      <div className="telo-dashboard-panel-head">
        <span className="telo-dashboard-panel-title">
          {cell && <span className="telo-dashboard-handle" aria-hidden="true" onPointerDown={(event) => actions.drag(path, event)} />}
          <span className="telo-dashboard-panel-name">
            {words} <span className="telo-dashboard-muted">{kindWords(palette, kind)}</span>
          </span>
        </span>
        {chosen && cell && (
          <ButtonRow
            buttons={[
              { label: say("earlier"), press: () => actions.shift(path, -1) },
              { label: say("later"), press: () => actions.shift(path, 1) },
              { label: say("narrower"), disabled: columns === 1, press: () => actions.resize(path, -1) },
              { label: say("wider"), disabled: columns === COLUMNS, press: () => actions.resize(path, 1) },
              { label: say("duplicate"), press: () => actions.duplicate(path) },
              { label: say("remove"), press: () => actions.remove(path) },
            ]}
          />
        )}
      </div>
      {own.map((issue, index) => (
        <p key={index} className="telo-dashboard-issue">
          {issue.message}
        </p>
      ))}
      {lists.map(({ path: list, tab }) => (
        <div key={tab ?? 0}>
          {tab !== undefined && <p className="telo-dashboard-tab">{panelWords({ title: document.at([...path, "tabs", tab, "title"]) }) || String(tab + 1)}</p>}
          <PanelGrid list={list} pictures={pictures} selected={selected} drop={drop} actions={actions} />
        </div>
      ))}
      {repeats && (
        <div className="telo-dashboard-repeat" data-drop={JSON.stringify([...path, "panel"])} data-holds="panel" data-over={drop !== undefined && "into" in drop && samePath(drop.into, [...path, "panel"])}>
          <PanelFrame path={[...path, "panel"]} columns={COLUMNS} pictures={pictures} selected={selected} drop={drop} actions={actions} />
        </div>
      )}
      {lists.length === 0 && !repeats && own.length === 0 && nodes && (
        // The picture only shows here: a press chooses the panel, and what it would write is the page's.
        <div className="telo-dashboard-picture" inert>
          {host.draw(headed ? untitled(nodes) : nodes)}
        </div>
      )}
      {cell && <span className="telo-dashboard-resize" aria-hidden="true" onPointerDown={startResize} />}
    </div>
  );
}
