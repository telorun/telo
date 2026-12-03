import type { Deployment } from "./generated/shapes.js";

/** A deployment is over exactly when it says when; a status a client does not know decides nothing. */
export function isFinished(deployment: Pick<Deployment, "finishedAt">): boolean {
  return deployment.finishedAt !== null;
}
