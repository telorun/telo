import type { Problem } from "@telorun/deploy-protocol";

/** The refusals `telo deploy` and `telo auth` make themselves, before or without a host's answer. */
export type DeployErrorCode =
  | "ERR_DEPLOY_NOT_CONFIGURED"
  | "ERR_DEPLOY_APP_REQUIRED"
  | "ERR_DEPLOY_PROJECT_REQUIRED"
  | "ERR_DEPLOY_SOURCE_NOT_COMMITTED"
  | "ERR_DEPLOY_SOURCE_TOO_LARGE"
  | "ERR_DEPLOY_IMPORT_UNPINNED"
  | "ERR_DEPLOY_CONTROLLER_NOT_PORTABLE"
  | "ERR_DEPLOY_TELO_UNRELEASED"
  | "ERR_DEPLOY_TELO_NOT_ADMITTED"
  | "ERR_DEPLOY_NOT_SIGNED_IN"
  | "ERR_DEPLOY_SIGN_IN_CODE_INVALID"
  | "ERR_DEPLOY_TOKEN_INVALID"
  | "ERR_DEPLOY_CONTROL_PLANE_MISMATCH"
  | "ERR_DEPLOY_CONTROL_PLANE_UNREACHABLE"
  | "ERR_DEPLOY_CONTROL_PLANE_UNRECOGNIZED"
  | "ERR_DEPLOY_PROTOCOL_UNSUPPORTED"
  | "ERR_DEPLOY_FEATURE_UNSUPPORTED"
  | "ERR_DEPLOY_PROMOTION_SOURCE_UNAVAILABLE"
  | "ERR_DEPLOY_CA_SHA256_INVALID"
  | "ERR_DEPLOY_INVITATION_INVALID";

/** A refusal of the client's own. Its message never quotes a token or a secret value. */
export class DeployError extends Error {
  constructor(
    readonly code: DeployErrorCode,
    message: string,
    readonly details?: Readonly<Record<string, unknown>>,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "DeployError";
  }
}

/** How a command says a refusal, beyond what the problem itself carries. */
export interface RefusalPresentation {
  /** How the command names the stage a `stage_required` asks for: `-s`, or `--from` for the stage promoted from. */
  readonly stageNamedBy?: "-s" | "--from";
  /** The command the refusal leaves the person to run instead, as the command that met it renders it. */
  readonly nextCommand?: string;
  /** The targets offered to the caller, where a placement was required and none named. */
  readonly offeredTargets?: readonly string[];
  /** Said as the problem's sentence alone: no address before it, no members after it. */
  readonly plain?: boolean;
}

/** A refusal a control plane answered: its problem, read by `code` and status, never by title. */
export class ControlPlaneRefusal extends Error {
  constructor(
    readonly address: string,
    readonly status: number,
    readonly problem: Problem & Readonly<Record<string, unknown>>,
    readonly presentation: RefusalPresentation = {},
  ) {
    super(presentation.plain ? (problem.detail ?? problem.title) : problemSentence(problem));
    this.name = "ControlPlaneRefusal";
  }

  get code(): string {
    return this.problem.code;
  }

  /** The same refusal, of a stage the command names by `flag`. */
  namingStageBy(flag: "-s" | "--from"): ControlPlaneRefusal {
    return this.said({ stageNamedBy: flag });
  }

  /** The same refusal, leaving the person `command` to run instead. */
  suggesting(command: string): ControlPlaneRefusal {
    return this.said({ nextCommand: command });
  }

  /** The same refusal, naming the targets the caller may choose from. */
  offering(targets: readonly string[]): ControlPlaneRefusal {
    return this.said({ offeredTargets: targets });
  }

  /** The same refusal, said as its sentence alone. */
  plain(): ControlPlaneRefusal {
    return this.said({ plain: true });
  }

  private said(presentation: RefusalPresentation): ControlPlaneRefusal {
    return new ControlPlaneRefusal(this.address, this.status, this.problem, { ...this.presentation, ...presentation });
  }
}

/** What a person reads of a problem: its `detail`, else its `title`, and each member at fault. */
export function problemSentence(problem: Problem): string {
  const head = problem.detail ?? problem.title;
  const members = (problem.errors ?? []).map((error) => `${readablePointer(error.pointer)}: ${error.message}`);
  return members.length === 0 ? head : `${head} (${members.join("; ")})`;
}

/** A request member a problem points at, as a person reads it: `/body/settings/proxy/memoryMiB` is `settings.proxy.memoryMiB`. */
export function readablePointer(pointer: string): string {
  const segments = pointer.split("/").slice(1).map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
  const [where, ...rest] = segments;
  if ((where !== "body" && where !== "query" && where !== "path") || rest.length === 0) return pointer;
  const dotted = rest.map((segment, index) => (/^\d+$/.test(segment) ? `[${segment}]` : `${index === 0 ? "" : "."}${segment}`)).join("");
  return where === "body" ? dotted : `${where} ${dotted}`;
}

/** A thing the command names that the host does not hold, said as the host itself would say it. */
export function notFound(address: string, detail: string): ControlPlaneRefusal {
  return new ControlPlaneRefusal(address, 404, { type: "about:blank", title: "not found", status: 404, code: "not_found", detail });
}

/** A person declined what the command would have done; nothing was changed. */
export class DeployCanceled extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeployCanceled";
  }
}

/** An invocation refused before anything is sent: exit 2, as the parser's own refusals are. */
export class DeployInvocationRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeployInvocationRefused";
  }
}
