import { PROBLEMS } from "@telorun/deploy-protocol";

import { DeployFeatureMissing, DeployRefusal, DeployVersionTypeMissing } from "./deploy-client";
import { ProjectChoiceRequired } from "./deploy-flow";
import { SourceRefusal } from "./workspace-source";

/** What a person should do next, for the refusals Studio can say something particular about. */
const NEXT: Readonly<Record<string, string>> = {
  environment_suspended: "Resume it in the Deployments tab, then deploy again.",
  telo_version_required: "Write `telo: <version>` in telo-workspace.yaml, or deploy once from the CLI with --telo.",
  telo_version_unsupported: "Write another `telo:` version in telo-workspace.yaml.",
  archive_missing: "Deploy again; the source is uploaded once more.",
  app_source_mismatch: "It looks like an app this project already has, moved or renamed. Say so with `telo deploy` at a terminal, or name a new app there with --name.",
  stage_required: "Choose a stage to deploy to.",
  insufficient_role: "Your role in this project does not allow it; ask an admin.",
  placement_required: "This server has no place to run it yet; create the stage with `telo deploy` and --target.",
  rate_limited: "Try again in a moment.",
  overloaded: "The server is busy; try again in a moment.",
};

/** A refusal in words for the person, always carrying its code so a report names it. */
export function deployRefusalWords(error: unknown): string {
  if (error instanceof DeployRefusal) {
    const known = (PROBLEMS as Readonly<Record<string, { meaning: string }>>)[error.code];
    const said = error.message.startsWith("http_") || /was refused/.test(error.message) ? (known?.meaning ?? error.message) : error.message;
    const next = NEXT[error.code];
    return `${said}${next ? ` ${next}` : ""} (${error.code})`;
  }
  if (error instanceof DeployFeatureMissing || error instanceof DeployVersionTypeMissing || error instanceof SourceRefusal) return error.message;
  if (error instanceof ProjectChoiceRequired) return `${error.message} Name one in telo-workspace.yaml (deploy.project) or choose it here.`;
  return error instanceof Error ? error.message : String(error);
}
