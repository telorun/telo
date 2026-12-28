/*!
 * Third-party code bundled into the chart renderer's chunk, used under these licences.
 *
 * d3-array, d3-color, d3-format, d3-geo, d3-interpolate, d3-scale, d3-time, d3-time-format and internmap, ISC
 *
 * Copyright 2010-2026 Mike Bostock
 *
 * Permission to use, copy, modify, and/or distribute this software for any purpose
 * with or without fee is hereby granted, provided that the above copyright notice
 * and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
 * REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
 * FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
 * INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
 * OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
 * TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
 * THIS SOFTWARE.
 *
 * GeographicLib (in d3-geo), MIT
 *
 * Copyright 2008-2012 Charles Karney
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of
 * this software and associated documentation files (the "Software"), to deal in
 * the Software without restriction, including without limitation the rights to
 * use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software is furnished to do so,
 * subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
 * FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.  IN NO EVENT SHALL THE AUTHORS OR
 * COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
 * IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
 * CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
import { prepareChart, type ChartInput, type ChartScene, type PreparedChart, type RowsInput } from "@telorun/visualization";
import { Suspense, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { clockSeconds } from "../ambient-roots.js";
import { fillAttribute, styleAttribute } from "../bindings.js";
import { useClockSite } from "../clock-site.js";
import { useButtonStep } from "../control-size.js";
import { readsAny, reportUnusable, type Binding, type Outcome } from "../delegated.js";
import { openDestination, resolveDestination, useDestinationContext, type ResolvedDestination } from "../destination.js";
import { useStartingParameters } from "../form-records.js";
import { useHost } from "../host.js";
import { IconButton } from "../icon-button.js";
import { extendRoots, metaOf, type Roots } from "../scope.js";
import { linkAddress } from "../link-address.js";
import { anchorRef } from "../node-anchors.js";
import { ErrorNode } from "../nodes.js";
import { RendererContext, RootsContext } from "../renderer-context.js";
import { RowMenu } from "../row-menu.js";
import { formatText, TextsContext, useSay } from "../texts.js";
import { errorSpec, type ErrorSpec } from "../ui-error.js";
import { ValueError } from "../value-error.js";
import { download, fileName, tablesAsCsv } from "./chart-download.js";
import { filesFor, useFiles } from "./chart-files.js";
import { ChartHeading, saidOf, useChartName } from "./chart-heading.js";
import { chartWords, fileKey, filesOf, fitted, loadedFrom, previousOf, readPart, rowsOf, type FileRef } from "./chart-input.js";
import { useOutcomes, useRootsRead } from "./chart-outcomes.js";
import { refusalOf, settled } from "./chart-parameters.js";
import { ChartPlot } from "./chart-plot.js";
import { inForce, placeable, withParameters } from "./chart-selection.js";
import { chartReads, rowBindings, type ChartNodeSpec, type ChartRows } from "./chart-spec.js";
import { ChartWaiting } from "./chart-waiting.js";
import { Swatch } from "./chart-swatch.js";
import { useSurroundings, widthsOf, type ChartPaint } from "./chart-surroundings.js";
import { ChartLines, tablesOf } from "./chart-table.js";
import { sceneFile } from "./scene-markup.js";

/** The last entries of the legend, those the engine had no room for; none where the chart draws no legend at all. */
function unplacedEntries({ children, legend: { entries } }: ChartScene): ChartScene["legend"]["entries"] {
  const legend = children.find((node) => node.type === "group" && node.part === "legend");
  if (legend?.type !== "group") return [];
  return entries.slice(legend.children.filter((node) => node.type === "group" && node.part === "legend-entry").length);
}

/** Stands for a member the node does not have. */
const NULL: Binding = { value: null };
const given = (outcome: Outcome): unknown => (outcome.kind === "value" ? (outcome.value ?? undefined) : undefined);

type Attempt<T> = { value: T } | { failure: ErrorSpec };

function attempt<T>(make: () => T): Attempt<T> {
  try {
    return { value: make() };
  } catch (error) {
    // The engine names what a chart cannot show by a code of its own.
    const code = (error as { code?: unknown } | null)?.code;
    return { failure: errorSpec(error, typeof code === "string" ? code : "ERR_UI_CHART_FAILED") };
  }
}

/** What each source of rows reads, in one order: the chart's own, then each overlay's. */
const sourcesOf = (node: ChartNodeSpec): readonly ChartRows[] => [node, ...node.overlays];

/** What the engine binds itself, for each row or for the chart. */
const ENGINE_ROOTS: readonly string[] = ["row", "previous", "clock", "locale"];

/** The roots a chart's own expressions read beside the row, each with the schema typing it. */
function rootsInput(node: ChartNodeSpec, roots: Roots): ChartInput["roots"] {
  const { schemas } = metaOf(roots);
  const names = [...readsAny(rowBindings(node))].filter((name) => !ENGINE_ROOTS.includes(name) && roots[name] !== undefined);
  return Object.fromEntries(names.map((name) => [name, { value: roots[name], schema: schemas[name] as object | undefined }]));
}

/** What a chart names that is loaded, and what is loading of it. */
interface ChartFiles {
  named: readonly FileRef[];
  loading: ReturnType<typeof filesFor>;
}

/** A chart, waiting for the files it names; held here, where nothing waits, they are asked for once however often the chart is begun again. */
export default function ChartView({ node }: { node: ChartNodeSpec }): ReactNode {
  const environment = useContext(RendererContext);
  const files = useMemo<ChartFiles>(() => {
    const named = filesOf([node.chart, ...node.overlays.flatMap((overlay) => overlay.marks)]);
    return { named, loading: filesFor(environment, named) };
  }, [node, environment.loadModule, environment.prefix]);
  return (
    <Suspense fallback={<ChartWaiting node={node} />}>
      <LoadedChart node={node} files={files} />
    </Suspense>
  );
}

/**
 * A chart of rows the page holds, laid out by the engine for the room it has
 * and drawn as SVG. What it evaluates is read once per answer: a pointer, the
 * keyboard, an open menu or a changed address reads nothing again.
 */
function LoadedChart({ node, files: { named, loading } }: { node: ChartNodeSpec; files: ChartFiles }): ReactNode {
  const environment = useContext(RendererContext);
  const texts = useContext(TextsContext);
  const scope = useContext(RootsContext);
  const say = useSay();
  const host = useHost();
  const step = useButtonStep();
  const whole = useRef<HTMLDivElement | null>(null);
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const [hidden, setHidden] = useState<readonly string[]>([]);
  const [tabled, setTabled] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  /** Why a download, the whole screen or a selection was refused, the chart standing. */
  const [refusal, setRefusal] = useState<ErrorSpec>();
  // Many sizes in a row, as a window dragged by its edge gives, are drawn as soon as there is time for one.
  const exact = fullScreen || node.fill === true;
  const surroundings = useDeferredValue(useSurroundings(frame, exact));

  const name = useChartName(node);
  const sources = sourcesOf(node);
  const bindings = sources.flatMap(({ rows, previous }) => (previous === undefined ? [rows] : [rows, previous]));
  const outcomes = useOutcomes([...bindings, node.timeZone ?? NULL, node.domains ?? NULL], scope);
  const roots = useRootsRead(rowBindings(node), scope);
  const ticking = chartReads(node, "clock");
  useClockSite(ticking, () => String(clockSeconds()));
  const seconds = ticking ? clockSeconds() : 0;

  const files = useFiles(loading);

  const rows = useMemo(() => {
    let next = 0;
    const list = <T,>(binding: Binding, read: (value: unknown) => readonly T[] | undefined): readonly T[] | undefined => {
      const outcome = outcomes[next++]!;
      if (outcome.kind === "nothing") return [];
      const found = outcome.kind === "value" ? read(outcome.value) : undefined;
      if (outcome.kind === "value" && found === undefined) reportUnusable(binding, scope, "the rows are not a list of objects");
      return found;
    };
    const read = sources.map((source) => {
      const own = list(source.rows, rowsOf);
      const compared = source.previous === undefined ? undefined : list(source.previous, previousOf);
      if (own === undefined || (source.previous !== undefined && compared === undefined)) return undefined;
      // A question with nothing to compare answers no list beside its rows.
      return { rows: own, ...(compared !== undefined && compared.length === own.length ? { previous: compared } : {}) };
    });
    return read.every((each) => each !== undefined) ? read : undefined;
  }, [outcomes, node]);
  const [zone, ranges] = outcomes.slice(bindings.length) as [Outcome, Outcome];
  const domains = given(ranges) as ChartInput["domains"];
  const timeZone = given(zone) !== undefined ? String(given(zone)) : (environment.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone);

  const { width, height, paint, fonts } = surroundings ?? {};
  const prepared = useMemo<Attempt<PreparedChart> | undefined>(() => {
    if (rows === undefined || width === undefined || height === undefined || paint === undefined) return undefined;
    return attempt(() => {
      const text = (part: unknown) => readPart(part, (each) => formatText(texts, each, roots));
      const source = ({ row, formats }: ChartRows, index: number): RowsInput => ({
        row,
        ...rows[index]!,
        ...(formats === undefined ? {} : { formats: text(formats) as RowsInput["formats"] }),
      });
      return prepareChart({
        chart: fitted(text(node.chart) as ChartInput["chart"], width),
        ...source(node, 0),
        overlays: node.overlays.map((overlay, index) => ({ ...source(overlay, index + 1), marks: text(overlay.marks) as ChartInput["overlays"][number]["marks"] })),
        roots: rootsInput(node, roots),
        ...(domains === undefined ? {} : { domains }),
        timeZone,
        weekStart: node.weekStart,
        locale: environment.lang === "und" ? navigator.language : environment.lang,
        now: seconds * 1000,
        width,
        height,
        theme: paint.theme,
        words: chartWords(texts),
        hidden,
        ...loadedFrom(new Map(named.map((ref, index) => [fileKey(ref), files[index]]))),
      });
    });
    // The files are those `node` names.
  }, [node, rows, roots, domains, texts, timeZone, environment.lang, seconds, width, height, paint, hidden]);
  const laidOut = useMemo<Attempt<ChartScene> | undefined>(() => {
    if (prepared === undefined || "failure" in prepared) return prepared;
    return attempt(() => {
      const { value } = prepared;
      const widths = widthsOf(value.texts, paint!);
      return value.layout(widths, exact ? undefined : value.naturalHeight(widths));
    });
  }, [prepared, fonts, exact]);
  const scene = laidOut !== undefined && "value" in laidOut ? laidOut.value : undefined;
  // The last one with data, which gives its axes: a stretch holding no rows is still a stretch of them.
  const laid = useRef<ChartScene>(undefined);
  if (scene !== undefined && scene.data.length > 0) laid.current = scene;
  const unplaced = useMemo(() => (scene === undefined ? [] : unplacedEntries(scene)), [scene]);
  // A chart that is a table is drawn as one, with every line of it.
  const cells = useMemo(() => scene?.cells() ?? null, [scene]);
  const tables = useMemo(() => (scene === undefined || (cells === null && !tabled) ? undefined : cells === null ? tablesOf(scene.tables()) : [cells]), [scene, cells, tabled]);
  const failure = laidOut !== undefined && "failure" in laidOut ? laidOut.failure : undefined;

  useEffect(() => {
    const changed = () => setFullScreen(document.fullscreenElement !== null && document.fullscreenElement === whole.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);

  const { path, search, hash } = host.location;
  const starting = useStartingParameters();
  const held = useMemo(() => new URLSearchParams(search), [search]);
  const params = useMemo(() => inForce(held, starting), [held, starting]);
  const pointed = useMemo(() => new Set((scene?.selections ?? []).flatMap((selection) => (selection.type === "point" ? [selection.parameter] : []))), [scene]);
  const select = useCallback(
    (values: Readonly<Record<string, unknown>>) => {
      const refused = refusalOf(values, node.parameters, say);
      setRefusal(refused && errorSpec(refused, refused.code));
      if (!refused) host.navigate(path + withParameters(search, values, new Set([...pointed].filter((name) => starting.has(name)))) + hash, { replace: true });
    },
    [host, path, search, hash, node.parameters, say, pointed, starting],
  );
  const brush = (values: Readonly<Record<string, unknown>>) => select(Object.fromEntries(Object.entries(values).map(([name, value]) => [name, settled(value, node.parameters?.[name], timeZone)])));
  const going = useDestinationContext();
  /** Where pressing what stands for one of the chart's own rows leads, where that is an address a link may hold. */
  const leadsTo = useCallback(
    (index: number): ResolvedDestination | undefined => {
      const own = rows![0]!;
      const previous = own.previous?.[index] ?? null;
      const over = extendRoots(scope, { row: own.rows[index], previous }, { row: node.row, ...(previous === null ? {} : { previous: node.row }) });
      const destination = resolveDestination(node.to, over, "'chart' to");
      return destination === undefined || linkAddress(going.store, destination.address) === undefined ? undefined : destination;
    },
    [node, rows, scope, going.store],
  );
  const opening = useCallback(
    (datum: number, naming: string) => {
      const { overlay, rows: stands } = scene!.data[datum]!;
      const destination = overlay === null && stands.length === 1 ? leadsTo(stands[0]!) : undefined;
      return destination && { run: (at: HTMLElement) => void openDestination(destination.to, { ...going, address: destination.address }, { naming, opener: at }) };
    },
    [scene, leadsTo, going.store, going.prefix, going.pages, going.pageHost],
  );
  const toggle = useCallback((series: string) => setHidden((held) => (held.includes(series) ? held.filter((each) => each !== series) : [...held, series])), []);

  if (rows === undefined || zone.kind === "failure" || ranges.kind === "failure") {
    if (node.title === undefined && node.description === undefined) return <ValueError />;
    return (
      <div data-telo-part="chart" data-state="error" data-fill={fillAttribute(node)} data-style={styleAttribute(node.style)} ref={anchorRef(node)}>
        <ChartHeading title={node.title} description={node.description} />
        <ValueError />
      </div>
    );
  }
  const empty = rows.every((source) => source.rows.length === 0) || (scene !== undefined && scene.data.length === 0 && hidden.length === 0);
  const drawable = scene !== undefined && !empty;

  // A period by its name, or one with an open end, is no stretch of the axis: it is the page's, and stays.
  const stretched = (scene?.selections ?? []).flatMap((selection) => {
    const ends = selection.type === "interval" ? [selection.from, selection.to] : [];
    return selection.type === "interval" && ends.every((name) => placeable(laid.current, selection.channel, held.get(name))) ? ends : [];
  });
  // A point stands selected by the address or by a form's default, and by neither once it is emptied.
  const written = [...stretched, ...[...pointed].filter((name) => (params.get(name) ?? "") !== "")];
  const clear = () => select(Object.fromEntries(written.map((name) => [name, null])));

  /** Runs a download, or shows why it could not be made. */
  const take = (make: (scene: ChartScene, paint: ChartPaint) => void) => () => {
    const made = attempt(() => make(scene!, paint!));
    setRefusal("failure" in made ? made.failure : undefined);
  };
  const enter = () => {
    whole.current!.requestFullscreen().catch((error: unknown) => setRefusal(errorSpec(error, "ERR_UI_CHART_FAILED")));
  };
  const entries = [
    ...(cells === null ? [{ key: tabled ? "chartShowPicture" : "chartShowTable", run: () => setTabled(!tabled) }] : []),
    { key: "chartDownloadRows", run: take(({ tables }) => download(`${fileName(name)}.csv`, "text/csv;charset=utf-8", `\uFEFF${tablesAsCsv(tables())}`)) },
    {
      key: "chartDownloadPicture",
      run: take((drawn, { theme, surface, fontFamily }) => download(`${fileName(name)}.svg`, "image/svg+xml", sceneFile(drawn, { title: name, fontSize: theme.fontSize, surface, fontFamily }))),
    },
    ...(document.fullscreenEnabled ? [{ key: "chartFullScreen", run: enter }] : []),
  ].map((entry) => ({ ...entry, label: say(entry.key) }));

  return (
    <div
      data-telo-part="chart"
      data-state={failure !== undefined ? "error" : scene === undefined && !empty ? "loading" : "idle"}
      data-fill={fullScreen ? "true" : fillAttribute(node)}
      data-style={styleAttribute(node.style)}
      ref={(element) => {
        whole.current = element;
        anchorRef(node)(element);
      }}
    >
      <ChartHeading title={node.title} description={node.description}>
        {(drawable || written.length > 0) && (
          <>
            {written.length > 0 && (
              <button type="button" data-telo-part="chart-clear" data-size={step} onClick={clear}>
                {say(stretched.length > 0 ? "chartResetZoom" : "chartClearSelection")}
              </button>
            )}
            {/* A menu is drawn outside the chart, so there is none while the chart is all the screen shows. */}
            {drawable && (fullScreen ? <IconButton part="chart-menu" size={step} icon="close" label={saidOf(name, say("chartLeaveFullScreen"))} onClick={() => void document.exitFullscreen()} /> : <RowMenu part="chart-menu" label={saidOf(name, say("chartMenu"))} entries={entries} />)}
          </>
        )}
      </ChartHeading>
      {refusal && <ErrorNode error={refusal} />}
      {failure !== undefined && !empty && <ErrorNode error={failure} />}
      {empty && (
        <p data-telo-part="chart-empty" role="status">
          {say("chartEmpty")}
        </p>
      )}
      {drawable && tables && <ChartLines tables={tables} label={saidOf(name, say("chartTable"))} leadsTo={node.to && leadsTo} />}
      {/* Kept while something else stands in its place, since it is what the room is measured by. */}
      <div data-telo-part="chart-frame" ref={setFrame} style={exact || !scene ? undefined : { height: scene.height }} hidden={surroundings !== undefined && (!drawable || tables !== undefined)}>
        {drawable && !tables && <ChartPlot name={name} scene={scene} paint={paint!} params={params} hidden={hidden} onToggle={toggle} onSelect={select} onBrush={brush} opening={node.to && opening} leaveFullScreen={async () => void (fullScreen && (await document.exitFullscreen()))} />}
      </div>
      {drawable && !tables && unplaced.length > 0 && (
        <div data-telo-part="chart-legend">
          {unplaced.map(({ series, label, value, color }, index) => {
            const words = value === undefined ? label : `${label} ${value}`;
            // A band of values is no series, so there is nothing of it to hide.
            if (series === null) {
              return (
                <span key={index}>
                  <Swatch color={color} /> {words}
                </span>
              );
            }
            return (
              <button key={index} type="button" data-telo-part="chart-legend-item" aria-pressed={!hidden.includes(series)} onClick={() => toggle(series)}>
                <Swatch color={color} />
                {words}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
