// Controller entry points. Each kind's `controllers:` candidate selects one of
// these by PURL fragment, so the whole module is one bundle and its shared
// state is one module scope.
export * as Suite from "./suite.js";
export * as JUnitReporter from "./junit-reporter.js";
export * as GitHubActionsReporter from "./github-reporter.js";
