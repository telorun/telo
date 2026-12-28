/** A stem from zero to a dot, one per row. Where the axis shows no zero, it starts at the edge nearest to it. */
export function lollipop({ rows, scales, props, color, height }) {
  const radius = props.radius ?? 4;
  const foot = Math.min(height, Math.max(0, scales.y(0)));
  return rows.map((row, datum) => {
    const x = scales.x(row.x);
    const y = scales.y(row.y);
    return {
      type: "group",
      datum,
      children: [
        { type: "path", d: `M${x},${foot}V${y}`, stroke: color },
        { type: "path", d: `M${x - radius},${y}a${radius},${radius} 0 1 0 ${2 * radius},0a${radius},${radius} 0 1 0 ${-2 * radius},0Z`, fill: color },
      ],
    };
  });
}

/** A square per day, seven to a column, with its figure in it. */
export function calendar({ rows, width, color, theme, write }) {
  const size = width / 53;
  return rows.flatMap((row, datum) => {
    const x = Math.floor(datum / 7) * size;
    const y = (datum % 7) * size;
    return [
      { type: "rectangle", datum, x, y, width: size, height: size, fill: color("day") },
      { type: "text", x: x + size / 2, y: y + size / 2 + theme.fontSize * 0.35, anchor: "middle", text: write("value", row.value) },
    ];
  });
}
