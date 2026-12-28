/** `Visualization.Plot`: layers of marks over shared scales, repeated per facet. */

import type { NumberFormat } from "@telorun/i18n";
import { asJson, NO_ROW, RowReader, type Channel } from "./chart-expressions.js";
import { ChartFailure, SCALE_MISMATCH, scaleMismatch } from "./chart-failure.js";
import { chartArea, lineHeight, type ChartFrame } from "./chart-frame.js";
import { holdTo } from "./chart-limits.js";
import { MOST_LANES } from "./rule-labels.js";
import type { BoundLabel, ChannelValue, ChartInput, ColumnValue, Declared } from "./chart-input.js";
import type { ChartKind, ChartPanel, ChartRequest, ChartTable, DrawnChart, PreparedKind } from "./chart-kind.js";
import { askLegend, placeLegend, type ChartLegend, type LegendPlace } from "./chart-legend.js";
import { agreedFormat } from "./channel-origins.js";
import { colorScale } from "./color-scale.js";
import { coordinateSystem } from "./coordinate-kinds.js";
import { readScale, type DeclaredScale } from "./declared-scale.js";
import { markKind } from "./mark-kinds.js";
import { PlotFields } from "./plot-fields.js";
import type { Layer, LayerChannel, MarkKind, PlannedLayer, PlotPlan } from "./plot-layer.js";
import type { Axis } from "./plot-space.js";
import { CategoryAxis, ContinuousAxis, type AxisName } from "./position-axis.js";
import { SceneCanvas, type DrawnDatum } from "./scene-canvas.js";
import type { SceneNode } from "./scene-contract.js";
import { SizeScale } from "./size-scale.js";
import { DAY, FIRST_INSTANT, LAST_INSTANT, SECOND, type ZoneCalendar } from "./zone-calendar.js";

interface PlotLayer extends Layer {
  readonly kind: MarkKind;
}

const AXES = ["x", "y"] as const;

function columnsOf(kind: MarkKind, mark: Declared): Readonly<Record<string, ColumnValue>> {
  if (kind.channelsOf) return kind.channelsOf(mark);
  const columns: Record<string, ColumnValue> = {};
  for (const name of [...Object.keys(kind.positions), ...kind.others]) {
    // What a mark writes without a scale takes the mark's own `format`.
    const own = name === "angle" || name === "text" ? (mark.format as NumberFormat | undefined) : undefined;
    if (mark[name] !== undefined) columns[name] = { value: mark[name] as ColumnValue["value"], ...(own === undefined ? {} : { format: own }) };
  }
  return columns;
}

const asLayerChannel = (channel: Channel, header?: string, ownFormat?: NumberFormat): LayerChannel => ({ ...channel, header, ownFormat });

class Panels {
  readonly columns: readonly unknown[];
  readonly rows: readonly unknown[];
  readonly headings: { readonly column: LayerChannel | undefined; readonly row: LayerChannel | undefined };
  private readonly places: readonly number[];

  constructor(facet: { readonly row?: ColumnValue["value"]; readonly column?: ColumnValue["value"] } | undefined, reader: RowReader) {
    const read = (name: "row" | "column"): LayerChannel | undefined =>
      facet?.[name] === undefined ? undefined : asLayerChannel(reader.read(name, facet[name]!));
    this.headings = { column: read("column"), row: read("row") };
    const { rows } = reader.input;
    /** The values of a channel, and which of them each row has. */
    const distinct = (channel: LayerChannel | undefined): { values: unknown[]; places: readonly number[] } => {
      const values: unknown[] = [];
      const known = new Map<string, number>();
      const places = rows.map((_, row) => {
        if (channel === undefined) return 0;
        const value = channel.at(row);
        let place = known.get(String(value));
        if (place === undefined) known.set(String(value), (place = values.push(value) - 1));
        return place;
      });
      return { values, places };
    };
    const [columns, down] = [distinct(this.headings.column), distinct(this.headings.row)];
    this.columns = columns.values;
    this.rows = down.values;
    holdTo("panels", this.across * this.down, "plot");
    this.places = rows.map((_, row) => down.places[row]! * this.across + columns.places[row]!);
  }

  get across(): number {
    return Math.max(1, this.columns.length);
  }

  get down(): number {
    return Math.max(1, this.rows.length);
  }

  readonly of = (row: number): number => this.places[row]!;
}

function plotAxis(name: AxisName, layers: readonly PlotLayer[], declared: DeclaredScale | undefined, domains: ChartInput["domains"], calendar: ZoneCalendar, degrees: number | undefined): Axis | undefined {
  const on = (layer: PlotLayer): LayerChannel[] => [...layer.channels.values()].filter((channel) => layer.kind.positions[channel.name] === name);
  const own = layers.filter((layer) => layer.overlay === null).flatMap(on);
  if (own.length === 0) return undefined;
  // The one property every channel read of a row comes from, whose rows cover what whoever answered them says.
  const properties = new Set(own.filter(({ fixed }) => !fixed).map(({ property }) => property));
  const [property] = properties;
  const domain = properties.size === 1 && property !== undefined ? domains?.[property.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined;
  const options = { name, declared, domain, calendar, degrees };
  if (declared !== undefined) {
    if (declared.name === "linear" || declared.name === "logarithmic") return new ContinuousAxis(declared.name, options);
    if (degrees === undefined && declared.name === "time") return new ContinuousAxis("time", options);
    if (degrees === undefined && (declared.name === "band" || declared.name === "point")) return new CategoryAxis(declared.name, options);
    for (const layer of layers) {
      for (const channel of on(layer)) {
        const value = firstValue(layer, channel);
        if (value === undefined) continue;
        if (degrees === undefined) throw scaleMismatch(channel.name, value, declared.name);
        throw new ChartFailure(`\`${channel.name}\` is in degrees on a map, so it takes no ${declared.name} scale.`, SCALE_MISMATCH, { channel: channel.name, value: asJson(value), scale: declared.name });
      }
    }
    return new CategoryAxis("band", { ...options, declared: undefined });
  }
  if (degrees !== undefined) return new ContinuousAxis("linear", options);
  const deciding = own.find(({ claims, type }) => claims && type !== undefined) ?? own.find(({ type }) => type !== undefined);
  const type = deciding?.type ?? typeOfValues(layers.filter((layer) => layer.overlay === null), on);
  if (type === "category") return new CategoryAxis("band", options);
  return new ContinuousAxis(type === "time" ? "time" : "linear", options);
}

function firstValue(layer: Layer, channel: Channel): unknown {
  for (const row of layer.rows) {
    const value = channel.at(row);
    if (value !== null && value !== undefined) return value;
  }
  return undefined;
}

function typeOfValues(layers: readonly PlotLayer[], on: (layer: PlotLayer) => readonly LayerChannel[]): "number" | "category" {
  for (const layer of layers) {
    for (const channel of on(layer)) {
      const value = firstValue(layer, channel);
      if (value !== undefined) return typeof value === "number" || typeof value === "bigint" ? "number" : "category";
    }
  }
  return "category";
}

/** The digits the ticks need to be told apart, added where the format names none and would round them alike. */
function tickLabels(ticks: readonly number[], format: NumberFormat | undefined, write: (format: NumberFormat | undefined) => (value: number) => string): string[] {
  const plain = ticks.map(write(format));
  if (format?.decimals !== undefined || ticks.length < 2) return plain;
  const percent = format?.unit === "percent" ? 100 : 1;
  const nearest = ticks.slice(1).reduce((least, tick, index) => Math.min(least, Math.abs(tick - ticks[index]!)), Number.POSITIVE_INFINITY);
  // Written to so many digits, a tick has moved by no part of the way to the next one to speak of; what a double itself is off by is none.
  const exact = (digits: number): boolean =>
    ticks.every((tick) => {
      const scaled = tick * percent * 10 ** digits;
      return Math.abs(scaled - Math.round(scaled)) <= 1e-6 * nearest * percent * 10 ** digits + 4 * Number.EPSILON * Math.abs(scaled);
    });
  const measured = format?.compact === true || format?.unit === "bytes" || format?.unit === "duration";
  if (measured) {
    let labels = plain;
    for (let decimals = 1; decimals <= 20 && new Set(labels).size < labels.length; decimals++) labels = ticks.map(write({ ...format, decimals }));
    return labels;
  }
  const shown = format?.unit === undefined ? 3 : format.unit === "percent" ? 0 : 2;
  let digits = 0;
  while (digits < 20 && !exact(digits)) digits++;
  return digits <= shown ? plain : ticks.map(write({ ...format, decimals: digits }));
}

export const plotChart: ChartKind = {
  overlays: true,
  prepare({ input, scope, reader, writer, texts }: ChartRequest): PreparedKind {
    const { chart, theme, words } = input;
    const { calendar } = writer;
    const scales = (chart.scales ?? {}) as Readonly<Record<string, Declared | undefined>>;
    const once = (value: ChannelValue, name: string): unknown => scope.once(value, name);
    const declared = { x: readScale(scales.x, once), y: readScale(scales.y, once), color: readScale(scales.color, once), size: readScale(scales.size, once) };
    const panels = new Panels(chart.facet as { row?: ColumnValue["value"]; column?: ColumnValue["value"] } | undefined, reader);
    const facets = [panels.headings.column, panels.headings.row].filter((channel) => channel !== undefined);

    // Every mark with its channels read, before any scale is known.
    const labelValues = new Map<Layer, ReadonlyMap<string, LayerChannel>>();
    const hidden = new Set(input.hidden ?? []);
    const layers: PlotLayer[] = [];
    const addLayer = (mark: Declared, from: RowReader, overlay: number | null): void => {
      const kind = markKind(mark.kind);
      const channels = new Map(Object.entries(columnsOf(kind, mark)).map(([name, { value, header, format }]) => [name, asLayerChannel(from.read(name, value), header, format)]));
      const label = mark.label as string | BoundLabel | undefined;
      const bound = new Map(
        typeof label === "object" ? Object.entries(label.values).map(([name, value]) => [name, asLayerChannel(from.read(name, value), undefined, mark.format as NumberFormat | undefined)]) : [],
      );
      const once = [...channels.values(), ...bound.values()].every((channel) => channel.fixed);
      const index = layers.length;
      const color = channels.get("color");
      const own = kind.inked === true ? theme.text : undefined;
      const seriesOf = (row: number): string => {
        // A colour standing for an amount makes a series of a line alone.
        if (!colors.categorical && kind.continuous !== true) return "";
        const value = color?.at(row);
        return value === null || value === undefined ? "" : String(value);
      };
      const layer: PlotLayer = {
        index,
        overlay,
        mark,
        kind,
        reader: from,
        channels,
        rows: once ? [NO_ROW] : from.input.rows.map((_, row) => row),
        panelOf: (row) => (once || overlay !== null ? undefined : panels.of(row)),
        seriesOf,
        get color() {
          return own ?? defaultColors.get(index)!;
        },
        colorOf: (row) => {
          if (color === undefined) return layer.color;
          const value = color.at(row);
          return value === null || value === undefined ? theme.mutedText : colors.color(value);
        },
      };
      layers.push(layer);
      labelValues.set(layer, bound);
    };
    for (const mark of chart.marks as readonly Declared[]) addLayer(mark, reader, null);
    input.overlays.forEach((overlay, index) => {
      const from = new RowReader(overlay, scope);
      for (const mark of overlay.marks) addLayer(mark, from, index);
    });

    // Colours, in the order categories come, hidden ones too, so hiding a series repaints none.
    const colored = layers.flatMap((layer) => {
      const channel = layer.channels.get("color");
      return channel === undefined ? [] : [{ layer, channel }];
    });
    const colors = colorScale(declared.color, colored.map(({ layer, channel }) => ({ ...channel, firstValue: firstValue(layer, channel) })), theme);
    const sizes = new SizeScale(declared.size);
    for (const layer of layers) {
      if (layer.overlay !== null && !colors.categorical) continue;
      const color = layer.channels.get("color");
      if (color) for (const row of layer.rows) colors.include(color.at(row));
    }
    for (const layer of layers) {
      const size = layer.channels.get("size");
      if (size && layer.overlay === null) for (const row of layer.rows) sizes.include(size.at(row));
    }
    const defaultColors = new Map<number, string>();
    let next = colors.categorical ? colors.bands.length : 0;
    for (const { index, kind, channels } of layers) {
      if (!kind.inked && !channels.has("color")) defaultColors.set(index, theme.palette[next++ % theme.palette.length]!);
      else defaultColors.set(index, theme.palette[0]!);
    }
    const visible = layers.map((layer): PlotLayer =>
      colors.categorical && hidden.size > 0 && layer.channels.has("color")
        ? { ...layer, rows: layer.rows.filter((row) => !hidden.has(layer.seriesOf(row))) }
        : layer,
    );
    visible.forEach((layer, index) => labelValues.set(layer, labelValues.get(layers[index]!)!));

    const coordinates = coordinateSystem(chart.coordinates as Declared | undefined);
    // Of every series, so that hiding one changes neither what kind an axis is nor whether the plot is drawn.
    const axisFor = (name: AxisName): Axis | undefined => plotAxis(name, layers, declared[name], input.domains, calendar, coordinates.degrees?.[name]);
    // Widened by each mark of the chart's own as it is planned.
    const axes = { x: axisFor("x"), y: axisFor("y") };
    const placesOf = (layer: PlotLayer): number => {
      const everywhere = layer.overlay !== null || layer.rows.includes(NO_ROW);
      return (layer.kind.places?.(layer, axes) ?? layer.rows.length) * (everywhere ? panels.across * panels.down : 1);
    };
    holdTo("places", layers.reduce((sum, layer) => sum + placesOf(layer), 0), "plot");
    const axisOf = (layer: Layer, name: string): AxisName | undefined => (layer as PlotLayer).kind.positions[name];
    const claiming = (axis: AxisName, own: boolean): LayerChannel[] =>
      layers
        .filter((layer) => !own || layer.overlay === null)
        .flatMap((layer) => [...layer.channels.values()].filter((channel) => channel.claims && layer.kind.positions[channel.name] === axis));
    const titleOf = (axis: AxisName): string | undefined => {
      const titles = new Set(claiming(axis, true).map(({ title }) => title));
      return declared[axis]?.title ?? (titles.size === 1 ? [...titles][0] : undefined);
    };
    const planned: PlannedLayer[] = [];
    const formatOf = (axis: AxisName): NumberFormat | undefined => {
      if (declared[axis]?.format !== undefined) return declared[axis]!.format;
      if (planned.some(({ shares, touches }, index) => shares === true && touches === axis && layers[index]!.overlay === null)) return { unit: "percent" };
      const claims = claiming(axis, false);
      return claims.length === 0 ? undefined : agreedFormat(claims.map(({ format, ownFormat }) => ownFormat ?? format));
    };
    const fields = new PlotFields({
      writer,
      words,
      facets,
      labelValues,
      scaleOf: (layer, name) => {
        const axis = axisOf(layer, name) ?? name;
        return axis === "x" || axis === "y" || axis === "color" || axis === "size" ? declared[axis] : undefined;
      },
      axisTitle: (layer, name) => {
        const axis = axisOf(layer, name);
        return axis === undefined ? undefined : titleOf(axis);
      },
      axisFormat: (layer, name) => {
        const axis = axisOf(layer, name);
        return axis === undefined ? undefined : formatOf(axis);
      },
      sharing: (layer, name) => planned[layer.index]?.shares === true && planned[layer.index]!.touches === axisOf(layer, name),
      timed: (layer, name) => {
        const axis = axisOf(layer, name);
        return axis !== undefined && axes[axis]?.kind === "time";
      },
      colors: () => colors,
    });
    for (const axis of Object.values(axes)) {
      if (!(axis instanceof CategoryAxis)) continue;
      const own = visible.filter((layer) => layer.overlay === null && [...layer.channels.keys()].some((name) => layer.kind.positions[name] === axis.name));
      if (own.some(({ kind }) => kind.tiles) && own.every(({ kind }) => kind.tiles || kind.inked)) axis.defaultPadding = 0;
    }
    const alone = (layer: Layer): boolean =>
      !layers.some(({ index, overlay, kind, rows }) => index !== layer.index && overlay === layer.overlay && kind.inked !== true && !rows.includes(NO_ROW));
    const plot: PlotPlan = { axes, colors, sizes, theme, words, fields, texts, alone, cells: new Map(), labelled: new Map(), drawingOf: input.drawingOf, shapesOf: input.shapesOf, outlines: [] };
    for (const layer of visible) {
      // An overlay standing on an axis the chart does not have, as over a pie, has no place to be drawn.
      const placed = [...layer.channels.keys()].every((name) => axisOf(layer, name) === undefined || axes[axisOf(layer, name)!] !== undefined);
      planned.push(placed ? layer.kind.plan(layer, plot) : { draw() {} });
    }

    const counts = coordinates.tickCounts((input.width - 60) / panels.across, (input.height - 40) / panels.down);
    for (const name of AXES) axes[name]?.settle(counts[name]);

    // Words, all of them, so one measuring is enough.
    const axisLabels = (axis: Axis | undefined): readonly string[] => {
      if (axis === undefined || axis.empty) return [];
      if (axis.categorical) {
        const claims = layers.flatMap((layer) => [...layer.channels.values()].filter((channel) => layer.kind.positions[channel.name] === axis.name).map((channel) => ({ layer, channel })));
        const { layer, channel } = claims.find(({ channel }) => channel.claims) ?? claims[0]!;
        return (axis as CategoryAxis).values.map((value) => fields.of(layer, channel, value));
      }
      if (axis.kind === "time") {
        if (axis.ticks.length === 1) return [writer.date(calendar.dayStart(calendar.dayOf(axis.ticks[0]!)) === axis.ticks[0] ? "date" : "dateTime")(axis.ticks[0]!)];
        return axis.ticks.map((tick) => writer.date(TICK_FIELDS[calendar.unitStarting(tick)])(tick));
      }
      return tickLabels(axis.ticks, formatOf(axis.name), (format) => writer.number(format));
    };
    const labels = { x: axisLabels(axes.x), y: axisLabels(axes.y) };
    const titles = { x: titleOf("x"), y: titleOf("y") };
    const heading = (channel: LayerChannel | undefined, values: readonly unknown[]): readonly string[] =>
      channel === undefined ? [] : values.map((value) => writer.of(channel.temporal, channel.format, () => values)(value));
    const headings = { column: heading(panels.headings.column, panels.columns), row: heading(panels.headings.row, panels.rows) };
    for (const label of [...labels.x, ...labels.y]) texts.ask(label);
    for (const title of [titles.x, titles.y, ...headings.column, ...headings.row]) if (title !== undefined) texts.ask(title, 600);

    const naming = colored.find(({ channel }) => channel.claims) ?? colored[0];
    const nameOf = (value: unknown): string => (naming === undefined ? "" : fields.of(naming.layer, naming.channel, value));
    const legend = ((): ChartLegend => {
      if (naming === undefined) return { title: null, entries: [], ramp: null };
      const amounts = facets.length > 0 ? undefined : planned.find(({ legendValues }) => legendValues !== undefined)?.legendValues;
      const shared = new Set(colored.filter(({ layer, channel }) => channel.claims && layer.overlay === null).map(({ channel }) => channel.title));
      return {
        title: declared.color?.title ?? (shared.size === 1 ? ([...shared][0] ?? null) : null),
        entries: colors.bands.map(({ key, label, color, value }) => {
          const amount = amounts?.get(key);
          return {
            series: colors.categorical ? key : null,
            label: label ?? nameOf(value),
            color,
            ...(amount === undefined ? {} : { value: amount }),
            hidden: colors.categorical && hidden.has(key),
          };
        }),
        ramp: colors.ramp?.stops.map(({ value, color }) => ({ label: nameOf(value), color })) ?? null,
      };
    })();
    const names = new Map(legend.entries.map(({ series, label }) => [series, label]));
    const place = (chart.legend as LegendPlace | undefined) ?? "right";
    if (place !== "none") askLegend(legend, texts);

    const tables = (): readonly ChartTable[] =>
      [null, ...input.overlays.map((_, index) => index)].flatMap((overlay): ChartTable[] => {
        const own = layers.filter((layer) => layer.overlay === overlay);
        const seen = new Set<string>();
        const columns = own.flatMap((layer) =>
          fields
            .columns(layer)
            .filter(({ fixed, key }) => !fixed && !seen.has(key) && seen.add(key))
            .map((channel) => ({ layer, channel })),
        );
        if (columns.length === 0) return [];
        const { rows } = overlay === null ? input : input.overlays[overlay]!;
        return [
          {
            overlay,
            columns: columns.map(({ layer, channel }) => ({ title: fields.heading(layer, channel), align: channel.type === "number" ? "end" : "start" })),
            rows: rows.map((_, row) => columns.map(({ layer, channel }) => ({ value: asJson(channel.at(row) ?? null), text: fields.of(layer, channel, channel.at(row)) }))),
          },
        ];
      });

    const draw = (height: number): DrawnChart => {
      const whole = chartArea({ width: input.width, height });
      plot.labelled.clear();
      const { nodes: legendNodes, rest } = placeLegend(legend, colors.ramp, place, whole, theme, texts);
      const frame: ChartFrame = {
        area: rest,
        columns: panels.across,
        rows: panels.down,
        columnHeadings: headings.column,
        rowHeadings: headings.row,
        axes,
        outlines: plot.outlines,
        labels,
        titles,
        ruleLabels: Array.from({ length: panels.across * panels.down }, (_, panel) => planned.flatMap((layer) => layer.ruleLabels?.(panel) ?? [])),
        // A quarter of the chart at most, over all the panels one below another.
        lanes: Math.min(MOST_LANES, Math.floor(whole.height / 4 / panels.down / lineHeight(theme))),
        touching: { x: touches("x"), y: touches("y") },
        theme,
        texts,
      };
      const arranged = coordinates.arrange(frame);
      const data: DrawnDatum[] = [];
      const drawn: SceneNode[] = [];
      arranged.panels.forEach((space, panel) => {
        if (space.area.width <= 0 || space.area.height <= 0) return;
        planned.forEach((layer, index) => {
          const canvas = new SceneCanvas(data);
          layer.draw(space, panel, canvas);
          if (canvas.nodes.length > 0) drawn.push({ type: "group", part: layers[index]!.overlay === null ? "marks" : "overlay", children: canvas.nodes });
        });
      });
      const dated = (axis: AxisName): boolean => {
        const claims = claiming(axis, true);
        return claims.length > 0 && claims.every(({ temporal }) => temporal === "date");
      };
      return {
        nodes: [...arranged.behind, ...drawn, ...arranged.front, ...legendNodes],
        data,
        readAlong: new Set(layers.filter(({ kind }) => kind.continuous === true).map(({ index }) => index)),
        exact: new Set(layers.filter(({ kind }) => kind.exact === true).map(({ index }) => index)),
        seriesName: (key) => names.get(key) ?? key,
        panels: arranged.panels.map((space, index): ChartPanel => ({
          area: space.area,
          heading: [headings.column[index % panels.across], headings.row[Math.floor(index / panels.across)]].filter((text) => text !== undefined && text !== "").join(", "),
          valuesAt: (x, y) => {
            const at = space.positions(x, y);
            if (at === null) return null;
            const values: { x?: unknown; y?: unknown } = {};
            for (const name of AXES) {
              const value = axes[name] === undefined ? undefined : valueAt(axes[name], at[name], calendar, dated(name));
              if (value !== undefined) values[name] = value;
            }
            return values;
          },
          across: (name, value) => {
            const axis = axes[name];
            const at = axis?.coordinate(name, value);
            if (axis === undefined || at === undefined || !axis.inside(at)) return undefined;
            const { from, to } = space.across(name, axis.position(at));
            return { from, to };
          },
        })),
      };
    };
    const touches = (axis: AxisName): boolean => planned.some((layer) => layer.touches === axis);

    return { legend, tables, draw };
  },
};

const TICK_FIELDS = { year: "year", month: "month", week: "monthDay", day: "monthDay", hour: "time", minute: "time", second: "timeWithSeconds" } as const;

/** What an axis holds at a position, as a parameter takes it, no finer than a pixel tells. */
function valueAt(axis: Axis, position: number, calendar: ZoneCalendar, dated: boolean): unknown {
  const at = axis.invert(position);
  if (at === undefined) return undefined;
  if (axis.categorical) return asJson((axis as CategoryAxis).values[at]);
  if (axis.kind === "time") {
    if (dated) return new Date(calendar.dayOf(at) * DAY).toISOString().slice(0, 10);
    const [from, to] = axis.domain;
    const instant = (to - from) / Math.max(1, axis.length) >= SECOND ? Math.round(at / SECOND) * SECOND : at;
    // Written in UTC, whose first and last years are not quite those of the zone.
    return new Date(Math.max(FIRST_INSTANT, Math.min(LAST_INSTANT, instant))).toISOString().replace(".000Z", "Z");
  }
  const beside = axis.invert(position + (position + 1 <= axis.length ? 1 : -1)) ?? at;
  const apart = Math.abs(beside - at);
  return apart === 0 ? at : Number(at.toPrecision(Math.max(1, Math.min(15, Math.ceil(Math.log10(Math.max(Math.abs(at), apart) / apart)) + 1))));
}
