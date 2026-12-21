import { valueIssue, type ValueIssue } from "@telorun/sdk";
import type { FastifyServerOptions } from "fastify";

/** Where in a request a refused value arrived — its member of `request` in CEL. */
export type RequestLocation = "query" | "params" | "body" | "headers" | "cookies";

/**
 * The server options that keep Fastify from validating anything: every declared
 * part of a request is read and judged by the runtime's one validator in the
 * route's handler (`ctx.readPlainEncoded`), so a route's schemas reach Fastify
 * only as the plain twins its OpenAPI document and response serializer read.
 */
export const requestValidation: Pick<FastifyServerOptions, "schemaController"> = {
  schemaController: {
    compilersFactory: {
      buildValidator: (() => () => () => true) as never,
    },
  },
};

/**
 * The findings of a value `ctx.readPlainEncoded` refused at `location`, rebuilt
 * as exactly `{ pointer, keyword, params }` with the pointer from the request's
 * root; the value itself when the refusal names no finding.
 */
export function plainEncodedIssues(location: RequestLocation, data: unknown): ValueIssue[] {
  const issues = (data as { issues?: unknown } | null | undefined)?.issues;
  if (!Array.isArray(issues) || issues.length === 0) return [valueIssue(`/${location}`, undefined)];
  return issues.map((issue: { pointer?: unknown; keyword?: unknown; params?: unknown }) =>
    valueIssue(
      `/${location}${typeof issue.pointer === "string" ? issue.pointer : ""}`,
      typeof issue.keyword === "string" ? issue.keyword : undefined,
      issue.params && typeof issue.params === "object" ? (issue.params as Record<string, unknown>) : undefined,
    ),
  );
}
