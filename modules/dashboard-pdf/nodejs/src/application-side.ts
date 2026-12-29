/**
 * What this bundle reaches only in the application's thread. The thread laying a report out has no
 * kernel, so `@telorun/sdk` and a module library that loads it throw when evaluated there: nothing
 * else in this bundle imports one but by type.
 */
import { workerData } from "node:worker_threads";
import type * as DashboardModule from "@telorun/dashboard";
import type * as FontModule from "@telorun/font";
import type * as Sdk from "@telorun/sdk";

const inRendererThread = (workerData as Record<string, unknown> | null | undefined)?.["telo.pdfmake.renderer"] === true;

export const sdk = inRendererThread ? (undefined as unknown as typeof Sdk) : await import("@telorun/sdk");
export const dashboard = inRendererThread ? (undefined as unknown as typeof DashboardModule) : await import("@telorun/dashboard");
export const font = inRendererThread ? (undefined as unknown as typeof FontModule) : await import("@telorun/font");
