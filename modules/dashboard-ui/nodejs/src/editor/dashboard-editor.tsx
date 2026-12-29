import { useHost } from "@telorun/ui-react";
import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { DashboardDocument, DocumentError, samePath, shifted, type Path } from "./dashboard-document.js";
import { byPanel, cellLists, cellOf, freeName, panelPaths, pointerOf, type CellList } from "./dashboard-layout.js";
import { DashboardRequests, Refusal, type Issue, type PreviewAnswer, type ReadDashboard } from "./dashboard-requests.js";
import { DashboardSettings, NEW_DASHBOARD } from "./dashboard-settings.js";
import { DocumentTextDialog, UnreadableDocument } from "./document-text-dialog.js";
import { isMapping } from "./document-writer.js";
import { EditingContext, sayer, useEditing, type Edit, type Editing, type Say, type Unread } from "./editor-context.js";
import { editedAt, madeAddress, parametersIn } from "./editor-address.js";
import { QuestionDialog } from "./editor-dialog.js";
import { hasField, isTime, kindWords, type Palette, type PaletteDataset } from "./editor-palette.js";
import { Choice, KindForm, SourceField } from "./kind-form.js";
import { columnsOf, dropAt, PanelGrid, panelWords, type Drop, type PanelActions } from "./panel-canvas.js";
import { catalogTemplates, CHART_TEMPLATES, PANEL_TEMPLATES, templatePanel } from "./panel-templates.js";
import { picturesOf, type Pictures } from "./preview-pictures.js";
import { VersionHistory } from "./version-history.js";
import "./dashboard-editor.css";

/** How long typing pauses before the picture is asked for again. */
const TYPING_PAUSE = 500;

/** How many steps can be undone. */
const MOST_STEPS = 100;

/** How many names a dashboard is offered under before its author is asked for one. */
const MOST_NAMES = 9;

interface EditorProps {
  basePath: string;
  /** The dashboard opened; absent for a new one. */
  dashboard?: string;
  /** Saves what is opened as a new dashboard. */
  copy?: boolean;
  texts: Readonly<Record<string, string>>;
}

/** What was read to begin with. */
interface Opened {
  readonly document: DashboardDocument;
  /** What is stored, where the document is that text corrected. */
  readonly stored?: string;
  /** What it is saved under; absent while it is not saved. */
  readonly name?: string;
  /** The version the document was read at; null while it is not saved. */
  readonly version: number | null;
  readonly issues: readonly Issue[];
}

/** A stored text no form can show, and what it becomes once it is one that can. */
interface Unreadable {
  readonly text: string;
  readonly name: string;
  readonly reasons: readonly string[];
  readonly corrected: (document: DashboardDocument) => Opened;
}

type Loaded = { readonly palette: Palette } & ({ readonly opened: Opened } | { readonly unreadable: Unreadable }) | { readonly refused: string };

/** Builds, changes and saves one dashboard, where the page around it can draw a preview and ask about unsaved work. */
export function DashboardEditor(props: EditorProps): ReactNode {
  const { draw, holdUnsaved } = useHost();
  if (typeof draw === "function" && typeof holdUnsaved === "function") return <OpeningEditor {...props} />;
  return (
    <p className="telo-dashboard-editor telo-dashboard-issue" role="alert">
      {sayer(props.texts)("olderHost")}
    </p>
  );
}

function OpeningEditor({ basePath, dashboard, copy = false, texts }: EditorProps): ReactNode {
  const host = useHost();
  const say = useMemo(() => sayer(texts), [texts]);
  const requests = useMemo(() => new DashboardRequests(host.href(basePath), (input, init) => host.fetch(input, init)), [basePath]);
  const { name, copyOf } = editedAt(host.location.search, dashboard, copy);
  const [loaded, setLoaded] = useState<Loaded>();
  const [generation, setGeneration] = useState(0);
  // A dashboard this editor has just created is the one it holds already.
  const holds = useRef<string>(undefined);

  useEffect(() => {
    if (name !== undefined && holds.current === name) return;
    let current = true;
    void open(requests, name, copyOf, say).then(
      (next) => current && (setLoaded(next), setGeneration((count) => count + 1)),
      (error: unknown) => current && setLoaded({ refused: error instanceof Refusal || error instanceof DocumentError ? error.message : say("unanswered") }),
    );
    return () => {
      current = false;
    };
  }, [requests, name, copyOf]);

  const onCreated = (saved: string) => {
    holds.current = saved;
    if (saved !== name) host.navigate(madeAddress(saved), { replace: true });
  };
  if (!loaded) return <p className="telo-dashboard-editor">{say("opening")}</p>;
  if ("refused" in loaded) {
    return (
      <p className="telo-dashboard-editor telo-dashboard-issue" role="alert">
        {loaded.refused}
      </p>
    );
  }
  if ("unreadable" in loaded) {
    const { palette, unreadable } = loaded;
    const { text, name: called, reasons, corrected } = unreadable;
    return <UnreadableDocument key={generation} held={text} name={called} reasons={reasons} requests={requests} say={say} hold={() => host.holdUnsaved()} onApply={(document) => setLoaded({ palette, opened: corrected(document) })} />;
  }
  return <Workspace key={generation} {...loaded} basePath={basePath} requests={requests} say={say} onCreated={onCreated} />;
}

async function open(requests: DashboardRequests, name: string | undefined, copyOf: string | undefined, say: Say): Promise<Loaded> {
  if (name !== undefined) {
    const read = await requests.read(name);
    if (!read.permissions.edit) return { refused: read.version === null ? say("declaredElsewhere") : say("mayNotEdit") };
    const corrected = (document: DashboardDocument): Opened => ({ document: underName(document, read.dashboard), stored: read.document, name: read.dashboard, version: read.version, issues: [] });
    return { palette: await requests.palette(), ...readable(read, () => openedOf(read), corrected, say) };
  }
  const source = copyOf === undefined ? undefined : await requests.read(copyOf);
  if (!(source ? source.permissions.create : await requests.mayCreate())) return { refused: say("mayNotCreate") };
  const begun = (document: DashboardDocument): Opened => ({ document, version: null, issues: [] });
  if (!source) return { palette: await requests.palette(), opened: begun(DashboardDocument.of(NEW_DASHBOARD("new-dashboard", say("newDashboard")))) };
  const copied = (document: DashboardDocument): Opened => begun(underName(document, `${source.dashboard}-copy`));
  return { palette: await requests.palette(), ...readable(source, () => copied(DashboardDocument.parse(source.document)), (document) => ({ ...copied(document), stored: source.document }), say) };
}

/** What was read, as a form shows it or else as its text. */
function readable({ dashboard, document, issues }: ReadDashboard, opened: () => Opened, corrected: Unreadable["corrected"], say: Say): { opened: Opened } | { unreadable: Unreadable } {
  try {
    return { opened: opened() };
  } catch (error) {
    if (!(error instanceof DocumentError)) throw error;
    const reasons = issues.length > 0 ? issues.map(({ message }) => message) : [error.tooMuch ? say("tooMuch") : say("notReadable", { reason: error.message })];
    return { unreadable: { text: document, name: dashboard, reasons, corrected } };
  }
}

const openedOf = ({ dashboard, document, version, issues }: ReadDashboard): Opened => ({ document: DashboardDocument.parse(document), name: dashboard, version, issues });

interface Held {
  readonly past: readonly DashboardDocument[];
  readonly document: DashboardDocument;
  readonly future: readonly DashboardDocument[];
  /** The field being typed in, whose changes are one step to undo. */
  readonly typing?: string;
}

type Change = { readonly next: DashboardDocument; readonly typing?: string } | "undo" | "redo" | { readonly replaced: DashboardDocument } | { readonly savedAs: string };

/** A document holding the name its dashboard is saved under: that name says which dashboard this is, and renaming one is copying it. */
const underName = (document: DashboardDocument, name: string | undefined): DashboardDocument => (name === undefined ? document : document.set(["name"], name));


function changed(held: Held, change: Change): Held {
  const { past, document, future } = held;
  if (change === "undo") return past.length === 0 ? held : { past: past.slice(0, -1), document: past.at(-1)!, future: [document, ...future] };
  if (change === "redo") return future.length === 0 ? held : { past: [...past, document], document: future[0]!, future: future.slice(1) };
  if ("replaced" in change) return { past: [], document: change.replaced, future: [] };
  if ("savedAs" in change) {
    const all = [...past, document, ...future].map((each) => underName(each, change.savedAs));
    // A step that only renamed it is none any more.
    const [before, after] = [all.slice(0, past.length + 1), all.slice(past.length)];
    return { past: before.slice(0, -1).filter((each, at) => each.text !== before[at + 1]!.text), document: before.at(-1)!, future: after.slice(1).filter((each, at) => each.text !== after[at]!.text) };
  }
  const { next } = change;
  if (next.text === document.text) return held;
  const same = change.typing !== undefined && change.typing === held.typing;
  return { past: same ? past : [...past, document].slice(-MOST_STEPS), document: next, future: [], typing: change.typing };
}

/** What a save was refused for, the work being kept. */
type Notice = { readonly kind: "conflict"; readonly current: number } | { readonly kind: "gone" } | { readonly kind: "unread" } | { readonly kind: "said"; readonly message: string };
/** What stands over the page: a question holds what a yes to it does. */
type Dialog = "history" | "text" | "remove" | { readonly discards: () => void } | { readonly dropsComments: () => void };

function Workspace({ palette, opened, basePath, requests, say, onCreated }: { palette: Palette; opened: Opened; basePath: string; requests: DashboardRequests; say: Say; onCreated: (name: string) => void }) {
  const host = useHost();
  const [held, change] = useReducer(changed, { past: [], document: opened.document, future: [] });
  const { document: current } = held;
  // What is stored: under which name, null while nothing is. `text` is the text last read or saved, a new dashboard's the one it began with.
  const [saved, setSaved] = useState<{ readonly text: string; readonly name?: string; readonly version: number | null }>({ text: opened.stored ?? opened.document.text, name: opened.name, version: opened.version });
  const [selected, setSelected] = useState<Path | null>(null);
  const [announced, setAnnounced] = useState("");
  const [issues, setIssues] = useState<readonly Issue[]>(opened.issues);
  const [preview, setPreview] = useState<{ answer: PreviewAnswer; pictures: Pictures }>();
  const [refusal, setRefusal] = useState<string>();
  const [notice, setNotice] = useState<Notice>();
  const [dialog, setDialog] = useState<Dialog>();
  const [viewing, setViewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dataset, setDataset] = useState(() => [...palette.datasets].sort((one, other) => offers(other) - offers(one))[0]?.key ?? "");
  const [drop, setDrop] = useState<Drop>();
  // Beside one another only; above the canvas a palette stands closed.
  const [wide] = useState(() => window.matchMedia("(min-width: 60rem)").matches);
  const [unread, setUnread] = useState<ReadonlyMap<string, Unread>>(new Map());
  const page = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  // The fields holding words that are not in the document, where each stands now; one whose panel is gone comes back with it.
  const waiting = useMemo(
    () =>
      [...unread].flatMap(([key, { label }]) => {
        const path = current.places.placeOf(key);
        return path && hasField(palette, (at) => current.at(at), path) ? [{ key, label, path }] : [];
      }),
    [unread, current],
  );
  const edited = current.text !== saved.text || waiting.length > 0;
  const latest = useRef({ document: current, name: saved.name });
  latest.current = { document: current, name: saved.name };

  const announce = (words: string) => setAnnounced((before) => (before === words ? `${words}\u00a0` : words));
  const keep = useCallback((key: string, words: Unread | undefined) => setUnread((held) => new Map([...held].filter(([each]) => each !== key).concat(words ? [[key, words]] : []))), []);
  const edit: Edit = useCallback((apply, { typing, select, say: words, takes } = {}) => {
    const { document, name } = latest.current;
    let next: DashboardDocument;
    try {
      next = underName(apply(document), name);
    } catch (error) {
      if (!(error instanceof DocumentError)) throw error;
      return setNotice({ kind: "said", message: say("tooMuch") });
    }
    const make = () => {
      latest.current = { document: next.agreed(), name };
      change({ next: next.agreed(), typing });
      if (takes !== undefined) keep(takes, undefined);
      if (select !== undefined) setSelected(select);
      if (words !== undefined) announce(words);
    };
    if (next.losesComments) setDialog({ dropsComments: make });
    else make();
  }, []);

  // The parameters the address holds, which the controls and the charts of the preview write.
  const { search } = host.location;
  const parameters = useMemo(() => {
    const declared = current.at(["parameters"]);
    return isMapping(declared) ? parametersIn(search, declared) : {};
  }, [search, current]);
  const parametersKey = JSON.stringify(parameters);

  // The newest question's answer is drawn; an older one is let go of.
  const typed = held.typing;
  const drawnText = useRef<string>(undefined);
  useEffect(() => {
    const asking = new AbortController();
    const ask = async () => {
      try {
        const answer = await requests.preview(current.text, parameters, asking.signal);
        if (asking.signal.aborted) return;
        setPreview({ answer, pictures: picturesOf(current, answer.children) });
        setIssues(answer.issues ?? []);
        setRefusal(undefined);
      } catch (error) {
        if (asking.signal.aborted) return;
        if (error instanceof Refusal && error.status === 422) {
          setIssues(error.issues);
          setRefusal(undefined);
        } else setRefusal(error instanceof Refusal ? error.message : say("unanswered"));
      }
    };
    const pause = typed !== undefined && drawnText.current !== undefined ? TYPING_PAUSE : 0;
    drawnText.current = current.text;
    const timer = setTimeout(() => void ask(), pause);
    return () => {
      clearTimeout(timer);
      asking.abort();
    };
  }, [current.text, parametersKey]);

  useEffect(() => (edited ? host.holdUnsaved() : undefined), [edited]);

  const failed = (error: unknown) => {
    if (error instanceof DocumentError) return setNotice({ kind: "said", message: say("notReadable", { reason: error.message }) });
    if (!(error instanceof Refusal)) return setNotice({ kind: "said", message: say("unanswered") });
    if (error.issues.length > 0) setIssues(error.issues);
    if (error.code === "ERR_DASHBOARD_VERSION_CONFLICT" && saved.version !== null) {
      if (typeof error.data.current === "number") return setNotice({ kind: "conflict", current: error.data.current });
      // Somebody removed it: what is held here is stored nowhere, and may take any name.
      setSaved({ text: "", version: null });
      return setNotice({ kind: "gone" });
    }
    setNotice({ kind: "said", message: error.code === "ERR_DASHBOARD_INVALID" ? say("notSaved") : error.message });
  };

  /** Shows a field and goes to it. */
  const point = (path: Path) => {
    setViewing(false);
    setSelected(panelPaths(current).findLast((panel) => panel.every((step, at) => path[at] === step)) ?? null);
    setTimeout(() => {
      const field = page.current?.querySelector<HTMLElement>(`[data-pointer="${CSS.escape(pointerOf(path))}"]`);
      for (let group = field?.closest("details"); group; group = group.parentElement?.closest("details")) group.open = true;
      field?.querySelector("textarea")?.focus();
    });
  };

  /** Creates the dashboard under its name, or under the first free one after it. */
  const createFree = async () => {
    const wanted = String(current.at(["name"]));
    for (let count = 1; ; count += 1) {
      const { text } = count === 1 ? current : underName(current, `${wanted}-${count}`);
      try {
        return { text, answer: await requests.create(text) };
      } catch (error) {
        if (count === MOST_NAMES || !(error instanceof Refusal && error.status === 409)) throw error;
      }
    }
  };

  const save = async (over: number | null | "free name" = saved.version) => {
    if (waiting.length > 0) {
      setNotice({ kind: "unread" });
      return point(waiting[0]!.path);
    }
    setSaving(true);
    try {
      const { text, answer } = over === "free name" ? await createFree() : { text: current.text, answer: over === null ? await requests.create(current.text) : await requests.save(saved.name!, over, current.text) };
      setSaved({ text, name: answer.dashboard, version: answer.version });
      if (typeof over !== "number") change({ savedAs: answer.dashboard });
      setNotice(undefined);
      announce(answer.changed ? say("savedAs", { version: answer.version }) : say("nothingChanged"));
      host.toast({ text: answer.changed ? say("savedAs", { version: answer.version }) : say("nothingChanged"), tone: "success" });
      host.notifyChanged(`${basePath}/dashboards`);
      if (typeof over !== "number") onCreated(answer.dashboard);
    } catch (error) {
      failed(error);
    } finally {
      setSaving(false);
    }
  };

  /** Asks before what is not saved is let go of. */
  const discarding = (go: () => void) => (edited ? setDialog({ discards: go }) : go());

  /** Reads what is stored now in place of what is held here. */
  const reopen = async () => {
    try {
      const next = openedOf(await requests.read(saved.name!));
      change({ replaced: next.document });
      setUnread(new Map());
      setSaved({ text: next.document.text, name: next.name, version: next.version });
      setIssues(next.issues);
      setSelected(null);
      setNotice(undefined);
    } catch (error) {
      failed(error);
    }
  };

  const restore = async (version: number) => {
    try {
      await requests.restore(saved.name!, version, saved.version!);
      await reopen();
      setDialog(undefined);
      announce(say("restored", { version }));
      host.toast({ text: say("restored", { version }), tone: "success" });
    } catch (error) {
      setDialog(undefined);
      failed(error);
    }
  };

  const remove = async () => {
    const name = saved.name!;
    setDialog(undefined);
    try {
      await requests.remove(name, saved.version!);
      host.notifyChanged(`${basePath}/dashboards`);
      host.toast({ text: say("removedDashboard", { name }), tone: "success" });
      setSaved({ text: current.text, version: null });
      setNotice({ kind: "said", message: say("removedDashboard", { name }) });
    } catch (error) {
      failed(error);
    }
  };

  const focusPanel = (panel: Path) => setTimeout(() => canvas.current?.querySelector<HTMLElement>(`[data-panel="${CSS.escape(pointerOf(panel))}"]`)?.focus());
  const wordsAt = (panel: Path) => panelWords(current.at(panel)) || kindWords(palette, String((current.at(panel) as { kind?: unknown })?.kind ?? ""));

  /** Puts a new panel where it was dropped, or after the one chosen. */
  const place = ({ kind, ...rest }: Record<string, unknown>, columns: number, wanted: string, title: string, at?: Drop) => {
    if (at && "into" in at) {
      edit((held) => held.remove(at.into).set(at.into, { kind, name: wanted, ...rest }), { select: at.into, say: say("placed", { title }) });
      return focusPanel(at.into);
    }
    const cell = selected && cellOf(selected);
    const list = at?.list ?? (cell ? cell.slice(0, -1) : ["cells"]);
    const index = at?.index ?? (cell ? Number(cell.at(-1)) + 1 : cellCount(current, ["cells"]));
    edit(
      (held) => {
        const named = { kind, name: freeName(held, list, wanted), title, ...rest };
        return held.insert(list, index, { columns, panel: named });
      },
      { select: [...list, index, "panel"], say: say("placed", { title }) },
    );
    focusPanel([...list, index, "panel"]);
  };

  /** Moves a panel to where it was dropped, or into a list chosen. */
  const move = (panel: Path, to: Drop) => {
    const cell = cellOf(panel);
    if (!cell) return;
    const title = wordsAt(panel);
    if ("into" in to) {
      if (cell.every((step, at) => to.into[at] === step)) return;
      edit((held) => held.moveInto(panel, cell, to.into), { select: null, say: say("moved", { title }) });
      return;
    }
    if (cell.every((step, at) => to.list[at] === step)) return;
    const [sameList, from] = [samePath(cell.slice(0, -1), to.list), Number(cell.at(-1))];
    // Where the panel stands once its old place is gone.
    const landed = sameList && from < to.index ? to.index - 1 : to.index;
    if (sameList && landed === from) return;
    const list = withoutItem(to.list, cell);
    const at: Path = [...list, landed, "panel"];
    let stands = panel;
    edit(
      (held) => {
        const moved = named(held.move(cell, to.list, to.index), at);
        stands = at;
        return moved;
      },
      { select: at, say: say("moved", { title }) },
    );
    focusPanel(stands);
  };

  /** Follows the pointer until it is let go of, over a place to drop or over none. */
  const follow = (event: ReactPointerEvent, dropped: (at: Drop | undefined, moved: boolean) => void) => {
    const [x, y] = [event.clientX, event.clientY];
    let moved = false;
    const over = (each: PointerEvent) => {
      moved ||= Math.hypot(each.clientX - x, each.clientY - y) > 5;
      if (moved) setDrop(dropAt(each.clientX, each.clientY));
    };
    const end = (each: PointerEvent) => {
      window.removeEventListener("pointermove", over);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      setDrop(undefined);
      dropped(moved ? dropAt(each.clientX, each.clientY) : undefined, moved);
    };
    const cancel = () => {
      window.removeEventListener("pointermove", over);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      setDrop(undefined);
    };
    window.addEventListener("pointermove", over);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
  };

  const actions: PanelActions = {
    select: setSelected,
    shift: (panel, by) => {
      const cell = cellOf(panel)!;
      const list = cell.slice(0, -1);
      const from = Number(cell.at(-1));
      if (from + by < 0 || from + by >= cellCount(current, list)) return announce(say("cannotMove"));
      move(panel, { list, index: by < 0 ? from - 1 : from + 2 });
    },
    resize: (panel, by) => {
      const cell = cellOf(panel)!;
      const columns = Math.min(12, Math.max(1, columnsOf(current.at(cell)) + by));
      edit((held) => held.set([...cell, "columns"], columns), { say: say("resized", { title: wordsAt(panel), columns }) });
    },
    duplicate: (panel) => {
      const cell = cellOf(panel)!;
      const [list, index] = [cell.slice(0, -1), Number(cell.at(-1)) + 1];
      const at: Path = [...list, index, "panel"];
      edit((held) => named(held.insert(list, index, held.at(cell)), at), { select: at, say: say("placed", { title: wordsAt(panel) }) });
      focusPanel(at);
    },
    remove: (panel) => {
      const cell = cellOf(panel)!;
      edit((held) => held.remove(cell), { select: null, say: say("removed", { title: wordsAt(panel) }) });
      canvas.current?.focus();
    },
    form: () => setTimeout(() => form.current?.querySelector<HTMLElement>("input, select, textarea")?.focus()),
    drag: (panel, event) => {
      event.preventDefault();
      follow(event, (at) => at && move(panel, at));
    },
  };

  const step = (direction: "undo" | "redo") => {
    change(direction);
    setSelected(null);
    announce(say(direction === "undo" ? "undone" : "redone"));
  };
  const panelIssues = useMemo(() => byPanel(current, issues), [current, issues]);
  const editing: Editing = { document: current, palette, issues, panelIssues, edit, unread, keep, say };
  const chosen = selected && isMapping(current.at(selected)) ? selected : null;
  const over = palette.datasets.find(({ key }) => key === dataset);
  const outside = panelIssues.get("") ?? [];
  /** What a field is called, after the panel it is of. */
  const fieldWords = ({ path, label }: (typeof waiting)[number]) => {
    const panel = panelPaths(current).findLast((each) => each.every((step, at) => path[at] === step));
    return panel ? `${wordsAt(panel)}: ${label}` : label;
  };

  const template = (each: (typeof CHART_TEMPLATES)[number], label: string, wanted: string) => {
    const panel = templatePanel(each, over);
    return (
      <button
        key={label}
        type="button"
        disabled={!panel}
        onPointerDown={(event) => panel && event.pointerType === "mouse" && follow(event, (at) => at && place(panel, each.columns, wanted, label, at))}
        onClick={() => panel && place(panel, each.columns, wanted, label)}
      >
        {label}
      </button>
    );
  };
  const nameOf = (text: string) => text.replace(/^template/, "").replace(/^./, (first) => first.toLowerCase());

  return (
    <EditingContext.Provider value={editing}>
      <div
        ref={page}
        className="telo-dashboard-editor"
        onKeyDown={(event) => {
          if (!(event.ctrlKey || event.metaKey) || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
          const key = event.key.toLowerCase();
          if (key !== "z" && key !== "y") return;
          event.preventDefault();
          step(key === "y" || event.shiftKey ? "redo" : "undo");
        }}
      >
        <div className="telo-dashboard-bar">
          <WordsField member="title" label={say("title")} />
          <WordsField member="name" label={say("name")} fixed={saved.version !== null} />
          <span className="telo-dashboard-buttons">
            <button type="button" disabled={held.past.length === 0} onClick={() => step("undo")}>
              {say("undo")}
            </button>
            <button type="button" disabled={held.future.length === 0} onClick={() => step("redo")}>
              {say("redo")}
            </button>
            <button type="button" aria-pressed={viewing} onClick={() => setViewing(!viewing)}>
              {say("preview")}
            </button>
            <button type="button" onClick={() => setDialog("text")}>
              {say("text")}
            </button>
            {saved.version !== null && (
              <>
                <button type="button" onClick={() => setDialog("history")}>
                  {say("history")}
                </button>
                <button type="button" onClick={() => setDialog("remove")}>
                  {say("remove")}
                </button>
              </>
            )}
            <button type="button" className="telo-dashboard-main" aria-disabled={saving || undefined} onClick={() => !saving && void save()}>
              {say("save")}
            </button>
            <span className="telo-dashboard-muted">{saved.version === null ? say("notSavedYet") : edited ? say("unsaved") : say("versionNumber", { version: saved.version })}</span>
          </span>
        </div>
        {notice && !(notice.kind === "unread" && waiting.length === 0) && (
          <div className="telo-dashboard-notice" role="alert">
            {notice.kind === "said" ? (
              <p>{notice.message}</p>
            ) : notice.kind === "gone" ? (
              <>
                <p>{say("gone")}</p>
                <button type="button" onClick={() => void save("free name")}>
                  {say("saveAsNew")}
                </button>
              </>
            ) : notice.kind === "unread" ? (
              <>
                <p>{say("unreadFields")}</p>
                <span className="telo-dashboard-buttons">
                  {waiting.map((each) => (
                    <button key={each.key} type="button" onClick={() => point(each.path)}>
                      {fieldWords(each)}
                    </button>
                  ))}
                </span>
              </>
            ) : (
              <>
                <p>{say("conflict")}</p>
                <span className="telo-dashboard-buttons">
                  <button type="button" onClick={() => void save(notice.current)}>
                    {say("saveOver", { version: notice.current })}
                  </button>
                  <button type="button" onClick={() => discarding(() => void reopen())}>
                    {say("openTheirs")}
                  </button>
                  <button type="button" onClick={() => setDialog("text")}>
                    {say("text")}
                  </button>
                </span>
              </>
            )}
            <button type="button" onClick={() => setNotice(undefined)}>
              {say("close")}
            </button>
          </div>
        )}
        {refusal && (
          <p className="telo-dashboard-issue" role="alert">
            {refusal}
          </p>
        )}
        {outside.map((issue, index) => (
          <p key={index} className="telo-dashboard-issue">
            <code>{issue.pointer}</code> {issue.message}
          </p>
        ))}
        <p className="telo-dashboard-announced" role="status">
          {announced}
        </p>
        {viewing ? (
          <div className="telo-dashboard-viewed">{preview && host.draw(preview.answer.children)}</div>
        ) : (
          <div className="telo-dashboard-workspace">
            <details className="telo-dashboard-side" open={wide}>
              <summary>{say("palette")}</summary>
              <label className="telo-dashboard-field">
                {say("dataset")}
                <Choice value={dataset} options={palette.datasets.map(({ key }) => key)} onChange={setDataset} />
              </label>
              <h3>{say("charts")}</h3>
              <div className="telo-dashboard-templates">
                {CHART_TEMPLATES.map((each) => template(each, say(each.name), nameOf(each.name)))}
                {catalogTemplates(palette).map((each) => template(each, `${say(each.name)} ${each.key}`, each.key))}
              </div>
              <h3>{say("panels")}</h3>
              <div className="telo-dashboard-templates">
                {PANEL_TEMPLATES.map((each) => template(each, say(each.name), nameOf(each.name)))}
                {palette.composites.map(({ key }) => template({ name: key, columns: 6, panel: { kind: "Dashboards.CompositePanel", composite: key } }, key, key))}
              </div>
            </details>
            <div ref={canvas} className="telo-dashboard-canvas" tabIndex={-1} aria-label={say("canvas")} role="region" onClick={() => setSelected(null)}>
              {preview && preview.pictures.above.length > 1 && <div>{host.draw(preview.pictures.above.slice(1))}</div>}
              <PanelGrid list={["cells"]} pictures={preview?.pictures} selected={chosen} drop={drop} actions={actions} />
            </div>
            <div ref={form} className="telo-dashboard-side telo-dashboard-inspector" role="region" aria-label={say("settings")}>
              {chosen ? <PanelForm key={pointerOf(chosen)} panel={chosen} onMove={move} onClose={() => (setSelected(null), focusPanel(chosen))} /> : <DashboardSettings />}
            </div>
          </div>
        )}
        {dialog === "history" && saved.version !== null && <VersionHistory requests={requests} name={saved.name!} current={saved.version} say={say} failed={(error) => (setDialog(undefined), failed(error))} onRestore={(version) => discarding(() => void restore(version))} onClose={() => setDialog(undefined)} />}
        {dialog === "text" && (
          <DocumentTextDialog
            held={current.text}
            name={String(current.at(["name"]) ?? "dashboard")}
            requests={requests}
            say={say}
            onApply={(next) => {
              setDialog(undefined);
              edit(() => next, { select: null });
            }}
            onClose={() => setDialog(undefined)}
          />
        )}
        {dialog === "remove" && (
          <QuestionDialog title={say("removeQuestion", { name: saved.name! })} detail={say("removeDetail")} no={say("cancel")} yes={say("remove")} onYes={() => void remove()} onNo={() => setDialog(undefined)} />
        )}
        {typeof dialog === "object" && "discards" in dialog && (
          <QuestionDialog title={say("discardQuestion")} detail={say("discardDetail")} no={say("keepEditing")} yes={say("discard")} onYes={() => (setDialog(undefined), dialog.discards())} onNo={() => setDialog(undefined)} />
        )}
        {typeof dialog === "object" && "dropsComments" in dialog && (
          <QuestionDialog title={say("commentsQuestion")} detail={say("commentsDetail")} no={say("cancel")} yes={say("changeAnyway")} onYes={() => (setDialog(undefined), dialog.dropsComments())} onNo={() => setDialog(undefined)} />
        )}
      </div>
    </EditingContext.Provider>
  );
}

/** How many of the things a chart draws a dataset has: figures, groups and times. */
const offers = ({ dimensions, measures }: PaletteDataset): number => [dimensions, measures, dimensions.filter(isTime)].filter((fields) => fields.length > 0).length;

const cellCount = (held: DashboardDocument, list: Path): number => {
  const cells = held.at(list);
  return Array.isArray(cells) ? cells.length : 0;
};

/** Where a list stands once an item before it is gone. */
function withoutItem(list: Path, item: Path): Path {
  const back = shifted(item, item.slice(0, -1), Number(item.at(-1)) + 1);
  const [holder, index] = [back.slice(0, -1), Number(back.at(-1))];
  if (list.length <= holder.length || !holder.every((step, at) => list[at] === step) || Number(list[holder.length]) <= index) return list;
  return [...holder, Number(list[holder.length]) - 1, ...list.slice(holder.length + 1)];
}

/** The dashboard's title or name, which are words; anything else is shown as its author wrote it. */
function WordsField({ member, label, fixed = false }: { member: "title" | "name"; label: string; fixed?: boolean }) {
  const { document, edit } = useEditing();
  const id = useId();
  const value = document.at([member]);
  return (
    <div className="telo-dashboard-field" data-pointer={`/${member}`}>
      <label htmlFor={id}>{label}</label>
      {value === undefined || typeof value === "string" ? (
        <input id={id} value={value ?? ""} readOnly={fixed} onChange={(event) => edit((held) => held.set([member], event.target.value), { typing: `/${member}` })} />
      ) : (
        <SourceField id={id} label={label} path={[member]} />
      )}
    </div>
  );
}

/** A panel given a name none beside it has. */
function named(held: DashboardDocument, panel: Path): DashboardDocument {
  const list = panel.slice(0, -2);
  const name = held.at([...panel, "name"]);
  if (typeof name !== "string") return held;
  const cells = held.at(list) as readonly unknown[];
  const others = cells.filter((cell, index) => index !== Number(panel.at(-2)) && isMapping(cell) && isMapping(cell.panel) && cell.panel.name === name);
  return others.length === 0 ? held : held.set([...panel, "name"], freeName(held, list, name));
}

/** The form of the panel chosen: its place on the grid, then what its kind takes. */
function PanelForm({ panel, onMove, onClose }: { panel: Path; onMove: (panel: Path, to: Drop) => void; onClose: () => void }) {
  const held = useEditing();
  const { document: current, palette, edit, say } = held;
  const cell = cellOf(panel);
  const kind = String((current.at(panel) as { kind?: unknown }).kind);
  const lists = cellLists(current).filter(({ path }) => !cell || !cell.every((step, at) => path[at] === step));
  const here = cell && pointerOf(cell.slice(0, -1));
  const listWords = ({ holder, tab }: CellList) => (holder === null ? say("wholeDashboard") : `${panelWords(current.at(holder))}${tab === undefined ? "" : ` · ${panelWords({ title: current.at([...holder, "tabs", tab, "title"]) }) || tab + 1}`}`);
  const size = (key: "columns" | "compactColumns", label: string) => (
    <label className="telo-dashboard-field">
      {label}
      <Choice value={String((current.at([...cell!, key]) as number | undefined) ?? 12)} options={Array.from({ length: 12 }, (_, index) => String(index + 1))} onChange={(next) => edit((document) => document.set([...cell!, key], Number(next)))} />
    </label>
  );
  return (
    <>
      <div className="telo-dashboard-panel-head">
        <h3>{kindWords(palette, kind)}</h3>
        <button type="button" onClick={onClose}>
          {say("done")}
        </button>
      </div>
      {cell && (
        <div className="telo-dashboard-place">
          {size("columns", say("columns"))}
          {size("compactColumns", say("compactColumns"))}
          {lists.length > 1 && (
            <label className="telo-dashboard-field">
              {say("placeIn")}
              <Choice
                value={here!}
                options={lists.map((list) => [pointerOf(list.path), listWords(list)] as const)}
                onChange={(next) => {
                  const list = lists.find(({ path }) => pointerOf(path) === next);
                  if (list) onMove(panel, { list: list.path, index: cellCount(current, list.path) });
                }}
              />
            </label>
          )}
        </div>
      )}
      <KindForm kind={kind} path={panel} without={kind === "Dashboards.RepeatPanel" ? ["panel"] : []} />
    </>
  );
}
