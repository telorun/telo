import { useStep } from "./control-size.js";
import { segment } from "./address-wire.js";
import { resolveBasePath, unresolvedFailure, type BasePath } from "./base-path.js";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode, type RefCallback } from "react";
import { createPortal } from "react-dom";
import { fillAttribute, ruleStyle, styleAttribute, type StyleRule } from "./bindings.js";
import { boundFilters, filterFailure, send } from "./collection.js";
import type { Binding } from "./delegated.js";
import { clockBindings, useClockOutcomes, useClockPlace } from "./clock-site.js";
import { failingRule } from "./enablement.js";
import { extendRoots, withoutRoots, type Roots } from "./scope.js";
import { notSentSpec, REQUEST_ERROR_SCHEMA } from "./ui-error.js";
import { useControl } from "./effective-controls.js";
import { DetailContext, openDestination, resolveDestination, useDestinationContext, type DetailSlot, type DestinationWire } from "./destination.js";
import { useHost, useHostStore } from "./host.js";
import { IconButton } from "./icon-button.js";
import type { InlineSite } from "./inline-field.js";
import { BUILT_IN_LAYOUTS, ContractLayout } from "./layouts/contract-layout.js";
import { TableLayout } from "./layouts/table-layout.js";
import { readMode, readPositions, useGroupValues, useListingReads, type GroupValues, type ListedRecord, type ReadView } from "./listing-engine.js";
import type { ListingReads, ReadPlan, ReadPosition } from "./listing-reads.js";
import { ErrorNode, Node, type SpecNode } from "./nodes.js";
import { MutationRunnerContext, type EffectSpec, type MutationCallSpec } from "./mutation-call.js";
import type { CollectionOptionsSpec } from "./option-source.js";
import { queryRoot } from "./query-root.js";
import { heldValues, RelatedContext, useRelatedLabels, type RelatedLabels } from "./related-labels.js";
import { useEndReached } from "./record-window.js";
import { FilterContext, ListingToolbarContext, RendererContext, RootsContext, underMount, VisibleContext } from "./renderer-context.js";
import { useChangesInSight, useSight } from "./sight.js";
import { useMutationCalls } from "./mutation-calls.js";
import { FormRecordsContext, useFormRoot } from "./form-records.js";
import { useRowActionsDisplay, type ActionsDisplay, type ActionsSetting } from "./row-actions-display.js";
import { anchorRef } from "./node-anchors.js";
import { Confirmation } from "./surface.js";
import { useSay, useText, type WireText } from "./texts.js";
import { useReloadEvery } from "./timed-reload.js";
import { errorSpec, UiError, type ErrorSpec } from "./ui-error.js";
import type { Written } from "./write-order.js";
import type { JsonSchema } from "./validation.js";

type Row = Record<string, unknown>;

/** A press a listing draws — its create button, a record's edit — as the page document carries it: where it goes, and the text naming it. */
interface PressSpec {
  to: DestinationWire;
  label: WireText;
}

/** A layout spec as the page document carries it: its `type`, its own keys and its read plan. */
export type LayoutSpec = { type: string; reads: ReadPlan } & Record<string, any>;

/** The listing's state and intents, as a layout draws them. Everything but
 *  the drawing is the listing's, whatever the layout. */
export interface ListingDrawing {
  /** The reads of the plan's product, in order. */
  reads: ReadView[];
  /** Under a grouping, the values a group is read for. */
  groups?: GroupValues;
  /** The period a spanned plan reads, once the layout has named one. */
  period?: { from: string; to: string };
  showPeriod(period: { from: string; to: string }): void;
  /** The records whose children a tree plan reads. */
  expanded: readonly string[];
  expand(key: string, open: boolean): void;
  /** The viewer's sort over the properties the collection sorts by: by a property, ascending then descending, or set outright. */
  sort: { value?: string; sortable: readonly string[]; sortBy(property: string): void; set(sort: string): void };
  /** Whether the listing is the direct content of a flush split view: its layout draws no frame of its own. */
  embedded: boolean;
  /** Whether the records are drawn page by page while in view: under `more` and `scroll`. */
  windowed: boolean;
  /** `loading` before any read answered, `error` when one failed, `empty` when none holds a record. */
  state: "loading" | "error" | "empty" | "idle";
  /** The node drawn where the records would be when the reads answer none. */
  empty: ReactNode;
  /** The scope a record is drawn in: `row` over the listing's own roots, typed by its model. */
  scopeOf(row: Row): Roots;
  /** The style names a record's element carries. */
  rowStyle(row: Row): string | undefined;
  /** Whether each record offers row actions, edit or delete. */
  hasActions: boolean;
  /** A record's row actions, edit and delete: as buttons or as a menu, as `actionsArea` says. */
  actions(record: ListedRecord): ReactNode;
  /** How the actions are drawn, and what a layout gives the element holding them so the room they have is judged. */
  actionsArea: { display: ActionsDisplay; ref: RefCallback<HTMLElement> };
  /** Where the record whose edit form opens in line draws it. */
  detail?: { key: string; ref: (element: HTMLElement | null) => void };
  /** Run the listing's create press with the property values the place proposes for the record, where it has one. */
  create?(values: Record<string, unknown>): void;
  /** Run the layout's move for a record, `to` the record as the gesture leaves it. */
  move(record: ListedRecord, to: Row): void;
  /** Whether the layout's move may run for a record now. */
  movable(record: ListedRecord): boolean;
  /** What a record's last move failed with; `null` when none did. */
  moveFailure(record: ListedRecord): ReactNode;
  /** The label a related record is shown with. */
  labels: RelatedLabels;
  /** What an inline field of a record needs: where its write goes and the record it edits. */
  inlineSite(record: ListedRecord): InlineSite;
}

export interface LayoutProps {
  spec: LayoutSpec;
  /** The listing node: its schema, key, relations and paging. */
  node: SpecNode;
  drawing: ListingDrawing;
}

/** What draws a layout of the spec's `type`: the table itself, every other this renderer draws through the layout contract. */
const layoutOf = (type: string): ComponentType<LayoutProps> | undefined =>
  type === "table" ? TableLayout : type === "component" || Object.hasOwn(BUILT_IN_LAYOUTS, type) ? ContractLayout : undefined;

/** The control loading a read's next page: pressed, or under `scroll` when it comes into view. */
export function LoadMore({ read, scroll }: { read: ReadView; scroll: boolean }) {
  const say = useSay();
  const step = useStep();
  const end = useEndReached(scroll, read.hasMore && !read.loading && read.failure === undefined, read.loadMore);
  if (!read.hasMore) return null;
  return (
    <button data-telo-part="load-more" data-size={step} type="button" ref={end} aria-busy={read.loading ? true : undefined} onClick={read.loadMore}>
      {say("loadMore")}
    </button>
  );
}

/**
 * Records of a collection, read under the listing's read plan and drawn by its
 * layout — by `compact` below the application's breakpoint, the listing's
 * state kept across the swap. Reading, paging, the viewer's sort, labels of
 * related records, invalidation, a timed reload, openers, row actions, delete
 * and the empty state are the listing's, whatever the layout. A templated
 * `basePath` resolves over the roots in scope; one that does not resolve reads
 * nothing and draws its failure. A listing naming a form reads its settled,
 * valid record as `form` in its filters and row actions, and reads nothing
 * until the form, placed on the page, first holds one. The records of a read the
 * viewer may no longer see go until it answers: alone among others, or, where
 * no other read holds a record, with the layout hidden and kept as it was.
 */
/** A record's edit button: the place drawing its label, so a label reading the clock is its own. */
function RowEdit({ press, scope, onPress }: { press: PressSpec; scope: Roots; onPress: (button: HTMLElement | null) => void }) {
  const text = useText();
  const step = useStep();
  useClockPlace([press.label], scope);
  return <IconButton size={step} part="row-edit" label={text(press.label, undefined, scope)} icon="edit" onClick={onPress} />;
}

export function Listing({ node, embedded = false }: { node: SpecNode; embedded?: boolean }) {
  const Icon = useControl("Icon");
  const step = useStep();
  const host = useHost();
  const say = useSay();
  const store = useHostStore();
  const { compact, prefix } = useContext(RendererContext);
  const filterParams = useContext(FilterContext);
  const sight = useSight();
  const roots = useContext(RootsContext);
  const lifted = useContext(ListingToolbarContext);
  const recordKey = node.key as string;
  const relations = node.relations as Record<string, CollectionOptionsSpec>;
  const spec = (compact && node.compact ? node.compact : node.layout) as LayoutSpec;
  const plan = spec.reads;
  const mode = readMode(spec.type, plan, node.paging);
  const query = useMemo(() => queryRoot(node.query as Record<string, JsonSchema>, host.location.search), [node.query, host.location.search]);
  const formId = (node.form ?? null) as string | null;
  const forms = useContext(FormRecordsContext);
  const followed = useFormRoot(formId);
  const form = followed?.record;
  // `form` is the listing's own: one naming no form withholds one bound around it.
  // The records are typed by the listing's own schema wherever `row` is laid over these roots.
  const rowRoots = useMemo(() => {
    const rest = withoutRoots(roots, ["form"]);
    return extendRoots(rest, formId === null ? { query } : { query, form }, { form: followed?.schema });
  }, [roots, query, formId, form, followed?.schema]);
  /** The scope a record is drawn in: `row` is one of the listing's records, typed by its model. */
  const scopeOf = (row: Row, more: Record<string, unknown> = {}, schemas: Record<string, unknown> = {}): Roots => extendRoots(rowRoots, { ...more, row }, { ...schemas, row: node.schema });
  // What the listing requests is its place: a filter, an address or a related source reading `clock` is requested again only when it comes to something else.
  const requestReads = useMemo(
    () => clockBindings([node.basePath, node.filters, Object.values(relations).map((source) => [source.basePath, source.filters])]),
    [node.basePath, node.filters, relations],
  );
  useClockOutcomes(requestReads, rowRoots);
  // A listing following a form reads nothing while the form is not on the page or has never held a valid record.
  const following = followed === undefined || form !== undefined;
  const base = resolveBasePath(node.basePath as BasePath, rowRoots, "'listing' basePath");
  const basePath = base.ok ? base.address : undefined;
  // Only drawn once the path resolves: nothing below is reached with none.
  const collectionPath = basePath ?? "";
  const keyOf = (row: Row) => String(row[recordKey]);

  const sorting = node.sort as { sortable: string[]; initial: string | null };
  const [chosen, setSort] = useState<string>();
  // The order the listing starts in is read until the viewer chooses another.
  const sort = chosen ?? sorting.initial ?? undefined;
  const [period, setPeriod] = useState<{ from: string; to: string }>();
  const [expanded, setExpanded] = useState<readonly string[]>([]);
  const [changes, setChanges] = useState(0);
  // While a filter the listing reads holds nothing, nothing is read.
  const bound = boundFilters(node.filters as Record<string, Binding> | undefined, rowRoots);
  const fixed = bound.kind === "params" ? bound.params : undefined;
  // A filter that fails to evaluate reads nothing and draws the failure.
  const unresolved = unresolvedFailure(base) ?? (bound.kind === "failure" ? filterFailure(bound) : undefined);
  const listing: ListingReads | undefined =
    following && fixed && basePath !== undefined
      ? { basePath, pageSize: node.pageSize, filters: fixed, bar: filterParams, ...(sort !== undefined ? { sort } : {}) }
      : undefined;
  /** The listing's own filters over the followed form as it is now. */
  const filtersNow = () => {
    const record = formId === null ? undefined : forms.now(formId);
    const now = record && boundFilters(node.filters as Record<string, Binding> | undefined, extendRoots(rowRoots, { form: record }, { form: followed?.schema }));
    return now?.kind === "params" ? now.params : undefined;
  };
  const groups = useGroupValues(host, prefix, listing, plan, relations, rowRoots, sight, changes, filtersNow);
  const positions: ReadPosition[] = readPositions(plan, groups, period, expanded);
  const reads = useListingReads({ host, prefix, listing, filtersNow, plan, mode, positions, keyOf, sight });

  // Matched by the path as it resolved: a write under another record's path reloads another listing.
  useChangesInSight(
    basePath === undefined ? undefined : (listener) => host.onChanged(basePath, listener),
    () => {
      reads.reload();
      setChanges((count) => count + 1);
    },
    [basePath],
  );
  useEffect(
    () => (basePath === undefined ? undefined : store.onWritten(basePath, (row) => Object.hasOwn(row, recordKey) && reads.patch(row))),
    [basePath, recordKey, reads.patch],
  );
  // Every read, the values grouped by and the facet requests over the source, on the timer.
  useReloadEvery(
    node.reloadEvery as number | undefined,
    sight.shown && listing !== undefined,
    () => reads.reads.some((read) => read.loading) || groups?.loading === true,
    () => {
      reads.reload();
      setChanges((count) => count + 1);
      if (basePath !== undefined) store.reread(basePath);
    },
  );

  // Every key of every record answered in this turn, by the relation that labels it.
  const records = reads.reads.flatMap((read) => read.records);
  const wanted: Record<string, unknown[]> = {};
  for (const property of Object.keys(relations)) wanted[property] = records.flatMap((record) => heldValues(record.row[property]));
  if (plan.groups?.relation !== undefined && groups) {
    (wanted[plan.groups.relation] ??= []).push(...groups.values.filter((value) => !value.option).map((value) => value.value));
  }
  const labels = useRelatedLabels(relations, wanted, rowRoots);

  const text = useText();
  const destinations = useDestinationContext();
  const runner = useContext(MutationRunnerContext);
  const [removing, setRemoving] = useState<ListedRecord>();
  // The record an inline surface is drawn under, and who is told where its place is.
  const [detailing, setDetailing] = useState<{ key: string; report: (element: HTMLElement | null) => void }>();
  const reported = useRef(detailing);
  reported.current = detailing;
  const detailRef = useCallback((element: HTMLElement | null) => reported.current?.report(element), []);
  const slotFor = useCallback(
    (row: Row): DetailSlot => ({
      show: (report) => {
        setDetailing({ key: String(row[recordKey]), report });
        return () => setDetailing(undefined);
      },
    }),
    [recordKey],
  );
  const [deleting, setDeleting] = useState(false);
  const [deleteFailure, setDeleteFailure] = useState<ErrorSpec>();
  // The delete in flight. Read on the press itself, which can arrive before
  // the disabled buttons are drawn.
  const writing = useRef(false);
  const itemPath = (key: string) => `${collectionPath}/${segment(key)}`;
  const itemUrl = (key: string) => underMount(prefix, itemPath(key));
  // The calls of the listing are made on its records: each names the record's address, and an answer reloads the listing.
  const onRecords = basePath === undefined ? undefined : { basePath, record: itemPath };
  // A record an action or a move answered with is drawn from that answer.
  const rowActions = useMutationCalls(node.rowActions as MutationCallSpec[], rowRoots, (result, key) => succeeded(result, key), undefined, undefined, onRecords);
  const succeeded = (result: Record<string, unknown> | undefined, key: string) => {
    if (basePath !== undefined && result && Object.hasOwn(result, recordKey) && String(result[recordKey]) === key) store.written(basePath, result);
  };
  // The layout's move, run as a call over `row` and `to`.
  const moves = useMutationCalls(spec.move ? [spec.move as MutationCallSpec] : [], rowRoots, succeeded, undefined, undefined, onRecords);
  const creates = (node.create ?? undefined) as PressSpec | undefined;
  const edits = (node.edit ?? undefined) as PressSpec | undefined;
  // The create button is the listing's own: it draws its label.
  useClockPlace([creates?.label], extendRoots(rowRoots, { values: {} }, { values: node.schema }));
  const hasActions = (node.rowActions as MutationCallSpec[]).length > 0 || edits !== undefined || Boolean(node.delete);
  const shownActions = useRowActionsDisplay(
    node.rowActionsDisplay as ActionsSetting,
    `${records.map((record) => record.key).join("\u0000")}|${(node.rowActions as MutationCallSpec[]).length}|${edits ? 1 : 0}|${node.delete ? 1 : 0}`,
  );

  /** Go where a press of the listing leads: over the roots in scope — and the record's, where it is one's. */
  const press = (spec: PressSpec, roots: Readonly<Record<string, unknown>>, opener: HTMLElement | null, detail?: DetailSlot) => {
    const destination = resolveDestination(spec.to, roots, "'press' to");
    if (destination === undefined) return;
    openDestination(destination.to, { ...destinations, address: destination.address }, { naming: text(spec.label, undefined, roots), opener, detail });
  };
  const edit = (record: ListedRecord, button: HTMLElement | null) => edits && press(edits, scopeOf(record.row), button, slotFor(record.row));

  const confirmDelete = (record?: ListedRecord) => {
    setDeleteFailure(undefined);
    setRemoving(record);
  };

  /** A refused delete stays in its dialog, as a form's failure stays in the
   *  form: the records are as they were. The delete is sent in the
   *  application's write order, naming the record. */
  const remove = async (record: ListedRecord) => {
    if (writing.current || rowActions.busy(record.key)) return;
    writing.current = true;
    setDeleting(true);
    setDeleteFailure(undefined);
    const effects = node.delete as { onSuccess: EffectSpec[]; onFailure: EffectSpec[] };
    const env = { host, prefix, say, destinations, naming: say("delete") };
    const path = itemPath(record.key);
    let written: Written<{ failure: ErrorSpec; status?: number } | undefined>;
    try {
      written = await runner.order.submit({ method: "DELETE", target: path, invalidates: [], record: path, also: [collectionPath] }, async () => {
        try {
          const response = await send(host, itemUrl(record.key), { method: "DELETE" });
          return { status: response.status, value: undefined };
        } catch (error) {
          const status = error instanceof UiError ? error.status : undefined;
          return { status, value: { failure: errorSpec(error, "ERR_UI_REQUEST_FAILED"), status } };
        }
      });
    } finally {
      writing.current = false;
      setDeleting(false);
    }
    const failed = written.sent ? written.value : { failure: notSentSpec(say) };
    if (failed !== undefined) {
      setDeleteFailure(failed.failure);
      runner.run(effects.onFailure, scopeOf(record.row, { error: failed.failure }, { error: REQUEST_ERROR_SCHEMA }), env);
      // A record changed since it was read: the listing reads it again.
      if (failed.status === 412) host.notifyChanged(collectionPath);
      return;
    }
    setRemoving(undefined);
    runner.run(effects.onSuccess, scopeOf(record.row), env);
  };

  // The records the viewer may no longer see, by key: every one where the values they are grouped by were refused.
  const inSight = new Set(reads.reads.flatMap((read) => (read.withdrawn ? [] : read.records.map((record) => record.key))));
  const goneKeys = reads.reads.flatMap((read) => (read.withdrawn ? read.records.map((record) => record.key) : [])).filter((key) => !inSight.has(key));
  const everyGone = groups?.withdrawn === true;
  // A question about one closes; once sent, it stays to tell what came of it.
  useEffect(() => {
    const gone = (key: string) => everyGone || goneKeys.includes(key);
    rowActions.dismiss(gone);
    moves.dismiss(gone);
    if (removing && !deleting && deleteFailure === undefined && gone(removing.key)) setRemoving(undefined);
  }, [everyGone, goneKeys.join("\u0000")]);

  // A record's answers last while its key is read, seen or not.
  const shownKeys = reads.reads.length > 0 && reads.reads.every((read) => read.answered) ? records.map((record) => record.key).join("\u0000") : undefined;
  useEffect(() => {
    if (shownKeys !== undefined) rowActions.retain(new Set(shownKeys === "" ? [] : shownKeys.split("\u0000")));
  }, [shownKeys]);

  // No read the viewer may see holds a record: the layout is hidden with what it holds, behind the failure.
  const holding = reads.reads.filter((read) => read.records.length > 0);
  const refused = reads.reads.find((read) => read.withdrawn);
  const away = refused !== undefined && (holding.length > 0 ? holding : reads.reads).every((read) => read.withdrawn);
  const failure = (refused ?? reads.reads.find((read) => read.failure))?.failure ?? groups?.failure;
  const answered = reads.reads.length > 0 && reads.reads.every((read) => read.answered);
  const state = failure ? "error" : !answered && reads.reads.some((read) => read.loading) ? "loading" : records.length === 0 ? "empty" : "idle";
  const drawing: ListingDrawing = {
    // Behind the failure each read is as it was, the failure drawn once; beside others, a refused one holds no record.
    reads: reads.reads.map((read) => (away ? { ...read, failure: undefined } : read.withdrawn ? { ...read, records: [], blocks: [] } : read)),
    embedded,
    ...(groups ? { groups } : {}),
    ...(period ? { period } : {}),
    showPeriod: (next) => setPeriod((held) => (held?.from === next.from && held.to === next.to ? held : next)),
    expanded,
    expand: (key, opening) => setExpanded((held) => (opening ? (held.includes(key) ? held : [...held, key]) : held.filter((each) => each !== key))),
    sort: {
      ...(sort !== undefined ? { value: sort } : {}),
      sortable: sorting.sortable,
      sortBy: (property) => setSort(sort === property ? `-${property}` : property),
      set: setSort,
    },
    windowed: mode === "more",
    state,
    empty: <Node node={node.empty} />,
    scopeOf,
    rowStyle: (row) => styleAttribute(ruleStyle(node.rowStyle as StyleRule | undefined, scopeOf(row))),
    hasActions,
    actionsArea: { display: shownActions.display, ref: shownActions.area },
    actions: (record) =>
      shownActions.display === "menu" ? (
        rowActions.menuCell(record.row, record.key, deleting, {
          reads: [edits?.label],
          // Made where the menu is drawn, so a label reading the clock is the menu's own place.
          entries: (scope) => [
            ...(edits ? [{ key: "edit", label: text(edits.label, undefined, scope), run: (button: HTMLElement) => edit(record, button) }] : []),
            ...(node.delete
              ? [{ key: "delete", label: say("delete"), disabled: rowActions.busy(record.key), run: () => confirmDelete(record) }]
              : []),
          ],
        })
      ) : (
        <>
          {rowActions.cell(record.row, record.key, deleting)}
          {edits && <RowEdit press={edits} scope={scopeOf(record.row)} onPress={(button) => edit(record, button)} />}
          {node.delete && (
            <IconButton
              size={step}
              part="row-delete"
              label={say("delete")}
              icon="delete"
              disabled={rowActions.busy(record.key)}
              onClick={() => rowActions.busy(record.key) || confirmDelete(record)}
            />
          )}
        </>
      ),
    ...(detailing !== undefined ? { detail: { key: detailing.key, ref: detailRef } } : {}),
    ...(creates ? { create: (values: Row) => press(creates, extendRoots(rowRoots, { values }, { values: node.schema }), null) } : {}),
    move: (record, to) => moves.press(0, record.row, record.key, { to }),
    movable: (record) => spec.move !== undefined && !moves.busy(record.key) && failingRule((spec.move as MutationCallSpec).enabled, scopeOf(record.row)) === undefined,
    moveFailure: (record) => moves.failure(0, record.key),
    labels,
    inlineSite: (record) => ({
      collectionPath,
      recordPath: itemPath(record.key),
      schema: node.schema as JsonSchema,
      update: (node.update ?? {}) as JsonSchema,
      scope: scopeOf(record.row),
      row: record.row,
      written: (result) => succeeded(result, record.key),
    }),
  };

  const Layout = layoutOf(spec.type);
  // A plan with no dimension is one read, and its paging is the listing's own.
  const single = plan.groups === undefined && plan.span === undefined && plan.parent === undefined ? reads.reads[0] : undefined;
  if (unresolved) {
    return (
      <div ref={anchorRef(node)} data-telo-part="listing" data-size={step} data-state="error" data-fill={fillAttribute(node)} data-style={styleAttribute(node.style)}>
        <ErrorNode error={unresolved} />
      </div>
    );
  }
  const createButton = creates && (
    <button data-telo-part="listing-create" data-size={step} type="button" onClick={(event) => press(creates, extendRoots(rowRoots, { values: {} }, { values: node.schema }), event.currentTarget)}>
      <Icon name="add" />
      {text(creates.label, undefined, extendRoots(rowRoots, { values: {} }, { values: node.schema }))}
    </button>
  );
  const pager = single?.pager;
  const showCount = (node.show as { count: boolean }).count;
  const rows = single?.records.length ?? 0;
  return (
    <div ref={anchorRef(node)} data-telo-part="listing" data-size={step} data-state={state} data-fill={fillAttribute(node)} data-style={styleAttribute(node.style)}>
      {createButton && (lifted === undefined ? <div data-telo-part="listing-toolbar">{createButton}</div> : lifted && createPortal(createButton, lifted))}
      <ListingToolbarContext.Provider value={undefined}>
        <div data-telo-part="listing-main" ref={shownActions.container}>
          {away && failure && <ErrorNode error={failure} />}
          {!away && single?.failure && !single.kept ? (
            <ErrorNode error={single.failure} />
          ) : !Layout ? (
            <ErrorNode error={{ type: "error", code: "ERR_UI_NODE_INVALID", message: `This renderer does not draw a '${spec.type}' layout.` }} />
          ) : (
            <div style={{ display: away ? "none" : "contents" }}>
              <VisibleContext.Provider value={sight.shown && !away}>
                <RelatedContext.Provider value={{ relations, labels }}>
                  <DetailContext.Provider value={slotFor}>
                    <RootsContext.Provider value={rowRoots}>
                      <Layout spec={spec} node={node} drawing={drawing} />
                    </RootsContext.Provider>
                  </DetailContext.Provider>
                </RelatedContext.Provider>
              </VisibleContext.Provider>
            </div>
          )}
          {!away && single?.failure && single.kept && <ErrorNode error={single.failure} />}
          {Object.values(labels.failures).map((each, index) => (
            <ErrorNode key={index} error={each} />
          ))}
          {single && !away && (
            <div data-telo-part="pager">
              {showCount && (
                <span data-telo-part="pager-status">
                  {single.total === undefined
                    ? ""
                    : rows === 0
                      ? say("pagerEmpty", { total: single.total })
                      : say("pagerRange", { first: (pager?.start ?? 0) + 1, last: (pager?.start ?? 0) + rows, total: single.total })}
                </span>
              )}
              {pager ? (
                <>
                  <IconButton size={step} part="pager-prev" label={say("previousPage")} icon="previous" disabled={!pager.hasPrevious} onClick={pager.previous} />
                  <IconButton size={step} part="pager-next" label={say("nextPage")} icon="next" disabled={!pager.hasNext} onClick={pager.next} />
                </>
              ) : (
                // A layout of the contract draws its own "Load more"; the table's is the listing's.
                spec.type === "table" && <LoadMore read={single} scroll={node.paging === "scroll"} />
              )}
            </div>
          )}
        </div>
      </ListingToolbarContext.Provider>
      {rowActions.dialog}
      {moves.dialog}
      {removing && (
        <Confirmation
          title={say("deleteRowQuestion")}
          description={say("deleteRowDetail")}
          confirm={say("delete")}
          cancel={say("cancel")}
          busy={deleting}
          failure={deleteFailure}
          onConfirm={() => remove(removing)}
          onClose={() => confirmDelete()}
        />
      )}
    </div>
  );
}
