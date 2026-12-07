/**
 * Typed bridge to the Rust supervisor of the local stack, which runs the bundled
 * `telo-studio-server` as a child process and reports the address of the control
 * plane it announces. Only `startLocalCliRunner` has side effects; probing and
 * status reads never start anything.
 */

import { invoke } from "@tauri-apps/api/core";

import type { AvailabilityReport } from "../../types";

export interface LocalCliRunnerStatus {
  state: "stopped" | "starting" | "ready";
  baseUrl?: string;
  /** The executable behind a running runner — reported, never assumed. */
  executable?: string;
}

/** Whether a `telo-studio-server` executable can be resolved at all. Says nothing about
 *  whether the runner is up. */
export function probeCli(executable: string): Promise<AvailabilityReport> {
  return invoke<AvailabilityReport>("cli_runner_probe", { executable: executable || null });
}

export function localCliRunnerStatus(): Promise<LocalCliRunnerStatus> {
  return invoke<LocalCliRunnerStatus>("cli_runner_status");
}

/** Start the runner (idempotent — an already-running one is reused). */
export async function startLocalCliRunner(executable: string): Promise<string> {
  const status = await invoke<LocalCliRunnerStatus>("cli_runner_ensure", {
    executable: executable || null,
  });
  if (!status.baseUrl) throw new Error("The local server started without an address.");
  return status.baseUrl;
}
