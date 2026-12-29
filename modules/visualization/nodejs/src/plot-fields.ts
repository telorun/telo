/** Headings, formats and texts of a plot's values: the nearest format wins whole, and one channel is written alike everywhere. */

import type { NumberFormat } from "@telorun/i18n";
import type { BoundLabel, ChartWords } from "./chart-input.js";
import type { ColorScale } from "./color-scale.js";
import type { DeclaredScale } from "./declared-scale.js";
import type { FieldOptions, Layer, LayerChannel, LayerFields } from "./plot-layer.js";
import type { DrawnField } from "./value-field.js";
import type { ValueWriter, Writer } from "./value-writer.js";

export interface PlotFieldsOptions {
  readonly writer: ValueWriter;
  readonly words: ChartWords;
  /** The scale each channel is placed by: that of `y` for a price, that of `color` for a colour. */
  readonly scaleOf: (layer: Layer, name: string) => DeclaredScale | undefined;
  /** What an axis is headed and written by where no channel of its own says. */
  readonly axisTitle: (layer: Layer, name: string) => string | undefined;
  readonly axisFormat: (layer: Layer, name: string) => NumberFormat | undefined;
  /** Whether the layer's measure is a share, so its axis' format is not that of its values. */
  readonly sharing: (layer: Layer, name: string) => boolean;
  /** Whether a channel stands on a time axis, so that its values are dates whatever they are computed from. */
  readonly timed: (layer: Layer, name: string) => boolean;
  readonly colors: () => ColorScale;
  /** The channels the plot itself reads of the chart's rows: what it is repeated by. */
  readonly facets: readonly LayerChannel[];
  /** The values a rule's label names, by placeholder. */
  readonly labelValues: ReadonlyMap<Layer, ReadonlyMap<string, LayerChannel>>;
}

export class PlotFields implements LayerFields {
  private readonly writers = new Map<Layer, Map<string, Writer>>();
  private readonly percentage: (share: number) => string;

  constructor(private readonly options: PlotFieldsOptions) {
    this.percentage = (share) => options.writer.number({ unit: "percent" })(share);
  }

  /** A channel as it is named wherever a name is needed: by the engine's own word where it has no heading. */
  heading(layer: Layer, channel: LayerChannel): string {
    const { words } = this.options;
    return this.written(layer, channel) ?? (channel.name !== "phrases" && Object.hasOwn(words, channel.name) ? words[channel.name as Exclude<keyof ChartWords, "phrases">] : "");
  }

  private written(layer: Layer, channel: LayerChannel): string | undefined {
    const { scaleOf, axisTitle } = this.options;
    if (channel.header !== undefined) return channel.header;
    // A price or a second edge has a name of its own beside the axis it stands on.
    const written = ["x", "y", "color", "size"].includes(channel.name) ? scaleOf(layer, channel.name)?.title : undefined;
    if (written !== undefined) return written;
    if (channel.title !== undefined) return channel.title;
    return channel.fixed ? (axisTitle(layer, channel.name) ?? "") : undefined;
  }

  private formatOf(layer: Layer, channel: LayerChannel): NumberFormat | undefined {
    if (channel.ownFormat !== undefined) return channel.ownFormat;
    const { scaleOf, sharing, axisFormat } = this.options;
    if (sharing(layer, channel.name)) return channel.format;
    return scaleOf(layer, channel.name)?.format ?? (channel.claims ? channel.format : axisFormat(layer, channel.name));
  }

  of(layer: Layer, channel: LayerChannel, value: unknown): string {
    let writers = this.writers.get(layer);
    if (!writers) this.writers.set(layer, (writers = new Map()));
    const id = `${channel.name} ${channel.key}`;
    let writer = writers.get(id);
    if (!writer) {
      const rows = layer.rows;
      writer = this.options.writer.of(channel.temporal ?? (this.options.timed(layer, channel.name) ? "date-time" : undefined), this.formatOf(layer, channel), function* () {
        for (const row of rows) yield channel.at(row);
      });
      writers.set(id, writer);
    }
    return writer(value);
  }

  /** The channels that say something of a row, each expression once. */
  columns(layer: Layer): readonly LayerChannel[] {
    const all = [...(layer.overlay === null ? this.options.facets : []), ...layer.channels.values(), ...(this.options.labelValues.get(layer)?.values() ?? [])];
    const seen = new Set<string>();
    return all.filter(({ key, fixed }) => {
      const id = `${fixed} ${key}`;
      return !seen.has(id) && seen.add(id);
    });
  }

  ofRow(layer: Layer, row: number, { except = [], share }: FieldOptions = {}): DrawnField[] {
    const fields: DrawnField[] = [];
    const bound = this.options.labelValues.get(layer);
    for (const channel of this.columns(layer)) {
      // Words a label already says, and what the plot is repeated by for a mark in every panel.
      if (except.includes(channel.name) || [...(bound?.values() ?? [])].includes(channel)) continue;
      if (row < 0 && !channel.fixed) continue;
      const value = channel.at(row);
      let text = this.of(layer, channel, value);
      if (text === "") continue;
      if (share?.channel === channel.name) text += ` (${this.percentage(share.value)})`;
      const band = channel.name === "color" ? this.options.colors().bandOf(value) : undefined;
      if (band !== undefined) text += ` (${band})`;
      const spoken = this.heading(layer, channel);
      const bare = (channel.name === "x" || channel.name === "y") && this.written(layer, channel) === undefined;
      fields.push(bare ? { title: "", text, spoken } : { title: spoken, text });
    }
    return fields;
  }

  label(layer: Layer, row: number): string {
    const label = layer.mark.label as string | BoundLabel | undefined;
    if (label === undefined) return "";
    return this.options.writer.label(label, this.options.labelValues.get(layer) ?? new Map(), (channel, value) => this.of(layer, channel as LayerChannel, value), row);
  }
}
