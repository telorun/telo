import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { admit, type AdmittedFile, type FileFinding } from "../src/browser/file-admission.js";
import { matchesMediaType, mediaTypeOf, pickerFilter } from "../src/browser/media-types.js";

interface Field {
  multiple: boolean;
  mediaTypes: string[] | null;
  maxBytes: number | null;
  maxItems?: number | null;
}
type Step = ({ choose: string[] } | { remove: string } | { replace: string[] | string | null }) & { value: string[] | string | null; findings: { keyword: string; params: unknown }[] };
type Row =
  | { name: string; kind: "mediaType"; file: { name: string; type: string }; mediaType: string | null; contentType: string }
  | { name: string; kind: "match"; mediaType: string; accepted: string[]; matches: boolean }
  | { name: string; kind: "picker"; mediaTypes: string[] | null; accept: string[] | null }
  | { name: string; kind: "admit"; field: Field; files: AdmittedFile[]; value: string[] | string | null; steps: Step[] };

/** `ui`'s conformance rows: the media type of a file, what matches, the picker's filter, and which files a field admits. */
const { rows } = JSON.parse(readFileSync(new URL("../../../ui/conformance/file-admission.json", import.meta.url), "utf8")) as { rows: Row[] };

const names = (value: string[] | string | null): string[] => (value === null ? [] : typeof value === "string" ? [value] : value);

function runAdmit(row: Extract<Row, { kind: "admit" }>): void {
  const file = (name: string) => row.files.find((each) => each.name === name) as AdmittedFile;
  const admission = { multiple: row.field.multiple, mediaTypes: row.field.mediaTypes, maxBytes: row.field.maxBytes, maxItems: row.field.maxItems ?? null };
  let held = names(row.value).map(file);
  for (const step of row.steps) {
    let findings: FileFinding[] = [];
    if ("choose" in step) {
      const taken = admit(admission, held, step.choose.map(file));
      held = taken.value;
      findings = taken.findings;
    } else if ("remove" in step) held = held.filter((each) => each.name !== step.remove);
    else held = names(step.replace).map(file);
    expect(held.map((each) => each.name), `${row.name}: ${JSON.stringify(step)}`).toEqual(names(step.value));
    expect(findings, row.name).toEqual(step.findings);
  }
}

describe("the shared media-type rules", () => {
  for (const row of rows) {
    it(row.name, () => {
      if (row.kind === "mediaType") {
        expect(mediaTypeOf(row.file)).toBe(row.mediaType);
        expect(mediaTypeOf(row.file) ?? "application/octet-stream").toBe(row.contentType);
      } else if (row.kind === "match") expect(matchesMediaType(row.accepted, row.mediaType)).toBe(row.matches);
      else if (row.kind === "picker") expect(pickerFilter(row.mediaTypes)).toEqual(row.accept);
      else runAdmit(row);
    });
  }
});
