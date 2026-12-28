import { useStep } from "../control-size.js";
import { useContext, useMemo, type ComponentType, type ReactNode } from "react";
import type { LayoutGroup, LayoutLevel, LayoutProps, LayoutRecord } from "../../contract/ui-react-layouts.js";
import { clockBindings, outcomeKey, useClockSite } from "../clock-site.js";
import { evaluate, readsRoot, type Binding } from "../delegated.js";
import { ValueError } from "../value-error.js";
import { LoadedComponent } from "../component.js";
import { InlineField, inlineShown } from "../inline-field.js";
import type { Field } from "../record-fields.js";
import { useViewer } from "../current-location.js";
import { DetailContext, leadOf, openDestination, resolveDestination, useDestinationContext } from "../destination.js";
import type { LayoutProps as DrawnLayout } from "../listing.js";
import type { ListedRecord, ReadView } from "../listing-engine.js";
import { Node, type SpecNode } from "../nodes.js";
import { optionOf, type OptionSourceSpec } from "../option-source.js";
import { Press, type PressSpec } from "../press.js";
import { anyLeadsHere, drawnLeads } from "../record-selection.js";
import { heldValues } from "../related-labels.js";
import { RecordLinkContext, RendererContext, RootsContext } from "../renderer-context.js";
import type { Roots } from "../scope.js";
import { labelFor, useSay, useText, type WireText } from "../texts.js";
import { BoardLayout } from "./board-layout.js";
import { CalendarLayout } from "./calendar-layout.js";
import { CardsLayout } from "./cards-layout.js";
import { ListLayout } from "./list-layout.js";
import { TimelineLayout } from "./timeline-layout.js";
import { TreeLayout } from "./tree-layout.js";

/** The built-in layouts of `ui_react_layouts-2`, by the spec's `type`. */
export const BUILT_IN_LAYOUTS: Readonly<Record<string, ComponentType<LayoutProps>>> = {
  list: ListLayout,
  cards: CardsLayout,
  board: BoardLayout,
  calendar: CalendarLayout,
  timeline: TimelineLayout,
  tree: TreeLayout,
};

/** A layout's per-record content: its node, drawn over the record. */
function RecordContent({ node, scope }: { node: SpecNode; scope: Roots }) {
  return (
    <RootsContext.Provider value={scope}>
      <RecordLinkContext.Provider value="all">
        <Node node={node} />
      </RecordLinkContext.Provider>
    </RootsContext.Provider>
  );
}

const rowBound = (binding: Binding) => readsRoot(binding, "row");

/**
 * A listing's state as the layout contract hands it to a layout — built-in or
 * a module's component — and its intents routed back to the listing.
 */
export function ContractLayout({ spec, node, drawing }: DrawnLayout): ReactNode {
  const roots = useContext(RootsContext);
  const viewer = useViewer();
  const destinations = useDestinationContext();
  const detailOf = useContext(DetailContext);
  const { lang } = useContext(RendererContext);
  const step = useStep();
  const say = useSay();
  const text = useText();
  const plan = spec.reads;
  const relations = node.relations as Record<string, OptionSourceSpec>;
  const schema = node.schema as { properties?: Record<string, { title?: unknown }> };
  const component = spec.type === "component";
  // A component layout takes no inline fields; every built-in one draws them ahead of the row actions.
  const inline = component ? [] : ((spec.fields ?? []) as Field[]);
  const press = (node.press ?? null) as PressSpec | null;
  /** The record press over a record: where it leads, when its address resolves. */
  const pressed = (row: Record<string, unknown>) => (press === null ? undefined : resolveDestination(press.to, drawing.scopeOf(row), "'press' to"));
  const bindings = component ? (spec.props as Record<string, Binding>) : {};
  /** Whether the record leads where the viewer is: its press, and the links its content draws, which a component layout draws itself. */
  const selectedOf = (listed: ListedRecord): boolean => {
    const destination = pressed(listed.row);
    const leads = destination === undefined ? [] : [leadOf(destination)];
    return anyLeadsHere(component ? leads : [...leads, ...drawnLeads(spec.content, drawing.scopeOf(listed.row), relations)], viewer);
  };
  // This layout is one place: its props, and what it draws of each record from the values reading `clock`.
  const propReads = useMemo(() => {
    const fixed: Binding[] = [];
    const perRecord: Binding[] = [];
    for (const binding of Object.values(bindings)) (rowBound(binding) ? perRecord : fixed).push(...clockBindings(binding));
    return { fixed, perRecord };
  }, [spec.props]);
  const styled = useMemo(() => clockBindings(node.rowStyle).length > 0, [node.rowStyle]);
  const pressReads = useMemo(() => clockBindings(press?.to).length > 0, [press]);
  const moves = useMemo(() => clockBindings((spec.move as { enabled?: unknown } | undefined)?.enabled).length > 0, [spec.move]);
  // The mark of a selected record is drawn by the layout, from the `to` and `visible` of the links its content holds.
  const selects = useMemo(() => !component && clockBindings(spec.content).length > 0, [component, spec.content]);
  const inlineReads = useMemo(() => clockBindings(inline.map((field) => field.visible)).length > 0, [spec.fields]);
  useClockSite(propReads.fixed.length + propReads.perRecord.length > 0 || styled || pressReads || moves || selects || inlineReads, () => {
    const parts = [outcomeKey(propReads.fixed, roots)];
    for (const listed of drawing.reads.flatMap((read) => read.records)) {
      parts.push(
        [
          outcomeKey(propReads.perRecord, drawing.scopeOf(listed.row)),
          styled ? drawing.rowStyle(listed.row) : "",
          pressReads ? pressed(listed.row)?.address : "",
          moves ? drawing.movable(listed) : "",
          selects ? selectedOf(listed) : "",
          inlineReads ? shownInline(listed).map((field) => field.property).join(",") : "",
        ].join("\u0002"),
      );
    }
    return parts.join("\u0001");
  });

  // The props a built-in layout is given: its own keys once, its content per record.
  let propsFailed = false;
  const fixed: Record<string, unknown> = component
    ? Object.fromEntries(
        Object.entries(bindings)
          .filter(([, binding]) => !rowBound(binding))
          .flatMap(([name, binding]) => {
            const read = evaluate(binding, roots);
            if (read.kind === "failure") propsFailed = true;
            return read.kind === "value" ? [[name, read.value]] : [];
          }),
      )
    : {
        windowed: drawing.windowed,
        embedded: drawing.embedded,
        pageSize: node.pageSize,
        recordKey: node.key,
        ...(spec.size !== undefined ? { size: spec.size } : {}),
        ...(spec.frame !== undefined ? { frame: spec.frame } : {}),
        ...(spec.period !== undefined ? { period: spec.period } : {}),
        ...(spec.scale !== undefined ? { scale: spec.scale } : {}),
        ...(plan.groups ? { group: plan.groups.property } : {}),
        ...(plan.span ? { start: plan.span.start, format: plan.span.format, ...(plan.span.end !== undefined ? { end: plan.span.end } : {}) } : {}),
        ...(plan.parent !== undefined ? { parent: plan.parent } : {}),
      };
  const perRecord = (row: Record<string, unknown>): Record<string, unknown> => {
    if (!component) {
      const title = plan.parent !== undefined && relations[plan.parent] ? optionOf(relations[plan.parent], row, say, roots)?.label : undefined;
      return { content: <RecordContent node={spec.content as SpecNode} scope={drawing.scopeOf(row)} />, ...(title !== undefined ? { title } : {}) };
    }
    const props: Record<string, unknown> = {};
    for (const [name, binding] of Object.entries(bindings)) {
      if (!rowBound(binding)) continue;
      const read = evaluate(binding, drawing.scopeOf(row));
      // A prop that fails is absent for that record.
      if (read.kind === "value") props[name] = read.value;
    }
    return props;
  };

  /** The inline fields drawn for a record: those whose condition holds over it. */
  const shownInline = (listed: ListedRecord): Field[] => {
    if (inline.length === 0) return [];
    const site = drawing.inlineSite(listed);
    return inline.filter((field) => inlineShown(field, site));
  };

  const record = (listed: ListedRecord): LayoutRecord => {
    const labels: Record<string, string> = {};
    for (const property of Object.keys(relations)) {
      const known = heldValues(listed.row[property]).map((value) => drawing.labels.label(property, value)?.label);
      if (known.length > 0 && known.every((label) => label !== undefined)) labels[property] = known.join(", ");
    }
    const style = drawing.rowStyle(listed.row);
    const failure = drawing.moveFailure(listed);
    const fields = shownInline(listed);
    const site = fields.length > 0 ? drawing.inlineSite(listed) : undefined;
    return {
      key: listed.key,
      row: listed.row,
      props: perRecord(listed.row),
      labels,
      press: press === null ? null : <Press press={press} roots={drawing.scopeOf(listed.row)} />,
      actions:
        site !== undefined || drawing.hasActions || failure !== null ? (
          <>
            {site !== undefined && (
              <div data-telo-part="row-fields">
                {fields.map((field) => (
                  <InlineField key={field.property} field={field} site={site} />
                ))}
              </div>
            )}
            {(drawing.hasActions || failure !== null) && (
              <div data-telo-part="row-actions" data-display={drawing.actionsArea.display} ref={drawing.actionsArea.ref}>
                {drawing.hasActions && drawing.actions(listed)}
                {failure}
              </div>
            )}
          </>
        ) : null,
      ...(drawing.detail?.key === listed.key ? { detail: <div data-telo-part="listing-detail" ref={drawing.detail.ref} /> } : {}),
      ...(style !== undefined ? { style } : {}),
      // The press is the renderer's to judge; a component layout draws the links of its content itself.
      selected: selectedOf(listed),
      movable: drawing.movable(listed),
    };
  };
  const level = (read: ReadView | undefined): LayoutLevel => ({
    records: (read?.records ?? []).map(record),
    ...(read?.total !== undefined ? { total: read.total } : {}),
    hasMore: read?.hasMore ?? false,
    loading: read?.loading ?? true,
    ...(read?.failure ? { error: { code: read.failure.code, message: read.failure.message } } : {}),
  });
  /** A read with, under a `parent` plan, the children of every record expanded beneath it, at any depth. */
  const withChildren = (read: ReadView | undefined, group: string | undefined): LayoutLevel => {
    if (plan.parent === undefined) return level(read);
    const children: Record<string, LayoutLevel> = {};
    for (const each of drawing.reads) {
      if (each.position.parent !== undefined && each.position.group === group) children[each.position.parent] = level(each);
    }
    return { ...level(read), children };
  };
  const outermost = (group?: string) => drawing.reads.find((read) => read.position.group === group && read.position.parent === undefined);

  let top: LayoutLevel;
  let groups: LayoutGroup[] | undefined;
  if (plan.groups && drawing.groups) {
    const labels = plan.groups.labels;
    groups = drawing.groups.values.map((value) => {
      const own = withChildren(outermost(value.sent), value.sent);
      const written = labelFor(labels, value.value);
      const label = value.option?.label ?? (written !== undefined ? text(written) : value.value === null || value.value === undefined ? say("none") : String(value.value));
      const count = outermost(value.sent)?.withdrawn ? undefined : own.total ?? value.count;
      return { ...own, value: value.value, label, heading: count === undefined || !(node.show as { count: boolean }).count ? label : say("valueCount", { label, count }) };
    });
    top = {
      records: groups.flatMap((group) => group.records),
      hasMore: drawing.groups.hasMore,
      loading: drawing.groups.loading,
      ...(drawing.groups.failure ? { error: { code: drawing.groups.failure.code, message: drawing.groups.failure.message } } : {}),
    };
  } else {
    top = withChildren(outermost(), undefined);
  }

  const failed = drawing.reads.find((read) => read.failure)?.failure;
  const props: LayoutProps = {
    ...top,
    size: step,
    ...(drawing.state === "loading" ? { loading: true } : {}),
    ...(top.error === undefined && failed ? { error: { code: failed.code, message: failed.message } } : {}),
    props: fixed,
    ...(groups ? { groups } : {}),
    ...(plan.span ? { span: drawing.period ?? null } : {}),
    ...(plan.parent !== undefined ? { expanded: [...drawing.expanded] } : {}),
    sort: {
      ...(drawing.sort.value !== undefined ? { value: drawing.sort.value } : {}),
      sortable: drawing.sort.sortable.map((property) => {
        const title = schema.properties?.[property]?.title;
        // A model's title is its text, or a translated record where the page translated it.
        return { property, label: typeof title === "string" ? title : title && typeof title === "object" ? text(title as WireText) : property };
      }),
    },
    paging: node.paging === "scroll" ? "scroll" : "more",
    empty: drawing.empty,
    can: { open: press !== null, create: drawing.create !== undefined, move: spec.move !== undefined },
    words: { loadMore: say("loadMore"), moveTo: say("moveTo"), none: say("none"), newRecord: say("newRecord") },
    lang,
    onEndReached: (at) => {
      if (at?.parent !== undefined) {
        return drawing.reads.find((read) => read.position.parent === at.parent && (at.group === undefined || read.position.group === sentOf(at.group)))?.loadMore();
      }
      if (at && "group" in at) return outermost(sentOf(at.group))?.loadMore();
      if (plan.groups) return drawing.groups?.more();
      outermost()?.loadMore();
    },
    onPeriodChange: (period) => drawing.showPeriod(period),
    onExpand: (key, open) => drawing.expand(key, open),
    onOpen: (key) => {
      if (press === null) return;
      const held = drawing.reads.flatMap((read) => read.records).find((each) => each.key === key);
      const destination = held && pressed(held.row);
      if (held === undefined || destination === undefined) return;
      openDestination(destination.to, { ...destinations, address: destination.address }, {
        naming: text(press.label, undefined, drawing.scopeOf(held.row)),
        detail: detailOf?.(held.row),
      });
    },
    onSortChange: (sort) => drawing.sort.set(sort),
    onMove: (key, to) => {
      const held = drawing.reads.flatMap((read) => read.records).find((each) => each.key === key);
      if (held) drawing.move(held, { ...held.row, ...to });
    },
    onCreate: (values) => {
      const own = [plan.groups?.property, plan.span?.start, plan.span?.end, plan.parent].filter((name) => name !== undefined);
      drawing.create?.(Object.fromEntries(Object.entries(values).filter(([name]) => own.includes(name))));
    },
  };

  // A layout whose fixed props fail is replaced by the value-error part.
  if (propsFailed) return <ValueError />;
  if (component) {
    return <LoadedComponent module={spec.module} name={spec.export} stylesheets={spec.stylesheets} props={props as unknown as Record<string, unknown>} />;
  }
  const Layout = BUILT_IN_LAYOUTS[spec.type];
  return <Layout {...props} />;
}

/** A group's value as its read sends it. */
const sentOf = (value: unknown): string => String(value);
