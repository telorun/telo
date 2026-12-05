import type { SensitiveEnvironmentInput } from "@telorun/analyzer";
import type { ParsedManifest } from "../../../model";
import type { ViewModelStatus } from "../../../language/view-model-store";
import type { DeclaredEnvEntry } from "./DeclaredEnvEditor";
import { declaredEnvEntries } from "./declared-env";
import { declaredPortEntries, type DeclaredPortEntry } from "./declared-ports";
import { frozenApplicationInputs } from "./frozen-application-read";

/** What an Application asks of whoever runs it, as the Variables tab and a run
 *  read it. */
export interface ApplicationInputs {
  /** Variables, then secrets. */
  env: DeclaredEnvEntry[];
  ports: DeclaredPortEntry[];
  /** The env vars whose values belong in a sensitive env file. */
  sensitive: SensitiveEnvironmentInput[];
}

export type ApplicationInputsRead =
  | { state: "read"; inputs: ApplicationInputs }
  /** The engine has not answered yet. */
  | { state: "pending" }
  /** No engine can say what the Application asks for; `reason` is why. */
  | { state: "unavailable"; reason: string };

/** The Application's inputs from its engine's view model. An engine that
 *  predates `applicationContract` is read through the frozen file read. */
export function applicationInputsOf(
  status: ViewModelStatus | undefined,
  manifest: ParsedManifest | null | undefined,
): ApplicationInputsRead {
  switch (status?.state) {
    case undefined:
    case "loading":
      return { state: "pending" };
    case "unsupported":
      return { state: "read", inputs: frozenApplicationInputs(manifest) };
    case "ready": {
      const contract = status.model.applicationContract;
      if (contract === undefined) return { state: "read", inputs: frozenApplicationInputs(manifest) };
      if (contract === null) return { state: "read", inputs: { env: [], ports: [], sensitive: [] } };
      return {
        state: "read",
        inputs: {
          env: declaredEnvEntries(contract),
          ports: declaredPortEntries(contract),
          sensitive: contract.secrets
            .filter((secret) => secret.env !== "")
            .map((secret) => ({ env: secret.env, source: "secret" as const, name: secret.name })),
        },
      };
    }
    case "absent":
      return { state: "unavailable", reason: "the telo engine is not analysing this module" };
    case "remote":
      return { state: "unavailable", reason: "the module is not a file of the workspace" };
    case "failed":
      return { state: "unavailable", reason: status.error };
  }
}
