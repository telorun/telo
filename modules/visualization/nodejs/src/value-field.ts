/** One line of what a datum is described by: a heading, empty where none names the value, and the value written. */
export interface ValueField {
  readonly title: string;
  readonly text: string;
}

/** A line as a mark describes it. */
export interface DrawnField extends ValueField {
  /** What a screen reader calls a value the tooltip shows alone, the axis it stands on having no heading. */
  readonly spoken?: string;
}
