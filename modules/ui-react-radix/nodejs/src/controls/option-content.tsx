/**
 * What an option holds: its label, and its hint under it in `option-hint`. With
 * a hint the label alone names the option and the hint describes it; `id` is
 * unique to the option.
 */
export function optionContent(id: string, { label, hint }: { label: string; hint?: string }) {
  if (hint === undefined) return { named: {}, content: <span>{label}</span> };
  const labelId = `${id}-label`;
  const hintId = `${id}-hint`;
  return {
    named: { "aria-labelledby": labelId, "aria-describedby": hintId },
    content: (
      <>
        <span id={labelId}>{label}</span>
        <span id={hintId} data-telo-part="option-hint">
          {hint}
        </span>
      </>
    ),
  };
}
