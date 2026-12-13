import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDndContext,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Collision,
  type CollisionDetection,
  type DragMoveEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { GripVertical } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";
import type { DragSubject, DropOutcome, DropSpot, InsertionLine } from "./canvas-drop";

/**
 * The canvas's reorder and drag-out gestures: a grip on a row or a list entry, a
 * card's header, and every row, entry, slot and box as a place a drag may end. What a drop writes is
 * decided by `canvas-drop.ts`; this layer only reports what is under the pointer.
 */

/** What a droppable stands for: a spot without its pointer half. */
type Region =
  | Omit<Extract<DropSpot, { type: "row" }>, "after">
  | Omit<Extract<DropSpot, { type: "entry" }>, "after">
  | Omit<Extract<DropSpot, { type: "slot" }>, "after">
  | Extract<DropSpot, { type: "list" }>
  | Extract<DropSpot, { type: "branch" }>
  | Extract<DropSpot, { type: "box" }>;

/** Every region under the pointer, smallest first — the innermost is what a
 *  reader points at, and a box contains every row and slot it draws. */
const underPointer: CollisionDetection = ({ droppableRects, droppableContainers, pointerCoordinates }) => {
  if (!pointerCoordinates) return [];
  const hits: (Collision & { area: number })[] = [];
  for (const container of droppableContainers) {
    const rect = droppableRects.get(container.id);
    if (!rect) continue;
    const { x, y } = pointerCoordinates;
    if (x < rect.left || x > rect.left + rect.width || y < rect.top || y > rect.top + rect.height) continue;
    hits.push({
      id: container.id,
      area: rect.width * rect.height,
      data: { droppableContainer: container, after: y > rect.top + rect.height / 2 },
    });
  }
  return hits.sort((a, b) => a.area - b.area);
};

function spotsOf(collisions: Collision[] | null): DropSpot[] {
  const spots: DropSpot[] = [];
  for (const collision of collisions ?? []) {
    const region = collision.data?.droppableContainer?.data?.current?.region as Region | undefined;
    if (!region) continue;
    const after = !!collision.data?.after;
    spots.push(
      region.type === "row" || region.type === "entry" || region.type === "slot" ? { ...region, after } : region,
    );
  }
  return spots;
}

/** Dragging is a pointer gesture; the keyboard moves an entry with its row's controls. */
const INSTRUCTIONS = {
  draggable: "Drag with a pointer to move this. From the keyboard, use the row's Move up and Move down.",
};

/** The insertion line of the drag in flight, read by the box it is drawn in. */
const LineContext = createContext<InsertionLine | undefined>(undefined);
export const useInsertionLine = (): InsertionLine | undefined => useContext(LineContext);

/** What is being dragged, read by the block it is lifted from. */
const SubjectContext = createContext<DragSubject | undefined>(undefined);
export const useDraggedSubject = (): DragSubject | undefined => useContext(SubjectContext);

/** The dragged thing as drawn, copied at the zoom it is seen at, and where it sits against the grip. */
interface Snapshot {
  node: HTMLElement;
  dx: number;
  dy: number;
  height: number;
  /** The elements it was copied from, left dimmed in place. */
  lifted: HTMLElement[];
}

interface Ghost {
  subject: DragSubject;
  outcome: DropOutcome;
  snapshot?: Snapshot;
}

/** The copy of an element, laid out at its own size and scaled to what is on screen. */
function scaledCopy(source: HTMLElement, zoom: number, left: number, top: number): HTMLElement {
  const copy = source.cloneNode(true) as HTMLElement;
  copy.setAttribute("inert", "");
  for (const inner of [copy, ...copy.querySelectorAll("[id], [data-testid]")]) {
    inner.removeAttribute("id");
    inner.removeAttribute("data-testid");
  }
  Object.assign(copy.style, {
    position: "absolute",
    left: `${left}px`,
    top: `${top}px`,
    width: `${source.offsetWidth}px`,
    height: `${source.offsetHeight}px`,
    transform: `scale(${zoom})`,
    transformOrigin: "0 0",
    pointerEvents: "none",
  });
  return copy;
}

const zoomOf = (element: HTMLElement): number => {
  const rect = element.getBoundingClientRect();
  return element.offsetWidth > 0 ? rect.width / element.offsetWidth : 1;
};

/** A card: its own node and the nodes drawn inside it, which are separate elements of the flow. */
function cardSnapshot(activator: HTMLElement): Snapshot | undefined {
  const root = activator.closest<HTMLElement>(".react-flow__node");
  if (!root) return undefined;
  const rect = root.getBoundingClientRect();
  const zoom = zoomOf(root);
  const members = [root];
  for (const other of root.parentElement?.querySelectorAll<HTMLElement>(".react-flow__node") ?? []) {
    if (other === root) continue;
    const at = other.getBoundingClientRect();
    if (at.left >= rect.left - 1 && at.top >= rect.top - 1 && at.bottom <= rect.bottom + 1 && at.left < rect.right) {
      members.push(other);
    }
  }
  const rects = members.map((member) => member.getBoundingClientRect());
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  const wrapper = document.createElement("div");
  Object.assign(wrapper.style, {
    position: "relative",
    width: `${Math.max(...rects.map((r) => r.right)) - left}px`,
    height: `${Math.max(...rects.map((r) => r.bottom)) - top}px`,
  });
  members.forEach((member, index) => {
    wrapper.appendChild(scaledCopy(member, zoom, rects[index].left - left, rects[index].top - top));
  });
  const grip = activator.getBoundingClientRect();
  return {
    node: wrapper,
    dx: left - grip.left,
    dy: top - grip.top,
    height: Math.max(...rects.map((r) => r.bottom)) - top,
    lifted: members,
  };
}

/** A step or list entry: its block's rectangle of the holder's body. */
function blockSnapshot(activator: HTMLElement): Snapshot | undefined {
  const body = activator.closest<HTMLElement>("[data-slot-body]");
  const id = activator.closest<HTMLElement>("[data-grip-block]")?.dataset.gripBlock;
  const block = id
    ? Array.from(body?.querySelectorAll<HTMLElement>("[data-step-block]") ?? []).find((b) => b.dataset.stepBlock === id)
    : undefined;
  if (!body || !block) return undefined;
  const rect = block.getBoundingClientRect();
  const zoom = zoomOf(body);
  const wrapper = document.createElement("div");
  Object.assign(wrapper.style, { position: "relative", width: `${rect.width}px`, height: `${rect.height}px` });
  const clip = document.createElement("div");
  Object.assign(clip.style, { position: "absolute", inset: "0", overflow: "hidden" });
  clip.appendChild(scaledCopy(body, zoom, -block.offsetLeft * zoom, -block.offsetTop * zoom));
  wrapper.appendChild(clip);
  // The cards drawn in the block's slots are nodes of the flow beside the holder's.
  const holder = body.closest<HTMLElement>(".react-flow__node");
  const cards: HTMLElement[] = [];
  for (const other of holder?.parentElement?.querySelectorAll<HTMLElement>(".react-flow__node") ?? []) {
    if (other === holder) continue;
    const at = other.getBoundingClientRect();
    if (at.left < rect.left - 1 || at.top < rect.top - 1 || at.bottom > rect.bottom + 1 || at.left >= rect.right) continue;
    cards.push(other);
    wrapper.appendChild(scaledCopy(other, zoom, at.left - rect.left, at.top - rect.top));
  }
  const grip = activator.getBoundingClientRect();
  return { node: wrapper, dx: rect.left - grip.left, dy: rect.top - grip.top, height: rect.height, lifted: cards };
}

/** The grip or header the press started on. */
function activatorOf(event: Event): HTMLElement | null {
  return event.target instanceof Element ? event.target.closest<HTMLElement>("[data-grip], [data-card-header]") : null;
}

function snapshotOf(subject: DragSubject, activator: HTMLElement | null): Snapshot | undefined {
  if (!activator) return undefined;
  return subject.type === "card" ? cardSnapshot(activator) : blockSnapshot(activator);
}

/** What a region stands for as the pointer would meet it: a slot or branch lies in its holder's box. */
const spotsOfRegion = (region: Region): DropSpot[] => {
  if (region.type === "slot") return [{ ...region, after: false }, { type: "box", node: region.holder }];
  if (region.type === "branch") return [region, { type: "box", node: region.holder }];
  return [region as DropSpot];
};

/** The outcome puts the card or row somewhere: a relocation, or an extraction filling a site. */
const placesIt = (outcome: DropOutcome): boolean =>
  outcome.type === "relocate" || (outcome.type === "extract" && !!outcome.fill);

/** Marks the places the drag in flight may end, and the one it is over. */
function DropAreas({
  decide,
  outcome,
}: {
  decide: (subject: DragSubject, spots: DropSpot[]) => DropOutcome;
  /** What releasing here would do, as the layer follows it. */
  outcome: DropOutcome | undefined;
}) {
  const { active, droppableContainers, collisions } = useDndContext();
  const subject = active?.data.current?.subject as DragSubject | undefined;
  const valid = useRef(new Set<HTMLElement>());
  const over = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!subject) return;
    for (const container of droppableContainers.getEnabled()) {
      const region = container.data?.current?.region as Region | undefined;
      const element = container.node.current;
      if (!region || !element || !endsInPlace(region)) continue;
      if (placesIt(decide(subject, spotsOfRegion(region)))) {
        element.setAttribute("data-drop-valid", "");
        valid.current.add(element);
      }
    }
    return () => {
      for (const element of valid.current) element.removeAttribute("data-drop-valid");
      valid.current.clear();
      over.current?.removeAttribute("data-drop-over");
      over.current = null;
    };
    // The places are those of the drag as it starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id]);

  useEffect(() => {
    if (!subject || !outcome) return;
    const regionOf = (container: { data?: { current?: Record<string, unknown> } }): Region | undefined =>
      container.data?.current?.region as Region | undefined;
    const underneath = (match: (region: Region) => boolean): HTMLElement | null => {
      const hit = (collisions ?? []).find((collision) => {
        const region = collision.data?.droppableContainer ? regionOf(collision.data.droppableContainer) : undefined;
        return region && match(region);
      });
      return hit?.data?.droppableContainer?.node.current ?? null;
    };
    const named = (match: (region: Region) => boolean): HTMLElement | null => {
      for (const container of droppableContainers.getEnabled()) {
        const region = regionOf(container);
        if (region && match(region)) return container.node.current;
      }
      return null;
    };
    let status: "ok" | "refuse" | undefined;
    let next: HTMLElement | null = null;
    if (outcome.type === "refuse") {
      status = "refuse";
      next = underneath((region) => region.type === "slot" || region.type === "list");
    } else if (outcome.type === "relocate" && outcome.line.anchor === outcome.toArray) {
      status = "ok";
      next = named((region) => region.type === "branch" && region.holder === outcome.holder && region.array === outcome.toArray);
    } else if (outcome.type === "extract" && outcome.fill) {
      const { holder, concretePath } = outcome.fill;
      status = "ok";
      next =
        named((region) => region.type === "list" && region.node === holder) ??
        named((region) => region.type === "slot" && region.holder === holder && region.path === concretePath) ??
        underneath((region) => region.type === "slot" && region.holder === holder);
    }
    if (over.current && over.current !== next) over.current.removeAttribute("data-drop-over");
    over.current = next;
    if (next && status) next.setAttribute("data-drop-over", status);
  }, [outcome, collisions, subject, droppableContainers]);

  return null;
}

/** A region a card or a row ends in as a place of its own, rather than between its siblings. */
const endsInPlace = (region: Region): boolean =>
  region.type === "slot" || region.type === "list" || region.type === "branch";

/** Puts a prepared element in the ghost. */
function Mounted({ node }: { node: HTMLElement }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    host.current?.appendChild(node);
    return () => node.remove();
  }, [node]);
  return <div ref={host} className="relative" />;
}

export function CanvasDragLayer({
  decide,
  onDrop,
  labelOf,
  children,
}: {
  decide: (subject: DragSubject, spots: DropSpot[]) => DropOutcome;
  onDrop: (outcome: DropOutcome) => void;
  /** What the ghost under the pointer is called. */
  labelOf: (subject: DragSubject) => string;
  children: ReactNode;
}) {
  // A press that moves a few pixels is still a click, which selects.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const [ghost, setGhost] = useState<Ghost | null>(null);

  const follow = useCallback(
    (subject: DragSubject, collisions: Collision[] | null) => {
      const outcome = decide(subject, spotsOf(collisions));
      setGhost((current) =>
        current && JSON.stringify(current.outcome) === JSON.stringify(outcome)
          ? current
          : { subject, outcome, snapshot: current?.snapshot },
      );
    },
    [decide],
  );

  const subjectOf = (event: { active: DragStartEvent["active"] }): DragSubject | undefined =>
    event.active.data.current?.subject as DragSubject | undefined;

  const lifted = ghost?.snapshot?.lifted;
  useEffect(() => {
    for (const element of lifted ?? []) element.setAttribute("data-lifted-source", "");
    return () => {
      for (const element of lifted ?? []) element.removeAttribute("data-lifted-source");
    };
  }, [lifted]);

  const line = ghost && (ghost.outcome.type === "move" || ghost.outcome.type === "relocate") ? ghost.outcome.line : undefined;
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={underPointer}
      autoScroll={false}
      accessibility={{ screenReaderInstructions: INSTRUCTIONS }}
      onDragStart={(event) => {
        const subject = subjectOf(event);
        if (subject) {
          setGhost({ subject, outcome: { type: "none" }, snapshot: snapshotOf(subject, activatorOf(event.activatorEvent)) });
        }
      }}
      onDragMove={(event: DragMoveEvent) => {
        const subject = subjectOf(event);
        if (subject) follow(subject, event.collisions);
      }}
      onDragEnd={(event) => {
        const subject = subjectOf(event);
        setGhost(null);
        if (subject) onDrop(decide(subject, spotsOf(event.collisions)));
      }}
      onDragCancel={() => setGhost(null)}
    >
      <SubjectContext.Provider value={ghost?.subject}>
        <LineContext.Provider value={line}>{children}</LineContext.Provider>
      </SubjectContext.Provider>
      <DropAreas decide={decide} outcome={ghost?.outcome} />
      <DragOverlay dropAnimation={null}>
        {ghost && <DragGhost label={labelOf(ghost.subject)} outcome={ghost.outcome} snapshot={ghost.snapshot} />}
      </DragOverlay>
    </DndContext>
  );
}

function DragGhost({ label, outcome, snapshot }: { label: string; outcome: DropOutcome; snapshot?: Snapshot }) {
  const words = outcome.type === "extract" || outcome.type === "refuse" ? outcome.words : undefined;
  const sentence = words && (
    <span
      className={`rounded border bg-white/95 px-1.5 py-0.5 text-[11px] shadow-sm dark:bg-zinc-900/95 ${
        outcome.type === "refuse"
          ? "border-amber-300 text-amber-600 dark:border-amber-700 dark:text-amber-400"
          : "border-indigo-300 text-indigo-600 dark:border-indigo-700 dark:text-indigo-300"
      }`}
    >
      {words}
    </span>
  );
  if (snapshot) {
    return (
      <div className="pointer-events-none absolute" style={{ left: snapshot.dx, top: snapshot.dy }} aria-hidden="true" data-drag-copy>
        <div className="rounded opacity-90 drop-shadow-lg">
          <Mounted node={snapshot.node} />
        </div>
        {sentence && <div className="absolute left-0 w-max max-w-xs" style={{ top: snapshot.height + 4 }}>{sentence}</div>}
      </div>
    );
  }
  return (
    <div className="pointer-events-none inline-flex max-w-xs flex-col gap-0.5 rounded border border-zinc-300 bg-white/95 px-2 py-1 text-[11px] shadow-md dark:border-zinc-600 dark:bg-zinc-900/95">
      <span className="truncate font-medium text-zinc-700 dark:text-zinc-200">{label}</span>
      {words && (
        <span
          className={
            outcome.type === "refuse" ? "text-amber-600 dark:text-amber-400" : "text-indigo-600 dark:text-indigo-300"
          }
        >
          {words}
        </span>
      )}
    </div>
  );
}

/** Stops a press here from reaching a wire handle around it. */
const keepFromWire = (event: { stopPropagation: () => void }): void => event.stopPropagation();

/** The grip that reorders a row. */
export function RowGrip({ holder, row }: { holder: string; row: string }) {
  return <Grip id={`grip:${holder}:${row}`} subject={{ type: "row", holder, row }} />;
}

/** The grip that reorders a reference-list entry. */
export function EntryGrip({ holder, item }: { holder: string; item: string }) {
  return <Grip id={`grip:${holder}:${item}`} subject={{ type: "entry", holder, item }} />;
}

function Grip({ id, subject }: { id: string; subject: DragSubject }) {
  const { attributes, listeners, setNodeRef } = useDraggable({ id, data: { subject } });
  return (
    <span
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      data-grip
      data-no-open
      data-tooltip="Drag to reorder — order is behaviour"
      aria-label="Drag to reorder"
      className="nodrag nopan flex h-full w-full cursor-grab touch-none items-center justify-center text-zinc-300 hover:text-zinc-600 dark:text-zinc-600 dark:hover:text-zinc-300"
      onMouseDown={keepFromWire}
      onTouchStart={keepFromWire}
    >
      <GripVertical className="size-2.5" />
    </span>
  );
}

/** Makes a card's header the handle that drags the card. */
export function useCardDrag(card: string, enabled: boolean) {
  const subject: DragSubject = { type: "card", card };
  const { attributes, listeners, setNodeRef } = useDraggable({ id: `card:${card}`, data: { subject }, disabled: !enabled });
  if (!enabled) return {};
  return {
    ref: setNodeRef,
    ...attributes,
    // A press on one of the header's own controls is that control's.
    onPointerDown: (event: PointerEvent) => {
      if (!(event.target as HTMLElement).closest("button")) listeners?.onPointerDown?.(event);
    },
    onMouseDown: keepFromWire,
    onTouchStart: keepFromWire,
  };
}

/** A place a drag may end. Measured, never hit by the pointer itself. */
export function DropRegion({ id, region, style }: { id: string; region: Region; style: CSSProperties }) {
  const { setNodeRef } = useDroppable({ id, data: { region } });
  return <div ref={setNodeRef} className="pointer-events-none absolute inset-x-0" style={style} />;
}

/** The ref that makes an element a place a drag may end. */
export function useDropRegion(id: string, region: Region): (element: HTMLElement | null) => void {
  return useDroppable({ id, data: { region } }).setNodeRef;
}
