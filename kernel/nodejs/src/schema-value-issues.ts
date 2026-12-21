/**
 * A schema refusal in the value-issue vocabulary — what every `ERR_INPUT_INVALID` /
 * `ERR_OUTPUT_INVALID` a schema raised carries as `data.issues`, so a caller (a
 * transport answering an HTTP 400, a `catches:` entry) can say where a value failed
 * without parsing the message. A value is never quoted: the pointer, the keyword
 * and its params say where and what.
 */
import { jsonPointerSegment, valueIssue, type ValueIssue } from "@telorun/sdk";
import type { AjvErrorLike, SchemaIssue } from "@telorun/analyzer";
import { SchemaValidationError } from "./schema-validator.js";

/** One finding: a value type that does not read is `format`, a missing property
 *  `required`, anything else `invalid` — the validator's sentence stays in the
 *  message. */
export function schemaValueIssue(issue: SchemaIssue): ValueIssue {
  const pointer = issue.pointer ?? "";
  if (issue.keyword === "x-telo-type" && issue.valueType) {
    return valueIssue(pointer, "format", { format: issue.valueType });
  }
  if (issue.keyword === "required") {
    return valueIssue(pointer, "required", { missingProperty: issue.missingProperty });
  }
  return valueIssue(pointer, undefined);
}

/** The `data` a refusal raised from `cause` carries: its issues when the cause is a
 *  schema refusal, else nothing. */
export function schemaRefusalData(cause: unknown): { issues: ValueIssue[] } | undefined {
  return cause instanceof SchemaValidationError ? { issues: cause.issues.map(schemaValueIssue) } : undefined;
}

/**
 * The `data` a refusal of a value that arrived from outside Telo carries
 * (`ctx.readPlainEncoded`): one finding per judged finding, each keyword of the
 * issue vocabulary with its params — the pointer naming the property a
 * `required` or `additionalProperties` finding is about, a value type that does
 * not read `format` — and any other keyword `invalid`. A transport answers its
 * caller with these, so a client can word each one against the field it names.
 */
export function inboundRefusalData(cause: unknown): { issues: ValueIssue[] } | undefined {
  if (!(cause instanceof SchemaValidationError)) return undefined;
  if (cause.findings.length === 0) return schemaRefusalData(cause);
  const seen = new Set<string>();
  const issues: ValueIssue[] = [];
  for (const finding of cause.findings) {
    const issue = inboundValueIssue(finding);
    const key = JSON.stringify(issue);
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push(issue);
  }
  return { issues };
}

function inboundValueIssue(finding: AjvErrorLike): ValueIssue {
  const params = finding.params ?? {};
  const at = finding.instancePath ?? "";
  if (finding.keyword === "x-telo-type" && typeof params.valueType === "string" && params.valueType !== "") {
    return valueIssue(at, "format", { format: params.valueType });
  }
  const named =
    finding.keyword === "required"
      ? params.missingProperty
      : finding.keyword === "additionalProperties"
        ? params.additionalProperty
        : undefined;
  const pointer = typeof named === "string" ? `${at}/${jsonPointerSegment(named)}` : at;
  return valueIssue(pointer, finding.keyword, params);
}
