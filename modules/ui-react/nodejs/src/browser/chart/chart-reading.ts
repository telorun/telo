import type { ChartScene, SceneDatum } from "@telorun/visualization";

/** Two positions nearer than this are one. */
const SAME = 0.5;
const placeOf = ({ x }: SceneDatum): number => Math.round(x / SAME);

/** A line of a tooltip: what it is of, its colour in the legend, and its values, none where it has nothing at that place. */
export interface TooltipEntry {
  name: string;
  color?: string;
  values: readonly { title: string; text: string }[] | null;
}

export interface TooltipReading {
  /** What every entry shares, such as the hovered time. */
  shared: readonly { title: string; text: string }[];
  entries: readonly TooltipEntry[];
}

/** Where a datum stands in the keyboard's order. */
export interface ReadingPlace {
  group: number;
  at: number;
}

export type ReadingStep = "next" | "previous" | "first" | "last" | "group-next" | "group-previous";

/** What a scene answers a viewer reading it, from the pointer or from the keyboard. */
export class ChartReading {
  private readonly groups = new Map<number, number>();
  /** Per group, its data by where they stand; undefined for a group with two in one place. */
  private readonly places: readonly (ReadonlyMap<number, number> | undefined)[];

  constructor(private readonly scene: ChartScene) {
    this.places = scene.reading.map(({ data }, group) => {
      const places = new Map<number, number>();
      for (const index of data) {
        this.groups.set(index, group);
        places.set(placeOf(scene.data[index]!), index);
      }
      return places.size === data.length ? places : undefined;
    });
  }

  /** The group's data beside those of `other`: series read at the same places, as lines over one time are. */
  private aligned(group: number, other: number): boolean {
    const [own, others] = [this.places[group], this.places[other]];
    if (!own || !others) return false;
    const [few, many] = own.size < others.size ? [own, others] : [others, own];
    let met = 0;
    for (const place of few.keys()) if (many.has(place)) met++;
    return met * 2 >= few.size;
  }

  private colorOf(series: string): string | undefined {
    return series === "" ? undefined : this.scene.legend.entries.find((entry) => entry.series === series)?.color;
  }

  /** What stands where the datum does: it alone, or every series read there, one with a gap included. */
  tooltip(index: number): TooltipReading {
    const { scene } = this;
    const datum = scene.data[index]!;
    const own = this.groups.get(index)!;
    const place = placeOf(datum);
    const beside = scene.reading.map((_, group) => group).filter((group) => group === own || this.aligned(own, group));
    if (beside.length === 1) return { shared: datum.fields, entries: [] };
    const read = beside.map((group) => {
      const at = group === own ? index : this.places[group]!.get(place);
      const series = scene.data[scene.reading[group]!.data[0]!]!.series;
      return { name: scene.reading[group]!.name, color: this.colorOf(series), fields: at === undefined ? undefined : scene.data[at]!.fields };
    });
    const present = read.flatMap(({ fields }) => (fields ? [fields] : []));
    const same = (a: { title: string; text: string }, b: { title: string; text: string }) => a.title === b.title && a.text === b.text;
    const shared = present.length < 2 ? datum.fields.slice(0, 1) : datum.fields.filter((field) => present.every((fields) => fields.some((each) => same(each, field))));
    return {
      shared,
      entries: read.map(({ name, color, fields }) => ({
        name,
        color,
        values: fields ? fields.filter((field) => field.text !== name && !shared.some((each) => same(each, field))) : null,
      })),
    };
  }

  /** What a screen reader says of the datum. */
  said(index: number): string {
    const { name } = this.scene.reading[this.groups.get(index)!]!;
    const datum = this.scene.data[index]!.name;
    return name === "" || datum.includes(name) ? datum : `${name}, ${datum}`;
  }

  placeOf(index: number): ReadingPlace {
    const group = this.groups.get(index)!;
    return { group, at: this.scene.reading[group]!.data.indexOf(index) };
  }

  /** The datum a step leads to; from nothing, the first or the last there is. */
  step(from: number | null, step: ReadingStep): number | null {
    const { reading, data } = this.scene;
    if (reading.length === 0) return null;
    if (from === null) {
      const group = reading[0]!.data;
      return (step === "previous" || step === "last" ? group.at(-1) : group[0]) ?? null;
    }
    const { group, at } = this.placeOf(from);
    const own = reading[group]!.data;
    const within = (index: number) => own[Math.min(own.length - 1, Math.max(0, index))]!;
    switch (step) {
      case "next":
        return within(at + 1);
      case "previous":
        return within(at - 1);
      case "first":
        return own[0]!;
      case "last":
        return own.at(-1)!;
      default: {
        const target = reading[group + (step === "group-next" ? 1 : -1)];
        if (!target) return from;
        const { x, y } = data[from]!;
        const away = (index: number) => (data[index]!.x - x) ** 2 + (data[index]!.y - y) ** 2;
        return target.data.reduce((nearest, index) => (away(index) < away(nearest) ? index : nearest));
      }
    }
  }
}
