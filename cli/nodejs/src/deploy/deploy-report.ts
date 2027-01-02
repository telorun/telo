import { InvalidAddressError, isFinished, type Deployment, type DeploymentEvent, type Diagnostic, type Version } from "@telorun/deploy-protocol";
import { EXIT_REFUSED } from "../exit-status.js";
import { codeSuffix, type JsonDiagnostic } from "../logger.js";
import { output } from "../output.js";
import { SignInError } from "../sign-in/sign-in-error.js";
import { pause, streamEvents, type ControlPlane } from "./control-plane-client.js";
import { ControlPlaneRefusal, DeployCanceled, DeployError, DeployInvocationRefused } from "./deploy-error.js";
import { DeployReleaseError } from "./release-unavailable.js";
import type { DeployBuildDocument } from "./deploy-contract.js";
import { DeploySettingsError } from "./deploy-settings.js";
import { GitError } from "./git.js";

/** A release refused to build the application: its check's errors, or a refusal of the deploy contract. */
export class BuildRefused extends Error {
  readonly code: string;

  constructor(
    readonly telo: string,
    readonly document: DeployBuildDocument,
  ) {
    const errors = document.diagnostics.filter((diagnostic) => diagnostic.severity === "error").length;
    const first = document.refusals[0];
    super(
      first
        ? `telo ${telo} refused to build the application: ${first.message}`
        : `telo ${telo}'s check refused the application with ${errors} error${errors === 1 ? "" : "s"}; nothing was uploaded.`,
    );
    this.name = "BuildRefused";
    this.code = first?.code ?? document.diagnostics.find((diagnostic) => diagnostic.severity === "error")?.code ?? "MANIFEST_INVALID";
  }
}

/** One diagnostic of a release's check, as `telo check` prints it. */
export function buildDiagnosticLine(diagnostic: JsonDiagnostic): string {
  const out = output();
  const label = diagnostic.severity === "error" ? out.stderr.error("error") : diagnostic.severity === "warning" ? out.stderr.warn("warning") : diagnostic.severity;
  return `${diagnostic.file}:${diagnostic.line}:${diagnostic.column}  ${label}  ${diagnostic.message}${codeSuffix(diagnostic, out.stderr.dim)}`;
}

/** What a failed command reports: the code a program reads, the sentence a person reads. */
export interface ReportedProblem {
  readonly code: string;
  readonly message: string;
  readonly status?: number;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** The problem an error is, or `undefined` for an error no command anticipates. */
export function problemOf(error: unknown): ReportedProblem | undefined {
  if (error instanceof DeployError) return { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
  if (error instanceof ControlPlaneRefusal) {
    const { type, title, status, code, detail, errors, ...extensions } = error.problem;
    void type;
    void title;
    void detail;
    return {
      code,
      status,
      message: `${error.presentation.plain ? "" : `${error.address}: `}${error.message}${problemHint(error)}`,
      details: { ...extensions, ...(errors ? { errors } : {}) },
    };
  }
  if (error instanceof DeployReleaseError) return { code: error.code, message: error.message, details: error.details };
  if (error instanceof BuildRefused) return { code: error.code, message: error.message, details: { diagnostics: error.document.diagnostics, refusals: error.document.refusals } };
  if (error instanceof DeploySettingsError) return { code: "WORKSPACE_INVALID_VALUE", message: error.message, details: { file: error.file } };
  if (error instanceof SignInError) return { code: error.code ?? "ERR_SIGN_IN_FAILED", message: error.message };
  if (error instanceof GitError) return { code: "ERR_DEPLOY_SOURCE_NOT_COMMITTED", message: `git could not say what the commit holds: ${error.message}` };
  return undefined;
}

/** What a refusal leaves the person to do, from the members the problem carries. */
function problemHint(error: ControlPlaneRefusal): string {
  const problem = error.problem as Record<string, unknown>;
  const named = (list: unknown): string =>
    Array.isArray(list) ? list.map((item) => (item && typeof item === "object" ? String((item as Record<string, unknown>).slug ?? (item as Record<string, unknown>).id) : String(item))).join(", ") : "";
  const { nextCommand, offeredTargets, stageNamedBy } = error.presentation;
  switch (error.code) {
    case "stage_required":
      return stageNamedBy === "--from" ? ` Name the source with --from: ${named(problem.stages)}.` : ` Name one with -s: ${named(problem.stages)}.`;
    case "insufficient_role":
      if (typeof problem.requiredRole !== "string") return "";
      return typeof problem.stageId === "string"
        ? ` It takes the role ${problem.requiredRole} in stage ${problem.stageId}, which this credential is not limited to, or which is protected.`
        : ` It takes the role ${problem.requiredRole}.`;
    case "app_source_mismatch":
      return ` It may be ${named(problem.apps)}.`;
    case "recorded_value_erased":
      return nextCommand === undefined ? "" : ` Redeploy instead: \`${nextCommand}\`.`;
    case "environment_exists":
    case "stage_in_use":
      return nextCommand === undefined ? "" : `\n  ${nextCommand}`;
    case "placement_required":
      return offeredTargets?.length ? ` Name one with --target: ${offeredTargets.join(", ")}.` : "";
    case "source_deployment_changed":
      return " Read what it runs again and promote that.";
    default:
      return "";
  }
}

/** Reports a failed command on stderr and in its envelope, and fails it. An error no command anticipates is thrown on. */
export function reportFailure(error: unknown, envelope: Readonly<Record<string, unknown>> | null = {}): void {
  const emit = (payload: Record<string, unknown>): void => {
    // A command whose stdout is a stream of documents mixes no envelope into it.
    if (envelope !== null) output().emit({ ...envelope, ...payload });
  };
  if (error instanceof DeployCanceled) {
    output().errLine(error.message);
    emit({ ok: false, canceled: true });
    process.exitCode = 1;
    return;
  }
  if (error instanceof DeployInvocationRefused) {
    // As the parser's refusals: the reason on stderr, no envelope.
    output().errLine(`${output().stderr.error("error")}  ${error.message}`);
    process.exitCode = EXIT_REFUSED;
    return;
  }
  if (error instanceof InvalidAddressError) {
    output().errLine(`${output().stderr.error("error")}  ${error.message}.`);
    emit({ ok: false, problem: { code: error.code, message: error.message } });
    process.exitCode = EXIT_REFUSED;
    return;
  }
  const problem = problemOf(error);
  if (problem === undefined) throw error;
  for (const [index, line] of problem.message.split("\n").entries()) {
    output().errLine(index === 0 ? `${output().stderr.error("error")}  ${line}  ${output().stderr.dim(problem.code)}` : line);
  }
  emit({ ok: false, problem });
  process.exitCode = 1;
}

/** Runs one command, reporting what it anticipates as its failure. */
export async function runReported(work: () => Promise<void>, envelope: Readonly<Record<string, unknown>> | null = {}): Promise<void> {
  try {
    await work();
  } catch (error) {
    reportFailure(error, envelope);
  }
}

/** `shop · staging`, printed first by every command acting on an app in a stage. */
export function printScope(app: { slug: string }, stage: { slug: string }, extra?: string): void {
  output().errLine(output().stderr.dim(`${app.slug} · ${stage.slug}${extra ? ` · ${extra}` : ""}`));
}

/** What a version names: an archive's digest, a source's (`source …`), or a published application's reference; `short` cuts a digest. */
export function versionText(version: Version, short = false): string {
  const cut = (digest: string): string => (short ? digest.slice(0, 19) : digest);
  if (version.type === "archive") return cut(version.digest);
  if (version.type === "source") return `source ${cut(version.digest)}`;
  return `${version.ref}@${version.version}`;
}

/** A deployment in one line: id, status, what it deployed and on which telo. */
export function deploymentLine(deployment: Pick<Deployment, "id" | "status" | "version" | "runtime" | "provenance" | "trigger" | "createdAt">): string {
  const version = versionText(deployment.version, true);
  const commit = deployment.provenance?.commit ? `${deployment.provenance.commit.slice(0, 7)}${deployment.provenance.dirty ? " (dirty)" : ""}` : version;
  const telo = deployment.runtime ? `telo ${deployment.runtime.telo}` : "";
  return [deployment.id, deployment.status, deployment.trigger, commit, telo, deployment.createdAt].filter(Boolean).join("  ");
}

/** `4f2c9a1 + 214 git-ignored files`, or the digest where no commit was recorded. */
export function sourceLine(provenance: Deployment["provenance"], digest?: string): string {
  if (!provenance?.commit) return digest ?? "no commit";
  const ignored = provenance.gitIgnoredFiles ? ` + ${provenance.gitIgnoredFiles} git-ignored file${provenance.gitIgnoredFiles === 1 ? "" : "s"}` : "";
  return `${provenance.commit.slice(0, 7)}${ignored}${provenance.dirty ? " (dirty)" : ""}`;
}

/** A check's diagnostic as a deployment's error carries it: open beyond its message, so a place is read where present. */
function diagnosticLine(diagnostic: Diagnostic & { file?: unknown; line?: unknown; column?: unknown; rule?: unknown }): string {
  const place = typeof diagnostic.file === "string" ? [diagnostic.file, diagnostic.line, diagnostic.column].filter((part) => part !== undefined && part !== null).join(":") : "";
  const at = place ? `${place}  ` : "";
  return `  ${at}${diagnostic.severity ?? "error"}  ${diagnostic.message}${codeSuffix({ code: diagnostic.code, rule: typeof diagnostic.rule === "string" ? diagnostic.rule : undefined }, (text) => text)}`;
}

/** How a deployment ended, on stderr: healthy, or why not. */
export function printOutcome(deployment: Deployment): void {
  const out = output();
  if (deployment.status === "healthy") {
    out.errLine(`${out.stderr.ok("healthy")}  ${deployment.id}`);
    return;
  }
  out.errLine(`${out.stderr.error(deployment.status)}  ${deployment.id}`);
  const error = deployment.error;
  if (error) {
    out.errLine(`  ${error.message}  ${out.stderr.dim(error.code)}`);
    if (error.detail) out.errLine(`  ${error.detail}`);
    for (const diagnostic of error.diagnostics ?? []) out.errLine(diagnosticLine(diagnostic));
  }
}

/**
 * Follows a deployment until it is over: its event stream where the host serves `events`, opened
 * again after the last event it saw, else its state read every two seconds. Each change is printed.
 */
export async function followDeployment(controlPlane: ControlPlane, deployment: Deployment, signal?: AbortSignal): Promise<Deployment> {
  const out = output();
  const say = (status: string, message: string, code: string | null): void => out.errLine(`  ${status.padEnd(12)}${message}${code ? `  ${out.stderr.dim(code)}` : ""}`);
  let current = deployment;
  if (controlPlane.supports("events")) {
    let lastEventId: string | undefined;
    while (!isFinished(current)) {
      const answer = await controlPlane.open("streamDeploymentEvents", { path: { deployment: deployment.id }, idleMs: 60_000, ...(lastEventId !== undefined ? { lastEventId } : {}), ...(signal ? { signal } : {}) });
      if (answer.status !== 204) {
        for await (const event of streamEvents(answer)) {
          if (event.lastEventId !== null) lastEventId = event.lastEventId;
          let read: DeploymentEvent;
          try {
            read = JSON.parse(event.data) as DeploymentEvent;
          } catch {
            continue;
          }
          say(String(read.status), String(read.message ?? ""), read.code ?? null);
        }
      } else {
        answer.body.resume();
      }
      current = (await controlPlane.call("getDeployment", { path: { deployment: deployment.id }, ...(signal ? { signal } : {}) })).body;
      if (!isFinished(current) && answer.status === 204) await pause(2_000, signal);
    }
    return current;
  }
  let shown = "";
  for (;;) {
    current = (await controlPlane.call("getDeployment", { path: { deployment: deployment.id }, ...(signal ? { signal } : {}) })).body;
    if (current.status !== shown) {
      shown = current.status;
      say(current.status, "", null);
    }
    if (isFinished(current)) return current;
    await pause(2_000, signal);
  }
}

/** Whether a deployment ended with what it deployed serving. */
export function succeeded(deployment: Deployment): boolean {
  return deployment.status === "healthy";
}
