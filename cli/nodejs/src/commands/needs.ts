import { requirementSentence, type RequirementDimension } from "@telorun/analyzer";
import type { Argv } from "yargs";
import { loadNeedTable } from "../load-need-table.js";
import { createLogger, type Logger } from "../logger.js";
import { buildNeedsReport, type NeedsReport, type NeedsReportApplication } from "../needs-report.js";
import { reportApplications, type ApplicationDimensions } from "../needs-report-applications.js";
import { outLine, output } from "../output.js";

/**
 * `telo needs report <manifest>` — every need the application reads from the
 * environment, with nothing booted. The report is computed by the same need
 * table the kernel refuses a load with, so a manifest the kernel would refuse
 * has no report: its refusals are printed instead, and the command exits 1.
 */
async function runReport(argv: { manifest: string }): Promise<void> {
  const log = createLogger(false);
  const loaded = await loadNeedTable(argv.manifest, log, "needs report");
  if (!loaded) return;

  const report = buildNeedsReport(
    loaded.graph,
    loaded.table,
    loaded.needType,
    loaded.requirements,
    loaded.dimensions,
  );
  const applicationDimensions: ApplicationDimensions = new Map();
  const applications = await reportApplications(loaded, log, applicationDimensions);
  if (!applications) return;
  report.applications = applications;
  if (output().isJson) {
    output().document(report);
    return;
  }
  printReport(report, loaded.dimensions, applicationDimensions, log);
}

/** `optional`, `required`, `required when <sentence>`, or nothing for a need
 *  no configuration requires. */
function requirementMark(need: NeedsReport["needs"][number], dimensions: readonly RequirementDimension[]): string {
  if (need.optional) return "optional";
  if (!need.required) return "";
  return need.requiredWhen ? `required when ${requirementSentence(need.requiredWhen, dimensions)}` : "required";
}

function printReport(
  report: NeedsReport,
  dimensions: readonly RequirementDimension[],
  applicationDimensions: ApplicationDimensions,
  log: Logger,
): void {
  if (report.needs.length === 0) outLine("No needs are read from the environment.");
  printNeeds(report.needs, dimensions, log);
  printApplications(report.applications, "", applicationDimensions, log);
}

function printApplications(
  applications: readonly NeedsReportApplication[],
  parent: string,
  dimensions: ApplicationDimensions,
  log: Logger,
): void {
  for (const application of applications) {
    const label = parent ? `${parent} > ${application.path}` : application.path;
    outLine();
    outLine(`application ${label}  ${log.dim("runs as a child, read as an application of its own")}`);
    if (application.needs.length === 0) outLine("  No needs are read from the environment.");
    printNeeds(application.needs, dimensions.get(application) ?? [], log);
    printApplications(application.applications ?? [], label, dimensions, log);
  }
}

function printNeeds(needs: NeedsReport["needs"], dimensions: readonly RequirementDimension[], log: Logger): void {
  needs.forEach((need, index) => {
    if (index > 0) outLine();
    const type = need.type.module ? `${need.type.name} (${need.type.module})` : need.type.name;
    const mark = requirementMark(need, dimensions);
    outLine(`${need.path}  ${log.dim(type)}${mark ? `  ${log.dim(mark)}` : ""}`);
    outLine(`  declared by ${need.declaredBy}`);
    if (need.version !== null) outLine(`  version ${need.version}`);
    if (need.features.length > 0) outLine(`  features ${need.features.join(", ")}`);
    const parameters = need.parameters as Record<string, unknown>;
    if (Object.keys(parameters).length > 0) {
      outLine(`  parameters ${JSON.stringify(parameters)}`);
    }
    for (const [field, info] of Object.entries(need.fields)) {
      const marks = [
        info.envSource,
        info.required ? "required" : "optional",
        ...(info.sensitive ? ["sensitive"] : []),
      ];
      outLine(`  ${field}  ${info.env}  ${log.dim(marks.join(", "))}`);
    }
  });
}

export function needsCommand(yargs: Argv): Argv {
  return yargs.command(
    "needs <subcommand>",
    "Inspect what an application asks whoever runs it for",
    (y) =>
      y
        .epilogue("The values a deployed app's needs are given are set with `telo deploy needs`.")
        .command(
          "report <manifest>",
          "List every need the application and the child applications it runs read from the environment, and the variable each field is read from — nothing is booted",
          (yy) =>
            yy.positional("manifest", {
              describe:
                "Path to the application's manifest, a directory containing telo.yaml, or a packaged executable",
              type: "string",
              demandOption: true,
            }),
          async (argv) => {
            await runReport(argv as { manifest: string });
          },
        )
        .demandCommand(1, "Specify a needs subcommand (report)"),
    () => {},
  );
}
