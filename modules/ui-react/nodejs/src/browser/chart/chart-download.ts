import type { ChartTable } from "@telorun/visualization";

/** A cell as a spreadsheet reads it: text beginning as a formula would is quoted, so opening the file runs nothing. */
function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string") return typeof value === "object" ? quoted(JSON.stringify(value)) : String(value);
  return quoted(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);
}

const quoted = (text: string): string => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

/** The rows of a chart as CSV, those of each overlay below them after an empty line, headed by the chart's own words. */
export function tablesAsCsv(tables: readonly ChartTable[]): string {
  return tables
    .map(({ columns, rows }) => [columns.map(({ title }) => cell(title)), ...rows.map((row) => row.map(({ value }) => cell(value)))].map((line) => `${line.join(",")}\r\n`).join(""))
    .join("\r\n");
}

/** `name` as a file may be called on every system, `chart` for one without a letter left. */
export function fileName(name: string | undefined): string {
  const kept = (name ?? "").replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120).replace(/[. ]+$/, "").replace(/^\.+/, "");
  return kept === "" ? "chart" : kept;
}

/** Hands the viewer a file made on the page. */
export function download(name: string, mediaType: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mediaType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url));
}
